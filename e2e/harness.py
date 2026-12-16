"""The @check decorator and shared helpers for the test files."""
from __future__ import annotations

from dataclasses import dataclass
from typing import Callable

REGISTRY: list["Test"] = []


class Partial(Exception):
    """Raised when only part of a checklist line can be checked; the message says which part."""


@dataclass
class Test:
    fn: Callable
    section: str
    prefix: str
    sub: str | None
    timeout: int
    fresh: bool
    fresh_after_fail: bool
    close_after: bool


def check(section: str, prefix: str, sub: str | None = None, timeout: int = 60, fresh: bool = False,
          fresh_after_fail: bool = True, close_after: bool = False):
    """Ties a test to the checklist line in `section` starting with `prefix`.
    fresh: start a new app session (fresh profile) for this test."""
    def deco(fn):
        REGISTRY.append(Test(fn, section, prefix, sub, timeout, fresh, fresh_after_fail, close_after))
        return fn
    return deco


def eq(a, b, what: str = ""):
    assert a == b, f"{what}: expected {b!r}, got {a!r}" if what else f"expected {b!r}, got {a!r}"


def has(hay, needle, what: str = ""):
    assert needle in hay, f"{what}: {needle!r} not in {hay!r}" if what else f"{needle!r} not in {hay!r}"
