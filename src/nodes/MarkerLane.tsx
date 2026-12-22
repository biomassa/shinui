// Times over 0–100 % of a node's input (M3 slice 3): a time list or `focus freeze` markers.
// Click empty space adds a time, drag moves one, double-click removes one; with marker letters
// (a/b) a click on a time cycles its letter a → b → none, as in the editor (decided 2026-12-07).
// The input's waveform can show behind.
import { C } from "../theme";
import { For } from "solid-js";
import { Show } from "../Show";

export const PLAIN = " ";

export default function MarkerLane(props: {
  marks: [string | null, number][];
  /** Letters a time can carry (empty for a plain time list). */
  letters: string[];
  onChange: (marks: [string | null, number][]) => void;
  width: number;
  height: number;
  peaks?: number[];
}) {
  let svg!: SVGSVGElement;
  const pad = 8;
  const W = () => props.width - pad * 2;
  const x = (t: number) => pad + t * W();
  const tAt = (e: MouseEvent) => {
    const r = svg.getBoundingClientRect();
    const sx = props.width / r.width;
    return Math.min(1, Math.max(0, +(((e.clientX - r.left) * sx - pad) / W()).toFixed(4)));
  };
  const near = (e: MouseEvent) => {
    const t = tAt(e);
    return props.marks.findIndex(([, u]) => Math.abs(u - t) * W() <= 6);
  };
  const sorted = (m: [string | null, number][]) => [...m].sort((a, b) => a[1] - b[1]);
  const nextLetter = (l: string | null) => {
    const cycle = [...props.letters, PLAIN];
    const i = cycle.indexOf(l ?? PLAIN);
    return cycle[(i + 1) % cycle.length];
  };

  function onDown(e: MouseEvent) {
    if (e.button !== 0 || e.detail > 1) return;
    e.stopPropagation();
    e.preventDefault();
    let i = near(e);
    const added = i < 0;
    if (added) {
      const m: [string | null, number] = [props.letters.length ? props.letters[0] : null, tAt(e)];
      const next = sorted([...props.marks, m]);
      i = next.indexOf(m);
      props.onChange(next);
    }
    const idx = i;
    let moved = false;
    const move = (ev: MouseEvent) => {
      moved = true;
      const t = tAt(ev);
      props.onChange(props.marks.map((m, j) => (j === idx ? [m[0], t] : m)));
    };
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      if (moved) props.onChange(sorted(props.marks));
      else if (!added && props.letters.length) props.onChange(props.marks.map((m, j) => (j === idx ? [nextLetter(m[0]), m[1]] : m)));
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  }

  const wave = () => {
    const p = props.peaks ?? [];
    if (!p.length) return "";
    const max = Math.max(1e-6, ...p);
    const step = W() / Math.max(1, p.length - 1);
    const mid = props.height / 2;
    const h = props.height / 2 - 4;
    const top = p.map((v, i) => `${(pad + i * step).toFixed(1)},${(mid - (v / max) * h).toFixed(1)}`);
    const bottom = p.map((v, i) => `${(pad + i * step).toFixed(1)},${(mid + (v / max) * h).toFixed(1)}`).reverse();
    return `M${top.join(" L")} L${bottom.join(" L")}Z`;
  };

  return (
    <svg
      ref={svg}
      class="marker-lane"
      width={props.width}
      height={props.height}
      onMouseDown={onDown}
      onDblClick={(e) => {
        e.stopPropagation();
        const i = near(e);
        if (i >= 0) props.onChange(props.marks.filter((_, j) => j !== i));
      }}
    >
      <rect x="0" y="0" width={props.width} height={props.height} rx="4" fill={C.crust} />
      <Show when={wave()}>
        <path d={wave()} fill={C.green} opacity="0.18" />
      </Show>
      <For each={props.marks}>
        {([l, t]) => (
          <g>
            <line x1={x(t)} x2={x(t)} y1="3" y2={props.height - 3} stroke={C.yellow} stroke-width="2" />
            <Show when={l && l !== PLAIN}>
              <text x={x(t) + 4} y="14" fill={C.yellow} font-size="12">
                {l}
              </text>
            </Show>
          </g>
        )}
      </For>
    </svg>
  );
}
