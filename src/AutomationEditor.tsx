// The big automation editor, drawn over the waveform across the selection (decided
// 2026-12-07). Click adds a point, drag moves it (the value shows while dragging), double-click
// or Delete removes it, Shift+drag moves finely, Ctrl snaps (time to the ruler's ticks, value to
// tenths of the range). Bar: name, range, Remove automation, Cancel, Done. Esc cancels, Enter
// finishes. Points are (seconds from the selection's start, value), CDP's breakpoint format.
import { createSignal, For, onCleanup, onMount, Show } from "solid-js";

export interface AutomationSpec {
  name: string;
  min: number;
  max: number;
  exponential: boolean;
  integer: boolean;
  points: [number, number][];
  /** Length of the selection the curve spans, in seconds. */
  duration: number;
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
  const [pts, setPts] = createSignal<[number, number][]>(s.points.map((p) => [p[0], p[1]] as [number, number]));
  const [sel, setSel] = createSignal<number | null>(null);
  const [drag, setDrag] = createSignal<number | null>(null);
  const PAD = 14;
  const top = 34; // below the bar
  const h = () => props.height - top - PAD;
  const log = s.exponential && s.min > 0;

  const tx = (t: number) => props.x0 + (t / Math.max(1e-9, s.duration)) * (props.x1 - props.x0);
  const xt = (x: number) => ((x - props.x0) / Math.max(1, props.x1 - props.x0)) * s.duration;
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
    if (i === list.length - 1) return s.duration;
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
      const i = list.findIndex(([pt]) => pt > t);
      const at = i < 0 ? list.length : Math.max(1, i);
      const next = [...list];
      t = Math.min(s.duration - 1e-4, Math.max(1e-4, t));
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
        n[i] = [clampTime(i, t, n), v];
        return n;
      });
    };
    const up = () => {
      setDrag(null);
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
        <span class="auto-spacer" />
        <button class="btn" onClick={props.onRemove}>
          Remove automation
        </button>
        <button class="btn" onClick={props.onCancel}>
          Cancel
        </button>
        <button class="btn primary-small" onClick={() => props.onDone(pts())}>
          Done
        </button>
      </div>
      <svg ref={svg} class="auto-svg" width={props.width} height={props.height} onMouseDown={onDown}>
        <rect x="0" y={top} width={props.x0} height={props.height - top} class="auto-outside" />
        <rect x={props.x1} y={top} width={Math.max(0, props.width - props.x1)} height={props.height - top} class="auto-outside" />
        <line x1={props.x0} y1={top} x2={props.x0} y2={props.height} class="auto-edge" />
        <line x1={props.x1} y1={top} x2={props.x1} y2={props.height} class="auto-edge" />
        <text x={props.x0 + 6} y={vy(s.max) + 12} class="auto-scale">{fmt(s.max)}</text>
        <text x={props.x0 + 6} y={vy(s.min) - 4} class="auto-scale">{fmt(s.min)}</text>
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

/** The small curve shown in a parameter row while it is automated. */
export function CurveThumb(props: { spec: AutomationSpec; onClick: () => void }) {
  const W = 300, H = 30;
  const s = props.spec;
  const log = s.exponential && s.min > 0;
  const f = (v: number) => (log ? Math.log(v / s.min) / Math.log(s.max / s.min) : (v - s.min) / (s.max - s.min || 1));
  const pts = () => s.points.map(([t, v]) => `${(t / Math.max(1e-9, s.duration)) * W},${H - 3 - Math.min(1, Math.max(0, f(v))) * (H - 6)}`).join(" ");
  return (
    <button class="curve-thumb" aria-label={`Edit automation of ${s.name}`} onClick={props.onClick}>
      <svg width="100%" height={H} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
        <polyline points={pts()} fill="none" stroke="var(--sky)" stroke-width="2" vector-effect="non-scaling-stroke" />
      </svg>
    </button>
  );
}
