// Curves drawn for a Praat Demo-window script (M2′), several lanes over the waveform across the
// selection (decided 2026-12-07; Draw Intensity Envelope: "Gain (dB)" and "Pan"). Click adds a
// point, drag moves it, double-click or Delete removes it. Outside its first and last point a
// curve is held constant (dotted), as the script does. An optional lane starts empty (off): the
// first point turns it on, removing the last turns it off again.
import { createSignal, For, Index, onCleanup, onMount } from "solid-js";
import { Show } from "./Show";

export interface Lane {
  label: string;
  min: number;
  max: number;
  points: [number, number][];
  optional: boolean;
  /** Values within this of 0 snap to 0. */
  snapZero: number;
  marks: [number, string][];
  /** A lane whose values go round (azimuth, a ring of speakers): between points it takes the
   * shorter way, across the edge if need be (Spatial Trajectory Painter, 2026-12-10). */
  wrap?: boolean;
  /** Drawn on a log scale (Envelope Editor's Filter lane, 80 Hz – 16 kHz, 2026-12-13). */
  log?: boolean;
}

/** A small top view of lane 1's path (decided 2026-12-10): azimuth in degrees (0 front, +90
 * left), or channel positions of a ring (1 at the front, clockwise) or a line (left → right). */
export type LanesMap = { kind: "azimuth" } | { kind: "ring" | "line"; n: number };

/** `pts` as runs of [t, v] to draw: a wrapping lane's step that is shorter across the edge is
 * split there. */
export function wrapRuns(pts: [number, number][], lo: number, hi: number, wrap: boolean): [number, number][][] {
  if (!wrap || pts.length < 2) return [pts];
  const period = hi - lo;
  const runs: [number, number][][] = [[pts[0]]];
  for (let i = 1; i < pts.length; i++) {
    const [t0, v0] = pts[i - 1];
    const [t1, v1] = pts[i];
    let d = v1 - v0;
    if (Math.abs(d) > period / 2) d -= Math.sign(d) * period;
    const end = v0 + d;
    if (end > hi || end < lo) {
      const edge = end > hi ? hi : lo;
      const f = (edge - v0) / (end - v0);
      const tc = t0 + f * (t1 - t0);
      runs[runs.length - 1].push([tc, edge]);
      runs.push([[tc, edge === hi ? lo : hi], [t1, v1]]);
    } else runs[runs.length - 1].push([t1, v1]);
  }
  return runs;
}

/** Lane 1's value at `t`: linear between points (the shorter way round when it wraps), held
 * outside them. */
function valueAt(pts: [number, number][], t: number, lo: number, hi: number, wrap: boolean): number {
  if (!pts.length) return 0;
  if (t <= pts[0][0]) return pts[0][1];
  for (let i = 1; i < pts.length; i++) {
    const [t0, v0] = pts[i - 1];
    const [t1, v1] = pts[i];
    if (t <= t1) {
      let d = v1 - v0;
      const period = hi - lo;
      if (wrap && Math.abs(d) > period / 2) d -= Math.sign(d) * period;
      return v0 + (t1 > t0 ? (t - t0) / (t1 - t0) : 0) * d;
    }
  }
  return pts[pts.length - 1][1];
}

export interface LanesSpec {
  title: string;
  lanes: Lane[];
  /** Length of the selection, in seconds. */
  duration: number;
  /** On the drawing's own time axis (0..duration), not over the waveform: the editor spans
   * the area and marks the seconds along the bottom (Corpus Concatenative Codec's Draw curve). */
  ownAxis?: boolean;
  /** Render: applies every lane and renders the preview, keeping the editor open. */
  render?: (lanes: [number, number][][]) => void;
  map?: LanesMap;
}

export default function LanesEditor(props: {
  spec: LanesSpec;
  x0: number;
  x1: number;
  width: number;
  height: number;
  onDone: (lanes: [number, number][][]) => void;
  onCancel: () => void;
}) {
  const s = props.spec;
  const [lanes, setLanes] = createSignal<[number, number][][]>(s.lanes.map((l) => l.points.map(([t, v]) => [t, v] as [number, number])));
  const [sel, setSel] = createSignal<[number, number] | null>(null); // [lane, point]
  const top = 34;
  const GAP = 14;
  /** Room for the second marks of an own time axis. */
  const AXIS = s.ownAxis ? 18 : 0;
  const laneH = () => (props.height - top - AXIS - GAP * (s.lanes.length + 1)) / s.lanes.length;
  /** Second marks: every 1, 2, 5, 10… s, at most about ten. */
  const ticks = () => {
    const step = [1, 2, 5, 10, 20, 50, 100, 200, 500].find((st) => s.duration / st <= 10) ?? 1000;
    return Array.from({ length: Math.floor(s.duration / step + 1e-9) + 1 }, (_, i) => i * step);
  };
  const laneTop = (k: number) => top + GAP + k * (laneH() + GAP);
  const tx = (t: number) => props.x0 + (t / Math.max(1e-9, s.duration)) * (props.x1 - props.x0);
  const xt = (x: number) => Math.min(s.duration, Math.max(0, ((x - props.x0) / Math.max(1, props.x1 - props.x0)) * s.duration));
  /** A lane value as 0..1 of its height, and back: linear, or log for a log lane. */
  const isLog = (k: number) => !!s.lanes[k].log && s.lanes[k].min > 0;
  const frac = (k: number, v: number) => {
    const l = s.lanes[k];
    if (isLog(k)) return Math.log(Math.max(l.min, v) / l.min) / Math.log(l.max / l.min);
    return (v - l.min) / (l.max - l.min || 1);
  };
  const vy = (k: number, v: number) => laneTop(k) + (1 - frac(k, v)) * laneH();
  const yv = (k: number, y: number) => {
    const l = s.lanes[k];
    const f = 1 - Math.min(1, Math.max(0, (y - laneTop(k)) / laneH()));
    let v = isLog(k) ? l.min * Math.pow(l.max / l.min, f) : l.min + f * (l.max - l.min);
    if (Math.abs(v) < l.snapZero) v = 0;
    return +v.toPrecision(5);
  };
  /** The right edge for labels: the selection's end, or the visible edge when it runs past it. */
  const labelX = () => Math.min(props.x1, props.width - 16) - 4;
  const laneAt = (y: number) => s.lanes.findIndex((_, k) => y >= laneTop(k) && y <= laneTop(k) + laneH());

  let svg!: SVGSVGElement;
  const local = (e: MouseEvent) => {
    const r = svg.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top] as const;
  };
  const setLane = (k: number, pts: [number, number][]) => setLanes((all) => all.map((p, j) => (j === k ? pts : p)));

  function onDown(e: MouseEvent) {
    if (e.button !== 0) return;
    const [x, y] = local(e);
    const k = laneAt(y);
    if (k < 0) return;
    let pts = lanes()[k];
    let i = pts.findIndex(([t, v]) => Math.hypot(tx(t) - x, vy(k, v) - y) <= 8);
    if (i < 0) {
      if (x < props.x0 || x > props.x1) return;
      const t = xt(x);
      if (pts.some(([u]) => Math.abs(u - t) < 1e-3)) return;
      i = pts.findIndex(([u]) => u > t);
      if (i < 0) i = pts.length;
      pts = [...pts];
      pts.splice(i, 0, [t, yv(k, y)]);
      setLane(k, pts);
    }
    setSel([k, i]);
    const idx = i;
    const move = (ev: MouseEvent) => {
      const [mx, my] = local(ev);
      const cur = lanes()[k];
      const lo = idx > 0 ? cur[idx - 1][0] + 1e-3 : 0;
      const hi = idx < cur.length - 1 ? cur[idx + 1][0] - 1e-3 : s.duration;
      const t = Math.min(hi, Math.max(lo, xt(mx)));
      setLane(k, cur.map((p, j) => (j === idx ? [t, yv(k, my)] : p)));
    };
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  }

  function remove(k: number, i: number) {
    const pts = lanes()[k];
    // A lane that can't be off keeps at least one point.
    if (!s.lanes[k].optional && pts.length <= 1) return;
    setLane(k, pts.filter((_, j) => j !== i));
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
        props.onDone(lanes());
      } else if (e.key === "Delete" || e.key === "Backspace") {
        const at = sel();
        if (at) {
          e.preventDefault();
          e.stopImmediatePropagation();
          remove(at[0], at[1]);
        }
      } else if (e.key === " ") {
        e.stopImmediatePropagation();
      }
    };
    window.addEventListener("keydown", key, true);
    onCleanup(() => window.removeEventListener("keydown", key, true));
  });

  const fmt = (v: number) => String(+v.toPrecision(3));
  return (
    <div class="auto-editor" onMouseDown={(e) => e.stopPropagation()} onWheel={(e) => e.stopPropagation()}>
      <div class="auto-bar">
        <b>{s.title}</b>
        <span class="auto-spacer" />
        <button class="btn" onClick={props.onCancel}>
          Cancel
        </button>
        <Show when={s.render}>
          <button class="btn" onClick={() => s.render?.(lanes())}>
            Render
          </button>
        </Show>
        <button class="btn primary-small" onClick={() => props.onDone(lanes())}>
          Close
        </button>
      </div>
      <svg
        ref={svg}
        class="auto-svg"
        width={props.width}
        height={props.height}
        onMouseDown={onDown}
        onDblClick={(e) => {
          const [x, y] = local(e);
          const k = laneAt(y);
          if (k < 0) return;
          const i = lanes()[k].findIndex(([t, v]) => Math.hypot(tx(t) - x, vy(k, v) - y) <= 8);
          if (i >= 0) remove(k, i);
        }}
      >
        <rect x="0" y={top} width={props.x0} height={props.height - top} class="auto-outside" />
        <rect x={props.x1} y={top} width={Math.max(0, props.width - props.x1)} height={props.height - top} class="auto-outside" />
        <Index each={s.lanes}>
          {(lane, k) => {
            const pts = () => lanes()[k];
            const zeroInRange = () => lane().min < 0 && lane().max > 0;
            return (
              <g>
                <rect x={props.x0} y={laneTop(k)} width={Math.max(0, props.x1 - props.x0)} height={laneH()} class="lane-bg" />
                <Show when={zeroInRange()}>
                  <line x1={props.x0} x2={props.x1} y1={vy(k, 0)} y2={vy(k, 0)} class="lane-zero" />
                </Show>
                <text x={props.x0 + 6} y={laneTop(k) + 13} class="lane-label">{lane().label}</text>
                <Show
                  when={lane().marks.length}
                  fallback={
                    <>
                      <text x={labelX()} y={laneTop(k) + 12} class="auto-scale" text-anchor="end">{fmt(lane().max)}</text>
                      <text x={labelX()} y={laneTop(k) + laneH() - 4} class="auto-scale" text-anchor="end">{fmt(lane().min)}</text>
                    </>
                  }
                >
                  <For each={lane().marks}>
                    {([v, t]) => (
                      <text x={labelX()} y={Math.min(laneTop(k) + laneH() - 3, Math.max(laneTop(k) + 11, vy(k, v) + 4))} class="auto-scale" text-anchor="end">
                        {t}
                      </text>
                    )}
                  </For>
                </Show>
                <Show when={pts().length}>
                  {/* Held constant outside the first and last point, as the script does. */}
                  <line x1={props.x0} x2={tx(pts()[0][0])} y1={vy(k, pts()[0][1])} y2={vy(k, pts()[0][1])} class="lane-hold" />
                  <line
                    x1={tx(pts()[pts().length - 1][0])}
                    x2={props.x1}
                    y1={vy(k, pts()[pts().length - 1][1])}
                    y2={vy(k, pts()[pts().length - 1][1])}
                    class="lane-hold"
                  />
                  <For each={wrapRuns(pts(), lane().min, lane().max, !!lane().wrap)}>
                    {(run) => <polyline points={run.map(([t, v]) => `${tx(t)},${vy(k, v)}`).join(" ")} class="auto-line" />}
                  </For>
                  <For each={pts()}>
                    {([t, v], i) => {
                      const on = () => sel()?.[0] === k && sel()?.[1] === i();
                      return <circle cx={tx(t)} cy={vy(k, v)} r={on() ? 6 : 5} class="auto-point" classList={{ on: on() }} />;
                    }}
                  </For>
                </Show>
              </g>
            );
          }}
        </Index>
        <Show when={s.ownAxis}>
          <For each={ticks()}>
            {(t) => (
              <g>
                <line x1={tx(t)} x2={tx(t)} y1={props.height - AXIS - GAP / 2} y2={props.height - AXIS} class="lane-zero" />
                <text x={tx(t)} y={props.height - 5} class="auto-scale" text-anchor={t === 0 ? "start" : "middle"}>{`${t} s`}</text>
              </g>
            )}
          </For>
        </Show>
        <Show when={s.map}>
          {(m) => {
            const R = 44;
            const cx = () => props.width - R - 64;
            const cy = () => top + R + 20;
            const l0 = () => s.lanes[0];
            /** A value as a point on the map. */
            const at = (v: number): [number, number] => {
              const mm = m();
              if (mm.kind === "azimuth") {
                const a = (v * Math.PI) / 180;
                return [cx() - R * Math.sin(a), cy() - R * Math.cos(a)];
              }
              if (mm.kind === "ring") {
                const a = ((v - 1) / mm.n) * 2 * Math.PI;
                return [cx() + R * Math.sin(a), cy() - R * Math.cos(a)];
              }
              const f = mm.n > 1 ? (v - 1) / (mm.n - 1) : 0.5;
              return [cx() - R + f * 2 * R, cy()];
            };
            const path = () => {
              const pts = lanes()[0] ?? [];
              if (!pts.length) return "";
              return Array.from({ length: 121 }, (_, i) => at(valueAt(pts, (i / 120) * s.duration, l0().min, l0().max, !!l0().wrap)))
                .map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`)
                .join(" ");
            };
            const start = () => at(valueAt(lanes()[0] ?? [], 0, l0().min, l0().max, !!l0().wrap));
            const speakers = () => {
              const mm = m();
              return mm.kind === "azimuth" ? [] : Array.from({ length: mm.n }, (_, c) => at(c + 1));
            };
            return (
              <g class="lanes-map">
                <rect x={cx() - R - 14} y={cy() - R - 14} width={2 * R + 28} height={2 * R + 28} rx="8" class="lanes-map-bg" />
                <Show when={m().kind !== "line"} fallback={<line x1={cx() - R} x2={cx() + R} y1={cy()} y2={cy()} class="lanes-map-ring" />}>
                  <circle cx={cx()} cy={cy()} r={R} class="lanes-map-ring" />
                  <line x1={cx()} x2={cx()} y1={cy() - R - 6} y2={cy() - R + 4} class="lanes-map-front" />
                </Show>
                <For each={speakers()}>{([x, y]) => <circle cx={x} cy={y} r="2.5" class="lanes-map-spk" />}</For>
                <polyline points={path()} class="lanes-map-path" />
                <Show when={(lanes()[0] ?? []).length}>
                  <circle cx={start()[0]} cy={start()[1]} r="3.5" class="lanes-map-start" />
                </Show>
              </g>
            );
          }}
        </Show>
      </svg>
    </div>
  );
}
