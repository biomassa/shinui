"""13. Random seed 0 = a new variation; 14. the praat-audiotools bump of 2026-12-15:
Universal Convolution Generator, Artificial Room, LatentPbind, Generative Temporal Polyphony,
Cellular Ensemble."""
import glob
import hashlib
import time

import app
import helpers_s14b as h
from fixtures import FIX, make_all, tone, write_wav
from harness import check, eq, has

PROFILE = "s14c"
F = {}

MANUAL = {
    ("14", "**Listen.**", "Universal Convolution Generator"): "listening",
    ("14", "**Listen.**", "Artificial Room"): "listening",
    ("14", "**Listen.**", "LatentPbind"): "listening",
    ("14", "**Listen.**", "Generative Temporal Polyphony"): "listening",
    ("14", "**Listen.**", "Cellular Ensemble"): "listening",
}

SEED = "Random seed 0"
UCG = "Universal Convolution Generator"
AR = "Artificial Room"
LP = "LatentPbind"
GTP = "Generative Temporal Polyphony"
CE = "Cellular Ensemble"


def setup(s):
    if not F:
        F.update(make_all())


def close_all(s):
    s.switch_main()
    h.close_panel(s)
    for _ in range(30):
        if not h.buffers(s):
            break
        s.answer("Don't save")
        s.key("ctrl+w")
        time.sleep(0.4)
        s.clear_answers()


def fresh(s, name, file=None):
    close_all(s)
    if file is not None:
        app.open_file(s, file)
    h.open_process(s, name)


def renders(s) -> set[str]:
    """Every render in the profile's node cache (one entry per run; Peephole's default output
    does not depend on the seed, so two variations can hold the same audio)."""
    return set(glob.glob(str(s.prof / "cache/shinui/nodes/*/audio.wav")))


def audio(s) -> set[str]:
    """The renders' audio, by content."""
    return {hashlib.md5(open(p, "rb").read()).hexdigest() for p in renders(s)}


def back_to(s, name):
    """Makes `name` the active file again (Apply opened its result, which became active)."""
    h.open_tab(s)
    s.js("for (const e of document.querySelectorAll('aside.files .files-list > *')) if (e.innerText.startsWith(arguments[0])) { e.click(); return }", name)
    time.sleep(1.2)


def short_mono():
    p = FIX / "short.wav"
    return p if p.exists() else write_wav(p, tone(1, 220, 1))


def factory(s) -> list[str]:
    return [o["label"] for o in h.options(s, "Preset") if (o["group"] or "").lower() == "factory"]


# --- 13. Random seed 0 ---------------------------------------------------------------------------
PMT = "Peephole montage"


@check("13", "A process with Random_seed 0 (e.g. Peephole montage): Apply gives the preview you heard.", SEED, timeout=300)
def seed_apply_reuses(s):
    fresh(s, PMT, F["markers"])
    eq(h.rows(s)["Random_seed"], 0, "default seed")
    h.wait_ready(s, 150)
    heard = renders(s)
    assert heard, "no preview render in the node cache"
    assert h.do_apply(s, 200), "Apply opened no file"
    eq(renders(s), heard, "Apply rendered anew instead of reusing the preview (renders in the cache)")


@check("13", "Apply again → a different result", SEED, timeout=400)
def seed_apply_again(s):
    fresh(s, PMT, F["markers"])
    h.wait_ready(s, 150)
    assert h.do_apply(s, 200), "first Apply opened no file"
    first = renders(s)
    # The panel now follows the result; Apply again on the source, its preview and Apply.
    back_to(s, "markers.wav")
    h.wait_ready(s, 150)
    assert h.do_apply(s, 200), "second Apply opened no file"
    second = renders(s)
    assert second - first, f"seed 0: the second Apply gave the same audio ({len(first)} renders before, {len(second)} after)"


@check("13", "Change a row → the new preview is a new variation", SEED, timeout=500)
def seed_row_change(s):
    fresh(s, PMT, F["markers"])
    h.wait_ready(s, 150)
    r0 = renders(s)
    h.set_bar(s, "Window_length", 0.6)
    h.wait_ready(s, 150)
    h.set_bar(s, "Window_length", 0.5)
    h.wait_ready(s, 150)
    r1 = renders(s)
    assert len(r1 - r0) >= 2, (
        f"seed 0: back at the first values the preview came from the cache ({len(r0)} -> {len(r1)} renders)")
    # A fixed seed: the same values give the same result, every time.
    h.set_bar(s, "Random_seed", 7)
    h.wait_ready(s, 150)
    fixed = renders(s)
    assert h.do_apply(s, 200), "Apply (seed 7) opened no file"
    eq(renders(s), fixed, "seed 7: Apply rendered anew")
    back_to(s, "markers.wav")
    # Back on the source the form reloads and previews once at seed 0 (a new variation).
    h.wait_ready(s, 150)
    reloaded = renders(s)
    h.set_bar(s, "Random_seed", 7)
    h.wait_ready(s, 150)
    eq(renders(s), reloaded, "seed 7 again: the preview rendered anew instead of reusing the first")
    assert h.do_apply(s, 200), "second Apply (seed 7) opened no file"
    eq(renders(s), reloaded, "seed 7: the second Apply gave a different result")


# --- Universal Convolution Generator -------------------------------------------------------------
VARIANTS = {
    "Accelerando": "Accelerando:", "Bouncing Ball": "Bouncing Ball:", "Bursts and Taps": "Bursts and Taps:",
    "Euclidean Rhythm": "Euclidean:", "Fibonacci (Mono)": "Fibonacci:", "Golden Angle Drift": "Golden Angle:",
    "Random Walk": "Random Walk:", "Stereo Fibonacci": "Stereo Fibonacci:", "Swing": "Swing:",
}


@check("14", "Each algorithm's Preset lists Manual and only that algorithm's presets", UCG, timeout=200)
def ucg_presets(s):
    fresh(s, f"{UCG} (Accelerando)", F["mono"])
    bad = {}
    for v, prefix in VARIANTS.items():
        h.open_process(s, f"{UCG} ({v})")
        o = h.options(s, "Preset")
        f = [x["label"] for x in o if (x["group"] or "").lower() == "factory"]
        if o[0]["label"] != "Preset: Default" or len(f) < 2 or any(not x.startswith(prefix) for x in f):
            bad[v] = [x["label"] for x in o]
    assert not bad, f"preset lists: {bad}"
    h.open_process(s, f"{UCG} (Accelerando)")
    eq(factory(s), ["Accelerando: Drum roll", "Accelerando: Long rush"], "Accelerando's presets")


@check("14", "Pick a preset → Duration and the algorithm's rows take its values", UCG, timeout=200)
def ucg_preset_fills(s):
    fresh(s, f"{UCG} (Accelerando)", F["mono"])
    h.expand_pages(s)
    h.preset(s, "Accelerando: Drum roll")
    r = h.rows(s)
    eq({k: r[k] for k in ("Duration", "First_hit_time", "Number_of_pulses", "Gap_shrink_ratio")},
       {"Duration": 1.5, "First_hit_time": 0.05, "Number_of_pulses": 32, "Gap_shrink_ratio": 0.9}, "rows after Drum roll")
    h.set_bar(s, "Number_of_pulses", 30)
    eq(h.rows(s)["Preset"], "Preset: Default", "preset after an edit (Manual)")


@check("14", "The algorithm's own rows change the result", UCG, timeout=300)
def ucg_rows_reach(s):
    fresh(s, f"{UCG} (Accelerando)", F["mono"])
    h.expand_pages(s)
    h.set_bar(s, "Random_seed", 5)
    h.wait_ready(s, 150)
    a = audio(s)
    h.set_bar(s, "Number_of_pulses", 40)
    h.wait_ready(s, 150)
    b = audio(s)
    assert b - a, "Number_of_pulses 24 -> 40 gave the same audio (Step 2's rows do not reach the script)"


# --- Artificial Room -----------------------------------------------------------------------------
@check("14", "New rows: Late_reverb_gain_dB, Decay_time_scale, Spatial_mode", AR, timeout=120)
def ar_rows(s):
    fresh(s, AR, F["mono"])
    has(h.row_names(s), "Late_reverb_gain_dB", "main rows")
    has(h.row_names(s), "Decay_time_scale", "main rows")
    has(h.row_names(s), "Spatial_mode", "main rows")
    h.toggle(s, "Advanced_settings", True)
    h.expand_pages(s)
    has(h.row_names(s), "Random_seed", "Advanced page")
    has(h.row_names(s), "Output_level_mode", "Advanced page")


@check("14", "Stereo_width_percent shows only with Spatial_mode Stereo Room or Independent Spaces.", AR, timeout=120)
def ar_width(s):
    fresh(s, AR, F["mono"])
    eq(h.rows(s)["Spatial_mode"], "Mono IR", "default mode")
    assert "Stereo_width_percent" not in h.row_names(s), "width shown with Mono IR"
    for mode in ("Stereo Room", "Independent Spaces"):
        h.choose_any(s, "Spatial_mode", mode)
        assert "Stereo_width_percent" in h.row_names(s), f"width hidden with {mode}"
    h.choose_any(s, "Spatial_mode", "Mono IR")
    assert "Stereo_width_percent" not in h.row_names(s), "width still shown back at Mono IR"


# --- LatentPbind ---------------------------------------------------------------------------------
@check("14", "Advanced page: End_of_source, Donor_min_residence_ms", LP, timeout=120)
def lp_rows(s):
    fresh(s, LP, F["mono"])
    h.toggle(s, "Advanced_settings", True)
    h.expand_pages(s)
    names = h.row_names(s)
    for n in ("End_of_source", "Donor_min_residence_ms", "Max_spectral_gain_dB", "Voice_mix"):
        has(names, n, "Advanced page")
    assert any(n.startswith("Spectral_detail") for n in names), f"no Spectral_detail row: {names}"
    assert "Decoder_detail" not in names, "Decoder_detail is still there"


# --- Generative Temporal Polyphony ---------------------------------------------------------------
GTP_PAGES = ["Analysis, anchors and time", "Generation and polyphony", "Coupling dimensions and grains"]


def pages_shown(s, titles):
    g = h.groups(s)
    return [t for t in titles if t in g]


@check("14", "Detailed_settings → three pages", GTP, timeout=120)
def gtp_pages(s):
    fresh(s, GTP, short_mono())
    eq(pages_shown(s, GTP_PAGES), [], "pages with Detailed_settings off")
    h.toggle(s, "Detailed_settings", True)
    eq(pages_shown(s, GTP_PAGES), GTP_PAGES, "pages with Detailed_settings on")
    h.toggle(s, "Detailed_settings", False)
    eq(pages_shown(s, GTP_PAGES), [], "pages after turning it off")
    # An edit makes the preset Custom, which opens the pages too.
    h.set_bar(s, "Expansion_factor", 2.5)
    eq(pages_shown(s, GTP_PAGES), GTP_PAGES, "pages with Preset Custom")


@check("14", "A preset fills the page rows; editing one switches the Preset to Custom.", GTP, timeout=120)
def gtp_preset_fills(s):
    fresh(s, GTP, short_mono())
    h.toggle(s, "Detailed_settings", True)
    h.expand_pages(s)
    before = h.rows(s)
    changed = {}
    for p in factory(s)[1:]:
        h.preset(s, p)
        h.expand_pages(s)
        after = h.rows(s)
        changed = {k: (before.get(k), v) for k, v in after.items() if k not in ("Preset",) and before.get(k) != v}
        if changed:
            break
    assert changed, "no factory preset changed a row"
    page_row = next((k for k in changed if k not in ("Expansion_factor", "Output_channels", "Random_seed")), None)
    assert page_row, f"only main rows changed: {changed}"
    num = next((k for k, v in h.rows(s).items() if k in ("Exploration", "Continuity", "Temperature")), None)
    h.set_bar(s, num, 0.42)
    eq(h.rows(s)["Preset"], "Preset: Default", "preset after a page edit (Custom)")


@check("14", "Output_channels 2 / 4 / 8 → a new file with that many channels.", GTP, timeout=900)
def gtp_channels(s):
    fresh(s, GTP, short_mono())
    h.set_bar(s, "Expansion_factor", 1.5)
    got = {}
    for n in ("2", "4", "8"):
        h.choose_any(s, "Output_channels", n)
        before = {b["buffer"] for b in h.buffers(s)}
        assert h.do_apply(s, 280), f"{n} ch: Apply opened no file"
        new = [b for b in h.buffers(s) if b["buffer"] not in before]
        got[n] = new[0]["channels"] if new else None
        back_to(s, "short.wav")
        h.open_process(s, GTP)
        h.set_bar(s, "Expansion_factor", 1.5)
    eq(got, {"2": 2, "4": 4, "8": 8}, "channels of the results")


# --- Cellular Ensemble ---------------------------------------------------------------------------
CE_PAGES = ["Musical material", "Ensemble behaviour", "Audio corpus and space", "Form and output"]


def ce_small(s):
    """A short, small run (these edits make the preset Custom)."""
    h.set_bar(s, "Target_duration_s", 20)  # the script's minimum
    h.set_bar(s, "Number_of_cells", 6)  # all cells must fit in the duration
    h.set_bar(s, "Tempo_BPM", 180)
    h.set_bar(s, "Number_of_performers", 3)


@check("14", "A Synthesis preset with nothing open → Apply opens a new file.", CE, timeout=600)
def ce_synthesis(s):
    fresh(s, CE)
    h.preset(s, "Synthesis: Classic Cellular Minimalism")
    eq(h.notes(s), [], "notes with a Synthesis preset and nothing open")
    st = h.apply_state(s)
    assert st and st["enabled"], f"Apply with a Synthesis preset and nothing open: {st}"
    ce_small(s)
    new = h.do_apply(s, 500)
    assert new, "Apply opened no file"


@check("14", "An Audio or Adaptive preset, or Operating_mode Audio Corpus or Adaptive Ensemble", CE, timeout=200)
def ce_needs_file(s):
    fresh(s, CE)
    note = "Open a file to use as source."
    out = {}
    for p in ("Audio: Acoustic Canon", "Adaptive: Collective Intelligence"):
        h.preset(s, p)
        out[p] = (note in h.notes(s), h.apply_state(s)["enabled"])
    h.preset(s, "Synthesis: Classic Cellular Minimalism")
    for m in ("Audio Corpus", "Adaptive Ensemble", "Riley-Inspired Model"):
        h.choose_any(s, "Operating_mode", m)
        out[m] = (note in h.notes(s), h.apply_state(s)["enabled"])
    eq(out, {"Audio: Acoustic Canon": (True, False), "Adaptive: Collective Intelligence": (True, False),
             "Audio Corpus": (True, False), "Adaptive Ensemble": (True, False), "Riley-Inspired Model": (False, True)},
       "(note shown, Apply enabled) with nothing open")


@check("14", "Edit_detailed_parameters → four pages", CE, timeout=200)
def ce_pages(s):
    fresh(s, CE, F["mono"])
    eq(pages_shown(s, CE_PAGES), [], "pages with the toggle off")
    h.toggle(s, "Edit_detailed_parameters", True)
    eq(pages_shown(s, CE_PAGES), CE_PAGES, "pages with the toggle on")
    h.expand_pages(s)
    base = h.rows(s)["Ensemble_cohesion"]
    h.preset(s, "Audio: Acoustic Canon")
    h.expand_pages(s)
    eq((base, h.rows(s)["Ensemble_cohesion"]), (0.65, 0.9), "Ensemble_cohesion before / after Acoustic Canon")
    h.toggle(s, "Edit_detailed_parameters", False)
    eq(pages_shown(s, CE_PAGES), [], "pages after turning it off")
    h.set_bar(s, "Tempo_BPM", 100)
    eq(pages_shown(s, CE_PAGES), CE_PAGES, "pages with Preset Custom")


@check("14", "Export_performer_stems → a \"Stems folder\" row", CE, timeout=600)
def ce_stems(s):
    fresh(s, CE)
    h.preset(s, "Synthesis: Classic Cellular Minimalism")
    assert "Stems folder" not in h.row_names(s), "Stems folder shown with the toggle off"
    h.toggle(s, "Export_performer_stems", True)
    has(h.row_names(s), "Stems folder", "rows with the toggle on")
    has(h.notes(s), "Choose a folder for the stems, or turn Export_performer_stems off.", "notes")
    assert not h.apply_state(s)["enabled"], "Apply not greyed without a stems folder"
    out = FIX / "stems"
    out.mkdir(exist_ok=True)
    for p in sorted(out.rglob("*"), reverse=True):
        p.unlink() if p.is_file() else p.rmdir()
    log = h.pick_file(s, "Stems folder", out)
    eq(log.get("kind"), "open", "a folder dialog")
    eq(h.notes(s), [], "notes with a folder")
    ce_small(s)
    assert h.do_apply(s, 500), "Apply opened no file"
    wavs = [p for p in out.rglob("*.wav")]
    assert wavs, f"no stems in {out}: {[str(p) for p in out.rglob('*')]}"
