"""Process-panel helpers for the section 14 tests (part 1)."""
from __future__ import annotations

import time

import app
from wd import Session

STATE_JS = r"""
const P = document.querySelector('aside.panel'); if (!P) return null;
const vis = e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
const out = {title: (P.querySelector('.panel-title h2')||{}).innerText || '', bars: {}, choices: {}, segs: {}, checks: {},
  pages: [], notes: [], groups: [], folders: [], picks: [], buttons: []};
for (const b of P.querySelectorAll('.bar-field')) if (vis(b)) out.bars[b.getAttribute('aria-label')] =
  {now: b.getAttribute('aria-valuenow'), text: (b.querySelector('.bar-value')||{}).innerText || ''};
for (const c of P.querySelectorAll('button.choice-field')) if (vis(c)) out.choices[c.getAttribute('aria-label')] =
  (c.querySelector('.choice-text')||{}).innerText || '';
for (const g of P.querySelectorAll('.seg[role=radiogroup]')) if (vis(g)) out.segs[g.getAttribute('aria-label')] =
  ((g.querySelector('[aria-checked=true]')||{}).innerText || '').trim();
for (const l of P.querySelectorAll('label.prm-check')) if (vis(l)) out.checks[l.innerText.trim()] = l.querySelector('input').checked;
for (const h of P.querySelectorAll('.page-head')) if (vis(h)) out.pages.push({t: h.innerText.replace(/^[▸▾]\s*/, '').trim(), open: h.getAttribute('aria-expanded') === 'true'});
for (const n of P.querySelectorAll('.prm-note-line')) if (vis(n)) out.notes.push(n.innerText.trim());
for (const n of P.querySelectorAll('.prm-group')) if (vis(n)) out.groups.push(n.innerText.trim());
for (const n of P.querySelectorAll('.folder-path')) if (vis(n)) out.folders.push(n.innerText.trim());
for (const n of P.querySelectorAll('.prm-pick')) if (vis(n)) out.picks.push(n.innerText.trim());
for (const b of P.querySelectorAll('button.btn')) if (vis(b)) out.buttons.push({t: b.innerText.trim(), en: !b.disabled});
out.labels = [...P.querySelectorAll('.prm-label span:first-child, .prm-oneline > span')].filter(vis).map(e => e.innerText.trim());
out.status = (P.querySelector('.preview-status')||{}).innerText || '';
const ap = [...P.querySelectorAll('.panel-apply button.btn.primary')].filter(vis)[0];
out.apply = ap ? {t: ap.innerText.trim(), en: !ap.disabled} : null;
const pv = [...P.querySelectorAll('button.btn.grow')].filter(b => vis(b) && /preview/.test(b.innerText))[0];
out.play = pv ? {t: pv.innerText.trim(), en: !pv.disabled} : null;
out.report = (P.querySelector('pre.report-text')||{}).innerText || null;
out.hasReport = [...P.querySelectorAll('.page-head')].some(h => h.innerText.includes('Report'));
out.picture = !!P.querySelector('.pic-thumb img');
out.text = P.innerText;
return out;
"""


def state(s: Session) -> dict:
    return s.js(STATE_JS)


def open_process(s: Session, title: str, query: str | None = None) -> dict:
    s.switch_main()
    s.key("ctrl+k")
    s.wait(lambda: s.exists(".palette input"), 5, "no palette")
    s.find(".palette input").type(query or title)
    time.sleep(0.4)
    row = s.wait(lambda: s.js("""for (const r of document.querySelectorAll('.palette-row')) {
        const t = r.innerText.split('\\n')[0].trim(); if (t === arguments[0] || r.innerText.includes(arguments[0])) return r; } return null;""", title),
                 5, f"no palette row {title!r}")
    row.click()
    s.wait(lambda: (state(s) or {}).get("title"), 15, f"{title} panel did not open")
    time.sleep(0.8)
    return state(s)


def close_panel(s: Session):
    if s.exists('aside.panel [aria-label="Close process panel"]'):
        s.find('aside.panel [aria-label="Close process panel"]').click()
        time.sleep(0.3)


def choose(s: Session, label: str, option: str):
    """A ChoiceField (by its aria-label = the setting's name) or a segmented row."""
    seg = s.js("return [...document.querySelectorAll('aside.panel .seg[role=radiogroup]')].find(g=>g.getAttribute('aria-label')===arguments[0])", label)
    if seg is not None:
        b = s.js("return [...arguments[0].querySelectorAll('button')].find(b=>b.innerText.trim()===arguments[1])", seg, option)
        assert b is not None, f"no option {option!r} in {label}"
        b.click()
    else:
        f = s.js("return [...document.querySelectorAll('aside.panel button.choice-field')].find(c=>c.getAttribute('aria-label')===arguments[0])", label)
        assert f is not None, f"no choice row {label!r}"
        f.click()
        s.wait(lambda: s.exists(".choice-list"), 3, f"{label} list didn't open")
        o = s.js("""for (const o of document.querySelectorAll('.choice-list .choice-option')) if (o.innerText.trim()===arguments[0]) return o;
            for (const o of document.querySelectorAll('.choice-list .choice-option')) if (o.innerText.trim().startsWith(arguments[0])) return o; return null""", option)
        if o is None:
            opts = s.texts(".choice-list .choice-option")
            s.key("esc")
            raise AssertionError(f"no option {option!r} in {label}: {opts}")
        o.click()
    time.sleep(0.4)


def options(s: Session, label: str) -> list[str]:
    f = s.js("return [...document.querySelectorAll('aside.panel button.choice-field')].find(c=>c.getAttribute('aria-label')===arguments[0])", label)
    assert f is not None, f"no choice row {label!r}"
    f.click()
    s.wait(lambda: s.exists(".choice-list"), 3)
    r = s.js("return [...document.querySelectorAll('.choice-list > *')].map(e=>(e.classList.contains('choice-group')?'## ':'')+e.innerText.trim())")
    s.key("esc")
    time.sleep(0.2)
    if s.exists(".choice-list"):
        f.click()
    return r


def set_number(s: Session, name: str, value):
    b = s.js("return [...document.querySelectorAll('aside.panel .bar-field')].find(c=>c.getAttribute('aria-label')===arguments[0])", name)
    assert b is not None, f"no number row {name!r}"
    dismiss_cards(s)
    b.dclick()
    inp = s.wait(lambda: s.js("return document.querySelector('aside.panel .bar-input')"), 3, "no bar input")
    s.key("ctrl+a")
    s.type(str(value))
    s.key("enter")
    time.sleep(0.4)


def toggle(s: Session, text: str, on: bool):
    l = s.js("return [...document.querySelectorAll('aside.panel label.prm-check')].find(l=>l.innerText.trim()===arguments[0])", text)
    assert l is not None, f"no toggle {text!r}"
    if bool(s.js("return arguments[0].querySelector('input').checked", l)) != on:
        l.find("input").click()
        time.sleep(0.4)


def preset(s: Session, name: str):
    choose(s, "Preset", name)


def button(s: Session, text: str, exact=True):
    b = s.js("""return [...document.querySelectorAll('aside.panel button')].find(b=>{const r=b.getBoundingClientRect();
        const t=b.innerText.trim(); return r.width>0 && (arguments[1]? t===arguments[0] : t.includes(arguments[0]))})""", text, exact)
    assert b is not None, f"no button {text!r}"
    return b


def page(s: Session, title_prefix: str, open_: bool = True):
    h = s.js("""return [...document.querySelectorAll('aside.panel .page-head')].find(h=>h.innerText.replace(/^[▸▾]\\s*/,'').trim().startsWith(arguments[0]))""", title_prefix)
    assert h is not None, f"no page {title_prefix!r}: {[p['t'] for p in state(s)['pages']]}"
    if (h.attr("aria-expanded") == "true") != open_:
        h.click()
        time.sleep(0.3)


def wait_ready(s: Session, timeout=240) -> dict:
    """Waits for the preview to finish (ready or failed); returns the state."""
    time.sleep(0.8)

    def done():
        st = state(s)
        t = st["status"]
        if "Rendering" in t or "Detecting" in t or t.startswith("Building") or "…" in t and "Choose" not in t:
            return None
        return st
    return s.wait(done, timeout, "preview did not finish", every=0.5)


def ready(st: dict) -> bool:
    return st["status"].startswith("●")


def read_report(s: Session) -> str | None:
    st = state(s)
    if st["report"] is not None:
        return st["report"]
    if not st["hasReport"]:
        return None
    page(s, "Report", True)
    return state(s)["report"]


def file_rows(s: Session) -> list[str]:
    s.switch_main()
    return s.js("""return [...document.querySelectorAll('aside.files .files-list .file-name, aside.files .files-list .name')].map(e=>e.innerText.trim())""") or \
        s.js("return (document.querySelector('aside.files .files-list')||{}).innerText||''").split("\n")


def open_names(s: Session) -> str:
    return s.js("return (document.querySelector('aside.files .files-list')||{}).innerText||''")


def apply_and_wait(s: Session, timeout=280, count=1) -> str:
    """Clicks Apply; waits until OPEN has `count` more rows; returns OPEN's text."""
    before = s.js("return document.querySelectorAll('aside.files .files-list > *').length")
    a = s.js("return [...document.querySelectorAll('aside.panel .panel-apply button.btn.primary')].find(b=>b.getBoundingClientRect().width>0)")
    assert a is not None, "no Apply button"
    assert not a.prop("disabled"), "Apply greyed"
    a.click()
    s.wait(lambda: s.js("return document.querySelectorAll('aside.files .files-list > *').length") >= before + count,
           timeout, "Apply opened no new file", every=0.5)
    time.sleep(1.5)
    return open_names(s)


def active_info(s: Session) -> str:
    return s.text("footer.status") or ""


def ensure_open(s: Session, path):
    if path.name not in open_names(s):
        app.open_file(s, path)


def dismiss_cards(s: Session):
    """Dismisses the job cards (failure toasts sit over the panel's lower rows)."""
    s.switch_main()
    s.js("document.querySelectorAll('.cards button').forEach(b=>{if(b.innerText.trim()==='Dismiss')b.click()})")
    time.sleep(0.2)
