#!/usr/bin/env python3
"""Run the automated checklist tests.

    python3 e2e/run.py                 # every test file
    python3 e2e/run.py s15 s16         # only tests/test_s15*.py, test_s16*.py
    python3 e2e/run.py s15 -k chips    # only tests whose name contains "chips"

Each tests/test_*.py file runs in its own app session (fresh profile). A test is a function
decorated with @check(section, text-prefix): it passes when it returns, fails on an
AssertionError (or any error), and is "partial" when it raises Partial("what was checked").
Results are merged into e2e/results.json after every test (older results for other items are
kept), then docs/AUTO-TEST-RESULTS.md is rewritten.
"""
from __future__ import annotations

import importlib.util
import json
import signal
import sys
import time
import traceback
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import checklist  # noqa: E402
from harness import REGISTRY, Partial  # noqa: E402
from wd import Session  # noqa: E402

RESULTS_DIR = HERE / "results"


class Timeout(Exception):
    pass


def _alarm(*_):
    raise Timeout()


def _path(stem: str) -> Path:
    RESULTS_DIR.mkdir(exist_ok=True)
    return RESULTS_DIR / f"{stem}.json"


def load_results(stem: str) -> dict:
    p = _path(stem)
    return json.loads(p.read_text()) if p.exists() else {}


def save_results(res: dict, stem: str):
    _path(stem).write_text(json.dumps(res, indent=1, ensure_ascii=False, sort_keys=True))


def main(argv: list[str]):
    kw = argv[argv.index("-k") + 1] if "-k" in argv else None
    sel = [a for i, a in enumerate(argv) if not a.startswith("-") and (i == 0 or argv[i - 1] != "-k")]
    files = sorted((HERE / "tests").glob("test_*.py"))
    if sel:
        files = [f for f in files if any(f.stem.startswith("test_" + s) for s in sel)]
    signal.signal(signal.SIGALRM, _alarm)
    for f in files:
        REGISTRY.clear()
        spec = importlib.util.spec_from_file_location(f.stem, f)
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        tests = [t for t in REGISTRY if not kw or kw in t.fn.__name__]
        if not tests:
            continue
        print(f"== {f.name}: {len(tests)} tests", flush=True)
        res = load_results(f.stem)
        s = None
        for t in tests:
            item = checklist.find(t.section, t.prefix, t.sub)
            if s is None or t.fresh:
                if s:
                    s.close()
                try:
                    s = Session(getattr(mod, "PROFILE", f.stem))
                    if hasattr(mod, "setup"):
                        mod.setup(s)
                except Exception as e:
                    res[item.id] = {"status": "error", "detail": f"session start: {e}", "test": f"{f.stem}.{t.fn.__name__}",
                                    "text": item.text, "when": time.strftime("%Y-%m-%d %H:%M")}
                    save_results(res, f.stem)
                    s = None
                    continue
            t0 = time.time()
            signal.alarm(t.timeout)
            try:
                t.fn(s)
                status, detail = "pass", ""
            except Partial as p:
                status, detail = "partial", str(p)
            except Timeout:
                status, detail = "error", f"timed out after {t.timeout}s"
            except AssertionError as e:
                status, detail = "fail", str(e) or traceback.format_exc(limit=2)
            except Exception as e:
                status, detail = "error", f"{type(e).__name__}: {e}"
            finally:
                signal.alarm(0)
            import audioguard
            leaks = audioguard.take_leaks()
            if leaks:
                status, detail = "error", "AUDIO LEAK (stream killed): " + "; ".join(leaks) + (f" | {detail}" if detail else "")
            if status in ("fail", "error"):
                try:
                    detail += f"  [shot: {s.shot(f'{f.stem}.{t.fn.__name__}').name}]"
                except Exception:
                    pass
                if t.fresh_after_fail:
                    s.close()
                    s = None
            res[item.id] = {"status": status, "detail": detail, "test": f"{f.stem}.{t.fn.__name__}",
                            "text": item.text, "when": time.strftime("%Y-%m-%d %H:%M"),
                            "secs": round(time.time() - t0, 1)}
            save_results(res, f.stem)
            print(f"  {status:7} {t.fn.__name__}  {detail[:160]}", flush=True)
            if s is not None and t.close_after:
                s.close()
                s = None
        if s:
            s.close()
    import report
    report.write()


if __name__ == "__main__":
    main(sys.argv[1:])
