"""15. Node window: right-click menus, ports and utility chips (2026-12-15)."""
import time

import app
from harness import Partial, check, eq, has

SUB = "Right-click menus"
PROFILE = "s15"
MANUAL = {("15", "The hands-on review of the node window"): "a review with you, not a check"}


def fresh_window(s):
    """The node window, opened once per session; each test starts from a new empty patch."""
    hs = [h for h in s.handles() if h != s.main]
    if hs:
        s.switch(hs[0])
    else:
        app.node_window(s)
    s.clear_answers()
    s.answer("Don't save")
    s.by_text("New", ".nw-top .nw-btn", exact=True).click()
    time.sleep(0.4)
    s.clear_answers()
    s.key("esc")


def rclick_node(s, nid):
    app.head(s, nid).rclick()
    time.sleep(0.2)
    return app.open_menu_items(s)


def setup(s):
    # A file first: a node window opened with no file open never picks up the active file
    # (found 2026-12-15), and Create envelope renders.
    import fixtures
    s.switch_main()
    # Noise too, for error_in_sidebar: a node window doesn't learn about files opened after it.
    if not (fixtures.FIX / "noise.wav").exists():
        fixtures.make_all(clean=False)
    app.open_file(s, fixtures.FIX / "noise.wav")
    app.open_file(s, fixtures.write_wav(fixtures.FIX / "ce-src.wav", fixtures.tone(2, 330, 1)))
    fresh_window(s)


@check("15", "Right-click a process node", SUB)
def process_menu(s):
    fresh_window(s)
    m = app.add_chip(s, "Mixer")
    items = rclick_node(s, m["id"])
    eq([i["label"] for i in items], ["Edit all…", "Help", "Bypass", "Listen here", "Duplicate", "Disconnect all", "Delete node", "Delete and patch through"], "labels")
    keys = {i["label"]: i["keys"] for i in items}
    eq(keys["Help"], "F1", "Help key")
    eq(keys["Bypass"], "B", "Bypass key")
    eq(keys["Duplicate"], "Ctrl+D", "Duplicate key")
    eq(keys["Delete node"], "Del", "Delete key")
    dn = [i for i in items if i["label"] == "Delete node"][0]
    assert dn["danger"] and dn["color"] == "rgb(243, 139, 168)", f"Delete node not red: {dn}"
    s.key("esc")


@check("15", "Right-click an Input / Output / Envelope node", SUB)
def other_menus(s):
    fresh_window(s)
    ns = {n["title"]: n["id"] for n in app.nodes(s)}
    env = app.add_chip(s, "Envelope", 0, 200)
    for title, nid in (("Input", ns["Input"]), ("Output", ns["Output"]), ("Envelope", env["id"])):
        labels = [i["label"] for i in rclick_node(s, nid)]
        s.key("esc")
        for bad in ("Edit all…", "Help", "Bypass"):
            assert bad not in labels, f"{title} menu has {bad}: {labels}"
        if title == "Envelope":
            assert "Listen here" not in labels, f"Envelope menu has Listen here: {labels}"
        for good in ("Duplicate", "Disconnect all", "Delete node"):
            assert good in labels, f"{title} menu lacks {good}: {labels}"
    # Input sounds, so it offers Listen here
    has([i["label"] for i in rclick_node(s, ns["Input"])], "Listen here", "Input menu")
    s.key("esc")


@check("15", "Right-click a node outside the selection", SUB)
def selection_rules(s):
    fresh_window(s)
    a = app.add_chip(s, "Mixer", -300, 0)
    b = app.add_chip(s, "Crossfade", 200, 0)
    ns = {n["title"]: n["id"] for n in app.nodes(s)}
    # select a only, then right-click b (outside) → b alone is selected
    app.head(s, a["id"]).click()
    rclick_node(s, b["id"])
    sel = [n["id"] for n in app.nodes(s) if n["sel"]]
    eq(sel, [b["id"]], "selection after right-click outside it")
    s.key("esc")
    # select both (shift-click), right-click a → Bypass acts on both
    app.head(s, a["id"]).click()
    app.head(s, b["id"]).click(mods="shift")
    rclick_node(s, a["id"])
    eq(sorted(n["id"] for n in app.nodes(s) if n["sel"]), sorted([a["id"], b["id"]]), "selection kept")
    app.click_menu_label(s, "Bypass")
    byp = {n["id"]: n["bypass"] for n in app.nodes(s)}
    assert byp[a["id"]] and byp[b["id"]], f"Bypass didn't act on both: {byp}"
    # Duplicate on both
    n0 = len(app.nodes(s))
    rclick_node(s, b["id"])
    app.click_menu_label(s, "Duplicate")
    eq(len(app.nodes(s)), n0 + 2, "node count after Duplicate of 2")
    # Delete node on the (new) selection of two copies
    sel = [n["id"] for n in app.nodes(s) if n["sel"]]
    eq(len(sel), 2, "copies selected")
    # copies are drawn under their originals: right-click the strip that shows past the original
    w = app.head(s, sel[0]).rect["width"]
    app.head(s, sel[0]).rclick(dx=int(w / 2 - 12))
    time.sleep(0.2)
    eq(sorted(n["id"] for n in app.nodes(s) if n["sel"]), sorted(sel), "copies still selected after right-click")
    app.click_menu_label(s, "Delete node")
    eq(len(app.nodes(s)), n0, "node count after Delete node on 2")
    assert ns["Input"] in [n["id"] for n in app.nodes(s)]


@check("15", "Bypass and Listen here show a tick", SUB)
def ticks(s):
    fresh_window(s)
    m = app.add_chip(s, "Mixer")
    it = {i["label"]: i for i in rclick_node(s, m["id"])}
    assert not it["Bypass"]["checked"] and not it["Listen here"]["checked"], "ticked before"
    app.click_menu_label(s, "Bypass")
    it = {i["label"]: i for i in rclick_node(s, m["id"])}
    assert it["Bypass"]["checked"], "Bypass not ticked after turning on"
    app.click_menu_label(s, "Listen here")
    it = {i["label"]: i for i in rclick_node(s, m["id"])}
    assert it["Listen here"]["checked"], "Listen here not ticked after turning on"
    s.key("esc")


@check("15", "Help → a panel beside the node", SUB)
def help_panel(s):
    fresh_window(s)
    m = app.add_chip(s, "Mixer")
    rclick_node(s, m["id"])
    app.click_menu_label(s, "Help")
    s.wait(lambda: s.exists(".nw-help"), 3, "no Help panel")
    desc = s.text(".nw-help .nw-help-desc")
    assert desc and len(desc) > 10, f"description: {desc!r}"
    names = s.texts(".nw-help .nw-help-name")
    texts = s.texts(".nw-help .nw-help-text")
    assert len(names) >= 4 and len(texts) >= 4, f"settings: {names} / {texts}"
    has(names, "Branch A gain", "settings listed")
    # beside the node
    hr = s.find(".nw-help").rect
    nr = app.node_el(s, m["id"]).rect
    cv = s.find(".nw-canvas").rect
    right = hr["x"] >= nr["x"] + nr["width"] - 5 or hr["x"] + hr["width"] >= cv["x"] + cv["width"] - 12  # kept inside the view
    assert abs(hr["y"] - nr["y"]) < 200 and (right or hr["x"] + hr["width"] <= nr["x"] + 5), f"not beside: help {hr} node {nr}"
    # drag the title bar
    head = s.find(".nw-help .nw-editall-head")
    r0 = head.rect
    s.drag((r0["x"] + 30, r0["y"] + r0["height"] / 2), (r0["x"] + 30 - 120, r0["y"] + r0["height"] / 2 + 60))
    r1 = s.find(".nw-help").rect
    assert abs((r1["x"] - hr["x"]) + 120) < 6 and abs((r1["y"] - hr["y"]) - 60) < 6, f"drag moved it by {r1['x']-hr['x']},{r1['y']-hr['y']}"
    s.find(".nw-help .nw-x").click()
    s.wait(lambda: not s.exists(".nw-help"), 2, "× didn't close Help")
    rclick_node(s, m["id"])
    app.click_menu_label(s, "Help")
    s.wait(lambda: s.exists(".nw-help"), 3, "no Help panel the second time")
    s.key("esc")
    s.wait(lambda: not s.exists(".nw-help"), 2, "Esc didn't close Help")


@check("15", "F1 with one process node selected", SUB)
def f1(s):
    fresh_window(s)
    m = app.add_chip(s, "Mixer")
    app.head(s, m["id"]).click()
    s.key("f1")
    s.wait(lambda: s.exists(".nw-help"), 3, "F1 opened no Help")
    s.key("esc")


@check("15", "Duplicate → copies 40 px down-right", SUB)
def duplicate(s):
    fresh_window(s)
    m = app.add_chip(s, "Mixer")
    env = app.add_chip(s, "Envelope")
    # Envelope node drives Branch A gain (param 2)
    app.wire(s, env["id"], f'.nw-env-port[data-env-node="{m["id"]}"][data-env-param="2"]')
    # Branch B gain (param 4) gets its own curve
    s.find(f'.nw-env-port[data-env-node="{m["id"]}"][data-env-param="4"]').rclick()
    app.click_menu_label(s, "Draw its own curve")
    s.key("esc")
    j0 = app.patch_json(s, "dup0")
    nmix = [n for n in j0["nodes"] if n["id"] == m["id"]][0]
    assert "EnvelopeRef" in nmix["kind"]["values"][2], f"envelope not cabled: {nmix['kind']['values'][2]}"
    assert "EnvelopeRef" in nmix["kind"]["values"][4], f"own curve not set: {nmix['kind']['values'][4]}"
    # select the Input and the Mixer, wire Input → Mixer, then duplicate those two only
    ns = {n["title"]: n["id"] for n in app.nodes(s)}
    app.wire(s, ns["Input"], f'.nw-node[data-id="{m["id"]}"] .nw-port.in[data-inlet="0"]')
    app.head(s, ns["Input"]).click()
    app.head(s, m["id"]).click(mods="shift")
    j1 = app.patch_json(s, "dup1")
    s.key("ctrl+d")
    time.sleep(0.4)
    j2 = app.patch_json(s, "dup2")
    new = [n for n in j2["nodes"] if n["id"] not in {x["id"] for x in j1["nodes"]}]
    eq(len(new), 2, "copies")
    old = {n["id"]: n for n in j1["nodes"]}
    by_kind = {n["kind"]["type"] + n["kind"].get("key", ""): n for n in new}
    cin, cmix = by_kind["input"], by_kind["processnative_mixer"]
    for c, o in ((cin, old[ns["Input"]]), (cmix, old[m["id"]])):
        eq([c["pos"][0] - o["pos"][0], c["pos"][1] - o["pos"][1]], [40, 40], "offset")
    # the cable among them was copied
    assert any(e["from"] == cin["id"] and e["to"] == cmix["id"] for e in j2["edges"]), "cable between copies missing"
    # own curve copied with its own name; envelope-driven setting back to a number
    v = cmix["kind"]["values"]
    assert "EnvelopeRef" in v[4] and v[4]["EnvelopeRef"]["name"] != nmix["kind"]["values"][4]["EnvelopeRef"]["name"], f"own curve: {v[4]}"
    names = [e["name"] for e in j2["envelopes"]["envelopes"]]
    has(names, v[4]["EnvelopeRef"]["name"], "copied own curve stored")
    assert "Number" in v[2], f"setting driven by the uncopied Envelope node should be a value again: {v[2]}"
    s.key("ctrl+z")
    time.sleep(0.3)
    j3 = app.patch_json(s, "dup3")
    eq(len(j3["nodes"]), len(j1["nodes"]), "nodes after one Ctrl+Z")
    eq(len(j3["edges"]), len(j1["edges"]), "edges after one Ctrl+Z")


@check("15", "Disconnect all → every cable", SUB)
def disconnect_all(s):
    fresh_window(s)
    m = app.add_chip(s, "Mixer")
    ns = {n["title"]: n["id"] for n in app.nodes(s)}
    it = {i["label"]: i for i in rclick_node(s, m["id"])}
    assert not it["Disconnect all"]["enabled"], "Disconnect all enabled with no cables"
    s.key("esc")
    env = app.add_chip(s, "Envelope")
    app.wire(s, ns["Input"], f'.nw-node[data-id="{m["id"]}"] .nw-port.in[data-inlet="0"]')
    app.wire(s, m["id"], f'.nw-node[data-id="{ns["Output"]}"] .nw-port.in[data-inlet="0"]')
    app.wire(s, env["id"], f'.nw-env-port[data-env-node="{m["id"]}"][data-env-param="2"]')
    j0 = app.patch_json(s, "dc0")
    mine = [e for e in j0["edges"] if m["id"] in (e["from"], e["to"])]
    eq(len(mine), 3, "cables on the Mixer before")
    ref = [n for n in j0["nodes"] if n["id"] == m["id"]][0]["kind"]["values"][2]["EnvelopeRef"]
    rclick_node(s, m["id"])
    app.click_menu_label(s, "Disconnect all")
    j1 = app.patch_json(s, "dc1")
    eq([e for e in j1["edges"] if m["id"] in (e["from"], e["to"])], [], "cables on the Mixer after")
    v = [n for n in j1["nodes"] if n["id"] == m["id"]][0]["kind"]["values"][2]
    eq(v, {"Number": ref.get("restore", -6)}, "setting keeps its value")


@check("15", "Right-click a setting's envelope inlet", SUB)
def env_menu(s):
    fresh_window(s)
    m = app.add_chip(s, "Mixer")
    s.find(f'.nw-env-port[data-env-node="{m["id"]}"][data-env-param="2"]').rclick()
    time.sleep(0.2)
    eq([i["label"] for i in app.open_menu_items(s)], ["Create envelope", "Draw its own curve", "Disconnect"], "labels")
    s.key("esc")


def _render_audio(s, src, name):
    """Renders with `src` the active file (a render opens its result, which "Active file" Inputs
    would follow), saves the result it opened as fixtures/<name>.wav; returns its sample data."""
    import hashlib
    import fixtures
    import helpers_s01_04 as h4
    s.switch_main()
    row = s.js("return [...document.querySelectorAll('aside.files .files-list .file-title')].find(e=>e.innerText.trim()===arguments[0])||null", src.name)
    if row is None:
        app.open_file(s, src)
    else:
        row.click()
        time.sleep(0.5)
    n0 = len(s.texts("aside.files .files-list .file-title"))
    s.switch([x for x in s.handles() if x != s.main][0])
    s.by_text("Render", ".nw-top .nw-render").click()
    time.sleep(1.5)
    s.wait(lambda: not s.exists(".nw-progress:not(.idle)") and not s.js(
        "return [...document.querySelectorAll('.nw-top button')].some(b=>b.innerText.trim()==='Stop'&&!b.disabled)"),
        150, "render didn't finish")
    time.sleep(1)
    s.switch_main()
    s.wait(lambda: len(s.texts("aside.files .files-list .file-title")) > n0, 60, "the render opened no file")
    target = fixtures.FIX / f"{name}.wav"
    target.unlink(missing_ok=True)
    app.focus_wave(s)
    s.answer(str(target))
    s.key("ctrl+shift+s")
    h4.modal(s, "Save As")
    h4.modal_button(s, "Save", "Save As").click()
    s.wait(lambda: target.exists() and target.stat().st_size > 44, 10, "the render was not saved")
    time.sleep(0.5)
    s.clear_answers()
    s.switch([x for x in s.handles() if x != s.main][0])
    data = target.read_bytes()
    return hashlib.sha1(data[data.find(b"data"):]).hexdigest()


@check("15", "Create envelope → an Envelope node left of the node", SUB, timeout=300)
def create_envelope(s):
    import fixtures
    src = fixtures.FIX / "ce-src.wav"
    fresh_window(s)
    m = app.add_chip(s, "Mixer")
    ns = {n["title"]: n["id"] for n in app.nodes(s)}
    app.wire(s, ns["Input"], f'.nw-node[data-id="{m["id"]}"] .nw-port.in[data-inlet="0"]')
    app.wire(s, ns["Input"], f'.nw-node[data-id="{m["id"]}"] .nw-port.in[data-inlet="1"]')
    app.wire(s, m["id"], f'.nw-node[data-id="{ns["Output"]}"] .nw-port.in[data-inlet="0"]')
    before = _render_audio(s, src, "ce-before")
    j0 = app.patch_json(s, "ce0")
    mix0 = [n for n in j0["nodes"] if n["id"] == m["id"]][0]
    for param in (2, 4):
        s.find(f'.nw-env-port[data-env-node="{m["id"]}"][data-env-param="{param}"]').rclick()
        app.click_menu_label(s, "Create envelope")
    j = app.patch_json(s, "ce1")
    envs = [n for n in j["nodes"] if n["kind"]["type"] == "envelope"]
    eq(len(envs), 2, "envelope nodes")
    e1, e2 = envs
    for e, param in ((e1, 2), (e2, 4)):
        assert e["pos"][0] < mix0["pos"][0], f"not left of the node: {e['pos']} vs {mix0['pos']}"
        assert any(x["from"] == e["id"] and x["to"] == m["id"] and x.get("param") == param for x in j["edges"]), f"not cabled into param {param}"
        lo, hi = -60.0, 12.0
        ref = [n for n in j["nodes"] if n["id"] == m["id"]][0]["kind"]["values"][param]["EnvelopeRef"]
        lo, hi = ref["min"], ref["max"]
        pts = e["kind"]["points"]
        want = (-6 - lo) / (hi - lo)
        ys = {round(p[1], 6) for p in pts}
        eq(ys, {round(want, 6)}, f"flat at the value (param {param})")
    assert e2["pos"][1] > e1["pos"][1], f"second not below the first: {e1['pos']} {e2['pos']}"
    eq(_render_audio(s, src, "ce-after"), before, "the render after Create envelope (audio)")
    s.key("ctrl+z")
    time.sleep(0.3)
    j2 = app.patch_json(s, "ce2")
    eq(len([n for n in j2["nodes"] if n["kind"]["type"] == "envelope"]), 1, "envelope nodes after one Ctrl+Z")


@check("15", "Draw its own curve → the larger curve editor", SUB)
def own_curve(s):
    fresh_window(s)
    m = app.add_chip(s, "Mixer")
    s.find(f'.nw-env-port[data-env-node="{m["id"]}"][data-env-param="2"]').rclick()
    app.click_menu_label(s, "Draw its own curve")
    s.wait(lambda: s.exists(".nw-curve-panel"), 3, "no curve editor")
    s.key("esc")


@check("15", "The larger curve editor after dragging a point", SUB)
def curve_panel_after_drag(s):
    """Dragging a point used to leave a dead panel: × threw "Stale read from <Show>" (2026-12-22)."""
    fresh_window(s)
    m = app.add_chip(s, "Mixer")
    port = f'.nw-env-port[data-env-node="{m["id"]}"][data-env-param="2"]'
    for how in ("x", "esc"):
        s.find(port).rclick()
        app.click_menu_label(s, "Draw its own curve")
        s.wait(lambda: s.exists(".nw-curve-panel"), 3, "no curve editor")
        r = s.find(".nw-curve-panel svg.curve-editor").rect
        s.click_at(r["x"] + 200, r["y"] + 100)
        time.sleep(0.2)
        s.drag((r["x"] + 200, r["y"] + 100), (r["x"] + 260, r["y"] + 180))
        time.sleep(0.2)
        before = s.find(".nw-curve-panel").rect
        t = s.find(".nw-curve-panel .nw-editall-head span").rect
        s.drag((t["x"] + 40, t["y"] + 8), (t["x"] + 90, t["y"] + 48))
        time.sleep(0.3)
        after = s.find(".nw-curve-panel").rect
        assert abs(after["x"] - before["x"] - 50) < 3 and abs(after["y"] - before["y"] - 40) < 3, f"panel did not move: {before} -> {after}"
        if how == "x":
            s.find(".nw-curve-panel .nw-x").click()
        else:
            s.key("esc")
        s.wait(lambda: not s.exists(".nw-curve-panel"), 3, f"panel still open after {how}")


@check("15", "Disconnect → the cable or own curve goes", SUB)
def disconnect_one(s):
    fresh_window(s)
    m = app.add_chip(s, "Mixer")
    port = f'.nw-env-port[data-env-node="{m["id"]}"][data-env-param="2"]'
    s.find(port).rclick()
    it = {i["label"]: i for i in app.open_menu_items(s)}
    assert not it["Disconnect"]["enabled"], "Disconnect enabled with nothing driving"
    s.key("esc")
    env = app.add_chip(s, "Envelope")
    app.wire(s, env["id"], port)
    s.find(port).rclick()
    app.click_menu_label(s, "Disconnect")
    j = app.patch_json(s, "d1")
    assert not any(e["to"] == m["id"] and e.get("param") == 2 for e in j["edges"]), "cable still there"
    eq([n for n in j["nodes"] if n["id"] == m["id"]][0]["kind"]["values"][2], {"Number": -6}, "value after cable Disconnect")
    s.find(port).rclick()
    app.click_menu_label(s, "Draw its own curve")
    s.key("esc")
    s.find(port).rclick()
    app.click_menu_label(s, "Disconnect")
    j = app.patch_json(s, "d2")
    eq([n for n in j["nodes"] if n["id"] == m["id"]][0]["kind"]["values"][2], {"Number": -6}, "value after own-curve Disconnect")


@check("15", "Right-click a picture outlet → Add picture node", SUB)
def add_picture_node(s):
    import helpers_s12_13 as h12
    fresh_window(s)
    p = h12.nw_search_drag(s, "Bayesian Drone Weaver", "Bayesian Drone Weaver", h12.canvas_pt(s, 0.35, 0.5))
    port = f'.nw-node[data-id="{p["id"]}"] .nw-port.out[title="Picture"]'
    for n in (1, 2):
        s.find(port).rclick()
        time.sleep(0.2)
        eq([i["label"] for i in app.open_menu_items(s)], ["Add picture node"], "labels")
        app.click_menu_label(s, "Add picture node")
        time.sleep(0.4)
        j = app.patch_json(s, f"apn{n}")
        pics = [x for x in j["nodes"] if x["kind"]["type"] == "picture"]
        eq(len(pics), n, "Picture nodes")
        src = [x for x in j["nodes"] if x["id"] == p["id"]][0]
        assert pics[-1]["pos"][0] > src["pos"][0], f"not right of the node: {pics[-1]['pos']} vs {src['pos']}"
        eq(sorted(e["to"] for e in j["edges"] if e.get("pic") and e["from"] == p["id"]), sorted(x["id"] for x in pics), "picture cables")
    s.key("ctrl+z")
    time.sleep(0.4)
    eq(len([n for n in app.nodes(s) if n["title"] == "Picture"]), 1, "Picture nodes after one Ctrl+Z")


@check("15", "Dynamic Distortion with a Picture node, rendered", SUB, timeout=300)
def picture_shows(s):
    import helpers_s12_13 as h12
    fresh_window(s)
    p = h12.nw_search_drag(s, "Dynamic Distortion", "Dynamic Distortion", h12.canvas_pt(s, 0.35, 0.5))
    ns = {n["title"]: n["id"] for n in app.nodes(s)}
    app.wire(s, ns["Input"], f'.nw-node[data-id="{p["id"]}"] .nw-port.in[data-inlet="0"]')
    time.sleep(0.6)
    s.find(f'.nw-node[data-id="{p["id"]}"] .nw-port.out[title="Picture"]').rclick()
    time.sleep(0.2)
    app.click_menu_label(s, "Add picture node")
    time.sleep(0.5)
    app.head(s, p["id"]).click()
    time.sleep(0.4)
    s.by_text("Re-render this node", "button").click()
    # A broken image shows its alt text (the node's name) and has no size: the bug of 2026-12-17.
    img = lambda: s.js("const i=document.querySelector('.nw-picture img');return i&&i.complete&&i.naturalWidth>0?[i.naturalWidth,i.naturalHeight]:null")
    w, h = s.wait(img, 240, "the Picture node shows no picture")
    assert w > 500 and h > 500, f"picture only {w}x{h}"


@check("15", "Bayesian Drone Weaver with Folder empty, rendered", SUB, timeout=120)
def empty_folder_refused(s):
    import helpers_s12_13 as h12
    fresh_window(s)
    p = h12.nw_search_drag(s, "Bayesian Drone Weaver", "Bayesian Drone Weaver", h12.canvas_pt(s, 0.35, 0.5))
    # It reads no Sound, so it has no inlet (2026-12-17).
    eq(len(s.find_all(f'.nw-node[data-id="{p["id"]}"] .nw-port.in')), 0, "inlets")
    app.head(s, p["id"]).click()
    time.sleep(0.4)
    s.by_text("Re-render this node", "button").click()
    box = s.wait(lambda: s.js("const e=document.querySelector('.nw-inspector .nw-error');return e&&e.innerText"), 60, "no error box")
    assert "Choose a folder for Folder." in box, box
    assert "killed" not in box, box


@check("15", "Right-click Output's inlet → Add mixer", SUB)
def add_mixer(s):
    fresh_window(s)
    ns = {n["title"]: n["id"] for n in app.nodes(s)}
    s.find(f'.nw-node[data-id="{ns["Output"]}"] .nw-port.in[data-inlet="0"]').rclick()
    time.sleep(0.2)
    eq([i["label"] for i in app.open_menu_items(s)], ["Add mixer"], "labels")
    app.click_menu_label(s, "Add mixer")
    time.sleep(0.6)
    j = app.patch_json(s, "amx")
    mx = [x for x in j["nodes"] if x["kind"]["type"] == "process" and x["kind"]["key"] == "native_mixer"]
    eq(len(mx), 1, "Mixer nodes")
    m = mx[0]
    out = [x for x in j["nodes"] if x["id"] == ns["Output"]][0]
    assert m["pos"][0] < out["pos"][0], f"not left of Output: {m['pos']} vs {out['pos']}"
    audio = sorted((e["from"], e["to"], e["inlet"]) for e in j["edges"] if e.get("param") is None and not e.get("pic"))
    eq(audio, sorted([(ns["Input"], m["id"], 0), (m["id"], ns["Output"], 0)]), "cables")
    s.key("ctrl+z")
    time.sleep(0.4)
    eq([n["title"] for n in app.nodes(s) if n["id"] == m["id"]], [], "Mixer after one Ctrl+Z")
    eq(app.cables(s), 1, "cables after one Ctrl+Z")


@check("15", "Cable two sources into a Mixer", SUB)
def mixer_three_legs(s):
    # Found 2026-12-16: the rows kept the value list from before the Mixer grew an inlet.
    fresh_window(s)
    ns = {n["title"]: n["id"] for n in app.nodes(s)}
    m = app.add_chip(s, "Mixer")
    for i in (0, 1):
        app.wire(s, ns["Input"], f'.nw-node[data-id="{m["id"]}"] .nw-port.in[data-inlet="{i}"]')
        time.sleep(0.6)
    bars = lambda: s.js("""return [...document.querySelectorAll('.nw-node[data-id="'+arguments[0]+'"] .bar-field')]
        .filter(b=>/gain/i.test(b.getAttribute('aria-label'))).map(b=>{const r=b.getBoundingClientRect();
        return {label:b.getAttribute('aria-label'),val:+b.getAttribute('aria-valuenow'),x:r.left+r.width/2,y:r.top+r.height/2}})""", m["id"])
    before = bars()
    eq([b["label"] for b in before], ["Branch A gain", "Branch B gain", "Branch C gain"], "gain rows")
    for b in before:
        s.drag((b["x"], b["y"]), (b["x"] + 40, b["y"]))
        time.sleep(0.3)
    after = bars()
    for b0, b1 in zip(before, after):
        assert b1["val"] > b0["val"], f"{b0['label']} shows {b1['val']} after a drag right (was {b0['val']})"
    j = app.patch_json(s, "mx3")
    vals = [x for x in j["nodes"] if x["id"] == m["id"]][0]["kind"]["values"]
    eq([vals[2 + 2 * k]["Number"] for k in range(3)], [b["val"] for b in after], "saved gains match the rows")


DROP = "Drop a palette node on a port"
PT = "Delete and patch through"
AR = "Arrange"
CD = "Drag a canvas node onto a port"
RT = "Cable routing"
SL = "Status line"
OL = "Output length"


def _audio_edges(j):
    return sorted((e["from"], e["to"], e["inlet"]) for e in j["edges"] if e.get("param") is None and not e.get("pic"))


def _chip_to(s, label, css):
    before = {n["id"] for n in app.nodes(s)}
    s.xdrag(s.by_text(label, ".nw-chip", exact=True), s.find(css))
    return s.wait(lambda: [n for n in app.nodes(s) if n["id"] not in before] or None, 5, f"{label} drop added nothing")


@check("15", "Drag a node from the toolbar or the sidebar onto an outlet", DROP)
def drop_on_outlet(s):
    fresh_window(s)
    ns = {n["title"]: n["id"] for n in app.nodes(s)}
    new = _chip_to(s, "Mixer", f'.nw-node[data-id="{ns["Input"]}"] .nw-port.out')
    eq(len(new), 1, "new nodes")
    m = new[0]
    j = app.patch_json(s, "dro")
    # A cabled outlet: the new node goes in between (decided 2026-12-21).
    eq(_audio_edges(j), sorted([(ns["Input"], m["id"], 0), (m["id"], ns["Output"], 0)]), "cables")
    pos = {n["id"]: n["pos"] for n in j["nodes"]}
    assert pos[m["id"]][0] > pos[ns["Input"]][0], f"not right of Input: {pos}"


@check("15", "Drag a node onto an inlet it fits", DROP)
def drop_on_inlet(s):
    fresh_window(s)
    ns = {n["title"]: n["id"] for n in app.nodes(s)}
    m = _chip_to(s, "Mixer", f'.nw-node[data-id="{ns["Output"]}"] .nw-port.in[data-inlet="0"]')[0]
    j = app.patch_json(s, "dri")
    eq(_audio_edges(j), sorted([(ns["Input"], m["id"], 0), (m["id"], ns["Output"], 0)]), "cables")
    pos = {n["id"]: n["pos"] for n in j["nodes"]}
    assert pos[m["id"]][0] < pos[ns["Output"]][0], f"not left of Output: {pos}"
    s.key("ctrl+z")
    time.sleep(0.4)
    eq(sorted(n["title"] for n in app.nodes(s)), ["Input", "Output"], "nodes after one Ctrl+Z")
    eq(app.cables(s), 1, "cables after one Ctrl+Z")


@check("15", "Shift+Del on a node between two others", PT)
def patch_through_chain(s):
    fresh_window(s)
    ns = {n["title"]: n["id"] for n in app.nodes(s)}
    m = _chip_to(s, "Mixer", f'.nw-node[data-id="{ns["Output"]}"] .nw-port.in[data-inlet="0"]')[0]
    app.head(s, m["id"]).click()
    time.sleep(0.2)
    s.key("shift+delete")
    time.sleep(0.5)
    j = app.patch_json(s, "pt1")
    eq(sorted(n["id"] for n in j["nodes"]), sorted([ns["Input"], ns["Output"]]), "nodes")
    eq(_audio_edges(j), [(ns["Input"], ns["Output"], 0)], "cables")
    s.key("ctrl+z")
    time.sleep(0.4)
    eq(len(app.nodes(s)), 3, "nodes after one Ctrl+Z")


@check("15", "Right-click a node → Delete and patch through", PT)
def patch_through_menu(s):
    fresh_window(s)
    ns = {n["title"]: n["id"] for n in app.nodes(s)}
    a = _chip_to(s, "Analyse", f'.nw-node[data-id="{ns["Output"]}"] .nw-port.in[data-inlet="0"]')
    j = app.patch_json(s, "pt2a")
    an = [n["id"] for n in j["nodes"] if n["kind"]["type"] == "analyse"][0]
    rs = [n["id"] for n in j["nodes"] if n["kind"]["type"] == "resynthesise"][0]
    app.head(s, an).rclick()
    time.sleep(0.2)
    labels = [i["label"] for i in app.open_menu_items(s)]
    assert "Delete and patch through" in labels, labels
    app.click_menu_label(s, "Delete and patch through")
    time.sleep(0.5)
    j = app.patch_json(s, "pt2b")
    # Input (audio) → Resynthesise (spectral): an Analyse goes back in between, silently.
    kinds = {n["id"]: n["kind"]["type"] for n in j["nodes"]}
    assert an not in kinds, "the Analyse was not deleted"
    conv = [i for i, k in kinds.items() if k == "analyse"]
    eq(len(conv), 1, "conversion nodes")
    eq(_audio_edges(j), sorted([(ns["Input"], conv[0], 0), (conv[0], rs, 0), (rs, ns["Output"], 0)]), "cables")


@check("15", "Right-click the empty canvas → Flow left to right", AR)
def arrange_flow(s):
    fresh_window(s)
    ns = {n["title"]: n["id"] for n in app.nodes(s)}
    m = _chip_to(s, "Mixer", f'.nw-node[data-id="{ns["Output"]}"] .nw-port.in[data-inlet="0"]')[0]
    app.move_node(s, m["id"], 0, 300)
    app.move_node(s, ns["Output"], -500, 150)
    r = s.js("const r=document.querySelector('.nw-canvas').getBoundingClientRect();return [r.right-40,r.bottom-60]")
    s.click_at(r[0], r[1], button=2)
    time.sleep(0.3)
    eq([i["label"] for i in app.open_menu_items(s)], ["Flow left to right", "Flow top to bottom", "Tidy in place"], "labels")
    app.click_menu_label(s, "Flow left to right")
    time.sleep(0.5)
    pos = {n["id"]: n["pos"] for n in app.patch_json(s, "ar1")["nodes"]}
    assert pos[ns["Input"]][0] < pos[m["id"]][0] < pos[ns["Output"]][0], pos
    eq(pos[m["id"]][0] - pos[ns["Input"]][0], 260 + 60, "column step")
    # The button offers the same; top to bottom puts them in rows.
    s.by_text("Arrange", ".nw-btn", exact=True).click()
    time.sleep(0.3)
    app.click_menu_label(s, "Flow top to bottom")
    time.sleep(0.5)
    pos = {n["id"]: n["pos"] for n in app.patch_json(s, "ar2")["nodes"]}
    assert pos[ns["Input"]][1] < pos[m["id"]][1] < pos[ns["Output"]][1], pos
    s.key("ctrl+z")
    time.sleep(0.4)
    back = {n["id"]: n["pos"] for n in app.patch_json(s, "ar3")["nodes"]}
    assert back[ns["Input"]][0] < back[m["id"]][0] < back[ns["Output"]][0], f"one Ctrl+Z: {back}"


@check("15", "Tidy in place", AR)
def arrange_tidy(s):
    fresh_window(s)
    ns = {n["title"]: n["id"] for n in app.nodes(s)}
    app.move_node(s, ns["Output"], -300, 17)   # on top of Input, a little off its row
    s.by_text("Arrange", ".nw-btn", exact=True).click()
    time.sleep(0.3)
    app.click_menu_label(s, "Tidy in place")
    time.sleep(0.5)
    j = app.patch_json(s, "at")
    rects = s.js("return [...document.querySelectorAll('.nw-node')].map(e=>{const r=e.getBoundingClientRect();return [r.left,r.top,r.right,r.bottom]})")
    a, b = rects
    assert a[2] <= b[0] or b[2] <= a[0] or a[3] <= b[1] or b[3] <= a[1], f"still overlapping: {rects}"
    for n in j["nodes"]:
        assert n["pos"][0] % 20 == 0 and n["pos"][1] % 20 == 0, f"not on the grid: {n['pos']}"


@check("15", "Drop Input on Output's inlet", DROP)
def drop_input_on_output(s):
    fresh_window(s)
    ns = {n["title"]: n["id"] for n in app.nodes(s)}
    i2 = _chip_to(s, "Input", f'.nw-node[data-id="{ns["Output"]}"] .nw-port.in[data-inlet="0"]')[0]
    j = app.patch_json(s, "dio")
    eq(_audio_edges(j), [(i2["id"], ns["Output"], 0)], "cables")
    eq(len(j["nodes"]), 3, "the old Input stays")


@check("15", "Drop Analyse on Output's inlet", DROP)
def drop_conversion(s):
    fresh_window(s)
    ns = {n["title"]: n["id"] for n in app.nodes(s)}
    new = _chip_to(s, "Analyse", f'.nw-node[data-id="{ns["Output"]}"] .nw-port.in[data-inlet="0"]')
    time.sleep(0.4)
    j = app.patch_json(s, "dco")
    kinds = {n["id"]: n["kind"]["type"] for n in j["nodes"]}
    an = [k for k, v in kinds.items() if v == "analyse"]
    rs = [k for k, v in kinds.items() if v == "resynthesise"]
    eq((len(an), len(rs)), (1, 1), "Analyse and Resynthesise nodes")
    eq(_audio_edges(j), sorted([(ns["Input"], an[0], 0), (an[0], rs[0], 0), (rs[0], ns["Output"], 0)]), "cables")
    assert not s.exists(".nw-convert"), "a popup asked"


@check("15", "Drop the Picture chip on a picture outlet", DROP)
def drop_picture_envelope(s):
    import helpers_s12_13 as h12
    fresh_window(s)
    p = h12.nw_search_drag(s, "Bayesian Drone Weaver", "Bayesian Drone Weaver", h12.canvas_pt(s, 0.35, 0.5))
    _chip_to(s, "Picture", f'.nw-node[data-id="{p["id"]}"] .nw-port.out[title="Picture"]')
    j = app.patch_json(s, "dpp")
    kinds = {n["id"]: n["kind"]["type"] for n in j["nodes"]}
    pic = [e for e in j["edges"] if e.get("pic") and e["from"] == p["id"]]
    eq([kinds[e["to"]] for e in pic], ["picture"], "picture cable")
    fresh_window(s)
    m = app.add_chip(s, "Mixer")
    _chip_to(s, "Envelope", f'.nw-env-port[data-env-node="{m["id"]}"][data-env-param="2"]')
    j = app.patch_json(s, "dpe")
    kinds = {n["id"]: n["kind"]["type"] for n in j["nodes"]}
    env = [e for e in j["edges"] if e.get("param") == 2 and e["to"] == m["id"]]
    eq([kinds[e["from"]] for e in env], ["envelope"], "envelope cable")


@check("15", "While dragging, a port the node fits lights up", DROP)
def drop_highlight(s):
    fresh_window(s)
    ns = {n["title"]: n["id"] for n in app.nodes(s)}
    seen = {}
    lit = lambda: s.js("return [...document.querySelectorAll('.drop-ok')].map(e=>e.className)")
    # Mixer over Output's inlet: fits
    s.xdrag(s.by_text("Mixer", ".nw-chip", exact=True), s.find(f'.nw-node[data-id="{ns["Output"]}"] .nw-port.in'), before_drop=lambda: seen.setdefault("fit", lit()))
    s.key("ctrl+z")
    time.sleep(0.3)
    # Picture over Input's audio outlet: doesn't fit
    s.xdrag(s.by_text("Picture", ".nw-chip", exact=True), s.find(f'.nw-node[data-id="{ns["Input"]}"] .nw-port.out'), before_drop=lambda: seen.setdefault("nofit", lit()))
    eq(len(seen["fit"]), 1, f"lit ports over a fitting port {seen['fit']}")
    eq(seen["nofit"], [], "lit ports over a port it doesn't fit")
    eq(s.js("return document.querySelectorAll('.drop-ok').length"), 0, "lit ports after the drop")


@check("15", "Ports and envelope inlets are 16 px dots", SUB)
def ports(s):
    fresh_window(s)
    m = app.add_chip(s, "Mixer")
    ns = {n["title"]: n["id"] for n in app.nodes(s)}
    r = s.js("""const q=s=>document.querySelector(s);
        const sz=e=>[e.offsetWidth,e.offsetHeight];
        const out=q('.nw-node[data-id="%d"] .nw-port.out'), inl=q('.nw-node[data-id="%d"] .nw-port.in'),
              env=q('.nw-env-port[data-env-node="%d"]');
        const hit=(e,dx,dy)=>{const r=e.getBoundingClientRect();const x=r.left+r.width/2+dx,y=r.top+r.height/2+dy;
              const h=document.elementFromPoint(x,y);return !!h&&(h===e||e.contains(h))};
        return {out:sz(out),inl:sz(inl),env:sz(env),
          round:getComputedStyle(out).borderRadius,
          hits:[hit(out,12,0),hit(out,0,12),hit(inl,-12,0),hit(env,-12,0),hit(env,0,12)]};""" % (m["id"], m["id"], m["id"]))
    eq(r["out"], [16, 16], "outlet size")
    eq(r["inl"], [16, 16], "inlet size")
    eq(r["env"], [16, 16], "envelope inlet size")
    assert all(r["hits"]), f"4 px outside the dot doesn't catch the mouse: {r['hits']}"
    # cables meet the dots' centres: the default Input → Output cable
    c = s.js("""const p=document.querySelector('svg.nw-cables path.nw-cable'); const L=p.getTotalLength();
        const a=p.getPointAtLength(0), b=p.getPointAtLength(L); const m=p.getScreenCTM();
        const t=(pt)=>{const q=new DOMPoint(pt.x,pt.y).matrixTransform(m);return [q.x,q.y]};
        const c=(e)=>{const r=e.getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2]};
        return [t(a),t(b),c(document.querySelector('.nw-node[data-id="%d"] .nw-port.out')),
                c(document.querySelector('.nw-node[data-id="%d"] .nw-port.in'))]""" % (ns["Input"], ns["Output"]))
    a, b, po, pi = c
    assert abs(a[0] - po[0]) < 1.5 and abs(a[1] - po[1]) < 1.5, f"cable start {a} vs outlet centre {po}"
    assert abs(b[0] - pi[0]) < 1.5 and abs(b[1] - pi[1]) < 1.5, f"cable end {b} vs inlet centre {pi}"


@check("15", "The toolbar shows Input · Output", SUB)
def chips(s):
    fresh_window(s)
    r = s.js("""const t=document.querySelector('.nw-top'); const kids=[...t.children];
        const save=kids.findIndex(e=>e.innerText.trim()==='Save');
        const chips=[...t.querySelectorAll('.nw-chip')];
        return {labels:chips.map(e=>e.innerText.trim()), titles:chips.map(e=>e.title),
                colors:chips.map(e=>getComputedStyle(e).color), afterSave: kids.indexOf(chips[0])>save && save>=0}""")
    eq(r["labels"], ["Input", "Output", "Analyse", "Resynthesise", "Envelope", "Picture", "Mixer", "Crossfade"], "chips")
    assert r["afterSave"], "chips not after Save"
    assert set(r["titles"]) == {"Drag onto the canvas, or click to add"}, f"tooltips {r['titles']}"
    audio, spectral, env, pic = "rgb(137, 220, 235)", "rgb(250, 179, 135)", "rgb(249, 226, 175)", "rgb(180, 190, 254)"
    eq(r["colors"], [audio, audio, spectral, audio, env, pic, audio, audio], "chip colours")


@check("15", "Click a chip → the node appears in the middle", SUB)
def chip_place(s):
    fresh_window(s)
    cv = s.find(".nw-canvas").rect
    m = app.add_chip(s, "Mixer")
    nr = app.node_el(s, m["id"]).rect
    cx, cy = cv["x"] + cv["width"] / 2, cv["y"] + cv["height"] / 2
    assert abs(nr["x"] + 130 - cx) < 3 and abs(nr["y"] + 20 - cy) < 3, f"node at {nr}, view centre {cx},{cy}"
    before = {n["id"] for n in app.nodes(s)}
    tx, ty = cv["x"] + 200, cv["y"] + 600
    s.xdrag(s.by_text("Crossfade", ".nw-chip", exact=True), (tx, ty))
    new = s.wait(lambda: [n for n in app.nodes(s) if n["id"] not in before] or None, 4, "drag added nothing")[0]
    nr = app.node_el(s, new["id"]).rect
    assert abs(nr["x"] + 130 - tx) < 4 and abs(nr["y"] + 20 - ty) < 4, f"dropped at {tx},{ty}; node at {nr}"


@check("15", "The sidebar still has its Utility group", SUB)
def sidebar_utility(s):
    fresh_window(s)
    g = s.js("return [...document.querySelectorAll('.nw-browser .nw-group')].find(e=>/^utility/i.test(e.innerText.trim()))")
    assert g is not None, "no Utility group"
    if not s.js("return [...document.querySelectorAll('.nw-browser .nw-item')].some(e=>e.innerText.trim()==='Mixer')"):
        g.click()
        time.sleep(0.2)
    items = s.js("return [...document.querySelectorAll('.nw-browser .nw-item')].map(e=>e.innerText.trim())")
    for x in ("Input", "Output", "Envelope", "Mixer"):
        has(items, x, "Utility group rows")


@check("15", "On a narrow window the toolbar wraps", SUB)
def toolbar_wrap(s):
    fresh_window(s)
    s._cmd("POST", "/window/rect", {"width": 900, "height": 800})
    time.sleep(0.6)
    try:
        r = s.js("""const t=document.querySelector('.nw-top'); const tr=t.getBoundingClientRect();
            const cache=[...t.querySelectorAll('*')].filter(e=>e.children.length===0&&/^(Cache|Clear cache)/.test((e.innerText||'').trim()));
            return {h:tr.height, w:innerWidth, cache:cache.map(e=>{const r=e.getBoundingClientRect();return [e.innerText.trim(),r.left,r.right,r.top,r.bottom]})}""")
        assert r["h"] > 60, f"toolbar height {r['h']} (no second line)"
        assert len(r["cache"]) >= 2, f"Cache / Clear cache not found: {r['cache']}"
        for name, l, rr, t, b in r["cache"]:
            assert 0 <= l and rr <= r["w"] and b > 0, f"{name} out of view: {l},{rr} in {r['w']}"
    finally:
        s._cmd("POST", "/window/rect", {"width": 1440, "height": 900})
        time.sleep(0.3)


# --- Seeds, envelope rows and errors (2026-12-15) ---------------------------------------------
SEE = "Seeds, envelope rows and errors"


def _need_render(s) -> int:
    import re
    m = re.search(r"(\d+) need render", s.text(".nw-status-line .nw-count") or "")
    return int(m.group(1)) if m else -1


def _chain(s, query, label):
    """Input → `label` (found by `query` in the node search) → Output; returns the node."""
    import helpers_s12_13 as h12
    fresh_window(s)
    p = h12.nw_search_drag(s, query, label, h12.canvas_pt(s, 0.5, 0.5))
    ns = {n["title"]: n["id"] for n in app.nodes(s)}
    app.wire(s, ns["Input"], f'.nw-node[data-id="{p["id"]}"] .nw-port.in[data-inlet="0"]')
    app.wire(s, p["id"], f'.nw-node[data-id="{ns["Output"]}"] .nw-port.in[data-inlet="0"]')
    return p


def _node_entries(s) -> set[str]:
    d = s.prof / "cache" / "shinui" / "nodes"
    return {x.name for x in d.iterdir() if x.is_dir() and not x.name.startswith(".")} if d.exists() else set()


def _set_node_number(s, nid, row, value):
    """Types a value into a node's number row (double-click its bar)."""
    bar = s.js("""return [...document.querySelectorAll('.nw-node[data-id="'+arguments[0]+'"] .bar-field')]
        .find(b=>b.getAttribute('aria-label')===arguments[1])||null""", nid, row)
    assert bar is not None, f"node {nid} has no number row {row!r}"
    bar.dclick()
    inp = s.wait(lambda: s.js("return document.querySelector('.nw-node .bar-input')"), 3, "no input")
    s.js("arguments[0].value=''", inp)
    s.type(str(value))
    s.key("enter")
    time.sleep(0.5)


@check("15", "A node with Random_seed 0 keeps its result", SEE, timeout=600)
def seed_variation(s):
    """Checked on the app's side: each Render at seed 0 renders the node anew (a new cache entry,
    so a new variation), an edit elsewhere keeps its result, and a fixed seed is reused."""
    import fixtures
    src = fixtures.FIX / "ce-src.wav"
    p = _chain(s, "stochastic caesura", "Stochastic Caesura")
    e0 = _node_entries(s)
    _render_audio(s, src, "seed-r1")
    e1 = _node_entries(s)
    assert len(e1 - e0) >= 1, "the first Render cached nothing"
    time.sleep(1)
    eq(_need_render(s), 0, "need render right after a Render")
    # An edit elsewhere (an unconnected node) leaves the node's result as it is.
    app.add_chip(s, "Mixer", dx=-300)
    time.sleep(1.5)
    eq(_need_render(s), 0, "need render after an edit elsewhere")
    _render_audio(s, src, "seed-r2")
    e2 = _node_entries(s)
    assert len(e2 - e1) >= 1, "a second Render at seed 0 rendered nothing new: no new variation"
    # A fixed seed: the second Render reuses the first. (Moved up so its seed row is in view.)
    app.move_node(s, p["id"], 0, -380)
    _set_node_number(s, p["id"], "Random_seed", 7)
    _render_audio(s, src, "seed-f1")
    e3 = _node_entries(s)
    _render_audio(s, src, "seed-f2")
    eq(_node_entries(s) - e3, set(), "new cache entries on a second Render with seed 7")


@check("15", "Envelope rows (e.g. \"Rotation XY -10 → 10\")", SEE)
def envelope_rows_pale(s):
    fresh_window(s)
    m = app.add_chip(s, "Mixer")
    s.find(f'.nw-env-port[data-env-node="{m["id"]}"][data-env-param="2"]').rclick()
    app.click_menu_label(s, "Create envelope")
    time.sleep(0.5)
    st = s.js("""const bar=document.querySelector('.nw-node[data-id="'+arguments[0]+'"] .env-bar'); if(!bar) return null;
      const svg=bar.querySelector('.env-bar-curve'), name=bar.querySelector('.bar-name'), val=bar.querySelector('.bar-value');
      const cs=e=>getComputedStyle(e);
      const front=e=>{const pe=e.style.pointerEvents; e.style.pointerEvents='auto'; const r=e.getBoundingClientRect(); const h=document.elementFromPoint(r.x+r.width/2, r.y+r.height/2); e.style.pointerEvents=pe; return !!h&&(e===h||e.contains(h));};
      return {opacity:cs(svg).opacity, zs:cs(svg).zIndex, zn:cs(name).zIndex, zv:cs(val).zIndex,
              outline:cs(bar).outlineColor, nameFront:front(name), valFront:front(val),
              svgFirst: bar.firstElementChild===svg}""", m["id"])
    assert st is not None, "no envelope row on the node"
    eq(float(st["opacity"]), 0.5, "curve opacity")
    assert int(st["zs"]) < int(st["zn"]) and int(st["zs"]) < int(st["zv"]), f"curve not behind the text: {st}"
    assert st["nameFront"] and st["valFront"], f"the text is not in front: {st}"
    import re
    a = re.findall(r"[\d.]+", st["outline"])
    assert len(a) == 4 and abs(float(a[3]) - 0.5) < 0.01, f"outline not at 50%: {st['outline']}"


@check("15", "A render error shows in a red box", SEE, timeout=400)
def error_in_sidebar(s):
    import fixtures
    noise = fixtures.FIX / "noise.wav"
    if not noise.exists():
        fixtures.make_all(clean=False)
    src = fixtures.FIX / "ce-src.wav"
    p = _chain(s, "auto-harmonic", "Auto-Harmonic Layering")
    # The noise file active (opened in setup): the pitch process finds no voiced pitch.
    s.switch_main()
    s.js("return [...document.querySelectorAll('aside.files .files-list .file-title')].find(e=>e.innerText.trim()===arguments[0])", noise.name).click()
    time.sleep(0.8)
    nw = [x for x in s.handles() if x != s.main][0]
    s.switch(nw)
    canvas0 = s.find(".nw-canvas").rect
    s.by_text("Render", ".nw-top .nw-render").click()
    box = s.wait(lambda: s.js("return document.querySelector('.nw-inspector .nw-error')"), 150, "no error box in the sidebar")
    time.sleep(0.5)
    txt = s.text(".nw-inspector .nw-error > span") or ""
    assert txt.startswith("Render failed"), f"box text: {txt!r}"
    first = s.js("const a=document.querySelector('.nw-inspector'); return a.firstElementChild&&a.firstElementChild.classList.contains('nw-error')")
    assert first, "the error box is not at the top of the sidebar"
    eq(s.js("return getComputedStyle(arguments[0]).borderTopColor", box), "rgb(243, 139, 168)", "red border")
    top = s.text(".nw-top") or ""
    assert "Render failed" not in top, f"the toolbar still shows the error: {top!r}"
    canvas1 = s.find(".nw-canvas").rect
    eq((canvas1["x"], canvas1["y"], canvas1["height"]), (canvas0["x"], canvas0["y"], canvas0["height"]), "canvas rect")
    s.find(".nw-inspector .nw-error .nw-error-x").click()
    time.sleep(0.3)
    assert not s.exists(".nw-inspector .nw-error"), "× did not close the box"
    # Again, then a render that works (a tone) clears it.
    s.by_text("Render", ".nw-top .nw-render").click()
    s.wait(lambda: s.exists(".nw-inspector .nw-error"), 150, "no error box the second time")
    s.switch_main()
    row = s.js("return [...document.querySelectorAll('aside.files .files-list .file-title')].find(e=>e.innerText.trim()===arguments[0])||null", src.name)
    row.click()
    time.sleep(0.5)
    s.switch(nw)
    s.by_text("Render", ".nw-top .nw-render").click()
    time.sleep(1.0)
    assert not s.exists(".nw-inspector .nw-error"), "a new render did not clear the box"


@check("15", "Open the node window with nothing open, then open a file", SEE, timeout=240)
def late_file(s):
    """Its own session: the node window must open before any file (fixed 2026-12-15)."""
    import fixtures
    from wd import Session
    a = Session("s15-late")
    try:
        a.switch_main()
        win = app.node_window(a)
        sub = lambda: a.js("return (document.querySelector('.nw-status-line .nw-count')||{}).innerText||''")
        assert "Active:" not in sub(), f"Active before any file: {sub()!r}"
        a.switch_main()
        f = fixtures.write_wav(fixtures.FIX / "late.wav", fixtures.tone(1, 440, 1))
        app.open_file(a, f)
        a.switch(win)
        a.wait(lambda: "Active: late" in sub(), 10, f"no Active line: {sub()!r}")
        ns = {n["title"]: n["id"] for n in app.nodes(a)}
        app.wire(a, ns["Input"], f'.nw-node[data-id="{ns["Output"]}"] .nw-port.in[data-inlet="0"]')
        a.by_text("Render", ".nw-top .nw-render").click()
        time.sleep(3)
        err = a.js("return (document.querySelector('.nw-error')||{}).innerText||''")
        assert "isn't open" not in err and not err.startswith("Render failed"), f"render: {err!r}"
        a.switch_main()
        names = a.js("return [...document.querySelectorAll('aside.files .files-list > *')].map(e=>e.innerText)")
        assert len(names) >= 2, f"Render opened no file: {names}"
    finally:
        a.close()


@check("15", "Close the node window (Ctrl+W) and open it again", SEE, timeout=120)
def reopen(s):
    from wd import Session
    a = Session("s15-reopen")
    try:
        first = app.node_window(a)
        a.answer("Don't save")
        from wd import WDError
        try:
            a.key("ctrl+w")
        except WDError:
            pass  # the window closed between key down and key up
        a.wait(lambda: first not in a.handles(), 10, "Ctrl+W left the node window open")
        a.switch_main()
        a.clear_answers()
        app.node_window(a)
    finally:
        a.close()


def _port_xy(s, nid, css):
    r = s.find(f'.nw-node[data-id="{nid}"] {css}').rect
    return r["x"] + r["width"] / 2, r["y"] + r["height"] / 2


def _drag_head_to(s, nid, xy):
    """Drags a node by its title bar until the pointer is at xy."""
    r = app.head(s, nid).rect
    x, y = r["x"] + 40, r["y"] + r["height"] / 2
    s.drag((x, y), xy)
    time.sleep(0.4)


@check("15", "Drag an unconnected node from the canvas onto a cabled inlet", CD)
def canvas_node_onto_inlet(s):
    fresh_window(s)
    ns = {n["title"]: n["id"] for n in app.nodes(s)}
    m = app.add_chip(s, "Mixer", 0, 260)
    before = {n["id"]: n["pos"] for n in app.patch_json(s, "cn0")["nodes"]}
    _drag_head_to(s, m["id"], _port_xy(s, ns["Output"], '.nw-port.in[data-inlet="0"]'))
    j = app.patch_json(s, "cn1")
    eq(_audio_edges(j), sorted([(ns["Input"], m["id"], 0), (m["id"], ns["Output"], 0)]), "cables")
    pos = {n["id"]: n["pos"] for n in j["nodes"]}
    assert pos[m["id"]][0] < pos[ns["Output"]][0], f"not left of Output: {pos}"
    s.key("ctrl+z")
    time.sleep(0.4)
    j = app.patch_json(s, "cn2")
    eq(_audio_edges(j), [(ns["Input"], ns["Output"], 0)], "cables after one Ctrl+Z")
    eq({n["id"]: n["pos"] for n in j["nodes"]}, before, "positions after one Ctrl+Z")


@check("15", "Select two cabled nodes and drag them onto a cabled outlet", CD)
def canvas_chain_onto_outlet(s):
    fresh_window(s)
    ns = {n["title"]: n["id"] for n in app.nodes(s)}
    a = app.add_chip(s, "Mixer", -150, 300)
    b = app.add_chip(s, "Mixer", 200, 300)
    s.drag(_port_xy(s, a["id"], ".nw-port.out"), _port_xy(s, b["id"], '.nw-port.in[data-inlet="0"]'))
    time.sleep(0.3)
    eq(app.cables(s), 2, "cables before")
    app.head(s, a["id"]).click()
    s.click_at(*_head_xy(s, b["id"]), mods="shift")
    _drag_head_to(s, a["id"], _port_xy(s, ns["Input"], ".nw-port.out"))
    j = app.patch_json(s, "cc")
    eq(_audio_edges(j), sorted([(ns["Input"], a["id"], 0), (a["id"], b["id"], 0), (b["id"], ns["Output"], 0)]), "cables")


def _head_xy(s, nid):
    r = app.head(s, nid).rect
    return r["x"] + 40, r["y"] + r["height"] / 2


@check("15", "A cable runs around a node standing between its ends", RT)
def cable_routes_around(s):
    fresh_window(s)
    ns = {n["title"]: n["id"] for n in app.nodes(s)}
    app.move_node(s, ns["Input"], -50, 0)   # room between the ends for a node
    app.move_node(s, ns["Output"], 90, 0)
    i, o = _port_xy(s, ns["Input"], ".nw-port.out"), _port_xy(s, ns["Output"], ".nw-port.in")
    # An Envelope node (no audio inlet, so it isn't patched in) onto the Input → Output line.
    m = app.add_chip(s, "Envelope", 0, 300)
    _drag_head_to(s, m["id"], ((i[0] + o[0]) / 2 - 90, i[1] + 5))
    eq(_audio_edges(app.patch_json(s, "rt")), [(ns["Input"], ns["Output"], 0)], "still one cable")
    # Free curves by default (2026-12-23), right angles with View ▸ Orthogonal cables.
    eq(app.menu_item(s, "View", "Orthogonal cables")["checked"], False, "Orthogonal cables at the start")
    _clear_of_nodes(s)
    d = _cable_d(s)
    assert "C" in d and "L" not in d, f"not one free curve: {d}"
    app.menu(s, "View", "Orthogonal cables")
    time.sleep(0.3)
    try:
        eq(app.menu_item(s, "View", "Orthogonal cables")["checked"], True, "after the click")
        _clear_of_nodes(s)
        d = _cable_d(s)
        import re
        cmds = re.findall(r"([MLQ])([^MLQ]*)", d)
        assert re.sub(r"[-\d., e]", "", d).strip("MLQ") == "", d
        assert any(c == "Q" for c, _ in cmds), f"no rounded bends: {d}"
        prev = None
        for c, args in cmds:
            nums = [float(v) for v in re.findall(r"-?[\d.]+", args)]
            end = nums[-2:]
            if c == "L" and prev:
                assert abs(end[0] - prev[0]) < 0.01 or abs(end[1] - prev[1]) < 0.01, f"slanted segment {prev}→{end} in {d}"
            if c == "Q" and prev:
                r = max(abs(nums[0] - prev[0]), abs(nums[1] - prev[1]))
                assert r <= 8.01, f"bend radius {r}"
            prev = end
    finally:
        app.menu(s, "View", "Orthogonal cables")   # back to the default for the other tests


FS = "New nodes find free space"


def _overlaps(s, gap=0):
    """Pairs of nodes closer than `gap` canvas pixels, as drawn."""
    ns = s.js("""return [...document.querySelectorAll('.nw-node')].map(n=>({id:+n.dataset.id,l:parseFloat(n.style.left),t:parseFloat(n.style.top),
        r:parseFloat(n.style.left)+n.offsetWidth,b:parseFloat(n.style.top)+n.offsetHeight,hidden:getComputedStyle(n).visibility==='hidden'}))""")
    eq([n["id"] for n in ns if n["hidden"]], [], "nodes left hidden")
    return [(a["id"], b["id"]) for i, a in enumerate(ns) for b in ns[i + 1:]
            if a["l"] < b["r"] + gap and b["l"] < a["r"] + gap and a["t"] < b["b"] + gap and b["t"] < a["b"] + gap]


def _in_view(s, nid):
    r = s.js(f"""const c=document.querySelector('.nw-canvas').getBoundingClientRect(); const n=document.querySelector('.nw-node[data-id="{nid}"]').getBoundingClientRect();
        return [n.left-c.left, n.top-c.top, c.right-n.right, c.bottom-n.bottom]""")
    assert min(r) >= -1, f"node {nid} not fully in view: left, top, right, bottom room {r}"


def _positions(s):
    return {n["id"]: (n["left"], n["top"]) for n in app.nodes(s)}


@check("15", "Add mixer on Output's inlet with nodes in the way", FS)
def mixer_free_spot(s):
    fresh_window(s)
    ns = {n["title"]: n["id"] for n in app.nodes(s)}
    app.move_node(s, app.add_chip(s, "Envelope")["id"], 0, 60)
    for _ in range(2):
        was = _positions(s)
        s.find(f'.nw-node[data-id="{ns["Output"]}"] .nw-port.in[data-inlet="0"]').rclick()
        time.sleep(0.2)
        app.click_menu_label(s, "Add mixer")
        time.sleep(0.8)
        now = _positions(s)
        new = [i for i in now if i not in was]
        eq(len(new), 1, "new nodes")
        eq({i: now[i] for i in was}, was, "the other nodes")
        eq([p for p in _overlaps(s, 39) if new[0] in p], [], "nodes nearer than 40 px to the Mixer")
        _in_view(s, new[0])


@check("15", "Add picture node and Create envelope with nodes in the way", FS)
def port_menus_free_spot(s):
    import helpers_s12_13 as h12
    fresh_window(s)
    p = h12.nw_search_drag(s, "Bayesian Drone Weaver", "Bayesian Drone Weaver", h12.canvas_pt(s, 0.5, 0.6))
    for label, param in (("Add picture node", 0), ("Add picture node", 0), ("Create envelope", 2), ("Create envelope", 4)):
        if label == "Create envelope" and param == 2:
            fresh_window(s)
            m = app.add_chip(s, "Mixer")
        on = m["id"] if param else p["id"]
        was = _positions(s)
        if param:
            s.find(f'.nw-env-port[data-env-node="{on}"][data-env-param="{param}"]').rclick()
        else:
            s.find(f'.nw-node[data-id="{p["id"]}"] .nw-port.out[title="Picture"]').rclick()
        time.sleep(0.2)
        app.click_menu_label(s, label)
        time.sleep(0.8)
        now = _positions(s)
        new = [i for i in now if i not in was]
        eq(len(new), 1, f"new nodes after {label}")
        eq({i: now[i] for i in was}, was, "the other nodes")
        eq([q for q in _overlaps(s, 39) if new[0] in q], [], f"nodes nearer than 40 px after {label}")
        _in_view(s, new[0])


@check("15", "Click a toolbar chip twice", FS)
def chips_free_spot(s):
    fresh_window(s)
    for label in ("Mixer", "Mixer", "Picture"):
        app.add_chip(s, label)
        time.sleep(0.4)
    eq(_overlaps(s, 39), [], "nodes nearer than 40 px")


def _cable_d(s):
    return s.js("return document.querySelector('svg.nw-cables path.nw-cable').getAttribute('d')")


def _clear_of_nodes(s):
    r = s.js("""const p=document.querySelector('svg.nw-cables path.nw-cable'); const L=p.getTotalLength(); const m=p.getScreenCTM();
        const pts=[]; for(let k=0;k<=200;k++){const q=p.getPointAtLength(L*k/200); const t=new DOMPoint(q.x,q.y).matrixTransform(m); pts.push([t.x,t.y]);}
        const rects=[...document.querySelectorAll('.nw-node')].map(e=>{const r=e.getBoundingClientRect();return [r.left,r.top,r.right,r.bottom]});
        return {pts, rects}""")
    for x, y in r["pts"]:
        for l, t, rr, b in r["rects"]:
            assert not (l + 3 < x < rr - 3 and t + 3 < y < b - 3), f"cable point {(x, y)} inside a node {(l, t, rr, b)}"


@check("15", "The node count, need render and render messages sit in the status line", SL)
def status_line(s):
    fresh_window(s)
    eq(s.exists(".nw-top .nw-sub") and "need render" in (s.text(".nw-top") or ""), False, "summary still in the toolbar")
    has(s.text(".nw-status-line .nw-count") or "", "need render", "status line")
    h = s.js("return getComputedStyle(document.querySelector('.nw-status-line')).height")
    eq(h, "28px", "status line height")


def _wav_secs(path):
    import wave
    with wave.open(str(path)) as w:
        return w.getnframes() / w.getframerate()


def _set_length(s, nid, how, secs=None):
    import helpers_s12_13 as h12
    h12.node_choice(s, nid, "Length", how)
    if secs is not None:
        inp = s.find(f'.nw-node[data-id="{nid}"] .nw-length .nw-num')
        s.js("arguments[0].value=arguments[1]; arguments[0].dispatchEvent(new Event('change',{bubbles:true}))", inp, str(secs))
        time.sleep(0.4)


@check("15", "Output ▸ Length", OL, timeout=400)
def output_length(s):
    import fixtures
    src = fixtures.FIX / "ce-src.wav"
    fresh_window(s)
    ns = {n["title"]: n["id"] for n in app.nodes(s)}
    eq(s.js(f"""return [...document.querySelectorAll('.nw-node[data-id="{ns["Output"]}"] .prm-oneline')].map(r=>r.querySelector('span').innerText.trim())"""), ["To", "Length"], "Output rows")
    base = _wav_secs(src)
    _set_length(s, ns["Output"], "Source +", 2)
    _render_audio(s, src, "len-plus")
    got = _wav_secs(fixtures.FIX / "len-plus.wav")
    assert abs(got - (base + 2)) < 0.01, f"Source + 2 s: {got} s from a {base} s source"
    s.switch([x for x in s.handles() if x != s.main][0])
    _set_length(s, ns["Output"], "Exactly", 0.5)
    _render_audio(s, src, "len-exact")
    got = _wav_secs(fixtures.FIX / "len-exact.wav")
    assert abs(got - 0.5) < 0.01, f"Exactly 0.5 s: {got} s"
    j = app.patch_json(s, "len")
    out = next(n for n in j["nodes"] if n["kind"]["type"] == "output")
    eq(out["kind"].get("length"), {"type": "exactly", "secs": 0.5}, "saved length")


@check("15", "Zooming out keeps proportions.", "Zoom in the node window")
def zoom_out_proportions(s):
    fresh_window(s)
    app.add_chip(s, "Mixer")
    measure = """return [...document.querySelectorAll('.nw-node')].map(n=>{const r=n.getBoundingClientRect();
        const t=n.querySelector('.nw-head').getBoundingClientRect(); return [r.width,r.height,t.height]})"""
    full = s.js(measure)
    for dy in (300, 300, 300):
        s.js("""const c=document.querySelector('.nw-canvas'); const r=c.getBoundingClientRect();
            c.dispatchEvent(new WheelEvent('wheel',{deltaY:arguments[0],clientX:r.left+200,clientY:r.top+200,bubbles:true,cancelable:true}))""", dy)
        time.sleep(0.4)
        now = s.js(measure)
        z = now[0][0] / full[0][0]
        assert z < 0.95, f"didn't zoom out: {z}"
        for a, b in zip(full, now):
            for x, y in zip(a, b):
                assert abs(y - x * z) < 1.5, f"at {z:.2f}: {b} instead of {[round(v * z, 1) for v in a]}"
