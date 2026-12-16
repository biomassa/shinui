"""Test audio, generated fresh into e2e/out/fixtures/ (never the user's files)."""
from __future__ import annotations

import shutil
import struct
import subprocess
from pathlib import Path

import numpy as np

from wd import OUT

import os

FIX = OUT / "fixtures" / os.environ.get("SHINUI_E2E_DISPLAY", ":99").lstrip(":")
RATE = 48000


def write_wav(path: Path, data: np.ndarray, rate: int = RATE, bits: int = 16, float_: bool = False,
              cues: list[tuple[int, str]] | None = None) -> Path:
    """data: (frames, channels) in -1..1."""
    if data.ndim == 1:
        data = data[:, None]
    frames, ch = data.shape
    if float_:
        raw = data.astype("<f4").tobytes()
        fmt, bits = 3, 32
    elif bits == 16:
        raw = (np.clip(data, -1, 1) * 32767).astype("<i2").tobytes()
        fmt = 1
    elif bits == 24:
        v = (np.clip(data, -1, 1) * 8388607).astype("<i4").reshape(-1)
        b = v.view(np.uint8).reshape(-1, 4)[:, :3]
        raw = b.tobytes()
        fmt = 1
    else:
        raise ValueError(bits)
    ba = ch * bits // 8
    chunks = [b"fmt " + struct.pack("<IHHIIHH", 16, fmt, ch, rate, rate * ba, ba, bits)]
    chunks.append(b"data" + struct.pack("<I", len(raw)) + raw + (b"\0" if len(raw) % 2 else b""))
    if cues:
        cue = struct.pack("<I", len(cues))
        for i, (pos, _) in enumerate(cues, 1):
            cue += struct.pack("<II4sIII", i, pos, b"data", 0, 0, pos)
        chunks.append(b"cue " + struct.pack("<I", len(cue)) + cue)
        adtl = b"adtl"
        for i, (_, name) in enumerate(cues, 1):
            t = name.encode() + b"\0"
            if len(t) % 2:
                t += b"\0"
            adtl += b"labl" + struct.pack("<II", 4 + len(t), i) + t
        chunks.append(b"LIST" + struct.pack("<I", len(adtl)) + adtl)
    body = b"WAVE" + b"".join(chunks)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(b"RIFF" + struct.pack("<I", len(body)) + body)
    return path


def tone(sec: float, hz: float = 220, ch: int = 1, amp: float = 0.5, rate: int = RATE) -> np.ndarray:
    t = np.arange(int(sec * rate)) / rate
    cols = [amp * np.sin(2 * np.pi * hz * (k + 1) * t) for k in range(ch)]
    return np.stack(cols, 1)


def bursts(sec: float = 4.0, every: float = 0.5, ch: int = 1, rate: int = RATE) -> np.ndarray:
    """Short tone bursts with silence between: clear transients and rising edges."""
    n = int(sec * rate)
    out = np.zeros((n, ch))
    t = np.arange(int(0.12 * rate)) / rate
    b = 0.7 * np.sin(2 * np.pi * 440 * t) * np.exp(-t * 20)
    for start in np.arange(0.25, sec - 0.2, every):
        i = int(start * rate)
        out[i:i + len(b), :] = b[:, None]
    return out


def make_all(clean: bool = True) -> dict[str, Path]:
    if clean and FIX.exists():
        shutil.rmtree(FIX)
    FIX.mkdir(parents=True, exist_ok=True)
    rng = np.random.default_rng(1)
    f = {}
    f["mono"] = write_wav(FIX / "mono.wav", tone(3, 220, 1))
    st = np.concatenate([tone(3, 220, 1), tone(3, 330, 1)], 1)
    f["stereo"] = write_wav(FIX / "b.wav", st)
    f["stereo24"] = write_wav(FIX / "st24.wav", st, bits=24)
    f["float"] = write_wav(FIX / "fl32.wav", st, float_=True)
    f["quad"] = write_wav(FIX / "four.wav", tone(2, 200, 4))
    eight = tone(2, 150, 8)
    eight[:, 5] = 0.0  # one empty channel
    f["eight"] = write_wav(FIX / "eight.wav", eight)
    f["bursts"] = write_wav(FIX / "bursts.wav", bursts())
    f["markers"] = write_wav(FIX / "markers.wav", tone(4, 220, 2),
                             cues=[(RATE, "One"), (2 * RATE, "Two"), (3 * RATE, "Three")])
    f["rate441"] = write_wav(FIX / "r441.wav", tone(2, 220, 1, rate=44100), rate=44100)
    f["odd_rate"] = write_wav(FIX / "r96k.wav", tone(1, 220, 2, rate=96000), rate=96000)
    t = np.arange(int(3 * RATE)) / RATE
    f0 = 150 * (1 + 0.05 * np.sin(2 * np.pi * 5 * t))
    ph = 2 * np.pi * np.cumsum(f0) / RATE
    voice = sum((0.6 / k) * np.sin(k * ph) for k in range(1, 12)) * 0.5
    f["voice"] = write_wav(FIX / "voice.wav", voice[:, None])
    f["noise"] = write_wav(FIX / "noise.wav", 0.3 * rng.standard_normal((RATE * 2, 2)))
    f["long"] = write_wav(FIX / "long.wav", tone(150, 110, 2, amp=0.2))  # > 2 min
    subprocess.run(["flac", "-s", "-f", "-o", str(FIX / "b.flac"), str(f["stereo"])], check=True)
    f["flac"] = FIX / "b.flac"
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(f["stereo"]), str(FIX / "b.aiff")], check=True)
    f["aiff"] = FIX / "b.aiff"
    # a folder of short recordings, for corpus pickers
    corp = FIX / "corpus"
    corp.mkdir()
    for k in range(6):
        write_wav(corp / f"c{k}.wav", tone(1.5, 110 * (k + 1), 1) + 0.05 * rng.standard_normal((int(1.5 * RATE), 1)))
    f["corpus"] = corp
    # a browse folder with a hidden file and a non-audio file
    br = FIX / "browse"
    (br / "sub").mkdir(parents=True)
    for name in ("a.wav", "b.wav"):
        shutil.copy(f["stereo"], br / name)
    shutil.copy(f["flac"], br / "c.flac")
    shutil.copy(f["aiff"], br / "d.aiff")
    (br / "notes.txt").write_text("x")
    shutil.copy(f["stereo"], br / ".hidden.wav")
    f["browse"] = br
    return f
