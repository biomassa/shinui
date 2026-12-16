"""14. Praat processes, one by one: Rhythmic Imprinting, Scala Scale Auralizer."""
import re
import time

import app
import helpers_s14b as h
from fixtures import FIX, make_all
from harness import Partial, check, eq, has
from wd import Session

PROFILE = "s14b-b"
F = {}

MANUAL = {
    ("14", "**Listen.**", "Rhythmic Imprinting"): "listening",
    ("14", "**Listen**: do the scales sound right", "Scala"): "listening",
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


RI = "Rhythmic Imprinting"


def generate_mode(s, file=None):
    fresh(s, RI, file)
    h.choose_any(s, "Rhythmic_source", "Generate rhythmic composition")
    h.toggle(s, "Imprint_generated_rhythm_onto_B", False)


def page_titles(s):
    return s.js("return [...document.querySelectorAll('.panel .page-head')].filter(e=>e.getBoundingClientRect().height>0).map(e=>e.textContent.replace(/[▾▸]/g,'').trim()).filter(t=>t.toLowerCase().startsWith('generate:'))")


@check("14", "Nothing open, Rhythmic_source Generate, Imprint off", RI)
def ri_generate_rows(s):
    generate_mode(s)
    names = [n for n in h.row_names(s) if n not in ("Preset", "Apply to", "Rhythmic_source")]
    top = s.js("""return [...document.querySelectorAll('.panel .panel-params > *')].filter(e=>e.getBoundingClientRect().height>0)
        .map(e=>e.classList.contains('page-head') ? '#'+e.textContent.replace(/[▾▸]/g,'').trim() : e.classList.contains('prm-group') ? '%note' : (e.querySelector('[aria-label]')?.getAttribute('aria-label') || e.innerText.trim().split('\\n')[0]))""")
    titles = page_titles(s)
    eq(titles, ["Generate: Motivic Development"], "page title")
    # rows outside the page: everything before the page head
    head_i = next(i for i, x in enumerate(top) if x.lower().startswith("#generate:"))
    outside = [x for x in top[:head_i] if not x.startswith(("#", "%")) and x != "Rhythmic_source"]
    toggles = [x for x in outside if x in ("Imprint_generated_rhythm_onto_B",) or x.startswith(("Keep", "Export", "Play"))]
    rest = [x for x in outside if x not in toggles]
    eq(sorted(rest), sorted(["Rhythmic_model", "Random_seed"]), "rows besides the toggles")
    eq(len(toggles), 2, f"toggles ({outside})")


@check("14", "Changing the model changes the page title.", RI)
def ri_model(s):
    generate_mode(s)
    o = h.any_options(s, "Rhythmic_model")
    other = [x for x in o if x != h.rows(s)["Rhythmic_model"]][0]
    h.choose_any(s, "Rhythmic_model", other)
    t = page_titles(s)
    assert t and t != ["Generate: Motivic Development"], f"title after picking {other}: {t}"


@check("14", "Standards resets the page's seven rows.", RI)
def ri_standards(s):
    generate_mode(s)
    # the page's rows: everything after the page head up to the Standards button
    def page_rows():
        return s.js("""const kids=[...document.querySelectorAll('.panel .panel-params > *')]; let on=false; const out={};
          for (const e of kids) { if (e.classList.contains('page-head')) { on=e.textContent.toLowerCase().includes('generate:'); continue; }
            if (!on) continue; if (e.classList.contains('page-reset')) break;
            const b=e.querySelector('.bar-field'); const c=e.querySelector('.choice-field'); const i=e.querySelector('input[type=checkbox]');
            if (b) out[b.getAttribute('aria-label')]=+b.getAttribute('aria-valuenow');
            else if (c) out[c.getAttribute('aria-label')]=c.innerText.trim();
            else if (i) out[e.innerText.trim()]=i.checked; }
          return out""")
    h.expand_pages(s)
    before = page_rows()
    eq(len(before), 7, f"rows on the page ({list(before)})")
    bars = [k for k, v in before.items() if isinstance(v, (int, float)) and not isinstance(v, bool)]
    for k in bars[:2]:
        h.set_bar(s, k, before[k] + 1)
    assert page_rows() != before, "edit didn't change the rows"
    b = s.js("return [...document.querySelectorAll('.panel .page-reset')].find(e=>e.getBoundingClientRect().height>0)")
    assert b is not None, "no Standards button"
    eq(b.text.strip(), "Standards", "button")
    b.click()
    time.sleep(0.5)
    eq(page_rows(), before, "rows after Standards")


@check("14", "Apply → a new file with the rhythm, a picture and a Report.", RI, timeout=300)
def ri_generate_apply(s):
    generate_mode(s)
    h.wait_ready(s, 280)
    rows_before = h.rows(s)
    assert h.has_picture(s), "no picture with the preview"
    assert h.report(s).strip(), "no Report with the preview"
    new = h.do_apply(s, 280)
    assert new, "no new file"
    b = [x for x in h.buffers(s) if x.get("name") in new]
    assert b and b[-1].get("frames", 0) > 0, f"the new file is empty: {b}"
    eq(h.rows(s), rows_before, "rows after Apply (Generate only, Imprint off)")
    assert h.has_picture(s), "the picture is gone after Apply"
    assert h.report(s).strip(), "the Report is gone after Apply"


@check("14", "Imprint on, with a file open", RI)
def ri_imprint_rows(s):
    generate_mode(s, F["voice"])
    off = set(h.row_names(s))
    h.toggle(s, "Imprint_generated_rhythm_onto_B", True)
    on = set(h.row_names(s))
    added = on - off
    has(added, "Keep_generated_rhythm_as_Sound", "rows added")
    for x in ("Matching_method", "Compositional_mode"):
        has(on, x, "matching rows")


@check("14", "Apply → the result and \"RI_Rhythm_…\" as a second file", RI, timeout=600)
def ri_imprint_apply(s):
    generate_mode(s, F["voice"])
    h.toggle(s, "Imprint_generated_rhythm_onto_B", True)
    h.toggle(s, "Keep_generated_rhythm_as_Sound", True)
    new = h.do_apply(s, 280)
    time.sleep(3)
    names = h.open_names(s)
    assert any(n.startswith("RI_Rhythm_") for n in names), f"no RI_Rhythm_ file: {names}"
    generate_mode(s, F["voice"])
    h.toggle(s, "Imprint_generated_rhythm_onto_B", True)
    h.toggle(s, "Keep_generated_rhythm_as_Sound", False)
    h.do_apply(s, 280)
    time.sleep(3)
    names = h.open_names(s)
    assert not any(n.startswith("RI_Rhythm_") for n in names), f"RI_Rhythm_ file with Keep off: {names}"


@check("14", "Rhythmic_source Existing Sound A → Driver_A_is", RI)
def ri_existing(s):
    fresh(s, RI, F["voice"])
    h.choose_any(s, "Rhythmic_source", "Existing Sound A")
    eq(sorted(h.any_options(s, "Driver_A_is")), sorted(["The selection", "The second input"]), "Driver_A_is options")
    assert "Second input" in h.row_names(s) or any("second input" in g.lower() for g in h.groups(s)), "no Second input picker"


def two_files(s):
    close_all(s)
    app.open_file(s, F["bursts"])
    app.open_file(s, F["voice"])
    h.open_process(s, RI)
    h.choose_any(s, "Rhythmic_source", "Existing Sound A")
    h.toggle(s, "Imprint_generated_rhythm_onto_B", True)
    o = [x["label"] for x in h.options(s, "Second input")]
    pick = [x for x in o if x.startswith("bursts")]
    assert pick, f"Second input options: {o}"
    h.choose(s, "Second input", pick[0])


def ab_lines(rep):
    return [l for l in rep.splitlines() if re.match(r"\s*(A|B)\b", l)]


@check("14", "Pick a second file → the Report's A and B lines", RI, timeout=600)
def ri_ab(s):
    two_files(s)
    h.wait_ready(s, 280)
    rep = h.report(s)
    lines = ab_lines(rep)
    a = [l for l in lines if l.strip().startswith("A")]
    b = [l for l in lines if l.strip().startswith("B")]
    assert a and b, f"A/B lines: {lines or rep[:600]}"
    assert "voice" in a[0] and "bursts" in b[0], f"A: {a[0]!r} B: {b[0]!r}"
    h.choose_any(s, "Driver_A_is", "The second input")
    h.wait_ready(s, 280)
    lines = ab_lines(h.report(s))
    a = [l for l in lines if l.strip().startswith("A")]
    b = [l for l in lines if l.strip().startswith("B")]
    assert a and b and "bursts" in a[0] and "voice" in b[0], f"after swapping: {lines}"


@check("14", "Imprint off there → the note", RI)
def ri_imprint_off(s):
    fresh(s, RI, F["voice"])
    h.choose_any(s, "Rhythmic_source", "Existing Sound A")
    h.toggle(s, "Imprint_generated_rhythm_onto_B", False)
    n = [x for x in h.notes(s) + h.groups(s) if x.startswith("Rhythmic_source is 'Existing Sound A' and")]
    assert n, f"note missing: {h.notes(s)}"
    eq(h.apply_state(s)["enabled"], False, "Apply")


@check("14", "Matching_method Compare all three", RI, timeout=900)
def ri_compare(s):
    two_files(s)
    h.choose_any(s, "Matching_method", "Compare all three (A/B)")
    before = set(h.open_names(s))
    h.do_apply(s, 800)
    time.sleep(5)
    new = [n for n in h.open_names(s) if n not in before]
    for k in ("hybrid", "acoustic", "cnn"):
        assert any("_by_" in n and "_RI_" in n and k in n for n in new), f"no …{k}… file: {new}"


@check("14", "A second run on the same files is faster (engine cache).", RI, timeout=900)
def ri_cache(s):
    two_files(s)
    t0 = time.time()
    h.wait_ready(s, 400)
    first = time.time() - t0
    h.set_bar(s, "Crossfade_ms", 7)
    time.sleep(0.6)
    t0 = time.time()
    h.wait_ready(s, 400)
    second = time.time() - t0
    assert second < first * 0.8, f"second {second:.1f}s, first {first:.1f}s"


# --- Scala Scale Auralizer -------------------------------------------------------------------
SC = "Scala Scale Auralizer"


def scl_file(name="mine"):
    p = FIX / f"{name}.scl"
    p.write_text("! mine.scl\nA test scale\n 3\n!\n 9/8\n 5/4\n 2/1\n")
    return p


@check("14", "Scale drop-down lists", SC)
def sc_list(s):
    fresh(s, SC)
    o = h.select_options(s, "Scale")
    labels = [x["label"] for x in o if not x["disabled"] or x["label"] == "Remove from list"]
    eq(labels[:8], ["12-EDO", "19-EDO", "22-EDO", "31-EDO", "Just 5-limit (12)", "Pythagorean (12)", "Just 7-limit (7)", "Partch 43"], "bundled scales")
    eq(labels[-2:], ["Load .scl…", "Remove from list"], "last two")
    p = scl_file()
    s.answer(str(p))
    h.select_value(s, "Scale", "__load__")
    s.clear_answers()
    o = h.select_options(s, "Scale")
    lab = [x["label"] for x in o]
    i_mine, i_load = lab.index("mine"), lab.index("Load .scl…")
    assert lab.index("Partch 43") < i_mine < i_load, f"order: {lab}"
    raise Partial("checked: the bundled list, your file after them, Load .scl… / Remove from list last; not checked: the bundled ratios (marked (P), a judgement)")


@check("14", "**Load a .scl of yours**; it stays in the list after a restart.", SC, fresh=True, close_after=True)
def sc_restart(s):
    fresh(s, SC)
    p = scl_file("keep")
    s.answer(str(p))
    h.select_value(s, "Scale", "__load__")
    s.clear_answers()
    assert "keep" in [x["label"] for x in h.select_options(s, "Scale")], "not loaded"
    time.sleep(1)
    s.close()
    b = Session(PROFILE, keep_profile=True)
    try:
        h.open_process(b, SC)
        assert "keep" in [x["label"] for x in h.select_options(b, "Scale")], "gone after restart"
        # a loaded file you delete drops off (checked at the next start)
        p.unlink()
        time.sleep(1)
    finally:
        b.close()
    c = Session(PROFILE, keep_profile=True)
    try:
        h.open_process(c, SC)
        global DELETED_GONE
        DELETED_GONE = "keep" not in [x["label"] for x in h.select_options(c, "Scale")]
    finally:
        c.close()


DELETED_GONE = None


@check("14", "A loaded file you delete drops off the list.", SC)
def sc_deleted(s):
    assert DELETED_GONE is not None, "depends on the restart test, which didn't get that far"
    assert DELETED_GONE, "a deleted .scl was still listed after a restart"


@check("14", "\"Remove from list\" takes it out.", SC)
def sc_remove(s):
    fresh(s, SC)
    p = scl_file("gone")
    s.answer(str(p))
    h.select_value(s, "Scale", "__load__")
    s.clear_answers()
    o = h.select_options(s, "Scale")
    assert [x for x in o if x["label"] == "gone" and x["selected"]], f"not selected after loading: {o}"
    assert not [x for x in o if x["label"] == "Remove from list"][0]["disabled"], "Remove disabled for a loaded scale"
    h.select_value(s, "Scale", "__remove__")
    o = h.select_options(s, "Scale")
    assert "gone" not in [x["label"] for x in o], f"still listed: {[x['label'] for x in o]}"


@check("14", "Mode ▸ A/B compare shows \"Compare with\".", SC)
def sc_ab(s):
    fresh(s, SC)
    assert not any(n.startswith("Compare") for n in h.row_names(s) + [x for x in s.js("return [...document.querySelectorAll('.panel select')].map(e=>e.getAttribute('aria-label'))")]), "shown before"
    o = h.any_options(s, "Mode")
    ab = [x for x in o if x.startswith("A/B")]
    assert ab, f"Mode options: {o}"
    h.choose_any(s, "Mode", ab[0])
    labels = h.row_names(s) + s.js("return [...document.querySelectorAll('.panel select')].filter(e=>e.getBoundingClientRect().height>0).map(e=>e.getAttribute('aria-label'))")
    assert any(x.startswith("Compare with") or x.startswith("Compare_with") for x in labels), f"rows: {labels}"


@check("14", "Apply → new file.", SC, timeout=200)
def sc_apply(s):
    fresh(s, SC)
    h.wait_ready(s, 120)
    assert h.do_apply(s, 150), "no new file"
