// A number as one bar (decided 2026-12-08, the app's number control everywhere): the name on the
// left, the value on the right, the bar filled to the value. Drag sideways to change it (Shift:
// 10× finer), double-click to type (Enter keeps, Esc drops). Without a range the bar stays empty
// and a drag is scaled to the default (decided 2026-12-21): 100 px ≈ the default's size, rounded
// to that resolution while dragging. A drag holds the pointer (pointer lock), so it can go on
// past the screen's edge; the pointer comes back where the drag began.
import { C } from "./theme";
import { createSignal } from "solid-js";
import { Show } from "./Show";

export default function BarField(props: {
  name: string;
  value: number;
  min: number | null;
  max: number | null;
  step: number | null;
  integer: boolean;
  /** Log scale for the fill and for dragging (a positive range only). */
  exponential: boolean;
  title?: string;
  onChange: (v: number) => void;
  /** Shown after the value, e.g. "%" (a node's length as % of its input). */
  suffix?: string;
  /** Ctrl+click: back to the default (decided 2026-12-08). */
  onReset?: () => void;
  /** The setting's default: how fast a drag without a range goes. */
  scale?: number | null;
}) {
  const [typing, setTyping] = createSignal(false);
  let bar!: HTMLDivElement;
  const bounded = () => props.min !== null && props.max !== null && isFinite(props.min) && isFinite(props.max) && props.max > props.min;
  const log = () => bounded() && props.exponential && props.min! > 0;
  const toPos = (x: number) => (log() ? Math.log(x / props.min!) / Math.log(props.max! / props.min!) : (x - props.min!) / (props.max! - props.min!));
  const fromPos = (t: number) => (log() ? props.min! * Math.pow(props.max! / props.min!, t) : props.min! + t * (props.max! - props.min!));
  const clean = (x: number) => {
    if (props.min !== null && isFinite(props.min)) x = Math.max(props.min, x);
    if (props.max !== null && isFinite(props.max)) x = Math.min(props.max, x);
    if (props.integer) x = Math.round(x);
    return +x.toPrecision(6);
  };
  const shown = () => {
    const v = props.value;
    if (props.integer) return String(Math.round(v));
    const a = Math.abs(v);
    return String(+v.toPrecision(a >= 100 ? 5 : 4));
  };

  function onDown(e: MouseEvent) {
    if (e.button !== 0 || typing() || e.detail > 1) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.ctrlKey || e.metaKey) {
      props.onReset?.();
      return;
    }
    const width = Math.max(60, bar.clientWidth);
    let last = e.clientX;
    let started = false;
    // Bounded: position along the bar; unbounded: scaled to the default.
    let pos = bounded() ? Math.min(1, Math.max(0, toPos(props.value))) : 0;
    let raw = props.value;
    // Per pixel without a range: a hundredth of the default; with a default of 0, ten steps
    // (or a hundredth); whole numbers at least a tenth, so 10 px moves one.
    const perPx = () => {
      const d = Math.abs(props.scale ?? 0);
      const base = d > 0 ? d / 100 : props.step && props.step > 0 ? props.step * 10 : 0.01;
      return props.integer ? Math.max(base, 0.1) : base;
    };
    const move = (ev: MouseEvent) => {
      const locked = document.pointerLockElement === bar;
      const dx = locked ? ev.movementX : ev.clientX - last;
      last = ev.clientX;
      if (!started) {
        if (Math.abs(ev.clientX - e.clientX) < 3 && !locked) return;
        started = true;
        // Held for the drag: it goes on past the screen's edge. Not on a plain click, so
        // double-click to type still works.
        try {
          void (bar.requestPointerLock() as unknown as Promise<void> | undefined)?.catch?.(() => {});
        } catch {
          /* not offered: the drag stops at the edge */
        }
      }
      const k = ev.shiftKey ? 0.1 : 1;
      if (bounded()) {
        pos = Math.min(1, Math.max(0, pos + (dx / width) * k));
        props.onChange(clean(fromPos(pos)));
      } else {
        const unit = perPx() * k;
        raw += dx * unit;
        // Rounded to the drag's resolution: 1.2 per px gives whole numbers.
        const res = Math.pow(10, Math.floor(Math.log10(unit)));
        props.onChange(clean(Math.round(raw / res) * res));
      }
    };
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      if (document.pointerLockElement === bar) document.exitPointerLock();
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  }

  return (
    <div
      ref={bar}
      class="bar-field"
      classList={{ unbounded: !bounded() }}
      title={props.title}
      role="slider"
      aria-label={props.name}
      aria-valuenow={props.value}
      onMouseDown={onDown}
      onDblClick={(e) => {
        e.stopPropagation();
        setTyping(true);
      }}
    >
      <Show when={bounded()}>
        <div class="bar-fill" style={{ width: `${Math.min(1, Math.max(0, toPos(props.value))) * 100}%` }} />
      </Show>
      <span class="bar-name">{props.name}</span>
      <span class="bar-value">
        {shown()}
        {props.suffix ? ` ${props.suffix}` : ""}
      </span>
      <Show when={typing()}>
        <input
          class="bar-input"
          ref={(el) =>
            setTimeout(() => {
              el.focus();
              el.select();
            })
          }
          value={shown()}
          onMouseDown={(e) => e.stopPropagation()}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Enter") e.currentTarget.blur();
            if (e.key === "Escape") {
              e.currentTarget.dataset.cancel = "1";
              e.currentTarget.blur();
            }
          }}
          onBlur={(e) => {
            const x = parseFloat(e.currentTarget.value.replace(",", "."));
            if (!e.currentTarget.dataset.cancel && !isNaN(x)) props.onChange(clean(x));
            setTyping(false);
          }}
        />
      </Show>
    </div>
  );
}

/** A setting driven by a curve (M3, decided 2026-12-08): the curve inside the bar and the range
 * it sweeps, "min → max". Drag in the left or right half moves that end (Shift: finer),
 * double-click there to type it, Ctrl+click flips the curve (invert), a plain click opens the
 * curve's editor when it has one. */
export function EnvBar(props: {
  name: string;
  value: { name: string; min: number; max: number; invert: boolean; restore?: number };
  curve: [number, number][];
  bounds: [number, number];
  integer: boolean;
  onChange: (v: { name: string; min: number; max: number; invert: boolean; restore?: number }) => void;
  onOpen: () => void;
}) {
  const [typing, setTyping] = createSignal<"min" | "max" | null>(null);
  let bar!: HTMLDivElement;
  const fmt = (x: number) => (props.integer ? String(Math.round(x)) : String(+x.toPrecision(4)));
  const clamp = (x: number) => {
    const [lo, hi] = props.bounds;
    x = Math.min(hi, Math.max(lo, x));
    return props.integer ? Math.round(x) : +x.toPrecision(6);
  };
  const end = (e: MouseEvent): "min" | "max" => {
    const r = bar.getBoundingClientRect();
    return e.clientX - r.left < r.width / 2 ? "min" : "max";
  };
  const line = () => {
    const w = 1000;
    return props.curve.map(([t, v]) => `${t * w},${(props.value.invert ? v : 1 - v) * 100}`).join(" ");
  };

  function onDown(e: MouseEvent) {
    if (e.button !== 0 || typing() || e.detail > 1) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.ctrlKey || e.metaKey) {
      props.onChange({ ...props.value, invert: !props.value.invert });
      return;
    }
    const which = end(e);
    const width = Math.max(60, bar.clientWidth);
    const span = props.bounds[1] - props.bounds[0];
    let last = e.clientX;
    let moved = false;
    let val = props.value[which];
    const move = (ev: MouseEvent) => {
      const dx = ev.clientX - last;
      last = ev.clientX;
      if (Math.abs(dx) > 0) moved = true;
      val += (dx / width) * span * (ev.shiftKey ? 0.1 : 1);
      props.onChange({ ...props.value, [which]: clamp(val) });
    };
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      if (!moved) props.onOpen();
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  }

  return (
    <div
      ref={bar}
      class="bar-field env-bar"
      role="group"
      aria-label={props.name}
      onMouseDown={onDown}
      onDblClick={(e) => {
        e.stopPropagation();
        setTyping(end(e));
      }}
    >
      <svg class="env-bar-curve" viewBox="0 0 1000 100" preserveAspectRatio="none">
        <polyline points={line()} fill="none" stroke={C.yellow} stroke-width="2" vector-effect="non-scaling-stroke" />
      </svg>
      <span class="bar-name">{props.name}</span>
      <span class="bar-value">
        {fmt(props.value.min)} → {fmt(props.value.max)}
      </span>
      <Show when={typing()}>
        {(which) => (
          <input
            class="bar-input"
            ref={(el) =>
              setTimeout(() => {
                el.focus();
                el.select();
              })
            }
            value={fmt(props.value[which()])}
            onMouseDown={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Enter") e.currentTarget.blur();
              if (e.key === "Escape") {
                e.currentTarget.dataset.cancel = "1";
                e.currentTarget.blur();
              }
            }}
            onBlur={(e) => {
              const x = parseFloat(e.currentTarget.value.replace(",", "."));
              if (!e.currentTarget.dataset.cancel && !isNaN(x)) props.onChange({ ...props.value, [which()]: clamp(x) });
              setTyping(null);
            }}
          />
        )}
      </Show>
    </div>
  );
}
