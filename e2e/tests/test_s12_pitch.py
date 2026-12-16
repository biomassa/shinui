"""12. Pitch curves and formants (L), including the node window part."""
import time
from pathlib import Path

import app
import helpers_s12_13 as h
from fixtures import FIX, make_all
from harness import Partial, check, eq, has

PROFILE = "s12"
F = {}
P = "Pitch curves"
FO = "Formants"
NW = "In the node window"

MANUAL = {
    ("12", "A file Input that isn't open", "In the node window"): "unclear how to make one: an Input offers only open files, OPEN's curves and a curve file",
}


def setup(s):
    if not F:
        F.update(make_all())


def buffers(s):
    return s.invoke("list_buffers")


def start(s, key="voice"):
    """A fresh state: everything closed, `key` open, its pitch curve extracted."""
    reset(s)
    app.open_file(s, F[key])


def reset(s):
    """Closes every data row and file without saving."""
    s.key("esc")
    for d in h.data_list(s):
        s.invoke("data_close", {"id": d["id"]})
    # close files through the UI's own Close so its state stays in step
    for _ in range(len(buffers(s))):
        s.clear_answers()
        s.answer("Don't save")
        if s.exists("canvas.wave"):
            app.focus_wave(s)
        s.key("ctrl+w")
        time.sleep(0.4)
    s.clear_answers()
    s.wait(lambda: not buffers(s), 5, "files didn't close")
    time.sleep(0.3)


def with_curve(s):
    start(s)
    d = h.extract_pitch(s)
    h.open_curve(s, "voice pitch")
    return d


# --- Pitch curves ------------------------------------------------------------------------------
@check("12", "Process ▸ Pitch and Formants ▸ Extract Pitch Curve", P, timeout=180)
def extract_row(s):
    start(s)
    d = h.extract_pitch(s)
    eq(d["kind"], "curve", "kind")
    names = s.js("return [...document.querySelectorAll('aside.files .file-row')].map(r=>r.querySelector('.file-title').innerText.trim())")
    i = names.index("voice.wav")
    eq(names[i + 1], "voice pitch", "row right under the file")
    has(s.js("return [...document.querySelectorAll('aside.files .data-row')].map(r=>r.classList.contains('data-row'))"), True)


@check("12", "Click the row → curve over the dimmed waveform", P, timeout=180)
def curve_view(s):
    with_curve(s)
    g, w, p = h.graph(s), s.find("canvas.wave").rect, s.find(".curve-panel").rect
    assert g["y"] >= w["y"] - 2 and g["y"] + g["height"] <= w["y"] + w["height"] + 2 and abs(g["x"] - w["x"]) < 80, f"graph {g} not over the waveform {w}"
    assert s.exists(".curve-graph rect.curve-dim"), "no dimming layer"
    op = s.js("const r=document.querySelector('.curve-graph rect.curve-dim');const c=getComputedStyle(r);return [c.fill,c.fillOpacity,c.opacity]")
    assert op[0] not in ("none", "transparent"), f"dim layer has no fill: {op}"
    assert p["x"] >= g["x"] + g["width"] - 2, f"table panel not on the right: {p} vs graph {g}"
    assert len(s.find_all(".curve-row")) > 3, "table empty"
    assert len(h.circles(s)) > 3, "no points drawn"


@check("12", "Drag points (time and Hz)", P, timeout=180)
def drag_point(s):
    d = with_curve(s)
    before = h.points(s, d["id"])
    c = h.circles(s)
    k = len(c) // 2
    s.drag((c[k]["x"], c[k]["y"]), (c[k]["x"] + 6, c[k]["y"] - 60))
    time.sleep(0.5)
    after = h.points(s, d["id"])
    eq(len(after), len(before), "point count")
    changed = [(a, b) for a, b in zip(before, after) if a != b]
    assert len(changed) == 1, f"{len(changed)} points changed"
    (t0, hz0), (t1, hz1) = changed[0]
    assert hz1 > hz0 * 1.05, f"Hz didn't go up: {hz0} → {hz1}"
    assert t1 != t0, f"time didn't move: {t0}"


@check("12", "Double-click adds a point; right-click removes one", P, timeout=180)
def add_remove(s):
    d = with_curve(s)
    n0 = len(h.points(s, d["id"]))
    g = h.graph(s)
    c = h.circles(s)
    # a spot between two points, well above the line
    x = (c[2]["x"] + c[3]["x"]) / 2
    s.click_at(x, g["y"] + 40, count=2)
    time.sleep(0.5)
    eq(len(h.points(s, d["id"])), n0 + 1, "points after double-click")
    c = h.circles(s)
    s.click_at(c[5]["x"], c[5]["y"], button=2)
    time.sleep(0.5)
    eq(len(h.points(s, d["id"])), n0, "points after right-click")


@check("12", "Drag to the bottom edge = no pitch", P, timeout=180)
def unvoice(s):
    d = with_curve(s)
    c = h.circles(s)
    g = h.graph(s)
    k = len(c) // 3
    s.drag((c[k]["x"], c[k]["y"]), (c[k]["x"], g["y"] + g["height"] - 3))
    time.sleep(0.5)
    pts = h.points(s, d["id"])
    zero = [i for i, p in enumerate(pts) if p[1] <= 0]
    eq(len(zero), 1, "unvoiced points")
    # the table shows "—" for it
    s.js("""const t=document.querySelector('.curve-table'); t.scrollTop=arguments[0]*24-40; t.dispatchEvent(new Event('scroll'))""", zero[0])
    time.sleep(0.3)
    cells = s.js("return [...document.querySelectorAll('.curve-row')].map(r=>r.innerText.replace(/\\s+/g,' ').trim())")
    assert any(x.endswith("—") for x in cells), f"no — in the table: {cells[:8]}"


@check("12", "Ctrl+Z / Ctrl+Shift+Z undo / redo the curve", P, timeout=180)
def undo_redo(s):
    d = with_curve(s)
    p0 = h.points(s, d["id"])
    c = h.circles(s)
    s.click_at(c[4]["x"], c[4]["y"], button=2)
    time.sleep(0.4)
    p1 = h.points(s, d["id"])
    eq(len(p1), len(p0) - 1, "after removing")
    s.key("ctrl+z")
    time.sleep(0.4)
    eq(h.points(s, d["id"]), p0, "after Ctrl+Z")
    s.key("ctrl+shift+z")
    time.sleep(0.4)
    eq(h.points(s, d["id"]), p1, "after Ctrl+Shift+Z")


@check("12", "Delete removes the selected point", P, timeout=180)
def delete_point(s):
    d = with_curve(s)
    frames0 = buffers(s)[0]["frames"]
    p0 = h.points(s, d["id"])
    c = h.circles(s)
    s.click_at(c[6]["x"], c[6]["y"])
    time.sleep(0.3)
    s.key("delete")
    time.sleep(0.4)
    eq(len(h.points(s, d["id"])), len(p0) - 1, "points after Delete")
    s.key("delete")  # nothing selected now: still never the audio
    time.sleep(0.4)
    eq(buffers(s)[0]["frames"], frames0, "audio frames")


@check("12", "Esc = Done", P, timeout=180)
def esc_done(s):
    with_curve(s)
    s.key("esc")
    s.wait(lambda: not s.exists(".curve-panel"), 3, "Esc didn't close the curve editor")


@check("12", "Audio edit menus are greyed while the curve is open", P, timeout=180)
def menus_greyed(s):
    start(s)
    h.extract_pitch(s)
    app.focus_wave(s)
    s.key("ctrl+a")
    time.sleep(0.2)
    labels = [("Edit", "Cut"), ("Edit", "Copy"), ("Edit", "Delete"), ("Edit", "Copy to New File")]
    on = {l: app.menu_item(s, *l)["enabled"] for l in labels}
    assert all(on.values()), f"not enabled before: {on}"
    h.open_curve(s, "voice pitch")
    off = {l: app.menu_item(s, *l)["enabled"] for l in labels}
    assert not any(off.values()), f"enabled while the curve is open: {off}"
    rev = app.menu_item(s, "Process", "Reverse")["enabled"]
    assert not rev, "Process ▸ Reverse enabled while the curve is open"
    s.key("esc")


@check("12", "Transform… → pick one → Preview", P, timeout=180)
def transform(s):
    d = with_curve(s)
    p0 = h.points(s, d["id"])
    h.panel_button(s, "Transform…", ".curve-panel").click()
    s.wait(lambda: s.exists(".curve-transforms .proc-row"), 5, "no transform list")
    names = s.texts(".curve-transforms .proc-row")
    failed = {}
    ok = None
    for k, name in enumerate(names):
        if k:
            s.find('.curve-panel [aria-label="Back"]').click()
            time.sleep(0.3)
            if not s.exists(".curve-transforms .proc-row"):
                s.find('.curve-panel [aria-label="Back"]').click()
                time.sleep(0.3)
        s.find_all(".curve-transforms .proc-row")[k].click()
        s.wait(lambda: s.by_text("Preview", ".curve-panel button", exact=True), 5, "no Preview")
        h.panel_button(s, "Preview", ".curve-panel").click()
        try:
            s.wait(lambda: s.exists(".curve-graph path.curve-preview") or s.exists(".curve-panel .prm-note-line.failed"), 60, "nothing")
        except AssertionError:
            failed[name] = "no preview after 60 s"
            continue
        if s.exists(".curve-graph path.curve-preview"):
            ok = name
            break
        failed[name] = s.text(".curve-panel .prm-note-line.failed")
    TRANSFORM_FAILURES.update(failed)
    assert ok, f"no transform previewed: {failed}"
    dash = s.js("return getComputedStyle(document.querySelector('.curve-graph path.curve-preview')).strokeDasharray")
    assert dash and dash != "none", f"preview not dashed: {dash}"
    eq(h.points(s, d["id"]), p0, "curve changed by Preview")
    h.panel_button(s, "Apply", ".curve-panel").click()
    s.wait(lambda: h.points(s, d["id"]) != p0, 60, "Apply changed nothing")
    s.wait(lambda: not s.exists(".curve-graph path.curve-preview"), 5, "preview still shown after Apply")
    s.key("ctrl+z")
    time.sleep(0.5)
    eq(h.points(s, d["id"]), p0, "after one Ctrl+Z")


TRANSFORM_FAILURES = {}
NAMES = {}


def saved_curve(s, d, name):
    p = FIX / f"{name}.txt"
    if p.exists():
        p.unlink()
    s.clear_answers()
    s.answer(str(p))
    h.panel_button(s, "Save Curve…", ".curve-panel").click()
    s.wait(lambda: p.exists(), 5, "curve not saved")
    s.clear_answers()
    return p


@check("12", "Loaded curves: Transform greyed", P, timeout=180)
def loaded_greyed(s):
    d = with_curve(s)
    p = saved_curve(s, d, "loaded1")
    s.key("esc")
    s.answer(str(p))
    app.menu(s, "Process", "Pitch and Formants", "Load Pitch Curve…")
    s.wait(lambda: s.exists(".curve-panel") and "loaded1" in (s.text(".curve-panel .panel-crumb") or ""), 10, "loaded curve not opened")
    b = h.panel_button(s, "Transform…", ".curve-panel")
    assert not b.enabled, "Transform… enabled on a loaded curve"
    has(s.text(".curve-panel"), "Transforms need a curve extracted from audio.", "note")
    eq(b.attr("title"), "Transforms need a curve extracted from audio.", "tooltip")


@check("12", "Save Curve… / Load Pitch Curve…", P, timeout=180)
def save_load(s):
    d = with_curve(s)
    p0 = h.points(s, d["id"])
    p = saved_curve(s, d, "saved1")
    lines = [l.split() for l in p.read_text().splitlines() if l.strip()]
    eq(len(lines), len(p0), "lines in the text file")
    assert all(len(l) == 2 for l in lines), "not 'time value' lines"
    assert abs(float(lines[3][0]) - p0[3][0]) < 1e-6 and abs(float(lines[3][1]) - p0[3][1]) < 1e-6, f"line 4 {lines[3]} vs {p0[3]}"
    s.key("esc")
    s.answer(str(p))
    app.menu(s, "Process", "Pitch and Formants", "Load Pitch Curve…")
    new = h.wait_data(s, "saved1", 10)
    pts = h.points(s, new["id"])
    eq(len(pts), len(p0), "loaded points")
    assert all(abs(a[0] - b[0]) < 1e-6 and abs(a[1] - b[1]) < 1e-6 for a, b in zip(pts, p0)), "loaded points differ"


@check("12", "Table edits in the curve editor", P, timeout=180)
def table_edit(s):
    d = with_curve(s)
    cell = s.js("return document.querySelectorAll('.curve-row')[2].querySelectorAll('.curve-cell')[1]")
    cell.dclick()
    inp = s.wait(lambda: s.js("return document.querySelector('.curve-row input.curve-input')"), 3, "no cell editor")
    time.sleep(0.2)
    s.key("ctrl+a")
    s.type("333")
    s.key("enter")
    time.sleep(0.5)
    eq(round(h.points(s, d["id"])[2][1], 3), 333.0, "Hz after table edit")
    eq(s.js("return document.querySelectorAll('.curve-row')[2].innerText.replace(/\\s+/g,' ').trim().split(' ')[1]"), "333.0", "table cell")
    cell = s.js("return document.querySelectorAll('.curve-row')[2].querySelectorAll('.curve-cell')[0]")
    t2 = h.points(s, d["id"])[2][0]
    t_new = round((h.points(s, d["id"])[1][0] + t2) / 2, 3)
    cell.dclick()
    s.wait(lambda: s.js("return document.querySelector('.curve-row input.curve-input')"), 3, "no time cell editor")
    time.sleep(0.2)
    s.key("ctrl+a")
    s.type(str(t_new))
    s.key("enter")
    time.sleep(0.5)
    assert abs(h.points(s, d["id"])[2][0] - t_new) < 1e-6, f"time after table edit: {h.points(s, d['id'])[2]}"


@check("12", "Closing an edited curve or quitting asks", P, timeout=180)
def close_asks(s):
    d = with_curve(s)
    c = h.circles(s)
    s.click_at(c[3]["x"], c[3]["y"], button=2)
    time.sleep(0.4)
    s.key("esc")
    s.dialogs()
    s.answer("Cancel")
    h.data_row(s, "voice pitch").rclick()
    time.sleep(0.2)
    app.click_menu_label(s, "Close")
    time.sleep(0.5)
    log = s.dialogs()
    assert any(x["kind"] == "message" and x["message"] == "Save changes to voice pitch?" for x in log), f"no question on Close: {log}"
    assert h.data_row(s, "voice pitch") is not None, "row closed after Cancel"
    s.answer("Cancel")
    s.key("ctrl+q")
    time.sleep(0.8)
    log = s.dialogs()
    assert any("voice pitch" in (x.get("message") or "") or "unsaved" in (x.get("message") or "") for x in log), f"no question on Quit: {log}"
    msgs = [x.get("message") for x in log]
    if not any(m == "Save changes to voice pitch?" for m in msgs):
        raise Partial(f"checked: Close asks \"Save changes to voice pitch?\"; Quit asked {msgs!r} instead of that line")


# --- Formants ----------------------------------------------------------------------------------
def extract_formants(s, unit="Pitch Bands"):
    app.menu(s, "Process", "Pitch and Formants", f"Extract Formants ({unit})…")
    s.wait(lambda: s.by_text(f"Extract Formants ({unit})", ".panel h2"), 5, "no band panel")
    h.panel_button(s, "Extract").click()
    return h.wait_data(s, "voice formants")


@check("12", "Extract Formants (Pitch Bands)…", FO, timeout=180)
def formants_pitch(s):
    start(s)
    app.menu(s, "Process", "Pitch and Formants", "Extract Formants (Pitch Bands)…")
    s.wait(lambda: s.by_text("Extract Formants (Pitch Bands)", ".panel h2"), 5, "no band panel")
    has(s.text(".panel"), "Bands per octave")
    h.panel_button(s, "Extract").click()
    d = h.wait_data(s, "voice formants")
    eq(d["kind"], "formants", "kind")
    h.data_row(s, "voice formants").click()
    s.wait(lambda: s.exists("canvas.formant-picture"), 5, "no heat map")
    nonblank = s.js("""const c=document.querySelector('canvas.formant-picture');const x=c.getContext('2d').getImageData(0,0,c.width,c.height).data;
        let n=0;for(let i=3;i<x.length;i+=4*97) if(x[i]>0) n++; return n""")
    assert nonblank > 10, "heat map is empty"


@check("12", "Extract Formants (Frequency Bands)…", FO, timeout=180)
def formants_freq(s):
    start(s)
    app.menu(s, "Process", "Pitch and Formants", "Extract Formants (Frequency Bands)…")
    s.wait(lambda: s.by_text("Extract Formants (Frequency Bands)", ".panel h2"), 5, "no band panel")
    has(s.text(".panel"), "Channels per band")
    h.panel_button(s, "Extract").click()
    d = h.wait_data(s, "voice formants")
    eq(d["kind"], "formants", "kind")
    h.data_row(s, "voice formants").click()
    s.wait(lambda: s.exists("canvas.formant-picture"), 5, "no heat map")


@check("12", "Freeze Formant Snapshot at Cursor", FO, timeout=240)
def snapshot(s):
    start(s)
    app.focus_wave(s, 0.5)  # cursor at 1.5 s
    n0 = len(h.data_list(s))
    app.menu(s, "Process", "Pitch and Formants", "Freeze Formant Snapshot at Cursor")
    snap = s.wait(lambda: next((d for d in h.data_list(s) if d["kind"] == "snapshot"), None), 150, "no snapshot row")
    import re
    assert re.fullmatch(r"voice @ \d+:\d\d\.\d", snap["name"]), f"name {snap['name']!r}"
    assert snap["name"].endswith("0:01.5") or snap["name"].endswith("0:01.4"), f"time in the name: {snap['name']}"
    kinds = sorted(d["kind"] for d in h.data_list(s))
    has(kinds, "formants", "extracted formants first")
    h.data_row(s, snap["name"]).click()
    s.wait(lambda: s.exists("canvas.formant-picture"), 5, "no envelope picture")
    # with formants covering the cursor: reused (no second formants row)
    nf = len([d for d in h.data_list(s) if d["kind"] == "formants"])
    app.focus_wave(s, 0.7)
    app.menu(s, "Process", "Pitch and Formants", "Freeze Formant Snapshot at Cursor")
    s.wait(lambda: len([d for d in h.data_list(s) if d["kind"] == "snapshot"]) == 2, 60, "second snapshot missing")
    eq(len([d for d in h.data_list(s) if d["kind"] == "formants"]), nf, "formant rows after the second snapshot (reuse)")
    raise Partial("checked: name, extracts formants first, reuses them, a picture; not checked: that the picture is an envelope line (eyes)")


@check("12", "Formants Put panel", FO, timeout=240)
def formants_put_panel(s):
    start(s)
    h.open_process(s, "formants put", "formants / put (replace)")
    has(s.text(".panel"), "Extract formants first: Process ▸ Pitch and Formants.", "note with none")
    h.close_panel(s)
    extract_formants(s)
    h.open_process(s, "formants put", "formants / put (replace)")
    opts = s.js("return [...document.querySelectorAll('.panel select.prm-source option')].map(o=>o.text)")
    has(opts, "voice formants", "formant rows offered")


@check("12", "Formants Put Apply", FO, timeout=240)
def formants_put_apply(s):
    start(s)
    extract_formants(s)
    app.focus_wave(s)
    n0 = len(buffers(s))
    h.open_process(s, "formants put", "formants / put (replace)")
    apply_new(s)
    b = buffers(s)
    eq(len(b), n0 + 1, "files after Apply")
    assert b[-1]["frames"] > 0, "empty result"


def apply_new(s, timeout=150):
    seg = s.js("return [...document.querySelectorAll('.panel .panel-apply .seg button')].find(b=>b.innerText.trim()==='New buffer')||null")
    if seg:
        seg.click()
    s.wait(lambda: h.panel_button(s, "Apply", ".panel .panel-apply").enabled, 120, "Apply stays greyed")
    n0 = len(buffers(s))
    h.panel_button(s, "Apply", ".panel .panel-apply").click()
    s.wait(lambda: len(buffers(s)) > n0, timeout, "Apply made no file")
    time.sleep(0.5)


@check("12", "Oneform Put.", FO, timeout=240)
def oneform(s):
    start(s)
    app.focus_wave(s, 0.5)
    app.menu(s, "Process", "Pitch and Formants", "Freeze Formant Snapshot at Cursor")
    s.wait(lambda: any(d["kind"] == "snapshot" for d in h.data_list(s)), 150, "no snapshot")
    h.open_process(s, "oneform", "oneform / put (impose)")
    opts = s.js("return [...document.querySelectorAll('.panel select.prm-source option')].map(o=>o.text)")
    assert any(o.startswith("voice @") for o in opts), f"snapshot not offered: {opts}"
    n0 = len(buffers(s))
    apply_new(s)
    eq(len(buffers(s)), n0 + 1, "files after Apply")


@check("12", "Psow Stretch etc.", FO, timeout=180)
def psow(s):
    start(s)
    h.extract_pitch(s)
    app.focus_wave(s)
    h.open_process(s, "psow stretch", "psow / stretch")
    sel = s.wait(lambda: s.js("return [...document.querySelectorAll('.panel select.prm-source')].find(e=>/: source$/.test(e.getAttribute('aria-label')))||null"), 5, "no source drop-down")
    opts = s.js("return [...arguments[0].options].map(o=>o.text)", sel)
    eq(opts[0], "Detected", "first option")
    has(opts, "voice pitch", "a curve from OPEN")


@check("12", "Curve and formant rows in OPEN", FO, timeout=240)
def data_rows_keys(s):
    start(s)
    h.extract_pitch(s)
    extract_formants(s)
    for name in ("voice pitch", "voice formants"):
        h.data_row(s, name).click()
        time.sleep(0.3)
        if name == "voice pitch":
            s.key("esc")  # Done; keeps the row selected? click again on the row in the list
            h.data_row(s, name).click()
            time.sleep(0.3)
        s.key("f2")
        inp = s.wait(lambda: s.js("return document.querySelector('aside.files .data-row input.browse-rename')"), 3, f"F2 didn't rename {name}")
        s.key("ctrl+a")
        s.type(name + " x")
        s.key("enter")
        h.wait_data(s, name + " x", 5)
    # right-click menu
    h.data_row(s, "voice pitch x").rclick()
    time.sleep(0.2)
    labels = app.menu_labels(s)
    eq(labels, ["Rename", "Save Curve…", "Close"], "curve row menu")
    s.key("esc")
    h.data_row(s, "voice formants x").rclick()
    time.sleep(0.2)
    eq(app.menu_labels(s), ["Rename", "Close"], "formant row menu")
    s.key("esc")
    # Delete closes a formant row
    h.data_row(s, "voice formants x").click()
    time.sleep(0.3)
    s.key("delete")
    s.wait(lambda: h.data_row(s, "voice formants x") is None, 3, "Delete didn't close the formant row")
    assert buffers(s), "Delete removed the file"
    # Close from the menu on the curve row
    h.data_row(s, "voice pitch x").rclick()
    time.sleep(0.2)
    app.click_menu_label(s, "Close")
    s.wait(lambda: h.data_row(s, "voice pitch x") is None, 3, "Close from the menu didn't close the curve row")
    raise Partial("checked: F2 on both rows, right-click menus, Close from the menu, Delete on a formant row; not checked: Delete on a curve row (selecting it opens the curve editor, where Delete removes a point)")


# --- In the node window ------------------------------------------------------------------------
def nw(s):
    hs = [x for x in s.handles() if x != s.main]
    if hs:
        s.switch(hs[0])
    else:
        app.node_window(s)
    h.raise_current(s)
    s.clear_answers()
    s.answer("Don't save")
    s.by_text("New", ".nw-top .nw-btn", exact=True).click()
    time.sleep(0.4)
    s.clear_answers()


@check("12", "Pitch and Formants group", NW, timeout=120)
def nw_group(s):
    start(s)
    nw(s)
    g = s.js("return [...document.querySelectorAll('.nw-browser .nw-group')].find(e=>/^pitch and formants/i.test(e.innerText.trim()))")
    assert g, "no Pitch and Formants group"
    if not s.js("return [...document.querySelectorAll('.nw-browser .nw-item')].some(e=>e.innerText.trim()==='Extract Pitch')"):
        g.click()
        time.sleep(0.3)
    items = s.js("""const g=[...document.querySelectorAll('.nw-browser .nw-group')].find(e=>/^pitch and formants/i.test(e.innerText.trim()));
        const out=[]; let e=g.nextElementSibling; while(e && e.classList.contains('nw-item')){out.push(e.childNodes[0].textContent.trim()); e=e.nextElementSibling} return out""")
    eq(items[:3], ["Extract Pitch", "Extract Formants", "Formant Snapshot"], "first three")
    eq(len(items) - 3, 17, f"transforms ({items[3:]})")
    import re
    eq(int(re.findall(r"\d+", g.text)[-1]), 20, "count")
    s.switch_main()


def pitch_patch(s):
    """Input → Extract Pitch → Output, rendered; returns (node ids, patch json)."""
    nw(s)
    ns = {n["title"]: n["id"] for n in app.nodes(s)}
    s.find("svg.nw-cables path.nw-cable-hit")  # the Input → Output cable
    ep = h.nw_search_drag(s, "Extract Pitch", "Extract Pitch", h.canvas_pt(s, 0.45, 0.65))
    h.wire(s, ns["Input"], f'.nw-node[data-id="{ep["id"]}"] .nw-port.in[data-inlet="0"]')
    h.wire(s, ep["id"], f'.nw-node[data-id="{ns["Output"]}"] .nw-port.in[data-inlet="0"]')
    return ns, ep


@check("12", "Green / mauve / dashed-mauve cables", NW, timeout=150)
def cable_colours(s):
    start(s)
    nw(s)
    ns = {n["title"]: n["id"] for n in app.nodes(s)}
    ep = h.nw_search_drag(s, "Extract Pitch", "Extract Pitch", h.canvas_pt(s, 0.3, 0.6))
    ef = h.nw_search_drag(s, "Extract Formants", "Extract Formants", h.canvas_pt(s, 0.3, 0.85))
    fs = h.nw_search_drag(s, "Formant Snapshot", "Formant Snapshot", h.canvas_pt(s, 0.75, 0.85))
    h.wire(s, ns["Input"], f'.nw-node[data-id="{ep["id"]}"] .nw-port.in[data-inlet="0"]')
    h.wire(s, ns["Input"], f'.nw-node[data-id="{ef["id"]}"] .nw-port.in[data-inlet="0"]')
    h.wire(s, ep["id"], f'.nw-node[data-id="{ns["Output"]}"] .nw-port.in[data-inlet="0"]')
    h.wire(s, ef["id"], f'.nw-node[data-id="{fs["id"]}"] .nw-port.in[data-inlet="0"]')
    j = app.patch_json(s, "s12-cables")
    cab = s.js("""return [...document.querySelectorAll('svg.nw-cables path.nw-cable')].map(p=>[p.getAttribute('stroke'),p.getAttribute('stroke-dasharray')])""")
    edges = j["edges"]
    idx = {(e["from"], e["to"]): i for i, e in enumerate(edges)}
    eq(cab[idx[(ep["id"], ns["Output"])]][0].lower(), "#a6e3a1", "pitch cable green")
    eq(cab[idx[(ef["id"], fs["id"])]][0].lower(), "#cba6f7", "formant cable mauve")
    assert not cab[idx[(ef["id"], fs["id"])]][1], "formant cable dashed"
    # the snapshot's outlet: wire it somewhere that takes a snapshot (Oneform Put)
    op = h.nw_search_drag(s, "oneform", "oneform / put (impose)", h.canvas_pt(s, 0.75, 0.55))
    ins = s.js("return document.querySelectorAll('.nw-node[data-id=\"%d\"] .nw-port.in').length" % op["id"])
    h.wire(s, fs["id"], f'.nw-node[data-id="{op["id"]}"] .nw-port.in[data-inlet="{ins - 1}"]')
    j = app.patch_json(s, "s12-cables")
    idx = {(e["from"], e["to"]): i for i, e in enumerate(j["edges"])}
    assert (fs["id"], op["id"]) in idx, f"snapshot cable not made: {j['edges']}"
    cab = s.js("""return [...document.querySelectorAll('svg.nw-cables path.nw-cable')].map(p=>[p.getAttribute('stroke'),p.getAttribute('stroke-dasharray')])""")
    c = cab[idx[(fs["id"], op["id"])]]
    eq(c[0].lower(), "#cba6f7", "snapshot cable mauve")
    eq(c[1], "3 3", "snapshot cable dashed")
    s.switch_main()


@check("12", "Small graphs on nodes after render", NW, timeout=240)
def thumbs(s):
    start(s)
    ns, ep = pitch_patch(s)
    h.render(s)
    has_line = s.js("""const n=document.querySelector('.nw-node[data-id="%d"] .nw-thumb'); return !!n && !!n.querySelector('path') && (n.querySelector('path').getAttribute('d')||'').length>20""" % ep["id"])
    assert has_line, "no graph on the Extract Pitch node"
    s.switch_main()


@check("12", "Output → row in OPEN", NW, timeout=240)
def output_row(s):
    start(s)
    pitch_patch(s)
    n0 = len([d for d in h.data_list(s) if d["kind"] == "curve"])
    h.render(s)
    s.switch_main()
    s.wait(lambda: len([d for d in h.data_list(s) if d["kind"] == "curve"]) == n0 + 1, 30, "no curve row from the Output")
    new = [d for d in h.data_list(s) if d["kind"] == "curve"][-1]
    assert h.data_row(s, new["name"]) is not None, "not shown in OPEN"


@check("12", "A transform node.", NW, timeout=240)
def transform_node(s):
    start(s)
    nw(s)
    ns = {n["title"]: n["id"] for n in app.nodes(s)}
    ep = h.nw_search_drag(s, "Extract Pitch", "Extract Pitch", h.canvas_pt(s, 0.3, 0.65))
    tname = "Exaggerate Pitch Curve (Contour)"
    tr = h.nw_search_drag(s, "exaggerate", tname, h.canvas_pt(s, 0.62, 0.65))
    h.wire(s, ns["Input"], f'.nw-node[data-id="{ep["id"]}"] .nw-port.in[data-inlet="0"]')
    h.wire(s, ep["id"], f'.nw-node[data-id="{tr["id"]}"] .nw-port.in[data-inlet="0"]')
    h.wire(s, tr["id"], f'.nw-node[data-id="{ns["Output"]}"] .nw-port.in[data-inlet="0"]')
    s.switch_main()
    n0 = len(h.data_list(s))
    s.switch([x for x in s.handles() if x != s.main][0])
    h.render(s)
    assert not s.js("return !!document.querySelector('.nw-node[data-id=\"%d\"] .nw-status.failed, .nw-node[data-id=\"%d\"] .nw-callout')" % (tr["id"], tr["id"])), "transform node failed"
    s.switch_main()
    s.wait(lambda: len(h.data_list(s)) > n0, 30, "no curve from the transform")
    out = [d for d in h.data_list(s) if d["kind"] == "curve"][-1]
    got = h.points(s, out["id"])
    ids = {d["id"] for d in h.data_list(s)}
    app.menu(s, "Process", "Pitch and Formants", "Extract Pitch Curve")
    plain = s.wait(lambda: next((d for d in h.data_list(s) if d["id"] not in ids and d["kind"] == "curve"), None), 150, "no plain curve")
    ref = h.points(s, plain["id"])
    NAMES["transform_node"] = (out["name"], plain["name"])
    assert got and ref and got != ref, "the transform's curve equals the plain pitch curve"
    lo = lambda p: min(x[1] for x in p if x[1] > 0)
    hi = lambda p: max(x[1] for x in p if x[1] > 0)
    assert abs(hi(got) - hi(ref)) > hi(ref) * 0.05 or abs(lo(got) - lo(ref)) > lo(ref) * 0.05, f"curve not changed by the transform: {lo(ref)}–{hi(ref)} → {lo(got)}–{hi(got)}"
    # the same transform in the editor gives the same curve
    key = [t for t in s.invoke("curve_transforms") if t["title"].startswith(tname)][0]["key"]
    form = s.invoke("process_form", {"key": key, "buffer": None})
    want = s.invoke("curve_transform", {"id": plain["id"], "key": key, "values": form["values"], "apply": False})
    eq(len(got), len(want), "points vs the editor's transform")
    assert all(abs(a[1] - b[1]) < 0.5 and abs(a[0] - b[0]) < 1e-3 for a, b in zip(got, want)), "node result differs from the editor's transform"


@check("12", "A curve cable into a setting.", NW, timeout=240)
def curve_into_setting(s):
    start(s)
    nw(s)
    ns = {n["title"]: n["id"] for n in app.nodes(s)}
    ep = h.nw_search_drag(s, "Extract Pitch", "Extract Pitch", h.canvas_pt(s, 0.25, 0.75))
    ps = h.nw_search_drag(s, "psow stretch", "psow / stretch", h.canvas_pt(s, 0.65, 0.55))
    k = h.inlet_of(s, ps["id"], "#a6e3a1")
    h.wire(s, ns["Input"], f'.nw-node[data-id="{ep["id"]}"] .nw-port.in[data-inlet="0"]')
    h.wire(s, ns["Input"], f'.nw-node[data-id="{ps["id"]}"] .nw-port.in[data-inlet="0"]')
    h.wire(s, ep["id"], f'.nw-node[data-id="{ps["id"]}"] .nw-port.in[data-inlet="{k}"]')
    h.wire(s, ps["id"], f'.nw-node[data-id="{ns["Output"]}"] .nw-port.in[data-inlet="0"]')
    j = app.patch_json(s, "s12-cs")
    assert any(e["from"] == ep["id"] and e["to"] == ps["id"] and e["inlet"] == k for e in j["edges"]), f"curve cable not made: {j['edges']}"
    s.switch_main()
    n0 = len(buffers(s))
    s.switch([x for x in s.handles() if x != s.main][0])
    h.render(s)
    s.switch_main()
    s.wait(lambda: len(buffers(s)) > n0, 30, "render made no file")


@check("12", "Formants Put rendered.", NW, timeout=240)
def nw_formants_put(s):
    start(s)
    nw(s)
    ns = {n["title"]: n["id"] for n in app.nodes(s)}
    ef = h.nw_search_drag(s, "Extract Formants", "Extract Formants", h.canvas_pt(s, 0.3, 0.75))
    fp = h.nw_search_drag(s, "formants put", "formants / put (replace)", h.canvas_pt(s, 0.65, 0.6))
    ins = s.js("return document.querySelectorAll('.nw-node[data-id=\"%d\"] .nw-port.in').length" % fp["id"])
    h.wire(s, ns["Input"], f'.nw-node[data-id="{ef["id"]}"] .nw-port.in[data-inlet="0"]')
    h.wire(s, ns["Input"], f'.nw-node[data-id="{fp["id"]}"] .nw-port.in[data-inlet="0"]')
    h.wire(s, ef["id"], f'.nw-node[data-id="{fp["id"]}"] .nw-port.in[data-inlet="{ins - 1}"]')
    h.wire(s, fp["id"], f'.nw-node[data-id="{ns["Output"]}"] .nw-port.in[data-inlet="0"]')
    j = app.patch_json(s, "s12-fp")
    assert sum(1 for e in j["edges"] if e["to"] == fp["id"]) == 2, f"Formants Put inlets not both cabled: {j['edges']}"
    n0 = len(s.invoke("list_buffers"))
    h.render(s)
    s.switch_main()
    s.wait(lambda: len(buffers(s)) > n0, 30, "Formants Put render made no file")


@check("12", "Formant Snapshot.", NW, timeout=240)
def nw_snapshot(s):
    start(s)
    nw(s)
    ns = {n["title"]: n["id"] for n in app.nodes(s)}
    ef = h.nw_search_drag(s, "Extract Formants", "Extract Formants", h.canvas_pt(s, 0.17, 0.72))
    fs = h.nw_search_drag(s, "Formant Snapshot", "Formant Snapshot", h.canvas_pt(s, 0.5, 0.82))
    op = h.nw_search_drag(s, "oneform", "oneform / put (impose)", h.canvas_pt(s, 0.83, 0.5))
    ins = s.js("return document.querySelectorAll('.nw-node[data-id=\"%d\"] .nw-port.in').length" % op["id"])
    h.wire(s, ns["Input"], f'.nw-node[data-id="{ef["id"]}"] .nw-port.in[data-inlet="0"]')
    h.wire(s, ef["id"], f'.nw-node[data-id="{fs["id"]}"] .nw-port.in[data-inlet="0"]')
    h.wire(s, ns["Input"], f'.nw-node[data-id="{op["id"]}"] .nw-port.in[data-inlet="0"]')
    h.wire(s, fs["id"], f'.nw-node[data-id="{op["id"]}"] .nw-port.in[data-inlet="{ins - 1}"]')
    h.wire(s, op["id"], f'.nw-node[data-id="{ns["Output"]}"] .nw-port.in[data-inlet="0"]')
    j = app.patch_json(s, "s12-snap")
    assert any(e["from"] == ef["id"] and e["to"] == fs["id"] for e in j["edges"]), f"formants → snapshot cable missing: {j['edges']}"
    n0 = len(s.invoke("list_buffers"))
    h.render(s)
    s.switch_main()
    s.wait(lambda: len(buffers(s)) > n0, 30, "snapshot patch made no file")


@check("12", "Input from OPEN or a curve file.", NW, timeout=240)
def nw_input_data(s):
    start(s)
    d = h.extract_pitch(s)
    h.open_curve(s, "voice pitch")
    p = saved_curve(s, d, "nwin")
    s.key("esc")
    nw(s)
    ns = {n["title"]: n["id"] for n in app.nodes(s)}
    h.node_choice(s, ns["Input"], "Source", "voice pitch")
    shown = lambda: s.js(r"""return [...document.querySelectorAll('.nw-node[data-id="'+arguments[0]+'"] .prm-oneline')]
        .find(r=>r.querySelector('span').innerText.trim()==='Source').querySelector('.choice-text').innerText.trim()""", ns["Input"])
    eq(shown(), "voice pitch", "Input source shown")
    s.switch_main()
    n0 = len(h.data_list(s))
    s.switch([x for x in s.handles() if x != s.main][0])
    h.render(s)
    s.switch_main()
    s.wait(lambda: len(h.data_list(s)) > n0, 30, "Input from OPEN rendered nothing")
    s.switch([x for x in s.handles() if x != s.main][0])
    s.answer(str(p))
    h.node_choice(s, ns["Input"], "Source", "Pitch curve file…")
    eq(shown(), p.name, "Input source shown after picking a curve file")
    j = app.patch_json(s, "s12-in")
    src = [n for n in j["nodes"] if n["id"] == ns["Input"]][0]["kind"]["source"]
    eq(src, {"type": "curve_file", "path": str(p)}, "source from a curve file (saved)")
    s.switch_main()
    n0 = len(h.data_list(s))
    s.switch([x for x in s.handles() if x != s.main][0])
    h.render(s)
    s.switch_main()
    s.wait(lambda: len(h.data_list(s)) > n0, 30, "Input from a curve file rendered nothing")


@check("12", "Saving and reopening a patch with these nodes.", NW, timeout=240)
def nw_reopen(s):
    start(s)
    nw(s)
    ns = {n["title"]: n["id"] for n in app.nodes(s)}
    ep = h.nw_search_drag(s, "Extract Pitch", "Extract Pitch", h.canvas_pt(s, 0.3, 0.6))
    ef = h.nw_search_drag(s, "Extract Formants", "Extract Formants", h.canvas_pt(s, 0.3, 0.85))
    fs = h.nw_search_drag(s, "Formant Snapshot", "Formant Snapshot", h.canvas_pt(s, 0.7, 0.85))
    h.wire(s, ns["Input"], f'.nw-node[data-id="{ep["id"]}"] .nw-port.in[data-inlet="0"]')
    h.wire(s, ns["Input"], f'.nw-node[data-id="{ef["id"]}"] .nw-port.in[data-inlet="0"]')
    h.wire(s, ef["id"], f'.nw-node[data-id="{fs["id"]}"] .nw-port.in[data-inlet="0"]')
    h.wire(s, ep["id"], f'.nw-node[data-id="{ns["Output"]}"] .nw-port.in[data-inlet="0"]')
    j0 = app.patch_json(s, "s12-reopen")
    from wd import OUT
    p = OUT / "patches" / "s12-reopen.shinui-patch"
    s.answer("Don't save")
    s.by_text("New", ".nw-top .nw-btn", exact=True).click()
    time.sleep(0.4)
    eq(len(app.nodes(s)), 2, "nodes after New")
    s.clear_answers()
    s.answer(str(p))
    s.by_text("Open…", ".nw-top .nw-btn", exact=True).click()
    s.wait(lambda: len(app.nodes(s)) == len(j0["nodes"]), 5, "patch didn't reopen")
    titles = sorted(n["title"] for n in app.nodes(s))
    for t in ("Extract Pitch", "Extract Formants", "Formant Snapshot"):
        has(titles, t, "reopened nodes")
    eq(app.cables(s), len(j0["edges"]), "cables after reopening")
    s.switch_main()
