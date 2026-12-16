"""Builds the hands-on checklist page from docs/TEST-CHECKLIST.md and the e2e results.

    python3 e2e/page/gen_checklist.py                  # defaults below
    python3 e2e/page/gen_checklist.py <checklist.md> <out.html> <template.html> [results dir]

Item ids are sha1("section|subsection|text")[:12]; they key the ticks and notes saved on the
published page, so changing an item's text starts it unticked.
"""
import glob, hashlib, html, json, os, re, sys
HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
args = sys.argv[1:] or [os.path.join(ROOT, "docs", "TEST-CHECKLIST.md"), os.path.join(ROOT, "e2e", "out", "page", "index.html"),
                        os.path.join(HERE, "checklist-template.html"), os.path.join(ROOT, "e2e", "results")]
src, out, tpl = args[:3]
os.makedirs(os.path.dirname(out), exist_ok=True)
lines = open(src, encoding="utf-8").read().splitlines()
sections, sec, sub, last = [], None, None, None
for ln in lines[1:]:
    if ln.startswith("## "):
        sec = {"h": ln[3:].strip(), "subs": []}; sections.append(sec)
        sub = {"h": None, "items": []}; sec["subs"].append(sub); last = None
    elif ln.startswith("### ") and sec:
        sub = {"h": ln[4:].strip(), "items": []}; sec["subs"].append(sub); last = None
    elif (ln.startswith("- [ ] ") or ln.startswith("- [x] ")) and sec:
        last = {"t": ln[6:].strip(), "box": True}; sub["items"].append(last)
    elif ln.startswith("- ") and sec:
        last = {"t": ln[2:].strip(), "box": False}; sub["items"].append(last)
    elif ln.startswith("  ") and last is not None:
        last["t"] += " " + ln.strip()
def md(s):
    s = html.escape(s, quote=False)
    s = re.sub(r"\*\*(.+?)\*\*", r"<b>\1</b>", s)
    return re.sub(r"`(.+?)`", r"<code>\1</code>", s)
auto = {}
if len(args) > 3:
    for f in glob.glob(os.path.join(args[3], "*.json")):
        for k, v in json.load(open(f, encoding="utf-8")).items():
            if v["status"] in ("pass", "fail", "error"):
                auto[k] = {"ok": v["status"] == "pass", "d": v["detail"].split("  [shot:")[0]}
data = []
for sec in sections:
    num = re.match(r"(\d+)\.", sec["h"])
    d = {"h": sec["h"], "a": "s" + (num.group(1) if num else str(len(data) + 1)), "subs": []}
    for sub in sec["subs"]:
        if not sub["items"]:
            continue
        items = []
        for it in sub["items"]:
            iid = hashlib.sha1(f'{sec["h"]}|{sub["h"] or ""}|{it["t"]}'.encode()).hexdigest()[:12]
            e = {"id": iid, "html": md(it["t"]), "box": it["box"]}
            if it["box"] and iid in auto:
                e["auto"] = auto[iid]
            items.append(e)
        d["subs"].append({"h": sub["h"], "items": items})
    data.append(d)
blob = json.dumps(data, ensure_ascii=False).replace("<", "\\u003c")
open(out, "w", encoding="utf-8").write(open(tpl, encoding="utf-8").read().replace("__DATA__", blob))
print(sum(1 for s in data for u in s["subs"] for i in u["items"] if i["box"]), "boxes,", sum(1 for s in data for u in s["subs"] for i in u["items"] if i.get("auto")), "tagged")
