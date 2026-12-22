"""5. Navigation, view and playback (G, H)."""
import time

import app
import fixtures
import helpers_s05_11 as h
from harness import Partial, check, eq
from wd import Session

PROFILE = "s05"
MANUAL = {
    ("5", "**Listen**: loop seams"): "listening",
    ("5", "**Listen**: a multichannel"): "listening",
    ("5", "Waveform drawing is smooth"): "visual judgement at every zoom level",
}
F = {}


def setup(s):
    if not F:
        F.update(fixtures.make_all())
        # 1 kHz: one sample = 1 ms, so the status bar's ms show single samples
        F["k1"] = fixtures.write_wav(fixtures.FIX / "k1.wav", fixtures.tone(6, 50, 1, rate=1000), rate=1000)
    app.open_file(s, F["k1"])


def home(s):
    s.key("esc")
    s.key("ctrl+f")
    h.click_wave(s, 0.5)


@check("5", "Left/Right move one column")
def left_right(s):
    home(s)
    _, per = h.view(s)
    h.click_wave(s, 0.5)
    c0 = h.cursor(s)
    s.key("right")
    d = h.cursor(s) - c0
    assert abs(d - per) <= 1.5 and d > 0, f"Right moved {d} ms, one column is {per:.2f} ms"
    s.key("left")
    eq(h.cursor(s), c0, "Left back")
    s.key("alt+right")
    eq(h.cursor(s) - c0, 1, "Alt+Right (1 ms = 1 sample)")
    s.key("alt+left")
    eq(h.cursor(s), c0, "Alt+Left")


@check("5", "PageUp/Down move a screen")
def page_zoom_ends(s):
    home(s)
    s.key("up", 3)  # zoom in: per halves each time
    st0, per0 = h.view(s)
    full = 6000 / (h.wave_rect(s)[2])
    assert abs(per0 - full / 8) < full / 8 * 0.15, f"Up x3: {per0:.3f} ms/px, expected {full/8:.3f}"
    s.key("down")
    _, per1 = h.view(s)
    assert abs(per1 - per0 * 2) < per0 * 0.3, f"Down: {per1:.3f} vs {per0*2:.3f}"
    s.key("up")
    st0, per0 = h.view(s)
    screen = per0 * h.wave_rect(s)[2]
    s.key("pagedown")
    st1, _ = h.view(s)
    assert abs((st1 - st0) - screen) < screen * 0.1, f"PageDown moved the view {st1-st0:.0f} ms, a screen is {screen:.0f}"
    s.key("pageup")
    st2, _ = h.view(s)
    assert abs(st2 - st0) < screen * 0.1, f"PageUp back: {st2:.0f} vs {st0:.0f}"
    s.key("end")
    eq(h.cursor(s), 6000, "End")
    s.key("home")
    eq(h.cursor(s), 0, "Home")


@check("5", "Shift + those keys extend the selection")
def shift_extend(s):
    home(s)
    c0 = h.cursor(s)
    s.key("shift+alt+right")
    eq(h.selection(s), (c0, c0 + 1), "Shift+Alt+Right")
    s.key("shift+right")
    a, b = h.selection(s)
    assert a == c0 and b > c0 + 1, f"Shift+Right: {a,b}"
    s.key("shift+end")
    eq(h.selection(s), (c0, 6000), "Shift+End")
    s.key("shift+home")
    eq(h.selection(s), (0, c0), "Shift+Home")
    s.key("esc")
    h.click_wave(s, 0.5)
    c0 = h.cursor(s)
    s.key("shift+pagedown")
    a, b = h.selection(s)
    assert a == c0 and b > c0 + 1000, f"Shift+PageDown: {a,b}"
    s.key("esc")
    raise Partial("checked: Shift with Alt+Right, Right, End, Home, PageDown extends the selection; "
                  "not checked: Shift+Up/Down (they zoom amplitude, see the next line)")


def _ink(s) -> int:
    """Waveform pixels (unlike the background) in the middle 40 % of the canvas's width."""
    return s.js("""const c=document.querySelector('canvas.wave');const d=c.getContext('2d').getImageData(0,0,c.width,c.height).data;
        const W=c.width,H=c.height;const bg=[d[0],d[1],d[2]];let n=0;
        for(let y=0;y<H;y++)for(let x=Math.floor(W*0.3);x<Math.floor(W*0.7);x++){const i=(y*W+x)*4;
          if(Math.abs(d[i]-bg[0])+Math.abs(d[i+1]-bg[1])+Math.abs(d[i+2]-bg[2])>120)n++;}return n""")


@check("5", "Shift+Up/Down and Alt+wheel zoom amplitude")
def amp_zoom(s):
    home(s)
    i0 = _ink(s)
    s.key("shift+up")
    time.sleep(0.3)
    i1 = _ink(s)
    assert i1 > i0 * 1.2, f"Shift+Up: the waveform did not grow taller ({i0} -> {i1} px)"
    s.key("shift+down")
    time.sleep(0.3)
    eq(_ink(s), i0, "Shift+Down back to the start (px)")
    x0, y0, w, hh = h.wave_rect(s)
    st0, per0 = h.view(s)
    i0 = _ink(s)
    h.xwheel(s, x0 + w / 2, y0 + hh / 2, -3, "alt")
    time.sleep(0.3)
    i2 = _ink(s)
    assert i2 > i0 * 1.2, f"Alt+wheel up: the waveform did not grow taller ({i0} -> {i2} px)"
    h.xwheel(s, x0 + w / 2, y0 + hh / 2, 3, "alt")
    time.sleep(0.3)
    eq(_ink(s), i0, "Alt+wheel back (px)")
    st, per = h.view(s)
    assert abs(per - per0) < 0.05 and abs(st - st0) < 2, "Alt+wheel zoomed or scrolled time"


def _toggle(s, label, top, key=None):
    a = h.toggle_state(s, label, top)
    if key:
        s.key(key)
    else:
        app.menu(s, top, label)
    time.sleep(0.2)
    b = h.toggle_state(s, label, top)
    assert a != b, f"{label}: {a} → {b}"
    return a, b


@check("5", "View ▸ Fit amplitude to peak (A)")
def fit_amp(s):
    f = fixtures.write_wav(fixtures.FIX / "quiet.wav", fixtures.tone(2, 50, 1, amp=0.1, rate=1000), rate=1000)
    app.open_file(s, f)
    h.click_wave(s, 0.5)
    s0 = h.canvas_sig(s)
    _toggle(s, "Fit amplitude to peak", "View", "a")
    assert h.canvas_sig(s) != s0, "A changed nothing on a quiet file"
    _toggle(s, "Fit amplitude to peak", "View")
    eq(h.canvas_sig(s), s0, "View menu toggle back")
    app.open_file(s, F["k1"])


@check("5", "View ▸ Time ruler")
def ruler(s):
    shown = lambda: s.js("const c=document.querySelector('canvas.ruler');return !!c&&c.getBoundingClientRect().height>0")
    a = shown()
    _toggle(s, "Time ruler", "View")
    assert shown() != a, "ruler visibility didn't change"
    _toggle(s, "Time ruler", "View")
    assert shown() == a


@check("5", "View ▸ Gradient")
def gradient(s):
    home(s)
    s0 = h.canvas_sig(s)
    _toggle(s, "Gradient", "View")
    assert h.canvas_sig(s) != s0, "Gradient changed nothing"
    _toggle(s, "Gradient", "View")
    eq(h.canvas_sig(s), s0, "Gradient back")


@check("5", "Edit ▸ Snap to zero crossings (Z)")
def snap(s):
    # 100 Hz at 1 kHz: exact zeros every 5 samples (5 ms)
    f = fixtures.write_wav(fixtures.FIX / "z100.wav", fixtures.tone(6, 100, 1, rate=1000), rate=1000)
    app.open_file(s, f)
    h.click_wave(s, 0.5)
    if h.toggle_state(s, "Snap to zero crossings", "Edit"):
        s.key("z")
    assert "Snap" not in h.st(s)
    s.key("z")
    assert h.toggle_state(s, "Snap to zero crossings", "Edit"), "Z didn't turn Snap on"
    assert "Snap" in h.st(s), "no Snap in the status bar"
    x0, y0, w, hh = h.wave_rect(s)
    for a, b in ((0.21, 0.43), (0.52, 0.77)):
        s.drag((x0 + w * a + 1, y0 + hh * 0.3), (x0 + w * b + 2, y0 + hh * 0.3))
        time.sleep(0.4)
        sel = h.selection(s)
        assert sel and sel[0] % 5 == 0 and sel[1] % 5 == 0, f"selection {sel} not on zero crossings (every 5 ms)"
    app.menu(s, "Edit", "Snap to zero crossings")
    assert not h.toggle_state(s, "Snap to zero crossings", "Edit")
    app.open_file(s, F["k1"])


def playing(s) -> bool:
    return not s.js("return document.querySelector('header.toolbar button[title^=\"Stop\"]').disabled")


def set_toggle(s, label, top, want):
    if h.toggle_state(s, label, top) != want:
        app.menu(s, top, label)
    assert h.toggle_state(s, label, top) == want


@check("5", "Play ▸ Loop (L) and the Loop button", timeout=90)
def loop(s):
    btn = lambda: s.js("return document.querySelector('header.toolbar button[title^=\"Loop\"]').getAttribute('aria-pressed')")
    a = btn()
    _toggle(s, "Loop", "Play", "l")
    assert btn() != a, "button didn't follow L"
    s.find('header.toolbar button[title^="Loop"]').click()
    eq(btn(), a, "button click")
    eq(str(h.toggle_state(s, "Loop", "Play")).lower(), a, "menu follows the button")
    # playback of a 0.4 s selection: stops by itself without Loop, keeps going with it
    home(s)
    set_toggle(s, "Loop", "Play", False)
    h.click_wave(s, 0.2)
    s.key("shift+right", 1)
    x0, y0, w, hh = h.wave_rect(s)
    s.drag((x0 + w * 0.2, y0 + hh * 0.3), (x0 + w * 0.2 + 400 / (6000 / w), y0 + hh * 0.3))
    sel = h.selection(s)
    assert sel and 300 < sel[1] - sel[0] < 500, f"selection {sel}"
    s.key("space")
    s.wait(lambda: playing(s), 3, "didn't start")
    time.sleep(1.5)
    assert not playing(s), "still playing 1.5 s into a 0.4 s selection without Loop"
    s.key("l")
    s.key("space")
    s.wait(lambda: playing(s), 3, "didn't start with Loop")
    time.sleep(1.5)
    assert playing(s), "Loop on: stopped within 1.5 s of a 0.4 s selection"
    s.key("space")
    s.wait(lambda: not playing(s), 3, "Space didn't stop")
    s.key("l")


@check("5", "Cursor follows playback (I)", timeout=90)
def cursor_follows(s):
    home(s)
    set_toggle(s, "Loop", "Play", False)
    for on in (True, False):
        set_toggle(s, "Cursor follows playback", "Play", not on)
        s.key("i")
        eq(h.toggle_state(s, "Cursor follows playback", "Play"), on, "I toggles it")
        h.click_wave(s, 0.1)
        c0 = h.cursor(s)
        s.key("space")
        s.wait(lambda: playing(s), 3, "didn't start")
        time.sleep(1.0)
        s.key("space")
        s.wait(lambda: not playing(s), 3, "Space didn't stop")
        time.sleep(0.2)
        c1 = h.cursor(s)  # the cursor stays where playback ended
        if on:
            assert c1 - c0 > 500, f"cursor follows on: cursor moved {c1 - c0} ms in 1 s"
        else:
            eq(c1, c0, "cursor follows off: cursor moved")
        time.sleep(0.3)


@check("5", "View follows playback (F)", timeout=90)
def view_follows(s):
    set_toggle(s, "Loop", "Play", False)
    for on in (True, False):
        home(s)
        s.key("up", 3)  # a screen is 6 s / 8 = 0.75 s
        set_toggle(s, "View follows playback", "Play", not on)
        s.key("f")
        eq(h.toggle_state(s, "View follows playback", "Play"), on, "F toggles it")
        s.key("home")
        st0, per = h.view(s)
        s.key("home")
        s.key("space")
        s.wait(lambda: playing(s), 3, "didn't start")
        time.sleep(2.0)
        s.key("space")
        time.sleep(0.3)
        st1, _ = h.view(s)
        if on:
            assert st1 - st0 > 700, f"view follows on: view moved {st1 - st0:.0f} ms in 2 s"
        else:
            assert abs(st1 - st0) < 50, f"view follows off: view moved {st1 - st0:.0f} ms"


@check("5", "Snap, Loop, Cursor follows and View follows are all remembered", fresh=True, close_after=True)
def remembered(s):
    setup(s)
    want = {}
    for label, top in (("Snap to zero crossings", "Edit"), ("Loop", "Play"), ("Cursor follows playback", "Play"), ("View follows playback", "Play")):
        app.menu(s, top, label)
        want[label] = h.toggle_state(s, label, top)
    # Session.close kills WebKit's storage process too, which writes localStorage up to a second
    # late. Quitting shinui, or killing only shinui, keeps the settings (checked 2026-12-22).
    time.sleep(1.5)
    s.close()
    t = Session(PROFILE, keep_profile=True)
    try:
        got = {label: h.toggle_state(t, label, top) for label, top in (("Snap to zero crossings", "Edit"), ("Loop", "Play"), ("Cursor follows playback", "Play"), ("View follows playback", "Play"))}
        eq(got, want, "after restart")
    finally:
        t.close()
