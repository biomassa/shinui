"""14. Praat processes, one by one: SelfReflectiveFeedback, Sonic Syntax, Spatial Dramaturgy Composer,
Spatial Trajectory Painter."""
import re
import time

import numpy as np

import app
import helpers_s14b as h
from fixtures import FIX, RATE, make_all, write_wav
from harness import Partial, check, eq, has

PROFILE = "s14b-c"
F = {}

MANUAL = {
    ("14", "**Listen.**", "SelfReflectiveFeedback"): "listening",
    ("14", "**Try Fully Adaptive mode on real speech/music**", "Sonic Syntax"): "needs real speech or music",
    ("14", "**Listen** to the stereo result and the motion.", "Spatial Dramaturgy"): "listening",
    ("14", "Preview plays the stereo monitor.", "Spatial Trajectory"): "listening (does the motion read correctly)",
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


def bar_limits(s, name, lo_try, hi_try):
    """The value a number row keeps after typing far below and far above its range."""
    h.set_bar(s, name, lo_try)
    lo = h.rows(s)[name]
    h.set_bar(s, name, hi_try)
    hi = h.rows(s)[name]
    return lo, hi


# --- SelfReflectiveFeedback ------------------------------------------------------------------
SRF = "SelfReflectiveFeedback"


@check("14", "Rows Stage, Max_iter (1–20)", SRF)
def srf_rows(s):
    fresh(s, SRF)
    names = [n for n in h.row_order(s) if n not in ("Preset", "Apply to")]
    eq(names, ["Stage", "Max_iter", "Default_iter", "Next_action", "Tolerance", "Debug"], "rows in order")
    has(h.groups(s), "After Default_iter iterations", "heading")
    o = h.any_options(s, "Next_action")
    assert len(o) == 2 and o[0].startswith("Continue automatically") and o[1] == "Stop — keep current result", f"Next_action: {o}"
    eq(bar_limits(s, "Max_iter", -5, 99), (1, 20), "Max_iter range")
    eq(bar_limits(s, "Default_iter", -5, 99), (1, 20), "Default_iter range")
    eq(bar_limits(s, "Tolerance", 0.0001, 5), (0.005, 0.2), "Tolerance range")


def srf_run(s, next_action, default_iter=2, max_iter=4, debug=False, stage=None):
    fresh(s, SRF, phrases())
    if stage:
        h.choose_any(s, "Stage", stage)
    h.set_bar(s, "Max_iter", max_iter)
    h.set_bar(s, "Default_iter", default_iter)
    h.choose_any(s, "Next_action", next_action)
    if debug:
        h.toggle(s, "Debug", True)
    h.wait_ready(s, 290)
    return h.report(s)


@check("14", "Stop → the Report ends", SRF, timeout=300)
def srf_stop(s):
    rep = srf_run(s, "Stop — keep current result", 2, 4)
    tail = [l.strip() for l in rep.strip().splitlines() if l.strip()][-6:]
    assert any(l == "Iterations: 2" for l in tail), f"Report ends: {tail}"
    assert any(l == "Stop reason: user_stop" for l in tail), f"Report ends: {tail}"


@check("14", "Continue → more iterations.", SRF, timeout=300)
def srf_continue(s):
    rep = srf_run(s, "Continue automatically (no more pauses)", 2, 4)
    m = re.findall(r"Iterations:\s*(\d+)", rep)
    assert m and int(m[-1]) > 2, f"Iterations: {m} in {rep[-400:]}"


@check("14", "Apply opens a new file.", SRF, timeout=300)
def srf_apply(s):
    fresh(s, SRF, phrases())
    h.wait_ready(s, 290)
    assert h.do_apply(s, 290), "no new file"


@check("14", "Stage 4-Channel Canon gives four channels.", SRF, timeout=300)
def srf_canon(s):
    fresh(s, SRF, phrases())
    h.choose_any(s, "Stage", "4-Channel Canon")
    h.wait_ready(s, 290)
    new = h.do_apply(s, 290)
    eq(channels(s, new[-1]), 4, "channels")


@check("14", "Debug on → the Python command lines in the Report.", SRF, timeout=300)
def srf_debug(s):
    rep = srf_run(s, "Continue automatically (no more pauses)", 1, 1, debug=True)
    assert re.search(r"python\S*\s+\S+\.py", rep, re.I), f"no python command line in the Report: {rep[:800]}"


# --- Sonic Syntax ----------------------------------------------------------------------------
SS = "Sonic Syntax"


def phrases():
    p = FIX / "phrases.wav"
    if p.exists():
        return p
    parts = []
    rng = np.random.default_rng(3)
    for k in range(4):
        n = int(0.9 * RATE)
        t = np.arange(n) / RATE
        f0 = 140 + 40 * k + 20 * np.sin(2 * np.pi * 2 * t)
        ph = 2 * np.pi * np.cumsum(f0) / RATE
        env = np.minimum(1, np.minimum(t / 0.05, (t[-1] - t) / 0.05))
        parts.append(env * sum((0.5 / j) * np.sin(j * ph) for j in range(1, 10)) * 0.5)
        parts.append(0.001 * rng.standard_normal(int(0.5 * RATE)))
    return write_wav(p, np.concatenate(parts)[:, None])


def ss_ready(s):
    fresh(s, SS, phrases())
    h.choose_any(s, "Analysis_mode", [x for x in h.any_options(s, "Analysis_mode") if x.lower().startswith("manual")][0])
    h.wait_ready(s, 200)
    time.sleep(1)
    h.dismiss_cards(s)  # the first preview (Fully Adaptive) finds no pauses in this synthetic file


def finding_flags(s):
    s.switch_main()
    return [t for t in s.texts(".finding-flags > *") if t]


def marker_names(s):
    return [t for t in s.texts(".marker-flags:not(.finding-flags) > *") if t]


@check("14", "Preview shows \"Phrase N\" dashed.", SS, timeout=240)
def ss_preview(s):
    ss_ready(s)
    s.switch_main()
    app.menu(s, "View", "Fit whole file")  # the open panel narrows the waveform
    time.sleep(0.5)
    f = finding_flags(s)
    assert f and all(re.match(r"Phrase \d+", x) for x in f), f"flags: {f}"
    styles = s.js("return [...document.querySelectorAll('.finding-flags .finding-flag')].map(e=>getComputedStyle(e).borderLeftStyle)")
    assert styles and all(x == "dashed" for x in styles), f"flag borders: {styles}"


@check("14", "\"Add phrase markers\" adds them.", SS, timeout=240)
def ss_add(s):
    ss_ready(s)
    n = len(finding_flags(s))
    b = h.button(s, "Add phrase markers")
    assert b is not None and b.enabled, "no Add phrase markers"
    b.click()
    s.wait(lambda: len(marker_names(s)) >= n, 10, "markers not added")
    assert all(m.startswith("Phrase") for m in marker_names(s)), marker_names(s)


@check("14", "Tick Extract_segments_as_sounds", SS, timeout=240)
def ss_label(s):
    ss_ready(s)
    h.toggle(s, "Extract_segments_as_sounds", True)
    h.wait_ready(s, 200)
    assert h.button(s, "Add markers and open phrases") is not None, f"apply reads {h.apply_state(s)}"


@check("14", "That button adds the markers and opens", SS, timeout=300)
def ss_open(s):
    ss_ready(s)
    h.toggle(s, "Extract_segments_as_sounds", True)
    h.wait_ready(s, 200)
    h.dismiss_cards(s)
    n = len(finding_flags(s))
    h.open_tab(s)
    before = h.open_names(s)
    h.button(s, "Add markers and open phrases").click()
    s.wait(lambda: len(h.open_names(s)) >= len(before) + 2, 120, "no phrase files opened", every=0.5)
    time.sleep(2)
    names = h.open_names(s)
    ph = [x for x in names if re.match(r"phrases_phrase\d+", x)]
    assert ph and ph[0].startswith("phrases_phrase1"), f"files: {names}"
    assert names.index("phrases.wav") < names.index(ph[0]), f"not behind the source: {names}"
    act = s.js("const a=document.querySelector('aside.files .files-list > .active, aside.files .files-list > [aria-selected=true], aside.files .files-list > .on'); return a ? a.innerText.split('\\n')[0].trim() : null")
    eq(act, "phrases.wav", "active file")
    assert len(marker_names(s)) >= n, f"markers {marker_names(s)}"


# --- Spatial Dramaturgy Composer -------------------------------------------------------------
SD = "Spatial Dramaturgy"
SDT = "Spatial Dramaturgy Composer"


@check("14", "\"Dramaturgy and behaviour\" and \"Mapping\" sections.", SD)
def sd_sections(s):
    fresh(s, SDT, F["voice"])
    g = [x.lower() for x in h.groups(s)]
    ok = lambda g: "dramaturgy and behaviour" in g and any(x.startswith("mapping") for x in g)
    if not ok(g):
        h.toggle(s, "Show details", True)
        g = [x.lower() for x in h.groups(s)]
    assert ok(g), f"sections: {h.groups(s)}"


def mapping_rows(s):
    """The Mapping section's rows: label → the row's text (its numbers and choices)."""
    return s.js("""const kids=[...document.querySelectorAll('.panel .panel-params > *')]; let on=false; const out={};
      for (const e of kids) { if (e.classList.contains('page-head')||e.classList.contains('prm-group')) { on=on||e.textContent.replace(/[▾▸]/g,'').trim().toLowerCase().startsWith('mapping'); continue; }
        if (!on||e.getBoundingClientRect().height===0) continue;
        const vals=[...e.querySelectorAll('.bar-field')].map(b=>b.getAttribute('aria-valuenow'))
          .concat([...e.querySelectorAll('input.prm-text')].map(i=>i.value))
          .concat([...e.querySelectorAll('.choice-text, .seg .on')].map(c=>c.innerText.trim()));
        out[e.innerText.split('\\n')[0].trim()]=vals.join(' '); }
      return out""")


@check("14", "Mapping rows change with Spatial strategy", SD)
def sd_mapping(s):
    fresh(s, SDT, F["voice"])
    h.toggle(s, "Show details", True)
    eq(h.rows(s)["Spatial strategy"], "Auto (from archetype)", "strategy")
    a = mapping_rows(s)
    assert a, "no Mapping rows"
    arche = [x for x in h.any_options(s, "Archetype") if x != h.rows(s)["Archetype"]]
    tried = []
    for x in arche:
        h.choose_any(s, "Archetype", x)
        b = mapping_rows(s)
        tried.append(x)
        if b != a:
            break
    assert b != a, f"Mapping rows the same for every Archetype tried ({h.rows(s)['Archetype']!r} and {tried}) on Auto"
    h.choose_any(s, "Spatial strategy", "Explosion")
    c = mapping_rows(s)
    assert c != b, "Mapping rows unchanged after Spatial strategy Explosion"


@check("14", "Editing a row sets Spatial strategy to Custom mapping.", SD)
def sd_custom(s):
    fresh(s, SDT, F["voice"])
    h.toggle(s, "Show details", True)
    m = mapping_rows(s)
    assert m, "no Mapping rows"
    inp = s.js("""const kids=[...document.querySelectorAll('.panel .panel-params > *')]; let on=false;
      for (const e of kids) { if (e.classList.contains('page-head')) { on=on||e.textContent.toLowerCase().includes('mapping'); continue; }
        if (on) { const i=e.querySelector('input.prm-text'); if (i && i.getBoundingClientRect().height>0) return i; } } return null""")
    assert inp is not None, "no field in the Mapping rows"
    old = inp.prop("value")
    inp.click()
    s.key("ctrl+a")
    s.type("0.1 0.9 + 1 0.5" if old.strip() == "" else old.replace(old.split()[0], str(round(float(old.split()[0]) / 2 + 0.05, 3)), 1))
    s.key("tab")
    time.sleep(0.6)
    eq(h.rows(s)["Spatial strategy"], "Custom mapping", "strategy after editing")


@check("14", "Draw mode (shown as \"Draw (a curve over the waveform)\")", SD)
def sd_draw(s):
    fresh(s, SDT, F["voice"])
    has(h.any_options(s, "Dramaturgy"), "Draw (a curve over the waveform)", "Dramaturgy options")
    h.choose_any(s, "Dramaturgy", "Draw (a curve over the waveform)")
    lab = s.js("return [...document.querySelectorAll('.panel .prm-label')].map(e=>e.innerText.replace('∿','').trim()).filter(t=>/Dramaturgy curve/.test(t))")
    assert lab, "no Dramaturgy curve row"
    s.find('.panel button[aria-label^="Draw Dramaturgy"]').click() if s.exists('.panel button[aria-label^="Draw Dramaturgy"]') else s.find(".panel .curve-thumb").click()
    s.wait(lambda: s.exists(".auto-editor"), 5, "no curve editor over the waveform")
    t = s.text(".auto-editor")
    pts = s.js("""const p=document.querySelector('.auto-editor polyline.auto-line'); return p ? p.getAttribute('points') : null""")
    scale = s.js("return [...document.querySelectorAll('.auto-editor .auto-scale, .auto-editor text')].map(e=>e.textContent.trim())")
    s.find(".auto-editor").find("button.btn").click()  # Cancel
    assert pts, f"no curve drawn: {t[:200]}"
    xy = [tuple(map(float, q.split(","))) for q in pts.split()]
    ys = [y for _, y in xy]
    mid = ys[len(ys) // 2]
    assert len(xy) >= 3 and mid < ys[0] and mid < ys[-1], f"not an arch: {xy}"
    assert any(x in ("1", "1.00") for x in scale) and any(x in ("0", "0.00") for x in scale), f"scale: {scale}"
    raise Partial("checked: the Draw option's name, the Dramaturgy curve row, the curve over the waveform from 0 to 1, starting as an arch; not checked: the words calm / maximal")


@check("14", "Output Stereo / Quad / 8-ring / custom ring / ambiX", SD, timeout=900)
def sd_outputs(s):
    want = {"Stereo": 2, "Quad (FL FR RL RR)": 4, "8-channel ring": 8, "Ambisonic FOA (AmbiX)": 4}
    got = {}
    for out, n in want.items():
        fresh(s, SDT, F["voice"])
        h.choose_any(s, "Output", out)
        h.wait_ready(s, 200)
        new = h.do_apply(s, 200)
        got[out] = channels(s, new[-1])
    fresh(s, SDT, F["voice"])
    h.choose_any(s, "Output", "Custom speaker ring")
    if "Speakers in custom ring" not in h.row_names(s):
        h.toggle(s, "Show details", True)
        h.expand_pages(s)
    h.set_bar(s, "Speakers in custom ring", 6)
    eq(str(h.rows(s).get("Speakers in custom ring")), "6", "custom speaker count")
    h.wait_ready(s, 200)
    new = h.do_apply(s, 200)
    got["Custom speaker ring (6)"] = channels(s, new[-1])
    want["Custom speaker ring (6)"] = 6
    eq(got, want, "channels per Output")


# --- Spatial Trajectory Painter --------------------------------------------------------------
ST = "Spatial Trajectory"
STT = "Spatial Trajectory Painter"


def open_editor(s):
    s.find('.panel button[aria-label="Draw Trajectory"]').click()
    s.wait(lambda: s.exists(".auto-editor .lanes-map"), 5, "no trajectory editor")
    time.sleep(0.3)


def editor_info(s):
    return s.js("""const e=document.querySelector('.auto-editor'); const m=e.querySelector('.lanes-map');
      return {labels:[...e.querySelectorAll('.lane-label')].map(x=>x.textContent), scale:[...e.querySelectorAll('.auto-scale')].map(x=>x.textContent),
        ring:m.querySelector('circle.lanes-map-ring')?'circle':(m.querySelector('line.lanes-map-ring')?'line':null),
        spk:m.querySelectorAll('.lanes-map-spk').length}""")


def close_editor(s):
    b = s.js("return [...document.querySelectorAll('.auto-editor button')].find(b=>b.innerText.trim()==='Cancel')")
    if b:
        b.click()
        time.sleep(0.3)


def lane_geo(s):
    """The editor's svg on screen, lane 1's polylines and the map (centre, radius, path)."""
    return s.js("""const e=document.querySelector('.auto-editor'); const svg=e.querySelector('svg.auto-svg'); const r=svg.getBoundingClientRect();
      const g=svg.querySelector(':scope > g:not(.lanes-map)');
      const P=a=>a.trim().split(/\\s+/).map(q=>q.split(',').map(Number));
      const ring=e.querySelector('.lanes-map circle.lanes-map-ring');
      return {x:r.x, y:r.y, w:r.width,
        lines:[...g.querySelectorAll('.auto-line')].map(p=>P(p.getAttribute('points'))),
        pts:[...g.querySelectorAll('.auto-point')].map(c=>[+c.getAttribute('cx'), +c.getAttribute('cy')]),
        scale:[...g.querySelectorAll('.auto-scale')].map(t=>[t.textContent, +t.getAttribute('y')]),
        bg:(b=>[+b.getAttribute('x'), +b.getAttribute('y'), +b.getAttribute('width'), +b.getAttribute('height')])(g.querySelector('.lane-bg')),
        map: ring ? {cx:+ring.getAttribute('cx'), cy:+ring.getAttribute('cy'), r:+ring.getAttribute('r')} : null,
        path:[...e.querySelectorAll('.lanes-map polyline')].map(p=>P(p.getAttribute('points'))).sort((a,b)=>b.length-a.length)[0]||[]}""")


def lane_click(s, g, lx, ly):
    """A click in the editor at svg-local (lx, ly): adds a point there."""
    s.click_at(g["x"] + lx, g["y"] + ly)
    time.sleep(0.3)


@check("14", "Speaker array: Trajectory editor", ST)
def st_line(s):
    fresh(s, STT, F["voice"])
    open_editor(s)
    i = editor_info(s)
    close_editor(s)
    has(i["labels"], "Position (channel)", "lane label")
    for c in "12345678":
        has(i["scale"], c, "channel marks")
    eq((i["ring"], i["spk"]), ("line", 8), "map")


@check("14", "Ring: the map is a circle and wraps past N.", ST)
def st_ring(s):
    fresh(s, STT, F["voice"])
    h.choose_any(s, "Topology", "Ring (wrap around)")
    open_editor(s)
    i = editor_info(s)
    close_editor(s)
    eq((i["ring"], i["spk"]), ("circle", 8), "map")
    # A point at 8.5 between two at 1: the shorter way is across the edge (8.5 → 9 = 1), so the
    # lane splits there and the map path stays at the front, never reaching speaker 5 (the back).
    open_editor(s)
    g = lane_geo(s)
    y1 = max(y for lab, y in g["scale"] if lab == "1")  # "1" is marked at the bottom and the top
    y8 = [y for lab, y in g["scale"] if lab == "8"][0]
    unit = (y1 - y8) / 7  # pixels per channel
    lx = g["bg"][0] + 0.4 * min(g["bg"][2], g["w"] - g["bg"][0] - 20)
    lane_click(s, g, lx, y1 - 7.5 * unit)
    g = lane_geo(s)
    close_editor(s)
    assert len(g["pts"]) == 3, f"points: {g['pts']}"
    assert len(g["lines"]) >= 2, f"the lane did not split at the edge: {g['lines']}"
    m = g["map"]
    far = max(y - m["cy"] for _, y in g["path"])
    assert far < 0.2 * m["r"], f"the map path reaches the back (max {far:.1f} below centre, r {m['r']})"


@check("14", "Ambisonic: Azimuth", ST)
def st_ambi(s):
    fresh(s, STT, F["voice"])
    h.choose_any(s, "Output_representation", "Ambisonic trajectory (ambiX ACN/SN3D)")
    open_editor(s)
    i = editor_info(s)
    close_editor(s)
    assert any(l.startswith("Azimuth") for l in i["labels"]), f"lanes: {i['labels']}"
    for w in ("Front", "Left", "Right", "Back"):
        has(i["scale"], w, "azimuth marks")
    eq(i["ring"], "circle", "map")
    names = h.row_names(s)
    if not [n for n in names if "levation" in n]:
        h.toggle(s, "Edit_details", True)
        h.expand_pages(s)
        names = h.row_names(s)
    el = [n for n in names if "levation" in n] + [l for l in i["labels"] if "levation" in l]
    assert el, f"no Elevation option: rows {names}, lanes {i['labels']}"
    # 170° then -170°: the shorter way goes through the back (180), not through the front.
    open_editor(s)
    g = lane_geo(s)
    backs = sorted(y for lab, y in g["scale"] if lab == "Back")
    y180, ym180 = backs[0], backs[-1]  # +180 is drawn at the top
    vy = lambda v: ym180 + (v + 180) / 360 * (y180 - ym180)
    x0, span = g["bg"][0], min(g["bg"][2], g["w"] - g["bg"][0] - 20)
    xa, xb = x0 + 0.3 * span, x0 + 0.5 * span
    lane_click(s, g, xa, vy(170))
    lane_click(s, g, xb, vy(-170))
    g = lane_geo(s)
    close_editor(s)
    assert len(g["pts"]) >= 4, f"points: {g['pts']}"
    assert len(g["lines"]) >= 2, f"the lane did not split at ±180: {g['lines']}"
    m, path = g["map"], g["path"]
    full = g["bg"][2]
    mid = round(((xa + xb) / 2 - x0) / full * (len(path) - 1))
    y = path[mid][1]
    assert y > m["cy"] + 0.8 * m["r"], f"between 170 and -170 the path is not at the back: y {y}, centre {m['cy']}, r {m['r']}"


@check("14", "The fields switch with the representation.", ST)
def st_fields(s):
    fresh(s, STT, F["voice"])
    a = set(h.row_names(s))
    h.choose_any(s, "Output_representation", "Ambisonic trajectory (ambiX ACN/SN3D)")
    b = set(h.row_names(s))
    assert "Number_of_channels" in a and "Topology" in a, f"speaker rows: {a}"
    assert "Topology" not in b and b != a, f"ambisonic rows: {b}"


@check("14", "Apply → multichannel file", ST, timeout=900)
def st_apply(s):
    fresh(s, STT, F["voice"])
    h.wait_ready(s, 200)
    new = h.do_apply(s, 200)
    eq(channels(s, new[-1]), 8, "speaker line channels")
    got = {}
    fresh(s, STT, F["voice"])
    h.choose_any(s, "Output_representation", "Ambisonic trajectory (ambiX ACN/SN3D)")
    orders = [n for n in h.row_names(s) if "rder" in n]
    if not orders:
        h.wait_ready(s, 200)
        got["default"] = channels(s, h.do_apply(s, 200)[-1])
        raise Partial(f"checked: 8 ch speaker line, ambiX default {got['default']} ch; not checked: the other ambiX orders (no order row found)")
    opts = h.any_options(s, orders[0])
    for o in opts:
        fresh(s, STT, F["voice"])
        h.choose_any(s, "Output_representation", "Ambisonic trajectory (ambiX ACN/SN3D)")
        h.choose_any(s, orders[0], o)
        h.wait_ready(s, 200)
        got[o] = channels(s, h.do_apply(s, 200)[-1])
    eq(sorted(got.values()), [4, 9, 16, 25, 36][: len(got)], f"ambiX channels {got}")
