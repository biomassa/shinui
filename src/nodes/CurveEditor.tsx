// A 0–1 curve over 0–100 % of time (decided 2026-12-08): the Envelope module draws in the node
// and in a larger floating editor, and so does ∿ automation inside a node. Click adds a point,
// drag moves it (between its neighbours), double-click removes it (two points always stay). The
// input's waveform can show behind.
import { C } from "../theme";
import { For } from "solid-js";
import { Show } from "../Show";

export default function CurveEditor(props: {
  points: [number, number][];
  onChange: (points: [number, number][]) => void;
  width: number;
  height: number;
  color?: string;
  /** Peak levels to draw behind, if the input has rendered. */
  peaks?: number[];
  /** Free mode (a Praat drawn lane): ends aren't pinned to 0 % / 100 %, the curve holds its first
   * and last value outside them, and it may have one point or none (`minPoints`). */
  free?: boolean;
  minPoints?: number;
}) {
  let svg!: SVGSVGElement;
  const color = () => props.color ?? C.yellow;
  const pad = 6;
  const W = () => props.width - pad * 2;
  const H = () => props.height - pad * 2;
  const x = (t: number) => pad + t * W();
  const y = (v: number) => pad + (1 - v) * H();
  const local = (e: MouseEvent) => {
    const r = svg.getBoundingClientRect();
    // The canvas may be zoomed: map through the drawn size.
    const sx = props.width / r.width;
    const sy = props.height / r.height;
    const t = Math.min(1, Math.max(0, ((e.clientX - r.left) * sx - pad) / W()));
    const v = Math.min(1, Math.max(0, 1 - ((e.clientY - r.top) * sy - pad) / H()));
    return [+t.toFixed(4), +v.toFixed(4)] as [number, number];
  };
  const near = (e: MouseEvent) => {
    const [t, v] = local(e);
    return props.points.findIndex(([pt, pv]) => Math.hypot((pt - t) * W(), (pv - v) * H()) <= 8);
  };

  function onDown(e: MouseEvent) {
    if (e.button !== 0 || e.detail > 1) return;
    e.stopPropagation();
    e.preventDefault();
    let i = near(e);
    let pts = props.points.map((p) => [...p] as [number, number]);
    if (i < 0) {
      const [t, v] = local(e);
      i = pts.findIndex(([u]) => u > t);
      if (i < 0) i = pts.length;
      pts.splice(i, 0, [t, v]);
      props.onChange(pts);
    }
    const idx = i;
    const move = (ev: MouseEvent) => {
      const [t, v] = local(ev);
      const cur = props.points;
      // The first and last points stay at 0 % and 100 %; the others between their neighbours.
      const lo = idx === 0 ? 0 : cur[idx - 1][0] + 0.001;
      const hi = idx === cur.length - 1 ? 1 : cur[idx + 1][0] - 0.001;
      const pinned = !props.free && (idx === 0 || idx === cur.length - 1);
      const tt = pinned ? (idx === 0 ? 0 : 1) : Math.min(hi, Math.max(lo, t));
      pts = cur.map((p, j) => (j === idx ? [tt, v] : p));
      props.onChange(pts);
    };
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  }

  const wave = () => {
    const p = props.peaks ?? [];
    if (!p.length) return "";
    const max = Math.max(1e-6, ...p);
    const step = W() / Math.max(1, p.length - 1);
    const mid = pad + H() / 2;
    const top = p.map((v, i) => `${(pad + i * step).toFixed(1)},${(mid - (v / max) * (H() / 2)).toFixed(1)}`);
    const bottom = p.map((v, i) => `${(pad + i * step).toFixed(1)},${(mid + (v / max) * (H() / 2)).toFixed(1)}`).reverse();
    return `M${top.join(" L")} L${bottom.join(" L")}Z`;
  };

  return (
    <svg
      ref={svg}
      class="curve-editor"
      width={props.width}
      height={props.height}
      onMouseDown={onDown}
      onDblClick={(e) => {
        e.stopPropagation();
        const i = near(e);
        const floor = props.minPoints ?? 2;
        if (i < 0 || props.points.length <= floor) return;
        if (!props.free && (i === 0 || i === props.points.length - 1)) return;
        props.onChange(props.points.filter((_, j) => j !== i));
      }}
    >
      <rect x="0" y="0" width={props.width} height={props.height} rx="4" fill={C.crust} />
      <Show when={wave()}>
        <path d={wave()} fill={C.green} opacity="0.18" />
      </Show>
      <line x1={pad} x2={props.width - pad} y1={y(0.5)} y2={y(0.5)} stroke={C.surface0} />
      <Show when={props.free && props.points.length}>
        {/* Held constant outside the first and last point, as the script does. */}
        <line x1={pad} x2={x(props.points[0][0])} y1={y(props.points[0][1])} y2={y(props.points[0][1])} stroke={color()} stroke-width="1.5" stroke-dasharray="3 3" />
        <line
          x1={x(props.points[props.points.length - 1][0])}
          x2={props.width - pad}
          y1={y(props.points[props.points.length - 1][1])}
          y2={y(props.points[props.points.length - 1][1])}
          stroke={color()}
          stroke-width="1.5"
          stroke-dasharray="3 3"
        />
      </Show>
      <polyline points={props.points.map(([t, v]) => `${x(t)},${y(v)}`).join(" ")} fill="none" stroke={color()} stroke-width="2" />
      <For each={props.points}>{([t, v]) => <circle cx={x(t)} cy={y(v)} r="4" fill={color()} />}</For>
    </svg>
  );
}
