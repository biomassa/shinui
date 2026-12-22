// Times in the sound, edited as markers over the waveform across the selection (decided
// 2026-12-07): click adds a marker, drag moves it, double-click or Delete removes it. Focus
// Freeze's markers carry a letter (a: freeze after this time, b: before it); clicking the letter
// switches it. Times are seconds from the selection's start and stay strictly ascending.
import { createSignal, For, onCleanup, onMount } from "solid-js";
import { Show } from "./Show";

/** A marker with no letter (a plain time). Matches the core's `PLAIN_MARK`. */
export const PLAIN = " ";

export interface MarkerSpec {
  name: string;
  /** Each marker's letter (null for a plain time list) and time. */
  markers: [string | null, number][];
  /** The letters a marker can carry, in toggle order; empty for a plain time list. A marked
   * list also allows PLAIN (no letter), last in the cycle. */
  letters: string[];
  /** Length of the selection, in seconds. */
  duration: number;
  /** Render: applies the markers and renders the preview, keeping the editor open. */
  render?: (markers: [string | null, number][]) => void;
}

export default function MarkerEditor(props: {
  spec: MarkerSpec;
  x0: number;
  x1: number;
  width: number;
  height: number;
  /** The ruler's tick step in seconds, for Ctrl-snapping. */
  tick: number;
  onDone: (markers: [string | null, number][]) => void;
  onCancel: () => void;
}) {
  const s = props.spec;
  const [list, setList] = createSignal<[string | null, number][]>(s.markers.map(([m, t]) => [m, t]));
  const [sel, setSel] = createSignal<number | null>(null);
  const top = 34;
  const GAP = 1e-3; // CDP wants strictly ascending times
  const tx = (t: number) => props.x0 + (t / Math.max(1e-9, s.duration)) * (props.x1 - props.x0);
  const xt = (x: number) => ((x - props.x0) / Math.max(1, props.x1 - props.x0)) * s.duration;
  const snap = (t: number, ctrl: boolean) => (ctrl && props.tick > 0 ? Math.round(t / props.tick) * props.tick : t);

  let svg!: SVGSVGElement;
  const localX = (e: MouseEvent) => e.clientX - svg.getBoundingClientRect().left;

  function clampAt(i: number, t: number, l: [string | null, number][]) {
    const lo = i > 0 ? l[i - 1][1] + GAP : 0;
    const hi = i < l.length - 1 ? l[i + 1][1] - GAP : s.duration;
    return Math.min(hi, Math.max(lo, t));
  }

  function onDown(e: MouseEvent) {
    if (e.button !== 0) return;
    const y = e.clientY - svg.getBoundingClientRect().top;
    if (y < top) return;
    const x = localX(e);
    const l = list();
    let i = l.findIndex(([, t]) => Math.abs(tx(t) - x) <= 5);
    if (i < 0) {
      if (x < props.x0 || x > props.x1) return;
      const t = Math.min(s.duration, Math.max(0, snap(xt(x), e.ctrlKey)));
      if (l.some(([, u]) => Math.abs(u - t) < GAP)) return;
      i = l.findIndex(([, u]) => u > t);
      if (i < 0) i = l.length;
      // A new Freeze marker after an "a" is plain (it ends that freeze; "a" then "b" is refused
      // by CDP); otherwise it starts with the first letter.
      const prev = i > 0 ? l[i - 1][0] : null;
      const letter = !s.letters.length ? null : prev === s.letters[0] ? PLAIN : s.letters[0];
      const next = [...l];
      next.splice(i, 0, [letter, t]);
      setList(next);
    }
    setSel(i);
    const idx = i;
    const move = (ev: MouseEvent) => {
      const t = snap(xt(localX(ev)), ev.ctrlKey);
      setList((cur) => cur.map((m, k) => (k === idx ? [m[0], clampAt(k, t, cur)] : m)));
    };
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  }

  function remove(i: number) {
    if (list().length <= 1) return; // CDP needs at least one
    setList(list().filter((_, k) => k !== i));
    setSel(null);
  }

  /** CDP refuses an "a" directly followed by a "b": both are marked. */
  const clashes = (i: number) => {
    const l = list();
    const [a, b] = s.letters;
    if (!a || !b) return false;
    return (l[i][0] === a && l[i + 1]?.[0] === b) || (l[i][0] === b && l[i - 1]?.[0] === a);
  };

  function toggleLetter(i: number) {
    if (!s.letters.length) return;
    const cycle = [...s.letters, PLAIN];
    setList(list().map((m, k) => (k === i ? [cycle[(cycle.indexOf(m[0] ?? "") + 1) % cycle.length], m[1]] : m)));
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
        props.onDone(list());
      } else if (e.key === "Delete" || e.key === "Backspace") {
        const i = sel();
        if (i !== null) {
          e.preventDefault();
          e.stopImmediatePropagation();
          remove(i);
        }
      } else if (e.key === " ") {
        e.stopImmediatePropagation();
      }
    };
    window.addEventListener("keydown", key, true);
    onCleanup(() => window.removeEventListener("keydown", key, true));
  });

  return (
    <div class="auto-editor" onMouseDown={(e) => e.stopPropagation()} onWheel={(e) => e.stopPropagation()}>
      <div class="auto-bar">
        <b>{s.name}</b>
        <span class="auto-spacer" />
        <button class="btn" onClick={props.onCancel}>
          Cancel
        </button>
        <Show when={s.render}>
          <button class="btn" onClick={() => s.render?.(list())}>
            Render
          </button>
        </Show>
        <button class="btn primary-small" onClick={() => props.onDone(list())}>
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
          const x = localX(e);
          const i = list().findIndex(([, t]) => Math.abs(tx(t) - x) <= 5);
          if (i >= 0) remove(i);
        }}
      >
        <rect x="0" y={top} width={props.x0} height={props.height - top} class="auto-outside" />
        <rect x={props.x1} y={top} width={Math.max(0, props.width - props.x1)} height={props.height - top} class="auto-outside" />
        <line x1={props.x0} y1={top} x2={props.x0} y2={props.height} class="auto-edge" />
        <line x1={props.x1} y1={top} x2={props.x1} y2={props.height} class="auto-edge" />
        <For each={list()}>
          {(m, i) => (
            <g classList={{ "marker-on": sel() === i() }}>
              <line
                x1={tx(m[1])}
                y1={top}
                x2={tx(m[1])}
                y2={props.height}
                class="marker-line"
              />
              <Show when={m[0] !== null}>
                <g
                  class="marker-letter"
                  classList={{ plain: m[0] === PLAIN, clash: clashes(i()) }}
                  onMouseDown={(e) => {
                    e.stopPropagation();
                    setSel(i());
                    toggleLetter(i());
                  }}
                >
                  <rect x={tx(m[1]) + 2} y={top + 4} width="16" height="16" rx="3" />
                  <text x={tx(m[1]) + 10} y={top + 16}>
                    {m[0]}
                  </text>
                </g>
              </Show>
            </g>
          )}
        </For>
      </svg>
    </div>
  );
}

/** The small strip shown in a parameter row: one tick per marker across the selection. */
export function MarkerStrip(props: { markers: [string | null, number][]; duration: number; name: string; onClick: () => void }) {
  return (
    <button class="curve-thumb" aria-label={`Edit ${props.name}`} onClick={props.onClick}>
      <svg width="100%" height="22" viewBox="0 0 300 22" preserveAspectRatio="none" aria-hidden="true">
        <For each={props.markers}>
          {([, t]) => (
            <line
              x1={(t / Math.max(1e-9, props.duration)) * 300}
              x2={(t / Math.max(1e-9, props.duration)) * 300}
              y1="3"
              y2="19"
              stroke="var(--peach)"
              stroke-width="2"
              vector-effect="non-scaling-stroke"
            />
          )}
        </For>
      </svg>
    </button>
  );
}
