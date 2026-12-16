"""6. Many channels (I)."""
import time

import app
import fixtures
import helpers_s05_11 as h
from harness import check, eq

PROFILE = "s06"
F = {}


def setup(s):
    if not F:
        F.update(fixtures.make_all())
        F["c16"] = fixtures.write_wav(fixtures.FIX / "c16.wav", fixtures.tone(1, 100, 16))
        F["c3"] = fixtures.write_wav(fixtures.FIX / "c3.wav", fixtures.tone(1, 100, 3))


def lane_h(s):
    """Lane height from the y of two neighbouring gutter labels (the content box has a minimum height)."""
    def redraw():
        app.menu(s, "View", "Gradient")
        app.menu(s, "View", "Gradient")
    ys = {}
    for t, y in h.drawn_labels(s, redraw):
        ys[int(t[3:])] = y
    k = sorted(ys)
    if len(k) >= 2:
        return ys[k[1]] - ys[k[0]]
    vis, total, _ = h.lanes(s)  # one lane fills the view: the content box is exact then
    return total / h.channels(s)


def labels(s):
    def redraw():
        app.menu(s, "View", "Gradient")
        app.menu(s, "View", "Gradient")
    return [t for t, _ in h.drawn_labels(s, redraw)]


@check("6", "Open a file with many channels")
def fill_then_scroll(s):
    app.open_file(s, F["c3"])
    vis, total, _ = h.lanes(s)
    assert abs(total - vis) <= 3, f"3 lanes don't fill the window: content {total}, visible {vis}"
    assert total / 3 >= 96
    app.open_file(s, F["c16"])
    vis, total, _ = h.lanes(s)
    eq(total / 16, 96, "lane height with 16 channels")
    assert total > vis, "no scrolling with 16 lanes"
    eq(h.top_lane(s), 1, "top lane before")
    x0, y0, w, hh = h.wave_rect(s)
    h.xwheel(s, x0 - 30, y0 + hh / 2, 3)  # the wheel over the gutter scrolls the lanes
    assert h.top_lane(s) > 1, "the lanes didn't scroll"


@check("6", "View ▸ Taller / Shorter channels")
def lane_height(s):
    app.open_file(s, F["c16"])
    h.click_wave(s, 0.5)
    h0 = lane_h(s)
    app.menu(s, "View", "Taller channels")
    h1 = lane_h(s)
    assert h1 > h0, f"Taller: {h0} → {h1}"
    app.menu(s, "View", "Shorter channels")
    assert lane_h(s) < h1, "Shorter"
    a = lane_h(s)
    s.key("ctrl+shift+up")
    assert lane_h(s) > a, "Ctrl+Shift+Up"
    s.key("ctrl+shift+down")
    b = lane_h(s)
    x0, y0, w, hh = h.wave_rect(s)
    h.xwheel(s, x0 + w / 2, y0 + hh / 2, -3, "ctrl+shift")
    assert lane_h(s) != b, "Ctrl+Shift+wheel changed nothing"
    s.key("ctrl+shift+down", 40)
    eq(lane_h(s), 24, "lower limit")
    s.key("ctrl+shift+up", 60)
    eq(lane_h(s), 2000, "upper limit")


@check("6", "Lane height is kept per open file", fresh=True)
def per_file(s):
    setup(s)
    app.open_file(s, F["c16"])
    app.open_file(s, F["c3"])
    h.click_wave(s, 0.5)
    s.key("ctrl+shift+up", 3)
    a = lane_h(s)
    s.js("[...document.querySelectorAll('aside.files .file-row')].find(r=>r.innerText.includes('c16.wav')).click()")
    time.sleep(0.4)
    b = lane_h(s)
    s.js("[...document.querySelectorAll('aside.files .file-row')].find(r=>r.innerText.includes('c3.wav')).click()")
    time.sleep(0.4)
    eq(lane_h(s), a, "c3 kept its height")
    assert b != a, "the other file took the same height"


@check("6", "`,` / `.` move one channel")
def ch_step(s):
    app.open_file(s, F["c16"])
    h.click_wave(s, 0.5)
    s.key("ctrl+shift+down", 40)
    s.key("ctrl+shift+up", 60)
    s.key("ctrl+shift+down", 40)
    for _ in range(10):  # back to 96 px lanes
        if lane_h(s) >= 96:
            break
        s.key("ctrl+shift+up")
    lh = lane_h(s)
    vis = h.lanes(s)[0]
    page = max(1, int(vis // lh))
    top = lambda: h.top_lane(s) - 1
    s.key("home")
    s.key(".")
    eq(top(), 1, "`.` one channel down")
    s.key(".")
    s.key(",")
    eq(top(), 1, "`,` one channel up")
    s.key("shift+>")
    eq(top(), 1 + page, "`>` one page down")
    s.key("shift+<")
    eq(top(), 1, "`<` one page up")
    app.menu(s, "View", "Channel down")
    eq(top(), 2, "View ▸ Channel down")
    app.menu(s, "View", "Channel up")
    eq(top(), 1, "View ▸ Channel up")
    app.menu(s, "View", "Channel page down")
    eq(top(), 1 + page, "View ▸ Channel page down")
    app.menu(s, "View", "Channel page up")
    eq(top(), 1, "View ▸ Channel page up")


@check("6", "Each lane's gutter shows \"Ch n\"")
def gutter_labels(s):
    app.open_file(s, F["eight"])  # channel 6 (index 5) is empty
    h.click_wave(s, 0.5)
    got = labels(s)
    eq(sorted(set(got), key=lambda t: int(t[3:])), [f"Ch {i}" for i in range(1, 9)], "labels before")
    app.menu(s, "Process", "Remove Empty Channels")
    btn = s.wait(lambda: s.by_text("Apply", ".panel button", exact=True), 5, "no Apply")
    btn.click()
    s.wait(lambda: h.channels(s) == 7, 20, "channel not removed")
    s.key("esc")
    h.click_wave(s, 0.5)
    got = labels(s)
    eq(sorted(set(got), key=lambda t: int(t[3:])), ["Ch 1", "Ch 2", "Ch 3", "Ch 4", "Ch 5", "Ch 7", "Ch 8"], "labels after removing Ch 6")
