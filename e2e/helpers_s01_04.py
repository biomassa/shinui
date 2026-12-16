"""Helpers for the section 1–4 tests (files, save, export, large files)."""
from __future__ import annotations

import itertools
import shutil
import struct
import subprocess
import time
from pathlib import Path

import app
import fixtures

_n = itertools.count()
F: dict = {}


def fix() -> dict:
    """The fixtures, generated once per test file."""
    if not F:
        F.update(fixtures.make_all())
    return F


def work(src: Path, name: str | None = None) -> Path:
    """A private copy of a fixture (in its own folder), so tests can rename, save or trash it."""
    d = fixtures.FIX / "work" / f"w{next(_n)}_{int(time.time() * 1000) % 100000}"
    d.mkdir(parents=True)
    p = d / (name or Path(src).name)
    shutil.copy(src, p)
    return p


def tab(s, name: str) -> None:
    s.js("[...document.querySelectorAll('aside.files .side-tabs button')].find(b=>b.innerText.trim().toUpperCase().startsWith(arguments[0])).click()", name)
    time.sleep(0.3)


def tab_labels(s) -> list[str]:
    return [t.strip().replace("\n", " ") for t in s.texts("aside.files .side-tabs button")]


def browse_to(s, folder: Path) -> None:
    tab(s, "BROWSE")
    s.clear_answers()
    s.answer(str(folder))
    s.by_text("Choose…", "aside.files .browse-head button", exact=True).click()
    s.wait(lambda: s.js("return (document.querySelector('.browse-path')||{}).title") == str(folder), 5, f"BROWSE didn't go to {folder}")
    time.sleep(0.3)


def browse_rows(s) -> list[dict]:
    return s.js("""return [...document.querySelectorAll('.browse-list .browse-row')].map(r=>({
        name:(r.querySelector('.file-title')||{}).innerText||'', meta:(r.querySelector('.file-meta')||{}).innerText||'',
        active:r.classList.contains('active')}))""")


def browse_active(s) -> str:
    a = [r["name"] for r in browse_rows(s) if r["active"]]
    return a[0] if a else ""


def browse_row(s, name: str):
    return s.js("return [...document.querySelectorAll('.browse-list .browse-row')].find(r=>(r.querySelector('.file-title')||{}).innerText===arguments[0])", name)


def open_rows(s) -> list[dict]:
    return s.js("""return [...document.querySelectorAll('aside.files .files-list:not(.browse-list) > .file-row:not(.data-row)')].map(r=>({
        name:(r.querySelector('.file-title')||{}).innerText||'', meta:(r.querySelector('.file-meta')||{}).innerText||'',
        active:r.classList.contains('active'), dirty:!!r.querySelector('.dirty')}))""")


def open_row(s, name: str):
    return s.js("return [...document.querySelectorAll('aside.files .files-list:not(.browse-list) > .file-row')].find(r=>(r.querySelector('.file-title')||{}).innerText===arguments[0])", name)


def active_name(s) -> str:
    a = [r["name"] for r in open_rows(s) if r["active"]]
    return a[0] if a else ""


def open_paths(s, paths) -> None:
    for p in paths:
        app.open_file(s, p)


def close_all(s) -> None:
    """Closes every open file, answering "Don't save" to any question."""
    tab(s, "OPEN")
    for _ in range(40):
        if not open_rows(s):
            break
        s.clear_answers()
        s.answer("Don't save", "Don't save", "Don't save")
        s.js("const b=document.querySelector('aside.files .file-close'); if(b) b.click()")
        time.sleep(0.3)
    s.clear_answers()
    s.dialogs()


def edit(s) -> None:
    """Makes an undoable change to the active file (Reverse, Ctrl+R) and waits for the dirty dot."""
    app.focus_wave(s)
    name = active_name(s)
    s.key("ctrl+r")
    s.wait(lambda: any(r["dirty"] for r in open_rows(s) if r["name"] == name), 10, "Reverse didn't mark the file edited")


def menu_enabled(s, top: str, label: str) -> bool:
    return app.menu_item(s, top, label)["enabled"]


def modal(s, label: str | None = None):
    css = f'.modal-card[aria-label="{label}"]' if label else ".modal-card"
    return s.wait(lambda: s.exists(css) and s.find(css), 8, f"no {label or 'modal'} panel")


def modal_button(s, text: str, label: str | None = None):
    css = f'.modal-card[aria-label="{label}"] button' if label else ".modal-card button"
    b = s.by_text(text, css, exact=True)
    assert b is not None, f"no {text!r} button in {label or 'the panel'}"
    return b


def seg_labels(s, aria: str, scope: str = ".modal-card") -> list[str]:
    return s.js("const g=document.querySelector(arguments[0]+' .seg[aria-label=\"'+arguments[1]+'\"]');return g?[...g.querySelectorAll('button')].map(b=>b.innerText.trim()):null", scope, aria)


def status(s) -> str:
    return (s.text("footer.status") or "").replace("\n", " ")


# --- files on disk ---------------------------------------------------------------------------
def wav_info(path) -> dict:
    """fmt (1 PCM / 3 float / 0xFFFE extensible), channels, rate, bits, frames, cue count."""
    b = Path(path).read_bytes()
    assert b[:4] == b"RIFF" and b[8:12] == b"WAVE", f"{path} is not a WAV"
    i, out = 12, {"cues": 0}
    while i + 8 <= len(b):
        cid, size = b[i:i + 4], struct.unpack("<I", b[i + 4:i + 8])[0]
        body = b[i + 8:i + 8 + size]
        if cid == b"fmt ":
            fmt, ch, rate, _, ba, bits = struct.unpack("<HHIIHH", body[:16])
            if fmt == 0xFFFE and len(body) >= 26:
                fmt = struct.unpack("<H", body[24:26])[0]
            out.update(fmt=fmt, channels=ch, rate=rate, bits=bits, block=ba)
        elif cid == b"data":
            out["data_bytes"] = size
        elif cid == b"cue ":
            out["cues"] = struct.unpack("<I", body[:4])[0]
        i += 8 + size + (size & 1)
    out["frames"] = out["data_bytes"] // out["block"]
    return out


def flac_bits(path) -> int:
    return int(subprocess.run(["metaflac", "--show-bps", str(path)], capture_output=True, text=True, check=True).stdout.strip())


def probe(path) -> dict:
    import json
    r = subprocess.run(["ffprobe", "-v", "error", "-show_streams", "-show_format", "-of", "json", str(path)],
                       capture_output=True, text=True, check=True)
    j = json.loads(r.stdout)
    st = j["streams"][0]
    return {"codec": st["codec_name"], "channels": st["channels"], "rate": int(st["sample_rate"]),
            "bit_rate": int(j["format"].get("bit_rate", 0)), "bits": int(st.get("bits_per_raw_sample") or 0)}


def open_count(s) -> int:
    import re
    m = re.match(r"OPEN\s*(\d+)", tab_labels(s)[0], re.I)
    return int(m.group(1)) if m else 0


def open_path(s, path, wait: float = 20) -> None:
    """File ▸ Open… (Ctrl+O) with the dialog answered; waits for OPEN's count to go up."""
    n0 = open_count(s)
    s.clear_answers()
    s.answer(str(path))
    s.key("ctrl+o")
    s.wait(lambda: open_count(s) == n0 + 1, wait, f"{Path(path).name} did not open")
    s.wait(lambda: active_name(s) == Path(path).name or s.exists("canvas.wave"), 5, "not shown")
    time.sleep(0.3)


def app_streams(s) -> list[dict]:
    """Playback streams from this session's app (all on the silent sink, the guard sees to that)."""
    import audioguard

    def under(pid):
        for _ in range(64):
            if pid == s.driver.pid:
                return True
            if pid <= 1:
                return False
            pid = audioguard._ppid(pid)
        return False
    return [st for st in audioguard._streams() if st["pid"] and under(st["pid"])]


def stream_peak(s, secs: float = 0.6) -> float:
    """Peak level on the silent sink's monitor over `secs` (what the app is playing right now)."""
    import numpy as np
    r = subprocess.run(["timeout", str(secs), "parec", "--device=shinui_test_null.monitor", "--format=s16le",
                        "--channels=1", "--rate=8000", "--raw"], capture_output=True)
    a = np.frombuffer(r.stdout[: len(r.stdout) // 2 * 2], dtype="<i2")
    return float(np.abs(a).max() / 32768) if len(a) else 0.0


def big_file(seconds: int = 600) -> Path:
    """An 8-channel 16-bit file (channel 6 empty), far over a 64 MB memory limit when decoded.
    Kept between runs in e2e/out/big100/ (written in blocks: never all in memory)."""
    import numpy as np
    d = fixtures.OUT / "big100"
    p = d / f"big{seconds}.wav"
    if p.exists():
        return p
    d.mkdir(parents=True, exist_ok=True)
    rate, ch = 48000, 8
    frames = rate * seconds
    data_bytes = frames * ch * 2
    hdr = b"RIFF" + struct.pack("<I", 36 + data_bytes) + b"WAVE"
    hdr += b"fmt " + struct.pack("<IHHIIHH", 16, 1, ch, rate, rate * ch * 2, ch * 2, 16)
    hdr += b"data" + struct.pack("<I", data_bytes)
    tmp = p.with_suffix(".part")
    with open(tmp, "wb") as f:
        f.write(hdr)
        t0 = 0
        block = rate * 10
        while t0 < frames:
            n = min(block, frames - t0)
            t = (np.arange(n) + t0) / rate
            cols = [0.3 * np.sin(2 * np.pi * 110 * (k + 1) * t) for k in range(ch)]
            cols[5] = np.zeros(n)
            f.write((np.stack(cols, 1) * 32767).astype("<i2").tobytes())
            t0 += n
    tmp.rename(p)
    return p


def set_memory_limit(s, mb: int) -> None:
    app.menu(s, "File", "Settings…")
    s.wait(lambda: s.exists(".settings-card"), 5, "no Settings")
    inp = s.js("return [...document.querySelectorAll('.set-row')].find(r=>r.innerText.includes('Memory limit for opening files')).querySelector('input')")
    inp.click()
    s.key("ctrl+a")
    s.type(str(mb))
    s.key("tab")
    time.sleep(0.2)
    s.by_text("Save", ".settings-card .modal-buttons button", exact=True).click()
    s.wait(lambda: not s.exists(".settings-card"), 5, "Settings stayed open")
    time.sleep(0.3)
