// Tables (Tap Delay's taps, Repeater's segments, harmonics, Tesselate's sources), decided
// 2026-12-07: a compact grid in the panel, plus a wide editor over the waveform that draws the
// table its own way: segments (Start/End positions in the sound) as spans across the
// selection, everything else as stems (first column across, second up). In the wide editor,
// click adds a row, drag moves it, double-click or Delete removes it; the full grid sits below.
import { createSignal, For, Index, onCleanup, onMount } from "solid-js";
import ChoiceField from "./ChoiceField";
import { Show } from "./Show";

export interface TableColumn {
  name: string;
  min: number;
  max: number;
  step: number;
  default: number;
  scale: string;
  integer?: boolean;
  must_be_distinct?: boolean;
  /** Shown after each value, e.g. "%" for a node's time column (decided 2026-12-08). */
  suffix?: string;
  /** The cell picks one of these and holds its index (Vowels). */
  options?: string[];
}

/** What stands after a column's values. */
const suffixOf = (c: TableColumn) => c.suffix ?? (c.scale === "percent_of_input_duration" ? "%" : undefined);

export interface TableSpec {
  name: string;
  columns: TableColumn[];
  rows: number[][];
  /** The column that must stay strictly ascending, if any. */
  timeColumn: number | null;
  /** Rows follow the number of inputs: no adding or removing. */
  fixedRows: boolean;
  /** Length of the selection, in seconds. */
  duration: number;
  /** Render: applies the rows and renders the preview, keeping the editor open. */
  render?: (rows: number[][]) => void;
}

/** A new row: each column at its default; a distinct or time column past the largest value so
 * far (a time column must stay strictly ascending). */
export function newRow(columns: TableColumn[], rows: number[][], timeColumn: number | null = null): number[] {
  return columns.map((c, j) => {
    if (j === timeColumn && rows.length > 0) {
      const top = Math.max(...rows.map((r) => r[j]));
      return cleanCell(c, top + (c.default > 0 ? c.default : c.step || 0.01));
    }
    if (!c.must_be_distinct || rows.length === 0) return c.default;
    const top = Math.max(...rows.map((r) => r[j]));
    return Math.min(c.max, top + Math.max(c.step, 0.01));
  });
}

export function cleanCell(c: TableColumn, x: number) {
  if (c.step > 0) x = Math.round(x / c.step) * c.step;
  x = Math.min(c.max, Math.max(c.min, x));
  return c.integer ? Math.round(x) : +x.toPrecision(6);
}

/** Rows in order of the time column, when the table has one (CDP wants it ascending). */
export function ordered(rows: number[][], timeColumn: number | null) {
  return timeColumn === null ? rows : [...rows].sort((a, b) => a[timeColumn] - b[timeColumn]);
}

/** The grid: one input per cell, × per row, "+ row". */
export function TableGrid(props: {
  name: string;
  columns: TableColumn[];
  rows: number[][];
  timeColumn: number | null;
  fixedRows: boolean;
  onChange: (rows: number[][]) => void;
  selected?: number | null;
  onSelect?: (i: number) => void;
}) {
  const set = (i: number, j: number, x: number) => {
    const rows = props.rows.map((r) => [...r]);
    rows[i][j] = cleanCell(props.columns[j], x);
    props.onChange(ordered(rows, props.timeColumn));
  };
  return (
    <div class="table-grid">
      <table>
        <thead>
          <tr>
            <For each={props.columns}>{(c) => <th title={c.name}>{c.name}</th>}</For>
            <th />
          </tr>
        </thead>
        <tbody>
          <Index each={props.rows}>
            {(row, i) => (
              <tr classList={{ on: props.selected === i }} onClick={() => props.onSelect?.(i)}>
                <Index each={row()}>
                  {(x, j) => (
                    <td classList={{ "has-suffix": !!suffixOf(props.columns[j]) }}>
                      <Show
                        when={props.columns[j].options?.length}
                        fallback={
                          <input
                            type="number"
                            value={x()}
                            step={props.columns[j].integer ? 1 : props.columns[j].step || "any"}
                            aria-label={`${props.name}, row ${i + 1}, ${props.columns[j].name}`}
                            onChange={(e) => {
                              const n = parseFloat(e.currentTarget.value);
                              if (!isNaN(n)) set(i, j, n);
                            }}
                          />
                        }
                      >
                        <ChoiceField
                          label={`${props.name}, row ${i + 1}, ${props.columns[j].name}`}
                          options={props.columns[j].options!.map((o, n) => ({ value: String(n), label: o }))}
                          value={String(x())}
                          onChange={(o) => set(i, j, Number(o))}
                        />
                      </Show>
                      <Show when={suffixOf(props.columns[j])}>
                        <span class="cell-suffix">{suffixOf(props.columns[j])}</span>
                      </Show>
                    </td>
                  )}
                </Index>
                <td>
                  <Show when={!props.fixedRows && props.rows.length > 1}>
                    <button
                      class="row-x"
                      aria-label={`Remove row ${i + 1}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        props.onChange(props.rows.filter((_, k) => k !== i));
                      }}
                    >
                      ×
                    </button>
                  </Show>
                </td>
              </tr>
            )}
          </Index>
        </tbody>
      </table>
      <Show when={!props.fixedRows}>
        <button class="add-row" onClick={() => props.onChange(ordered([...props.rows, newRow(props.columns, props.rows, props.timeColumn)], props.timeColumn))}>
          + row
        </button>
      </Show>
    </div>
  );
}

/** The wide editor over the waveform. */
export default function TableEditor(props: {
  spec: TableSpec;
  x0: number;
  x1: number;
  width: number;
  height: number;
  onDone: (rows: number[][]) => void;
  onCancel: () => void;
}) {
  const s = props.spec;
  const cols = s.columns;
  const [rows, setRows] = createSignal<number[][]>(s.rows.map((r) => [...r]));
  const [sel, setSel] = createSignal<number | null>(null);
  const top = 34;
  const gridH = Math.min(220, Math.max(110, 26 * (s.rows.length + 2)));
  const plotTop = top + 10;
  const plotBottom = () => props.height - gridH - 16;
  const spans = cols.length >= 2 && /^start$/i.test(cols[0].name) && /^end$/i.test(cols[1].name);

  // Stems: the first column across (its range fitted to the data), the second up.
  const xRange = (): [number, number] => {
    const c = cols[0];
    // Fitted to the data, with room to grow: catalog maxima (60 s of delay, 1024 harmonics) would
    // crowd everything into the left edge.
    const hi = Math.max(...rows().map((r) => r[0]), c.default);
    return [c.min, Math.min(c.max, Math.max(c.min + 4 * (c.step || 1), hi * 1.5, c.default * 4))];
  };
  const [xr, setXr] = createSignal(xRange());
  const L = () => (spans ? props.x0 : 56);
  const R = () => (spans ? props.x1 : props.width - 28);
  const xOf = (v: number) => (spans ? L() + (v / Math.max(1e-9, s.duration)) * (R() - L()) : L() + ((v - xr()[0]) / (xr()[1] - xr()[0] || 1)) * (R() - L()));
  const vOfX = (x: number) => (spans ? ((x - L()) / Math.max(1, R() - L())) * s.duration : xr()[0] + ((x - L()) / Math.max(1, R() - L())) * (xr()[1] - xr()[0]));
  const yc = cols[1];
  const yOf = (v: number) => plotBottom() - ((v - yc.min) / (yc.max - yc.min || 1)) * (plotBottom() - plotTop);
  const vOfY = (y: number) => yc.min + (1 - (y - plotTop) / Math.max(1, plotBottom() - plotTop)) * (yc.max - yc.min);
  const laneH = () => Math.max(10, Math.min(28, (plotBottom() - plotTop) / Math.max(1, rows().length)));
  const laneY = (i: number) => plotTop + i * laneH();

  let svg!: SVGSVGElement;
  const local = (e: MouseEvent) => {
    const r = svg.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top] as const;
  };
  const commit = (next: number[][]) => setRows(next);

  function hit(x: number, y: number): { i: number; part: "start" | "end" | "body" | "head" } | null {
    const list = rows();
    for (let i = 0; i < list.length; i++) {
      const r = list[i];
      if (spans) {
        const a = xOf(r[0]), b = xOf(r[1]), ly = laneY(i);
        if (y < ly || y > ly + laneH() - 2) continue;
        if (Math.abs(x - a) <= 5) return { i, part: "start" };
        if (Math.abs(x - b) <= 5) return { i, part: "end" };
        if (x > Math.min(a, b) && x < Math.max(a, b)) return { i, part: "body" };
      } else if (Math.hypot(xOf(r[0]) - x, yOf(r[1]) - y) <= 8) return { i, part: "head" };
    }
    return null;
  }

  function onDown(e: MouseEvent) {
    if (e.button !== 0) return;
    const [x, y] = local(e);
    if (y < plotTop || y > plotBottom()) return;
    let h = hit(x, y);
    if (!h) {
      if (s.fixedRows) return;
      const row = newRow(cols, rows(), s.timeColumn);
      if (spans) {
        const t = vOfX(x);
        row[0] = cleanCell(cols[0], t);
        row[1] = cleanCell(cols[1], Math.min(s.duration, t + s.duration / 10));
      } else {
        row[0] = cleanCell(cols[0], vOfX(x));
        row[1] = cleanCell(cols[1], vOfY(y));
      }
      const next = ordered([...rows(), row], s.timeColumn);
      commit(next);
      h = { i: next.indexOf(row), part: spans ? "body" : "head" };
    }
    const { i, part } = h;
    setSel(i);
    const start = rows()[i].slice();
    const [sx] = [x];
    const move = (ev: MouseEvent) => {
      const [mx, my] = local(ev);
      const r = start.slice();
      if (spans) {
        const dt = vOfX(mx) - vOfX(sx);
        if (part === "start") r[0] = cleanCell(cols[0], Math.min(start[1] - 0.001, start[0] + dt));
        else if (part === "end") r[1] = cleanCell(cols[1], Math.max(start[0] + 0.001, start[1] + dt));
        else {
          const d = Math.max(-start[0], Math.min(s.duration - start[1], dt));
          r[0] = cleanCell(cols[0], start[0] + d);
          r[1] = cleanCell(cols[1], start[1] + d);
        }
      } else {
        r[0] = cleanCell(cols[0], vOfX(mx));
        r[1] = cleanCell(cols[1], vOfY(my));
      }
      setRows((l) => l.map((row, k) => (k === i ? r : row)));
    };
    const up = () => {
      // The time column is put back in order once the drag ends, and the axis refitted.
      const l = rows();
      const moved = l[i];
      const next = ordered(l, s.timeColumn);
      setRows(next);
      setSel(next.indexOf(moved));
      if (!spans) setXr(xRange());
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  }

  function remove(i: number) {
    if (s.fixedRows || rows().length <= 1) return;
    setRows(rows().filter((_, k) => k !== i));
    setSel(null);
  }

  onMount(() => {
    const key = (e: KeyboardEvent) => {
      const typing = (e.target as HTMLElement)?.tagName === "INPUT";
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        props.onCancel();
      } else if (e.key === "Enter" && !typing) {
        e.preventDefault();
        e.stopImmediatePropagation();
        props.onDone(rows());
      } else if ((e.key === "Delete" || e.key === "Backspace") && !typing) {
        const i = sel();
        if (i !== null) {
          e.preventDefault();
          e.stopImmediatePropagation();
          remove(i);
        }
      } else if (e.key === " " && !typing) {
        e.stopImmediatePropagation();
      }
    };
    window.addEventListener("keydown", key, true);
    onCleanup(() => window.removeEventListener("keydown", key, true));
  });

  const fmt = (v: number) => String(+v.toPrecision(4));
  return (
    <div class="auto-editor" onMouseDown={(e) => e.stopPropagation()} onWheel={(e) => e.stopPropagation()}>
      <div class="auto-bar">
        <b>{s.name}</b>
        <span class="auto-spacer" />
        <button class="btn" onClick={props.onCancel}>
          Cancel
        </button>
        <Show when={s.render}>
          <button class="btn" onClick={() => s.render?.(rows())}>
            Render
          </button>
        </Show>
        <button class="btn primary-small" onClick={() => props.onDone(rows())}>
          Close
        </button>
      </div>
      <svg
        ref={svg}
        class="auto-svg"
        width={props.width}
        height={props.height - gridH}
        onMouseDown={onDown}
        onDblClick={(e) => {
          const [x, y] = local(e);
          const h = hit(x, y);
          if (h) remove(h.i);
        }}
      >
        <Show
          when={spans}
          fallback={
            <>
              <rect x="0" y={top} width={props.width} height={props.height - gridH - top} class="auto-own-bg" />
              <line x1={L()} y1={plotBottom()} x2={R()} y2={plotBottom()} class="auto-grid" />
              <text x={L()} y={plotBottom() + 13} class="auto-scale">{`${cols[0].name} ${fmt(xr()[0])}`}</text>
              <text x={R()} y={plotBottom() + 13} class="auto-scale" text-anchor="end">{fmt(xr()[1])}</text>
              <text x={L() - 6} y={plotTop + 10} class="auto-scale" text-anchor="end">{fmt(yc.max)}</text>
              <text x={L() - 6} y={plotBottom()} class="auto-scale" text-anchor="end">{fmt(yc.min)}</text>
            </>
          }
        >
          <rect x="0" y={top} width={props.x0} height={props.height - gridH - top} class="auto-outside" />
          <rect x={props.x1} y={top} width={Math.max(0, props.width - props.x1)} height={props.height - gridH - top} class="auto-outside" />
          <line x1={props.x0} y1={top} x2={props.x0} y2={props.height - gridH} class="auto-edge" />
          <line x1={props.x1} y1={top} x2={props.x1} y2={props.height - gridH} class="auto-edge" />
        </Show>
        <For each={rows()}>
          {(r, i) =>
            spans ? (
              <g classList={{ "tbl-on": sel() === i() }}>
                <rect x={Math.min(xOf(r[0]), xOf(r[1]))} y={laneY(i())} width={Math.max(2, Math.abs(xOf(r[1]) - xOf(r[0])))} height={laneH() - 2} rx="3" class="tbl-span" />
                <Show when={cols.length > 2}>
                  <text x={Math.min(xOf(r[0]), xOf(r[1])) + 5} y={laneY(i()) + laneH() / 2 + 4} class="tbl-span-label">{`${fmt(r[2])}×`}</text>
                </Show>
              </g>
            ) : (
              <g classList={{ "tbl-on": sel() === i() }}>
                <line x1={xOf(r[0])} y1={plotBottom()} x2={xOf(r[0])} y2={yOf(r[1])} class="tbl-stem" />
                <circle cx={xOf(r[0])} cy={yOf(r[1])} r="5" class="tbl-head" />
              </g>
            )
          }
        </For>
      </svg>
      <div class="tbl-wide-grid" style={{ top: `${props.height - gridH}px`, height: `${gridH}px` }}>
        <TableGrid
          name={s.name}
          columns={cols}
          rows={rows()}
          timeColumn={s.timeColumn}
          fixedRows={s.fixedRows}
          onChange={(r) => setRows(r)}
          selected={sel()}
          onSelect={setSel}
        />
      </div>
    </div>
  );
}
