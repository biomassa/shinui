"""16. Help in the process panel and the curve editor (2026-12-28)."""
import time

import app
import helpers_s12_13 as h
from fixtures import make_all
from harness import check, eq

PROFILE = "s16h"
F = {}
P = ".help-panel"


def setup(s):
    F.update(make_all())


def shown(s):
    s.wait(lambda: s.exists(P), 3, "Help did not open")


def gone(s, how):
    s.wait(lambda: not s.exists(P), 3, f"{how} did not close Help")


def button(s, scope=".panel"):
    return s.find(f'{scope} button[aria-label="Help"]')


def box(s, sel):
    return s.js("const r=document.querySelector(arguments[0]).getBoundingClientRect();return [r.left,r.top,r.right,r.bottom]", sel)


@check("16", "Help in the process panel (2026-12-28)", timeout=120)
def panel(s):
    app.open_file(s, F["voice"])
    h.open_process(s, "Waveset Shuffle", "Waveset Shuffle — distort")
    s.wait(lambda: s.exists('.panel button[aria-label="Help"]'), 10, "no ? button")
    eq(button(s).attr("title") if hasattr(button(s), "attr") else s.js("return document.querySelector('.panel button[aria-label=\"Help\"]').title"), "Help (F1)", "tooltip")
    button(s).click()
    shown(s)
    text = s.text(P)
    assert "Waveset Shuffle" in text and s.js("return document.querySelectorAll('.help-param').length") > 0, text
    empty = s.js("return [...document.querySelectorAll('.help-param')].filter(e=>!e.querySelector('.help-text').innerText.trim()).length")
    eq(empty, 0, "settings listed without an explanation")
    b, side = box(s, P), box(s, ".panel")
    assert b[2] <= side[0] and b[0] >= 0 and b[3] <= s.js("return innerHeight"), f"Help {b}, process panel {side}"
    s.shot("help_panel")
    s.js("""const d=document.querySelector('.help-head'); const r=d.getBoundingClientRect();
        const ev=(t,x,y,on)=>on.dispatchEvent(new MouseEvent(t,{bubbles:true,button:0,clientX:x,clientY:y}));
        ev('mousedown',r.left+20,r.top+10,d); ev('mousemove',r.left-80,r.top+70,window); ev('mouseup',r.left-80,r.top+70,window);""")
    time.sleep(0.2)
    m = box(s, P)
    assert abs(m[0] - (b[0] - 100)) < 2 and abs(m[1] - (b[1] + 60)) < 2, f"drag: {b} -> {m}"
    button(s).click()
    gone(s, "?")
    button(s).click()
    shown(s)
    s.find(P + ' [aria-label="Close"]').click()
    gone(s, "×")
    button(s).click()
    shown(s)
    s.key("esc")
    gone(s, "Esc")
    assert s.exists(".panel"), "Esc closed the process panel too"


@check("16", "F1 opens and closes Help in the process panel", timeout=120)
def f1(s):
    app.open_file(s, F["voice"])
    h.open_process(s, "Waveset Shuffle", "Waveset Shuffle — distort")
    s.wait(lambda: s.exists(".panel .text-presets"), 10, "no pattern field")
    s.js("document.querySelector('.panel .text-presets').closest('.prm').querySelector('input').focus()")
    s.key("f1")
    shown(s)
    s.key("f1")
    gone(s, "F1")
    s.js("document.activeElement.blur()")  # Ctrl+K belongs to a field being edited
    h.open_process(s, "Bolero", None)
    s.wait(lambda: "Waveset" not in (s.text(".panel .panel-title") or ""), 15, "the Praat process did not open")
    s.js("document.activeElement.blur()")
    s.key("f1")
    shown(s)
    assert s.text(".help-desc").strip(), "no description"
    eq(s.js("return document.querySelectorAll('.help-param').length"), 0, "Praat settings listed")


@check("16", "Help in the curve editor (2026-12-28)", timeout=180)
def curve(s):
    app.open_file(s, F["voice"])
    h.extract_pitch(s)
    h.open_curve(s, "voice pitch")
    h.panel_button(s, "Transform…", ".curve-panel").click()
    s.wait(lambda: s.exists(".curve-transforms .proc-row"), 5, "no transform list")
    s.find_all(".curve-transforms .proc-row")[0].click()
    s.wait(lambda: s.exists('.curve-panel button[aria-label="Help"]'), 5, "no ? button")
    s.key("f1")
    shown(s)
    s.shot("help_curve")
    s.key("esc")
    gone(s, "Esc")
    assert s.exists(".curve-panel"), "Esc closed the curve editor too"
    button(s, ".curve-panel").click()
    shown(s)
