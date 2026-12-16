"""14. Praat processes, one by one: GranularNavigationEngine, Kotoński, LatentSTFTDecoder."""
import time

import app
import helpers_s14a as h
from fixtures import make_all
from harness import Partial, check, eq, has

PROFILE = "s14a4"
F = {}
GN, KO, LS = "GranularNavigationEngine", "Kotoński", "LatentSTFTDecoder"
KOT = "Kotoński FSM Event Generator"
MANUAL = {
    ("14", "**Listen.**", GN): "listening",
    ("14", "**Listen.**", KO): "listening",
    ("14", "**Listen.**", LS): "listening",
}


def setup(s):
    if not F:
        F.update(make_all())


def close_all(s):
    s.switch_main()
    for _ in range(30):
        if not s.exists("aside.files .files-list > *"):
            break
        s.answer("Don't save")
        s.key("ctrl+w")
        time.sleep(0.3)
    s.clear_answers()


def fresh(s, title, file=None):
    s.switch_main()
    h.close_panel(s)
    h.dismiss_cards(s)
    if file is None:
        close_all(s)
    else:
        h.ensure_open(s, file)
        s.js("[...document.querySelectorAll('aside.files .files-list > *')].find(r=>r.innerText.startsWith(arguments[0]))?.click()", file.name)
        time.sleep(0.3)
    return h.open_process(s, title)


def pick_folder(s, path):
    s.answer(str(path))
    h.button(s, "Choose…").click()
    time.sleep(0.5)
    s.clear_answers()


# --- GranularNavigationEngine -----------------------------------------------------------------
@check("14", "\"Choose a folder of audio files.\"", GN, timeout=200)
def gn_folder(s):
    st = fresh(s, "GranularNavigationEngine")
    has(st["notes"], "Choose a folder of audio files.", "notes")
    assert not st["apply"]["en"], "Apply not greyed"
    pick_folder(s, F["corpus"])
    st = h.state(s)
    assert "Choose a folder of audio files." not in st["notes"] and st["apply"]["en"], f"after picking: {st['notes']} {st['apply']}"


@check("14", "Then a preview, a Report, and Apply opens a new stereo file.", GN, timeout=600)
def gn_run(s):
    fresh(s, "GranularNavigationEngine")
    pick_folder(s, F["corpus"])
    h.set_number(s, "Path_length", 10)
    st = h.wait_ready(s, 280)
    eq(st["status"], "● Preview ready", "preview")
    assert h.read_report(s), "no Report"
    h.apply_and_wait(s, 280)
    has(h.active_info(s), "2 ch", "new file")


@check("14", "Spatial_preset Slow Panorama", GN)
def gn_spatial(s):
    fresh(s, "GranularNavigationEngine")
    h.choose(s, "Spatial_preset", "Slow Panorama")
    b = h.state(s)["bars"]
    eq(b["Spatial_width"]["text"], "1", "Width")
    eq(b["Spatial_inertia"]["text"], "0.85", "Inertia")
    h.set_number(s, "Spatial_width", 0.5)
    eq(h.state(s)["choices"]["Spatial_preset"], "Custom", "Spatial_preset after an edit")


@check("14", "Draw_visualization → a picture.", GN, timeout=600)
def gn_picture(s):
    fresh(s, "GranularNavigationEngine")
    pick_folder(s, F["corpus"])
    h.set_number(s, "Path_length", 10)
    h.toggle(s, "Draw_visualization", True)
    st = h.wait_ready(s, 280)
    assert st["picture"], f"no picture: {st['status']}"


# --- Kotoński --------------------------------------------------------------------------------------
@check("14", "Runs with nothing open (Synthetic material)", KO, timeout=300)
def ko_nothing(s):
    st = fresh(s, KOT)
    eq(st["segs"]["Sound_source"], "Synthetic material", "Sound_source")
    st = h.wait_ready(s, 280)
    eq(st["status"], "● Preview ready", "preview with nothing open")
    assert st["apply"]["en"], "Apply greyed"


@check("14", "One settings page at a time", KO)
def ko_pages(s):
    fresh(s, KOT)
    h.toggle(s, "Advanced_settings", True)
    want = {"Etude-inspired Serial Parameter Field": "Etude planner", "Microstructures-inspired Fragment Montage": "Microstructures montage",
            "Aela-inspired 25-Hz Sine Field": "AELA planner", "Sparse Point Field": "Legacy FSM engine", "Dense Mixed State Field": "Legacy FSM engine"}
    for p, page in want.items():
        h.preset(s, p)
        eq([x["t"] for x in h.state(s)["pages"] if x["t"] != "Report"], [page], p)
    # Custom (an edited Legacy row) and profile Legacy → the Legacy page
    h.preset(s, "Aela-inspired 25-Hz Sine Field")
    h.choose(s, "Generation_profile", "Legacy FSM (v1.6.1)")
    eq([x["t"] for x in h.state(s)["pages"] if x["t"] != "Report"], ["Legacy FSM engine"], "profile Legacy")


@check("14", "Creative extension adds rows on AELA/Etude", KO)
def ko_creative(s):
    fresh(s, KOT)
    h.toggle(s, "Advanced_settings", True)
    for p, pg in (("Aela-inspired 25-Hz Sine Field", "AELA planner"), ("Etude-inspired Serial Parameter Field", "Etude planner")):
        h.choose(s, "Generation_profile", "Source-informed")
        h.preset(s, p)
        h.page(s, pg, True)
        a = h.state(s)
        h.choose(s, "Generation_profile", "Creative extension")
        h.preset(s, p)  # choosing the profile counts as an edit (Preset → Custom); choose the preset again
        h.page(s, pg, True)
        b = h.state(s)
        na = len(a["bars"]) + len(a["segs"]) + len(a["checks"])
        nb = len(b["bars"]) + len(b["segs"]) + len(b["checks"])
        assert nb > na, f"{pg}: {na} rows → {nb} with Creative extension"


@check("14", "Preset ▸ Factory ▸ Sparse fills the Legacy page", KO)
def ko_sparse(s):
    fresh(s, KOT)
    h.toggle(s, "Advanced_settings", True)
    h.preset(s, "Dense Mixed State Field")
    h.page(s, "Legacy FSM engine", True)
    dense = h.state(s)
    h.preset(s, "Sparse Point Field")
    sparse = h.state(s)
    eq(sparse["segs"].get("Transition logic"), "Cycle", "Transition logic")
    diff = [k for k in sparse["bars"] if k in dense["bars"] and sparse["bars"][k]["text"] != dense["bars"][k]["text"]]
    assert diff, "the Legacy page didn't change between Dense and Sparse"
    h.set_number(s, "IOI density multiplier", 2)
    st = h.state(s)
    assert st["choices"]["Preset"] != "Sparse Point Field", "the preset menu still says Sparse after an edit"
    eq([x["t"] for x in st["pages"] if x["t"] != "Report"], ["Legacy FSM engine"], "page after the edit")
    raise Partial(f"checked: Sparse fills the Legacy page (Transition logic Cycle, values differ from Dense); after an edit the "
                  f"menu reads {st['choices']['Preset']!r} and the Legacy page stays; not visible: the script's own Preset row "
                  f"switching to Custom (hidden in the panel)")


@check("14", "Sound_source \"Selected Sound object\" uses the selection", KO, timeout=300)
def ko_source(s):
    fresh(s, KOT)
    h.choose(s, "Sound_source", "Selected Sound object")
    st = h.state(s)
    has(st["notes"], "Open a file to use as source.", "notes with nothing open")
    assert not st["apply"]["en"], "Apply not greyed with nothing open"
    fresh(s, KOT, F["voice"])
    h.choose(s, "Sound_source", "Selected Sound object")
    st = h.wait_ready(s, 280)
    eq(st["status"], "● Preview ready", "preview from the selection")
    raise Partial("checked: the note and greyed Apply with nothing open, a preview with a file; not checked: that the selection (not the whole file) is what's used")


@check("14", "Apply with \"Selected Sound object\" makes a file", KO, timeout=400)
def ko_apply(s):
    fresh(s, KOT, F["voice"])
    h.choose(s, "Sound_source", "Selected Sound object")
    h.wait_ready(s, 280)
    names = h.apply_and_wait(s, 300)
    has(names, "Kotoński", "result file")


@check("14", "Research_report Full → Report section.", KO, timeout=300)
def ko_report(s):
    fresh(s, KOT)
    h.choose(s, "Research_report", "Full")
    st = h.wait_ready(s, 280)
    rep = h.read_report(s)
    assert rep and len(rep) > 50, f"no Report: {rep!r}"


# --- LatentSTFTDecoder ---------------------------------------------------------------------------
def ls(s):
    st = fresh(s, "LatentSTFTDecoder", F["voice"])
    return st


def ls_pages(s):
    return [p["t"] for p in h.state(s)["pages"] if p["t"] != "Report"]


@check("14", "No Details page at first.", LS)
def ls_details(s):
    st = ls(s)
    eq(st["checks"].get("Edit_details"), False, "Edit_details at first")
    eq(ls_pages(s), [], "pages at first")
    h.toggle(s, "Edit_details", True)
    eq(ls_pages(s), ["Details - Latent STFT Decoder"], "pages with Edit details")


def page_vals(s, names):
    h.page(s, "Details", True)
    b = h.state(s)["bars"]
    return [b[n]["text"] if n in b else None for n in names]


@check("14", "Processing Fast → Latent_size 6", LS)
def ls_fast(s):
    ls(s)
    h.toggle(s, "Edit_details", True)
    h.choose(s, "Processing_character", "Fast")
    names = ["Latent_size", "Epochs", "Vae_freq", "Vae_frames"]
    eq(page_vals(s, names), ["6", "15", "16", "8"], "page values")


@check("14", "STFT Spectral → N_fft 1024", LS)
def ls_stft(s):
    ls(s)
    h.toggle(s, "Edit_details", True)
    h.choose(s, "STFT_character", "Spectral")
    eq(page_vals(s, ["N_fft", "Hop_length", "Patch_frames"]), ["1024", "256", "64"], "page values")


@check("14", "Editing Latent_size → Processing Custom", LS)
def ls_edit(s):
    ls(s)
    h.toggle(s, "Edit_details", True)
    h.page(s, "Details", True)
    h.set_number(s, "Latent_size", 9)
    eq(h.state(s)["segs"]["Processing_character"], "Custom", "Processing_character")
    h.toggle(s, "Edit_details", False)
    eq(ls_pages(s), ["Details - Latent STFT Decoder"], "page with Edit details off")


@check("14", "Deep with STFT not Custom", LS)
def ls_deep(s):
    ls(s)
    base = h.state(s)["groups"]
    h.toggle(s, "Edit_details", True)
    h.page(s, "Details", True)
    with_page = h.state(s)["groups"]
    assert len(with_page) > len(base), f"no headings on the page: {with_page}"
    h.set_number(s, "Latent_size", 9)
    h.toggle(s, "Edit_details", False)
    assert ls_pages(s), "precondition: page shown with Processing Custom"
    h.choose(s, "Processing_character", "Deep")
    st = h.state(s)
    assert st["choices"]["STFT_character"] != "Custom", st["choices"]
    eq(ls_pages(s), [], "pages")
    eq(st["groups"], base, "headings")


@check("14", "A preview and a Report (\"=== COMPLETE ===\").", LS, timeout=400)
def ls_preview(s):
    ls(s)
    st = h.wait_ready(s, 380)
    eq(st["status"], "● Preview ready", "preview")
    has(h.read_report(s) or "", "=== COMPLETE ===", "Report")


@check("14", "Draw_visualization on → a picture.", LS, timeout=400)
def ls_picture(s):
    ls(s)
    h.toggle(s, "Draw_visualization", True)
    st = h.wait_ready(s, 380)
    assert st["picture"], f"no picture: {st['status']}"
