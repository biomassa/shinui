"""14. Praat processes, one by one: Spectral Inharmonicity Analyzer, Stochastic Composer,
UPIC Draw Synthesis, VoidMosaic, Wave Gesture Path Performer."""
import re
import time

import app
import helpers_s14b as h
from fixtures import FIX, make_all
from harness import Partial, check, eq, has

PROFILE = "s14b-d"
F = {}

WG = "Wave Gesture Path Performer"
RING = "needs a Genki Wave ring or another BLE-MIDI controller"
MANUAL = {
    ("14", "**Listen** to the bells.", "Spectral Inharmonicity"): "listening",
    ("14", "Check the report numbers on a real piano/bell note.", "Spectral Inharmonicity"): "needs a real recording and judgement",
    ("14", "Transition_gap_ms / Edge_fade_ms change what you hear.", "Stochastic"): "listening",
    ("14", "Against the selection mixes the selected sound in auditions only.", "Stochastic"): "listening (the mix is only audible)",
    ("14", "**Not checked by hand at all (folder dialog); listen.**", "Stochastic"): "listening",
    ("14", "Arcs editor: Play arc renders and plays only the current arc.", "UPIC"): "listening (which arc plays)",
    ("14", "**Listen** to the full preview.", "UPIC"): "listening",
    ("14", "**Listen.**", "VoidMosaic"): "listening",
    ("14", "Record take → \"Recording take…\"", "Wave Gesture"): "needs a Genki Wave ring or another BLE-MIDI controller",
    ("14", "The button reads Stop meanwhile", "Wave Gesture"): "needs a Genki Wave ring or another BLE-MIDI controller",
    ("14", "Then \"● Take recorded\"", "Wave Gesture"): "needs a Genki Wave ring or another BLE-MIDI controller",
    ("14", "The take opens as a new file", "Wave Gesture"): "needs a Genki Wave ring or another BLE-MIDI controller",
    ("14", "The rows (the folder too) stay as they were.", "Wave Gesture"): "needs a Genki Wave ring or another BLE-MIDI controller (after a take)",
    ("14", "Record take again → another file.", "Wave Gesture"): "needs a Genki Wave ring or another BLE-MIDI controller",
    ("14", "**Listen.**", "Wave Gesture"): "listening",
}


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


def channels(s, name):
    for b in h.buffers(s):
        if b.get("name") == name:
            return b["channels"]
    raise AssertionError(f"{name} not in {[b.get('name') for b in h.buffers(s)]}")


def bell():
    """A bell-like note: inharmonic partials with decays."""
    import numpy as np
    from fixtures import RATE, write_wav
    p = FIX / "bell.wav"
    if p.exists():
        return p
    t = np.arange(int(3 * RATE)) / RATE
    ratios = [0.5, 1.0, 1.2, 1.5, 2.0, 2.5, 2.67, 3.0, 4.0]
    x = sum(np.exp(-t * (0.6 + k * 0.4)) * np.sin(2 * np.pi * 440 * r * t) / (k + 1) for k, r in enumerate(ratios))
    return write_wav(p, (0.4 * x / np.max(np.abs(x)))[:, None])


# --- Spectral Inharmonicity Analyzer ---------------------------------------------------------
SI = "Spectral Inharmonicity"
SIT = "Spectral Inharmonicity Analyzer"


@check("14", "String / General / Bell Analysis → Preview gives the Report", SI, timeout=600)
def si_reports(s):
    fresh(s, SIT, bell())
    modes = h.any_options(s, "Analysis_mode")
    got = {}
    for m in modes:
        if "Analysis" not in m and "Inharmonicity" not in m:
            continue
        h.choose_any(s, "Analysis_mode", m)
        h.toggle(s, "Draw_report", False)
        h.wait_ready(s, 200)
        rep = h.report(s)
        h.toggle(s, "Draw_report", True)
        h.wait_ready(s, 200)
        got[m] = (bool(rep.strip()), h.has_picture(s))
    assert len(got) >= 3, f"analysis modes found: {modes}"
    bad = {k: v for k, v in got.items() if v != (True, True)}
    assert not bad, f"(Report, picture with Draw_report) per mode: {got}"


@check("14", "Analysis modes: no Apply, no Play preview / A/B", SI, timeout=300)
def si_no_apply(s):
    fresh(s, SIT, bell())
    h.wait_ready(s, 200)
    eq(h.apply_state(s), None, "Apply")
    assert h.preview_btn_state(s) is None, "Play preview shown"
    assert h.button(s, "A/B") is None, "A/B shown"
    s.find(".panel .panel-title").click()
    before = h.my_streams(s)
    s.key("space")
    time.sleep(1.5)
    after = h.my_streams(s)
    assert len(after) <= len(before), f"Space started playback: {after}"


@check("14", "Bell Analysis shows \"Bell analysis options\".", SI)
def si_bell_opts(s):
    fresh(s, SIT, bell())
    bell_a = [m for m in h.any_options(s, "Analysis_mode") if m.startswith("Bell") and "Analysis" in m][0]
    h.choose_any(s, "Analysis_mode", bell_a)
    if not any("bell analysis options" in g.lower() for g in h.groups(s)):
        h.toggle(s, "Bell_options_dialog", True)
    assert any("bell analysis options" in g.lower() for g in h.groups(s)), f"groups: {h.groups(s)}"


@check("14", "Bell Synthesis / Resynthesis shows \"Bell synthesis\"", SI, timeout=600)
def si_bell_synth(s):
    fresh(s, SIT, bell())
    modes = [m for m in h.any_options(s, "Analysis_mode") if m.startswith("Bell") and ("Synth" in m or "Resynth" in m)]
    assert len(modes) >= 1, f"modes: {h.any_options(s, 'Analysis_mode')}"
    for m in modes:
        h.choose_any(s, "Analysis_mode", m)
        assert any(g.lower() == "bell synthesis" for g in h.groups(s)), f"{m}: groups {h.groups(s)}"
    h.expand_pages(s)
    page = s.js("""const kids=[...document.querySelectorAll('.panel .panel-params > *')]; let on=false; const out={};
      for (const e of kids) { if (e.classList.contains('page-head')) { on=e.textContent.replace(/[▾▸]/g,'').trim().toLowerCase()==='bell synthesis'; continue; }
        if (!on) continue; if (e.classList.contains('page-reset')) break; const b=e.querySelector('.bar-field'); if (b) out[b.getAttribute('aria-label')]=+b.getAttribute('aria-valuenow'); }
      return out""")
    assert page, "no number rows on the Bell synthesis page"
    k = list(page)[0]
    h.set_bar(s, k, page[k] - 1)  # down: up from -1 is out of the script range
    assert h.rows(s)[k] != page[k]
    std = s.js("return [...document.querySelectorAll('.panel .page-reset')].find(e=>e.getBoundingClientRect().height>0)")
    assert std is not None and std.text.strip() == "Standards", "no Standards"
    # At the panel's bottom edge the button moves while the edit's preview starts: wait for the
    # panel to settle so the click lands on it.
    h.wait_ready(s, 250)
    s.js("arguments[0].scrollIntoView({block: 'center'})", std)
    time.sleep(0.5)
    std.click()
    time.sleep(0.5)
    eq(h.rows(s)[k], page[k], f"{k} after Standards")
    h.wait_ready(s, 250)
    assert h.do_apply(s, 250), "no new file"


@check("14", "Export_files writes into Output_directory", SI, timeout=300)
def si_export(s):
    out = FIX / "si-out"
    out.mkdir(exist_ok=True)
    for f in out.iterdir():
        f.unlink()
    fresh(s, SIT, bell())
    h.toggle(s, "Export_files", True)
    h.pick_file(s, "Output_directory", out)
    h.wait_ready(s, 250)
    time.sleep(2)
    files = list(out.iterdir())
    assert files, "nothing written into Output_directory"
    # Empty = the home folder: its own session with HOME set to an empty folder under e2e/out, so
    # nothing is written into the real home folder (checked too).
    import shutil
    from pathlib import Path
    from wd import Session
    real = {p.name for p in Path.home().glob("*_SIA_*")}
    home = FIX / "si-home"
    shutil.rmtree(home, ignore_errors=True)
    home.mkdir()
    a = Session("s14b-d-home", env={"HOME": str(home)})
    try:
        fresh(a, SIT, bell())
        h.toggle(a, "Export_files", True)
        h.wait_ready(a, 250)
        time.sleep(2)
    finally:
        a.close()
    got = sorted(p.name for p in home.iterdir() if "_SIA_" in p.name)
    assert got, f"nothing written into the home folder; it holds {sorted(p.name for p in home.iterdir())}"
    eq({p.name for p in Path.home().glob("*_SIA_*")}, real, "files in the real home folder")


# --- Stochastic Composer ---------------------------------------------------------------------
SC = "Stochastic"
SCT = "Stochastic Composer"


def sc_state(s):
    return s.js("""const p=document.querySelector('.panel'); if(!p) return null;
      const note=[...p.querySelectorAll('.prm-note-line')].map(e=>e.innerText.trim());
      const cand=p.querySelector('.sc-cand .sc-name'); const list=[...p.querySelectorAll('.sc-list .sc-name')].map(e=>e.innerText.trim().replace(/^\d+\s*·\s*/,''));
      const head=[...p.querySelectorAll('.sc-head')].map(e=>e.innerText.trim());
      return {note, cand: cand?cand.innerText.trim():null, list, head}""")


def sc_btn(s, label):
    b = s.js("return [...document.querySelectorAll('.panel button')].find(b=>b.innerText.trim()===arguments[0])||null", label)
    assert b is not None, f"no {label!r} button"
    return b


def sc_start(s, file=None):
    fresh(s, SCT, file)
    st = sc_state(s)
    if st and st["cand"]:
        sc_btn(s, "New session").click()
        time.sleep(0.5)
    s.answer(str(F["corpus"]))
    sc_btn(s, "Choose…").click()
    s.wait(lambda: (sc_state(s) or {}).get("cand"), 60, "no candidate")
    s.clear_answers()
    return sc_state(s)


@check("14", "Choose… a folder of WAV/FLAC/AIFF", SC, timeout=120)
def sc_choose(s):
    st = sc_start(s)
    assert any(re.match(r"6 recordings · 0 skipped", n) for n in st["note"]), f"note: {st['note']}"
    assert st["cand"], "no candidate"


def playing(s, timeout=6):
    end = time.time() + timeout
    while time.time() < end:
        if h.my_streams(s):
            return True
        time.sleep(0.2)
    return False


def stopped(s, timeout=4):
    end = time.time() + timeout
    while time.time() < end:
        if not h.my_streams(s):
            return True
        time.sleep(0.2)
    return False


@check("14", "▶ Candidate / Local / Global / Composition play", SC, timeout=180)
def sc_play(s):
    sc_start(s)
    auto = s.js("return [...document.querySelectorAll('.panel label.prm-check')].find(l=>/Auto-audition/.test(l.innerText)).querySelector('input')")
    if auto.prop("checked"):
        auto.click()
    sc_btn(s, "■ Stop").click()
    assert stopped(s, 8), f"streams before: {h.my_streams(s)}"
    sc_btn(s, "Accept").click()
    s.wait(lambda: len(sc_state(s)["list"]) == 1, 20, "accept failed")
    for b in ("▶ Candidate", "▶ Local", "▶ Global", "▶ Composition"):
        sc_btn(s, b).click()
        assert playing(s), f"{b}: no playback stream"
        sc_btn(s, "■ Stop").click()
        assert stopped(s), f"{b}: ■ Stop didn't stop it"


@check("14", "Auto-audition plays each new candidate.", SC, timeout=180)
def sc_auto(s):
    sc_start(s)
    auto = s.js("return [...document.querySelectorAll('.panel label.prm-check')].find(l=>/Auto-audition/.test(l.innerText)).querySelector('input')")
    if not auto.prop("checked"):
        auto.click()
    for _ in range(2):
        sc_btn(s, "■ Stop").click()
        assert stopped(s, 8), "didn't stop"
        c0 = sc_state(s)["cand"]
        sc_btn(s, "Reject").click()
        s.wait(lambda: sc_state(s)["cand"] != c0, 20, "no new candidate")
        assert playing(s, 8), "new candidate not auditioned"
    sc_btn(s, "■ Stop").click()


@check("14", "Accept adds it to the list", SC, timeout=180)
def sc_accept(s):
    sc_start(s)
    c = sc_state(s)["cand"]
    sc_btn(s, "Accept").click()
    s.wait(lambda: sc_state(s)["list"] == [c], 20, "accept didn't add it")
    c2 = s.wait(lambda: sc_state(s)["cand"], 20, "no new candidate after Accept")
    sc_btn(s, "Reject").click()
    s.wait(lambda: sc_state(s)["cand"] and sc_state(s)["cand"] != c2, 20, "Reject drew none")
    eq(sc_state(s)["list"], [c], "list after Reject")
    sc_btn(s, "Accept").click()
    s.wait(lambda: len(sc_state(s)["list"]) == 2, 20, "second accept")
    sc_btn(s, "Undo last").click()
    s.wait(lambda: sc_state(s)["list"] == [c], 20, "Undo last didn't remove the last")
    sc_btn(s, "■ Stop").click()


@check("14", "Finish → \"Stochastic_Composition_New_Voice\"", SC, timeout=180)
def sc_finish(s):
    sc_start(s)
    for _ in range(2):
        c = sc_state(s)["cand"]
        sc_btn(s, "Accept").click()
        s.wait(lambda: c in sc_state(s)["list"], 20, "accept")
    acc = sc_state(s)["list"]
    sc_btn(s, "■ Stop").click()
    h.open_tab(s)
    before = h.open_names(s)
    sc_btn(s, "Finish → new file").click()
    s.wait(lambda: "Stochastic_Composition_New_Voice" in h.open_names(s), 60, f"no file: {h.open_names(s)}")
    secs = sum(float(m) for m in [])
    info = [b for b in h.buffers(s) if b.get("name") == "Stochastic_Composition_New_Voice"][0]
    dur = info["frames"] / info["sampleRate"]
    assert dur >= 1.5 * len(acc) * 0.8, f"{dur:.1f}s for {len(acc)} recordings of 1.5 s"
    raise Partial("checked: the file and its length against the accepted recordings; not checked: that its content is exactly those recordings")


@check("14", "New session clears.", SC, timeout=120)
def sc_new(s):
    sc_start(s)
    c = sc_state(s)["cand"]
    sc_btn(s, "Accept").click()
    s.wait(lambda: sc_state(s)["list"], 20, "accept")
    sc_btn(s, "■ Stop").click()
    sc_btn(s, "New session").click()
    time.sleep(0.6)
    st = sc_state(s)
    assert not st["cand"] and not st["list"], f"after New session: {st}"


@check("14", "Closing and reopening the panel keeps the session.", SC, timeout=120)
def sc_keep(s):
    sc_start(s)
    c = sc_state(s)["cand"]
    sc_btn(s, "Accept").click()
    s.wait(lambda: sc_state(s)["list"], 20, "accept")
    st0 = sc_state(s)
    sc_btn(s, "■ Stop").click()
    h.close_panel(s)
    h.open_process(s, SCT)
    time.sleep(0.6)
    st1 = sc_state(s)
    eq((st1["list"], st1["cand"]), (st0["list"], st0["cand"]), "session after reopening")


# --- UPIC Draw Synthesis ---------------------------------------------------------------------
UP = "UPIC"
UPT = "UPIC Draw Synthesis"


@check("14", "Keep individual arcs + Apply", UP, timeout=300)
def up_keep(s):
    fresh(s, UPT)
    h.toggle(s, "Keep individual arcs", True)
    h.wait_ready(s, 200)
    h.open_tab(s)
    before = h.open_names(s)
    h.do_apply(s, 250)
    time.sleep(3)
    new = [n for n in h.open_names(s) if n not in before]
    assert "UPIC Draw Synthesis" in new, f"new files: {new}"
    arcs = [n for n in new if re.match(r"UPIC Draw Synthesis – arc \d+", n)]
    assert arcs, f"no arc files: {new}"


@check("14", "The main result is the active file afterwards.", UP, timeout=300)
def up_active(s):
    fresh(s, UPT)
    h.toggle(s, "Keep individual arcs", True)
    h.wait_ready(s, 200)
    h.do_apply(s, 250)
    time.sleep(3)
    act = s.js("""const l=document.querySelector('aside.files .files-list'); for (const e of l.children) {
        if (e.classList.contains('active')||e.classList.contains('on')||e.getAttribute('aria-selected')==='true'||e.getAttribute('aria-current')) return e.innerText.split('\\n')[0].trim(); }
        return null""")
    if act is None:
        act = s.js("return document.title")
    eq(act, "UPIC Draw Synthesis", "active file")


# --- VoidMosaic ------------------------------------------------------------------------------
VM = "VoidMosaic"


@check("14", "\"Choose a corpus folder.\" and Apply greyed", VM, timeout=200)
def vm_folder(s):
    fresh(s, VM)
    has(h.notes(s), "Choose a corpus folder.", "note")
    eq(h.apply_state(s)["enabled"], False, "Apply before a folder")
    h.pick_file(s, "Corpus_folder", F["corpus"])
    assert "Choose a corpus folder." not in h.notes(s), "note stays after picking"
    h.wait_ready(s, 180)
    eq(h.apply_state(s)["enabled"], True, "Apply after a folder")


@check("14", "The rows open with Standard Mosaic's values", VM)
def vm_defaults(s):
    fresh(s, VM)
    r = h.rows(s)
    eq((r["Target_Duration_s"], r["Grain_Duration_ms"]), (10, 250), "Target / Grain")
    h.preset(s, "Standard Mosaic (10 sec)")
    r2 = h.rows(s)
    diff = {k: (r[k], r2[k]) for k in r if k in r2 and k != "Preset" and r[k] != r2[k]}
    eq(diff, {}, "rows that differ from the Standard Mosaic preset")


@check("14", "Preset menu ▸ Factory ▸ Deep Drone Mutation", VM)
def vm_preset(s):
    fresh(s, VM)
    h.preset(s, "Deep Drone Mutation (30 sec)")
    r = h.rows(s)
    eq((r["Target_Duration_s"], r["Grain_Duration_ms"], r["Overlap_percent"]), (30, 800, 75), "Target / Grain / Overlap")


@check("14", "With a folder of audio files: a preview", VM, timeout=300)
def vm_run(s):
    fresh(s, VM)
    h.pick_file(s, "Corpus_folder", F["corpus"])
    h.wait_ready(s, 250)
    has(h.report(s), "=== COMPLETE ===", "Report")
    new = h.do_apply(s, 250)
    eq(channels(s, new[-1]), 2, "channels")


@check("14", "Draw_visualization → the void map picture.", VM, timeout=300)
def vm_pic(s):
    fresh(s, VM)
    h.toggle(s, "Draw_visualization", True)
    h.pick_file(s, "Corpus_folder", F["corpus"])
    h.wait_ready(s, 250)
    assert h.has_picture(s), "no picture"


# --- Wave Gesture Path Performer -------------------------------------------------------------
@check("14", "\"Choose a corpus folder.\" and Record take greyed", "Wave Gesture")
def wg_folder(s):
    fresh(s, WG)
    has(h.notes(s), "Choose a corpus folder.", "note")
    eq(h.apply_state(s), {"label": "Record take", "enabled": False}, "Record take before")
    h.pick_file(s, "Folder", F["corpus"])
    eq(h.apply_state(s), {"label": "Record take", "enabled": True}, "Record take after")
    assert "Choose a corpus folder." not in h.notes(s)


@check("14", "No preview runs while you change rows.", "Wave Gesture")
def wg_no_preview(s):
    fresh(s, WG)
    h.toggle(s, "Auto_play", False)
    h.pick_file(s, "Folder", F["corpus"])
    h.set_bar(s, "Max_voices", 6)
    h.set_bar(s, "Grain_seconds", 0.3)
    time.sleep(3)
    eq(h.status(s), "", "status after changing rows")
    assert h.preview_btn_state(s) is None, "a Play preview button is shown"


@check("14", "The note \"Tilt = sound path", "Wave Gesture")
def wg_note(s):
    fresh(s, WG)
    t = "Tilt = sound path | Pan gesture = timbral-path scrub | Roll = volume"
    pos = s.js("""const t=arguments[0]; const kids=[...document.querySelectorAll('.panel .panel-params > *')].filter(e=>e.getBoundingClientRect().height>0);
        const i=kids.findIndex(e=>e.textContent.trim()===t); return [i, kids.length]""", t)
    assert pos[0] >= 0, f"note not found: {h.groups(s)}"
    eq(pos[0], pos[1] - 1, "note position (last in the rows)")
