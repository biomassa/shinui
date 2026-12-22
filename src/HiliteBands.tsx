// Hilite Band's bands (decided 2026-12-07): one row per band, its range in Hz and four
// toggles, each showing its value when on: Amp (level), Ramp (level it ramps to), Transpose
// (× multiplier or + Hz) and Add (adds the transposed partials; needs Transpose). CDP refuses a
// row with every toggle off; such a row is marked.
import { Index } from "solid-js";
import { Show } from "./Show";
import type { TableColumn } from "./TableEditor";
import { cleanCell } from "./TableEditor";

export interface BandRow {
  lofrq: number;
  hifrq: number;
  amp_bit: boolean;
  ramp_bit: boolean;
  transpose_bit: boolean;
  add_bit: boolean;
  amp1: number;
  amp2: number;
  transpose_value: number;
  transpose_additive: boolean;
}

export default function HiliteBands(props: {
  name: string;
  kind: { lofrq: TableColumn; hifrq: TableColumn; amp1: TableColumn; amp2: TableColumn; transpose: TableColumn };
  rows: BandRow[];
  onChange: (rows: BandRow[]) => void;
}) {
  const k = props.kind;
  const set = (i: number, patch: Partial<BandRow>) => {
    const rows = props.rows.map((r) => ({ ...r }));
    Object.assign(rows[i], patch);
    // Add only means something after Transpose.
    if (!rows[i].transpose_bit) rows[i].add_bit = false;
    props.onChange(rows);
  };
  const num = (c: TableColumn, value: number, label: string, onSet: (x: number) => void) => (
    <input
      type="number"
      class="band-num"
      value={value}
      step={c.step || "any"}
      aria-label={label}
      onClick={(e) => e.stopPropagation()}
      onChange={(e) => {
        const x = parseFloat(e.currentTarget.value);
        if (!isNaN(x)) onSet(cleanCell(c, x));
      }}
    />
  );
  const fresh = (): BandRow => ({
    lofrq: k.lofrq.default,
    hifrq: k.hifrq.default,
    amp_bit: true,
    ramp_bit: false,
    transpose_bit: false,
    add_bit: false,
    amp1: k.amp1.default,
    amp2: k.amp2.default,
    transpose_value: k.transpose.default,
    transpose_additive: false,
  });
  return (
    <div class="bands">
      <div class="band-head">
        <span>Band (Hz)</span>
        <span>Changes</span>
      </div>
      <Index each={props.rows}>
        {(r, i) => (
          <div class="band-row" classList={{ invalid: !r().amp_bit && !r().ramp_bit && !r().transpose_bit }}>
            <div class="band-range">
              {num(k.lofrq, r().lofrq, `${props.name} ${i + 1}, ${k.lofrq.name}`, (x) => set(i, { lofrq: x }))}
              <span>–</span>
              {num(k.hifrq, r().hifrq, `${props.name} ${i + 1}, ${k.hifrq.name}`, (x) => set(i, { hifrq: x }))}
              <Show when={props.rows.length > 1}>
                <button class="row-x" aria-label={`Remove band ${i + 1}`} onClick={() => props.onChange(props.rows.filter((_, j) => j !== i))}>
                  ×
                </button>
              </Show>
            </div>
            <div class="band-tags">
              <span class="tag" classList={{ on: r().amp_bit }} onClick={() => set(i, { amp_bit: !r().amp_bit })}>
                Amp
                <Show when={r().amp_bit}>{num(k.amp1, r().amp1, `${props.name} ${i + 1}, ${k.amp1.name}`, (x) => set(i, { amp1: x }))}</Show>
              </span>
              <span class="tag" classList={{ on: r().ramp_bit }} onClick={() => set(i, { ramp_bit: !r().ramp_bit })}>
                Ramp
                <Show when={r().ramp_bit}>
                  <span>→</span>
                  {num(k.amp2, r().amp2, `${props.name} ${i + 1}, ${k.amp2.name}`, (x) => set(i, { amp2: x }))}
                </Show>
              </span>
              <span class="tag" classList={{ on: r().transpose_bit }} onClick={() => set(i, { transpose_bit: !r().transpose_bit })}>
                Transpose
                <Show when={r().transpose_bit}>
                  <button
                    class="band-op"
                    aria-label={k.transpose.name}
                    onClick={(e) => {
                      e.stopPropagation();
                      set(i, { transpose_additive: !r().transpose_additive });
                    }}
                  >
                    {r().transpose_additive ? "+" : "×"}
                  </button>
                  {num(k.transpose, r().transpose_value, `${props.name} ${i + 1}, ${k.transpose.name}`, (x) => set(i, { transpose_value: x }))}
                </Show>
              </span>
              <span
                class="tag"
                classList={{ on: r().add_bit, off: !r().transpose_bit }}
                onClick={() => r().transpose_bit && set(i, { add_bit: !r().add_bit })}
              >
                Add
              </span>
            </div>
          </div>
        )}
      </Index>
      <button class="add-row" onClick={() => props.onChange([...props.rows, fresh()])}>
        + band
      </button>
    </div>
  );
}
