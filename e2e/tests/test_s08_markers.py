"""8. Markers (E)."""
import shutil
import time

import app
import fixtures
import helpers_s05_11 as h
from harness import check, eq, has

PROFILE = "s08"
MANUAL = {("8", "Markers show in another program"): "needs another program that reads cue chunks"}
F = {}


def setup(s):
    if not F:
        F.update(fixtures.make_all())
        F["k1"] = fixtures.write_wav(fixtures.FIX / "k1.wav", fixtures.tone(6, 50, 1, rate=1000), rate=1000)


def fresh(s, key="k1", name="mk.wav"):
    p = fixtures.FIX / name
    shutil.copy(F[key], p)
    app.open_file(s, p)
    s.key("ctrl+f")
    h.click_wave(s, 0.5)
    return p


def ms_flags(s, total):
    w = h.wave_rect(s)[2]
    return [(n, round(x / w * total)) for n, x in h.flags(s)]


def hover(s, frac):
    x0, y0, w, hh = h.wave_rect(s)
    s.actions([{"type": "pointer", "id": "m", "parameters": {"pointerType": "mouse"}, "actions": [
        {"type": "pointerMove", "duration": 0, "origin": "viewport", "x": int(x0 + w * frac), "y": int(y0 + hh * 0.3)}]}])
    time.sleep(0.1)


@check("8", "M inserts \"Marker N\"")
def insert(s):
    fresh(s)
    h.click_wave(s, 0.25)
    c = h.cursor(s)
    s.key("m")
    time.sleep(0.3)
    f = ms_flags(s, 6000)
    eq([n for n, _ in f], ["Marker 1"], "first marker")
    assert abs(f[0][1] - c) <= 10, f"Marker 1 at {f[0][1]}, cursor {c}"
    hover(s, 0.75)
    s.key("m")
    time.sleep(0.3)
    f = sorted(ms_flags(s, 6000), key=lambda x: x[1])
    eq([n for n, _ in f], ["Marker 1", "Marker 2"], "second marker")
    assert abs(f[1][1] - 4500) <= 15, f"Marker 2 at {f[1][1]} ms, the mouse was at 4500"


@check("8", "Shift+M deletes the nearest marker")
def delete_nearest(s):
    fresh(s, "markers", "mk2.wav")
    eq(len(h.flags(s)), 3)
    h.click_wave(s, 0.52)  # nearest: Two (2 s of 4)
    s.key("shift+m")
    time.sleep(0.3)
    eq([n for n, _ in h.flags(s)], ["One", "Three"], "after Shift+M near Two")


@check("8", "[ ] jump between markers")
def jump_extend(s):
    fresh(s, "markers", "mk3.wav")
    h.click_wave(s, 0.4)  # 1.6 s
    s.key("]")
    eq(h.cursor(s), 2000, "] to Two")
    s.key("]")
    eq(h.cursor(s), 3000, "] to Three")
    s.key("[")
    eq(h.cursor(s), 2000, "[ back to Two")
    s.key("shift+}")
    eq(h.selection(s), (2000, 3000), "} extends to Three")
    s.key("shift+{")
    s.key("shift+{")
    sel = h.selection(s)
    assert sel and sel[0] in (1000, 2000), f"{{ extends back: {sel}"
    s.key("esc")


@check("8", "Drag a flag or line → the marker moves")
def drag_flag(s):
    fresh(s, "k1", "mk4.wav")
    h.click_wave(s, 0.5)
    s.key("m")
    time.sleep(0.3)
    flag = s.find(".marker-flags:not(.finding-flags) .marker-flag")
    x0, y0, w, hh = h.wave_rect(s)
    r = flag.rect
    s.drag((r["x"] + 4, r["y"] + r["height"] / 2), (x0 + w * 0.3 + 0.37 * w / 6000 * 0, r["y"] + r["height"] / 2))
    time.sleep(0.4)
    p = ms_flags(s, 6000)[0][1]
    assert abs(p - 1800) <= 15, f"flag drag: marker at {p}, expected ~1800"
    # the line in the waveform, with Snap on: lands on a zero crossing of the 50 Hz sine
    s.key("z")
    x = x0 + w * p / 6000
    s.drag((x, y0 + hh * 0.5), (x0 + w * 0.6123, y0 + hh * 0.5))
    time.sleep(0.4)
    s.key("ctrl+s")
    time.sleep(1)
    s.key("z")
    cues = h.read_cues(fixtures.FIX / "mk4.wav")
    eq(len(cues), 1, "one marker")
    pos = cues[0][0]
    assert abs(pos - 3674) <= 40 and pos % 10 == 0, f"line drag with Snap: {pos} (expected near 3674, on a multiple of 10)"


@check("8", "Double-click a flag → rename")
def rename_dbl(s):
    fresh(s, "markers", "mk5.wav")
    s.find(".marker-flags:not(.finding-flags) .marker-flag").dclick()
    time.sleep(0.3)
    inp = s.wait(lambda: s.js("return document.activeElement.tagName==='INPUT'?document.activeElement:null"), 3, "no rename field")
    s.key("ctrl+a")
    inp.type("Alpha")  # element send-keys: WebDriver key actions drop the case of capitals
    s.key("enter")
    time.sleep(0.3)
    has(s.js("return [...document.querySelectorAll('.marker-flags:not(.finding-flags) .marker-flag')].map(e=>e.title)"), "Alpha", "flags after rename")


@check("8", "Right-click a flag ▸ Rename… / Delete")
def flag_menu(s):
    fresh(s, "markers", "mk6.wav")
    s.find(".marker-flags:not(.finding-flags) .marker-flag").rclick()
    time.sleep(0.2)
    labels = app.menu_labels(s)
    has(labels, "Rename…", "flag menu")
    has(labels, "Delete", "flag menu")
    app.click_menu_label(s, "Rename…")
    inp = s.wait(lambda: s.js("return document.activeElement.tagName==='INPUT'?document.activeElement:null"), 3, "Rename… opened no field")
    # capitals typed through WebKitWebDriver arrive lower-case: set the text, then press Enter for real
    s.js("const i=arguments[0];Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(i,'Beta');i.dispatchEvent(new Event('input',{bubbles:true}))", inp)
    s.key("enter")
    time.sleep(0.3)
    eq(s.js("return document.querySelector('.marker-flags:not(.finding-flags) .marker-flag').title"), "Beta", "renamed")
    s.find(".marker-flags:not(.finding-flags) .marker-flag").rclick()
    app.click_menu_label(s, "Delete")
    time.sleep(0.3)
    eq([n for n, _ in h.flags(s)], ["Two", "Three"], "after Delete")


@check("8", "Double-click in the waveform selects between markers")
def dbl_between(s):
    fresh(s, "markers", "mk7.wav")
    h.click_wave(s, 0.6, count=2)  # 2.4 s, between Two and Three
    time.sleep(0.3)
    eq(h.selection(s), (2000, 3000), "selection")


@check("8", "T adds markers at transients")
def transients(s):
    fresh(s, "bursts", "mk8.wav")
    s.key("t")
    s.wait(lambda: len(h.flags(s)) >= 1, 10, "T added no markers")
    time.sleep(0.5)
    got = sorted(t for _, t in ms_flags(s, 4000))
    want = [250 + 500 * k for k in range(8) if 250 + 500 * k < 3800]
    assert len(got) == len(want), f"markers at {got}, bursts at {want}"
    assert all(abs(a - b) <= 25 for a, b in zip(got, want)), f"markers at {got}, bursts at {want}"


@check("8", "+ / − change the threshold")
def threshold(s):
    fresh(s, "bursts", "mk9.wav")
    s.key("=")
    time.sleep(0.2)
    m = __import__("re").search(r"Transients (-?\d+) dB", h.st(s))
    assert m, f"no 'Transients n dB' in the status bar: {h.st(s)!r}"
    a = int(m.group(1))
    s.key("-")
    time.sleep(0.2)
    m = __import__("re").search(r"Transients (-?\d+) dB", h.st(s))
    assert m and int(m.group(1)) == a - 1, f"− : {h.st(s)!r}"
    s.type("+")
    time.sleep(0.2)
    m = __import__("re").search(r"Transients (-?\d+) dB", h.st(s))
    assert m and int(m.group(1)) == a, f"+ (Shift+=) : {h.st(s)!r}"


@check("8", "/ and \\ jump to rising edges")
def rising_edges(s):
    fresh(s, "bursts", "mk10.wav")
    h.click_wave(s, 0.3)  # 1.2 s; bursts at 1.25, 1.75 …
    s.key("/")
    time.sleep(0.4)
    c = h.cursor(s)
    assert abs(c - 1250) <= 20, f"/ went to {c}, next burst at 1250"
    s.key("/")
    time.sleep(0.4)
    c = h.cursor(s)
    assert abs(c - 1750) <= 20, f"/ again went to {c}, next burst at 1750"
    s.key("\\")
    time.sleep(0.4)
    c = h.cursor(s)
    assert abs(c - 1250) <= 20, f"\\ went to {c}, previous burst at 1250"


@check("8", "Markers survive save / reopen")
def survive(s):
    p = fresh(s, "k1", "mk11.wav")
    for frac in (0.2, 0.5):
        h.click_wave(s, frac)
        s.key("m")
    time.sleep(0.3)
    s.key("ctrl+s")
    time.sleep(1)
    cues = h.read_cues(p)
    eq([n for _, n in cues], ["Marker 1", "Marker 2"], "cue labels in the file")
    s.key("ctrl+w")
    time.sleep(0.5)
    app.open_file(s, p)
    eq(sorted(n for n, _ in h.flags(s)), ["Marker 1", "Marker 2"], "flags after reopening")
