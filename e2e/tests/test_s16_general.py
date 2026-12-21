"""16. General, and the shortcuts panel (2026-12-15)."""
import time

import app
from fixtures import make_all
from harness import check, eq, has

SUB = "Shortcuts panel"
TH = "Themes"
NB = "Number bars"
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


# ---- themes (2026-12-21) -----------------------------------------------------------------------

def _node(s):
    """Switches to the node window, opening it the first time."""
    hs = [h for h in s.handles() if h != s.main]
    if hs:
        s.switch(hs[0])
    else:
        app.node_window(s)


def _base(s):
    return s.js("return getComputedStyle(document.documentElement).getPropertyValue('--base').trim()")


def _open_theme_menu(s):
    s.by_text("View", ".menubar .menu-title", exact=True).click()
    time.sleep(0.2)
    s.by_text("Theme", ".menu-pop .menu-item").click()
    time.sleep(0.2)
    return [t.strip() for t in s.texts(".menu-sub .menu-item .menu-label")]


def _sub_item(s, label):
    return s.js("""for (const e of document.querySelectorAll('.menu-sub .menu-item'))
        if (e.querySelector('.menu-label').innerText.trim()===arguments[0]) return e; return null""", label)


def _close_menu(s):
    s.key("esc")
    s.key("esc")
    time.sleep(0.2)


@check("16", "View ▸ Theme, in the editor and in the node window", TH)
def theme_menu(s):
    s.switch_main()
    names = _open_theme_menu(s)
    eq(names[:3], ["shinui", "catppuccin-mocha", "catppuccin-latte"], "first themes")
    eq(len(names), 20, "themes without files")
    checked = s.js("return [...document.querySelectorAll('.menu-sub .menu-item')].filter(e=>e.querySelector('.menu-check svg')).map(e=>e.innerText.trim())")
    eq(checked, ["shinui"], "checked")
    _close_menu(s)
    _node(s)
    eq(len(_open_theme_menu(s)), 20, "node window themes")
    _close_menu(s)
    s.switch_main()


@check("16", "Hover a theme", TH)
def theme_hover(s):
    s.switch_main()
    eq(_base(s), "#1e1e2e", "base at the start")
    _open_theme_menu(s)
    _sub_item(s, "nord").hover()
    time.sleep(0.4)
    eq(_base(s), "#2e3440", "base while nord is hovered")
    s.key("esc")
    s.key("esc")
    time.sleep(0.4)
    eq(_base(s), "#1e1e2e", "base after Esc")


@check("16", "Click a theme", TH)
def theme_keep(s):
    s.switch_main()
    _open_theme_menu(s)
    _sub_item(s, "catppuccin-latte").click()
    time.sleep(0.6)
    try:
        eq(_base(s), "#eff1f5", "editor base")
        cfg = (s.prof / "config" / "shinui" / "config.toml").read_text()
        has(cfg, 'theme = "catppuccin-latte"', "config.toml")
        _node(s)
        eq(_base(s), "#eff1f5", "node window base")
    finally:
        s.switch_main()
        _open_theme_menu(s)
        _sub_item(s, "shinui").click()
        time.sleep(0.4)


@check("16", "Copy docs/themes/everforest-dark.toml", TH)
def theme_file_live(s):
    import shutil
    from pathlib import Path
    s.switch_main()
    d = s.prof / "config" / "shinui" / "themes"
    d.mkdir(parents=True, exist_ok=True)
    src = Path(__file__).resolve().parents[2] / "docs" / "themes" / "everforest-dark.toml"
    shutil.copy(src, d / "everforest-dark.toml")
    try:
        s.wait(lambda: "everforest-dark (file)" in (_open_theme_menu(s) or []) or _close_menu(s), 5, "file theme not listed")
        _close_menu(s)   # the list may be rebuilt while open; pick from a fresh one
        time.sleep(0.5)
        _open_theme_menu(s)
        _sub_item(s, "everforest-dark (file)").click()
        time.sleep(0.4)
        eq(_base(s), "#2d353b", "everforest base")
        t = (d / "everforest-dark.toml").read_text().replace('"#2d353b"', '"#303030"')
        (d / "everforest-dark.toml").write_text(t)
        s.wait(lambda: _base(s) == "#303030" or None, 5, "edited file not shown")
    finally:
        _open_theme_menu(s)
        _sub_item(s, "shinui").click()
        time.sleep(0.3)
        (d / "everforest-dark.toml").unlink(missing_ok=True)


@check("16", "A broken theme file", TH)
def theme_file_error(s):
    s.switch_main()
    d = s.prof / "config" / "shinui" / "themes"
    d.mkdir(parents=True, exist_ok=True)
    f = d / "broken.toml"
    f.write_text('background = "#123"\n')
    try:
        msg = s.wait(lambda: s.js("return (document.querySelector('footer.status .status-error')||{}).innerText||null"), 5, "no error in the status line")
        has(msg, "broken.toml", "error")
        f.unlink()
        s.wait(lambda: not s.exists("footer.status .status-error") or None, 5, "error stayed after the file went")
    finally:
        f.unlink(missing_ok=True)


@check("16", "A setting without a range", NB)
def bar_drag_scaled(s):
    import helpers_s12_13 as h12
    _node(s)
    s.clear_answers()
    s.answer("Don't save")
    s.by_text("New", ".nw-top .nw-btn", exact=True).click()
    time.sleep(0.4)
    s.clear_answers()
    p = h12.nw_search_drag(s, "percussive audio groove", "Percussive Audio Groove Creator", h12.canvas_pt(s, 0.5, 0.3))
    bar = s.find(f'.nw-node[data-id="{p["id"]}"] .bar-field[aria-label="Tempo_BPM"]')
    val = lambda: float(s.js("return arguments[0].getAttribute('aria-valuenow')", bar))
    eq(val(), 120.0, "default")
    r = bar.rect
    x, y = r["x"] + r["width"] / 2, r["y"] + r["height"] / 2
    s.drag((x, y), (x + 50, y), steps=10)
    time.sleep(0.3)
    v = val()
    assert 170 <= v <= 190, f"50 px moved 120 to {v}"
    eq(v, round(v), "whole numbers while dragging")


UP = "Updates"


def _status(s):
    return s.js("return document.querySelector('footer.status').innerText")


@check("16", "Help ▸ Check for updates", UP)
def update_check_menu(s):
    s.switch_main()
    app.menu(s, "Help", "Check for updates")
    msg = s.wait(lambda: (lambda t: t if ("latest version" in t or "Could not check" in t or " is out" in t) else None)(_status(s)), 20, "no result in the status line")
    assert ("is the latest version" in msg) or ("Could not check for updates: " in msg) or (" is out" in msg), msg


@check("16", "A newer version", UP)
def update_note(s):
    s.switch_main()
    cur = s.js("return window.__TAURI_INTERNALS__.invoke('update_info').then(i => i.current)")
    s.js("localStorage.setItem('shinui.checkUpdates','1');"
         "localStorage.setItem('shinui.updateLast', JSON.stringify({latest:'9.9.9', newer:true, at:Date.now(), current:arguments[0]}))", cur)
    s.js("location.reload()")
    try:
        note = s.wait(lambda: s.js("return (document.querySelector('footer.status .update-note')||{}).innerText||null"), 10, "no update note")
        has(" ".join(note.split()), "shinui 9.9.9 is out · Update", "note")
        s.shot("update_note_visible")
        # Off in Settings → no note after a restart.
        s.js("localStorage.setItem('shinui.checkUpdates','0')")
        s.js("location.reload()")
        time.sleep(2)
        assert not s.exists("footer.status .update-note"), "note shown with the check off"
    finally:
        s.js("localStorage.removeItem('shinui.updateLast'); localStorage.setItem('shinui.checkUpdates','1')")
        s.js("location.reload()")
        time.sleep(2)


@check("16", "Settings ▸ Updates", UP)
def update_setting(s):
    s.switch_main()
    app.menu(s, "File", "Settings…")
    s.wait(lambda: s.exists(".settings-card"), 5, "no Settings")
    try:
        heads = s.texts(".settings-card h3")
        assert "UPDATES" in [h.upper() for h in heads], heads
        lab = s.by_text("Check for updates at start", ".settings-card .prm-check")
        assert s.js("return arguments[0].querySelector('input').checked", lab), "not on by default"
    finally:
        s.key("esc")
        time.sleep(0.3)
