"""App-level helpers shared by the test files."""
from __future__ import annotations

import time
from pathlib import Path

from wd import Element, Session


# --- editor ----------------------------------------------------------------------------------
def open_file(s: Session, path, wait: float = 15) -> None:
    """File ▸ Open… with the dialog answered by `path` (a str/Path or a list of them)."""
    n0 = len(s.find_all("aside.files .files-list .file-row, aside.files .files-list > *"))
    s.answer(str(path) if not isinstance(path, list) else [str(p) for p in path])
    s.key("ctrl+o")
    name = Path(path if not isinstance(path, list) else path[-1]).name
    s.wait(lambda: name in (s.text("aside.files") or "") and s.exists("canvas.wave"), wait, f"{name} did not open")
    time.sleep(0.3)


def menu(s: Session, *path: str) -> None:
    """Click through the menu bar: menu(s, "File", "Save As…"); a submenu is one more step."""
    s.by_text(path[0], ".menubar .menu-title", exact=True).click()
    for label in path[1:]:
        el = s.wait(lambda: s.js("""const t=arguments[0];
            const pops=[...document.querySelectorAll('.menu-pop')]; const pop=pops[pops.length-1]; if(!pop) return null;
            for (const pp of pops.reverse()) for (const e of pp.querySelectorAll('.menu-item')) {
              const l=e.querySelector('.menu-label'); if (l && l.innerText.trim()===t) return e; }
            return null;""", label), 5, f"no menu item {label!r}")
        el.click()
        time.sleep(0.15)


def menu_item(s: Session, top: str, label: str) -> dict:
    """Opens a menu, reads one item's state (enabled, checked, keys), closes the menu."""
    s.by_text(top, ".menubar .menu-title", exact=True).click()
    time.sleep(0.15)
    r = s.js("""const t=arguments[0];
        for (const e of document.querySelectorAll('.menu-pop .menu-item')) {
          const l=e.querySelector('.menu-label'); if (l && l.innerText.trim()===t)
            return {enabled: !e.disabled, checked: !!e.querySelector('.menu-check svg'),
                    keys: (e.querySelector('.menu-keys')||{}).innerText||''}; }
        return null;""", label)
    s.key("esc")
    time.sleep(0.1)
    assert r is not None, f"no {label!r} in the {top} menu"
    return r


def menu_labels(s: Session) -> list[str]:
    """Labels of the open popup menu (the last one)."""
    return s.js("""const p=[...document.querySelectorAll('.menu-pop')].pop(); if(!p) return [];
        return [...p.querySelectorAll('.menu-item .menu-label')].map(e=>e.innerText.trim())""")


def open_menu_items(s: Session) -> list[dict]:
    return s.js("""const p=[...document.querySelectorAll('.menu-pop')].pop(); if(!p) return [];
        return [...p.querySelectorAll('.menu-item')].map(e=>({label:e.querySelector('.menu-label').innerText.trim(),
          keys:(e.querySelector('.menu-keys')||{}).innerText||'', enabled:!e.disabled,
          checked:!!e.querySelector('.menu-check svg'), danger:e.classList.contains('danger'),
          color:getComputedStyle(e.querySelector('.menu-label')).color}))""")


def click_menu_label(s: Session, label: str) -> None:
    el = s.js("""const p=[...document.querySelectorAll('.menu-pop')].pop();
        for (const e of p.querySelectorAll('.menu-item')) if (e.querySelector('.menu-label').innerText.trim()===arguments[0]) return e;
        return null""", label)
    assert el is not None, f"no {label!r} in the open menu"
    el.click()
    time.sleep(0.2)


def wave(s: Session) -> Element:
    return s.find(".lanes")


def wave_xy(s: Session, frac: float = 0.5, lane_frac: float = 0.5) -> tuple[float, float]:
    """Viewport point at `frac` of the visible waveform width, `lane_frac` down the lanes area."""
    r = s.find("canvas.wave").rect
    return r["x"] + r["width"] * frac, r["y"] + r["height"] * lane_frac


def focus_wave(s: Session, frac: float = 0.5) -> None:
    """A plain click in the waveform (moves the cursor there)."""
    x, y = wave_xy(s, frac)
    s.click_at(x, y)
    time.sleep(0.15)


def status(s: Session) -> str:
    return s.text("footer.status") or ""


# --- node window -----------------------------------------------------------------------------
def node_window(s: Session) -> str:
    """Opens the node window (Ctrl+Shift+N) and switches to it; returns its handle."""
    before = set(s.handles())
    s.switch_main()
    s.key("ctrl+shift+n")
    h = s.wait(lambda: [x for x in s.handles() if x not in before] or None, 15, "node window did not open")[0]
    s.switch(h)
    s.wait(lambda: s.exists(".nw-canvas"), 15, "node window did not load")
    time.sleep(0.5)
    return h


def nodes(s: Session) -> list[dict]:
    return s.js("""return [...document.querySelectorAll('.nw-node')].map(n=>({id:+n.dataset.id,
        title:(n.querySelector('.nw-title')||{}).innerText||'', sel:n.classList.contains('sel'),
        bypass:n.classList.contains('bypass'), left:parseFloat(n.style.left), top:parseFloat(n.style.top)}))""")


def node_el(s: Session, nid: int) -> Element:
    return s.find(f'.nw-node[data-id="{nid}"]')


def cables(s: Session) -> int:
    return s.js("return document.querySelectorAll('svg.nw-cables path.nw-cable-hit').length")


def move_node(s: Session, nid: int, dx: int, dy: int) -> None:
    """Drags a node by its title bar."""
    r = head(s, nid).rect
    x, y = r["x"] + 40, r["y"] + r["height"] / 2
    s.drag((x, y), (x + dx, y + dy))
    time.sleep(0.2)


def add_chip(s: Session, label: str, dx: int = 0, dy: int = 0) -> dict:
    """Click-adds a utility node (the free spot nearest to the middle of the view), then moves it by dx, dy."""
    before = {n["id"] for n in nodes(s)}
    s.by_text(label, ".nw-chip", exact=True).click()
    new = s.wait(lambda: [n for n in nodes(s) if n["id"] not in before] or None, 5, f"{label} chip added nothing")[0]
    # It is hidden until it has found its place.
    s.wait(lambda: s.js(f"""return getComputedStyle(document.querySelector('.nw-node[data-id="{new["id"]}"]')).visibility""") == "visible", 5, f"{label} stayed hidden")
    new = [n for n in nodes(s) if n["id"] == new["id"]][0]
    if dx or dy:
        move_node(s, new["id"], dx, dy)
    return new


def wire(s: Session, from_id: int, to_css: str) -> None:
    """Drags from a node's audio outlet to a target (an inlet or an envelope inlet) by CSS."""
    out = s.find(f'.nw-node[data-id="{from_id}"] .nw-port.out')
    s.drag(out, s.find(to_css))
    time.sleep(0.3)


def head(s: Session, nid: int) -> Element:
    return s.find(f'.nw-node[data-id="{nid}"] .nw-head')


def patch_json(s: Session, name: str = "t") -> dict:
    """Saves the patch (toolbar Save; the dialog answered with e2e/out/patches/<name>) and reads it."""
    import json
    from wd import OUT
    cur = (s.text(".nw-top .nw-name") or "").strip()
    known = OUT / "patches" / f"{cur}.shinui-patch"
    p = known if cur and known.exists() else OUT / "patches" / f"{name}.shinui-patch"
    p.parent.mkdir(parents=True, exist_ok=True)
    m0 = p.stat().st_mtime if p.exists() else 0
    s.clear_answers()
    s.answer(str(p))
    s.by_text("Save", ".nw-top .nw-btn", exact=True).click()
    s.wait(lambda: p.exists() and p.stat().st_mtime != m0, 10, "patch not saved")
    s.clear_answers()
    time.sleep(0.2)
    return json.loads(p.read_text())
