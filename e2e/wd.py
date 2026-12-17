"""A small W3C WebDriver client that drives the release app on the virtual display :99.

WebKitWebDriver (installed with webkit2gtk) launches target/release/shinui with
TAURI_WEBVIEW_AUTOMATION=true, which lets it control the app's webviews. Every session gets a
fresh profile (XDG dirs under e2e/out/), the silent null sink, and SHINUI_TEST_DIALOGS=1 so
dialogs take scripted answers (src/dialog.ts). No downloads, no browser.
"""
from __future__ import annotations

import json
import os
import shutil
import signal
import socket
import subprocess
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
APP = ROOT / "target" / "release" / "shinui"
OUT = ROOT / "e2e" / "out"
ELEM = "element-6066-11e4-a52e-4f735466cecf"

KEY = {
    "ctrl": "", "shift": "", "alt": "", "meta": "",
    "enter": "", "esc": "", "escape": "", "backspace": "",
    "delete": "", "del": "", "tab": "", "space": "",
    "left": "", "up": "", "right": "", "down": "",
    "pageup": "", "pagedown": "", "home": "", "end": "",
    **{f"f{i}": chr(0xE031 + i - 1) for i in range(1, 13)},
}


class WDError(Exception):
    pass


def _free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


import audioguard  # noqa: E402
from audioguard import ensure_null_sink  # noqa: E402,F401


def make_profile(name: str, keep: bool = False) -> Path:
    """A clean profile: config.toml pointing at the CDP and Praat folders, the shared venv linked."""
    prof = OUT / "profiles" / name
    if prof.exists() and not keep:
        shutil.rmtree(prof)
    cfg = prof / "config" / "shinui"
    if not cfg.exists():
        (cfg / "praat").mkdir(parents=True)
        (prof / "data").mkdir()
        (prof / "cache").mkdir()
        venv = Path.home() / ".config" / "shinui" / "praat" / "pyenv"
        if venv.exists():
            (cfg / "praat" / "pyenv").symlink_to(venv)
        (cfg / "config.toml").write_text(
            f'cdp_dir = "{Path.home() / "cdp"}"\n'
            f'praat_audiotools_dir = "{ROOT / "third_party" / "praat-audiotools"}"\n'
        )
    return prof


class Element:
    def __init__(self, s: "Session", eid: str):
        self.s, self.id = s, eid

    def _p(self, suffix: str = "") -> str:
        return f"/element/{self.id}{suffix}"

    @property
    def text(self) -> str:
        return self.s._cmd("GET", self._p("/text"))

    def attr(self, name: str):
        return self.s._cmd("GET", self._p(f"/attribute/{name}"))

    def prop(self, name: str):
        return self.s._cmd("GET", self._p(f"/property/{name}"))

    def css(self, name: str):
        return self.s._cmd("GET", self._p(f"/css/{name}"))

    @property
    def rect(self) -> dict:
        return self.s._cmd("GET", self._p("/rect"))

    @property
    def displayed(self) -> bool:
        return self.s.js("const r=arguments[0].getBoundingClientRect();"
                         "return r.width>0&&r.height>0&&getComputedStyle(arguments[0]).visibility!=='hidden'", self)

    @property
    def enabled(self) -> bool:
        return self.s._cmd("GET", self._p("/enabled"))

    def find(self, css: str) -> "Element":
        return self.s._el(self.s._cmd("POST", self._p("/element"), {"using": "css selector", "value": css}))

    def find_all(self, css: str) -> list["Element"]:
        return [self.s._el(v) for v in self.s._cmd("POST", self._p("/elements"), {"using": "css selector", "value": css})]

    def scroll_into_view(self):
        self.s.js("arguments[0].scrollIntoView({block:'nearest',inline:'nearest'})", self)
        return self

    def click(self, button: int = 0, count: int = 1, dx: int = 0, dy: int = 0, mods: str = ""):
        self.scroll_into_view()
        self.s.pointer(self, button=button, count=count, dx=dx, dy=dy, mods=mods)
        return self

    def rclick(self, **kw):
        return self.click(button=2, **kw)

    def dclick(self, **kw):
        return self.click(count=2, **kw)

    def hover(self, dx: int = 0, dy: int = 0):
        self.s.actions([{"type": "pointer", "id": "m", "parameters": {"pointerType": "mouse"}, "actions": [
            {"type": "pointerMove", "duration": 0, "origin": {ELEM: self.id}, "x": dx, "y": dy}]}])
        return self

    def type(self, text: str):
        self.s._cmd("POST", self._p("/value"), {"text": text})
        return self

    def clear(self):
        self.s._cmd("POST", self._p("/clear"), {})
        return self

    def __repr__(self):
        return f"<Element {self.id}>"


class Session:
    """One app run. `profile` is reused when keep_profile is set (restart tests)."""

    def __init__(self, profile: str, keep_profile: bool = False, size=(1440, 900), env: dict | None = None):
        ensure_null_sink()
        self.prof = make_profile(profile, keep_profile)
        self.port = _free_port()
        e = {k: v for k, v in os.environ.items() if k != "WAYLAND_DISPLAY"}
        e.update(DISPLAY=os.environ.get("SHINUI_E2E_DISPLAY", ":99"), GDK_BACKEND="x11", WEBKIT_DISABLE_DMABUF_RENDERER="1",
                 XDG_CONFIG_HOME=str(self.prof / "config"), XDG_DATA_HOME=str(self.prof / "data"),
                 XDG_CACHE_HOME=str(self.prof / "cache"), TAURI_WEBVIEW_AUTOMATION="true",
                 SHINUI_TEST_DIALOGS="1")
        e.update(env or {})
        e.update(audioguard.ENV)  # last: nothing may override the silent sink
        OUT.mkdir(parents=True, exist_ok=True)
        self.log = open(OUT / f"driver-{profile}.log", "w")
        self.driver = subprocess.Popen(["WebKitWebDriver", f"--port={self.port}"], env=e,
                                       stdout=self.log, stderr=subprocess.STDOUT, start_new_session=True)
        audioguard.watch(self.driver.pid)
        for _ in range(100):
            try:
                urllib.request.urlopen(f"http://127.0.0.1:{self.port}/status", timeout=1)
                break
            except Exception:
                time.sleep(0.1)
        r = self._raw("POST", "/session", {"capabilities": {"alwaysMatch": {
            "webkitgtk:browserOptions": {"binary": str(APP), "args": []}}}})
        self.sid = r["sessionId"]
        self.main = self._cmd("GET", "/window")
        try:
            self._cmd("POST", "/window/rect", {"x": 0, "y": 0, "width": size[0], "height": size[1]})
        except WDError:
            pass
        self.wait(lambda: self.js("return !!document.querySelector('footer.status')"), 20, "app did not load")
        self.js("window.__shinuiDialogs={answers:[],log:[]}")

    # --- protocol -------------------------------------------------------------------------
    def _raw(self, method: str, path: str, body=None, timeout: float = 120):
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(f"http://127.0.0.1:{self.port}{path}", method=method, data=data,
                                     headers={"Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=timeout) as r:
                v = json.load(r)["value"]
        except urllib.error.HTTPError as err:
            try:
                v = json.load(err)["value"]
            except Exception:
                raise WDError(f"{method} {path}: HTTP {err.code}")
            raise WDError(f"{v.get('error')}: {v.get('message', '')[:300]}")
        return v

    def _cmd(self, method: str, path: str, body=None, timeout: float = 120):
        return self._raw(method, f"/session/{self.sid}{path}", body, timeout)

    def _el(self, v) -> Element:
        return Element(self, v[ELEM])

    def close(self):
        audioguard.unwatch(self.driver.pid)
        try:
            self._raw("DELETE", f"/session/{self.sid}", timeout=15)
        except Exception:
            pass
        try:
            os.killpg(self.driver.pid, signal.SIGTERM)
        except ProcessLookupError:
            pass
        try:
            self.driver.wait(5)
        except subprocess.TimeoutExpired:
            os.killpg(self.driver.pid, signal.SIGKILL)
        self.log.close()

    def __enter__(self):
        return self

    def __exit__(self, *a):
        self.close()

    # --- page ------------------------------------------------------------------------------
    def js(self, script: str, *args):
        a = [{ELEM: x.id} if isinstance(x, Element) else x for x in args]
        v = self._cmd("POST", "/execute/sync", {"script": script, "args": a})
        return self._wrap(v)

    def js_async(self, script: str, *args, timeout: float = 60):
        """script ends by calling arguments[arguments.length-1](result)."""
        self._cmd("POST", "/timeouts", {"script": int(timeout * 1000)})
        a = [{ELEM: x.id} if isinstance(x, Element) else x for x in args]
        return self._wrap(self._cmd("POST", "/execute/async", {"script": script, "args": a}, timeout + 10))

    def _wrap(self, v):
        if isinstance(v, dict) and ELEM in v:
            return self._el(v)
        if isinstance(v, list):
            return [self._wrap(x) for x in v]
        return v

    def find(self, css: str) -> Element:
        return self._el(self._cmd("POST", "/element", {"using": "css selector", "value": css}))

    def find_all(self, css: str) -> list[Element]:
        return [self._el(v) for v in self._cmd("POST", "/elements", {"using": "css selector", "value": css})]

    def exists(self, css: str) -> bool:
        return bool(self.js("return !!document.querySelector(arguments[0])", css))

    def text(self, css: str) -> str:
        return self.js("const e=document.querySelector(arguments[0]);return e?e.innerText:null", css)

    def texts(self, css: str) -> list[str]:
        return self.js("return [...document.querySelectorAll(arguments[0])].map(e=>e.innerText)", css)

    def by_text(self, text: str, css: str = "*", exact: bool = False) -> Element | None:
        """The innermost visible element matching css whose text is (or contains) text."""
        return self.js("""
            const [t, css, exact] = arguments; let best = null;
            for (const e of document.querySelectorAll(css)) {
              const s = (e.innerText || '').trim(); const r = e.getBoundingClientRect();
              if (!r.width || !r.height) continue;
              if (exact ? s === t : s.includes(t)) { if (!best || best.contains(e)) best = e; }
            }
            return best;""", text, css, exact)

    def wait(self, cond, timeout: float = 10, msg: str = "timed out", every: float = 0.1):
        end = time.time() + timeout
        last = None
        while time.time() < end:
            try:
                last = cond()
                if last:
                    return last
            except WDError:
                pass
            time.sleep(every)
        raise AssertionError(f"{msg} (after {timeout}s)")

    def wait_text(self, text: str, css: str = "body", timeout: float = 10) -> Element:
        return self.wait(lambda: self.by_text(text, css), timeout, f"no {css} with text {text!r}")

    def shot(self, name: str) -> Path:
        import base64
        p = OUT / "shots" / f"{name}.png"
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_bytes(base64.b64decode(self._cmd("GET", "/screenshot")))
        return p

    # --- input -----------------------------------------------------------------------------
    def actions(self, seq: list):
        self._cmd("POST", "/actions", {"actions": seq})
        self._cmd("DELETE", "/actions")

    def _mods(self, mods: str, down: bool):
        return [{"type": "keyDown" if down else "keyUp", "value": KEY[m]} for m in mods.lower().split("+") if m]

    def pointer(self, target=None, button=0, count=1, dx=0, dy=0, mods="", x=None, y=None):
        if isinstance(target, Element):
            move = {"type": "pointerMove", "duration": 0, "origin": {ELEM: target.id}, "x": dx, "y": dy}
        else:
            move = {"type": "pointerMove", "duration": 0, "origin": "viewport", "x": int(x), "y": int(y)}
        ptr = [move]
        for _ in range(count):
            ptr += [{"type": "pointerDown", "button": button}, {"type": "pause", "duration": 30},
                    {"type": "pointerUp", "button": button}]
        keys = self._mods(mods, True)
        seq = [{"type": "pointer", "id": "m", "parameters": {"pointerType": "mouse"},
                "actions": [{"type": "pause", "duration": 0}] * len(keys) + ptr}]
        if keys:
            seq.insert(0, {"type": "key", "id": "k", "actions": keys + [{"type": "pause", "duration": 0}] * len(ptr) + self._mods(mods, False)})
        self.actions(seq)

    def click_at(self, x, y, button=0, count=1, mods=""):
        self.pointer(None, button, count, mods=mods, x=x, y=y)

    def drag(self, src, to, steps: int = 8, button: int = 0, mods: str = ""):
        """Drag from an Element (centre) or (x, y) to an Element or (x, y), in viewport pixels."""
        def pt(t):
            if isinstance(t, Element):
                r = t.rect
                return r["x"] + r["width"] / 2, r["y"] + r["height"] / 2
            return t
        (x0, y0), (x1, y1) = pt(src), pt(to)
        acts = [{"type": "pointerMove", "duration": 0, "origin": "viewport", "x": int(x0), "y": int(y0)},
                {"type": "pointerDown", "button": button}]
        for i in range(1, steps + 1):
            acts.append({"type": "pointerMove", "duration": 20, "origin": "viewport",
                         "x": int(x0 + (x1 - x0) * i / steps), "y": int(y0 + (y1 - y0) * i / steps)})
        acts.append({"type": "pointerUp", "button": button})
        seq = [{"type": "pointer", "id": "m", "parameters": {"pointerType": "mouse"}, "actions": acts}]
        if mods:
            k = self._mods(mods, True)
            seq[0]["actions"] = [{"type": "pause", "duration": 0}] * len(k) + acts
            seq.insert(0, {"type": "key", "id": "k", "actions": k + [{"type": "pause", "duration": 0}] * len(acts) + self._mods(mods, False)})
        self.actions(seq)

    def xdrag(self, src, to, steps: int = 10, before_drop=None):
        """A drag with real X events (xdotool), for HTML5 drag and drop, which WebDriver's
        synthetic pointer doesn't start. The window sits at the screen's origin (no WM on Xvfb),
        and the window being driven must be the top one."""
        def pt(t):
            if isinstance(t, Element):
                r = t.rect
                return int(r["x"] + r["width"] / 2), int(r["y"] + r["height"] / 2)
            return int(t[0]), int(t[1])
        (x0, y0), (x1, y1) = pt(src), pt(to)
        wr = self._cmd("GET", "/window/rect")
        x0, x1, y0, y1 = x0 + wr["x"], x1 + wr["x"], y0 + wr["y"], y1 + wr["y"]
        env = {**os.environ, "DISPLAY": os.environ.get("SHINUI_E2E_DISPLAY", ":99")}
        subprocess.run(["xdotool", "mousemove", str(x0), str(y0), "mousedown", "1"], env=env)
        for i in range(1, steps + 1):
            subprocess.run(["xdotool", "mousemove", str(x0 + (x1 - x0) * i // steps), str(y0 + (y1 - y0) * i // steps)], env=env)
            time.sleep(0.04)
        if before_drop:
            time.sleep(0.2)
            before_drop()
        subprocess.run(["xdotool", "mouseup", "1"], env=env)
        time.sleep(0.3)

    def wheel(self, target, dy=0, dx=0, mods=""):
        r = target.rect if isinstance(target, Element) else {"x": target[0], "y": target[1], "width": 0, "height": 0}
        x, y = int(r["x"] + r["width"] / 2), int(r["y"] + r["height"] / 2)
        seq = [{"type": "wheel", "id": "w", "actions": [
            {"type": "scroll", "x": x, "y": y, "deltaX": dx, "deltaY": dy, "origin": "viewport"}]}]
        if mods:
            k = self._mods(mods, True)
            seq[0]["actions"] = [{"type": "pause", "duration": 0}] * len(k) + seq[0]["actions"]
            seq.insert(0, {"type": "key", "id": "k", "actions": k + [{"type": "pause", "duration": 0}] + self._mods(mods, False)})
        self.actions(seq)

    def key(self, combo: str, repeat: int = 1):
        """'ctrl+shift+s', 'f2', 'a', 'shift+left'. A single character is typed as itself."""
        parts = combo.split("+") if len(combo) > 1 else [combo]
        *mods, last = parts
        k = KEY.get(last.lower(), last)
        acts = []
        for m in mods:
            acts.append({"type": "keyDown", "value": KEY[m.lower()]})
        for _ in range(repeat):
            acts += [{"type": "keyDown", "value": k}, {"type": "keyUp", "value": k}]
        for m in reversed(mods):
            acts.append({"type": "keyUp", "value": KEY[m.lower()]})
        self.actions([{"type": "key", "id": "k", "actions": acts}])

    def type(self, text: str):
        acts = []
        for ch in text:
            acts += [{"type": "keyDown", "value": ch}, {"type": "keyUp", "value": ch}]
        self.actions([{"type": "key", "id": "k", "actions": acts}])

    # --- windows ---------------------------------------------------------------------------
    def handles(self) -> list[str]:
        return self._cmd("GET", "/window/handles")

    def switch(self, handle: str):
        self._cmd("POST", "/window", {"handle": handle})

    def switch_main(self):
        self.switch(self.main)

    # --- dialogs (src/dialog.ts) -------------------------------------------------------------
    def answer(self, *answers):
        """Queue answers for the next dialogs (a path, a list of paths, True/False, a button label)."""
        self.js("(window.__shinuiDialogs ??= {answers:[],log:[]}).answers.push(...arguments)", *answers)

    def clear_answers(self):
        self.js("(window.__shinuiDialogs ??= {answers:[],log:[]}).answers=[]")

    def dialogs(self, clear: bool = True) -> list[dict]:
        log = self.js("const d=window.__shinuiDialogs;if(!d)return[];const l=d.log;if(arguments[0])d.log=[];return l", clear)
        return log or []

    # --- app ---------------------------------------------------------------------------------
    def invoke(self, cmd: str, args: dict | None = None, timeout: float = 120):
        """Call a Tauri command the way the app does; returns its value or raises with its error."""
        r = self.js_async("""const done=arguments[arguments.length-1];
            window.__TAURI_INTERNALS__.invoke(arguments[0], arguments[1]||{})
              .then(v=>done({ok:v}), e=>done({err:String(e)}));""", cmd, args or {}, timeout=timeout)
        if "err" in r:
            raise WDError(f"{cmd}: {r['err']}")
        return r.get("ok")
