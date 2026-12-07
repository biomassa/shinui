// A list of numbers, edited as bars plus a text field kept in sync (decided 2026-12-07): drag a
// bar up or down to change its value; type or paste numbers in the field to add, remove or
// reorder them. Used by Praat's number lists and CDP's value lists.
import { createEffect, createSignal, For } from "solid-js";

export default function ListEditor(props: {
  name: string;
  values: number[];
  /** Bounds, when the parameter has them (null for unbounded). */
  min: number | null;
  max: number | null;
  integer: boolean;
  /** Written between entries in the field; "" runs the digits together. */
  separator: string;
  onChange: (values: number[]) => void;
}) {
  const H = 52;
  const bounded = () => props.min !== null && props.max !== null && isFinite(props.min) && isFinite(props.max) && props.max > props.min;
  /** The bars' value range: the bounds, else the data's (with zero in view), padded. */
  const dataRange = (vals: number[]): [number, number] => {
    if (bounded()) return [props.min!, props.max!];
    let lo = Math.min(0, ...vals), hi = Math.max(0, ...vals);
    if (hi === lo) hi = lo + 1;
    const pad = (hi - lo) * 0.15;
    return [lo < 0 ? lo - pad : lo, hi + pad];
  };
  // Frozen while dragging, so the bars don't rescale under the pointer.
  const [range, setRange] = createSignal<[number, number]>(dataRange(props.values));
  const [dragging, setDragging] = createSignal(false);
  createEffect(() => {
    const vals = props.values;
    if (!dragging()) setRange(dataRange(vals));
  });

  const vy = (v: number) => {
    const [lo, hi] = range();
    return H - ((v - lo) / (hi - lo)) * H;
  };
  const clean = (v: number) => {
    if (bounded()) v = Math.min(props.max!, Math.max(props.min!, v));
    return props.integer ? Math.round(v) : +v.toPrecision(4);
  };

  let svg!: SVGSVGElement;
  function onDown(e: MouseEvent) {
    if (e.button !== 0 || props.values.length === 0) return;
    const r = svg.getBoundingClientRect();
    const i = Math.min(props.values.length - 1, Math.max(0, Math.floor(((e.clientX - r.left) / r.width) * props.values.length)));
    setDragging(true);
    const move = (ev: MouseEvent) => {
      const [lo, hi] = range();
      const f = 1 - Math.min(1, Math.max(0, (ev.clientY - r.top) / r.height));
      const next = [...props.values];
      next[i] = clean(lo + f * (hi - lo));
      props.onChange(next);
    };
    const up = () => {
      setDragging(false);
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
    };
    move(e);
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  }

  const fmt = (v: number) => (props.integer ? String(Math.round(v)) : String(+v.toPrecision(6)));
  const joined = () => props.values.map(fmt).join(props.separator === "" ? "" : props.separator.trim() === "" ? " " : props.separator);
  const [invalid, setInvalid] = createSignal(false);

  function parse(text: string): number[] | null {
    const parts = props.separator === "" ? text.replace(/\s+/g, "").split("") : text.split(/[\s,;_]+/).filter((x) => x !== "");
    if (parts.length === 0) return null;
    const out = parts.map(Number);
    return out.some((x) => !isFinite(x)) ? null : out.map(clean);
  }

  const zeroY = () => Math.min(H, Math.max(0, vy(0)));
  return (
    <div class="list-editor">
      <svg ref={svg} class="list-bars" height={H} onMouseDown={onDown} role="img" aria-label={`${props.name}: ${joined()}`}>
        <For each={props.values}>
          {(v, i) => {
            const w = () => 100 / props.values.length;
            return (
              <rect
                x={`${i() * w() + w() * 0.1}%`}
                width={`${w() * 0.8}%`}
                y={Math.min(vy(v), zeroY())}
                height={Math.max(1, Math.abs(zeroY() - vy(v)))}
                class="list-bar"
                classList={{ neg: v < 0 }}
              />
            );
          }}
        </For>
      </svg>
      <input
        class="list-text"
        classList={{ invalid: invalid() }}
        value={joined()}
        spellcheck={false}
        aria-label={props.name}
        onInput={(e) => setInvalid(parse(e.currentTarget.value) === null)}
        onChange={(e) => {
          const next = parse(e.currentTarget.value);
          if (next) {
            setInvalid(false);
            props.onChange(next);
          }
        }}
      />
    </div>
  );
}
