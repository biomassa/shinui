"""14. Relational Gesture Diffusion and Interactive Vocal Tract Lab (2026-12-22). The lab runs
through its own automation (IVTL_AUTOMATE), so no person has to work in its window."""
import atexit
import json
import os
import shutil
import tempfile
import time
from pathlib import Path

import app
import helpers_s14b as h
from fixtures import make_all
from harness import check, eq, has

PROFILE = "s14d"
F = {}
RGD = "Relational Gesture Diffusion"
LAB = "Interactive Vocal Tract Lab"
TMP = Path(tempfile.mkdtemp(prefix="shinui-e2e-left-"))
atexit.register(shutil.rmtree, TMP, ignore_errors=True)
SPEC = TMP / "spec.json"
os.environ["IVTL_AUTOMATE"] = str(SPEC)

MANUAL = {
    ("14", "**Listen.**", RGD): "listening",
    ("14", "Open lab with nothing open", LAB): "a person works in the lab's window",
    ("14", "Play with the lab", LAB): "a person works in the lab's window",
}


def setup(s):
    if not F:
        F.update(make_all())


def fresh(s, name, file=None):
    s.switch_main()
    h.close_panel(s)
    for _ in range(30):
        if not h.buffers(s):
            break
        s.answer("Don't save")
        s.key("ctrl+w")
        time.sleep(0.4)
        s.clear_answers()
    if file is not None:
        app.open_file(s, file)
    h.open_process(s, name)


def short(s):
    h.set_bar(s, "Number_of_gestures", 3)
    h.set_bar(s, "left_Gesture_duration_s", 1)
    h.set_bar(s, "right_Gesture_duration_s", 2)


def marks(s, buffer):
    return [m["label"] for m in s.invoke("markers", {"buffer": buffer})]


def names(s):
    return [b["name"] for b in h.buffers(s)]


@check("14", "\"Choose a corpus folder.\" and Apply greyed until", RGD, timeout=120)
def rgd_folder(s):
    fresh(s, RGD)
    short(s)
    has(h.notes(s), "Choose a corpus folder.", "note")
    eq(h.apply_state(s)["enabled"], False, "Apply before a folder")
    h.pick_file(s, "Corpus_folder", F["corpus"])
    h.wait_ready(s, 90)
    eq(h.apply_state(s)["enabled"], True, "Apply after a folder")


@check("14", "Apply → a stereo file with a marker per gesture", RGD, timeout=120)
def rgd_markers(s):
    fresh(s, RGD, F["stereo"])
    short(s)
    h.pick_file(s, "Corpus_folder", F["corpus"])
    h.wait_ready(s, 90)
    source = h.buffers(s)[0]
    eq(s.js("return document.querySelectorAll('.finding-flags .marker-flag').length"), 0, "dashed marks on the open file")
    before = marks(s, source["buffer"])
    h.do_apply(s, 90)
    bufs = h.buffers(s)
    new = [b for b in bufs if b["buffer"] != source["buffer"]]
    eq(len(new), 1, "new files")
    eq(new[0]["channels"], 2, "channels")
    eq(marks(s, new[0]["buffer"]), ["G1", "G2", "G3"], "markers")
    eq(marks(s, source["buffer"]), before, "the open file's markers")


@check("14", "Create_listening_sequence off → one file per gesture", RGD, timeout=120)
def rgd_separate(s):
    fresh(s, RGD)
    short(s)
    h.toggle(s, "Create_listening_sequence", False)
    h.pick_file(s, "Corpus_folder", F["corpus"])
    h.wait_ready(s, 90)
    h.do_apply(s, 90)
    eq(names(s), [f"Relational_Gestures_seed1_G{k}" for k in (1, 2, 3)], "files")


@check("14", "Export_individual_gestures on with no folder", RGD)
def rgd_export_note(s):
    fresh(s, RGD)
    h.toggle(s, "Export_individual_gestures", True)
    has(h.notes(s), "Choose an output folder, or turn Export individual gestures off.", "note")


@check("14", "With an output folder: changing rows exports nothing", RGD, timeout=150)
def rgd_export(s):
    out = TMP / "export"
    shutil.rmtree(out, ignore_errors=True)
    out.mkdir()
    fresh(s, RGD)
    short(s)
    h.toggle(s, "Export_individual_gestures", True)
    h.pick_file(s, "Output_folder", out)
    h.pick_file(s, "Corpus_folder", F["corpus"])
    h.wait_ready(s, 90)
    h.set_bar(s, "Random_seed", 2)
    time.sleep(1)
    h.wait_ready(s, 90)
    eq(list(out.iterdir()), [], "exports after previews")
    h.do_apply(s, 90)
    eq(len(list(out.iterdir())), 1, "export folders after Apply")
    eq(len(list(out.glob("*/gesture_*.wav"))), 3, "exported gestures")


def open_lab(s, spec):
    SPEC.write_text(json.dumps(spec))
    h.apply_btn(s).click()


ALL = {"action": "render", "preset": 3, "trajectory": 1,
       "outputs": {"filtered": True, "gesture_render": True, "excitation": True, "geometry": True}}


@check("14", "Picking it or changing rows opens nothing", LAB)
def lab_waits(s):
    SPEC.write_text(json.dumps(ALL))
    fresh(s, LAB)
    h.toggle(s, "Creative_limits", True)
    time.sleep(3)
    eq(h.status(s), "", "status after changing rows")
    eq(names(s), [], "files")
    eq(h.apply_state(s), {"label": "Open lab", "enabled": True}, "button")


@check("14", "Return to Praat with several sounds", LAB, timeout=90)
def lab_sounds(s):
    fresh(s, LAB)
    open_lab(s, ALL)
    s.wait(lambda: len(names(s)) >= 3, 60, "the lab's sounds did not open")
    eq(names(s), ["vocal_tract_vocal_tract", "vocal_tract_gesture", "vocal_tract_excitation"], "files")
    eq(h.status(s), "● Sounds opened", "status")


@check("14", "Initial_source \"Selected Sound\"", LAB, timeout=90)
def lab_selected(s):
    fresh(s, LAB)
    h.choose_any(s, "Initial_source", "Selected Sound")
    eq(h.apply_state(s)["enabled"], False, "Open lab with nothing open")
    fresh(s, LAB, F["stereo"])
    h.choose_any(s, "Initial_source", "Selected Sound")
    before = h.buffers(s)[0]
    open_lab(s, ALL)
    s.wait(lambda: len(names(s)) >= 4, 60, "the lab's sounds did not open")
    eq(sorted(n for n in names(s) if n != before["name"]), ["b_excitation", "b_gesture", "b_vocal_tract"], "files")
    after = [b for b in h.buffers(s) if b["buffer"] == before["buffer"]][0]
    eq((after["frames"], after["dirty"]), (before["frames"], before["dirty"]), "the open file")


@check("14", "Closing the lab without Return to Praat", LAB, timeout=60)
def lab_closed(s):
    fresh(s, LAB)
    open_lab(s, {"action": "cancel"})
    time.sleep(1)
    s.wait(lambda: h.apply_state(s) == {"label": "Open lab", "enabled": True} and h.status(s) == "", 40, "the panel did not go back to idle")
    eq(names(s), [], "files")
    eq(h.dismiss_cards(s), [], "cards")
