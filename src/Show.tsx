// Solid's <Show>, except that the value given to a function child never goes stale. Solid's own
// throws "Stale read from <Show>" when something inside reads the value while the panel closes;
// the panel then stays on screen, dead (the node window's curve panel after dragging a point,
// 2026-12-22). Here the child keeps the last value until it is removed. Use this one everywhere.
import { createMemo, untrack, type Accessor, type JSX } from "solid-js";

export function Show<T>(props: {
  when: T | undefined | null | false;
  keyed?: boolean;
  fallback?: JSX.Element;
  children: JSX.Element | ((value: Accessor<NonNullable<T>>) => JSX.Element);
}): JSX.Element {
  const value = createMemo(() => props.when);
  const held = createMemo<unknown>((last) => value() || last);
  const open = createMemo(() => !!value());
  return createMemo(() => {
    if (!(props.keyed ? value() : open())) return props.fallback;
    const child = props.children;
    return typeof child === "function" && child.length > 0
      ? untrack(() => (child as (v: Accessor<unknown>) => JSX.Element)(held))
      : (child as JSX.Element);
  }) as unknown as JSX.Element;
}
