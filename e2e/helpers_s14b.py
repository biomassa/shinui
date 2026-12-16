"""Process panel helpers for the section 14 (part 2) tests."""
from __future__ import annotations

import time
from pathlib import Path

import app
from wd import Session


def open_process(s: Session, title: str, wait: float = 20) -> None:
    """Ctrl+K, type the title, click the matching row; waits for the panel."""
    s.switch_main()
    if s.exists(".panel"):
        close_panel(s)
    s.key("ctrl+k")
    s.wait(lambda: s.exists(".palette input"), 5, "no palette")
    s.find(".palette input").type(title)
    row = s.wait(lambda: s.js("""for (const r of document.querySelectorAll('.palette .palette-row')) {
        const t=r.firstElementChild ? r.firstElementChild.innerText.trim() : r.innerText.split('\\n')[0].trim();
        if (t===arguments[0]) return r; } return null""", title), 5, f"no palette row {title!r}")
    row.click()
    s.wait(lambda: title in (s.text(".panel .panel-title") or ""), wait, f"panel {title!r} did not open")
    time.sleep(0.8)


def close_panel(s: Session) -> None:
    b = s.js("return document.querySelector('.panel [aria-label=\"Close process panel\"]')")
    if b:
        b.click()
        time.sleep(0.3)


def panel_text(s: Session) -> str:
    return s.text(".panel") or ""


def rows(s: Session) -> dict:
    """name → value for every visible row of the panel: bars (number), choices (label text),
    checkboxes (bool), text inputs (str), pickers ("pick:<button text>")."""
    return s.js("""const out={}; const p=document.querySelector('.panel'); if(!p) return out;
      const vis=e=>{const r=e.getBoundingClientRect();return r.width>0&&r.height>0};
      for (const b of p.querySelectorAll('.bar-field')) if(vis(b)) out[b.getAttribute('aria-label')]=+b.getAttribute('aria-valuenow');
      for (const c of p.querySelectorAll('.choice-field')) if(vis(c)) out[c.getAttribute('aria-label')]=c.querySelector('.choice-text').innerText.trim();
      for (const l of p.querySelectorAll('label.prm-check')) if(vis(l)) out[l.innerText.trim()]=l.querySelector('input').checked;
      for (const g of p.querySelectorAll('.seg[role=radiogroup]')) if(vis(g)) { const on=g.querySelector('.on'); out[g.getAttribute('aria-label')]=on?on.innerText.trim():null; }
      for (const d of p.querySelectorAll('.prm')) { if(!vis(d)) continue; const lab=d.querySelector('.prm-label');
        const inp=d.querySelector('input.prm-text'); const pick=d.querySelector('.prm-pick');
        if(lab&&inp) out[lab.innerText.trim()]=inp.value; else if(lab&&pick&&!(lab.innerText.trim() in out)) out[lab.innerText.trim()]='pick:'+pick.innerText.trim(); }
      return out;""")


def row_names(s: Session) -> list[str]:
    return list(rows(s).keys())


def choice_el(s: Session, name: str):
    el = s.js("""for (const c of document.querySelectorAll('.panel .choice-field')) if (c.getAttribute('aria-label')===arguments[0]) return c; return null""", name)
    assert el is not None, f"no choice row {name!r}; rows: {row_names(s)}"
    return el


def options(s: Session, name: str) -> list[dict]:
    """The options of a choice row: [{label, group}] (opens and closes the list)."""
    choice_el(s, name).click()
    s.wait(lambda: s.exists(".choice-list"), 3, f"{name} list did not open")
    r = s.js("""const out=[]; let g=null;
      for (const e of document.querySelector('.choice-list').children) {
        if (e.classList.contains('choice-group')) g=e.innerText.trim();
        else if (e.classList.contains('choice-option')) out.push({label:e.innerText.trim(), group:g}); }
      return out""")
    s.key("esc")
    time.sleep(0.2)
    if s.exists(".choice-list"):
        s.find(".panel .panel-title").click()
    return r


def choose(s: Session, name: str, label: str, group: str | None = None, settle: float = 0.6) -> None:
    choice_el(s, name).click()
    s.wait(lambda: s.exists(".choice-list"), 3, f"{name} list did not open")
    el = s.js("""const [t,g]=arguments; let cur=null;
      for (const e of document.querySelector('.choice-list').children) {
        if (e.classList.contains('choice-group')) cur=e.innerText.trim();
        else if (e.innerText.trim()===t && (g===null || (cur||'').toLowerCase()===g.toLowerCase())) return e; }
      return null""", label, group)
    assert el is not None, f"{name}: no option {label!r}" + (f" in {group}" if group else "")
    el.click()
    time.sleep(settle)


def preset(s: Session, label: str, group: str | None = "Factory") -> None:
    choose(s, "Preset", label, group, settle=1.0)


def set_bar(s: Session, name: str, value) -> None:
    el = s.js("""for (const b of document.querySelectorAll('.panel .bar-field')) if (b.getAttribute('aria-label')===arguments[0]) return b; return null""", name)
    assert el is not None, f"no number row {name!r}; rows: {row_names(s)}"
    el.dclick()
    inp = s.wait(lambda: s.js("return document.querySelector('.panel .bar-input')"), 3, f"{name}: no input")
    s.js("arguments[0].value=''", inp)
    s.type(str(value))
    s.key("enter")
    time.sleep(0.5)


def toggle(s: Session, name: str, on: bool = True) -> None:
    lab = s.js("""for (const l of document.querySelectorAll('.panel label.prm-check')) if (l.innerText.trim()===arguments[0]) return l; return null""", name)
    assert lab is not None, f"no toggle {name!r}; rows: {row_names(s)}"
    if s.js("return arguments[0].querySelector('input').checked", lab) != on:
        lab.find("input").click()
        time.sleep(0.6)


def notes(s: Session) -> list[str]:
    return s.js("return [...document.querySelectorAll('.panel .prm-note-line')].filter(e=>e.getBoundingClientRect().height>0).map(e=>e.innerText.trim())")


def groups(s: Session) -> list[str]:
    """Headings (prm-group) and page heads, as shown (text-transform ignored)."""
    return s.js("return [...document.querySelectorAll('.panel .prm-group, .panel .page-head')].filter(e=>e.getBoundingClientRect().height>0).map(e=>e.textContent.replace(/[▾▸]/g,'').trim())")


def status(s: Session) -> str:
    return (s.text(".panel .preview-status") or "").strip()


def button(s: Session, label: str):
    return s.js("""for (const b of document.querySelectorAll('.panel button')) if (b.innerText.trim()===arguments[0] && b.getBoundingClientRect().height>0) return b; return null""", label)


def apply_btn(s: Session):
    return s.js("const b=document.querySelector('.panel .panel-apply .btn.primary'); return b && b.getBoundingClientRect().height>0 ? b : null")


def apply_state(s: Session) -> dict | None:
    return s.js("const b=document.querySelector('.panel .panel-apply .btn.primary'); if(!b||b.getBoundingClientRect().height===0) return null; return {label:b.innerText.trim(), enabled:!b.disabled}")


def preview_btn_state(s: Session) -> dict | None:
    return s.js("""for (const b of document.querySelectorAll('.panel button')) if (/Play preview|Stop preview/.test(b.innerText) && b.getBoundingClientRect().height>0) return {enabled:!b.disabled};
      return null""")


def wait_ready(s: Session, timeout: float = 240) -> str:
    """Waits for the preview to finish: ready (● …) or failed; returns the status text."""
    def done():
        st = s.js("const e=document.querySelector('.panel .preview-status'); return e ? [e.className, e.innerText.trim()] : null")
        if st and ("ready" in st[0] or "failed" in st[0]):
            return st
        return None
    st = s.wait(done, timeout, "preview did not finish", every=0.5)
    assert "failed" not in st[0], f"preview failed: {st[1]}"
    return st[1]


def report(s: Session) -> str:
    """The Report section's text (opens it)."""
    head = s.js("""for (const b of document.querySelectorAll('.panel .page-head')) if (b.textContent.replace(/[▾▸]/g,'').trim()==='Report') return b; return null""")
    if head is None:
        return ""
    if head.attr("aria-expanded") != "true":
        head.click()
        time.sleep(0.3)
    return s.text(".panel .report-text") or ""


def has_picture(s: Session) -> bool:
    return s.exists(".panel .pic-thumb")


def open_names(s: Session) -> list[str]:
    """Names of the files in OPEN (first line of each row)."""
    return s.js("""const l=document.querySelector('aside.files .files-list'); if(!l) return [];
      return [...l.children].map(e=>(e.innerText||'').split('\\n')[0].trim()).filter(Boolean)""")


def open_tab(s: Session) -> None:
    s.js("[...document.querySelectorAll('aside.files .side-tabs button')].find(b=>/^OPEN/.test(b.innerText)).click()")
    time.sleep(0.2)


def active_info(s: Session) -> str:
    return (s.text("footer.status") or "").split("\n")[0]


def do_apply(s: Session, timeout: float = 300, new: bool = True) -> list[str]:
    """Clicks Apply; waits for the OPEN list to grow; returns the new names."""
    open_tab(s)
    before = open_names(s)
    if new:
        nb = s.js("""const g=document.querySelector('.panel .seg[aria-label="Apply to"]'); if(!g) return null;
          return [...g.querySelectorAll('button')].find(b=>b.innerText.trim()==='New buffer')""")
        if nb is not None and nb.attr("aria-checked") != "true" and nb.enabled:
            nb.click()
    # never play anything (the null sink was not trusted on 2026-12-15)
    pa = s.js("""for (const l of document.querySelectorAll('.panel label.prm-check')) if (l.innerText.trim()==='Play after Apply') return l.querySelector('input'); return null""")
    if pa is not None and pa.prop("checked"):
        pa.click()
        time.sleep(0.2)
    dismiss_cards(s)
    b = apply_btn(s)
    assert b is not None and b.enabled, f"Apply not available: {apply_state(s)}"
    b.click()
    s.wait(lambda: len(open_names(s)) > len(before), timeout, "Apply opened no file", every=0.5)
    time.sleep(2)
    after = open_names(s)
    return [n for n in after if n not in before] or after[len(before):]


def buffers(s: Session) -> list[dict]:
    return s.invoke("list_buffers") or []


def channels_of(s: Session, name: str):
    for b in s.invoke("list_buffers") or []:
        if b.get("name") == name:
            return b.get("channels")
    return None


def pick_file(s: Session, picker_label: str, path) -> dict:
    """Clicks a picker row's button with the dialog answered by path; returns the dialog log entry."""
    s.clear_answers()
    s.dialogs()
    s.answer(str(path) if path is not None else None)
    el = s.js("""for (const d of document.querySelectorAll('.panel .prm')) { const l=d.querySelector('.prm-label');
        if (l && l.innerText.trim().startsWith(arguments[0])) { const b=d.querySelector('.prm-pick'); if (b) return b; } } return null""", picker_label)
    assert el is not None, f"no picker {picker_label!r}"
    el.click()
    time.sleep(0.8)
    log = s.dialogs()
    s.clear_answers()
    return log[-1] if log else {}


def choose_any(s: Session, name: str, label: str, group: str | None = None, settle: float = 0.6) -> None:
    """A choice row shown as a drop-down or as segmented buttons."""
    seg = s.js("""for (const g of document.querySelectorAll('.panel .seg[role=radiogroup]')) if (g.getAttribute('aria-label')===arguments[0]) return g; return null""", name)
    if seg is not None:
        b = s.js("return [...arguments[0].querySelectorAll('button')].find(b=>b.innerText.trim()===arguments[1])||null", seg, label)
        assert b is not None, f"{name}: no option {label!r}"
        b.click()
        time.sleep(settle)
        return
    choose(s, name, label, group, settle)


def seg_options(s: Session, name: str) -> list[str]:
    return s.js("""for (const g of document.querySelectorAll('.panel .seg[role=radiogroup]')) if (g.getAttribute('aria-label')===arguments[0])
        return [...g.querySelectorAll('button')].map(b=>b.innerText.trim()); return null""", name)


def any_options(s: Session, name: str) -> list[str]:
    o = seg_options(s, name)
    return o if o is not None else [x["label"] for x in options(s, name)]


def select_options(s: Session, label: str) -> list[dict]:
    return s.js("""const e=document.querySelector('.panel select[aria-label="'+arguments[0]+'"]'); if(!e) return null;
      return [...e.options].map(o=>({value:o.value,label:o.text,disabled:o.disabled,selected:o.selected}))""", label)


def select_value(s: Session, label: str, value: str) -> None:
    """Native <select> popups can't be driven; set the value and fire change, as the popup would."""
    s.js("""const e=document.querySelector('.panel select[aria-label="'+arguments[0]+'"]'); e.value=arguments[1];
      e.dispatchEvent(new Event('change',{bubbles:true}))""", label, value)
    time.sleep(0.8)


def app_pids(s: Session) -> set[int]:
    """The driver's descendant processes (the app, Praat, Python)."""
    import os
    kids: dict[int, list[int]] = {}
    for d in os.listdir("/proc"):
        if d.isdigit():
            try:
                pp = int(open(f"/proc/{d}/stat").read().rsplit(")", 1)[1].split()[1])
                kids.setdefault(pp, []).append(int(d))
            except Exception:
                pass
    out, todo = set(), [s.driver.pid]
    while todo:
        p = todo.pop()
        for c in kids.get(p, []):
            if c not in out:
                out.add(c)
                todo.append(c)
    return out


def my_streams(s: Session) -> list[dict]:
    """This session's playback streams that are running (pw-dump node state)."""
    import json as _j
    import subprocess
    mine = app_pids(s)
    objs = _j.loads(subprocess.run(["pw-dump"], capture_output=True, text=True).stdout or "[]")
    clients = {}
    for o in objs:
        if o.get("type", "").endswith(":Client"):
            p = (o.get("info") or {}).get("props") or {}
            clients[o["id"]] = int(p.get("application.process.id") or p.get("pipewire.sec.pid") or 0)
    out = []
    for o in objs:
        info = o.get("info") or {}
        p = info.get("props") or {}
        if o.get("type", "").endswith(":Node") and p.get("media.class") == "Stream/Output/Audio":
            pid = int(p.get("application.process.id") or 0) or clients.get(int(p.get("client.id") or -1), 0)
            if pid in mine and info.get("state") == "running":
                out.append({"node": o["id"], "pid": pid, "state": info.get("state")})
    return out


def expand_pages(s: Session) -> None:
    """Opens every collapsed settings page (not the Report)."""
    for _ in range(10):
        b = s.js("""return [...document.querySelectorAll('.panel .panel-params .page-head')].find(e=>e.getAttribute('aria-expanded')==='false'&&e.getBoundingClientRect().height>0)||null""")
        if b is None:
            return
        b.click()
        time.sleep(0.3)


def row_order(s: Session) -> list[str]:
    """Visible row names in screen order."""
    return s.js("""const out=[]; const p=document.querySelector('.panel .panel-params'); if(!p) return out;
      for (const e of p.querySelectorAll('.bar-field, .choice-field, .seg[role=radiogroup], label.prm-check, select')) {
        if (e.getBoundingClientRect().height===0) continue;
        out.push(e.tagName==='LABEL' ? e.innerText.trim() : e.getAttribute('aria-label')); }
      return out""")


def dismiss_cards(s: Session) -> list[str]:
    """Dismisses the failure/info cards (bottom right), which can sit over the panel's Apply button.
    Returns their texts."""
    texts = s.js("return [...document.querySelectorAll('.cards button')].filter(b=>b.innerText.trim()==='Dismiss').map(b=>b.parentElement.parentElement.innerText.trim())")
    for _ in range(10):
        b = s.js("return [...document.querySelectorAll('.cards button')].find(b=>b.innerText.trim()==='Dismiss')||null")
        if b is None:
            break
        s.js("arguments[0].click()", b)
        time.sleep(0.2)
    return texts or []
