#!/usr/bin/env python3
"""List what an upstream update changed in a catalog (used by scripts/update-upstream.sh).

Compares the catalog in the working tree with the committed one. With --submodule it also finds
the processes whose script, or a file that script uses, changed upstream, and writes the keys to
run through Praat (--run) and the titles to try by hand (--manual).
"""
import argparse
import re
import subprocess
import tomllib
from pathlib import Path


def git(*args: str) -> str:
    return subprocess.run(["git", *args], check=True, capture_output=True, text=True).stdout


def processes(text: str) -> dict[str, dict]:
    return {p["key"]: p for p in tomllib.loads(text).get("process", [])}


def code(path: Path) -> str:
    """The file without its comment lines: scripts name each other in comments."""
    lines = path.read_text(encoding="utf-8", errors="replace").splitlines()
    return "\n".join(l for l in lines if not l.lstrip().startswith("#"))


def uses(text: str, changed: Path) -> bool:
    if changed.name in text:
        return True
    module = re.escape(changed.stem)
    return changed.suffix == ".py" and bool(re.search(rf"^\s*(from|import)\s+{module}\b", text, re.M))


def affected_files(root: Path, old: str, new: str) -> set[str]:
    """Files changed between two commits, and the scripts that use them, directly or not."""
    # -z: names with non-ASCII letters come unquoted.
    found = {f for f in git("-C", str(root), "diff", "--name-only", "-z", old, new).split("\0") if f}
    texts = {str(p.relative_to(root)): code(p) for ext in ("praat", "py") for p in root.rglob(f"*.{ext}")}
    todo = [Path(f) for f in found if f.endswith((".praat", ".py"))]
    while todo:
        changed = todo.pop()
        for name, text in texts.items():
            if name not in found and uses(text, changed):
                found.add(name)
                todo.append(Path(name))
    return found


def show(heading: str, lines: list[str]) -> None:
    if lines:
        print(f"   {heading} ({len(lines)}):")
        for line in sorted(lines, key=str.lower):
            print(f"     {line}")


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("name")
    ap.add_argument("catalog", type=Path)
    ap.add_argument("--submodule", nargs=3, metavar=("DIR", "OLD", "NEW"))
    ap.add_argument("--run", type=Path)
    ap.add_argument("--manual", type=Path)
    a = ap.parse_args()

    before = processes(git("show", f"HEAD:{a.catalog}"))
    after = processes(a.catalog.read_text(encoding="utf-8"))
    added = after.keys() - before.keys()
    gone = before.keys() - after.keys()
    changed = {k for k in after.keys() & before.keys() if after[k] != before[k]}

    print(f"== {a.name}: {len(before)} -> {len(after)} processes")
    show("new", [after[k]["title"] for k in added])
    if a.submodule:
        root = Path(a.submodule[0])
        show("deleted or renamed upstream", [before[k]["title"] for k in gone if not (root / before[k]["bin"]).exists()])
        show("left out now, see docs/praat-excluded-scripts.md",
             [before[k]["title"] for k in gone if (root / before[k]["bin"]).exists()])
        touched = affected_files(root, *a.submodule[1:])
        changed |= {k for k, p in after.items() if k not in added and p["bin"] in touched}
    else:
        show("gone", [before[k]["title"] for k in gone])
    show("changed", [after[k]["title"] for k in changed])

    if a.run and a.manual:
        by_hand = {k for k in added | changed if after[k].get("interactive") or after[k].get("praat_open_in_praat")}
        a.run.write_text("".join(f"{k}\n" for k in sorted((added | changed) - by_hand)))
        a.manual.write_text("".join(f"{t}\n" for t in sorted(after[k]["title"] for k in by_hand)))


if __name__ == "__main__":
    main()
