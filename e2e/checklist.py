"""docs/TEST-CHECKLIST.md as items with the same ids the checklist page uses:
the first 12 hex digits of sha1("<section>|<subsection>|<text>")."""
from __future__ import annotations

import hashlib
import re
from dataclasses import dataclass
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DOC = ROOT / "docs" / "TEST-CHECKLIST.md"


@dataclass
class Item:
    id: str
    section: str      # "15. Node window"
    sub: str | None   # "Right-click menus, ports and utility chips (2026-12-15)"
    text: str

    @property
    def num(self) -> str:
        return self.section.split(".", 1)[0]


def items() -> list[Item]:
    out: list[Item] = []
    sec = sub = None
    last = None
    for ln in DOC.read_text(encoding="utf-8").splitlines()[1:]:
        if ln.startswith("## "):
            sec, sub, last = ln[3:].strip(), None, None
        elif ln.startswith("### "):
            sub, last = ln[4:].strip(), None
        elif ln.startswith("- [ ] ") or ln.startswith("- [x] "):
            last = [sec, sub, ln[6:].strip()]
            out.append(last)
        elif ln.startswith("- "):
            last = None
        elif ln.startswith("  ") and last is not None:
            last[2] += " " + ln.strip()
    res = []
    for s, u, t in out:
        key = hashlib.sha1((s + "|" + (u or "") + "|" + t).encode()).hexdigest()[:12]
        res.append(Item(key, s, u, t))
    return res


def find(section: str, prefix: str, sub: str | None = None) -> Item:
    """The one item in section number `section` whose text starts with `prefix`
    (and, when given, whose subsection starts with `sub`)."""
    hits = [i for i in items() if i.num == section and i.text.startswith(prefix)
            and (sub is None or (i.sub or "").startswith(sub))]
    if len(hits) != 1:
        raise KeyError(f"{len(hits)} items in section {section} start with {prefix!r}"
                       + (f" under {sub!r}" if sub else ""))
    return hits[0]


def plain(text: str) -> str:
    return re.sub(r"\*\*|`", "", text)
