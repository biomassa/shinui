"""10. Built-in processes (D)."""
import shutil
import time

import numpy as np

import app
import fixtures
import helpers_s05_11 as h
from harness import check, eq, has

PROFILE = "s10"
MANUAL = {("10", "**Listen to previews and A/B.**"): "listening"}
F = {}

PANELS = ["Normalize", "Gain", "Fade In", "Fade Out", "Technical Fades", "Mix to Mono", "Mix Multichannel to Stereo",
          "Resample", "Remove Empty Channels", "Remove DC Offset", "High-Pass Filter", "Auto-trim Silence"]
WHOLE = ["Resample", "Remove DC Offset", "Remove Empty Channels"]


def setup(s):
    if not F:
        F.update(fixtures.make_all())
        # 4 ch with a DC offset, silent head and tail, and an empty channel: every process changes it
        d = fixtures.tone(2, 200, 4, amp=0.4) + 0.1
        d[:, 2] = 0.0
        sil = np.zeros((int(0.3 * fixtures.RATE), 4))
        F["busy"] = fixtures.write_wav(fixtures.FIX / "busy.wav", np.concatenate([sil, d, sil]))


def fresh(s, key="stereo", name="bt.wav"):
    p = fixtures.FIX / name
    shutil.copy(F[key], p)
    app.open_file(s, p)
    h.click_wave(s, 0.5)
    return p


def undo_enabled(s):
    return not s.js("return document.querySelector('header.toolbar button[title^=\"Undo\"]').disabled")


def panel_title(s):
    return s.text(".panel .panel-title h2")


def panel_btn(s, label):
    return s.js("return [...document.querySelectorAll('.panel button')].find(b=>b.innerText.trim()===arguments[0])||null", label)


def close_panel(s):
    b = s.js("return document.querySelector('.panel button[aria-label=\"Close process panel\"]')")
    if b:
        b.click()
        time.sleep(0.2)


def save_copy(s, name):
    out = fixtures.FIX / name
    if out.exists():
        out.unlink()
    h.save_as(s, out)
    return h.read_wav_any(out)[1]


@check("10", "Reverse (Ctrl+R) and Trim (Ctrl+T) apply at once")
def reverse_trim(s):
    fresh(s, "voice", "bt1.wav")
    _, src = h.read_wav_any(F["voice"])
    s.key("ctrl+r")
    s.wait(lambda: undo_enabled(s), 10, "Reverse didn't apply")
    assert not s.exists(".panel"), "Reverse opened a panel"
    d = save_copy(s, "bt1_rev.wav")
    assert np.abs(d[:, 0] - src[::-1, 0]).max() < 1e-3, "not reversed"
    h.click_wave(s, 0.25)
    s.key("shift+pagedown")
    sel = h.selection(s)
    s.key("ctrl+t")
    s.wait(lambda: abs(h.length(s) - (sel[1] - sel[0])) <= 1, 10, f"Trim didn't leave the selection {sel}: length {h.length(s)}")
    assert not s.exists(".panel"), "Trim opened a panel"


@check("10", "Panels open for Normalize")
def panels(s):
    fresh(s, "quad", "bt2.wav")
    keys = {"Normalize": "ctrl+n", "Gain": "ctrl+g", "Mix to Mono": "ctrl+m"}
    missing = []
    for t in PANELS:
        app.menu(s, "Process", t)
        try:
            s.wait(lambda: panel_title(s) == t, 5)
        except AssertionError:
            missing.append(t)
            if undo_enabled(s):
                s.key("ctrl+z")
            continue
        close_panel(s)
        if t in keys:
            h.click_wave(s, 0.5)
            s.key(keys[t])
            s.wait(lambda: panel_title(s) == t, 5, f"{keys[t]}: no {t} panel")
            close_panel(s)
    assert not missing, f"no panel for {missing}: Process ▸ Technical Fades applies at once (App.tsx INSTANT set, line 1454)"


def playing(s):
    return not s.js("return document.querySelector('header.toolbar button[title^=\"Stop\"]').disabled")


@check("10", "Range processes: auto-preview", timeout=120)
def range_flow(s):
    fresh(s, "stereo", "bt3.wav")
    h.click_wave(s, 0.2)
    s.key("shift+pagedown")
    sel = h.selection(s)
    s.key("ctrl+g")
    s.wait(lambda: s.exists(".panel .preview-status.ready"), 20, "no auto-preview")
    # A/B is for a playing preview
    eq(s.js("return arguments[0].disabled", panel_btn(s, "A/B")), True, "A/B before playing")
    panel_btn(s, "Play preview").click()
    s.wait(lambda: s.js("const b=[...document.querySelectorAll('.panel button')].find(b=>b.innerText.trim()==='A/B');return b&&!b.disabled"), 5, "A/B not enabled while the preview plays")
    ab = panel_btn(s, "A/B")
    ab.click()
    time.sleep(0.2)
    eq(ab.attr("aria-pressed"), "true", "A/B pressed")
    stop = s.js("return [...document.querySelectorAll('.panel button')].find(b=>/Stop/.test(b.innerText))||null")
    if stop:
        stop.click()
    time.sleep(0.3)
    # Apply to New buffer → a new file of the selection's length
    n0 = len(h.rows(s))
    s.by_text("New buffer", ".panel .seg button", exact=True).click()
    panel_btn(s, "Apply").click()
    s.wait(lambda: len(h.rows(s)) == n0 + 1, 20, "Apply to New buffer made no file")
    time.sleep(0.5)
    eq(h.length(s), sel[1] - sel[0], "new buffer length")
    # Apply to Selection on the source
    s.js("[...document.querySelectorAll('aside.files .file-row')].find(r=>r.querySelector('.file-title').innerText==='bt3.wav').click()")
    time.sleep(0.4)
    if not s.exists(".panel"):
        s.key("ctrl+g")
        s.wait(lambda: s.exists(".panel"), 5)
    s.by_text("Selection", ".panel .seg button", exact=True).click()
    panel_btn(s, "Apply").click()
    s.wait(lambda: undo_enabled(s), 20, "Apply to Selection changed nothing")
    eq(h.length(s), 3000, "source length after Apply to Selection")
    close_panel(s)


@check("10", "Whole-file processes")
def whole_file(s):
    fresh(s, "eight", "bt4.wav")
    for t in WHOLE:
        app.menu(s, "Process", t)
        s.wait(lambda: panel_title(s) == t, 5, f"no {t} panel")
        time.sleep(0.8)
        txt = s.find(".panel").text
        has(txt, "Acts on the whole file.", t)
        assert panel_btn(s, "Play preview") is None and not s.exists(".panel .preview-status"), f"{t} shows a preview"
        close_panel(s)


@check("10", "Every result undoes with Ctrl+Z", timeout=300)
def undo_all(s):
    fresh(s, "busy", "bt5.wav")
    base_st = h.st(s)
    new_only = []
    for t in ["Reverse", "Trim"] + PANELS:
        h.click_wave(s, 0.3)
        s.key("shift+pagedown")
        app.menu(s, "Process", t)
        to_new = False
        if t not in ("Reverse", "Trim", "Technical Fades"):
            s.wait(lambda: panel_title(s) == t, 5, f"no {t} panel")
            seg = s.js("return [...document.querySelectorAll('.panel .seg[aria-label=\"Apply to\"] button')].find(b=>b.innerText.trim()==='Selection')||null")
            if seg is not None:
                if s.js("return arguments[0].disabled", seg):
                    to_new = True
                else:
                    seg.click()
            if t == "Remove DC Offset":  # the fixture's silence makes its median 0: measure by mean
                s.by_text("Mean", ".panel .seg button", exact=True).click()
                time.sleep(0.3)
            if t == "Resample":  # the default is the file's own rate: a no-op
                inp = s.find(".panel input[type=number]")
                inp.click()
                s.key("ctrl+a")
                s.type("44100")
                s.key("enter")
                time.sleep(0.3)
            s.wait(lambda: panel_btn(s, "Apply") and s.js("return !arguments[0].disabled", panel_btn(s, "Apply")), 20, f"{t}: Apply greyed")
            n0 = len(h.rows(s))
            panel_btn(s, "Apply").click()
        if to_new:
            s.wait(lambda: len(h.rows(s)) == n0 + 1, 30, f"{t} gave no new file")
            new_only.append(t)
            close_panel(s)
            s.answer("Don't save")
            s.key("ctrl+w")
            s.wait(lambda: len(h.rows(s)) == n0, 5, f"{t}: result not closed")
            s.js("[...document.querySelectorAll('aside.files .file-row')].find(r=>r.querySelector('.file-title').innerText==='bt5.wav').click()")
            time.sleep(0.4)
            continue
        s.wait(lambda: undo_enabled(s), 30, f"{t} gave no result")
        close_panel(s)
        h.click_wave(s, 0.5)
        s.key("ctrl+z")
        s.wait(lambda: not undo_enabled(s), 10, f"{t}: Ctrl+Z left something to undo")
        s.key("esc")
        h.click_wave(s, 0.5)
        time.sleep(0.3)
        eq(h.st(s).split("Cursor")[0], base_st.split("Cursor")[0], f"{t}: status after Ctrl+Z")
        s.key("ctrl+f")
    if new_only:
        from harness import Partial
        raise Partial(f"checked: Ctrl+Z undoes every in-place result; {', '.join(new_only)} can only go to a new buffer (Selection greyed), so there is nothing to undo in the source")
