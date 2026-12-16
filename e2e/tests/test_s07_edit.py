"""7. Edit (C)."""
import shutil
import time

import numpy as np

import app
import fixtures
import helpers_s05_11 as h
from harness import check, eq, has

PROFILE = "s07"
MANUAL = {("7", "**Listen to a resampled paste.**"): "listening"}
F = {}


def setup(s):
    if not F:
        F.update(fixtures.make_all())
        F["k1"] = fixtures.write_wav(fixtures.FIX / "k1.wav", fixtures.tone(6, 50, 1, rate=1000), rate=1000)


def select_ms(s, a, b, total):
    """Selects a..b ms by keys: Home, then Alt+Right steps would be slow; use a drag plus fine keys."""
    x0, y0, w, hh = h.wave_rect(s)
    s.key("ctrl+f")
    s.drag((x0 + w * a / total, y0 + hh * 0.3), (x0 + w * b / total, y0 + hh * 0.3))
    time.sleep(0.2)
    sel = h.selection(s)
    assert sel, "no selection"
    # trim to exact ms with Shift+Alt+arrows (1 kHz file: one sample each)
    while sel[1] < b:
        s.key("shift+alt+right")
        sel = h.selection(s)
    while sel[1] > b:
        s.key("shift+alt+left")
        sel = h.selection(s)
    return sel


def fresh_k1(s):
    p = fixtures.FIX / "k1e.wav"
    shutil.copy(F["k1"], p)
    app.open_file(s, p)
    h.click_wave(s, 0.5)
    return p


@check("7", "Cut / Copy / Paste / Delete work")
def cut_copy_paste_delete(s):
    fresh_k1(s)
    eq(h.length(s), 6000, "length")
    sel = select_ms(s, 1000, 2000, 6000)
    n = sel[1] - sel[0]
    s.key("ctrl+c")
    eq(h.length(s), 6000, "Copy changed the length")
    h.click_wave(s, 0.9)
    s.key("ctrl+v")
    time.sleep(0.4)
    eq(h.length(s), 6000 + n, "after Paste")
    sel = select_ms(s, 500, 1500, 6000 + n)
    m = sel[1] - sel[0]
    s.key("ctrl+x")
    time.sleep(0.4)
    eq(h.length(s), 6000 + n - m, "after Cut")
    sel = select_ms(s, 200, 700, 6000 + n - m)
    k = sel[1] - sel[0]
    s.key("delete")
    time.sleep(0.4)
    eq(h.length(s), 6000 + n - m - k, "after Delete")
    s.key("ctrl+z")
    time.sleep(0.4)
    eq(h.length(s), 6000 + n - m, "Undo of Delete")


@check("7", "Copy to New File (Ctrl+Shift+C)")
def copy_to_new(s):
    fresh_k1(s)
    before = len(h.rows(s))
    sel = select_ms(s, 1000, 2500, 6000)
    s.key("ctrl+shift+c")
    s.wait(lambda: len(h.rows(s)) == before + 1, 5, "no new file")
    time.sleep(0.3)
    eq(h.length(s), sel[1] - sel[0], "new file's length")


def save_wav(s, name):
    out = fixtures.FIX / name
    if out.exists():
        out.unlink()
    h.save_as(s, out)
    return out


def read_wav(p):
    import wave
    with wave.open(str(p)) as w:
        ch, n = w.getnchannels(), w.getnframes()
        d = np.frombuffer(w.readframes(n), "<i2").reshape(-1, ch)
    return d


@check("7", "New File from Left / Right Channel")
def from_channel(s):
    app.open_file(s, F["stereo"])
    _, src = h.read_wav_any(F["stereo"])
    for side, ch in (("Left", 0), ("Right", 1)):
        n0 = len(h.rows(s))
        app.menu(s, "Edit", f"New File from {side} Channel")
        s.wait(lambda: len(h.rows(s)) == n0 + 1, 5, f"no new file from {side}")
        time.sleep(0.3)
        eq(h.channels(s), 1, f"{side}: channels")
        _, d = h.read_wav_any(save_wav(s, f"from_{side}.wav"))
        assert d.shape[0] == src.shape[0] and np.abs(d[:, 0] - src[:, ch]).max() < 1e-3, f"{side}: the new file isn't the {side.lower()} channel"
        s.js("[...document.querySelectorAll('aside.files .file-row')].find(r=>r.querySelector('.file-title').innerText==='b.wav').click()")
        time.sleep(0.4)


@check("7", "Markers move with the audio")
def markers_move(s):
    p = fixtures.FIX / "m_edit.wav"
    shutil.copy(F["markers"], p)
    app.open_file(s, p)
    cues0 = h.read_cues(p)
    eq([c[0] for c in cues0], [48000, 96000, 144000], "cues in the fixture")
    # delete 0.5 s at the start: every marker moves 0.5 s earlier
    h.click_wave(s, 0.125)
    s.key("shift+home")
    sel = h.selection(s)
    assert sel and sel[0] == 0, sel
    cut = sel[1] * 48
    s.key("delete")
    time.sleep(0.4)
    s.key("ctrl+s")
    time.sleep(1.0)
    cues = h.read_cues(p)
    got = [c[0] for c in cues]
    assert all(abs(a - (b - cut)) <= 48 for a, b in zip(got, [48000, 96000, 144000])) and len(got) == 3, f"cues after deleting {cut} frames: {got}"


@check("7", "Paste between files with a different rate or channel count")
def paste_panel(s):
    app.open_file(s, F["quad"])  # 4 ch, 48 kHz
    h.click_wave(s, 0.2)
    s.key("ctrl+a")
    s.key("ctrl+c")
    app.open_file(s, F["rate441"])  # 1 ch, 44.1 kHz
    h.click_wave(s, 0.5)
    s.key("ctrl+v")
    panel = s.wait(lambda: s.js("return [...document.querySelectorAll('.panel,.modal-card')].find(p=>/Paste/.test(p.innerText))||null"), 5, "no Paste panel")
    t = panel.text
    has(t, "Resample", "Paste panel")
    has(t, "Paste as is", "Paste panel")
    has(t, "Ch 1 ←", "Paste panel")
    s.key("esc")
