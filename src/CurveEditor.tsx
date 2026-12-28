// The pitch-curve editor (M1′ L, decided 2026-12-10): the curve drawn over its source's
// waveform (dimmed) in Hz on a log scale, and a panel on the right with the time / Hz table,
// Transform…, Undo, Redo, Save Curve… and Done. Its own undo; while it is open Ctrl+Z /
// Ctrl+Shift+Z undo the curve, Delete removes the selected point and Esc closes it.
import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount } from "solid-js";
import { Show } from "./Show";
import { createStore, reconcile } from "solid-js/store";
import { X } from "lucide-solid";
import * as api from "./api";
import type { DataInfo, ParamValue, ProcessDef } from "./api";
import HelpButton from "./HelpPanel";
import ParamList from "./ParamList";

type Pt = [number, number];

/** The editor's state, shared by the graph and the panel. */
export function createCurveEditor(row: () => DataInfo | null, onChanged: () => Promise<void>) {
  const [points, setPoints] = createSignal<Pt[]>([]);
  const [preview, setPreview] = createSignal<Pt[] | null>(null);
  const [selected, setSelected] = createSignal<number | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  const load = async () => {
    const r = row();
    if (!r || r.kind !== "curve") return setPoints([]);
    setPoints(await api.curvePoints(r.id));
  };
  createEffect(on(() => [row()?.id, row()?.generation], () => void load()));
  createEffect(on(() => row()?.id, () => {
    setSelected(null);
    setPreview(null);
  }));
  async function edit(next: Pt[]) {
    const r = row();
    if (!r) return;
    setPoints(next);
    setPreview(null);
    try {
      await api.curveEdit(r.id, next, "Edit");
    } catch (e) {
      setError(String(e));
    }
    await onChanged();
  }
  async function undo(redo: boolean) {
    const r = row();
    if (!r || !(redo ? r.canRedo : r.canUndo)) return;
    await api.curveUndo(r.id, redo);
    setPreview(null);
    await onChanged();
  }
  function removeSelected() {
    const i = selected();
    if (i === null) return;
    setSelected(null);
    void edit(points().filter((_, k) => k !== i));
  }
  return { row, points, setPoints, preview, setPreview, selected, setSelected, edit, undo, removeSelected, error, setError, changed: onChanged };
}
export type CurveEditorState = ReturnType<typeof createCurveEditor>;

/** Hz shown: the voiced points with an octave of room, 20 Hz – 12 kHz. */
function hzRange(points: Pt[]): [number, number] {
  const voiced = points.map((p) => p[1]).filter((h) => h > 0);
  if (!voiced.length) return [50, 1000];
  const lo = Math.max(20, Math.min(...voiced) / 2);
  const hi = Math.min(12000, Math.max(...voiced) * 2);
  return hi > lo * 1.5 ? [lo, hi] : [lo / 1.5, hi * 1.5];
}

/** The unvoiced marks' strip at the bottom edge. */
const LANE = 12;

/** The curve over the waveform. `x(secs)` / `secs(x)`: seconds in the source file ↔ pixels. */
export function CurveGraph(props: {
  ed: CurveEditorState;
  left: number;
  width: number;
  height: number;
  x: (secs: number) => number;
  secs: (x: number) => number;
}) {
  const ed = props.ed;
  const start = () => ed.row()?.startSecs ?? 0;
  const [range, setRange] = createSignal<[number, number]>([50, 1000]);
  let dragging = false;
  // The scale is fitted when a curve opens and only widens afterwards, so an edit or a
  // transform shows as the line moving.
  let fittedFor: number | null = null;
  createEffect(() => {
    const p = ed.points();
    const id = ed.row()?.id ?? null;
    if (dragging || !p.length) return;
    const fit = hzRange(p);
    if (fittedFor !== id) {
      fittedFor = id;
      setRange(fit);
      return;
    }
    const [lo, hi] = range();
    const voiced = p.map((q) => q[1]).filter((h) => h > 0);
    if (voiced.some((h) => h < lo || h > hi)) setRange([Math.min(lo, fit[0]), Math.max(hi, fit[1])]);
  });
  const top = 8;
  const bottom = () => props.height - LANE - 4;
  const yOf = (hz: number) => {
    if (hz <= 0) return props.height - LANE / 2;
    const [lo, hi] = range();
    const f = (Math.log(hz) - Math.log(lo)) / (Math.log(hi) - Math.log(lo));
    return bottom() - f * (bottom() - top);
  };
  const hzOf = (y: number) => {
    if (y > props.height - LANE) return 0;
    const [lo, hi] = range();
    const f = (bottom() - Math.min(bottom(), Math.max(top, y))) / (bottom() - top);
    return Math.exp(Math.log(lo) + f * (Math.log(hi) - Math.log(lo)));
  };
  const xOf = (t: number) => props.x(start() + t);
  /** Voiced runs as path data; a 0 Hz point breaks the line. */
  const pathOf = (pts: Pt[]) => {
    let d = "";
    let pen = false;
    for (const [t, hz] of pts) {
      if (hz <= 0) {
        pen = false;
        continue;
      }
      d += `${pen ? "L" : "M"}${xOf(t).toFixed(1)},${yOf(hz).toFixed(1)}`;
      pen = true;
    }
    return d;
  };
  /** Point dots only where they don't crowd. */
  const dense = createMemo(() => {
    const p = ed.points();
    if (p.length < 2) return false;
    return (xOf(p[p.length - 1][0]) - xOf(p[0][0])) / p.length < 5;
  });
  const grid = createMemo(() => {
    const [lo, hi] = range();
    const out: number[] = [];
    for (let hz = 27.5; hz <= hi; hz *= 2) if (hz >= lo) out.push(hz);
    return out;
  });
  function nearest(px: number, py: number): number | null {
    let best: number | null = null;
    let bestD = 8;
    ed.points().forEach(([t, hz], i) => {
      const d = Math.hypot(xOf(t) - px, yOf(hz) - py);
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    });
    return best;
  }
  let svg!: SVGSVGElement;
  const local = (e: MouseEvent): [number, number] => {
    const r = svg.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  };
  function onDown(e: MouseEvent) {
    e.stopPropagation();
    if (e.button !== 0) return;
    const [px, py] = local(e);
    const i = nearest(px, py);
    ed.setSelected(i);
    if (i === null) return;
    dragging = true;
    const orig = ed.points();
    const lo = i > 0 ? orig[i - 1][0] : -Infinity;
    const hi = i < orig.length - 1 ? orig[i + 1][0] : Infinity;
    let moved = false;
    const move = (ev: MouseEvent) => {
      const [mx, my] = local(ev);
      const t = Math.min(hi, Math.max(lo, props.secs(mx) - start()));
      const next = orig.slice();
      next[i] = [Math.max(0, t), hzOf(my)];
      moved = true;
      ed.setPoints(next);
    };
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      dragging = false;
      if (moved) void ed.edit(ed.points());
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  }
  function onDbl(e: MouseEvent) {
    e.stopPropagation();
    const [px, py] = local(e);
    if (nearest(px, py) !== null) return;
    const t = Math.max(0, props.secs(px) - start());
    const next: Pt[] = [...ed.points(), [t, hzOf(py)]];
    next.sort((a, b) => a[0] - b[0]);
    ed.setSelected(next.findIndex((p) => p[0] === t));
    void ed.edit(next);
  }
  function onContext(e: MouseEvent) {
    e.preventDefault();
    e.stopPropagation();
    const [px, py] = local(e);
    const i = nearest(px, py);
    if (i === null) return;
    ed.setSelected(null);
    void ed.edit(ed.points().filter((_, k) => k !== i));
  }
  return (
    <svg
      ref={svg}
      class="curve-graph"
      style={{ left: `${props.left}px`, width: `${props.width}px`, height: `${props.height}px` }}
      onMouseDown={onDown}
      onDblClick={onDbl}
      onContextMenu={onContext}
    >
      <rect x="0" y="0" width={props.width} height={props.height} class="curve-dim" />
      <For each={grid()}>
        {(hz) => (
          <>
            <line x1="0" x2={props.width} y1={yOf(hz)} y2={yOf(hz)} class="curve-grid" />
            <text x="4" y={yOf(hz) - 3} class="curve-label">{`${Math.round(hz)} Hz`}</text>
          </>
        )}
      </For>
      <line x1="0" x2={props.width} y1={props.height - LANE} y2={props.height - LANE} class="curve-grid" />
      <Show when={ed.preview()}>{(p) => <path d={pathOf(p())} class="curve-preview" />}</Show>
      <path d={pathOf(ed.points())} class="curve-line" />
      <For each={ed.points()}>
        {([t, hz], i) => (
          <Show when={hz <= 0 || !dense() || ed.selected() === i()}>
            {hz <= 0 ? (
              <line x1={xOf(t)} x2={xOf(t)} y1={props.height - LANE + 2} y2={props.height - 2} class="curve-unvoiced" classList={{ sel: ed.selected() === i() }} />
            ) : (
              <circle cx={xOf(t)} cy={yOf(hz)} r={ed.selected() === i() ? 4.5 : 3} class="curve-point" classList={{ sel: ed.selected() === i() }} />
            )}
          </Show>
        )}
      </For>
    </svg>
  );
}

const ROW_H = 24;

/** The right-hand panel. */
export function CurvePanel(props: { ed: CurveEditorState; helpKey: string; onSave: () => void; onDone: () => void }) {
  const ed = props.ed;
  const row = () => ed.row();
  const [mode, setMode] = createSignal<"table" | "list" | "params">("table");
  const [transforms, setTransforms] = createSignal<{ key: string; title: string }[]>([]);
  const [tkey, setTkey] = createSignal<string | null>(null);
  const [def, setDef] = createSignal<ProcessDef | null>(null);
  const [values, setValues] = createStore<ParamValue[]>([]);
  const [defaults, setDefaults] = createSignal<ParamValue[]>([]);
  const [busy, setBusy] = createSignal(false);
  onMount(() => void api.curveTransforms().then(setTransforms));
  createEffect(on(() => row()?.id, () => {
    setMode("table");
    ed.setError(null);
  }));

  // Keys while the editor is open (decided 2026-12-10).
  onMount(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT")) return;
      const mod = e.ctrlKey || e.metaKey;
      let handled = true;
      if (mod && e.key.toLowerCase() === "z") void ed.undo(e.shiftKey);
      // Delete belongs to the curve while its editor is open, point selected or not: it must
      // never reach the audio's Delete underneath.
      else if (e.key === "Delete") ed.removeSelected();
      else if (e.key === "Escape") props.onDone();
      else handled = false;
      if (handled) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    window.addEventListener("keydown", onKey, true);
    onCleanup(() => window.removeEventListener("keydown", onKey, true));
  });

  async function pick(key: string) {
    const form = await api.processForm(key, null);
    if (!form) return;
    setTkey(key);
    setDef(form.def);
    setValues(reconcile(form.values));
    setDefaults(form.values);
    ed.setPreview(null);
    ed.setError(null);
    setMode("params");
  }
  async function run(apply: boolean) {
    const r = row();
    const k = tkey();
    if (!r || !k) return;
    setBusy(true);
    ed.setError(null);
    try {
      const pts = await api.curveTransform(r.id, k, JSON.parse(JSON.stringify(values)), apply);
      if (apply) {
        ed.setPreview(null);
        setMode("table");
        await ed.changed();
      } else ed.setPreview(pts);
    } catch (e) {
      ed.setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  // The table: only the rows in view are drawn.
  const [scroll, setScroll] = createSignal(0);
  const [viewH, setViewH] = createSignal(400);
  const [editing, setEditing] = createSignal<{ i: number; col: 0 | 1 } | null>(null);
  const visible = createMemo(() => {
    const n = ed.points().length;
    const first = Math.max(0, Math.floor(scroll() / ROW_H) - 4);
    const last = Math.min(n, Math.ceil((scroll() + viewH()) / ROW_H) + 4);
    return Array.from({ length: Math.max(0, last - first) }, (_, k) => first + k);
  });
  let tableEl: HTMLDivElement | undefined;
  createEffect(on(ed.selected, (i) => {
    if (i === null || !tableEl) return;
    const y = i * ROW_H;
    if (y < tableEl.scrollTop || y + ROW_H > tableEl.scrollTop + tableEl.clientHeight) tableEl.scrollTop = y - tableEl.clientHeight / 2;
  }));
  function commitCell(i: number, col: 0 | 1, text: string) {
    setEditing(null);
    const pts = ed.points().slice();
    const v = text.trim() === "" || text.trim() === "—" ? 0 : Number(text);
    if (!isFinite(v) || v < 0) return;
    pts[i] = col === 0 ? [v, pts[i][1]] : [pts[i][0], v];
    pts.sort((a, b) => a[0] - b[0]);
    void ed.edit(pts);
  }

  return (
    <aside class="panel curve-panel">
      <div class="panel-sec">
        <div class="panel-title">
          <h2>Pitch curve</h2>
        </div>
        <div class="panel-crumb">{row()?.name}</div>
      </div>
      <Show when={mode() === "table"}>
        <div class="panel-sec curve-table-sec">
          <div class="curve-table-head">
            <span>Time (s)</span>
            <span>Hz</span>
          </div>
          <div
            class="curve-table"
            ref={(el) => {
              tableEl = el;
              setTimeout(() => setViewH(el.clientHeight));
            }}
            onScroll={(e) => setScroll(e.currentTarget.scrollTop)}
          >
            <div style={{ height: `${ed.points().length * ROW_H}px`, position: "relative" }}>
              <For each={visible()}>
                {(i) => {
                  const p = () => ed.points()[i];
                  return (
                    <Show when={p()}>
                      <div class="curve-row" classList={{ sel: ed.selected() === i }} style={{ top: `${i * ROW_H}px` }} onClick={() => ed.setSelected(i)}>
                        {([0, 1] as const).map((col) => (
                          <Show
                            when={editing()?.i === i && editing()?.col === col}
                            fallback={
                              <span class="curve-cell" onDblClick={() => setEditing({ i, col })}>
                                {col === 0 ? p()[0].toFixed(3) : p()[1] > 0 ? p()[1].toFixed(1) : "—"}
                              </span>
                            }
                          >
                            <input
                              class="curve-input"
                              value={col === 0 ? p()[0].toFixed(3) : p()[1] > 0 ? p()[1].toFixed(1) : ""}
                              ref={(el) => setTimeout(() => { el.focus(); el.select(); })}
                              onKeyDown={(e) => {
                                e.stopPropagation();
                                if (e.key === "Enter") commitCell(i, col, e.currentTarget.value);
                                if (e.key === "Escape") setEditing(null);
                              }}
                              onBlur={(e) => commitCell(i, col, e.currentTarget.value)}
                            />
                          </Show>
                        ))}
                      </div>
                    </Show>
                  );
                }}
              </For>
            </div>
          </div>
        </div>
        <div class="panel-sec">
          <div class="panel-row">
            <button class="btn grow" disabled={!row()?.canTransform} title={row()?.canTransform ? "" : "Transforms need a curve extracted from audio."} onClick={() => setMode("list")}>
              Transform…
            </button>
          </div>
          <Show when={!row()?.canTransform}>
            <div class="prm-note-line">Transforms need a curve extracted from audio.</div>
          </Show>
          <div class="panel-row">
            <button class="btn grow" disabled={!row()?.canUndo} onClick={() => void ed.undo(false)}>Undo</button>
            <button class="btn grow" disabled={!row()?.canRedo} onClick={() => void ed.undo(true)}>Redo</button>
          </div>
          <div class="panel-row">
            <button class="btn grow" onClick={props.onSave}>Save Curve…</button>
            <button class="btn grow" onClick={props.onDone}>Done</button>
          </div>
        </div>
      </Show>
      <Show when={mode() === "list"}>
        <div class="panel-sec">
          <div class="panel-title">
            <h2>Transform…</h2>
            <button class="icon" aria-label="Back" onClick={() => setMode("table")}>
              <X size={16} />
            </button>
          </div>
          <div class="curve-transforms">
            <For each={transforms()}>{(t) => <button class="proc-row" onClick={() => void pick(t.key)}>{t.title}</button>}</For>
          </div>
        </div>
      </Show>
      <Show when={mode() === "params" && def()}>
        {(d) => (
          <>
            <div class="panel-sec">
              <div class="panel-title">
                <h2 title={d().description}>{d().title}</h2>
                <HelpButton def={d()} keyLabel={props.helpKey} params={() => d().params.map((_, i) => i)} />
                <button class="icon" aria-label="Back" onClick={() => { ed.setPreview(null); setMode("list"); }}>
                  <X size={16} />
                </button>
              </div>
            </div>
            <div class="panel-sec panel-params">
              <ParamList
                ctx={{
                  def: () => d(),
                  values,
                  defaults,
                  setValue: (i, v) => {
                    setValues(i, reconcile(v));
                    ed.setPreview(null);
                  },
                  duration: () => row()?.lenSecs ?? 1,
                  inputCount: () => 1,
                  hidden: () => false,
                  curveOf: () => null,
                  laneRange: () => [0, 1],
                  currentArcs: () => [],
                  fieldNumber: (_r, f) => f,
                }}
              />
            </div>
            <div class="panel-sec panel-apply">
              <div class="panel-row">
                <button class="btn grow" disabled={busy()} onClick={() => void run(false)}>Preview</button>
                <button class="btn primary grow" disabled={busy()} onClick={() => void run(true)}>Apply</button>
              </div>
            </div>
          </>
        )}
      </Show>
      <Show when={ed.error()}>
        <div class="panel-sec">
          <div class="prm-note-line failed">{ed.error()}</div>
        </div>
      </Show>
    </aside>
  );
}
