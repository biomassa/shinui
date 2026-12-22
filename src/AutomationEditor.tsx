// The big automation editor, drawn over the waveform across the selection (decided
// 2026-12-07). Click adds a point, drag moves it (the value shows while dragging), double-click
// or Delete removes it, Shift+drag moves finely, Ctrl snaps (time to the ruler's ticks, value to
// tenths of the range). Bar: name, range, Remove automation, Cancel, Done. Esc cancels, Enter
// finishes. Points are (seconds from the selection's start, value), CDP's breakpoint format.
import { createSignal, For, onCleanup, onMount } from "solid-js";
import { Show } from "./Show";

export interface AutomationSpec {
  name: string;
  min: number;
  max: number;
  exponential: boolean;
  integer: boolean;
  points: [number, number][];
  /** Length of the selection the curve spans, in seconds (an own-time curve: its length). */
  duration: number;
  /** False for a curve-only parameter: there's no number to go back to. */
  removable?: boolean;
  /** The curve keeps its own time (a pattern, one event, one impulse): it gets its own ruler and
   * a Length, and its last point's time is free; it isn't drawn against the selection. */
  ownTime?: boolean;
  /** Both end points' values are fixed at this (Crystal's event envelope starts and ends at 0). */
  pinEnds?: number;
  /** Render: applies the points and renders the preview, keeping the editor open. */
  render?: (points: [number, number][]) => void;
}

export default function AutomationEditor(props: {
  spec: AutomationSpec;
  /** Pixel x of the selection's start and end inside the overlay, and the overlay's size. */
  x0: number;
  x1: number;
  width: number;
  height: number;
  /** The ruler's tick step in seconds, for Ctrl-snapping. */
  tick: number;
  onDone: (points: [number, number][]) => void;
  onCancel: () => void;
  onRemove: () => void;
}) {
  const s = props.spec;
  const own = !!s.ownTime;
  const [pts, setPts] = createSignal<[number, number][]>(s.points.map((p) => [p[0], p[1]] as [number, number]));
  const [sel, setSel] = createSignal<number | null>(null);
  const [drag, setDrag] = createSignal<number | null>(null);
  const PAD = 14;
  const top = 34; // below the bar
  const h = () => props.height - top - PAD;
  const log = s.exponential && s.min > 0;

  // An own-time curve spans its own axis across the overlay, 0 to a bit past its length.
  const len = () => (own ? pts()[pts().length - 1][0] : s.duration);
  const [axis, setAxis] = createSignal(own ? niceCeil(s.duration * 1.25) : s.duration);
  const X0 = () => (own ? 56 : props.x0);
  const X1 = () => (own ? props.width - 28 : props.x1);
  const tx = (t: number) => X0() + (t / Math.max(1e-9, axis())) * (X1() - X0());
  const xt = (x: number) => ((x - X0()) / Math.max(1, X1() - X0())) * axis();
  const vy = (v: number) => {
    const f = log ? Math.log(v / s.min) / Math.log(s.max / s.min) : (v - s.min) / (s.max - s.min || 1);
    return top + (1 - Math.min(1, Math.max(0, f))) * h();
  };
  const yv = (y: number) => {
    const f = 1 - Math.min(1, Math.max(0, (y - top) / h()));
    let v = log ? s.min * Math.pow(s.max / s.min, f) : s.min + f * (s.max - s.min);
    if (s.integer) v = Math.round(v);
    return v;
  };
  const fmt = (v: number) => (s.integer ? String(Math.round(v)) : Math.abs(v) >= 100 ? v.toFixed(1) : v.toFixed(2));

  function snap(t: number, v: number, ctrl: boolean): [number, number] {
    if (!ctrl) return [t, v];
    const tick = props.tick > 0 ? props.tick : s.duration / 10;
    const step = (s.max - s.min) / 10;
    return [Math.round(t / tick) * tick, s.integer ? Math.round(v) : s.min + Math.round((v - s.min) / step) * step];
  }

  /** Keeps points in time order, the ends pinned to the selection's start and end. */
  function clampTime(i: number, t: number, list: [number, number][]) {
    if (i === 0) return 0;
    if (i === list.length - 1) return own ? Math.min(axis(), Math.max(list[i - 1][0] + 1e-3, t)) : s.duration;
    const lo = list[i - 1][0] + 1e-4;
    const hi = list[i + 1][0] - 1e-4;
    return Math.min(hi, Math.max(lo, t));
  }

  let svg!: SVGSVGElement;
  const local = (e: MouseEvent) => {
    const r = svg.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top] as const;
  };

  function onDown(e: MouseEvent) {
    if (e.button !== 0) return;
    const [x, y] = local(e);
    if (y < top) return;
    const list = pts();
    const hit = list.findIndex(([t, v]) => Math.hypot(tx(t) - x, vy(v) - y) <= 8);
    if (hit >= 0) {
      setSel(hit);
      setDrag(hit);
    } else if (x >= props.x0 && x <= props.x1) {
      // Click on empty space adds a point.
      let [t, v] = snap(xt(x), yv(y), e.ctrlKey);
      if (own && t >= len()) return; // past the end: drag the last point to lengthen
      const i = list.findIndex(([pt]) => pt > t);
      const at = i < 0 ? list.length : Math.max(1, i);
      const next = [...list];
      t = Math.min(len() - 1e-4, Math.max(1e-4, t));
      next.splice(at, 0, [t, v]);
      setPts(next);
      setSel(at);
      setDrag(at);
    }
    let lastY = y, lastX = x;
    const move = (ev: MouseEvent) => {
      const i = drag();
      if (i === null) return;
      const [mx, my] = local(ev);
      // Shift: a tenth of the pointer's movement.
      const fx = ev.shiftKey ? lastX + (mx - lastX) * 0.1 : mx;
      const fy = ev.shiftKey ? lastY + (my - lastY) * 0.1 : my;
      lastX = fx;
      lastY = fy;
      const [t, v] = snap(xt(fx), yv(fy), ev.ctrlKey);
      setPts((l) => {
        const n = l.map((p) => [p[0], p[1]] as [number, number]);
        const end = i === 0 || i === n.length - 1;
        n[i] = [clampTime(i, t, n), end && s.pinEnds !== undefined ? s.pinEnds : v];
        return n;
      });
    };
    const up = () => {
      setDrag(null);
      // Room to keep lengthening: the axis follows the length once the drag ends.
      if (own) setAxis(niceCeil(len() * 1.25));
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  }

  function remove(i: number) {
    const list = pts();
    if (i <= 0 || i >= list.length - 1) return; // the ends stay
    setPts(list.filter((_, k) => k !== i));
    setSel(null);
  }

  onMount(() => {
    const key = (e: KeyboardEvent) => {
      // Typing in the Length field: Enter applies it, Delete edits text.
      const field = e.target instanceof HTMLInputElement ? e.target : null;
      if (field && e.key === "Enter") {
        e.preventDefault();
        e.stopImmediatePropagation();
        field.blur();
        return;
      }
      if (field && e.key !== "Escape") return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        props.onCancel();
      } else if (e.key === "Enter") {
        e.preventDefault();
        e.stopImmediatePropagation();
        props.onDone(pts());
      } else if (e.key === "Delete" || e.key === "Backspace") {
        const i = sel();
        if (i !== null) {
          e.preventDefault();
          e.stopImmediatePropagation();
          remove(i);
        }
      } else if (e.key === " ") {
        // Space stays with the editor so playback keys don't fire under it.
        e.stopImmediatePropagation();
      }
    };
    window.addEventListener("keydown", key, true);
    onCleanup(() => window.removeEventListener("keydown", key, true));
  });

  const path = () => pts().map(([t, v]) => `${tx(t)},${vy(v)}`).join(" ");

  return (
    <div class="auto-editor" onMouseDown={(e) => e.stopPropagation()} onWheel={(e) => e.stopPropagation()}>
      <div class="auto-bar">
        <b>{s.name}</b>
        <span class="auto-range">
          {fmt(s.min)} – {fmt(s.max)}
        </span>
        <Show when={own}>
          <label class="auto-length">
            Length
            <input
              type="number"
              min="0.001"
              step="0.01"
              value={+len().toFixed(3)}
              onChange={(e) => {
                const next = parseFloat(e.currentTarget.value);
                if (!(next > 0)) return;
                const k = next / len();
                setPts((l) => l.map(([t, v]) => [t * k, v] as [number, number]));
                setAxis(niceCeil(next * 1.25));
              }}
            />
            s
          </label>
        </Show>
        <span class="auto-spacer" />
        <Show when={s.removable !== false}>
          <button class="btn" onClick={props.onRemove}>
            Remove automation
          </button>
        </Show>
        <button class="btn" onClick={props.onCancel}>
          Cancel
        </button>
        <Show when={s.render}>
          <button class="btn" onClick={() => s.render?.(pts())}>
            Render
          </button>
        </Show>
        <button class="btn primary-small" onClick={() => props.onDone(pts())}>
          Close
        </button>
      </div>
      <svg ref={svg} class="auto-svg" width={props.width} height={props.height} onMouseDown={onDown}>
        <Show
          when={own}
          fallback={
            <>
              <rect x="0" y={top} width={props.x0} height={props.height - top} class="auto-outside" />
              <rect x={props.x1} y={top} width={Math.max(0, props.width - props.x1)} height={props.height - top} class="auto-outside" />
              <line x1={props.x0} y1={top} x2={props.x0} y2={props.height} class="auto-edge" />
              <line x1={props.x1} y1={top} x2={props.x1} y2={props.height} class="auto-edge" />
            </>
          }
        >
          {/* Its own time: an opaque backdrop (the waveform's time doesn't apply) and a ruler. */}
          <rect x="0" y={top} width={props.width} height={props.height - top} class="auto-own-bg" />
          <For each={ticks(axis(), X1() - X0())}>
            {(t) => (
              <>
                <line x1={tx(t)} y1={top} x2={tx(t)} y2={props.height} class="auto-grid" />
                <text x={tx(t) + 3} y={props.height - 4} class="auto-scale">{fmtTime(t)}</text>
              </>
            )}
          </For>
          <line x1={tx(len())} y1={top} x2={tx(len())} y2={props.height} class="auto-edge" />
        </Show>
        <text x={X0() + 6} y={vy(s.max) + 12} class="auto-scale">{fmt(s.max)}</text>
        <text x={X0() + 6} y={vy(s.min) - 4} class="auto-scale">{fmt(s.min)}</text>
        <polyline points={path()} class="auto-line" />
        <For each={pts()}>
          {([t, v], i) => (
            <circle
              cx={tx(t)}
              cy={vy(v)}
              r={sel() === i() ? 6 : 5}
              class="auto-point"
              classList={{ on: sel() === i() }}
              onDblClick={(e) => {
                e.stopPropagation();
                remove(i());
              }}
            />
          )}
        </For>
        <Show when={drag() !== null}>
          {(() => {
            const i = drag()!;
            const p = pts()[i];
            return p ? (
              <g>
                <rect x={tx(p[0]) - 30} y={vy(p[1]) - 30} width="60" height="18" rx="4" class="auto-tip-bg" />
                <text x={tx(p[0])} y={vy(p[1]) - 17} class="auto-tip">
                  {fmt(p[1])}
                </text>
              </g>
            ) : null;
          })()}
        </Show>
      </svg>
    </div>
  );
}

/** The smallest 1-2-5 step at or above `x`. */
function niceCeil(x: number) {
  if (!(x > 0)) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(x)));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= x) return m * p;
  return 10 * p;
}

/** Ruler ticks for 0..axis on a 1-2-5 step, at least ~70 px apart across `px`. */
function ticks(axis: number, px: number) {
  const step = niceCeil(axis / Math.max(1, Math.floor(px / 70)));
  const out: number[] = [];
  for (let t = 0; t <= axis + 1e-9; t += step) out.push(+t.toFixed(6));
  return out;
}

const fmtTime = (t: number) => (t >= 1 ? `${+t.toFixed(2)} s` : `${+(t * 1000).toFixed(0)} ms`);

/** The small curve shown in a parameter row while it is automated. */
export function CurveThumb(props: { spec: AutomationSpec; onClick: () => void }) {
  const W = 300, H = 30;
  // Read the spec reactively: the row can exist before its value arrives.
  const f = (v: number) => {
    const s = props.spec;
    const log = s.exponential && s.min > 0;
    return log ? Math.log(v / s.min) / Math.log(s.max / s.min) : (v - s.min) / (s.max - s.min || 1);
  };
  const span = () => (props.spec.ownTime ? props.spec.points[props.spec.points.length - 1]?.[0] ?? 1 : props.spec.duration);
  const pts = () => props.spec.points.map(([t, v]) => `${(t / Math.max(1e-9, span())) * W},${H - 3 - Math.min(1, Math.max(0, f(v))) * (H - 6)}`).join(" ");
  return (
    <button class="curve-thumb" aria-label={`Edit automation of ${props.spec.name}`} onClick={props.onClick}>
      <svg width="100%" height={H} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
        <polyline points={pts()} fill="none" stroke="var(--sky)" stroke-width="2" vector-effect="non-scaling-stroke" />
      </svg>
    </button>
  );
}
