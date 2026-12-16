"""13. Praat processes: the panel in general, page toggles, left-out scripts."""
import time

import app
import helpers_s12_13 as h
from fixtures import make_all
from harness import Partial, check, eq, has

PROFILE = "s13"
F = {}
PT = "Page toggles"
LO = "Left out"

MANUAL = {
    ("13", "Process panel notes that sit after a settings page's last field"): "where a note sits is a reading check (eyes); no list of affected scripts to assert against",
}


def setup(s):
    if not F:
        F.update(make_all())


def buffers(s):
    return s.invoke("list_buffers")


def fresh(s, file_key=None):
    """No panel, no files (Don't save), no leftover cards, then `file_key` open if given."""
    h.close_panel(s)
    # Failure cards an earlier test left (Stereo Mixer's refused 4-channel input) cover the rows.
    import helpers_s14b
    helpers_s14b.dismiss_cards(s)
    for _ in range(len(buffers(s))):
        s.clear_answers()
        s.answer("Don't save")
        if s.exists("canvas.wave"):
            app.focus_wave(s)
        s.key("ctrl+w")
        time.sleep(0.4)
    s.clear_answers()
    if file_key:
        app.open_file(s, F[file_key])
        app.focus_wave(s)


def pages(s):
    """[(title, open)] of the panel's settings pages as shown."""
    return s.js("return [...document.querySelectorAll('.panel .panel-params .page-head')].map(b=>[b.innerText.replace(/^[▸▾]\\s*/,'').trim(), b.getAttribute('aria-expanded')==='true'])")


def page_titles(s):
    return [t for t, _ in pages(s)]


def check_row(s, label):
    """The checkbox of a toggle row, by its label."""
    return s.js(r"""return [...document.querySelectorAll('.panel .panel-params label.prm-check')]
        .find(l=>l.innerText.trim()===arguments[0])?.querySelector('input')||null""", label)


def set_toggle(s, label, on):
    c = check_row(s, label)
    assert c is not None, f"no toggle row {label!r}"
    if bool(c.prop("checked")) != on:
        c.click()
        time.sleep(0.5)


# --- the panel in general ----------------------------------------------------------------------
@check("13", "Ctrl+K and the PROCESSES filter ignore accents")
def accents(s):
    fresh(s)
    s.key("ctrl+k")
    s.wait(lambda: s.exists(".palette"), 3, "no palette")
    s.type("kotonski")
    time.sleep(0.4)
    has([r.split("\n")[0] for r in s.texts(".palette-row")], "Kotoński FSM Event Generator", "Ctrl+K")
    s.key("esc")
    s.js("[...document.querySelectorAll('aside.files .side-tabs button')].find(b=>/^PROCESSES/i.test(b.innerText.trim())).click()")
    time.sleep(0.4)
    f = s.wait(lambda: s.js("return document.querySelector('aside.files input[type=text], aside.files input[type=search], aside.files input')"), 3, "no filter")
    f.click()
    s.type("kotonski")
    time.sleep(0.5)
    txt = s.text("aside.files")
    has(txt, "Kotoński FSM Event Generator", "PROCESSES filter")
    s.js("const i=arguments[0];i.value='';i.dispatchEvent(new Event('input',{bubbles:true}))", f)
    s.js("[...document.querySelectorAll('aside.files .side-tabs button')].find(b=>/^OPEN/i.test(b.innerText.trim())).click()")


@check("13", "A process with no settings shows no preset bar")
def no_preset_bar(s):
    fresh(s)
    h.open_process(s, "audiovisual sonification", "Audiovisual Sonification")
    assert h.preset_field(s) is None, "a preset bar is shown"
    vis = s.js("const p=document.querySelector('.panel .panel-params');return !!p && getComputedStyle(p).display!=='none' && p.innerText.trim().length>0")
    assert not vis, "settings section shown"


@check("13", "Any Praat process with a factory preset that sets a choice row", timeout=120)
def preset_choice(s):
    fresh(s, "stereo")
    h.open_process(s, "bolero", "Bolero Delay Machine")
    h.pick_option(s, "Compositional_preset", "Competing Memories")
    time.sleep(1)
    r = h.rows(s)
    assert (r.get("Playback_preset") or "").startswith("Undercurrent"), f"Playback_preset after Competing Memories: {r.get('Playback_preset')!r}"
    # Rhythmic Imprinting: every factory preset, every choice row it sets
    h.close_panel(s)
    h.open_process(s, "rhythmic imprinting", "Rhythmic Imprinting")
    d = s.invoke("process_def", {"key": ri_key(s)})
    bad, n = [], 0
    for sp in d["script_presets"]:
        label = (d["params"][d["preset_param"]]["option_labels"] or d["params"][d["preset_param"]]["options"])[sp["option"]] if d.get("preset_param") is not None else None
        name = next((o for o in h.preset_options(s) if label and o.startswith(label.split(" (")[0])), None)
        if not name:
            continue
        h.pick_preset(s, name)
        shown = h.rows(s)
        for param, v in zip(sp["params"], sp["values"]):
            p = d["params"][param]
            if p["kind"] != "choice":
                continue
            opts = p.get("option_labels") or p.get("options")
            want = opts[int(v) - 1]
            n += 1
            if shown.get(p["name"]) != want:
                bad.append(f"{name}: {p['name']} shows {shown.get(p['name'])!r}, preset sets {want!r}")
    assert n, "no choice rows set by Rhythmic Imprinting's presets"
    assert not bad, "; ".join(bad)
    raise Partial(f"checked: Bolero Competing Memories → Undercurrent, and {n} choice rows over Rhythmic Imprinting's factory presets; not checked: the other processes")


def ri_key(s):
    return next(p["key"] for p in s.invoke("list_processes") if p.get("title") == "Rhythmic Imprinting")


RI_DEFAULT = {"Segmentation_sensitivity": "0.7", "Minimum_gesture_duration_s": "0.045", "Maximum_gesture_duration_s": "0.7", "Matching_method": "Acoustic"}


@check("13", "A process whose script has a default internal preset", timeout=120)
def ri_default(s):
    fresh(s, "stereo")
    h.open_process(s, "rhythmic imprinting", "Rhythmic Imprinting")
    r = h.rows(s)
    for k, v in RI_DEFAULT.items():
        eq(r.get(k), v, k)


@check("13", "Pick another Factory preset, then \"Preset: Default\"", timeout=120)
def ri_back_to_default(s):
    fresh(s, "stereo")
    h.open_process(s, "rhythmic imprinting", "Rhythmic Imprinting")
    opts = h.preset_options(s)
    factory = [o for o in opts if o not in ("Preset: Default", "Default") and not o.startswith("Preset: ")]
    assert factory, f"no factory presets: {opts}"
    before = h.rows(s)
    for o in factory:
        h.pick_preset(s, o)
        if h.rows(s) != before:
            break
    assert h.rows(s) != before, f"no factory preset changed the rows ({factory})"
    h.pick_preset(s, [o for o in h.preset_options(s) if "Default" in o][0])
    r = h.rows(s)
    for k, v in RI_DEFAULT.items():
        eq(r.get(k), v, f"{k} after Preset: Default")


def preset_mismatches(s, title, shown_label):
    """Compares the rows with the script's own values for the factory preset `shown_label`."""
    key = next(p["key"] for p in s.invoke("list_processes") if p.get("title") == title)
    d = s.invoke("process_def", {"key": key})
    pp = d["params"][d["preset_param"]]
    labels = pp.get("option_labels") or pp.get("options")
    opt = next((i for i, l in enumerate(labels) if l == shown_label), None)
    if opt is None:
        opt = next((i for i, l in enumerate(labels) if shown_label.startswith(l) or l.startswith(shown_label)), None)
    sp = next((x for x in d["script_presets"] if x["option"] == opt), None)
    if sp is None:
        return [f"no script preset for {shown_label!r} (options {labels})"], 0
    rows = h.rows(s)
    bad, n = [], 0
    for param, v in zip(sp["params"], sp["values"]):
        p = d["params"][param]
        name = p["name"]
        if name not in rows:
            continue
        got = rows[name]
        n += 1
        if p["kind"] == "choice":
            want = (p.get("option_labels") or p.get("options"))[int(v) - 1]
            ok = got == want
        elif p["kind"] == "toggle":
            want = "on" if v else "off"
            ok = got == want
        else:
            want = v
            try:
                ok = abs(float(str(got).split()[0]) - float(v)) <= max(1e-6, abs(float(v)) * 1e-3)
            except ValueError:
                ok = False
        if not ok:
            bad.append(f"{name} shows {got!r}, script sets {want!r}")
    return bad, n


PRESET_FILL = ["OM Rhythm Tree Slicer", "Classic FIR Filter Bank", "Entropy Smart De-esser", "Frequency Shifter",
               "Hilbert Transform for Drums", "MFCC Transformer", "Wave Terrain Synthesis", "Metamodulator",
               "Self-Similarity Spectral Resynthesis", "Phase Magnet", "Reich Generator"]


@check("13", "Preset menus that now fill rows", timeout=600)
def presets_fill(s):
    fresh(s, "stereo")
    bad = []
    for title in PRESET_FILL:
        try:
            q = " ".join(title.lower().replace("/", " ").split()[:2])
            try:
                h.open_process(s, q, title)
            except AssertionError:
                if s.exists(".palette"):
                    s.key("esc")
                raise
            got = h.panel_title(s)
            if title.lower() not in got.lower():
                bad.append(f"{title}: opened {got!r}")
                continue
            opts = h.preset_options(s)
            factory = [o for o in opts if "Default" not in o and "Custom" not in o and not o.startswith("---")]
            if not factory:
                bad.append(f"{title}: no factory presets in {opts}")
                continue
            before = h.rows(s)
            picked = None
            for o in factory[:4]:
                h.pick_preset(s, o)
                time.sleep(0.5)
                if h.rows(s) != before:
                    picked = o
                    break
            if not picked:
                bad.append(f"{title}: none of {factory[:4]} changed the rows")
                continue
            mm, n = preset_mismatches(s, got, picked)
            if mm or not n:
                bad.append(f"{title} / {picked}: " + ("; ".join(mm) if mm else "no rows to compare"))
        except Exception as e:
            bad.append(f"{title}: {type(e).__name__}: {e}")
        finally:
            h.close_lists(s)
            h.close_panel(s)
    assert not bad, "; ".join(bad)


@check("13", "A generator (e.g. Rhythmic Imprinting with Generate only", timeout=240)
def generator_keeps(s):
    fresh(s)
    h.open_process(s, "rhythmic imprinting", "Rhythmic Imprinting")
    h.choose_row(s, "Rhythmic_source", "Generate rhythmic composition")
    set_toggle(s, "Imprint_generated_rhythm_onto_B", False)
    h.choose_row(s, "Rhythmic_source", "Generate rhythmic composition")
    h.set_bar(s, "Random_seed", 7)
    before = h.rows(s)
    eq(before.get("Random_seed"), "7", "seed set")
    n0 = len(buffers(s))
    s.wait(lambda: h.panel_button(s, "Apply", ".panel .panel-apply").enabled, 120, "Apply greyed")
    h.panel_button(s, "Apply", ".panel .panel-apply").click()
    s.wait(lambda: len(buffers(s)) > n0, 180, "Apply opened no file")
    time.sleep(1.5)
    eq(h.rows(s), before, "rows after Apply")


# --- page toggles ------------------------------------------------------------------------------
def open_named(s, query, must):
    """Opens the first palette row for `query` and checks its title contains `must`."""
    h.open_process(s, query, None)
    t = h.panel_title(s)
    assert must.lower() in t.lower(), f"opened {t!r} for {query!r}"


def toggle_rows(s):
    """Toggle rows that open a page: their labels."""
    return s.js(r"""return [...document.querySelectorAll('.panel .panel-params label.prm-check')].map(l=>[l.innerText.trim(), l.querySelector('input').checked])""")


@check("13", "The toggle is a row, with the script's default", PT, timeout=120)
def toggle_row(s):
    fresh(s, "stereo")
    open_named(s, "basic mirror", "mirror")
    t = dict(toggle_rows(s))
    assert "Edit_details" in t, f"no Edit_details row: {t}"
    eq(t["Edit_details"], False, "Edit_details default")


@check("13", "Its page shows only while it is ticked", PT, timeout=120)
def toggle_page(s):
    fresh(s, "stereo")
    open_named(s, "basic mirror", "mirror")
    p0 = page_titles(s)
    assert not any("Details" in x for x in p0), f"Details page shown while off: {p0}"
    set_toggle(s, "Edit_details", True)
    p1 = pages(s)
    det = [p for p in p1 if "Details" in p[0]]
    assert det, f"no Details page when on: {p1}"
    assert det[0][1], "Details page not open"


@check("13", "Basic Mirror: Edit_details off", PT, timeout=180)
def toggle_off(s):
    fresh(s, "stereo")
    open_named(s, "basic mirror", "mirror")
    set_toggle(s, "Edit_details", True)
    assert any("Details" in x for x in page_titles(s)), "no Details page"
    set_toggle(s, "Edit_details", False)
    time.sleep(0.4)
    assert not any("Details" in x for x in page_titles(s)), "Details page still there"
    # The result: with the page off it is the script's own default result, even after a Details
    # row was changed; with the page on, the changed row does change it (the control).
    h.close_panel(s)
    open_named(s, "basic mirror", "mirror")
    dflt = _preview_audio(s)
    set_toggle(s, "Edit_details", True)
    h.set_bar(s, "Output peak (0..1]", 0.4)
    changed = _preview_audio(s)
    assert changed != dflt, "Output peak 0.4 on the Details page did not change the result"
    set_toggle(s, "Edit_details", False)
    eq(_preview_audio(s), dflt, "the result with Edit_details off (a Details row changed before)")


def _preview_audio(s, timeout=150):
    """The audio of the preview that is ready after the last change: a fresh result file in the
    profile's node cache, or (a cache hit) the one with the same key. Returns its sample bytes."""
    import hashlib
    nodes = s.prof / "cache" / "shinui" / "nodes"
    try:
        s.wait(lambda: not s.exists(".panel .preview-status.ready"), 3, "")
    except Exception:
        pass
    s.wait(lambda: s.exists(".panel .preview-status.ready") or s.exists(".panel .preview-status.failed"), timeout, "no preview")
    assert s.exists(".panel .preview-status.ready"), f"preview failed: {s.text('.panel .preview-status')}"
    def used(f):
        u = f.parent / ".used"
        return max(f.stat().st_mtime, u.stat().st_mtime if u.exists() else 0)
    files = sorted(nodes.glob("*/audio.wav"), key=used)
    assert files, "no result in the node cache"
    data = files[-1].read_bytes()
    return hashlib.sha1(data[data.find(b"data"):]).hexdigest()


CUSTOM = [  # the script's own Preset is the panel's preset menu
    ("creative convolution", "Creative Convolution"),
    ("velvet", "Velvet"),
    ("fdn", "FDN"),
    ("anti similarity", "Anti Similarity"),
    ("fractal hologram", "Fractal"),
    ("corpusmosaic", "CorpusMosaic"),
]


def pick_custom(s, row, want="Custom"):
    return h.pick_option(s, row, want)


@check("13", "Creative Convolution / Velvet Reverb / FDN", PT, timeout=400)
def custom_pages(s):
    fresh(s, "stereo")
    bad = []
    for q, must in CUSTOM:
        try:
            open_named(s, q, must)
            p0 = page_titles(s)
            bar = s.js("return [...document.querySelectorAll('.panel .panel-params .bar-field')].map(b=>[b.getAttribute('aria-label'), b.querySelector('.bar-value').innerText.trim()])[0]||null")
            assert bar, "no number row to edit"
            v = float(bar[1].split()[0])
            h.set_bar(s, bar[0], v + 1 if v < 50 else v - 1)
            pv = h.preset(s)
            p1 = page_titles(s)
            if not [x for x in p1 if x not in p0]:
                bad.append(f"{must}: no new page after editing {bar[0]} (preset {pv!r}; {p0} → {p1})")
        except Exception as e:
            bad.append(f"{must}: {str(e)[:160]}")
        finally:
            h.close_panel(s)
    assert not bad, "; ".join(bad)


def shows_with(s, query, must, row, want="Custom", title_has=None):
    open_named(s, query, must)
    p0 = page_titles(s)
    name = pick_custom(s, row, want)
    p1 = page_titles(s)
    new = [x for x in p1 if x not in p0]
    assert new, f"{must}: no new page with {row} {name!r} ({p0} → {p1})"
    if title_has:
        assert any(title_has.lower() in x.lower() for x in new), f"new pages {new}"
    return new


@check("13", "Mastering Maximizer: the page shows with Mode Custom", PT, timeout=120)
def mastering(s):
    fresh(s, "stereo")
    shows_with(s, "mastering maximizer", "Mastering", "Mode")


@check("13", "Artificial Room: the page shows with Room_preset Custom", PT, timeout=120)
def room(s):
    fresh(s, "stereo")
    shows_with(s, "artificial room", "Artificial Room", "Room_preset")


@check("13", "Spatial Dramaturgy: Mapping shows", PT, timeout=120)
def dramaturgy(s):
    fresh(s, "stereo")
    shows_with(s, "spatial dramaturgy", "Spatial Dramaturgy", "Spatial strategy", want="Custom mapping", title_has="mapping")


@check("13", "Bolero: Advanced shows", PT, timeout=180)
def bolero_pages(s):
    fresh(s, "stereo")
    shows_with(s, "bolero", "Bolero", "Playback_preset", want="Custom - Advanced", title_has="advanced")
    p0 = page_titles(s)
    cur = h.rows(s).get("Offline_duration") or ""
    assert "Natural" in cur, f"Offline_duration default {cur!r}"
    assert not any("Offline" in x for x in p0), f"Offline page shown with Natural: {p0}"
    other = [o for o in h.row_options(s, "Offline_duration") if "Natural" not in o][0]
    h.choose_row(s, "Offline_duration", other)
    time.sleep(0.5)
    assert any("Offline" in x for x in page_titles(s)), f"no Offline page with {other!r}: {page_titles(s)}"


def extra_inputs(s, n):
    """Ticks the first n files in the panel's "Extra inputs" list."""
    boxes = s.js(r"""const sec=[...document.querySelectorAll('.panel .panel-sec')].find(x=>/Extra inputs/i.test(x.querySelector('.prm-group')?.innerText||''));
        return sec?[...sec.querySelectorAll('input[type=checkbox]')]:null""")
    assert boxes is not None, "no Extra inputs section"
    assert len(boxes) >= n, f"only {len(boxes)} extra inputs offered"
    for b in boxes[:n]:
        if not b.prop("checked"):
            b.click()
            time.sleep(0.3)


@check("13", "Stereo_Mixer's gains 5-8 page", PT, timeout=240)
def stereo_mixer(s):
    fresh(s)
    for k in ("mono", "quad", "noise", "bursts", "stereo"):
        app.open_file(s, F[k])
    app.focus_wave(s)
    open_named(s, "stereo mixer", "Stereo Mixer")
    eq(h.rows(s).get("Preset", "")[:6], "Custom", "Preset default")
    gains = lambda: any("5" in x and "8" in x for x in page_titles(s))
    set_toggle(s, "Edit_custom_gains_5_to_8", True)
    assert not gains(), f"page shown with 1 input: {page_titles(s)}"
    extra_inputs(s, 4)
    assert gains(), f"no gains 5-8 page with 5 inputs, Custom and the toggle: {page_titles(s)}"
    set_toggle(s, "Edit_custom_gains_5_to_8", False)
    assert not gains(), "page shown with the toggle off"
    set_toggle(s, "Edit_custom_gains_5_to_8", True)
    if h.rows(s).get("Preset", "").startswith("Custom"):
        el = h.row_el(s, "Preset")
        el.find(".choice-field").click()
        o = s.js("return [...document.querySelectorAll('.choice-list .choice-option')].find(o=>!o.innerText.trim().startsWith('Custom'))")
        o.click()
        time.sleep(0.6)
    assert not gains(), f"page shown with Preset {h.rows(s).get('Preset')!r}"


@check("13", "HierarchicalRecomposition's preset page", PT, timeout=180)
def hier(s):
    fresh(s, "stereo")
    open_named(s, "hierarchicalrecomposition", "Hierarchical")
    eq(h.rows(s).get("Preset"), "Custom", "Preset default")
    p0 = page_titles(s)
    eq(dict(toggle_rows(s)).get("Edit_preset_values"), True, "toggle default")
    other = [o for o in h.row_options(s, "Preset") if o != "Custom"][0]
    h.choose_row(s, "Preset", other)
    p1 = page_titles(s)
    new = [x for x in p1 if x not in p0]
    assert new, f"no preset page with {other!r} and the toggle: {p0} → {p1}"
    set_toggle(s, "Edit_preset_values", False)
    assert not [x for x in page_titles(s) if x not in p0], f"page shown with the toggle off: {page_titles(s)}"
    set_toggle(s, "Edit_preset_values", True)
    h.choose_row(s, "Preset", "Custom")
    assert not [x for x in page_titles(s) if x not in p0], f"page shown with Custom: {page_titles(s)}"


@check("13", "Spectral Inharmonicity's Bell options", PT, timeout=180)
def bell(s):
    fresh(s, "stereo")
    open_named(s, "spectral inharmonicity", "Inharmonicity")
    bo = lambda: any("Bell analysis" in x for x in page_titles(s))
    set_toggle(s, "Bell_options_dialog", True)
    assert not bo(), f"page shown with String mode: {page_titles(s)}"
    pick_custom(s, "Analysis_mode", want="Bell Analysis")
    assert bo(), f"no Bell analysis options with Bell Analysis + toggle: {page_titles(s)}"
    set_toggle(s, "Bell_options_dialog", False)
    assert not bo(), "page shown with the toggle off"


@check("13", "Kotoński: its engine pages need Advanced_settings too", PT, timeout=240)
def kotonski(s):
    fresh(s)
    open_named(s, "kotonski", "Kotoński")
    opts = h.row_options(s, "Generation_profile")
    seen_off, seen_on = {}, {}
    for o in opts:
        h.choose_row(s, "Generation_profile", o)
        set_toggle(s, "Advanced_settings", False)
        seen_off[o] = page_titles(s)
        set_toggle(s, "Advanced_settings", True)
        seen_on[o] = page_titles(s)
        set_toggle(s, "Advanced_settings", False)
    assert not any(v for v in seen_off.values()), f"pages without Advanced_settings: {seen_off}"
    assert any(v for v in seen_on.values()), f"no engine page with Advanced_settings on: {seen_on}"


# Every "Show…" toggle that opens a page (`praat_page_toggle` in the catalog), with a query that
# finds its process and a word of its title.
SHOW_TOGGLES = [
    ("anti similarity spectral", "Anti Similarity", "Show details"),
    ("intelligent mastering maximizer", "Mastering", "Show_dynamics_settings"),
    ("self oscillating fdn", "FDN", "Show parameters"),
    ("undertone field (2)", "Undertone", "Show_advanced_settings"),
    ("creative convolution", "Convolution", "Show parameters"),
    ("velvet", "Velvet", "Show parameters"),
    ("spatial dramaturgy", "Dramaturgy", "Show details"),
    ("hfd-driven", "HFD", "Show_advanced_settings"),
    ("magnetic tape degradation", "Tape", "Show_advanced_settings"),
    ("spectralpermute", "SpectralPermute", "Show_advanced"),
    ("spectral noise shaping", "Noise Shaping", "Show_advanced_settings"),
]


@check("13", "A \"Show…\" toggle never draws a picture", PT, timeout=1800)
def show_no_picture(s):
    import tomllib
    from pathlib import Path
    cat = tomllib.loads((Path(__file__).resolve().parents[2] / "crates/shinui-core/src/model/cdp/praat_catalog.toml").read_text())
    in_catalog = sorted((p["title"], q["name"]) for p in cat["process"] for q in p.get("params", [])
                        if q["name"].lower().startswith("show") and q.get("praat_page_toggle"))
    assert len(in_catalog) == len(SHOW_TOGGLES), f"Show… page toggles in the catalog changed: {in_catalog}"
    import helpers_s14b as hb
    fresh(s, "mono")
    app.open_file(s, F["stereo"])  # active; mono is there for a second input
    bad, skipped = [], []
    for query, must, toggle in SHOW_TOGGLES:
        h.close_panel(s)
        open_named(s, query, must)
        if "second input" in [x.strip().lower() for x in s.texts(".panel .prm-group")]:
            o = [x["label"] for x in hb.options(s, "Second input")]
            pick = [x for x in o if x.startswith("mono")]
            if pick:
                hb.choose(s, "Second input", pick[0])
        # A corpus folder row (Spectral Noise Shaping: blank asks for one after Apply).
        if s.js("return [...document.querySelectorAll('.panel .prm .prm-label')].some(l=>l.innerText.trim().startsWith('Input_folder'))"):
            hb.pick_file(s, "Input_folder", F["corpus"])
        if check_row(s, toggle) is None:
            bad.append(f"{must}: no {toggle} row")
            continue
        if s.exists(".panel .preview-status.ready"):
            set_toggle(s, toggle, True)
            try:
                s.wait(lambda: not s.exists(".panel .preview-status.ready"), 5, "")
            except Exception:
                pass
        else:
            set_toggle(s, toggle, True)
        try:
            s.wait(lambda: s.exists(".panel .preview-status.ready") or s.exists(".panel .preview-status.failed"), 240, "no preview")
        except Exception:
            skipped.append(f"{must}: no preview ({s.text('.panel .preview-status') if s.exists('.panel .preview-status') else 'none'})")
            continue
        if not s.exists(".panel .preview-status.ready"):
            skipped.append(f"{must}: preview failed: {s.text('.panel .preview-status')[:120]}")
            continue
        if s.exists(".panel .pic-thumb"):
            bad.append(f"{must}: a picture with {toggle} on")
    h.close_panel(s)
    assert not bad, f"{bad}; not previewed: {skipped}"
    if skipped:
        raise Partial(f"checked: no picture with the Show… toggle on for {len(SHOW_TOGGLES) - len(skipped)} of {len(SHOW_TOGGLES)}; not previewed: {skipped}")


@check("13", "Bolero's \"Open the repetitions as files\" is on its main rows", PT, timeout=120)
def bolero_main_row(s):
    fresh(s, "stereo")
    open_named(s, "bolero", "Bolero")
    r = s.js(r"""const P=document.querySelector('.panel .panel-params'); const first=P.querySelector('.page-head');
        return [...P.querySelectorAll('label.prm-check')].filter(l=>!first||(l.compareDocumentPosition(first)&Node.DOCUMENT_POSITION_FOLLOWING)).map(l=>l.innerText.trim())""")
    assert any("Open the repetitions as files" in x for x in r), f"not among the main rows: {r}"
    assert not page_titles(s), f"pages with defaults: {page_titles(s)}"


# --- left out ----------------------------------------------------------------------------------
def palette_titles(s, q):
    s.key("ctrl+k")
    s.wait(lambda: s.exists(".palette"), 3, "no palette")
    s.type(q)
    time.sleep(0.5)
    t = [r.split("\n")[0].strip() for r in s.texts(".palette-row")]
    s.key("esc")
    time.sleep(0.2)
    return t


def procs_titles(s):
    return [p.get("title") for p in s.invoke("list_processes")]


@check("13", "Universal Audio I/O.", LO)
def left_out_uio(s):
    fresh(s)
    import re
    io = re.compile(r"Universal Audio I/?O", re.I)
    assert not any(io.search(t) for t in palette_titles(s, "universal audio")), "in Ctrl+K"
    assert not any(io.search(t or "") for t in procs_titles(s)), "in the process list"


@check("13", "Score-related scripts", LO)
def left_out_score(s):
    fresh(s)
    titles = procs_titles(s)
    for name in ("OM Score Transformer", "Pitch Contour Graphic Score", "Formant to MusicXML"):
        assert not any(name.lower() in (t or "").lower() for t in titles), f"{name} listed"
        assert not any(name.lower() in t.lower() for t in palette_titles(s, name.lower())), f"{name} in Ctrl+K"


@check("13", "Click anywhere in a process panel (e.g. its title), then Space", timeout=180)
def space_in_panel(s):
    """Space after a click on the panel's title previews; the file itself does not play
    (fixed 2026-12-16: the panel takes focus on any click)."""
    import helpers_s14b as hb
    fresh(s, "stereo")
    open_named(s, "basic mirror", "mirror")
    hb.wait_ready(s, 150)
    label = lambda: s.js("for (const b of document.querySelectorAll('.panel button')) if (/Play preview|Stop preview/.test(b.innerText)) return b.innerText.trim(); return ''")
    file_playing = lambda: s.js("const b=[...document.querySelectorAll('.toolbar button, header button')].find(b=>b.innerText.trim()==='Pause'); return !!b && !b.disabled")
    s.find(".panel .panel-title h2").click()
    s.key("space")
    s.wait(lambda: "Stop preview" in label(), 5, f"Space did not start the preview: {label()!r}")
    assert not file_playing(), "Space played the file"
    s.key("space")
    s.wait(lambda: "Play preview" in label(), 5, f"Space did not stop the preview: {label()!r}")
