"""14. Praat processes, one by one: CorpusMosaic, Envelope Editor, FluidEventFields,
Gestural Correspondence, Gestural Interplay."""
import math
import re
import shutil
import time

import app
import helpers_s14a as h
from fixtures import FIX, make_all
from harness import Partial, check, eq, has

PROFILE = "s14a3"
F = {}
CM, EE, FE, GC, GI = "CorpusMosaic", "Envelope Editor", "FluidEventFields", "Gestural Correspondence", "Gestural Interplay"
MANUAL = {
    ("14", "**Listen.**", "CorpusMosaic"): "listening",
    ("14", "**Listen.**", "Envelope Editor"): "listening",
    ("14", "**Listen.**", "FluidEventFields"): "listening",
    ("14", "The Advanced settings page is always there.", "Gestural Correspondence"):
        "line out of date: since the page toggles came back (2026-12-14) the page shows only with Advanced_settings ticked",
    ("14", "**Not checked by hand (folder dialog); listen.**", "Gestural Interplay"): "listening",
}


def setup(s):
    if not F:
        F.update(make_all())
        for k, name in ((2, "corpus2"), (3, "corpus3"), (4, "corpus4")):
            d = FIX / name
            d.mkdir(exist_ok=True)
            for x in sorted(F["corpus"].glob("*.wav"))[(k - 2) % 3::3]:
                shutil.copy(x, d / x.name)
            F[name] = d


def fresh(s, title, file=None):
    s.switch_main()
    h.close_panel(s)
    h.dismiss_cards(s)
    if file is not None:
        h.ensure_open(s, file)
        s.js("[...document.querySelectorAll('aside.files .files-list > *')].find(r=>r.innerText.startsWith(arguments[0]))?.click()", file.name)
        time.sleep(0.3)
    return h.open_process(s, title)


def pick_folder(s, row_label, path):
    """Clicks the pick button of the row labelled row_label (first match) with the dialog answered."""
    s.answer(str(path))
    ok = s.js("""const p=[...document.querySelectorAll('aside.panel .prm')].find(p=>(p.querySelector('.prm-label')?.innerText.trim()||'').startsWith(arguments[0]));
        if(!p) return false; p.querySelector('.prm-pick').click(); return true""", row_label)
    assert ok, f"no picker row {row_label!r}"
    time.sleep(0.5)
    s.clear_answers()


def param_choice(s, name):
    """The value of the script's own choice row `name` (not the panel's preset menu)."""
    return s.js("""const c=[...document.querySelectorAll('aside.panel .panel-params button.choice-field')].find(c=>c.getAttribute('aria-label')===arguments[0]);
        return c?c.querySelector('.choice-text').innerText.trim():null""", name)


def choose_param(s, name, option):
    c = s.js("return [...document.querySelectorAll('aside.panel .panel-params button.choice-field')].find(c=>c.getAttribute('aria-label')===arguments[0])", name)
    assert c is not None, f"no row {name}"
    c.click()
    s.wait(lambda: s.exists(".choice-list"), 3)
    o = s.js("return [...document.querySelectorAll('.choice-list .choice-option')].find(o=>o.innerText.trim()===arguments[0])", option)
    if o is None:
        opts = s.texts(".choice-list .choice-option")
        s.key("esc")
        raise AssertionError(f"no {option!r} in {name}: {opts}")
    o.click()
    time.sleep(0.5)


# --- CorpusMosaic -----------------------------------------------------------------------------
@check("14", "With no corpus folder: \"Choose a corpus folder.\"", CM)
def cm_no_folder(s):
    st = fresh(s, "CorpusMosaic", F["stereo"])
    has(st["notes"], "Choose a corpus folder.", "notes")
    assert not st["apply"]["en"], "Apply not greyed"


@check("14", "Choose a folder of WAVs → Apply makes \"b – CorpusMosaic\"", CM, timeout=300)
def cm_apply(s):
    fresh(s, "CorpusMosaic", F["stereo"])
    pick_folder(s, "Corpus", F["corpus"])
    st = h.state(s)
    eq(st["notes"], [], "notes after picking")
    names = h.apply_and_wait(s, 280)
    has(names, "b – CorpusMosaic", "result")


@check("14", "Preset menu ▸ Factory ▸ Granular Scatter", CM)
def cm_preset(s):
    fresh(s, "CorpusMosaic", F["stereo"])
    h.toggle(s, "Edit_preset_parameters", True)  # the page's toggle (section 13)
    h.preset(s, "Granular Scatter")
    st = h.state(s)
    assert any(p["t"] == "Preset parameters" for p in st["pages"]), f"no Preset parameters page: {st['pages']}"
    h.page(s, "Preset parameters", True)
    vals = s.js("""const all=[...document.querySelectorAll('aside.panel .page-head, aside.panel .bar-field')];
        const i=all.findIndex(e=>e.classList.contains('page-head')&&e.innerText.includes('Preset parameters'));
        const out=[]; for (const e of all.slice(i+1)) { if (e.classList.contains('page-head')) break; out.push(e.querySelector('.bar-value').innerText.trim()); }
        return out""")
    eq(vals[:3], ["35", "75", "0.15"], "first values")
    eq(vals[-1], "-38", "last value")


@check("14", "Stereo_comparison on", CM, timeout=300)
def cm_comparison(s):
    fresh(s, "CorpusMosaic", F["stereo"])
    pick_folder(s, "Corpus", F["corpus"])
    h.choose(s, "Stereo_comparison", "Source left, mosaic right")
    names = h.apply_and_wait(s, 280, count=2)
    rows = s.js("return [...document.querySelectorAll('aside.files .files-list > *')].map(r=>r.innerText.split('\\n'))")
    comp = [r for r in rows if r[0].endswith("CorpusMosaic – comparison")]
    assert comp, f"no comparison file: {[r[0] for r in rows]}"
    has(" ".join(comp[-1]), "2 ch", "comparison is stereo")


# --- Envelope Editor ----------------------------------------------------------------------------
@check("14", "Open a mono file → four rows", EE, timeout=200)
def ee_rows(s):
    st = fresh(s, "Envelope Editor", F["mono"])
    labels = s.js("return [...document.querySelectorAll('aside.panel .panel-params .prm-label > span')].map(e=>e.innerText.replace('∿','').trim())")
    eq(labels, ["Pan", "Pitch (st)", "Intensity (dB)", "Filter (Hz)"], "rows")
    st = h.wait_ready(s, 180)
    eq(st["status"], "● Preview ready", "preview")


def ee_editor(s):
    fresh(s, "Envelope Editor", F["mono"])
    b = s.js("return document.querySelector('aside.panel .panel-params .curve-thumb, aside.panel .panel-params .auto-toggle')")
    b.click()
    s.wait(lambda: s.exists(".auto-editor .lane-label"), 5, "no lane editor")
    time.sleep(0.3)


def lanes(s):
    return s.js("""const sv=document.querySelector('.auto-editor svg.auto-svg');
        const bgs=[...sv.querySelectorAll('rect.lane-bg')].map(r=>[+r.getAttribute('y'), +r.getAttribute('height')]);
        const labels=[...sv.querySelectorAll('text.lane-label')].map(t=>t.textContent.trim());
        const scales=[...sv.querySelectorAll('text.auto-scale')].map(t=>[t.textContent.trim(), +t.getAttribute('y')]);
        const wave=document.querySelector('canvas.wave').getBoundingClientRect(), ed=sv.getBoundingClientRect();
        return {bgs, labels, scales, over: ed.left<wave.right && ed.right>wave.left && ed.top<wave.bottom && ed.bottom>wave.top}""")


@check("14", "A row opens the editor: four lanes", EE)
def ee_lanes(s):
    ee_editor(s)
    L = lanes(s)
    eq(len(L["bgs"]), 4, "lanes")
    eq(L["labels"], ["Pan", "Pitch (st)", "Intensity (dB)", "Filter (Hz)"], "lane labels")
    assert L["over"], "editor not over the waveform"
    marks = [t for t, _ in L["scales"]]
    assert any("L" in m or "R" in m for m in marks) or len(marks) > 8, f"script's labels: {marks}"
    s.js("[...document.querySelectorAll('.auto-editor button')].find(b=>b.innerText.trim()==='Cancel').click()")
    has(marks, "L -1", "Pan marks")
    has(marks, "R +1", "Pan marks")


@check("14", "The Filter lane's 80 … 16k marks", EE)
def ee_filter(s):
    ee_editor(s)
    L = lanes(s)
    y0, hgt = L["bgs"][3]
    marks = [(t, y) for t, y in L["scales"] if y0 - 2 <= y <= y0 + hgt + 6]

    def hz(t):
        m = re.match(r"^([\d.]+)\s*(k?)", t)
        return float(m.group(1)) * (1000 if m.group(2) else 1) if m else None
    pts = [(hz(t), y) for t, y in marks if hz(t)]
    assert len(pts) >= 4, f"filter marks: {marks}"
    fs = [p[0] for p in pts]
    assert min(fs) == 80 and max(fs) == 16000, f"range {fs}"
    # the end marks sit at the lane's edges; the inner ones at their values
    inner = sorted((f, y) for f, y in pts if f not in (80, 16000))
    assert len(inner) >= 3, f"inner marks: {inner}"
    ratio = [(y1 - y0) / math.log2(f1 / f0) for (f0, y0), (f1, y1) in zip(inner, inner[1:])]
    assert max(ratio) - min(ratio) < 1.0, f"not even per octave: {inner} px/octave {ratio}"
    s.js("[...document.querySelectorAll('.auto-editor button')].find(b=>b.innerText.trim()==='Cancel').click()")


@check("14", "Draw a pitch rise → Render plays it", EE, timeout=200)
def ee_render(s):
    ee_editor(s)
    y0, hgt = lanes(s)["bgs"][1]
    pts = s.js("""const sv=document.querySelector('.auto-editor svg.auto-svg');
        return [...sv.querySelectorAll('circle.auto-point')].map(c=>{const r=c.getBoundingClientRect();return [r.left+r.width/2, r.top+r.height/2, +c.getAttribute('cy')]})""")
    lane_pts = [p for p in pts if y0 <= p[2] <= y0 + hgt]
    assert lane_pts, f"no points in the Pitch lane: {pts}"
    last = max(lane_pts)
    s.drag((last[0], last[1]), (last[0], last[1] - hgt * 0.4))
    s.js("[...document.querySelectorAll('.auto-editor button')].find(b=>b.innerText.trim()==='Render').click()")
    st = s.wait(lambda: "Stop preview" in h.state(s)["text"], 150, "Render didn't play")
    h.button(s, "Stop preview").click()
    raise Partial("checked: a drawn rise, Render renders and starts playing; not checked: hearing the rise")


@check("14", "Apply → the file becomes stereo with the envelopes", EE, timeout=300)
def ee_apply(s):
    fresh(s, "Envelope Editor", F["mono"])
    h.wait_ready(s, 180)
    has(h.active_info(s), "1 ch", "before")
    h.button(s, "Apply").click()
    s.wait(lambda: "2 ch" in h.active_info(s), 200, "file did not become stereo")
    app.focus_wave(s)
    s.key("ctrl+z")
    s.wait(lambda: "1 ch" in h.active_info(s), 20, "Undo didn't restore the mono file")
    raise Partial("checked: stereo after Apply, Undo restores mono; not checked: that the envelopes are audible in it")


# --- FluidEventFields ----------------------------------------------------------------------------
@check("14", "A named preset → preview and a Report", FE, timeout=200)
def fe_named(s):
    fresh(s, "FluidEventFields", F["stereo"])
    assert param_choice(s, "Preset") not in (None, "Custom"), param_choice(s, "Preset")
    st = h.wait_ready(s, 180)
    eq(st["status"], "● Preview ready", "preview")
    rep = h.read_report(s) or ""
    has(rep, "Events detected", "Report")
    eq([p["t"] for p in h.state(s)["pages"] if p["t"] != "Report"], [], "pages")


@check("14", "Preset Custom → the four pages", FE)
def fe_custom(s):
    fresh(s, "FluidEventFields", F["stereo"])
    choose_param(s, "Preset", "Custom")
    pages = [p["t"] for p in h.state(s)["pages"] if p["t"] != "Report"]
    eq(len(pages), 4, f"pages {pages}")
    assert pages[0].startswith("Custom 1 of 4: Analysis") and pages[3].startswith("Custom 4 of 4: Output"), pages


@check("14", "Changing Field type changes the preview", FE, timeout=400)
def fe_field(s):
    fresh(s, "FluidEventFields", F["stereo"])
    choose_param(s, "Preset", "Custom")
    for p in [x["t"] for x in h.state(s)["pages"] if x["t"] != "Report"]:
        h.page(s, p, True)
    st = h.wait_ready(s, 180)
    rep0 = h.read_report(s) or ""
    row = s.js("""for (const c of document.querySelectorAll('aside.panel .panel-params [aria-label]')) if (/field.?type/i.test(c.getAttribute('aria-label'))) return c.getAttribute('aria-label'); return null""")
    assert row, "no Field type row"
    cur = param_choice(s, row) or h.state(s)["segs"].get(row)
    opts = s.js("""const c=[...document.querySelectorAll('aside.panel [aria-label]')].find(c=>c.getAttribute('aria-label')===arguments[0]);
        return c.matches('.seg')?[...c.querySelectorAll('button')].map(b=>b.innerText.trim()):null""", row)
    if opts is None:
        h.choose(s, row, [o for o in h.options(s, row) if o != cur and not o.startswith("##")][0])
    else:
        h.choose(s, row, [o for o in opts if o != cur][0])
    s.wait(lambda: "Rendering" in h.state(s)["status"], 10, "no new preview after changing Field type")
    st = h.wait_ready(s, 180)
    eq(st["status"], "● Preview ready", "preview after the change")
    rep1 = h.read_report(s) or ""
    assert rep1 != rep0, "the Report is identical after changing Field type"


@check("14", "Draw_visualization on → a picture", FE, timeout=250)
def fe_picture(s):
    fresh(s, "FluidEventFields", F["stereo"])
    h.wait_ready(s, 180)
    assert not h.state(s)["picture"], "picture before"
    h.toggle(s, "Draw_visualization", True)
    st = h.wait_ready(s, 200)
    assert st["picture"], f"no picture: {st['status']}"
    pos = s.js("""const p=document.querySelector('aside.panel .preview-status').getBoundingClientRect(), i=document.querySelector('aside.panel .pic-thumb').getBoundingClientRect(); return i.top>=p.top""")
    assert pos, "picture not under the preview status"


# --- Gestural Correspondence ----------------------------------------------------------------------
def gc_rows(s):
    return s.js("""return [...document.querySelectorAll('aside.panel .prm')].filter(p=>p.querySelector('.folder-row, .prm-pick')).map(p=>({label:p.querySelector('.prm-label').innerText.trim(),
        folders:[...p.querySelectorAll('.folder-path')].map(f=>f.innerText.trim()), pick:(p.querySelector('.prm-pick')||{}).innerText||''}))""")


@check("14", "\"Add folder…\" under Corpus_A_folders and Corpus_B_folders", GC)
def gc_add(s):
    fresh(s, "Gestural Correspondence")
    rows = gc_rows(s)
    eq([r["pick"].strip() for r in rows[:2]], ["Add folder…", "Add folder…"], "buttons")
    assert rows[0]["label"].startswith("Corpus_A") and rows[1]["label"].startswith("Corpus_B"), rows
    pick_folder(s, "Corpus_A", F["corpus"])
    pick_folder(s, "Corpus_A", F["corpus3"])
    pick_folder(s, "Corpus_B", F["corpus2"])
    rows = gc_rows(s)
    eq(len(rows[0]["folders"]), 2, "A folders")
    eq(len(rows[1]["folders"]), 1, "B folders")
    s.js("[...document.querySelectorAll('aside.panel .prm')].find(p=>p.querySelector('.prm-label')?.innerText.trim().startsWith('Corpus_A')).querySelector('.folder-row button.icon').click()")
    time.sleep(0.3)
    eq(len(gc_rows(s)[0]["folders"]), 1, "A folders after ×")


@check("14", "With either empty: \"Add a folder for Corpus A./B.\"", GC)
def gc_empty(s):
    st = fresh(s, "Gestural Correspondence", F["stereo"])
    has(st["notes"], "Add a folder for Corpus A.", "notes")
    has(st["notes"], "Add a folder for Corpus B.", "notes")
    assert not st["apply"]["en"], "Apply not greyed"
    pick_folder(s, "Corpus_A", F["corpus"])
    st = h.state(s)
    eq(st["notes"], ["Add a folder for Corpus B."], "notes with A only")
    assert not st["apply"]["en"], "Apply not greyed with B empty"
    assert st["play"] is None or not st["play"]["en"], f"Play preview not greyed: {st['play']}"
    assert not st["status"].startswith("Rendering"), f"a preview runs: {st['status']}"


@check("14", "Apply → a new stereo file.", GC, timeout=300)
def gc_apply(s):
    fresh(s, "Gestural Correspondence")
    pick_folder(s, "Corpus_A", F["corpus3"])
    pick_folder(s, "Corpus_B", F["corpus2"])
    names = h.apply_and_wait(s, 280)
    has(h.active_info(s), "2 ch", "stereo result")


# --- Gestural Interplay --------------------------------------------------------------------------
@check("14", "Voice folders list (2–4, A first)", GI)
def gi_voices(s):
    st = fresh(s, "Gestural Interplay")
    has(st["notes"], "Add at least 2 voice folders.", "notes")
    assert not st["apply"]["en"]
    has(" ".join(st["groups"]).lower(), "2-4 folders, one per voice (voice a first)", "heading")
    pick_folder(s, "Voice", F["corpus"])
    st = h.state(s)
    has(st["notes"], "Add at least 2 voice folders.", "notes with one folder")
    pick_folder(s, "Voice", F["corpus2"])
    st = h.state(s)
    assert "Add at least 2 voice folders." not in st["notes"] and st["apply"]["en"], f"with two: {st['notes']} {st['apply']}"
    for d in ("corpus3", "corpus4"):
        pick_folder(s, "Voice", F[d])
    rows = gc_rows(s)
    v = [r for r in rows if r["label"].startswith("Voice")][0]
    eq(len(v["folders"]), 4, "four folders")
    assert v["pick"] == "" or not s.js("const b=[...document.querySelectorAll('aside.panel .prm-pick')].find(b=>b.innerText.includes('Add folder'));return b&&!b.disabled&&b.getBoundingClientRect().width>0"), "Add folder… still offered with 4"


@check("14", "Pages \"Matching and timing\" and \"Mix and output\"", GI)
def gi_pages(s):
    fresh(s, "Gestural Interplay")
    for t in ("Edit_matching_and_timing", "Edit_mix_output_and_cache"):
        h.toggle(s, t, True)
    eq([p["t"] for p in h.state(s)["pages"]], ["Matching and timing", "Mix and output"], "pages")


@check("14", "Export_files on without an Output folder", GI)
def gi_export(s):
    fresh(s, "Gestural Interplay")
    pick_folder(s, "Voice", F["corpus"])
    pick_folder(s, "Voice", F["corpus2"])
    h.toggle(s, "Edit_mix_output_and_cache", True)
    h.toggle(s, "Export_files", True)
    st = h.state(s)
    has(st["notes"], "Choose an export folder, or turn Export_files off.", "notes with the Mix and output page shown")
    assert not st["apply"]["en"], "Apply not greyed with the Mix and output page shown"
    h.toggle(s, "Edit_mix_output_and_cache", False)
    st = h.state(s)
    assert "Choose an export folder, or turn Export_files off." in st["notes"] and not st["apply"]["en"], (
        f"with Edit_mix_output_and_cache off (Output folder row hidden) there is no note and Apply is "
        f"{'enabled' if st['apply']['en'] else 'greyed'}: notes {st['notes']}")


@check("14", "Create_voice_Sounds → Apply opens", GI, timeout=300)
def gi_voices_files(s):
    fresh(s, "Gestural Interplay")
    pick_folder(s, "Voice", F["corpus"])
    pick_folder(s, "Voice", F["corpus2"])
    h.set_number(s, "Duration_target_s", 8)
    h.toggle(s, "Create_voice_Sounds", True)
    h.apply_and_wait(s, 280, count=3)
    rows = [r[0] for r in s.js("return [...document.querySelectorAll('aside.files .files-list > *')].map(r=>r.innerText.split('\\n'))")]
    for n in ("Gestural Interplay", "Gestural Interplay – voice A", "Gestural Interplay – voice B"):
        has(rows, n, "files")
    act = s.js("return (document.querySelector('aside.files .files-list > .active, aside.files .files-list > .on, aside.files .files-list > [aria-selected=true]')||{}).innerText||''").split("\n")[0]
    eq(act, "Gestural Interplay", "the active file is the mix")
