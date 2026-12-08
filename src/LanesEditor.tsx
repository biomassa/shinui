// Curves drawn for a Praat Demo-window script (M2′), several lanes over the waveform across the
// selection (decided 2026-12-07; Draw Intensity Envelope: "Gain (dB)" and "Pan"). Click adds a
// point, drag moves it, double-click or Delete removes it. Outside its first and last point a
// curve is held constant (dotted), as the script does. An optional lane starts empty (off): the
// first point turns it on, removing the last turns it off again.
import { createSignal, For, Index, onCleanup, onMount, Show } from "solid-js";

export interface Lane {
  label: string;
  min: number;
  max: number;
  points: [number, number][];
  optional: boolean;
  /** Values within this of 0 snap to 0. */
  snapZero: number;
  marks: [number, string][];
}

export interface LanesSpec {
  title: string;
  lanes: Lane[];
  /** Length of the selection, in seconds. */
  duration: number;
  /** Render: applies every lane and renders the preview, keeping the editor open. */
  render?: (lanes: [number, number][][]) => void;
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
  const laneH = () => (props.height - top - GAP * (s.lanes.length + 1)) / s.lanes.length;
  const laneTop = (k: number) => top + GAP + k * (laneH() + GAP);
  const tx = (t: number) => props.x0 + (t / Math.max(1e-9, s.duration)) * (props.x1 - props.x0);
  const xt = (x: number) => Math.min(s.duration, Math.max(0, ((x - props.x0) / Math.max(1, props.x1 - props.x0)) * s.duration));
  const vy = (k: number, v: number) => {
    const l = s.lanes[k];
    return laneTop(k) + (1 - (v - l.min) / (l.max - l.min || 1)) * laneH();
  };
  const yv = (k: number, y: number) => {
    const l = s.lanes[k];
    let v = l.min + (1 - Math.min(1, Math.max(0, (y - laneTop(k)) / laneH()))) * (l.max - l.min);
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
                  <polyline points={pts().map(([t, v]) => `${tx(t)},${vy(k, v)}`).join(" ")} class="auto-line" />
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
      </svg>
    </div>
  );
}
