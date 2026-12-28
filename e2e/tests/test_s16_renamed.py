"""16. Patches saved before a process got another name (2026-12-28)."""
import json
import time

import app
import wd
from fixtures import make_all
from harness import check, eq

PROFILE = "s16n"
F = {}
OLD, NEW = "praat_filter_color_whisper_morph_2", "praat_filter_color_whisper_morph"
VALUES = [{"Choice": 0}, {"Choice": 2}, {"Number": 1}, {"Number": 0.97}, {"Number": 0}, {"Number": 60}, {"Number": 32}, {"Choice": 0}, {"Number": 0.99}, {"Toggle": False}, {"Toggle": False}]
NODES = [
    {"id": 1, "kind": {"type": "input", "follow": True, "source": {"type": "selection", "path": ""}}, "bypass": False, "pos": [60, 80]},
    {"id": 2, "kind": {"type": "process", "key": OLD, "values": VALUES, "seed": None, "inlets": None, "photo": None, "preset": None}, "bypass": False, "pos": [360, 80]},
]
EDGES = [{"from": 1, "to": 2, "inlet": 0}]


def setup(s):
    F.update(make_all())


def looks_right(s, where):
    s.wait(lambda: any(n["title"].strip() == "Whisper Morph" for n in app.nodes(s)), 5, f"{where}: no Whisper Morph node: {app.nodes(s)}")
    time.sleep(1)
    text = s.js("return document.body.innerText + [...document.querySelectorAll('[title]')].map(e=>e.title).join()")
    assert "isn't in the catalog" not in text, f"{where}: still not in the catalog"
    got = next(n for n in app.patch_json(s, where)["nodes"] if n["kind"]["type"] == "process")["kind"]
    eq(got["key"], NEW, f"{where}: key when saved")
    eq(got["values"], VALUES, f"{where}: values")


@check("16", "Renamed processes (2026-12-28)", timeout=150, fresh=True, close_after=True)
def renamed(s):
    app.open_file(s, F["voice"])
    folder = wd.OUT / "profiles" / PROFILE / "config" / "shinui" / "patch_presets"
    folder.mkdir(parents=True, exist_ok=True)
    f = folder / "old names.shinui-patch"
    text = json.dumps({"format": "shinui-patch", "version": 1, "nodes": NODES, "edges": EDGES, "envelopes": {"envelopes": []}}, indent=2)
    f.write_text(text)
    # The patch remembered from before the update.
    s.js("localStorage.setItem('shinui.patch.v1', arguments[0])",
         json.dumps({"patch": {"nodes": [{**NODES[0], "kind": {"type": "input", "source": {"type": "unassigned"}}}, NODES[1]], "edges": EDGES, "envelopes": {"envelopes": []}}, "view": {"x": 0, "y": 0, "zoom": 1}}))
    app.node_window(s)
    looks_right(s, "remembered")
    app.menu(s, "Presets", "old names", "Open")
    looks_right(s, "preset")
    s.shot("renamed")
    eq(f.read_text(), text, "opening changed the preset's file")
