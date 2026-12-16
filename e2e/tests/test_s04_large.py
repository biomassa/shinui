"""4. Large files (J): files over Settings ▸ Memory limit are streamed, read-only."""
import re
import time
from pathlib import Path

import app
import helpers_s01_04 as h
from harness import check, eq, has

PROFILE = "s04"
BIG = {}


def setup(s):
    h.fix()
    if not BIG:
        BIG["600"] = h.big_file(600)     # 440 MB, 8 ch, channel 6 empty
        BIG["3000"] = h.big_file(3000)   # 2.2 GB: slow enough to see the reading bar
    h.set_memory_limit(s, 64)


def cursor(s) -> str:
    m = re.search(r"Cursor (\S+)", h.status(s))
    return m.group(1) if m else ""


def playing(s) -> bool:
    """The toolbar's Stop is enabled while the editor plays (its output stream stays open after)."""
    return s.js("const b=[...document.querySelectorAll('header.toolbar button')].find(b=>b.innerText.trim()==='Stop');return !!b&&!b.disabled")


def ensure_big(s, key="600"):
    """The big file open and fully read, active."""
    h.tab(s, "OPEN")
    name = BIG[key].name
    if name not in [r["name"] for r in h.open_rows(s)]:
        h.open_path(s, BIG[key], wait=60)
    else:
        h.open_row(s, name).click()
    s.wait(lambda: not s.exists(".stream-loading"), 60, "still reading")
    app.focus_wave(s, 0.0)
    s.key("home")
    time.sleep(0.2)


@check("4", "Set Settings ▸ Memory limit low")
def appears_at_once(s):
    h.close_all(s)
    t0 = time.time()
    s.answer(str(BIG["3000"]))
    s.key("ctrl+o")
    s.wait(lambda: h.open_count(s) == 1 and s.exists("canvas.wave"), 10, "didn't appear")
    shown = time.time() - t0
    was_reading = s.exists(".stream-loading")
    assert was_reading, "no reading bar: was it read in full before showing?"
    assert shown < 3, f"took {shown:.1f}s to appear"
    has(h.status(s), "0:50:00.000", "its length shows at once")
    s.wait(lambda: not s.exists(".stream-loading"), 90, "never finished reading")


@check("4", "While reading: \"Reading <file>… n%\" with a bar and Cancel; other files stay usable.")
def reading_bar(s):
    h.close_all(s)
    h.open_path(s, h.fix()["stereo"])
    s.answer(str(BIG["3000"]))
    s.key("ctrl+o")
    s.wait(lambda: s.exists(".stream-loading"), 10, "no reading bar")
    txt = s.text(".stream-loading")
    assert re.match(r"Reading big3000\.wav… \d+%", txt), txt
    assert s.exists(".stream-loading .stream-bar > div"), "no bar"
    assert s.by_text("Cancel", ".stream-loading button", exact=True), "no Cancel"
    # switch to the other file while reading, and edit it
    h.tab(s, "OPEN")
    h.open_row(s, "b.wav").click()
    s.wait(lambda: h.active_name(s) == "b.wav", 3, "couldn't switch while reading")
    h.edit(s)
    still = s.js("return true")
    h.open_row(s, "big3000.wav").click()
    reading_after = s.exists(".stream-loading")
    pct = s.text(".stream-loading") or ""
    assert reading_after, "reading finished before the check (bar gone too fast to judge)"
    assert still and re.search(r"\d+%", pct)
    s.wait(lambda: not s.exists(".stream-loading"), 90, "never finished")


@check("4", "Cancel → the file closes and the previous one is active.")
def reading_cancel(s):
    h.close_all(s)
    h.open_path(s, h.fix()["stereo"])
    s.answer(str(BIG["3000"]))
    s.key("ctrl+o")
    s.wait(lambda: s.exists(".stream-loading button"), 10, "no Cancel")
    s.by_text("Cancel", ".stream-loading button", exact=True).click()
    h.tab(s, "OPEN")
    s.wait(lambda: [r["name"] for r in h.open_rows(s)] == ["b.wav"], 5, f"rows after Cancel: {h.open_rows(s)}")
    eq(h.active_name(s), "b.wav", "active after Cancel")


@check("4", "File list says \"streamed, read-only\"")
def streamed_labels(s):
    ensure_big(s)
    row = [r for r in h.open_rows(s) if r["name"] == BIG["600"].name][0]
    assert row["meta"].endswith("· streamed, read-only"), row["meta"]
    has(s.texts("footer.status .status-flag"), "Streamed, read-only", "status bar")


@check("4", "Navigation, zoom, selection and playback (loop included) work.", timeout=120)
def navigation(s):
    ensure_big(s)
    eq(cursor(s), "0:00:00.000", "Home")
    s.key("end")
    eq(cursor(s), "0:10:00.000", "End")
    s.key("home")
    s.key("right")
    c1 = cursor(s)
    assert c1 != "0:00:00.000", "Right didn't move"
    s.key("pagedown")
    assert cursor(s) > c1, "PageDown didn't move"
    s.key("home")
    ruler = lambda: s.js("return document.querySelector('canvas.ruler').toDataURL()")
    r0 = ruler()
    s.key("up", repeat=3)
    time.sleep(0.4)
    assert ruler() != r0, "Up didn't zoom (ruler unchanged)"
    s.key("ctrl+f")
    s.key("shift+right", repeat=3)
    time.sleep(0.2)
    assert "Selection 0:00:00.000 –" in h.status(s), f"no selection: {h.status(s)}"
    # playback: Space starts, Space stops
    s.key("space")
    s.wait(lambda: playing(s) and h.app_streams(s), 5, "Space didn't start playback")
    s.key("space")
    s.wait(lambda: not playing(s), 5, "Space didn't stop playback")
    # loop: a short selection played with Loop on keeps playing past its length
    s.key("esc")
    s.key("ctrl+f")
    s.key("home")
    s.key("shift+right")  # one column at full view, about 0.5 s
    sel = re.search(r"\((\d+):(\d+):([\d.]+)\)", h.status(s))
    assert sel, f"no selection made: {h.status(s)}"
    dur = int(sel.group(2)) * 60 + float(sel.group(3))
    assert 0 < dur < 3, f"selection {dur}s"
    if not app.menu_item(s, "Play", "Loop")["checked"]:
        s.key("l")
    assert app.menu_item(s, "Play", "Loop")["checked"], "Loop not on"
    s.key("space")
    s.wait(lambda: playing(s), 5, "loop playback didn't start")
    time.sleep(dur * 2 + 1.5)
    assert playing(s), f"stopped after {dur*2+1.5:.1f}s of a {dur}s looped selection"
    s.key("space")
    s.wait(lambda: not playing(s), 5, "Space didn't stop the loop")
    s.key("l")
    # without Loop it ends by itself
    s.key("space")
    s.wait(lambda: playing(s), 5, "playback didn't start")
    s.wait(lambda: not playing(s), dur + 5, "playback without Loop didn't end")


@check("4", "Edit keys (e.g. Ctrl+X) are greyed")
def edit_greyed(s):
    ensure_big(s)
    s.key("shift+right", repeat=3)
    for label in ("Cut", "Copy", "Paste", "Delete"):
        assert not app.menu_item(s, "Edit", label)["enabled"], f"{label} not greyed"
    app.focus_wave(s, 0.1)
    s.key("shift+right", repeat=3)
    s.key("ctrl+x")
    s.wait(lambda: "Cut doesn't work on a streamed file. Remove Empty Channels, then Save As or Export Channels to get a file you can edit." in h.status(s),
           3, f"status: {h.status(s)!r}")


def remove_empty(s):
    app.menu(s, "Process", "Remove Empty Channels")
    s.wait(lambda: s.exists(".panel"), 5, "no panel")
    s.wait(lambda: "Removes 1 of 8 channels." in (s.text(".panel") or ""), 20, f"panel: {s.text('.panel')!r}")
    has(s.text(".panel"), "Acts on the whole file.", "panel")
    s.by_text("Apply", ".panel button", exact=True).click()
    s.wait(lambda: " 7 ch " in h.status(s), 60, f"status after Apply: {h.status(s)!r}")


@check("4", "Process ▸ Remove Empty Channels removes empty channels.", timeout=120)
def remove_empty_channels(s):
    ensure_big(s)
    remove_empty(s)
    s.key("esc")


@check("4", "Ctrl+Z / Ctrl+Shift+Z undo and redo that.", timeout=120)
def undo_redo(s):
    ensure_big(s)
    if " 7 ch " not in h.status(s):
        remove_empty(s)
        s.key("esc")
    app.focus_wave(s, 0.2)
    s.key("ctrl+z")
    s.wait(lambda: " 8 ch " in h.status(s), 30, f"undo: {h.status(s)!r}")
    s.key("ctrl+shift+z")
    s.wait(lambda: " 7 ch " in h.status(s), 30, f"redo: {h.status(s)!r}")


@check("4", "Save As writes a new file and reopens it", timeout=240)
def save_as_reopens(s):
    ensure_big(s)
    if " 7 ch " not in h.status(s):
        remove_empty(s)
        s.key("esc")
    out = BIG["600"].parent / "seven.wav"
    out.unlink(missing_ok=True)
    # first with the low limit: still too big, reopens streamed
    s.answer(str(out))
    s.key("ctrl+shift+s")
    h.modal(s, "Save As")
    h.modal_button(s, "Save", "Save As").click()
    h.tab(s, "OPEN")
    s.wait(lambda: "seven.wav" in [r["name"] for r in h.open_rows(s)], 120, "not reopened as seven.wav")
    s.wait(lambda: not s.exists(".stream-loading"), 60, "still reading")
    w = h.wav_info(out)
    eq((w["channels"], w["frames"]), (7, 48000 * 600), "the new file")
    row = [r for r in h.open_rows(s) if r["name"] == "seven.wav"][0]
    has(row["meta"], "streamed", "still too big for 64 MB")
    # with a limit it fits in: Save As reopens it editable
    h.set_memory_limit(s, 4096)
    out2 = out.parent / "seven2.wav"
    out2.unlink(missing_ok=True)
    s.answer(str(out2))
    app.focus_wave(s, 0.2)
    s.key("ctrl+shift+s")
    h.modal(s, "Save As")
    h.modal_button(s, "Save", "Save As").click()
    h.tab(s, "OPEN")
    s.wait(lambda: "seven2.wav" in [r["name"] for r in h.open_rows(s)], 120, "not reopened as seven2.wav")
    time.sleep(1)
    row = [r for r in h.open_rows(s) if r["name"] == "seven2.wav"][0]
    assert "streamed" not in row["meta"], f"not editable: {row['meta']}"
    assert "Streamed" not in h.status(s)
    app.focus_wave(s, 0.2)
    s.key("shift+right", repeat=2)
    assert app.menu_item(s, "Edit", "Cut")["enabled"], "Cut greyed on the reopened file"
    h.set_memory_limit(s, 64)
    h.close_all(s)
    out.unlink(missing_ok=True)
    out2.unlink(missing_ok=True)


@check("4", "Save As onto the same file")
def save_over(s):
    ensure_big(s)
    s.dialogs()
    s.answer(str(BIG["600"]))
    s.key("ctrl+shift+s")
    h.modal(s, "Save As")
    h.modal_button(s, "Save", "Save As").click()
    s.wait(lambda: [x for x in s.dialogs(clear=False) if x["kind"] == "message"], 10, "no message")
    msgs = [x["message"] for x in s.dialogs() if x["kind"] == "message"]
    assert any("Can't save over the file being read. Pick another name." in m for m in msgs), msgs
    eq(h.wav_info(BIG["600"])["channels"], 8, "the file is untouched")


@check("4", "File ▸ Export Channels writes the chosen mono / pair files.", timeout=180)
def export_channels(s):
    ensure_big(s)
    d = BIG["600"].parent / "chx"
    import shutil
    shutil.rmtree(d, ignore_errors=True)
    app.menu(s, "File", "Export Channels…")
    h.modal(s, "Export Channels")
    time.sleep(0.5)
    el = s.find('.modal-card input[aria-label="Subfolder"]')
    el.click()
    s.type("chx")
    n = len(s.texts('.modal-card .builtin-ch'))
    # Ch 1 pairs with 2; Ch 3 mono; the rest skipped
    s.find('.modal-card .seg[aria-label="Ch 1"] button:nth-child(3)').click()
    s.find('.modal-card .seg[aria-label="Ch 3"] button:nth-child(1)').click()
    for i in range(4, n + 1):
        s.find(f'.modal-card .seg[aria-label="Ch {i}"] button:nth-child(2)').click()
    h.modal_button(s, "Export", "Export Channels").click()
    s.wait(lambda: d.exists() and len(list(d.glob("*.wav"))) == 2 and "Exported" in h.status(s), 120, "not written")
    files = sorted(x.name for x in d.iterdir())
    eq(files, ["big600_ch1-2.wav", "big600_ch3.wav"], "files")
    a, b = h.wav_info(d / files[0]), h.wav_info(d / files[1])
    eq((a["channels"], b["channels"]), (2, 1), "pair / mono")
    eq((a["frames"], b["frames"]), (48000 * 600, 48000 * 600), "full length")
    shutil.rmtree(d, ignore_errors=True)
