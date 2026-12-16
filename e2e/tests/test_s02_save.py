"""2. Save (A)."""
import time
from pathlib import Path

import app
import helpers_s01_04 as h
from harness import Partial, check, eq, has

PROFILE = "s02"


def setup(s):
    h.fix()


def panel_save(s, bits_label=None):
    """In the Save As panel: optionally pick a format, then Save."""
    h.modal(s, "Save As")
    if bits_label:
        h.modal_button(s, bits_label, "Save As").click()
    name = s.text('.modal-card[aria-label="Save As"] .modal-file')
    h.modal_button(s, "Save", "Save As").click()
    # gone, or the next file's panel (Save All asks one after another)
    s.wait(lambda: s.text('.modal-card[aria-label="Save As"] .modal-file') != name, 5, "Save As panel stayed open")
    time.sleep(0.3)


@check("2", "Save (Ctrl+S) keeps the file's own format.")
def save_keeps_format(s):
    h.close_all(s)
    for key, bits, fmt in (("stereo24", 24, 1), ("float", 32, 3), ("stereo", 16, 1)):
        p = h.work(h.fix()[key])
        before = p.read_bytes()
        h.open_path(s, p)
        h.edit(s)
        s.dialogs()
        s.key("ctrl+s")
        h.tab(s, "OPEN")
        s.wait(lambda: not any(r["dirty"] for r in h.open_rows(s) if r["name"] == p.name), 10, f"{p.name} not saved")
        eq([x for x in s.dialogs() if x["kind"] in ("save", "message")], [], f"{p.name}: Save asked something")
        w = h.wav_info(p)
        eq((w["bits"], w["fmt"], w["channels"], w["rate"]), (bits, fmt, 2, 48000), f"{p.name} format after Save")
        assert p.read_bytes() != before, f"{p.name} unchanged on disk"


@check("2", "Save As… (Ctrl+Shift+S): the system dialog first")
def save_as(s):
    h.close_all(s)
    p = h.work(h.fix()["stereo24"], "src.wav")
    h.open_path(s, p)
    target = p.parent / "out16"
    s.dialogs()
    s.answer(str(target))
    s.key("ctrl+shift+s")
    h.modal(s, "Save As")
    log = s.dialogs()
    eq([x["kind"] for x in log], ["save"], "the system dialog came first")
    eq(log[0]["options"]["defaultPath"], f"{p.parent}/src.wav", "dialog's default path")
    eq(s.text('.modal-card[aria-label="Save As"] h2'), "Save As", "panel title")
    eq(s.text('.modal-card[aria-label="Save As"] .modal-file'), "out16.wav", "panel file name (.wav added)")
    eq(h.seg_labels(s, "Format"), ["16-bit", "24-bit", "32-bit float"], "Format choices")
    eq(s.js("return document.querySelector('.modal-card .seg[aria-label=\"Format\"] button.on').innerText.trim()"), "24-bit", "starts at the file's depth")
    panel_save(s, "16-bit")
    out = p.parent / "out16.wav"
    s.wait(lambda: out.exists(), 5, "not written")
    w = h.wav_info(out)
    eq((w["bits"], w["fmt"], w["frames"]), (16, 1, h.wav_info(p)["frames"]), "written as 16-bit")
    h.tab(s, "OPEN")
    eq(h.active_name(s), "out16.wav", "the buffer is now the new file")


@check("2", "Dither is greyed at 32-bit float.")
def dither(s):
    h.close_all(s)
    p = h.work(h.fix()["stereo"])
    h.open_path(s, p)
    s.answer(str(p.parent / "d.wav"))
    s.key("ctrl+shift+s")
    h.modal(s, "Save As")
    chk = lambda: s.js("const c=document.querySelector('.modal-card .prm-check input');return [c.disabled, c.closest('label').classList.contains('disabled')]")
    eq(chk(), [False, False], "Dither at 16-bit")
    h.modal_button(s, "32-bit float", "Save As").click()
    eq(chk(), [True, True], "Dither at 32-bit float")
    h.modal_button(s, "24-bit", "Save As").click()
    eq(chk(), [False, False], "Dither back at 24-bit")
    h.modal_button(s, "Cancel", "Save As").click()


def three_dirty(s):
    """A never-saved result, a FLAC source and an AIFF source, all edited."""
    h.close_all(s)
    fl = h.work(h.fix()["flac"], "fl.flac")
    ai = h.work(h.fix()["aiff"], "ai.aiff")
    h.open_path(s, fl)
    h.edit(s)
    h.open_path(s, ai)
    h.edit(s)
    s.key("ctrl+shift+c")  # Copy to New File: a result never saved
    h.tab(s, "OPEN")
    s.wait(lambda: len(h.open_rows(s)) == 3, 5, "Copy to New File made no result")
    new = [r["name"] for r in h.open_rows(s) if r["name"] not in ("fl.flac", "ai.aiff")][0]
    if not any(r["dirty"] for r in h.open_rows(s) if r["name"] == new):
        h.open_row(s, new).click()
    return fl, ai, new


@check("2", "Save All (Ctrl+Alt+S) asks Save As")
def save_all(s):
    fl, ai, new = three_dirty(s)
    rows = {r["name"]: r for r in h.open_rows(s)}
    has(rows[new]["meta"], "not saved", "the result's row")
    out = fl.parent / "res"
    s.dialogs()
    s.answer(str(fl.parent / "fl.wav"), str(ai.parent / "ai.wav"), str(out))
    app.focus_wave(s)
    s.key("ctrl+alt+s")
    for _ in range(3):
        panel_save(s)
    h.tab(s, "OPEN")
    s.wait(lambda: not any(r["dirty"] for r in h.open_rows(s)), 10, "not everything saved")
    log = [x for x in s.dialogs() if x["kind"] == "save"]
    eq([Path(x["options"]["defaultPath"]).name for x in log], ["fl.wav", "ai.wav", Path(new).stem + ".wav"], "Save As per file, same name .wav")
    eq(str(Path(log[0]["options"]["defaultPath"]).parent), str(fl.parent), "beside the FLAC")
    for p in (fl.parent / "fl.wav", ai.parent / "ai.wav", fl.parent / "res.wav"):
        assert p.exists(), f"{p.name} not written"
    assert fl.exists() and ai.exists(), "sources were replaced"


@check("2", "In Save All, Cancel skips one file")
def save_all_cancel(s):
    fl, ai, new = three_dirty(s)
    s.dialogs()
    s.answer(str(fl.parent / "fl.wav"), None, str(fl.parent / "res.wav"))
    app.focus_wave(s)
    s.key("ctrl+alt+s")
    panel_save(s)  # fl
    panel_save(s)  # the result (ai was cancelled in the system dialog)
    h.tab(s, "OPEN")
    time.sleep(0.5)
    dirty = {r["name"]: r["dirty"] for r in h.open_rows(s)}
    eq(dirty.get("ai.aiff"), True, "the cancelled file stays marked")
    assert not dirty.get("fl.wav", True), f"fl not saved: {dirty}"
    eq(len([x for x in s.dialogs() if x["kind"] == "save"]), 3, "Save As asked for each")
    assert not (ai.parent / "ai.wav").exists()


@check("2", "Close with changes:")
def close_changes(s):
    h.close_all(s)
    p = h.work(h.fix()["stereo"], "cl.wav")
    h.open_path(s, p)
    h.edit(s)
    for ans in ("Cancel", "Don't save"):
        s.dialogs()
        s.answer(ans)
        s.key("ctrl+w")
        time.sleep(0.5)
        log = [x for x in s.dialogs() if x["kind"] == "message"]
        eq([x["message"] for x in log], ["Save changes to “cl.wav”?"], "question")
        eq(log[0]["options"]["buttons"], {"yes": "Save", "no": "Don't save", "cancel": "Cancel"}, "buttons")
        if ans == "Cancel":
            eq(h.open_count(s), 1, "Cancel kept it open")
    eq(h.open_count(s), 0, "Don't save closed it")
    # Save saves, then closes
    h.open_path(s, p)
    before = p.read_bytes()
    h.edit(s)
    s.answer("Save")
    s.key("ctrl+w")
    s.wait(lambda: h.open_count(s) == 0, 5, "Save didn't close")
    assert p.read_bytes() != before, "Save didn't write"
    raise Partial("checked: the question, its three buttons and what each does (scripted answers); "
                  "not checked: the real system dialog")


@check("2", "Quit with changes:")
def quit_changes(s):
    h.close_all(s)
    for n in ("q1.wav", "q2.wav"):
        h.open_path(s, h.work(h.fix()["stereo"], n))
        h.edit(s)
    s.dialogs()
    s.answer("Cancel")
    s.key("ctrl+q")
    time.sleep(0.6)
    log = [x for x in s.dialogs() if x["kind"] == "message"]
    eq([x["message"] for x in log], ["2 files have unsaved changes."], "question")
    eq(log[0]["options"]["buttons"], {"yes": "Save all", "no": "Don't save", "cancel": "Cancel"}, "buttons")
    eq(log[0]["options"]["title"], "Quit shinui?", "title")
    eq(h.open_count(s), 2, "Cancel kept the app and files")
    h.close_all(s)
