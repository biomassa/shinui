"""Helpers for sections 5–11 (editor state read from the status bar, flags and canvases)."""
from __future__ import annotations

import re
import time

import app

GUTTER = 60


def _ms(t: str) -> int:
    h, m, rest = t.split(":")
    s, ms = rest.split(".")
    return ((int(h) * 60 + int(m)) * 60 + int(s)) * 1000 + int(ms)


def st(s) -> str:
    return app.status(s)


def cursor(s) -> int:
    m = re.search(r"Cursor (\d+:\d\d:\d\d\.\d{3})", st(s))
    assert m, f"no cursor in status: {st(s)!r}"
    return _ms(m.group(1))


def selection(s):
    m = re.search(r"Selection (\S+) – (\S+) \(", st(s))
    return (_ms(m.group(1)), _ms(m.group(2))) if m else None


def length(s) -> int:
    """File length in ms from the status bar's first span (h:mm:ss.mmm)."""
    m = re.search(r"ch · (\d+:\d\d:\d\d\.\d{3})", st(s))
    assert m, st(s)
    return _ms(m.group(1))


def channels(s) -> int:
    return int(re.search(r"(\d+) ch", st(s)).group(1))


def wave_rect(s):
    r = s.find("canvas.wave").rect
    w = s.js("return parseFloat(document.querySelector('.marker-flags').style.width)")
    return r["x"] + GUTTER, r["y"], w, r["height"]


def x_of(s, frac: float) -> float:
    x0, _, w, _ = wave_rect(s)
    return x0 + w * frac


def click_wave(s, frac: float, lane: float = 0.3, mods: str = "", count: int = 1):
    x0, y0, w, h = wave_rect(s)
    s.click_at(x0 + w * frac, y0 + h * lane, mods=mods, count=count)
    time.sleep(0.15)


def view(s):
    """(start_ms, ms_per_px) by clicking at two points; moves the cursor."""
    x0, y0, w, h = wave_rect(s)
    s.click_at(x0 + 10, y0 + h * 0.3)
    time.sleep(0.1)
    a = cursor(s)
    s.click_at(x0 + w - 10, y0 + h * 0.3)
    time.sleep(0.1)
    b = cursor(s)
    per = (b - a) / (w - 20)
    return a - 10 * per, per


def canvas_sig(s, css: str = "canvas.wave") -> str:
    return s.js("""const c=document.querySelector(arguments[0]);const d=c.getContext('2d').getImageData(0,0,c.width,c.height).data;
        let h=0;for(let i=0;i<d.length;i+=7)h=(h*31+d[i])|0;return c.width+'x'+c.height+':'+h""", css)


def flags(s, kind: str = "marker") -> list[tuple[str, float]]:
    css = ".marker-flags:not(.finding-flags) .marker-flag" if kind == "marker" else ".ht-flags .ht-flag"
    return s.js("return [...document.querySelectorAll(arguments[0])].map(e=>[e.innerText.trim(),parseFloat(e.style.left)])", css)


def lanes(s):
    """(visible lanes height, total content height, scrollTop) of the lanes area."""
    return s.js("""const v=document.querySelector('.vscroll');const c=v.firstElementChild;
        return [document.querySelector('canvas.wave').getBoundingClientRect().height, parseFloat(c.style.height), v.scrollTop]""")


def rows(s) -> list[str]:
    return s.texts("aside.files .files-list .file-title")


def active(s) -> str:
    return s.text("aside.files .files-list .file-row.active .file-title")


def toggle_state(s, label: str, top: str) -> bool:
    return app.menu_item(s, top, label)["checked"]


def read_cues(path) -> list[tuple[int, str]]:
    import struct
    b = open(path, "rb").read()
    i, cues, labels = 12, {}, {}
    while i + 8 <= len(b):
        cid, n = b[i:i + 4], struct.unpack("<I", b[i + 4:i + 8])[0]
        body = b[i + 8:i + 8 + n]
        if cid == b"cue ":
            k = struct.unpack("<I", body[:4])[0]
            for j in range(k):
                ident, pos = struct.unpack("<II", body[4 + 24 * j:12 + 24 * j])
                cues[ident] = pos
        elif cid == b"LIST" and body[:4] == b"adtl":
            p = 4
            while p + 8 <= len(body):
                sid, sn = body[p:p + 4], struct.unpack("<I", body[p + 4:p + 8])[0]
                if sid == b"labl":
                    ident = struct.unpack("<I", body[p + 8:p + 12])[0]
                    labels[ident] = body[p + 12:p + 8 + sn].split(b"\0")[0].decode(errors="replace")
                p += 8 + sn + (sn & 1)
        i += 8 + n + (n & 1)
    return sorted((pos, labels.get(k, "")) for k, pos in cues.items())


def save_as(s, path):
    """Ctrl+Shift+S: the system dialog answered with path, then the Save As panel's Save button."""
    s.answer(str(path))
    s.key("ctrl+shift+s")
    btn = s.wait(lambda: s.js("""return [...document.querySelectorAll('button')].find(b=>/^Save$/.test(b.innerText.trim())&&b.closest('.panel,.modal-card'))||null"""), 5, "no Save As panel")
    btn.click()
    s.wait(lambda: path.exists(), 10, "file not written")
    time.sleep(0.4)


def xwheel(s, x, y, clicks: int, mods: str = ""):
    """Real X wheel events (xdotool) at viewport x, y: WebDriver's wheel actions carry no
    modifier keys in WebKitGTK. clicks > 0 scrolls down (button 5), < 0 up (button 4)."""
    import os
    import subprocess
    env = {**os.environ, "DISPLAY": os.environ.get("SHINUI_E2E_DISPLAY", ":99")}
    keys = [{"ctrl": "ctrl", "shift": "shift", "alt": "alt"}[m] for m in mods.split("+") if m]
    cmd = ["xdotool", "mousemove", str(int(x)), str(int(y))]
    for k in keys:
        cmd += ["keydown", k]
    cmd += ["click", "--repeat", str(abs(clicks)), "--delay", "30", "5" if clicks > 0 else "4"]
    for k in reversed(keys):
        cmd += ["keyup", k]
    subprocess.run(cmd, env=env, check=True)
    time.sleep(0.3)


def drawn_labels(s, redraw) -> list[tuple[str, float]]:
    """("Ch n", y) for each lane label the waveform draws during redraw()."""
    s.js("""if(!window.__ftOn){window.__ftOn=1;const o=CanvasRenderingContext2D.prototype.fillText;
        CanvasRenderingContext2D.prototype.fillText=function(t,x,y,...a){(window.__ft||[]).push([String(t),y]);return o.call(this,t,x,y,...a)}}
        window.__ft=[];""")
    redraw()
    time.sleep(0.3)
    return [(t, y) for t, y in s.js("return window.__ft") if t.startswith("Ch ")]


def top_lane(s) -> int:
    """Number of the lane at the top of the view (from where the gutter labels are drawn)."""
    import app as _app

    def redraw():
        _app.menu(s, "View", "Gradient")
        _app.menu(s, "View", "Gradient")
    labs = drawn_labels(s, redraw)
    assert labs, "no lane labels drawn"
    ys = {}
    for t, y in labs:
        ys[t] = y
    best = min(ys.items(), key=lambda kv: abs(kv[1] - 3))
    return int(best[0][3:])


def read_wav_any(path):
    """(rate, data[frames, ch] as float -1..1) for PCM 16/24/32 and float 32 WAVs, extensible too."""
    import struct

    import numpy as np
    b = open(path, "rb").read()
    i, fmt = 12, None
    while i + 8 <= len(b):
        cid, n = b[i:i + 4], struct.unpack("<I", b[i + 4:i + 8])[0]
        body = b[i + 8:i + 8 + n]
        if cid == b"fmt ":
            tag, ch, rate, _, _, bits = struct.unpack("<HHIIHH", body[:16])
            if tag == 0xFFFE:
                tag = struct.unpack("<H", body[24:26])[0]
            fmt = (tag, ch, rate, bits)
        elif cid == b"data":
            tag, ch, rate, bits = fmt
            if tag == 3:
                d = np.frombuffer(body, "<f4")
            elif bits == 16:
                d = np.frombuffer(body, "<i2") / 32768.0
            elif bits == 24:
                u = np.frombuffer(body, np.uint8).reshape(-1, 3)
                v = (u[:, 0].astype(np.int32) | (u[:, 1].astype(np.int32) << 8) | (u[:, 2].astype(np.int32) << 16))
                d = np.where(v >= 1 << 23, v - (1 << 24), v) / 8388608.0
            else:
                d = np.frombuffer(body, "<i4") / 2147483648.0
            return rate, d[: len(d) // ch * ch].reshape(-1, ch)
        i += 8 + n + (n & 1)
    raise ValueError("no data chunk")
