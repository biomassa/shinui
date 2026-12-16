"""14. Praat processes, one by one: Bolero, CHORD DETECTION, Chladni, Audiovisual / Ikeda."""
import time

import numpy as np

import app
import helpers_s14a as h
from fixtures import FIX, make_all, tone, write_wav
from harness import Partial, check, eq, has

PROFILE = "s14a1"
F = {}
BO = "Bolero"
MANUAL = {
    ("14", "**Listen.**", "Bolero"): "listening",
    ("14", "\"Open in Praat\" opens the lab", "Chladni"): "opens Praat's own window for you to use",
    ("14", "Audiovisual Sonification: \"Open in Praat\"", "Audiovisual"): "watch and listen in Praat's own window",
    ("14", "Ikeda audiovisual: settings in the panel", "Audiovisual"): "watch and listen in Praat's own window",
    ("14", "Quit Praat, then Open in Praat again", "Audiovisual"): "drives Praat's own window",
}


def setup(s):
    if not F:
        F.update(make_all())
        t = np.arange(4 * 48000) / 48000
        chord = sum(0.2 * np.sin(2 * np.pi * f0 * k * t) / k for f0 in (261.63, 329.63, 392.0) for k in (1, 2, 3))
        F["chord"] = write_wav(FIX / "chord.wav", chord[:, None])


def bolero(s):
    """b.wav open and active, a fresh Bolero panel."""
    s.switch_main()
    h.close_panel(s)
    h.ensure_open(s, F["stereo"])
    s.js("[...document.querySelectorAll('aside.files .files-list > *')].find(r=>r.innerText.startsWith('b.wav'))?.click()")
    time.sleep(0.3)
    return h.open_process(s, "Bolero Delay Machine")


@check("14", "A render of b.wav", BO, timeout=300)
def render(s):
    bolero(s)
    names = h.apply_and_wait(s)
    info = h.active_info(s)
    has(info, "2 ch", "result channels")
    assert "Bolero" in names, f"no Bolero result row: {names!r}"


@check("14", "Compositional preset \"Competing Memories\"", BO)
def competing(s):
    bolero(s)
    h.choose(s, "Compositional_preset", "Competing Memories")
    st = h.state(s)
    eq(st["choices"]["Playback_preset"], "Undercurrent", "Playback_preset")
    eq(st["bars"]["Range_s"]["text"], "37", "Range_s")
    eq(st["bars"]["Interval_s"]["text"], "11.3", "Interval_s")


@check("14", "Editing Range_s → Manual", BO)
def edit_manual(s):
    bolero(s)
    h.choose(s, "Compositional_preset", "Competing Memories")
    h.set_number(s, "Range_s", 40)
    st = h.state(s)
    eq(st["bars"]["Range_s"]["text"], "40", "Range_s typed")
    eq(st["choices"]["Compositional_preset"], "Manual - use the settings below", "Compositional_preset")


@check("14", "Standards on a page resets that page", BO)
def standards(s):
    bolero(s)
    h.toggle(s, "Advanced_settings", True)
    h.page(s, "Advanced", True)
    before = h.state(s)["bars"]
    h.set_number(s, "Cell_s", 2)
    h.set_number(s, "Event_release_ms", 77)
    st = h.state(s)
    eq(st["bars"]["Cell_s"]["text"], "2", "Cell_s edited")
    # the Standards button at the end of the Advanced page (the first page-reset after its head)
    btn = s.js("""const heads=[...document.querySelectorAll('aside.panel .page-head, aside.panel .page-reset')];
        const i=heads.findIndex(e=>e.classList.contains('page-head')&&e.innerText.includes('Advanced'));
        return heads.slice(i+1).find(e=>e.classList.contains('page-reset'))""")
    assert btn is not None, "no Standards button on the Advanced page"
    eq(btn.text.strip(), "Standards", "button text")
    btn.click()
    time.sleep(0.4)
    after = h.state(s)["bars"]
    for k in ("Cell_s", "Event_release_ms", "Cell_release_ms"):
        eq(after[k]["text"], before[k]["text"], f"{k} after Standards")


def continuous_forgetting(s):
    bolero(s)
    h.choose(s, "Structure", "Continuous delay (v0.1)")
    h.page(s, "Continuous delay architecture", True)
    h.choose(s, "Continuous_delay_architecture", "Independent Delays (temporal counterpoint)")
    h.choose(s, "Compositional_process", "Forgetting")
    time.sleep(0.6)
    return h.state(s)


@check("14", "Structure \"Continuous delay\" with Independent Delays", BO)
def warning(s):
    st = continuous_forgetting(s)
    assert st["notes"], f"no warning in the panel; notes {st['notes']}, status {st['status']!r}"
    assert st["apply"] and not st["apply"]["en"], f"Apply not greyed: {st['apply']}"


@check("14", "Back to Standard → Apply is back", BO)
def back_standard(s):
    st = continuous_forgetting(s)
    assert st["apply"] and not st["apply"]["en"], "precondition: Apply greyed"
    h.choose(s, "Compositional_process", "Standard")
    st = h.state(s)
    assert st["apply"]["en"], f"Apply still greyed: {st['notes']}"
    eq(st["notes"], [], "warning gone")


@check("14", "Advanced ▸ \"Open the repetitions as files\"", BO, timeout=300)
def repetitions(s):
    bolero(s)
    h.set_number(s, "Range_s", 3)
    h.set_number(s, "Repetitions", 3)
    h.set_number(s, "Interval_s", 1)
    h.toggle(s, "Open the repetitions as files", True)
    names = h.apply_and_wait(s, count=4)
    for k in (1, 2, 3):
        has(names, f"repetition {k}", "repetition files")
    # beside the result: the repetition rows follow the result row
    rows = s.js("return [...document.querySelectorAll('aside.files .files-list > *')].map(r=>r.innerText.split('\\n')[0])")
    ri = [i for i, r in enumerate(rows) if "repetition" not in r and "Bolero" in r]
    reps = [i for i, r in enumerate(rows) if "repetition" in r]
    assert ri and reps and min(reps) == max(ri) + 1 or (ri and reps and max(reps) == min(ri) - 1), f"not beside the result: {rows}"


@check("14", "Match Source / Fit to Target", BO, timeout=300)
def duration_conflict(s):
    bolero(s)
    for mode in ("Match Source", "Fit to Target Duration"):
        h.choose(s, "Offline_duration", mode)
        h.page(s, "Duration", True)
        st = h.state(s)
        assert any("If the duration conflicts" in l for l in st["labels"]) or "If the duration conflicts" in st["text"], f"{mode}: no 'If the duration conflicts' row"
    h.choose(s, "Offline_duration", "Natural Completion (offline)")
    st = h.state(s)
    assert "If the duration conflicts" not in st["text"], "row still there with Natural Completion"
    h.choose(s, "Offline_duration", "Match Source")
    st = h.wait_ready(s, 280)
    rep = h.read_report(s) or ""
    assert h.ready(st), f"preview: {st['status']!r}"
    low = rep.lower()
    assert "adjusted for the duration" in low, f"Report doesn't say the duration rule applied: {rep[-800:]!r}"


@check("14", "Preview shows chords dashed on the waveform", "CHORD", timeout=240)
def chord_preview(s):
    s.switch_main()
    h.close_panel(s)
    app.open_file(s, F["chord"])
    h.open_process(s, "CHORD DETECTION")
    st = h.wait_ready(s, 220)
    assert h.ready(st), f"preview: {st['status']!r}"
    s.switch_main()
    n = s.js("return document.querySelectorAll('.finding-flags .finding-flag').length")
    assert n > 0, "no dashed chords on the waveform"
    style = s.js("const f=document.querySelector('.finding-flags .finding-flag');return getComputedStyle(f).borderLeftStyle+'|'+getComputedStyle(f,'::before').borderLeftStyle+'|'+getComputedStyle(f,'::after').borderLeftStyle")
    assert "dashed" in style, f"finding flags not dashed: {style}"
    rep = h.read_report(s)
    assert rep, "no Report section"


@check("14", "\"Add chord markers\" adds them as markers", "CHORD", timeout=240)
def chord_markers(s):
    s.switch_main()
    if "chord.wav" not in h.open_names(s) or not s.exists("aside.panel"):
        h.close_panel(s)
        h.ensure_open(s, F["chord"])
        h.open_process(s, "CHORD DETECTION")
    st = h.wait_ready(s, 220)
    n_find = s.js("return document.querySelectorAll('.finding-flags .finding-flag').length")
    m0 = s.js("return document.querySelectorAll('.marker-flags:not(.finding-flags) .marker-flag').length")
    b = h.button(s, "Add chord markers")
    b.click()
    s.wait(lambda: s.js("return document.querySelectorAll('.marker-flags:not(.finding-flags) .marker-flag').length") > m0, 10, "no markers added")
    m1 = s.js("return document.querySelectorAll('.marker-flags:not(.finding-flags) .marker-flag').length")
    eq(m1 - m0, n_find, "markers added = chords found")
    app.focus_wave(s)
    s.key("ctrl+z")
    s.wait(lambda: s.js("return document.querySelectorAll('.marker-flags:not(.finding-flags) .marker-flag').length") == m0, 5, "Ctrl+Z didn't remove them")
