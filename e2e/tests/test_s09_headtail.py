"""9. Head and tail marks (F)."""
import shutil
import time

import app
import fixtures
import helpers_s05_11 as h
from harness import check, eq

PROFILE = "s09"
F = {}


def setup(s):
    if not F:
        F.update(fixtures.make_all())
        F["k1"] = fixtures.write_wav(fixtures.FIX / "k1.wav", fixtures.tone(6, 50, 1, rate=1000), rate=1000)


def fresh(s, name):
    p = fixtures.FIX / name
    shutil.copy(F["k1"], p)
    for side in (p.with_suffix(".headstails"), p.parent / (p.name + ".headstails")):
        if side.exists():
            side.unlink()
    app.open_file(s, p)
    s.key("ctrl+f")
    h.click_wave(s, 0.5)
    return p


def marks(s):
    w = h.wave_rect(s)[2]
    return sorted(((n, round(x / w * 6000)) for n, x in h.flags(s, "ht")), key=lambda t: t[1])


def hover(s, frac):
    x0, y0, w, hh = h.wave_rect(s)
    s.actions([{"type": "pointer", "id": "m", "parameters": {"pointerType": "mouse"}, "actions": [
        {"type": "pointerMove", "duration": 0, "origin": "viewport", "x": int(x0 + w * frac), "y": int(y0 + hh * 0.3)}]}])
    time.sleep(0.1)


@check("9", "H adds a mark at the cursor")
def add(s):
    fresh(s, "ht1.wav")
    h.click_wave(s, 0.25)
    c = h.cursor(s)
    s.key("h")
    time.sleep(0.3)
    m = marks(s)
    eq(len(m), 1, "marks")
    assert abs(m[0][1] - c) <= 10, f"mark at {m[0][1]}, cursor {c}"
    hover(s, 0.75)
    s.key("h")
    time.sleep(0.3)
    m = marks(s)
    eq(len(m), 2, "marks")
    assert abs(m[1][1] - 4500) <= 15, f"second mark at {m[1][1]}, mouse at 4500"


@check("9", "Shift+H deletes the nearest mark")
def delete_nearest(s):
    fresh(s, "ht2.wav")
    for f in (0.2, 0.5, 0.8):
        h.click_wave(s, f)
        s.key("h")
    time.sleep(0.3)
    h.click_wave(s, 0.48)
    s.key("shift+h")
    time.sleep(0.3)
    ts = [t for _, t in marks(s)]
    assert len(ts) == 2 and abs(ts[0] - 1200) <= 10 and abs(ts[1] - 4800) <= 10, f"marks after Shift+H at 2.9 s: {ts}"


@check("9", "Marks are orange dashed lines")
def look(s):
    fresh(s, "ht3.wav")
    h.click_wave(s, 0.3)
    s.key("m")
    for f in (0.3, 0.6):
        h.click_wave(s, f)
        s.key("h")
    time.sleep(0.3)
    eq([n for n, _ in marks(s)], ["H1", "T1"], "labels")
    lab = s.find(".ht-flags .ht-flag")
    color = lab.css("color")
    mf, hf = s.find(".marker-flags:not(.finding-flags) .marker-flag").rect, lab.rect
    assert hf["y"] >= mf["y"] + mf["height"] - 1, f"label not below the marker flags: {hf} vs {mf}"
    # the lines: short 1 px dashes the overlay draws with fillRect
    s.js("""if(!window.__frOn){window.__frOn=1;const P=CanvasRenderingContext2D.prototype;const fr=P.fillRect;
        P.fillRect=function(x,y,w,h){if(w===1&&h===4)(window.__dash||[]).push([String(this.fillStyle),x]);return fr.call(this,x,y,w,h)}}
        window.__dash=[];""")
    h.click_wave(s, 0.9)
    time.sleep(0.3)
    dash = s.js("return window.__dash")
    dashed = {c for c, _ in dash}
    xs = sorted({x for _, x in dash})
    assert len(dash) >= 20 and len(xs) == 2, f"dash runs at x {xs} ({len(dash)} dashes); expected 2 dashed lines"
    def rgb(c):
        c = c.strip()
        if c.startswith("#"):
            return tuple(int(c[i:i + 2], 16) for i in (1, 3, 5))
        return tuple(int(float(x)) for x in c[c.index("(") + 1:c.index(")")].split(",")[:3])
    r, g, b = rgb(color)
    assert r > 200 and 100 < g < 200 and b < 140, f"label colour {color} isn't orange"
    assert any(rgb(c) == (r, g, b) or (rgb(c)[0] > 200 and 100 < rgb(c)[1] < 200 and rgb(c)[2] < 140) for c in dashed), f"no orange dashed stroke drawn: {dashed}"


@check("9", "Drag a mark (line or label)")
def drag(s):
    p = fresh(s, "ht4.wav")
    h.click_wave(s, 0.5)
    s.key("h")
    time.sleep(0.3)
    x0, y0, w, hh = h.wave_rect(s)
    lab = s.find(".ht-flags .ht-flag").rect
    s.drag((lab["x"] + lab["width"] / 2, lab["y"] + lab["height"] / 2), (x0 + w * 0.3, lab["y"] + lab["height"] / 2))
    time.sleep(0.4)
    t = marks(s)[0][1]
    assert abs(t - 1800) <= 15, f"label drag: mark at {t}, expected ~1800"
    s.key("z")
    x = x0 + w * t / 6000
    s.drag((x, y0 + hh * 0.5), (x0 + w * 0.6123, y0 + hh * 0.5))
    time.sleep(0.4)
    s.key("z")
    s.key("ctrl+s")
    time.sleep(1)
    side = [q for q in (p.with_suffix(".headstails"), p.parent / (p.name + ".headstails")) if q.exists()]
    assert side, "no .headstails written"
    txt = side[0].read_text()
    import re
    nums = [float(x) for x in re.findall(r"[-+]?\d+(?:\.\d+)?", txt)]
    assert nums, txt
    v = nums[-1]
    frames = v if v > 100 else v * 1000
    assert abs(frames - 3674) <= 40 and round(frames) % 10 == 0, f"line drag with Snap: {txt!r} (expected near 3674 on a multiple of 10)"


@check("9", "Right-click a label ▸ Delete")
def rclick_delete(s):
    fresh(s, "ht5.wav")
    h.click_wave(s, 0.5)
    s.key("h")
    time.sleep(0.3)
    s.find(".ht-flags .ht-flag").rclick()
    time.sleep(0.2)
    app.click_menu_label(s, "Delete")
    time.sleep(0.3)
    eq(marks(s), [], "marks after Delete")


@check("9", "Markers ▸ Clear Head/Tail Marks, undoable")
def clear(s):
    fresh(s, "ht6.wav")
    for f in (0.2, 0.4, 0.6):
        h.click_wave(s, f)
        s.key("h")
    time.sleep(0.3)
    app.menu(s, "Markers", "Clear Head/Tail Marks")
    time.sleep(0.3)
    eq(marks(s), [], "after Clear")
    s.key("ctrl+z")
    time.sleep(0.4)
    eq(len(marks(s)), 3, "after Ctrl+Z")


def open_process(s, title):
    s.key("ctrl+k")
    inp = s.wait(lambda: s.js("return document.querySelector('.palette input')"), 5, "no palette")
    s.type(title.lower())
    time.sleep(0.4)
    row = s.wait(lambda: s.js("return [...document.querySelectorAll('.palette .palette-row')].find(r=>r.innerText.includes(arguments[0]))||null", title), 5, f"no {title} in the palette")
    row.click()
    s.wait(lambda: s.exists(".panel"), 5, "no process panel")
    time.sleep(0.5)


def btn_state(s, label):
    return s.js("const b=[...document.querySelectorAll('.panel button')].find(b=>b.innerText.trim()===arguments[0]);return b?!b.disabled:null", label)


@check("9", "A DISTMORE process with too few pairs")
def distmore(s):
    fresh(s, "ht7.wav")
    for f in (0.2, 0.4):
        h.click_wave(s, f)
        s.key("h")
    open_process(s, "Distmore Reorder By Brightness")
    panel = s.find(".panel").text
    assert "Needs 2 head/tail pairs; 1 found. Add marks with H." in panel, f"message not in the panel: {panel[:400]!r}"
    eq(btn_state(s, "Apply"), False, "Apply enabled")
    eq(btn_state(s, "Play preview"), False, "Play preview enabled")
    s.key("esc")


@check("9", "**Check a scramble mode too.**")
def scramble(s):
    fresh(s, "ht8.wav")
    open_process(s, "Scramble Wavesets By Rising Size Per Segment — scramble")
    panel = s.find(".panel").text
    assert "Needs a head/tail mark. Add marks with H." in panel, f"message not in the panel: {panel[:400]!r}"
    eq(btn_state(s, "Apply"), False, "Apply enabled with no marks")
    s.key("esc")
    h.click_wave(s, 0.5)
    s.key("h")
    open_process(s, "Scramble Wavesets By Rising Size Per Segment — scramble")
    assert "Needs a head/tail mark" not in s.find(".panel").text, "message still there with one mark"
    s.wait(lambda: btn_state(s, "Apply"), 30, "Apply still greyed with one mark")
    s.key("esc")


@check("9", "Marks survive save / reopen")
def survive(s):
    p = fresh(s, "ht9.wav")
    for f in (0.25, 0.5):
        h.click_wave(s, f)
        s.key("h")
    time.sleep(0.3)
    before = marks(s)
    s.key("ctrl+s")
    time.sleep(1)
    assert any(q.exists() for q in (p.with_suffix(".headstails"), p.parent / (p.name + ".headstails"))), "no .headstails file"
    s.key("ctrl+w")
    time.sleep(0.5)
    app.open_file(s, p)
    eq(marks(s), before, "marks after reopening")
