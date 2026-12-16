"""1. Files and buffers (K): the sidebar, BROWSE and OPEN."""
import os
import re
import time
from pathlib import Path

import app
import helpers_s01_04 as h
from harness import Partial, check, eq, has
from wd import Session

PROFILE = "s01"
MANUAL = {
    ("1", "Show in File Manager opens"): "left out on purpose: it opens a file manager on your real screen",
}


def setup(s):
    h.fix()


def fresh_browse(s):
    """BROWSE at a private copy of the browse fixture folder."""
    src = h.fix()["browse"]
    import shutil
    dst = h.work(h.fix()["stereo"]).parent / "browse"
    shutil.copytree(src, dst)
    h.browse_to(s, dst)
    return dst


def focus_browse_list(s, name=None):
    row = h.browse_row(s, name) if name else s.find(".browse-list .browse-row")
    row.click()
    time.sleep(0.15)


# --- Sidebar and BROWSE ------------------------------------------------------------------------
@check("1", "Sidebar tabs read OPEN n · BROWSE · PROCESSES.", "Sidebar")
def tabs(s):
    labels = h.tab_labels(s)
    eq(labels[1:], ["BROWSE", "PROCESSES"], "tabs")
    assert re.fullmatch(r"OPEN( \d+)?", labels[0]), labels[0]
    h.open_path(s, h.fix()["stereo"])
    n = h.open_count(s)
    eq(h.tab_labels(s)[0], f"OPEN {n}", "OPEN tab with a file open")
    assert n >= 1


@check("1", "BROWSE shows ↑ parent, the path, Choose… and Filter.", "Sidebar")
def browse_head(s):
    d = fresh_browse(s)
    r = s.js("""const q=s=>document.querySelector(s);
        return {up:(q('.browse-head .icon-btn')||{}).ariaLabel||q('.browse-head .icon-btn')?.getAttribute('aria-label'),
                path:q('.browse-path')?.innerText, choose:q('.browse-head .btn')?.innerText,
                filter:q('.browse-filter input')?.placeholder}""")
    eq(r["up"], "Parent folder", "↑ button")
    eq(r["path"], str(d), "path")
    eq(r["choose"], "Choose…", "Choose button")
    eq(r["filter"], "Filter", "filter field")


@check("1", "BROWSE lists folders and WAV/FLAC/AIFF only", "Sidebar")
def browse_list(s):
    fresh_browse(s)
    eq([r["name"] for r in h.browse_rows(s)], ["..", "sub", "a.wav", "b.wav", "c.flac", "d.aiff"], "rows")


@check("1", "BROWSE rows show rate · depth · channels · length.", "Sidebar")
def browse_meta(s):
    fresh_browse(s)
    meta = {r["name"]: r["meta"] for r in h.browse_rows(s)}
    for n in ("a.wav", "c.flac", "d.aiff"):
        assert re.fullmatch(r"48 kHz · (16|24)-bit · 2 ch · 0:03", meta[n]), f"{n}: {meta[n]!r}"
    eq(meta["sub"], "", "folder row meta")


@check("1", "BROWSE starts at the last folder.", "Sidebar", fresh=True, close_after=True)
def browse_restart(s):
    d = fresh_browse(s)
    time.sleep(0.5)
    s.close()
    s2 = Session(PROFILE, keep_profile=True)
    try:
        h.tab(s2, "BROWSE")
        s2.wait(lambda: s2.js("return (document.querySelector('.browse-path')||{}).title") == str(d), 5,
                "BROWSE didn't start at the last folder")
    finally:
        s2.close()


@check("1", "Keys in BROWSE: Up/Down, Home/End, PageUp/Down move.", "Sidebar")
def browse_keys(s):
    d = fresh_browse(s)
    for i in range(40):  # enough rows for PageDown to move by more than one
        (d / "sub" / f"x{i:02}").mkdir()
    s.clear_answers()
    h.browse_to(s, d / "sub")
    focus_browse_list(s, "..")
    names = [r["name"] for r in h.browse_rows(s)]
    idx = lambda: names.index(h.browse_active(s))
    eq(idx(), 0, "start")
    s.key("down"); eq(idx(), 1, "Down")
    s.key("down"); eq(idx(), 2, "Down again")
    s.key("up"); eq(idx(), 1, "Up")
    s.key("end"); eq(idx(), len(names) - 1, "End")
    s.key("home"); eq(idx(), 0, "Home")
    s.key("pagedown")
    p = idx()
    assert p > 1, f"PageDown moved to {p}"
    s.key("pagedown")
    assert idx() > p, "second PageDown didn't move"
    q = idx()
    s.key("pageup")
    eq(idx(), q - p, "PageUp moves back a page")


@check("1", "Enter / double-click opens a file.", "Sidebar")
def browse_open(s):
    h.close_all(s)
    fresh_browse(s)
    focus_browse_list(s, "a.wav")
    s.key("enter")
    s.wait(lambda: h.open_count(s) == 1, 10, "Enter didn't open a.wav")
    h.tab(s, "BROWSE")
    h.browse_row(s, "c.flac").dclick()
    s.wait(lambda: h.open_count(s) == 2, 10, "double-click didn't open c.flac")
    h.tab(s, "OPEN")
    eq(h.active_name(s), "c.flac", "active after double-click")
    h.tab(s, "BROWSE")
    # Enter on a folder goes into it
    focus_browse_list(s, "sub")
    s.key("enter")
    s.wait(lambda: s.js("return document.querySelector('.browse-path').title").endswith("/sub"), 5, "Enter on a folder")


@check("1", "Backspace goes to the parent folder.", "Sidebar")
def browse_back(s):
    d = fresh_browse(s)
    h.browse_to(s, d / "sub")
    focus_browse_list(s)
    s.key("backspace")
    s.wait(lambda: s.js("return document.querySelector('.browse-path').title") == str(d), 5, "Backspace didn't go up")
    eq(h.browse_active(s), "sub", "the folder it came from is selected")


@check("1", "F2 renames.", "Sidebar")
def browse_rename(s):
    d = fresh_browse(s)
    focus_browse_list(s, "a.wav")
    s.key("f2")
    inp = s.wait(lambda: s.exists(".browse-rename") and s.find(".browse-rename"), 3, "no rename field")
    sel = s.js("const e=arguments[0];return [e.selectionStart,e.selectionEnd]", inp)
    eq(sel, [0, 1], "the name without its extension is selected")
    s.type("renamed")
    s.key("enter")
    s.wait(lambda: (d / "renamed.wav").exists(), 5, "not renamed on disk")
    assert not (d / "a.wav").exists()
    s.wait(lambda: h.browse_active(s) == "renamed.wav", 3, "renamed row not selected")


@check("1", "Delete → \"Move <name> to the Trash?\".", "Sidebar")
def browse_trash(s):
    d = fresh_browse(s)
    focus_browse_list(s, "b.wav")
    s.dialogs()
    s.answer("Cancel")
    s.key("delete")
    time.sleep(0.5)
    log = [x for x in s.dialogs() if x["kind"] == "message"]
    eq([x["message"] for x in log], ["Move b.wav to the Trash?"], "question")
    eq(log[0]["options"]["buttons"], {"ok": "Move", "cancel": "Cancel"}, "buttons")
    assert (d / "b.wav").exists(), "Cancel still trashed it"
    s.answer("Move")
    s.key("delete")
    s.wait(lambda: not (d / "b.wav").exists(), 5, "Move didn't trash it")
    assert "b.wav" not in [r["name"] for r in h.browse_rows(s)]
    trash = s.prof / "data" / "Trash" / "files"
    assert any(p.name.startswith("b") for p in trash.iterdir()), f"not in the profile's Trash: {list(trash.iterdir())}"


@check("1", "Typing filters the list.", "Sidebar")
def browse_filter(s):
    fresh_browse(s)
    focus_browse_list(s, "a.wav")
    s.type("fl")
    time.sleep(0.3)
    eq(s.js("return document.querySelector('.browse-filter input').value"), "fl", "filter field")
    eq([r["name"] for r in h.browse_rows(s)], ["..", "c.flac"], "rows while filtering")
    s.type("zz")
    time.sleep(0.2)
    has(s.text(".browse-list") or "", "Nothing matches “flzz”.", "empty note")
    s.key("esc")
    time.sleep(0.2)
    eq(len(h.browse_rows(s)), 6, "Esc clears the filter")


@check("1", "A toggles audition.", "Sidebar")
def audition(s):
    fresh_browse(s)
    focus_browse_list(s, "a.wav")
    btn = lambda: s.js("return document.querySelector('.browse-filter .icon-btn').getAttribute('aria-pressed')")
    eq(btn(), "false", "audition off at first")
    s.key("a")
    eq(btn(), "true", "A turns audition on")
    s.wait(lambda: h.app_streams(s), 3, "no playback after A on a file")
    s.key("down")  # b.wav
    s.wait(lambda: h.app_streams(s), 3, "no playback after moving to the next file")
    s.key("a")
    eq(btn(), "false", "A turns it off")
    s.wait(lambda: not h.app_streams(s), 3, "playback goes on after audition off")
    raise Partial("checked: A toggles audition, a playback stream starts on the selected file; "
                  "not checked: the 300 ms rest and what it sounds like (listen)")


@check("1", "Space stops the audition.", "Sidebar")
def audition_space(s):
    fresh_browse(s)
    focus_browse_list(s, "a.wav")
    s.key("a")
    try:
        s.wait(lambda: h.app_streams(s), 3, "audition didn't play")
        s.key("space")
        s.wait(lambda: not h.app_streams(s), 2, "Space didn't stop the audition")
    finally:
        if s.js("return document.querySelector('.browse-filter .icon-btn').getAttribute('aria-pressed')") == "true":
            s.key("a")


# --- OPEN ------------------------------------------------------------------------------------------
def open_two(s):
    h.close_all(s)
    a = h.work(h.fix()["stereo"], "one.wav")
    b = h.work(h.fix()["mono"], "two.wav")
    h.open_path(s, a)
    h.open_path(s, b)
    h.tab(s, "OPEN")
    return a, b


@check("1", "Right-click a file in OPEN:", "OPEN")
def open_menu(s):
    open_two(s)
    h.open_row(s, "one.wav").rclick()
    time.sleep(0.2)
    eq(app.menu_labels(s), ["Save", "Save As…", "Rename", "Reload from Disk", "Close", "Move to Trash"], "menu")
    s.key("esc")


@check("1", "F2 and Delete work in OPEN.", "OPEN")
def open_f2_delete(s):
    a, b = open_two(s)
    h.open_row(s, "one.wav").click()
    s.key("f2")
    s.wait(lambda: s.exists("aside.files .browse-rename"), 3, "F2: no rename field")
    s.type("uno")
    s.key("enter")
    s.wait(lambda: (a.parent / "uno.wav").exists(), 5, "F2 rename not on disk")
    s.wait(lambda: h.active_name(s) == "uno.wav", 3, "row not renamed")
    s.dialogs()
    s.answer("Move")
    s.key("delete")
    s.wait(lambda: not (a.parent / "uno.wav").exists(), 5, "Delete didn't trash the file")
    log = [x["message"] for x in s.dialogs() if x["kind"] == "message"]
    eq(log, ["Move uno.wav to the Trash?"], "Delete's question")
    eq([r["name"] for r in h.open_rows(s)], ["two.wav"], "closed after trashing")


@check("1", "Up/Down switch files.", "OPEN")
def open_updown(s):
    open_two(s)
    h.open_row(s, "one.wav").click()
    eq(h.active_name(s), "one.wav", "clicked")
    s.key("down")
    s.wait(lambda: h.active_name(s) == "two.wav", 3, "Down didn't switch")
    s.key("up")
    s.wait(lambda: h.active_name(s) == "one.wav", 3, "Up didn't switch")
    has(h.status(s), "2 ch", "the editor shows one.wav (stereo)")


@check("1", "Filter appears from 8 open files.", "OPEN", timeout=180)
def open_filter(s):
    h.close_all(s)
    for i in range(7):
        h.open_path(s, h.work(h.fix()["mono"], f"f{i}.wav"))
    h.tab(s, "OPEN")
    assert not s.exists("aside.files .browser > .browser-search"), "filter shown with 7 files"
    h.open_path(s, h.work(h.fix()["mono"], "f7.wav"))
    h.tab(s, "OPEN")
    assert s.exists("aside.files .browser > .browser-search"), "no filter with 8 files"
    h.close_all(s)


@check("1", "Rename an open file → renamed on disk together with its .headstails.", "OPEN")
def open_rename_ht(s):
    h.close_all(s)
    p = h.work(h.fix()["stereo"], "ht.wav")
    (p.parent / "ht.headstails").write_text("0.500000000\n1.000000000\n")
    h.open_path(s, p)
    h.tab(s, "OPEN")
    h.open_row(s, "ht.wav").click()
    s.key("f2")
    s.wait(lambda: s.exists("aside.files .browse-rename"), 3, "no rename field")
    s.type("moved")
    s.key("enter")
    s.wait(lambda: (p.parent / "moved.wav").exists(), 5, "wav not renamed")
    assert (p.parent / "moved.headstails").exists(), f"headstails not renamed: {sorted(x.name for x in p.parent.iterdir())}"
    assert not (p.parent / "ht.headstails").exists() and not p.exists()


@check("1", "Reload from Disk on an edited file asks first, then clears undo.", "OPEN")
def open_reload(s):
    h.close_all(s)
    p = h.work(h.fix()["stereo"], "rl.wav")
    h.open_path(s, p)
    h.edit(s)
    assert h.menu_enabled(s, "Edit", "Undo"), "Undo not available after the edit"
    h.tab(s, "OPEN")
    s.dialogs()
    s.answer("Cancel")
    app.menu(s, "File", "Reload from Disk")
    time.sleep(0.4)
    log = [x for x in s.dialogs() if x["kind"] == "message"]
    eq([x["message"] for x in log], ["Reload rl.wav? Unsaved changes are lost."], "question")
    assert h.open_rows(s)[0]["dirty"], "Cancel reloaded anyway"
    s.answer("Reload")
    app.menu(s, "File", "Reload from Disk")
    s.wait(lambda: not h.open_rows(s)[0]["dirty"], 5, "not reloaded")
    assert not h.menu_enabled(s, "Edit", "Undo"), "Undo still available after reload"
    assert not h.menu_enabled(s, "Edit", "Redo"), "Redo available after reload"


@check("1", "Clicking the waveform takes focus off the lists", "OPEN")
def wave_focus(s):
    h.close_all(s)
    p = h.work(h.fix()["stereo"], "wf.wav")
    h.open_path(s, p)
    h.tab(s, "OPEN")
    h.open_row(s, "wf.wav").click()
    # a selection in the waveform: drag across a third of it
    x0, y = app.wave_xy(s, 0.3)
    x1, _ = app.wave_xy(s, 0.6)
    s.drag((x0, y), (x1, y))
    time.sleep(0.3)
    f0 = s.js("return document.querySelector('aside.files .file-meta').innerText")
    s.dialogs()
    s.key("delete")
    time.sleep(0.6)
    eq([x for x in s.dialogs() if x["kind"] == "message"], [], "Delete asked to trash instead of deleting the selection")
    assert p.exists(), "the file was trashed"
    f1 = s.js("return document.querySelector('aside.files .file-meta').innerText")
    assert f1 != f0 and h.open_rows(s)[0]["dirty"], f"selection not deleted: {f0!r} → {f1!r}"


@check("1", "Right-click a BROWSE row:", "Sidebar")
def browse_menu(s):
    fresh_browse(s)
    h.browse_row(s, "a.wav").rclick()
    time.sleep(0.2)
    eq(app.menu_labels(s), ["Open", "Rename", "Move to Trash", "Show in File Manager"], "menu")
    app.click_menu_label(s, "Open")
    s.wait(lambda: h.open_count(s) >= 1, 10, "Open from the menu opened nothing")
    h.tab(s, "BROWSE")
    h.browse_row(s, "..").rclick()
    time.sleep(0.2)
    eq(app.menu_labels(s), [], "no menu on the parent row")
