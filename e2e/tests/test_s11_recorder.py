"""11. Recorder. Takes from the real input are left to you (decided 2026-12-15): no test arms the input."""
import time

import app
import fixtures
import helpers_s05_11 as h
from harness import Partial, check, eq

PROFILE = "s11"
MANUAL = {
    ("11", "Arm input (Shift+R); R starts / stops."): "arms the real input (takes are left to you)",
    ("11", "**Record for real**"): "a real take",
    ("11", "**By ear**: Monitor."): "listening, real input",
    ("11", "**By ear**: the count-in tick."): "listening, real input",
    ("11", "**Unplug the input mid-take**"): "hardware",
    ("11", "Mono Left / Right / Mix from a stereo input"): "needs a real stereo input; covered by unit tests",
    ("11", "Kill the app mid-take"): "a real take",
}
F = {}


def setup(s):
    if not F:
        F.update(fixtures.make_all())


def panel_open(s):
    return s.exists("section.rec-panel")


@check("11", "File ▸ Record… (Ctrl+Shift+R; Reverse keeps Ctrl+R).")
def record_menu(s):
    app.open_file(s, F["stereo"])
    it = app.menu_item(s, "File", "Record…")
    eq(it["keys"], "Ctrl+Shift+R", "Record… key")
    eq(app.menu_item(s, "Process", "Reverse")["keys"], "Ctrl+R", "Reverse key")
    h.click_wave(s, 0.5)
    s.key("ctrl+shift+r")
    s.wait(lambda: panel_open(s), 3, "Ctrl+Shift+R opened no Record panel")
    assert app.menu_item(s, "File", "Record…")["checked"], "Record… not ticked while open"
    h.click_wave(s, 0.5)
    s.key("ctrl+shift+r")
    s.wait(lambda: not panel_open(s), 3, "Ctrl+Shift+R didn't close it")
    app.menu(s, "File", "Record…")
    s.wait(lambda: panel_open(s), 3, "File ▸ Record… opened no panel")
    s.find('section.rec-panel button[aria-label="Close record panel"]').click()


def _rec_state(s):
    """File ▸ Record… and Arm input: enabled, and whether Ctrl+Shift+R opens the panel."""
    rec = {k: app.menu_item(s, "File", k)["enabled"] for k in ("Record…", "Arm input")}
    s.key("ctrl+shift+r")
    time.sleep(0.5)
    opened = panel_open(s)
    if opened:
        s.key("ctrl+shift+r")
        time.sleep(0.3)
    return rec, opened


@check("11", "Greyed on streamed files", timeout=400)
def greyed(s):
    import helpers_s01_04 as h4
    import helpers_s12_13 as h12
    from wd import Session, make_profile
    app.open_file(s, F["voice"])
    h.click_wave(s, 0.5)
    # a curve view
    app.menu(s, "Process", "Pitch and Formants", "Extract Pitch Curve")
    row = s.wait(lambda: s.by_text("voice pitch", "aside.files .files-list *"), 150, "no pitch row")
    row.click()
    time.sleep(1)
    rec, opened = _rec_state(s)
    assert not rec["Record…"] and not rec["Arm input"] and not opened, f"pitch curve open: {rec}, panel opened={opened}"
    # a formant view
    app.open_file(s, F["voice"])
    app.menu(s, "Process", "Pitch and Formants", "Extract Formants (Pitch Bands)…")
    s.wait(lambda: s.by_text("Extract Formants (Pitch Bands)", ".panel h2"), 5, "no band panel")
    h12.panel_button(s, "Extract").click()
    h12.wait_data(s, "voice formants")
    h12.data_row(s, "voice formants").click()
    s.wait(lambda: s.exists("canvas.formant-picture"), 10, "no formant view")
    rec, opened = _rec_state(s)
    assert not rec["Record…"] and not rec["Arm input"] and not opened, f"formant view open: {rec}, panel opened={opened}"
    # an editable file: enabled (the contrast)
    app.open_file(s, F["voice"])
    time.sleep(1)
    rec, opened = _rec_state(s)
    assert rec["Record…"] and rec["Arm input"] and opened, f"plain file: {rec}, panel opened={opened}"
    # a streamed file: its own session with the lowest memory limit (64 MB), so a 1-minute
    # 8-channel file streams
    prof = make_profile("s11-stream")
    with (prof / "config" / "shinui" / "config.toml").open("a") as f:
        f.write("max_resident_mb = 64\n")
    a = Session("s11-stream", keep_profile=True)
    try:
        app.open_file(a, h4.big_file(60))
        a.wait(lambda: not a.exists(".stream-loading"), 60, "still reading")
        assert "Streamed, read-only" in a.text("footer"), "the file did not open streamed"
        rec, opened = _rec_state(a)
        assert not rec["Record…"] and not rec["Arm input"] and not opened, f"streamed file: {rec}, panel opened={opened}"
    finally:
        a.close()
