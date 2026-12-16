"""Keeps test audio off the speakers.

Two layers:
1. Environment for the app and everything it starts (wd.Session): the null sink as target, and
   node.dont-fallback so a missing null sink makes a stream fail instead of falling back to the
   default device (checked 2026-12-15: without it ALSA and Pulse clients fall back).
2. A watchdog thread: every 50 ms it lists the playback streams; a stream from a process under a
   test session's WebKitWebDriver that is not on the null sink is killed at once and recorded in
   e2e/out/audio-leaks.log, and the running test fails (Session.leaks).
"""
from __future__ import annotations

import json
import subprocess
import threading
import time
from pathlib import Path

NULL = "shinui_test_null"
ENV = {
    "PIPEWIRE_NODE": NULL,
    "PULSE_SINK": NULL,
    "PIPEWIRE_PROPS": "{ target.object=" + NULL + " node.dont-fallback=true node.dont-reconnect=true }",
    "PULSE_PROP": "node.dont-fallback=true node.dont-reconnect=true",
    "SDL_AUDIODRIVER": "pulseaudio",
}
LOG = Path(__file__).resolve().parent / "out" / "audio-leaks.log"

_roots: set[int] = set()
_leaks: list[str] = []
_lock = threading.Lock()
_started = False


def ensure_null_sink() -> None:
    sinks = subprocess.run(["pactl", "list", "short", "sinks"], capture_output=True, text=True).stdout
    if NULL not in sinks:
        subprocess.run(["pactl", "load-module", "module-null-sink", f"sink_name={NULL}",
                        "sink_properties=device.description=shinui-tests"], capture_output=True)
    sinks = subprocess.run(["pactl", "list", "short", "sinks"], capture_output=True, text=True).stdout
    if NULL not in sinks:
        raise RuntimeError("the silent null sink could not be created; refusing to start the app")


def _ppid(pid: int) -> int:
    try:
        stat = Path(f"/proc/{pid}/stat").read_text()
        return int(stat.rsplit(")", 1)[1].split()[1])
    except Exception:
        return 0


def _under_test(pid: int) -> bool:
    seen = 0
    while pid > 1 and seen < 64:
        if pid in _roots:
            return True
        pid = _ppid(pid)
        seen += 1
    return False


def _streams() -> list[dict]:
    """Every playback stream now (pw-dump): node id, the process behind it, the sink nodes it
    feeds, and whether one of them is the null sink. Works for native PipeWire, ALSA and Pulse
    streams alike (pactl shows ALSA streams without a process)."""
    objs = json.loads(subprocess.run(["pw-dump"], capture_output=True, text=True).stdout or "[]")
    clients, nodes, links = {}, {}, []
    for o in objs:
        t, info = o.get("type", ""), o.get("info") or {}
        props = info.get("props") or {}
        if t.endswith(":Client"):
            clients[o["id"]] = int(props.get("application.process.id") or props.get("pipewire.sec.pid") or 0)
        elif t.endswith(":Node"):
            nodes[o["id"]] = props
        elif t.endswith(":Link"):
            links.append((info.get("output-node-id"), info.get("input-node-id")))
    null_ids = {i for i, p in nodes.items() if p.get("node.name") == NULL}
    out = []
    for i, p in nodes.items():
        if p.get("media.class") != "Stream/Output/Audio":
            continue
        pid = int(p.get("application.process.id") or 0) or clients.get(int(p.get("client.id") or -1), 0)
        targets = {b for a, b in links if a == i}
        out.append({"node": i, "pid": pid, "name": p.get("application.name") or p.get("node.name"),
                    "targets": targets, "silent": bool(targets) and targets <= null_ids})
    return out


def _loop():
    while True:
        try:
            for st in _streams():
                if not st["pid"] or not st["targets"] or st["silent"]:
                    continue
                with _lock:
                    hit = _under_test(st["pid"])
                if hit:
                    subprocess.run(["pw-cli", "destroy", str(st["node"])], capture_output=True)
                    try:
                        import os, signal
                        os.kill(st["pid"], signal.SIGSTOP)  # stop the process making sound, too
                    except Exception:
                        pass
                    msg = (f"{time.strftime('%H:%M:%S')} stopped {st['name']} (pid {st['pid']}): "
                           f"stream {st['node']} fed {sorted(st['targets'])}, not the silent sink")
                    with _lock:
                        _leaks.append(msg)
                    LOG.parent.mkdir(parents=True, exist_ok=True)
                    with LOG.open("a") as f:
                        f.write(msg + "\n")
        except Exception:
            pass
        time.sleep(0.05)


def watch(root_pid: int) -> None:
    global _started
    with _lock:
        _roots.add(root_pid)
        if not _started:
            threading.Thread(target=_loop, daemon=True).start()
            _started = True


def unwatch(root_pid: int) -> None:
    with _lock:
        _roots.discard(root_pid)


def attributed() -> list[tuple]:
    """(stream node, pid, under a test session, silent) for every playback stream: to check the guard."""
    out = []
    for st in _streams():
        with _lock:
            out.append((st["node"], st["pid"], _under_test(st["pid"]), st["silent"]))
    return out


def take_leaks() -> list[str]:
    with _lock:
        out = list(_leaks)
        _leaks.clear()
    return out
