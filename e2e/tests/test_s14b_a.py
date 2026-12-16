"""14. Praat processes, one by one: MatterGestureBridge, Peephole Montage, Pitch Loop Finder, PlayMultichannel."""
import time

import app
import helpers_s14b as h
from fixtures import FIX, make_all, tone, write_wav
from harness import Partial, check, eq, has

PROFILE = "s14b-a"
F = {}

MANUAL = {
    ("14", "**Listen.**", "MatterGestureBridge"): "listening",
    ("14", "**Listen.**", "Peephole Montage"): "listening",
    ("14", "Apply → the selection plays on the chosen card", "PlayMultichannel"): "plays on a card directly, can bypass the silent sink (you kept it manual)",
    ("14", "Stop ends playback at once.", "PlayMultichannel"): "needs Apply playing on a card (manual)",
    ("14", "Afterwards \"● Played\" and a Report.", "PlayMultichannel"): "needs Apply playing on a card (manual)",
    ("14", "A selection longer than 2 minutes plays to the end", "PlayMultichannel"): "needs Apply playing on a card (manual)",
    ("14", "Changing a row while it plays stops it.", "PlayMultichannel"): "needs Apply playing on a card (manual)",
    ("14", "**Listen.**", "PlayMultichannel"): "listening",
}


def setup(s):
    if not F:
        F.update(make_all())


def fresh(s, name, file=None):
    """The process's panel from a clean state: every file closed, `file` opened if given."""
    s.switch_main()
    h.close_panel(s)
    while s.js("return !!document.querySelector('aside.files .files-list > *') && !!document.querySelector('canvas.wave')"):
        s.answer("Don't save")
        s.key("ctrl+w")
        time.sleep(0.4)
        s.clear_answers()
    if file is not None:
        app.open_file(s, file)
    h.open_process(s, name)


# --- MatterGestureBridge ---------------------------------------------------------------------
MGB = "MatterGestureBridge"


@check("14", "\"Matter sound file\" at the top", MGB)
def mgb_top(s):
    fresh(s, MGB, F["voice"])
    first = s.js("const r=document.querySelector('.panel .panel-params .prm .prm-label'); return r && r.innerText.trim()")
    eq(first, "Matter sound file", "first row in the settings")
    has(h.notes(s), "Choose a Matter sound file.", "note")
    eq(h.apply_state(s)["enabled"], False, "Apply enabled without a Matter file")


@check("14", "The picker lists wav/flac/aif/aiff/ogg", MGB)
def mgb_picker(s):
    fresh(s, MGB)
    d = h.pick_file(s, "Matter sound file", None)
    eq(d.get("kind"), "open", "dialog kind")
    filt = d["options"]["filters"]
    eq(sorted(filt[0]["extensions"]), sorted(["wav", "flac", "aif", "aiff", "ogg"]), "first filter")
    assert len(filt) >= 2 and filt[1]["name"] == "All files", f"second filter: {filt}"


@check("14", "Preset menu ▸ Factory ▸ Crystalline trace", MGB)
def mgb_preset(s):
    fresh(s, MGB)
    h.preset(s, "Crystalline trace")
    r = h.rows(s)
    eq((r["Griffin_Lim_iterations"], r["Freeze_time"], r["Gesture_amount"]), (80, 0.1, 0.8), "Griffin_Lim / Freeze / Gesture")


@check("14", "Editing a row → \"Preset: Default\"", MGB)
def mgb_edit(s):
    fresh(s, MGB)
    h.preset(s, "Crystalline trace")
    has(h.rows(s)["Preset"], "Crystalline trace", "preset after picking")
    h.set_bar(s, "Chaos", 0.3)
    eq(h.rows(s)["Preset"], "Preset: Default", "preset after editing Chaos")


@check("14", "More_options on → \"Analysis ranges\" page", MGB)
def mgb_more(s):
    fresh(s, MGB)
    assert not any("analysis ranges" in g.lower() for g in h.groups(s)), "page shown before"
    h.toggle(s, "More_options", True)
    assert any("analysis ranges" in g.lower() for g in h.groups(s)), f"no Analysis ranges page: {h.groups(s)}"


def mgb_run(s, draw=False):
    fresh(s, MGB, F["voice"])
    if draw:
        h.toggle(s, "Draw_visualization", True)
    h.pick_file(s, "Matter sound file", F["long"])
    t0 = time.time()
    st = h.wait_ready(s, 280)
    return st, time.time() - t0


@check("14", "With a long Matter file: a preview and a Report", MGB, timeout=300)
def mgb_preview(s):
    st, _ = mgb_run(s)
    has(h.report(s), "=== Matter Gesture Bridge complete ===", "Report")


@check("14", "Reuse cache on → the second run on the same Matter is faster.", MGB, timeout=600)
def mgb_cache(s):
    fresh(s, MGB, F["voice"])
    h.toggle(s, "More_options", True)
    h.expand_pages(s)
    names = h.row_names(s)
    rc = [n for n in names if n.lower().startswith("reuse")]
    assert rc, f"no Reuse cache row: {names}"
    h.toggle(s, rc[0], True)
    h.pick_file(s, "Matter sound file", F["long"])
    t0 = time.time()
    h.wait_ready(s, 280)
    first = time.time() - t0
    h.set_bar(s, "Random_seed", 4321)  # same Matter, new render
    time.sleep(0.6)
    t0 = time.time()
    h.wait_ready(s, 280)
    second = time.time() - t0
    assert second < first * 0.8, f"second run {second:.1f}s, first {first:.1f}s"


@check("14", "Draw_visualization on → a picture.", MGB, timeout=300)
def mgb_picture(s):
    mgb_run(s, draw=True)
    assert h.has_picture(s), "no picture"


# --- Peephole Montage ------------------------------------------------------------------------
PM = "Peephole Montage"
PMT = "Peephole montage"


@check("14", "With no markers in the selection", PM)
def pm_none(s):
    fresh(s, PMT, F["voice"])
    has(h.notes(s), "Needs at least one marker. Add markers with M.", "note")
    eq(h.apply_state(s)["enabled"], False, "Apply")
    pv = h.preview_btn_state(s)
    assert pv is None or not pv["enabled"], f"Preview enabled: {pv}"


def pm_with_markers(s):
    fresh(s, PMT, F["markers"])
    h.wait_ready(s, 120)


@check("14", "Add markers → preview", PM, timeout=200)
def pm_apply(s):
    fresh(s, PMT, F["voice"])
    s.switch_main()
    for frac in (0.25, 0.5, 0.75):
        app.focus_wave(s, frac)
        s.key("m")
        time.sleep(0.3)
    h.wait_ready(s, 120)
    win = h.rows(s)["Window_length"]
    new = h.do_apply(s, 150)
    assert new, "no new file"
    info = [b for b in h.buffers(s) if b.get("name") == new[-1]]
    assert info, f"new file {new} not in buffers"
    secs = info[0]["frames"] / info[0]["sampleRate"]
    assert abs(secs - 3 * win) < 0.6, f"length {secs:.2f}s, expected about 3 × {win}"
    raise Partial("checked: markers → preview, Apply → new file about 3 × Window_length long; not checked: that the windows sit at the markers in order")


@check("14", "Montage_style shows its own rows", PM)
def pm_style(s):
    fresh(s, PMT)
    base = set(h.row_names(s))
    assert not any(n.startswith(("UN_", "Microscope_")) for n in base), "style rows before"
    h.choose_any(s, "Montage_style", "Unreliable narrator")
    assert any(n.startswith("UN_") for n in h.row_names(s)), f"no UN_ rows: {h.row_names(s)}"
    h.choose_any(s, "Montage_style", "Microscope")
    names = h.row_names(s)
    assert any(n.startswith("Microscope_") for n in names) and not any(n.startswith("UN_") for n in names), f"rows: {names}"


@check("14", "Asymmetric_windows shows Pre/Post_length.", PM)
def pm_asym(s):
    fresh(s, PMT)
    assert not any(n.startswith(("Pre_", "Post_")) for n in h.row_names(s)), "shown before"
    h.toggle(s, "Asymmetric_windows", True)
    names = h.row_names(s)
    assert any(n.startswith("Pre_") for n in names) and any(n.startswith("Post_") for n in names), f"rows: {names}"


@check("14", "Output_gain_handling \"Peak to target\" shows Peak_target.", PM)
def pm_peak(s):
    fresh(s, PMT)
    assert "Peak_target" not in h.row_names(s), "shown before"
    h.choose_any(s, "Output_gain_handling", "Peak to target")
    has(h.row_names(s), "Peak_target", "rows")


@check("14", "Random_seed 0 = new each run.", PM, timeout=300)
def pm_seed(s):
    fresh(s, PMT, F["markers"])
    eq(h.rows(s)["Random_seed"], 0, "default seed")
    # Two runs on the same source with seed 0: the second must render anew (the script picks a
    # new seed each run). A render is stored in the profile's node cache, one audio.wav each.
    import glob, hashlib

    def results():
        return {p: hashlib.md5(open(p, "rb").read()).hexdigest() for p in glob.glob(str(s.prof / "cache/shinui/nodes/*/audio.wav"))}

    h.wait_ready(s, 120)
    assert h.do_apply(s, 200), "first Apply opened no file"
    first = results()
    assert first, "no render in the node cache"
    h.open_tab(s)
    s.js("for (const e of document.querySelectorAll('aside.files .files-list > *')) if (e.innerText.startsWith('markers.wav')) { e.click(); return }")
    time.sleep(1)
    h.wait_ready(s, 120)
    assert h.do_apply(s, 200), "second Apply opened no file"
    second = results()
    assert second != first, (
        f"seed 0: the second run gave the same audio as the first (served from the cache: "
        f"{len(first)} render(s) before, {len(second)} after, unchanged)")


@check("14", "Moving a marker re-renders the preview.", PM, timeout=200)
def pm_move(s):
    fresh(s, PMT, F["markers"])
    h.wait_ready(s, 120)
    s.switch_main()
    flag = s.find(".marker-flags > *")
    r = flag.rect
    s.drag((r["x"] + 4, r["y"] + r["height"] / 2), (r["x"] + 104, r["y"] + r["height"] / 2))
    s.wait(lambda: "Rendering" in h.status(s) or "ready" not in s.js("return document.querySelector('.panel .preview-status').className"), 5, "no re-render after moving a marker", every=0.05)
    h.wait_ready(s, 120)


# --- Pitch Loop Finder -----------------------------------------------------------------------
PLF = "Pitch Loop Finder"


def loopy():
    """A pitch pattern that repeats: 3 cycles of a 1.2 s melody."""
    import numpy as np
    from fixtures import RATE
    p = FIX / "loops.wav"
    if p.exists():
        return p
    seg = []
    for hz in (200, 250, 300, 250):
        t = np.arange(int(0.3 * RATE)) / RATE
        seg.append(sum((0.5 / k) * np.sin(2 * np.pi * hz * k * t) for k in range(1, 8)))
    one = np.concatenate(seg)
    return write_wav(p, (0.4 * np.tile(one, 4))[:, None])


@check("14", "Preview shows \"Loop N\" / \"Repeat N\" dashed.", PLF, timeout=200)
def plf_preview(s):
    fresh(s, PLF, loopy())
    h.wait_ready(s, 150)
    s.switch_main()
    # The open panel narrows the waveform and keeps the zoom; a flag past the view is not drawn.
    app.menu(s, "View", "Fit whole file")
    time.sleep(0.5)
    flags = s.texts(".finding-flags > *")
    assert any(t.startswith("Loop") for t in flags), f"no Loop flags: {flags}"
    assert any(t.startswith("Repeat") for t in flags), f"no Repeat flags: {flags}"
    styles = s.js("return [...document.querySelectorAll('.finding-flags .finding-flag')].map(e=>getComputedStyle(e).borderLeftStyle)")
    assert styles and all(x == "dashed" for x in styles), f"flag border styles: {styles}"
    # The lines over the waveform: a column of short dashes at each flag (canvas.overlay draws
    # 5 px on, 4 px off). Read the overlay's pixels down the last flag's column (the first sits at
    # 0:00 under the cursor line).
    col = s.js("""const c=document.querySelector('canvas.overlay'); const fs=[...document.querySelectorAll('.finding-flags .finding-flag')]; const f=fs[fs.length-1];
      if(!c||!f) return null; const r=c.getBoundingClientRect(), fr=f.getBoundingClientRect();
      const sx=c.width/r.width, x=Math.round((fr.left-r.left)*sx); const ctx=c.getContext('2d');
      const d=ctx.getImageData(Math.max(0,x-1),0,3,c.height).data; const on=[];
      for(let y=0;y<c.height;y++){let a=0; for(let k=0;k<3;k++) a=Math.max(a,d[(y*3+k)*4+3]); on.push(a>0?1:0)}
      return on""")
    assert col is not None, "no overlay canvas"
    runs = [k for k in range(1, len(col)) if col[k] != col[k - 1]]
    assert sum(col) > 0, "no line drawn at the flag"
    assert len(runs) >= 6, f"the line at the flag is solid, not dashed ({len(runs)} on/off changes)"


@check("14", "\"Add loop markers\" adds them.", PLF, timeout=200)
def plf_add(s):
    fresh(s, PLF, loopy())
    h.wait_ready(s, 150)
    s.switch_main()
    flags = [t for t in s.texts(".finding-flags > *") if t]
    n0 = len(s.find_all(".marker-flags:not(.finding-flags) > *"))
    b = h.button(s, "Add loop markers")
    assert b is not None and b.enabled, "no Add loop markers"
    b.click()
    s.wait(lambda: len(s.find_all(".marker-flags:not(.finding-flags) > *")) > n0, 10, "no markers added")
    names = s.texts(".marker-flags:not(.finding-flags) > *")
    assert any(n.startswith("Loop") for n in names), f"markers: {names}"


# --- PlayMultichannel ------------------------------------------------------------------------
PMC = "PlayMultichannel"


@check("14", "Open a file with more than two channels", PMC)
def pmc_line(s):
    fresh(s, PMC, F["quad"])
    t = h.panel_text(s)
    has(t, "Sound: four", "sound line")
    import re
    assert re.search(r"Sound: four\S*\s+\(4 ch, 48000 Hz, 2(\.0+)? s\)", t), f"line: {[l for l in t.splitlines() if l.startswith('Sound:')]}"
    # above the rows
    first = s.js("const p=document.querySelector('.panel .panel-params'); return p.firstElementChild.innerText.trim()")
    assert first.startswith("Sound:"), f"first thing in the settings: {first!r}"


@check("14", "Device lists the cards", PMC)
def pmc_device(s):
    fresh(s, PMC, F["quad"])
    o = h.options(s, "Device")
    assert o and o[0]["label"] == "System default", f"options: {o}"
    assert len(o) >= 2, f"no cards listed: {o}"


@check("14", "Close and reopen the panel: the device is kept.", PMC)
def pmc_keep(s):
    fresh(s, PMC, F["quad"])
    o = h.options(s, "Device")
    assert len(o) >= 2, f"need two devices: {o}"
    h.choose(s, "Device", o[1]["label"])
    h.close_panel(s)
    h.open_process(s, PMC)
    eq(h.rows(s)["Device"], o[1]["label"], "device after reopening")


@check("14", "Quit and restart the app: the device is still chosen.", PMC, timeout=180)
def pmc_keep_restart(s):
    from wd import Session
    setup(s)
    a = Session("pmc-restart")
    try:
        fresh(a, PMC, F["quad"])
        o = h.options(a, "Device")
        assert len(o) >= 2, f"need two devices: {o}"
        h.choose(a, "Device", o[1]["label"])
    finally:
        a.close()
    b = Session("pmc-restart", keep_profile=True)
    try:
        fresh(b, PMC, F["quad"])
        eq(h.rows(b)["Device"], o[1]["label"], "device after a restart")
    finally:
        b.close()
