"""16. General, and the shortcuts panel (2026-12-15)."""
import time

import app
from fixtures import make_all
from harness import check, eq, has

SUB = "Shortcuts panel"
PROFILE = "s16"
F = {}


def setup(s):
    if not F:
        F.update(make_all())


def line(s):
    return " · ".join(t.strip().replace("\n", " ") for t in s.texts(".keys-panel .keys-items .keys-item"))


WAVE = "Space play · ←→ move · ↑↓ zoom · Shift+←→ select · M marker · [ ] jump · H head/tail · T transients · Z snap · L loop · Ctrl+X/C/V cut/copy/paste · Ctrl+Z undo · Ctrl+K processes"


@check("16", "Submenus open by click and by the Right key")
def submenus(s):
    app.open_file(s, F["stereo"])
    s.by_text("Process", ".menubar .menu-title", exact=True).click()
    row = s.by_text("Pitch and Formants", ".menu-pop .menu-item")
    row.click()
    time.sleep(0.2)
    assert s.exists(".menu-sub"), "click didn't open the submenu"
    has(s.texts(".menu-sub .menu-item")[0], "Extract Pitch Curve")
    s.key("esc")
    s.key("esc")
    time.sleep(0.2)
    # keyboard: open Process, walk Down to the row, Right opens it
    s.by_text("Process", ".menubar .menu-title", exact=True).click()
    time.sleep(0.2)
    s.find("footer.status").hover()  # pointer away so hover doesn't open it
    for _ in range(60):
        f = s.js("const e=document.querySelector('.menu-pop .menu-item.focus .menu-label');return e?e.innerText.trim():null")
        if f == "Pitch and Formants":
            break
        s.key("down")
    eq(f, "Pitch and Formants", "keyboard focus")
    assert not s.exists(".menu-sub"), "submenu already open before Right"
    s.key("right")
    time.sleep(0.2)
    assert s.exists(".menu-sub"), "Right didn't open the submenu"
    s.key("esc")
    s.key("esc")


@check("16", "On first start the panel shows above the status bar", SUB, fresh=True)
def first_start(s):
    assert s.exists(".keys-panel"), "no shortcuts panel"
    assert not s.exists(".keys-panel.full"), "expanded at first"
    pr, fr = s.find(".keys-panel").rect, s.find("footer.status").rect
    assert abs(pr["y"] + pr["height"] - fr["y"]) < 2, f"not right above the status bar: {pr} {fr}"
    assert pr["height"] < 40, f"more than one line: {pr['height']}px"


@check("16", "Click the waveform →", SUB)
def wave_line(s):
    app.open_file(s, F["stereo"])
    app.focus_wave(s)
    eq(line(s), WAVE, "waveform line")


@check("16", "Click in BROWSE →", SUB)
def browse_line(s):
    s.by_text("BROWSE", "aside.files .side-tabs button").click()
    time.sleep(0.3)
    s.find("aside.files .browser").click(dy=40)
    time.sleep(0.2)
    eq(line(s), "↑↓ move · Enter open · Backspace up · A audition · F2 rename · Del trash · type to filter", "BROWSE line")


@check("16", "Click in OPEN →", SUB)
def open_line(s):
    if not s.exists("canvas.wave"):
        app.open_file(s, F["stereo"])
    s.js("[...document.querySelectorAll('aside.files .side-tabs button')].find(b=>/^OPEN/.test(b.innerText)).click()")
    time.sleep(0.3)
    s.find("aside.files .files-list").click(dy=0)
    time.sleep(0.2)
    eq(line(s), "↑↓ switch · F2 rename · Del trash · Ctrl+S save · Ctrl+W close", "OPEN line")


@check("16", "Open a pitch curve →", SUB, timeout=180)
def curve_line(s):
    app.open_file(s, F["voice"])
    app.menu(s, "Process", "Pitch and Formants", "Extract Pitch Curve")
    row = s.wait(lambda: s.by_text("voice pitch", "aside.files .files-list *"), 150, "no pitch row")
    row.click()
    time.sleep(1)
    eq(line(s), "drag move · double-click add · right-click remove · Del delete point · Ctrl+Z undo · Esc done", "curve line")
    s.key("esc")


@check("16", "Click in a process panel →", SUB)
def panel_line(s):
    app.open_file(s, F["stereo"])
    app.focus_wave(s)
    s.key("ctrl+g")
    s.wait(lambda: s.exists(".panel"), 5, "Gain panel didn't open")
    s.find(".panel").click(dy=-20)
    time.sleep(0.2)
    eq(line(s), "Space preview · Esc close · Ctrl+K processes", "panel line")
    s.key("esc")


@check("16", "Reassign a key in Settings ▸ Keys", SUB)
def reassign(s):
    app.open_file(s, F["stereo"])
    app.menu(s, "File", "Settings…")
    s.wait(lambda: s.exists(".settings-card"), 5, "no Settings")
    row = s.js("return [...document.querySelectorAll('.set-key-row')].find(r=>r.querySelector('.set-key-label').innerText.trim()==='Play / stop')")
    row.find("button.btn").click()
    s.answer(True)  # "P is used by Pause or resume… Move it here?" → Move
    s.key("p")
    time.sleep(0.3)
    s.by_text("Save", ".settings-card .modal-buttons button", exact=True).click()
    time.sleep(0.5)
    app.focus_wave(s)
    has(line(s), "P play", "line after reassigning Play / stop to P")
    assert not line(s).startswith("Space play"), line(s)


@check("16", "\"All shortcuts\" → the full list", SUB, fresh=True)
def expand(s):
    s.by_text("All shortcuts", ".keys-panel button").click()
    time.sleep(0.3)
    assert s.exists(".keys-panel.full"), "not expanded"
    t = s.text(".keys-panel").lower()
    for x in ("Keyboard shortcuts", "Other keys", "Mouse", "In panels", "File", "Edit", "View"):
        has(t, x.lower(), "full list")
    s.by_text("Less", ".keys-panel button", exact=True).click()
    time.sleep(0.3)
    assert not s.exists(".keys-panel.full"), "Less didn't collapse"
    assert s.find(".keys-panel").rect["height"] < 40, "not one line after Less"


@check("16", "Ctrl+/ and View ▸ Shortcuts panel", SUB)
def hide_show(s):
    s.key("ctrl+/")
    time.sleep(0.2)
    assert not s.exists(".keys-panel"), "Ctrl+/ didn't hide it"
    assert not app.menu_item(s, "View", "Shortcuts panel")["checked"], "View item ticked while hidden"
    s.key("ctrl+/")
    time.sleep(0.2)
    assert s.exists(".keys-panel"), "Ctrl+/ didn't show it"
    assert app.menu_item(s, "View", "Shortcuts panel")["checked"], "View item not ticked while shown"
    app.menu(s, "View", "Shortcuts panel")
    assert not s.exists(".keys-panel"), "View ▸ Shortcuts panel didn't hide it"
    app.menu(s, "View", "Shortcuts panel")
    assert s.exists(".keys-panel"), "View ▸ Shortcuts panel didn't show it"
    s.find(".keys-panel .keys-x").click()
    time.sleep(0.2)
    assert not s.exists(".keys-panel"), "× didn't hide it"
    s.key("ctrl+/")


@check("16", "Help ▸ Keyboard shortcuts opens it expanded", SUB)
def help_menu(s):
    app.menu(s, "Help", "Keyboard shortcuts")
    time.sleep(0.2)
    assert s.exists(".keys-panel.full"), "not open expanded"
    s.by_text("Less", ".keys-panel button", exact=True).click()


@check("16", "On/off and expanded survive a restart", SUB, fresh=True, close_after=True)
def survives(s):
    from wd import Session
    s.by_text("All shortcuts", ".keys-panel button").click()
    time.sleep(0.3)
    s.close()
    # expanded survives
    a = Session(PROFILE, keep_profile=True)
    try:
        assert a.exists(".keys-panel.full"), "expanded not kept after restart"
        a.key("ctrl+/")
        a.wait(lambda: not a.exists(".keys-panel"), 3, "Ctrl+/ didn't hide it")
        time.sleep(1)
    finally:
        a.close()
    b = Session(PROFILE, keep_profile=True)
    try:
        assert not b.exists(".keys-panel"), "hidden not kept after restart"
    finally:
        b.close()
