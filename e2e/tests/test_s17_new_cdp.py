"""17. The CDP processes added 2026-12-28 (also found in Spaghetti CDP): pattern fields, tables,
stereo results from 8-channel ones, and the older-CDP message."""
import time
from pathlib import Path

import app
import helpers_s05_11 as w
import helpers_s12_13 as p
import helpers_s14b as h
from fixtures import FIX, make_all
from harness import Partial, check, eq
from wd import Session, make_profile

PROFILE = "s17c"
F = {}
NEW = "New CDP process with "
OLD_CDP = Path.home() / "cdp-backup-2026-12-28"
OLD = "With an older CDP folder set"


def setup(s):
    F.update(make_all())


def open_voice(s):
    app.open_file(s, F["voice"])


def shot(s, name):
    s.shot(name)


def field(s):
    return s.js(
        "return document.querySelector('.panel .text-presets').closest('.prm').querySelector('input')")


@check("17", NEW + "a pattern", timeout=120)
def pattern_field(s):
    open_voice(s)
    p.open_process(s, "Waveset Shuffle", "Waveset Shuffle")
    shot(s, "new_shuffle")
    labels = s.js("return [...document.querySelectorAll('.panel .text-presets button')].map(b=>b.innerText.trim())")
    eq(labels, ["abcd-dcba", "abcd-badc", "abcd-aacc", "abc-cab", "ab-abab", "abcd-abca"], "presets")
    s.js("return [...document.querySelectorAll('.panel .text-presets button')].find(b=>b.innerText.trim()==='abc-cab')").click()
    time.sleep(0.3)
    eq(s.js("return arguments[0].value", field(s)), "abc-cab", "field after a click on a preset")
    eq(s.text(".panel .text-presets button.on"), "abc-cab", "marked preset")
    f = field(s)
    f.click(count=3)
    s.type("abcd-xyz")
    s.key("enter")
    s.wait(lambda: "Write the pattern as letters, a dash, letters, for example abcd-dcba." in s.js("return document.body.innerText"),
           30, "no message for a wrong pattern")
    shot(s, "new_shuffle_wrong")
    # The notice lies over the Apply button, which the next test needs.
    while (b := s.by_text("Dismiss", "button", exact=True)):
        b.click()
        time.sleep(0.4)
    s.js("document.activeElement.blur()")  # Ctrl+K belongs to the text field while it has focus


@check("17", NEW + "8 speakers", timeout=150)
def folds(s):
    open_voice(s)
    p.open_process(s, "Granulate in a Circle", "Granulate in a Circle")
    shot(s, "new_wrappage")
    h.apply_btn(s).click()
    s.wait(lambda: w.channels(s) == 2, 60, "the result is not stereo")
    shot(s, "new_wrappage_result")


@check("17", NEW + "a table", timeout=120)
def table(s):
    open_voice(s)
    p.open_process(s, "Filter Bank (Your Notes)", "Filter Bank (Your Notes)")
    shot(s, "new_table")
    assert s.exists(".panel table, .panel .table-editor"), "no table in the panel"


@check("17", "New CDP process in the node window", timeout=120)
def node_window(s):
    open_voice(s)
    app.node_window(s)
    try:
        n = p.nw_search_drag(s, "Waveset Shuffle", "Waveset Shuffle — distort", p.canvas_pt(s, 0.35, 0.5))
        app.head(s, n["id"]).click()
        time.sleep(0.6)
        shot(s, "new_node")
        s.wait(lambda: s.exists(".nw-node .text-presets"), 5, "no preset buttons on the node")
        s.js("return [...document.querySelectorAll('.nw-node .text-presets button')].find(b=>b.innerText.trim()==='abc-cab')").click()
        time.sleep(0.4)
        shot(s, "new_node")
        node = [x for x in app.patch_json(s, "ncdp")["nodes"] if x["id"] == n["id"]][0]
        assert "abc-cab" in str(node), f"the pattern is not in the patch: {node}"
    finally:
        s.switch_main()


@check("17", OLD, timeout=120)
def older_cdp(_s):
    # A folder with the usual programs but without distwarp is an older CDP.
    if not OLD_CDP.is_dir():
        raise Partial("no older CDP folder here")
    prof = make_profile("s17old", False)
    toml = next((prof / "config").rglob("*.toml"))
    toml.write_text(toml.read_text().replace(str(Path.home() / "cdp"), str(OLD_CDP)))
    s = Session("s17old", keep_profile=True)
    try:
        open_voice(s)
        p.open_process(s, "Iterate Through Filters", "Iterate Through Filters")
        h.apply_btn(s).click()
        s.wait(lambda: "This process needs a newer CDP. Update shinui to get it." in s.js("return document.body.innerText"),
               60, "no message about the older CDP")
        shot(s, "new_old_cdp")
        # A program that an older CDP lacks altogether.
        p.open_process(s, "Progressive Warp (By Waveset)", "Progressive Warp (By Waveset)")
        h.apply_btn(s).click()
        s.wait(lambda: "This process needs a newer CDP. Update shinui to get it." in (s.text(".panel") or ""),
               60, "no message for a missing program")
        shot(s, "new_old_cdp2")
    finally:
        s.close()
