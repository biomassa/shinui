"""16. The process lists by category, with favourites (2026-12-28)."""
import time

import app
from fixtures import make_all
from harness import check, eq, has

PROFILE = "s16c"
F = {}
HEADINGS = ["Time and Repeats", "Grains and Textures", "Pitch", "Spectrum", "Formants and Voice", "Filters and EQ",
            "Distortion and Saturation", "Tape, Amps and Lo-Fi", "Dynamics and Envelopes", "Modulation", "Delay and Reverb",
            "Stereo and Space", "Combine and Morph", "Recomposition and Chains", "Synthesis and Generative", "Analysis", "Utility"]


def setup(s):
    F.update(make_all())


def tab(s):
    s.switch_main()
    s.js("[...document.querySelectorAll('aside.files .side-tabs button')].find(b=>/^PROCESSES/i.test(b.innerText.trim())).click()")
    s.wait(lambda: s.exists(".browser .tree-head"), 5, "no process list")


def heads(s):
    return s.js("return [...document.querySelectorAll('.browser .tree-head:not(.static)')].map(e=>[...e.childNodes].filter(n=>!n.classList?.contains('tree-count')).map(n=>n.textContent).join('').trim())")


def view(s, name, root):
    s.js("[...document.querySelectorAll(arguments[1]+' .view-switch button')].find(b=>b.innerText.trim()===arguments[0]).click()", name, root)
    time.sleep(0.3)


def node_window(s):
    hs = [h for h in s.handles() if h != s.main]
    s.switch(hs[0]) if hs else app.node_window(s)
    s.wait(lambda: s.exists(".nw-browser .view-switch"), 10, "no list in the node window")


@check("16", "PROCESSES by category (2026-12-28)", timeout=120, fresh=True, close_after=True)
def categories(s):
    from wd import Session
    app.open_file(s, F["voice"])
    tab(s)
    eq(heads(s), HEADINGS, "headings")
    s.js("document.querySelectorAll('.browser .tree-head:not(.static)')[2].click()")
    time.sleep(0.3)
    rows = s.js("return [...document.querySelectorAll('.browser .proc-line .proc-row')].map(r=>[r.childNodes[0].textContent.trim(), r.querySelector('.proc-badge').innerText])")
    n = int(s.js("return document.querySelectorAll('.browser .tree-head:not(.static)')[2].querySelector('.tree-count').innerText"))
    eq(len(rows), n, "rows against the count")
    assert {"CDP", "Praat"} <= {b for _, b in rows}, rows[:5]
    s.shot("cat_main")
    s.js("[...document.querySelectorAll('.browser .tree-head:not(.static)')].forEach((e,i)=>{if(i!==2)e.click()})")
    time.sleep(0.5)
    w, full = s.js("const l=document.querySelector('.browser-list');return [l.clientWidth,l.scrollWidth]")
    assert full <= w, f"the list scrolls sideways: {full} in {w}"
    view(s, "By engine", ".browser")
    eq(heads(s), ["CDP", "Praat", "Airwindows"], "by engine")
    time.sleep(1)
    s.close()
    b = Session(PROFILE, keep_profile=True)
    try:
        tab(b)
        eq(heads(b), ["CDP", "Praat", "Airwindows"], "after a restart")
    finally:
        b.close()


@check("16", "Stars in PROCESSES (2026-12-28)", timeout=120)
def stars(s):
    app.open_file(s, F["voice"])
    tab(s)
    view(s, "By category", ".browser")
    s.js("document.querySelector('.browser .tree-head:not(.static)').click()")
    s.wait(lambda: s.exists(".browser .proc-line"), 3, "no rows")
    star = "return getComputedStyle(document.querySelector('.browser .proc-line .proc-star')).opacity"
    s.find("footer.status").hover()
    eq(s.js(star), "0", "star with the pointer elsewhere")
    s.find(".browser .proc-line").hover()
    time.sleep(0.2)
    eq(s.js(star), "1", "star with the pointer on the row")
    s.shot("cat_star")
    name = s.js("return document.querySelector('.browser .proc-row').childNodes[0].textContent.trim()")
    x, y = s.js("const r=document.querySelector('.browser .proc-line .proc-star').getBoundingClientRect();return [r.right-3,r.top+r.height/2]")
    s.click_at(x, y)
    s.wait(lambda: (s.text(".browser-list") or "").lstrip().upper().startswith("FAVOURITES"), 3, "no Favourites at the top")
    eq(s.js("return document.querySelector('.browser .proc-row').childNodes[0].textContent.trim()"), name, "the favourite")
    node_window(s)
    s.wait(lambda: s.exists(".nw-browser .nw-group.static"), 5, "no Favourites in the node window")
    eq(s.js("return document.querySelector('.nw-group.static + .nw-item').childNodes[0].textContent.trim()"), name, "in the node window")
    x, y = s.js("const r=document.querySelector('.nw-group.static + .nw-item .proc-star').getBoundingClientRect();return [r.right-3,r.top+r.height/2]")
    s.click_at(x, y)
    s.wait(lambda: not s.exists(".nw-browser .nw-group.static"), 3, "still a favourite there")
    s.switch_main()
    s.wait(lambda: not (s.text(".browser-list") or "").lstrip().upper().startswith("FAVOURITES"), 3, "still a favourite in the main window")


@check("16", "The node window's list by category (2026-12-28)", timeout=120)
def nodes(s):
    s.switch_main()
    if not s.exists("canvas.wave"):
        app.open_file(s, F["voice"])
    node_window(s)
    view(s, "By category", ".nw-browser")
    names = s.js("return [...document.querySelectorAll('.nw-browser .nw-group:not(.static)')].map(e=>e.firstElementChild.textContent.trim())")
    eq(names, HEADINGS[:-1] + ["Pitch and Formants", "Utility"], "headings")
    items = s.js("return [...document.querySelectorAll('.nw-browser .nw-item')].map(e=>e.childNodes[0].textContent.trim())")
    eq(items[0], "Input", "Utility starts with its nodes")
    assert len(items) > 20, f"Utility has no processes: {items}"
    s.js("document.querySelectorAll('.nw-browser .nw-group:not(.static)')[0].click()")
    time.sleep(0.3)
    has(s.texts(".nw-browser .nw-item .nw-badge"), "Praat", "engine at the right")
    s.shot("cat_node")
    view(s, "By engine", ".nw-browser")
    names = s.js("return [...document.querySelectorAll('.nw-browser .nw-group:not(.static)')].map(e=>e.firstElementChild.textContent.trim())")
    eq(names[:3], ["CDP", "Praat", "Airwindows"], "by engine")
    view(s, "By category", ".nw-browser")


@check("16", "Engine names are coloured (2026-12-28)", timeout=120)
def colours(s):
    s.switch_main()
    if not s.exists("canvas.wave"):
        app.open_file(s, F["voice"])
    marks = """const c=v=>{const e=document.createElement('i');e.style.color=`var(--${v})`;document.body.append(e);const r=getComputedStyle(e).color;e.remove();return r};
        const want={CDP:c('blue'),Praat:c('mauve'),Airwindows:c('teal'),'Built-in':c('pink'),Native:c('green')};
        const m=[...document.querySelectorAll(arguments[0]+' .engine-mark')];
        return [m.length,m.filter(e=>getComputedStyle(e).color!==want[e.innerText.trim()]).map(e=>e.innerText)]"""

    def look(where, root):
        s.wait(lambda: s.js(marks, root)[0] > 0, 5, f"no engine names in {where}")
        eq(s.js(marks, root)[1], [], f"wrong colour in {where}")
    tab(s)
    view(s, "By engine", ".browser")
    look("the By engine headings", ".browser")
    s.find(".browser input").click()
    s.type("reverb")
    look("the search", ".browser")
    s.key("esc")
    view(s, "By category", ".browser")
    s.js("document.activeElement.blur()")
    s.key("ctrl+k")
    s.wait(lambda: s.exists(".palette"), 3, "no palette")
    s.type("waveset shuffle")
    look("Ctrl+K", ".palette")
    s.shot("cat_colours")
    s.key("enter")
    s.wait(lambda: s.exists(".panel .panel-crumb"), 15, "no process panel")
    look("the process panel", ".panel-crumb")
    node_window(s)
    s.js("[...document.querySelectorAll('.nw-browser .nw-group:not(.static)')].find(e=>/^delay/i.test(e.innerText)).click()")
    look("the node window's list", ".nw-list")
