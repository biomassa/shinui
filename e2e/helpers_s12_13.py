"""Helpers for the section 12 and 13 tests (pitch curves, formants, Praat panels)."""
from __future__ import annotations

import time

import app
from wd import Session


# --- data rows (curves, formants, snapshots) ---------------------------------------------------
def data_list(s: Session) -> list[dict]:
    return s.invoke("data_list")


def data_row(s: Session, name: str):
    return s.js("""return [...document.querySelectorAll('aside.files .data-row')]
        .find(r=>r.querySelector('.file-title').innerText.trim()===arguments[0])||null""", name)


def wait_data(s: Session, name: str, timeout: float = 150) -> dict:
    """Waits for a data row called `name`; returns its DataInfo."""
    return s.wait(lambda: next((d for d in data_list(s) if d["name"] == name), None) if data_row(s, name) else None,
                  timeout, f"no data row {name!r}")


def points(s: Session, did: int) -> list[list[float]]:
    return s.invoke("curve_points", {"id": did})


def extract_pitch(s: Session, file_name: str = "voice") -> dict:
    app.menu(s, "Process", "Pitch and Formants", "Extract Pitch Curve")
    return wait_data(s, f"{file_name} pitch")


def open_curve(s: Session, name: str) -> None:
    data_row(s, name).click()
    s.wait(lambda: s.exists(".curve-panel") and s.exists(".curve-graph"), 5, "curve editor didn't open")
    time.sleep(0.5)


def circles(s: Session) -> list[dict]:
    """Viewport centres of the drawn points."""
    return s.js("""return [...document.querySelectorAll('.curve-graph circle.curve-point')].map(c=>{
        const r=c.getBoundingClientRect(); return {x:r.left+r.width/2, y:r.top+r.height/2}})""")


def graph(s: Session) -> dict:
    return s.find(".curve-graph").rect


def panel_button(s: Session, label: str, css: str = ".panel"):
    b = s.js("""return [...document.querySelectorAll(arguments[1]+' button')].find(b=>b.innerText.trim()===arguments[0])||null""", label, css)
    assert b is not None, f"no {label!r} button in {css}"
    return b


# --- processes ---------------------------------------------------------------------------------
def open_process(s: Session, query: str, title: str | None = None) -> None:
    """Ctrl+K, type, pick the row whose title is `title` (or the first row)."""
    s.key("ctrl+k")
    s.wait(lambda: s.exists(".palette"), 3, "no palette")
    s.type(query)
    time.sleep(0.4)
    if title:
        row = s.wait(lambda: s.js("""const rs=[...document.querySelectorAll('.palette-row')], t=arguments[0].toLowerCase();
            const n=r=>r.innerText.split('\\n')[0].trim().toLowerCase();
            return rs.find(r=>n(r)===t)||rs.find(r=>n(r).includes(t))||null""", title), 5, f"no palette row {title!r}")
        row.click()
    else:
        s.key("enter")
    s.wait(lambda: s.exists(".panel .panel-title"), 10, "process panel didn't open")
    time.sleep(0.8)


def panel_title(s: Session) -> str:
    return (s.text(".panel .panel-title h2") or s.text(".panel .panel-title") or "").strip()


def rows(s: Session) -> dict[str, str]:
    """The panel's settings as label → shown value (choice text, number, ✓/✗ for checks)."""
    return s.js(r"""const out={};
      const P=document.querySelector('.panel .panel-params'); if(!P) return out;
      for (const r of P.querySelectorAll('.prm, .prm-oneline')) {
        if (r.closest('.prm')!==r && r.classList.contains('prm-oneline')===false) continue;
        const bar=r.querySelector('.bar-field');
        if (bar && !r.querySelector('.prm-label')) { const k=bar.getAttribute('aria-label'); if(k&&!(k in out)) out[k]=bar.querySelector('.bar-value').innerText.trim(); continue; }
        const lab=(r.querySelector('.prm-label span, .prm-label')||r.querySelector('span')||{}).innerText;
        if(!lab) continue;
        const key=lab.split('\n')[0].trim();
        let val=null;
        const chk=r.querySelector('input[type=checkbox]');
        const ch=r.querySelector('.choice-text'); const seg=r.querySelector('.seg .on, .seg [aria-checked=true]');
        const sel=r.querySelector('select'); const inp=r.querySelector('input.prm-text');
        if (r.classList.contains('prm-check') && chk) val=chk.checked?'on':'off';
        else if (ch) val=ch.innerText.trim();
        else if (seg) val=seg.innerText.trim();
        else if (sel) val=sel.options[sel.selectedIndex]?.text??'';
        else if (inp) val=inp.value;
        else { const t=r.innerText.split('\n').map(x=>x.trim()).filter(Boolean); val=t[t.length-1]; }
        if(!(key in out)) out[key]=val;
      }
      for (const c of P.querySelectorAll('label.prm-check')) {
        const k=c.innerText.trim(); const i=c.querySelector('input'); if(k&&i) out[k]=i.checked?'on':'off';
      }
      return out;""")


def set_bar(s: Session, name: str, value) -> None:
    """Double-clicks a bar field, types the value, Enter."""
    b = s.js("return [...document.querySelectorAll('.panel .bar-field')].find(b=>b.getAttribute('aria-label')===arguments[0])||null", name)
    assert b is not None, f"no bar field {name!r}"
    b.dclick()
    s.wait(lambda: s.exists(".panel .bar-input"), 3, f"{name}: no typing field")
    time.sleep(0.15)
    s.key("ctrl+a")
    s.type(str(value))
    s.key("enter")
    time.sleep(0.5)


def bar_value(s: Session, name: str) -> str | None:
    return rows(s).get(name)


def choose(s: Session, field, option: str) -> None:
    """Opens a ChoiceField (an Element of .choice-field or a row containing one) and picks `option`."""
    btn = s.js("const e=arguments[0];return e.matches('.choice-field')?e:e.querySelector('.choice-field')", field)
    btn.click()
    opt = s.wait(lambda: s.js("""return [...document.querySelectorAll('.choice-list .choice-option')]
        .find(o=>o.innerText.trim()===arguments[0])||null""", option), 3, f"no option {option!r}")
    opt.click()
    time.sleep(0.3)


def row_el(s: Session, label: str):
    return s.js(r"""return [...document.querySelectorAll('.panel .panel-params .prm, .panel .panel-params .prm-oneline')]
        .find(r=>{const l=r.querySelector('.prm-label span, .prm-label, span'); return l && l.innerText.split('\n')[0].trim()===arguments[0]})||null""", label)


def choose_row(s: Session, label: str, option: str) -> None:
    el = row_el(s, label)
    assert el is not None, f"no row {label!r}"
    b = s.js("return [...arguments[0].querySelectorAll('.seg button')].find(b=>b.innerText.trim()===arguments[1])||null", el, option)
    if b is not None:
        b.click()
        time.sleep(0.5)
        return
    choose(s, el, option)


def preset(s: Session) -> str:
    return (s.js("""const c=[...document.querySelectorAll('.panel .choice-text')].find(e=>/^Preset/.test(e.innerText)||true);
        const f=[...document.querySelectorAll('.panel .choice-field')].find(b=>b.closest('.panel-row')&&/Preset/.test(b.getAttribute('aria-label')||b.innerText));
        return f?f.querySelector('.choice-text').innerText:null""") or "").strip()


def preset_field(s: Session):
    return s.js("""return [...document.querySelectorAll('.panel .choice-field')].find(b=>/Preset/.test(b.getAttribute('aria-label')||'')||/^Preset/.test(b.innerText))||null""")


def pick_preset(s: Session, option: str) -> None:
    f = preset_field(s)
    assert f is not None, "no preset menu"
    if not s.exists(".choice-list"):
        f.click()
    o = s.wait(lambda: s.js("""return [...document.querySelectorAll('.choice-list .choice-option')]
        .find(o=>o.innerText.trim()===arguments[0])||null""", option), 3, f"no preset {option!r}")
    o.click()
    time.sleep(0.8)


def close_lists(s: Session) -> None:
    """Closes an open choice list without touching the panel (a click on the panel title)."""
    if s.exists(".choice-list"):
        t = s.js("return document.querySelector('.panel .panel-title')")
        if t:
            t.click()
        time.sleep(0.2)


def row_options(s: Session, label: str) -> list[str]:
    """The options of a choice row (drop-down or segmented)."""
    el = row_el(s, label)
    assert el is not None, f"no row {label!r}"
    seg = s.js("return [...arguments[0].querySelectorAll('.seg button')].map(b=>b.innerText.trim())", el)
    if seg:
        return seg
    el.find(".choice-field").click()
    s.wait(lambda: s.exists(".choice-list"), 3, f"{label}: list didn't open")
    o = s.js("return [...document.querySelectorAll('.choice-list .choice-option')].map(o=>o.innerText.trim())")
    close_lists(s)
    return o


def pick_option(s: Session, label: str, contains: str) -> str:
    """Picks the first option of a choice row (drop-down or segmented) containing `contains`."""
    el = row_el(s, label)
    assert el is not None, f"no row {label!r}"
    b = s.js("return [...arguments[0].querySelectorAll('.seg button')].find(b=>b.innerText.trim().includes(arguments[1]))||null", el, contains)
    if b is None and s.js("return !!arguments[0].querySelector('.seg')", el):
        raise AssertionError(f"{label}: no option with {contains!r}")
    if b is not None:
        name = b.text.strip()
        b.click()
    else:
        el.find(".choice-field").click()
        o = s.wait(lambda: s.js("""return [...document.querySelectorAll('.choice-list .choice-option')].find(o=>o.innerText.trim().includes(arguments[0]))||null""", contains), 3, f"{label}: no option with {contains!r}")
        name = o.text.strip()
        o.click()
    time.sleep(0.7)
    return name


def preset_options(s: Session) -> list[str]:
    f = preset_field(s)
    assert f is not None, "no preset menu"
    f.click()
    time.sleep(0.3)
    o = s.js("return [...document.querySelectorAll('.choice-list .choice-option')].map(o=>o.innerText.trim())")
    close_lists(s)
    return o


def close_panel(s: Session) -> None:
    b = s.js("return document.querySelector('.panel [aria-label=\"Close process panel\"]')")
    if b:
        b.click()
        time.sleep(0.3)


# --- node window -------------------------------------------------------------------------------
def nw_search_drag(s: Session, query: str, label: str, to: tuple[float, float]) -> dict:
    """Types into the node window's search, drags the result `label` onto the canvas at `to`
    (viewport px) with real X events; returns the new node."""
    inp = s.find(".nw-search input")
    inp.click()
    s.js("arguments[0].value='';arguments[0].dispatchEvent(new Event('input',{bubbles:true}))", inp)
    s.type(query)
    time.sleep(0.4)
    item = s.wait(lambda: s.js("""const es=[...document.querySelectorAll('.nw-list .nw-item')], t=arguments[0].toLowerCase();
        const n=e=>e.childNodes[0].textContent.trim().toLowerCase();
        return es.find(e=>n(e)===t)||es.find(e=>n(e).includes(t))||null""", label), 4, f"no {label!r} in the node list")
    before = {n["id"] for n in app.nodes(s)}
    s.xdrag(item, to)
    new = s.wait(lambda: [n for n in app.nodes(s) if n["id"] not in before] or None, 5, f"{label} drag added nothing")[0]
    s.js("const i=arguments[0];i.value='';i.dispatchEvent(new Event('input',{bubbles:true}))", inp)
    return new


def canvas_pt(s: Session, fx: float, fy: float) -> tuple[float, float]:
    r = s.find(".nw-canvas").rect
    return r["x"] + r["width"] * fx, r["y"] + r["height"] * fy


def node_choice(s: Session, nid: int, row_label: str, option: str) -> None:
    el = s.js(r"""return [...document.querySelectorAll('.nw-node[data-id="'+arguments[0]+'"] .prm-oneline')]
        .find(r=>r.querySelector('span').innerText.trim()===arguments[1])||null""", nid, row_label)
    assert el is not None, f"node {nid} has no row {row_label!r}"
    choose(s, el, option)


RENDER_NOTES: list[str] = []


def render(s: Session, timeout: float = 150) -> None:
    """Render (never Play preview); waits until nothing is rendering any more. A render to a new
    file makes that file the active one, and "Active file" Inputs then follow it, so "need
    render" isn't a usable end mark."""
    s.by_text("Render", ".nw-top .nw-render").click()
    time.sleep(1.5)
    s.wait(lambda: not s.exists(".nw-progress:not(.idle)") and not s.js(
        "return [...document.querySelectorAll('.nw-top button')].some(b=>b.innerText.trim()==='Stop'&&!b.disabled)"),
        timeout, "render didn't finish")
    time.sleep(0.8)
    st = s.js("const b=document.querySelector('.nw-top .nw-render');return [b.disabled, document.querySelector('.nw-status-line .nw-count')?.innerText]")
    RENDER_NOTES.append(f"after render: Render disabled={st[0]}, {st[1]!r}")


def raise_current(s: Session) -> None:
    """Raises the window WebDriver is driving to the top of the X stack (Xvfb has no WM, and
    switching windows in WebDriver doesn't raise them), so real X drags land on it."""
    import os
    import subprocess
    title = s.js("return document.title")
    env = {**os.environ, "DISPLAY": os.environ.get("SHINUI_E2E_DISPLAY", ":99")}
    ids = subprocess.run(["xdotool", "search", "--onlyvisible", "--name", f"^{title}$"], env=env,
                         capture_output=True, text=True).stdout.split()
    for w in ids:
        subprocess.run(["xdotool", "windowraise", w], env=env)
    time.sleep(0.2)


def wire(s: Session, from_id: int, to_css: str) -> None:
    """app.wire, then Insert when the window offers "Insert Analyse?" / "Insert Resynthesise?"."""
    app.wire(s, from_id, to_css)
    b = s.js("return [...document.querySelectorAll('button')].find(b=>b.innerText.trim()==='Insert')||null")
    if b:
        b.click()
        time.sleep(0.4)


def inlet_of(s: Session, nid: int, colour: str) -> int:
    """The index of a node's inlet whose border colour is `colour` (e.g. '#a6e3a1' for a curve)."""
    r = s.js("""const c=arguments[1];const el=document.createElement('i');el.style.color=c;document.body.append(el);
        const want=getComputedStyle(el).color; el.remove();
        const ps=[...document.querySelectorAll('.nw-node[data-id="'+arguments[0]+'"] .nw-port.in')];
        const i=ps.findIndex(p=>getComputedStyle(p).borderTopColor===want); return i<0?null:+ps[i].dataset.inlet""", nid, colour)
    assert r is not None, f"node {nid} has no inlet coloured {colour}"
    return r
