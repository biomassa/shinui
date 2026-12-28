"""16. File ▸ Open Recent (2026-12-28)."""
import shutil
import time

import app
from fixtures import make_all
from harness import check, eq
from wd import Session

PROFILE = "s16r"
F = {}


def setup(s):
    F.update(make_all())


def recent(s):
    """The submenu's entries as (name, folder, tooltip); closes the menu."""
    app.menu(s, "File", "Open Recent")
    r = s.js("return [...document.querySelectorAll('.menu-sub .menu-item')].map(e=>[e.querySelector('.menu-label').innerText.trim(), e.querySelector('.menu-keys').innerText.trim(), e.title])")
    s.shot("recent_menu")
    s.key("esc")
    s.key("esc")
    time.sleep(0.2)
    return r


@check("16", "File ▸ Open Recent (2026-12-28)", timeout=150, fresh=True, close_after=True)
def open_recent(s):
    s.wait(lambda: s.exists(".menubar"), 10, "no window")
    eq(app.menu_item(s, "File", "Open Recent")["enabled"], False, "enabled with nothing in it")
    folder = F["voice"].parent / "recent files"
    folder.mkdir(exist_ok=True)
    a, b = folder / "first.wav", folder / "second.wav"
    for p in (a, b):
        shutil.copy(F["voice"], p)
        app.open_file(s, p)
    rows = [[p.name, str(folder), str(p)] for p in (b, a)]
    clear = ["Clear Recent", "", ""]
    time.sleep(0.5)
    eq(recent(s), rows + [clear], "after opening two")
    a.unlink()
    eq(recent(s), rows[:1] + [clear], "with one file gone")
    shutil.copy(F["voice"], a)
    s.close()
    n = Session(PROFILE, keep_profile=True)
    try:
        n.wait(lambda: n.exists(".menubar"), 10, "no window")
        time.sleep(0.5)
        eq(recent(n), rows + [clear], "after a restart, the file back")
        app.menu(n, "File", "Open Recent", "first.wav")
        n.wait(lambda: "first.wav" in (n.text("aside.files") or ""), 10, "first.wav did not open")
        time.sleep(0.5)
        eq([r[0] for r in recent(n)], ["first.wav", "second.wav", "Clear Recent"], "the one just opened is first")
        app.menu(n, "File", "Open Recent", "Clear Recent")
        time.sleep(0.5)
        eq(app.menu_item(n, "File", "Open Recent")["enabled"], False, "enabled after Clear Recent")
    finally:
        n.close()
