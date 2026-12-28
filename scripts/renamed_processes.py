#!/usr/bin/env python3
"""Keep the list of renamed processes up to date (used by scripts/update-upstream.sh).

A process gets another key when its script stays but its title is no longer a duplicate ("Whisper
Morph (2)" became "Whisper Morph" once the other one was deleted upstream). Compares the catalog
in the working tree with the committed one: a key that is gone while its script is still in the
catalog under another key is a rename. shinui reads the list to open what was saved before.
"""
import argparse
import json
import subprocess
import tomllib
from pathlib import Path


def merge(known: dict[str, str], before: list[dict], after: list[dict]) -> dict[str, str]:
    live = {p["key"] for p in after}
    now: dict[str, list[str]] = {}
    for p in after:
        now.setdefault(p["bin"], []).append(p["key"])
    new = {}
    for p in before:
        # Several processes can share one script: then the bin does not say which one it is.
        if p["key"] not in live and len(now.get(p["bin"], [])) == 1:
            new[p["key"]] = now[p["bin"]][0]
    # An older rename follows a newer one. A key that is in use again is no longer a rename, and
    # one whose process is gone has nothing to open.
    out = {old: new.get(to, to) for old, to in known.items()} | new
    return {old: to for old, to in sorted(out.items()) if old not in live and to in live}


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("catalog", type=Path)
    ap.add_argument("list", type=Path)
    ap.add_argument("--since", default="HEAD", help="the commit to compare with")
    a = ap.parse_args()
    text = subprocess.run(["git", "show", f"{a.since}:{a.catalog}"], check=True, capture_output=True, text=True).stdout
    known = json.loads(a.list.read_text()) if a.list.exists() else {}
    out = merge(known, tomllib.loads(text)["process"], tomllib.loads(a.catalog.read_text(encoding="utf-8"))["process"])
    a.list.write_text(json.dumps(out, indent=2) + "\n")
    added = sorted(set(out) - set(known))
    if added:
        print(f"   renamed, saved patches still open ({len(added)}):")
        for k in added:
            print(f"     {k} -> {out[k]}")


if __name__ == "__main__":
    main()
