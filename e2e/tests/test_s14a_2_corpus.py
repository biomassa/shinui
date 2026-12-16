"""14. Praat processes, one by one: Corpus Concatenative Codec."""
import time
from pathlib import Path

import app
import helpers_s14a as h
from fixtures import FIX, make_all
from harness import Partial, check, eq, has

PROFILE = "s14a2"
F = {}
CC = "Corpus Concatenative"
MANUAL = {
    ("14", "Match: **Listen.**", CC): "listening",
    ("14", "Draw: **Listen.**", CC): "listening",
    ("14", "Polyphonic layers: **Listen.**", CC): "listening",
}
CCC = "Corpus Concatenative Codec"


def setup(s):
    if not F:
        F.update(make_all())


def contours_dir(s) -> Path:
    return s.prof / "config" / "shinui" / "praat" / "praat-prefs" / "corpus" / "draw_contours"


def panel(s, mode=None, file=None):
    """A fresh CCC panel; `file` open and active (None: nothing open)."""
    s.switch_main()
    h.close_panel(s)
    if file is None:
        # close every open file (answering Don't save if asked)
        for _ in range(20):
            if not s.exists("aside.files .files-list > *"):
                break
            s.answer("Don't save")
            s.key("ctrl+w")
            time.sleep(0.4)
        s.clear_answers()
    else:
        h.ensure_open(s, file)
        s.js("[...document.querySelectorAll('aside.files .files-list > *')].find(r=>r.innerText.startsWith(arguments[0]))?.click()", file.name)
        time.sleep(0.3)
    h.open_process(s, CCC)
    if mode:
        h.choose(s, "Mode", mode)
    return h.state(s)


def build(s, codec="mock", timeout=280):
    panel(s, "Build / replace corpus")
    h.choose(s, "Codec", codec)
    s.answer(str(F["corpus"]))
    h.button(s, "Choose…").click()
    time.sleep(0.5)
    n0 = s.js("return document.querySelectorAll('aside.files .files-list > *').length")
    h.button(s, "Apply").click()
    seen = []

    def done():
        t = h.state(s)["status"]
        if t and (not seen or seen[-1] != t):
            seen.append(t)
        return t.startswith("●") or "fail" in t.lower() or "error" in t.lower() or t.startswith("Praat:")
    s.wait(done, timeout, "build did not finish", every=0.3)
    return seen, n0


@check("14", "Build, nothing open: Mode Build", CC)
def build_nothing_open(s):
    st = panel(s, "Build / replace corpus")
    has(st["notes"], "Choose a corpus folder.", "notes")
    assert st["apply"] and not st["apply"]["en"], f"Apply not greyed: {st['apply']}"
    assert st["play"] is None, f"Play preview shown: {st['play']}"


@check("14", "Build: choose a folder of WAVs", CC, timeout=300)
def build_mock(s):
    seen, n0 = build(s, "mock")
    assert any(t.startswith("Building corpus") for t in seen), f"no 'Building corpus…': {seen}"
    eq(seen[-1], "● Corpus built", "final status")
    rep = h.read_report(s) or ""
    has(rep, "built/replaced successfully", "Report")
    time.sleep(1)
    eq(s.js("return document.querySelectorAll('aside.files .files-list > *').length"), n0, "files open after Build")


@check("14", "Build: try dac, encodec and mock", CC, timeout=900)
def build_codecs(s):
    for codec in ("dac", "encodec", "mock"):
        seen, _ = build(s, codec, timeout=290)
        assert seen[-1] == "● Corpus built", f"{codec}: {seen[-3:]} {(h.read_report(s) or '')[-400:]}"
        rep = h.read_report(s) or ""
        has(rep, f"Codec: {codec}", f"{codec} report")


@check("14", "Match: open a file → a preview", CC, timeout=300)
def match_preview(s):
    if not (s.prof / "config/shinui/praat/praat-prefs/corpus/current_corpus.json").exists():
        build(s, "mock")
    panel(s, "Match (synthesise from corpus)", F["mono"])
    st = h.wait_ready(s, 280)
    eq(st["status"], "● Preview ready", "preview")


def page_bars(s, prefix):
    return s.js("""const all=[...document.querySelectorAll('aside.panel .page-head, aside.panel .bar-field')];
        const i=all.findIndex(e=>e.classList.contains('page-head')&&e.innerText.includes(arguments[0]));
        const out=[]; for (const e of all.slice(i+1)) { if (e.classList.contains('page-head')) break;
          if (e.getBoundingClientRect().width>0) out.push([e.getAttribute('aria-label'), e.querySelector('.bar-value').innerText.trim()]); }
        return out;""", prefix)


@check("14", "Match: preset Rhythmic", CC)
def match_rhythmic(s):
    panel(s, "Match (synthesise from corpus)", F["mono"])
    h.page(s, "Match mode (1/3)", True)
    h.page(s, "Match mode (2/3)", True)
    h.choose(s, "Match preset", "Rhythmic")
    vals = [v for _, v in page_bars(s, "Match mode (2/3)")]
    eq(vals[:6], ["40", "40", "20", "1.5", "10", "0.1"], "page 2 values")
    name = page_bars(s, "Match mode (2/3)")[0][0]
    h.set_number(s, name, 55)
    eq(h.state(s)["choices"]["Match preset"], "Custom", "Match preset after an edit")


def open_editor(s):
    b = s.js("const p=[...document.querySelectorAll('aside.panel .prm')].find(e=>e.innerText.includes('Brightness contour'));return p&&p.querySelector('button.curve-thumb')")
    assert b is not None, "no Brightness contour row"
    b.click()
    s.wait(lambda: s.exists(".auto-editor"), 5, "the row opened no curve editor")
    time.sleep(0.3)


def editor_marks(s):
    return s.js("return [...document.querySelectorAll('.auto-editor text.auto-scale')].map(t=>t.textContent.trim())")


def editor_points(s):
    """Points as fractions of the drawing's width/height."""
    return s.js("""const sv=document.querySelector('.auto-editor svg.auto-svg');
        const edges=[...sv.querySelectorAll('line.auto-edge')].map(l=>+l.getAttribute('x1'));
        const pts=[...sv.querySelectorAll('.auto-point')].map(c=>[+(c.getAttribute('cx')||c.getAttribute('x')), +(c.getAttribute('cy')||c.getAttribute('y'))]);
        return {pts, edges, w:+sv.getAttribute('width'), h:+sv.getAttribute('height')}""")


@check("14", "Draw (nothing needs to be open)", CC)
def draw_editor(s):
    panel(s, "Draw (brightness contour -> corpus)")
    open_editor(s)
    marks = editor_marks(s)
    assert "0 s" in marks and "4 s" in marks, f"marks: {marks}"
    s.find(".auto-editor").find("button.btn").click()  # Cancel
    time.sleep(0.3)


@check("14", "Draw: draw → the preview follows", CC, timeout=300)
def draw_preview(s):
    if not (s.prof / "config/shinui/praat/praat-prefs/corpus/current_corpus.json").exists():
        build(s, "mock")
    panel(s, "Draw (brightness contour -> corpus)")
    st = h.wait_ready(s, 200)
    eq(st["status"], "● Preview ready", "first preview")
    open_editor(s)
    pt = s.find(".auto-editor .auto-point")
    r = pt.rect
    s.drag((r["x"] + r["width"] / 2, r["y"] + r["height"] / 2), (r["x"] + r["width"] / 2, r["y"] - 200))
    rep0 = h.state(s)["report"]
    h.button(s, "Close") if False else s.js("[...document.querySelectorAll('.auto-editor button')].find(b=>b.innerText.trim()==='Close').click()")
    s.wait(lambda: "Rendering" in h.state(s)["status"], 10, "no new preview after drawing")
    st = h.wait_ready(s, 200)
    eq(st["status"], "● Preview ready", "preview after drawing")


@check("14", "Draw: Draw duration s 8", CC)
def draw_duration(s):
    panel(s, "Draw (brightness contour -> corpus)")
    open_editor(s)
    p4 = editor_points(s)
    s.js("[...document.querySelectorAll('.auto-editor button')].find(b=>b.innerText.trim()==='Cancel').click()")
    time.sleep(0.3)
    h.page(s, "Draw mode", True)
    h.set_number(s, "Draw duration s", 8)
    open_editor(s)
    marks = editor_marks(s)
    assert "8 s" in marks and "4 s" in marks, f"marks over 8 s: {marks}"
    p8 = editor_points(s)

    # the drawing spans the same width: the same shape is the same point positions
    eq([(round(x), round(y)) for x, y in p8["pts"]], [(round(x), round(y)) for x, y in p4["pts"]], "curve points over 8 s vs 4 s")
    assert len(p8["pts"]) >= 2, p8
    s.js("[...document.querySelectorAll('.auto-editor button')].find(b=>b.innerText.trim()==='Cancel').click()")


@check("14", "Draw: previews save no contour file", CC, timeout=300)
def draw_saves(s):
    if not (s.prof / "config/shinui/praat/praat-prefs/corpus/current_corpus.json").exists():
        build(s, "mock")
    d = contours_dir(s)
    before = set(d.glob("*")) if d.exists() else set()
    panel(s, "Draw (brightness contour -> corpus)")
    st = h.wait_ready(s, 200)
    eq(st["status"], "● Preview ready", "preview")
    eq(set(d.glob("*")) if d.exists() else set(), before, "files after a preview")
    h.apply_and_wait(s, 280)
    new = (set(d.glob("*")) if d.exists() else set()) - before
    assert len(new) == 1 and next(iter(new)).suffix == ".txt", f"after Apply: {new}"


@check("14", "Draw: Play after Apply shows only with Draw a curve", CC)
def play_after(s):
    panel(s, "Draw (brightness contour -> corpus)")
    h.page(s, "Draw mode", True)
    assert "Play after Apply" in h.state(s)["checks"], "no Play after Apply with Draw a curve"
    h.choose(s, "Draw source", "Contour file")
    assert "Play after Apply" not in h.state(s)["checks"], "Play after Apply shown with Contour file"
    h.choose(s, "Mode", "Match (synthesise from corpus)")
    assert "Play after Apply" not in h.state(s)["checks"], "Play after Apply shown in Match"


@check("14", "Draw source Contour file", CC, timeout=300)
def contour_file(s):
    d = contours_dir(s)
    if not d.exists() or not list(d.glob("*.txt")):
        draw_saves(s)
    saved = sorted(d.glob("*.txt"))[0]
    panel(s, "Draw (brightness contour -> corpus)")
    h.page(s, "Draw mode", True)
    h.choose(s, "Draw source", "Contour file")
    st = h.state(s)
    has(st["notes"], "Choose a contour file.", "notes")
    s.dialogs()
    s.answer(str(saved))
    pick = s.js("const p=[...document.querySelectorAll('aside.panel .prm')].find(e=>e.querySelector('.prm-label')?.innerText.trim()==='Contour file');return p&&p.querySelector('.prm-pick')")
    pick.click()
    time.sleep(0.5)
    log = [x for x in s.dialogs() if x["kind"] == "open"]
    assert log, "no picker"
    eq(Path(log[-1]["options"]["defaultPath"]).resolve(), d.resolve(), "picker folder")
    st = h.wait_ready(s, 200)
    eq(st["status"], "● Preview ready", "preview from the contour file")


@check("14", "The Contour file picker lists .txt files", CC)
def contour_filter(s):
    panel(s, "Draw (brightness contour -> corpus)")
    h.page(s, "Draw mode", True)
    h.choose(s, "Draw source", "Contour file")
    s.dialogs()
    pick = s.js("const p=[...document.querySelectorAll('aside.panel .prm')].find(e=>e.querySelector('.prm-label')?.innerText.trim()==='Contour file');return p&&p.querySelector('.prm-pick')")
    pick.click()
    time.sleep(0.4)
    f = [x for x in s.dialogs() if x["kind"] == "open"][-1]["options"]["filters"]
    eq(f[0]["extensions"], ["txt"], "first filter")
    eq(f[1], {"name": "All files", "extensions": ["*"]}, "second filter")


@check("14", "Gesture rhyme and Continuation tail", CC, timeout=500)
def rhyme_tail(s):
    if not (s.prof / "config/shinui/praat/praat-prefs/corpus/current_corpus.json").exists():
        build(s, "mock")
    for mode in ("Gesture rhyme (hashed bigram kinetics)", "Corpus continuation tail"):
        panel(s, mode, F["mono"])
        st = h.wait_ready(s, 240)
        assert st["status"] == "● Preview ready", f"{mode}: {st['status']!r}"
    raise Partial("checked: a preview each; not checked: listening")


@check("14", "Tail with a stereo file", CC)
def tail_stereo(s):
    panel(s, "Corpus continuation tail", F["stereo"])
    time.sleep(0.5)
    st = h.state(s)
    has(st["notes"], "This mode takes a mono selection.", "notes")
    assert not st["apply"]["en"], "Apply not greyed"


def layers(s, output, count):
    if not (s.prof / "config/shinui/praat/praat-prefs/corpus/current_corpus.json").exists():
        build(s, "mock")
    panel(s, "Corpus polyphonic layers", F["mono"])
    for p in [x["t"] for x in h.state(s)["pages"]]:
        h.page(s, p, True)
    h.choose(s, "Layer output", output)
    h.wait_ready(s, 240)
    return h.apply_and_wait(s, 280, count=count)


def rows(s):
    return s.js("return [...document.querySelectorAll('aside.files .files-list > *')].map(r=>r.innerText.split('\\n'))")


@check("14", "Polyphonic layers (mono file), Layer output Both", CC, timeout=600)
def layers_both(s):
    layers(s, "Both", 3)
    r = rows(s)
    names = [x[0] for x in r]
    assert any(n.endswith("voice 1") for n in names) and any(n.endswith("voice 2") for n in names), f"voices: {names}"
    mix = [x for x in r if "voice" not in x[0] and "Corpus" in x[0]]
    assert mix and "2 ch" in " ".join(mix[-1]), f"stereo mix: {r}"


@check("14", "Polyphonic layers, Separate voices", CC, timeout=600)
def layers_separate(s):
    from collections import Counter
    before = Counter(tuple(x) for x in rows(s))
    layers(s, "Separate voices", 2)
    new = list((Counter(tuple(x) for x in rows(s)) - before).elements())
    names = [x[0] for x in new]
    assert any(n.endswith("voice 2") for n in names), f"no '– voice 2': {names}"
    assert not any(n.endswith("voice 1") for n in names), f"voice 1 should be the result itself: {names}"
    act = h.active_info(s)
    has(act, "1 ch", "the active result (voice 1) is mono")


@check("14", "Export aligned WAV stems on", CC, timeout=600)
def stems(s):
    if not (s.prof / "config/shinui/praat/praat-prefs/corpus/current_corpus.json").exists():
        build(s, "mock")
    panel(s, "Corpus polyphonic layers", F["mono"])
    for p in [x["t"] for x in h.state(s)["pages"]]:
        h.page(s, p, True)
    h.toggle(s, "Export aligned WAV stems", True)
    st = h.state(s)
    has(st["notes"], "Choose an export folder, or turn Export aligned WAV stems off.", "notes")
    assert not st["apply"]["en"], "Apply not greyed without a folder"
    out = FIX / "stems"
    out.mkdir(exist_ok=True)
    for x in out.glob("*"):
        x.unlink()
    picks = s.js("return [...document.querySelectorAll('aside.panel .prm')].filter(p=>p.querySelector('.prm-pick')).map(p=>p.querySelector('.prm-label').innerText.trim())")
    label = [p for p in picks if "xport" in p or "older" in p and "orpus" not in p]
    assert label, f"no export folder row: {picks}"
    s.answer(str(out))
    s.js("const p=[...document.querySelectorAll('aside.panel .prm')].find(p=>p.querySelector('.prm-label')?.innerText.trim()===arguments[0]);p.querySelector('.prm-pick').click()", label[0])
    time.sleep(0.5)
    st = h.state(s)
    assert not st["notes"] and st["apply"]["en"], f"after picking: {st['notes']} {st['apply']}"
    h.wait_ready(s, 240)
    h.apply_and_wait(s, 280)
    time.sleep(2)
    files = sorted(p.name for p in out.glob("*.wav"))
    assert len(files) >= 2, f"stems in {out}: {files}"
