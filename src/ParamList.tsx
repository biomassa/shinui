// The parameters of one process: the process panel's list, and (M3) a node's inspector. Praat's
// settings pages become collapsible sections; time-based kinds open their editors over the
// waveform when `editors` is given, and otherwise show their thumbnails only.
import { createEffect, createSignal, For, on, type JSX } from "solid-js";
import { Show } from "./Show";
import { open as openDialog } from "./dialog";
import type { ParamDef, ParamValue, ProcessDef } from "./api";
import * as api from "./api";
import { CurveThumb, type AutomationSpec } from "./AutomationEditor";
import type { AutomationResult } from "./ProcessPanel";
import ListEditor from "./ListEditor";
import { MarkerStrip, type MarkerSpec } from "./MarkerEditor";
import { TableGrid, type TableColumn, type TableSpec } from "./TableEditor";
import HiliteBands from "./HiliteBands";
import BarField, { EnvBar } from "./BarField";
import ChoiceField from "./ChoiceField";
import { ArcsThumb, type Arc } from "./ArcsEditor";
import ScalaPicker from "./ScalaPicker";

export type Curve = { lane: string; arc?: number | null; role?: string | null; optional?: boolean; range_param?: string | null; snap_zero?: number; marks?: [number, string][]; own_time?: boolean; log?: boolean };

export interface ParamEditors {
  editAutomation: (spec: AutomationSpec) => Promise<AutomationResult>;
  editMarkers: (spec: MarkerSpec) => Promise<[string | null, number][] | null>;
  editTable: (spec: TableSpec) => Promise<number[][] | null>;
  /** Wraps an editor's Render: put the values, then play the preview when it is ready. */
  rendering: <T>(put: (v: T) => void) => (v: T) => void;
  openLanes: () => void;
  openArcs: () => void;
}

export interface ParamListCtx {
  def: () => ProcessDef;
  values: ParamValue[];
  defaults: () => ParamValue[];
  setValue: (i: number, v: ParamValue) => void;
  /** Length the time-based kinds span, in seconds. */
  duration: () => number;
  inputCount: () => number;
  /** Parameters set elsewhere (the preset choice, Praat's Play toggles). */
  hidden: (p: ParamDef, i: number) => boolean;
  /** A page's reset (Standards) of the panel's own, when it knows more than the defaults. */
  resetPage?: (page: number) => void;
  pitchError?: () => Record<number, string>;
  curveOf: (i: number) => Curve | null;
  laneRange: (i: number) => [number, number];
  currentArcs: () => Arc[];
  fieldNumber: (role: string, fallback: number) => number;
  /** The editors over the waveform; without them time-based kinds can't be edited. */
  editors?: ParamEditors;
  /** Pitch-curve parameters: "Detected" or a curve from OPEN (M1′ L). */
  pitchSource?: { options: () => { id: number; name: string }[]; value: (i: number) => number | "detected"; set: (i: number, v: number | "detected") => void };
  /** Formants / Oneform Put: formant data from OPEN of the kind the parameter takes. */
  formantSource?: { options: (kind: string) => { id: number; name: string }[]; value: () => number | null; set: (id: number) => void };
  /** In a node (M3): envelope inlets on automatable rows, ∿ automation inside the node, and
   * settings driven by a curve shown as that curve with the range it sweeps. */
  envelopes?: EnvelopeHooks;
}

export interface EnvRefValue {
  name: string;
  min: number;
  max: number;
  invert: boolean;
  restore?: number;
}

export interface EnvelopeHooks {
  /** A bank curve's points (0–1 both ways), or null. */
  curve: (name: string) => [number, number][] | null;
  /** The setting is driven by an Envelope module's cable. */
  cabled: (i: number) => boolean;
  /** ∿: automate inside the node (a curve of its own), or stop. */
  automate: (i: number) => void;
  unautomate: (i: number) => void;
  /** Opens the larger editor on the setting's own curve. */
  edit: (i: number) => void;
  /** The setting's envelope inlet. */
  port: (i: number) => JSX.Element;
  /** The node's own editor for a time-based setting (relative time lists, markers, time
   * tables, curve-only settings), or null to use the usual one. */
  custom?: (i: number) => JSX.Element | null;
}

/** Whether a setting can follow a curve: an automatable number with a range. */
export function automatable(p: ParamDef): boolean {
  const k = p as unknown as { kind: string; min?: number | null; max?: number | null; required_envelope?: boolean };
  return !!p.automatable && k.kind === "number" && typeof k.min === "number" && typeof k.max === "number" && isFinite(k.min) && isFinite(k.max) && k.max > k.min && !k.required_envelope;
}

/** A node's rows (decided 2026-12-08): every automatable setting, then the others in their order
 * until `limit` rows; shown in the original order. The rest are under Edit all. */
export function nodeParams(ctx: ParamListCtx, limit: number): number[] {
  const all = visibleParams(ctx);
  const d = ctx.def();
  const auto = new Set(all.filter((i) => automatable(d.params[i])));
  const room = Math.max(0, limit - auto.size);
  const others = new Set(all.filter((i) => !auto.has(i)).slice(0, room));
  return all.filter((i) => auto.has(i) || others.has(i));
}

/** The name shown for a row: its `label` when the script's name differs (Bolero, 2026-12-11). */
export const labelOf = (p: ParamDef) => (p as unknown as { label?: string | null }).label ?? p.name;

/** A param shown only while another has a given choice (`shown_when`, 1-based). */
export function shownNow(ctx: ParamListCtx, p: ParamDef): boolean {
  // Any one group holding is enough; a group holds when each choice has one of its options.
  const any = (p as unknown as { shown_any?: [string, number[]][][] }).shown_any ?? [];
  if (any.length > 0) {
    const pick = (name: string) => {
      // "@inputs": how many Sounds the run reads (Stereo_Mixer's gains 5-8 page, 2026-12-14).
      if (name === "@inputs") return ctx.inputCount();
      const j = ctx.def().params.findIndex((q) => q.name === name);
      const v = j >= 0 ? (ctx.values[j] as { Choice?: number; Toggle?: boolean } | undefined) : undefined;
      // A toggle as 1 (on) or 0 (off), as in `shown_when`.
      return v?.Choice !== undefined ? v.Choice + 1 : v?.Toggle !== undefined ? (v.Toggle ? 1 : 0) : -1;
    };
    if (!any.some((g) => g.every(([name, opts]) => opts.includes(pick(name))))) return false;
  }
  const w = (p as unknown as { shown_when?: [string, number] | null }).shown_when;
  if (!w) return true;
  const j = ctx.def().params.findIndex((q) => q.name === w[0]);
  const v = j >= 0 ? (ctx.values[j] as { Choice?: number; Toggle?: boolean } | undefined) : undefined;
  // A choice by its 1-based option; a toggle as 1 (on) or 0 (off).
  const n = v?.Choice !== undefined ? v.Choice + 1 : v?.Toggle !== undefined ? (v.Toggle ? 1 : 0) : undefined;
  return n === w[1];
}

/** The parameters a list shows, in the order a node shows them: hidden ones and the fields an
 * arcs drawing edits itself left out, Praat's extra pages after the main ones. */
export function visibleParams(ctx: ParamListCtx): number[] {
  const d = ctx.def();
  const drawing = (d as unknown as { praat_drawing?: { count_param?: string | null } | null }).praat_drawing ?? null;
  const shown = d.params
    .map((p, i) => [p, i] as const)
    .filter(([p, i]) => {
      if (ctx.hidden(p, i)) return false;
      if (!shownNow(ctx, p)) return false;
      const c = ctx.curveOf(i);
      if (c?.arc && !(c.arc === 1 && c.role === "pitch")) return false;
      // Assigned rows a drawing editor sets (UPIC's arc realizations) are not panel rows; those
      // of a process with no drawn curves are (Peephole Montage).
      if ((p as unknown as { praat_assign?: string | null }).praat_assign && d.params.some((q) => (q as unknown as { praat_drawn_curve?: unknown }).praat_drawn_curve)) return false;
      if (drawing?.count_param === p.name) return false;
      return true;
    });
  const page = (i: number) => (d.params[i] as unknown as { praat_pause_block?: number | null }).praat_pause_block ?? null;
  return [...shown.filter(([, i]) => page(i) === null), ...shown.filter(([, i]) => page(i) !== null)].map(([, i]) => i);
}

/** `limit`: a node's compact list, the first `limit` visible parameters with no pages or notes. */
export default function ParamList(props: { ctx: ParamListCtx; limit?: number }) {
  const ctx = props.ctx;
  const def = () => ctx.def();
  const setValue = (i: number, v: ParamValue) => {
    // Ticking a page toggle opens the pages it brings in (decided 2026-12-14).
    const opens = (def()?.params[i] as unknown as { praat_page_toggle?: boolean } | undefined)?.praat_page_toggle && (v as { Toggle?: boolean }).Toggle === true;
    const pages = () => [...new Set((def()?.params ?? []).map((_, j) => pageOf(j)).filter((b): b is number => b !== null))];
    const before = opens ? new Set(pages().filter(pageVisible)) : null;
    ctx.setValue(i, v);
    if (before) {
      const shown = pages().filter((b) => !before.has(b) && pageVisible(b));
      if (shown.length) setOpenPages((s) => new Set([...s, ...shown]));
    }
  };
  const inputCount = () => ctx.inputCount();
  const ed = () => ctx.editors;
  const curveOf = (i: number) => ctx.curveOf(i);
  const laneRange = (i: number) => ctx.laneRange(i);
  const currentArcs = () => ctx.currentArcs();
  const fieldNumber = (role: string, fallback: number) => ctx.fieldNumber(role, fallback);
  const drawing = () => (def() as unknown as { praat_drawing?: { count_param?: string | null } | null })?.praat_drawing ?? null;
  /** The number a parameter had before it was automated, to return to when automation is removed. */
  const lastNumber = new Map<number, number>();
  /** What the given params hold now, to put back when an editor is cancelled after a Render. */
  const snapshot = (idx: number[]) => idx.map((i) => [i, JSON.parse(JSON.stringify(ctx.values[i])) as ParamValue] as const);
  const restore = (snap: (readonly [number, ParamValue])[]) => snap.forEach(([i, v]) => setValue(i, v));

  // Praat's settings pages (hoisted `beginPause` blocks) as collapsible sections, closed at
  // first, under the page's own title, else "More settings" (numbered when there are several).
  const [openPages, setOpenPages] = createSignal<Set<number>>(new Set());
  createEffect(on(def, () => setOpenPages(new Set<number>())));
  // A process whose dialog rows show as plain rows has no pages in the panel (PlayMultichannel).
  const pageOf = (i: number) =>
    (def() as unknown as { praat_pages_as_rows?: boolean } | undefined)?.praat_pages_as_rows
      ? null
      : (def()?.params[i] as unknown as { praat_pause_block?: number | null })?.praat_pause_block ?? null;
  const pageStarts = (i: number) => pageOf(i) !== null && (i === 0 || pageOf(i - 1) !== pageOf(i));
  const togglePage = (b: number) =>
    setOpenPages((s) => {
      const n = new Set(s);
      if (n.has(b)) n.delete(b);
      else n.add(b);
      return n;
    });
  /** A page with at least one row shown now (a page shown only in one mode, decided 2026-12-11). */
  const pageVisible = (b: number) => (def()?.params ?? []).some((q, j) => pageOf(j) === b && !ctx.hidden(q, j) && shownNow(ctx, q));
  const pageEnds = (i: number) => pageOf(i) !== null && (i === (def()?.params.length ?? 0) - 1 || pageOf(i + 1) !== pageOf(i));
  /** The script's own reset button for a page ("Standards"): its rows back to their defaults. */
  const pageReset = (b: number) => {
    const d = def() as unknown as { praat_page_reset?: [number, string] | null; praat_page_resets?: [number, string][] };
    const r = d.praat_page_reset;
    if (r && r[0] === b) return r[1];
    return d.praat_page_resets?.find(([page]) => page === b)?.[1] ?? null;
  };
  const resetPage = (b: number) => {
    if (ctx.resetPage) return ctx.resetPage(b);
    const d = ctx.defaults();
    (def()?.params ?? []).forEach((_, j) => {
      if (pageOf(j) === b && d[j] !== undefined) ctx.setValue(j, JSON.parse(JSON.stringify(d[j])) as ParamValue);
    });
  };
  const pageTitle = (b: number) => {
    const titles = (def() as unknown as { praat_pause_titles?: string[] })?.praat_pause_titles ?? [];
    // "{Row}" in a title is that choice's current option (Rhythmic Imprinting's model, 2026-12-13).
    const filled = (t: string) =>
      t.replace(/\{([^}]+)\}/g, (all, name: string) => {
        const j = (def()?.params ?? []).findIndex((q) => q.name === name);
        const q = def()?.params[j] as unknown as { options?: string[]; option_labels?: string[] | null } | undefined;
        const c = (ctx.values[j] as { Choice?: number } | undefined)?.Choice;
        return c === undefined ? all : (q?.option_labels ?? q?.options ?? [])[c] ?? all;
      });
    if (titles[b]) return trimPageTitle(filled(titles[b]), def()?.title ?? "");
    // Untitled pages in the order they appear: "More settings", "More settings 2", …
    const ps = def()?.params ?? [];
    const untitled: number[] = [];
    ps.forEach((_, i) => {
      const pb = pageOf(i);
      if (pb !== null && !titles[pb] && !untitled.includes(pb)) untitled.push(pb);
    });
    const n = untitled.indexOf(b);
    return n <= 0 ? "More settings" : `More settings ${n + 1}`;
  };
  /** A note written after a settings page's last field belongs to that page, not to the field
   * after it (Spatial Trajectory Painter's Distance note, 2026-12-10). */
  // Not when the next field starts another page: then the notes open that page (Spectral
  // Inharmonicity Analyzer's Bell analysis page, 2026-12-11).
  const pageTail = (i: number) => i > 0 && pageOf(i - 1) !== null && (i >= (def()?.params.length ?? 0) || pageOf(i) === null);
  const allNotesBefore = (i: number) => def()?.param_notes.filter((n) => n.before === i) ?? [];
  // A note marked `after` ends the previous field's page; otherwise the old rule (next field
  // outside any page) still applies to catalogs without the mark.
  const isTail = (i: number, n: object) =>
    i > 0 && pageOf(i - 1) !== null && !(n as { section?: boolean }).section && ((n as { after?: boolean }).after || pageTail(i));
  const notesBefore = (i: number) => allNotesBefore(i).filter((n) => !isTail(i, n));
  /** The notes ending the page `i` is the last field of. */
  const notesAfter = (i: number) => allNotesBefore(i + 1).filter((n) => isTail(i + 1, n));

  const Param = (p: ParamDef, i: number) => {
    const own = ctx.envelopes?.custom?.(i);
    if (own) return own;
    // serde flattens the parameter's kind into it: { name, kind: "number", min, max, … }.
    const k = p as unknown as Record<string, unknown> & { kind: string };
    const v = () => ctx.values[i] as Record<string, unknown>;
    // An arcs drawing (UPIC): one "Drawing" row (a thumbnail of every arc) where arc 1's pitch
    // would be; its other fields are edited in the arcs editor. The field its arc count goes to
    // is set from the drawing.
    if (curveOf(i)?.arc === 1 && curveOf(i)?.role === "pitch") {
      return (
        <div class="prm">
          <label class="prm-label">
            <span>
              Drawing
              <button class="auto-toggle on" aria-label="Edit drawing" title="Draw" onClick={(e) => { e.preventDefault(); ed()?.openArcs(); }}>
                ∿
              </button>
            </span>
          </label>
          <ArcsThumb arcs={currentArcs()} duration={fieldNumber("duration", 8)} low={fieldNumber("low", 55)} high={fieldNumber("high", 1760)} onClick={() => ed()?.openArcs()} />
        </div>
      );
    }
    // Assigned rows a drawing editor sets are not rendered here; a process with no drawn curves
    // shows them as ordinary rows (Peephole Montage).
    const drawnCurves = def().params.some((q) => (q as unknown as { praat_drawn_curve?: unknown }).praat_drawn_curve);
    if (curveOf(i)?.arc || ((k as { praat_assign?: string | null }).praat_assign && drawnCurves)) return null;
    if ((drawing() as { count_param?: string | null } | null)?.count_param === p.name) return null;
    // A curve drawn for a Praat Demo-window script: its thumbnail, or "off" while an optional
    // one has no points; either opens the drawing lanes.
    if (curveOf(i)) {
      const pts = () => (v()?.Breakpoints as [number, number][]) ?? [];
      return (
        <div class="prm" title={p.description}>
          <label class="prm-label">
            <span>
              {p.name}
              <button class="auto-toggle" classList={{ on: pts().length > 0 }} aria-label={`Draw ${p.name}`} title="Draw" onClick={(e) => { e.preventDefault(); ed()?.openLanes(); }}>
                ∿
              </button>
            </span>
          </label>
          <Show
            when={pts().length}
            fallback={
              <button class="curve-thumb curve-off" onClick={() => ed()?.openLanes()}>
                off: channel count unchanged
              </button>
            }
          >
            <CurveThumb
              spec={{ name: p.name, min: laneRange(i)[0], max: laneRange(i)[1], exponential: !!curveOf(i)?.log, integer: false, points: pts(), duration: Math.max(0.001, curveOf(i)?.own_time ? ctx.fieldNumber("duration", ctx.duration()) : ctx.duration()) }}
              onClick={() => ed()?.openLanes()}
            />
          </Show>
        </div>
      );
    }
    // Lists of values: Praat's number lists and CDP's required value lists.
    if (k.kind === "number_list" || (k.kind === "number" && k.required_list && !k.list_is_time_sequence)) {
      return (
        <div class="prm" title={p.description}>
          <div class="prm-label">
            <span>{labelOf(p)}</span>
          </div>
          <ListEditor
            name={p.name}
            values={(v()?.List as number[]) ?? []}
            min={(k.min as number | null) ?? null}
            max={(k.max as number | null) ?? null}
            integer={!!k.integer}
            separator={k.kind === "number_list" ? (k.separator as string) : " "}
            onChange={(list) => setValue(i, { List: list })}
          />
        </div>
      );
    }
    if (k.kind === "table") {
      const columns = k.columns as TableColumn[];
      const timeColumn = (k.time_column as number | null) ?? null;
      const fixedRows = !!k.rows_match_input_count;
      const rows = () => (v()?.Table as number[][]) ?? [];
      const openWide = async () => {
        if (!ed()) return; // time-based kinds are edited over the waveform only
        const before = snapshot([i]);
        const put = (t: number[][]) => setValue(i, { Table: t });
        const r = await ed()!.editTable({ render: ed()!.rendering(put), name: p.name, columns, rows: rows(), timeColumn, fixedRows, duration: Math.max(0.001, ctx.duration()) });
        if (r) put(r);
        else restore(before);
      };
      return (
        <div class="prm" title={p.description}>
          <div class="prm-label">
            <span>{labelOf(p)}</span>
            <Show when={ed()}>
              <button class="btn small" onClick={() => void openWide()}>
                Edit
              </button>
            </Show>
          </div>
          <TableGrid name={p.name} columns={columns} rows={rows()} timeColumn={timeColumn} fixedRows={fixedRows} onChange={(r) => setValue(i, { Table: r })} />
        </div>
      );
    }
    if (k.kind === "hilite_band") {
      return (
        <div class="prm" title={p.description}>
          <div class="prm-label">
            <span>{labelOf(p)}</span>
          </div>
          <HiliteBands
            name={p.name}
            kind={k as never}
            rows={(v()?.HiliteBand as never[]) ?? []}
            onChange={(r) => setValue(i, { HiliteBand: r })}
          />
        </div>
      );
    }
    if (k.kind === "crystal_vdat") {
      const cv = () => (v()?.CrystalVdat as { vertices: number[][]; envelope: [number, number][] }) ?? { vertices: [], envelope: [] };
      const axis = (name: string): TableColumn => ({ name, min: -1, max: 1, step: 0.01, default: 0, scale: "plain" });
      const columns = [axis("X"), axis("Y"), axis("Z")];
      const envSpec = (pts: [number, number][]): AutomationSpec => ({
        name: p.name,
        min: 0,
        max: 1,
        exponential: false,
        integer: false,
        points: pts,
        duration: pts[pts.length - 1]?.[0] ?? 1,
        removable: false,
        ownTime: true,
        pinEnds: 0,
      });
      const editEnv = async () => {
        if (!ed()) return; // time-based kinds are edited over the waveform only
        const before = snapshot([i]);
        const put = (pts: [number, number][]) => setValue(i, { CrystalVdat: { vertices: cv().vertices, envelope: pts } });
        const r = await ed()!.editAutomation({ ...envSpec(cv().envelope), render: ed()!.rendering(put) });
        if (r.kind === "done") put(r.points);
        else restore(before);
      };
      // A vertex outside the unit sphere is refused by CDP.
      const outside = () => cv().vertices.findIndex((vx) => vx.reduce((a, c) => a + c * c, 0) > 1);
      return (
        <div class="prm" title={p.description}>
          <div class="prm-label">
            <span>{labelOf(p)}</span>
          </div>
          <TableGrid
            name={p.name}
            columns={columns}
            rows={cv().vertices}
            timeColumn={null}
            fixedRows={inputCount() > 1}
            selected={outside() >= 0 ? outside() : null}
            onChange={(r) => setValue(i, { CrystalVdat: { vertices: r, envelope: cv().envelope } })}
          />
          <CurveThumb spec={envSpec(cv().envelope)} onClick={() => void editEnv()} />
        </div>
      );
    }
    if (k.kind === "formant_buffer_ref") {
      // Formant data from OPEN (decided 2026-12-10).
      const kind = (k.buffer_kind as string) ?? "formant";
      const opts = () => ctx.formantSource?.options(kind) ?? [];
      return (
        <div class="prm" title={p.description}>
          <div class="prm-label">
            <span>{labelOf(p)}</span>
          </div>
          <Show when={opts().length > 0} fallback={<div class="prm-note-line">Extract formants first: Process ▸ Pitch and Formants.</div>}>
            <select class="prm-text prm-source" aria-label={p.name} value={String(ctx.formantSource?.value() ?? "")} onChange={(e) => ctx.formantSource?.set(Number(e.currentTarget.value))}>
              <For each={opts()}>{(o) => <option value={String(o.id)}>{o.name}</option>}</For>
            </select>
          </Show>
        </div>
      );
    }
    // Times in the sound: CDP's time lists and Focus Freeze's a/b markers.
    const timeList = k.kind === "number" && !!k.required_list && !!k.list_is_time_sequence;
    if (timeList || k.kind === "marker_time_list") {
      const markers = (): [string | null, number][] =>
        timeList ? ((v()?.List as number[]) ?? []).map((t) => [null, t]) : ((v()?.MarkerTimeList as [string, number][]) ?? []);
      const open = async () => {
        if (!ed()) return; // time-based kinds are edited over the waveform only
        const before = snapshot([i]);
        const put = (list: [string | null, number][]) =>
          setValue(i, timeList ? { List: list.map(([, t]) => t) } : { MarkerTimeList: list.map(([m, t]) => [m ?? "a", t]) });
        const r = await ed()!.editMarkers({
          render: ed()!.rendering(put),
          name: p.name,
          markers: markers(),
          letters: timeList ? [] : (k.markers as string[]),
          duration: Math.max(0.001, ctx.duration()),
        });
        if (r) put(r);
        else restore(before);
      };
      return (
        <div class="prm" title={p.description}>
          <div class="prm-label">
            <span>{labelOf(p)}</span>
          </div>
          <MarkerStrip markers={markers()} duration={Math.max(0.001, ctx.duration())} name={p.name} onClick={() => void open()} />
        </div>
      );
    }
    if (k.kind === "number") {
      const min = k.min as number | null, max = k.max as number | null;
      const bounded = typeof min === "number" && typeof max === "number" && isFinite(min) && isFinite(max) && max > min;
      const log = bounded && (k.exponential as boolean) && (min as number) > 0;
      const num = () => (v()?.Number as number) ?? (k.default as number);
      const points = () => v()?.Breakpoints as [number, number][] | undefined;
      // A curve-only parameter is always a curve; some keep their own time (a pattern, one event).
      const curveOnly = !!k.required_envelope;
      const ownTime = k.curve_axis === "own";
      const spec = (pts: [number, number][]): AutomationSpec => ({
        name: p.name,
        min: bounded ? min! : 0,
        max: bounded ? max! : 1,
        exponential: !!log,
        integer: !!k.integer,
        points: pts,
        duration: ownTime ? pts[pts.length - 1]?.[0] ?? 1 : Math.max(0.001, ctx.duration()),
        removable: !curveOnly,
        ownTime,
      });
      /** Opens the editor on `pts`; `fallback` is the value to return to if it's cancelled. */
      async function edit(pts: [number, number][], fallback: ParamValue) {
        if (!ed()) return; // time-based kinds are edited over the waveform only
        const r = await ed()!.editAutomation({ ...spec(pts), render: ed()!.rendering((points: [number, number][]) => setValue(i, { Breakpoints: points })) });
        if (r.kind === "done") setValue(i, { Breakpoints: r.points });
        else if (r.kind === "remove") setValue(i, { Number: lastNumber.get(i) ?? (k.default as number) });
        else setValue(i, fallback);
      }
      const automate = () => {
        const cur = points();
        if (cur && curveOnly) return void edit(cur, { Breakpoints: cur });
        if (cur) {
          // ∿ on an automated parameter turns automation off again.
          setValue(i, { Number: lastNumber.get(i) ?? (k.default as number) });
          return;
        }
        const x = num();
        lastNumber.set(i, x);
        const d = Math.max(0.001, ctx.duration());
        void edit([[0, x], [d, x]], { Number: x });
      };
      const autoButton = () => (
        <Show when={p.automatable && bounded && ed()}>
          <button class="auto-toggle" classList={{ on: !!points() }} aria-label={`Automate ${p.name}`} title="Automate" onClick={(e) => { e.preventDefault(); automate(); }}>
            ∿
          </button>
        </Show>
      );
      const env = ctx.envelopes;
      const ref = () => (v()?.EnvelopeRef as EnvRefValue | undefined) ?? null;
      if (env && automatable(p)) {
        const own = () => !!ref() && !env.cabled(i);
        return (
          <div class="prm prm-env" title={p.description}>
            {env.port(i)}
            <div class="bar-row">
              <Show
                when={ref()}
                fallback={
                  <BarField
                    name={p.name}
                    value={num()}
                    min={min}
                    max={max}
                    step={(k.step as number) || null}
                    scale={typeof k.default === "number" ? k.default : null}
                    integer={!!k.integer}
                    exponential={!!log}
                    onChange={(x) => setValue(i, { Number: x })}
                    onReset={() => ctx.defaults()[i] && setValue(i, structuredClone(ctx.defaults()[i]))}
                  />
                }
              >
                <EnvBar
                  name={p.name}
                  value={ref()!}
                  curve={env.curve(ref()!.name) ?? []}
                  bounds={[min!, max!]}
                  integer={!!k.integer}
                  onChange={(r) => setValue(i, { EnvelopeRef: r })}
                  onOpen={() => own() && env.edit(i)}
                />
              </Show>
              <Show when={!env.cabled(i)}>
                <button
                  class="auto-toggle"
                  classList={{ on: own() }}
                  aria-label={`Automate ${p.name}`}
                  title="Automate"
                  onMouseDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.preventDefault();
                    if (own()) env.unautomate(i);
                    else env.automate(i);
                  }}
                >
                  ∿
                </button>
              </Show>
            </div>
          </div>
        );
      }
      const pitchPick = () =>
        k.curve_axis === "pitch_track" && ctx.pitchSource ? (
          <select
            class="prm-text prm-source"
            aria-label={`${p.name}: source`}
            value={String(ctx.pitchSource.value(i))}
            onChange={(e) => {
              const v = e.currentTarget.value;
              ctx.pitchSource!.set(i, v === "detected" ? "detected" : Number(v));
            }}
          >
            <option value="detected">Detected</option>
            <For each={ctx.pitchSource.options()}>{(o) => <option value={String(o.id)}>{o.name}</option>}</For>
          </select>
        ) : null;
      return (
        <div class="prm">
          {pitchPick()}
          <Show
            when={points()}
            fallback={
              <div class="bar-row">
                <BarField
                  name={p.name}
                  title={p.description}
                  value={num()}
                  min={min}
                  max={max}
                  step={(k.step as number) || null}
                  scale={typeof k.default === "number" ? k.default : null}
                  integer={!!k.integer}
                  exponential={!!log}
                  onChange={(x) => setValue(i, { Number: x })}
                  onReset={() => ctx.defaults()[i] && setValue(i, structuredClone(ctx.defaults()[i]))}
                />
                {autoButton()}
              </div>
            }
          >
            <label class="prm-label" title={p.description}>
              <span>
                {p.name}
                {autoButton()}
              </span>
              <span class="prm-value auto-label">automated</span>
            </label>
            <CurveThumb spec={spec(points()!)} onClick={() => ed() && void edit(points()!, { Breakpoints: points()! })} />
          </Show>
          <Show when={ctx.pitchError?.()[i]}>
            <div class="prm-error">{ctx.pitchError?.()[i]}</div>
          </Show>
        </div>
      );
    }
    if (k.kind === "toggle") {
      return (
        <label class="prm prm-check" title={p.description}>
          <input type="checkbox" checked={!!v()?.Toggle} onChange={(e) => setValue(i, { Toggle: e.currentTarget.checked })} />
          {p.name}
        </label>
      );
    }
    if (k.kind === "choice") {
      // Labels shown in place of the script's own (`option_labels`); the index is what's stored.
      const options = ((p as unknown as { option_labels?: string[] | null }).option_labels ?? k.options) as string[];
      const cur = () => (v()?.Choice as number) ?? 0;
      const choiceOptions = options.map((o, j) => ({ value: String(j), label: o }));
      if (props.limit !== undefined)
        return (
          <div class="prm-oneline" title={p.description}>
            <span>{labelOf(p)}</span>
            <ChoiceField label={p.name} options={choiceOptions} value={String(cur())} onChange={(x) => setValue(i, { Choice: +x })} />
          </div>
        );
      return (
        <div class="prm" title={p.description}>
          <div class="prm-label">
            <span>{labelOf(p)}</span>
          </div>
          <Show
            when={options.length <= 4}
            fallback={
              <ChoiceField label={p.name} options={choiceOptions} value={String(cur())} onChange={(x) => setValue(i, { Choice: +x })} />
            }
          >
            <div class="seg" role="radiogroup" aria-label={p.name}>
              <For each={options}>
                {(o, j) => (
                  <button role="radio" aria-checked={cur() === j()} classList={{ on: cur() === j() }} onClick={() => setValue(i, { Choice: j() })}>
                    {o}
                  </button>
                )}
              </For>
            </div>
          </Show>
        </div>
      );
    }
    // A device row (PlayMultichannel, decided 2026-12-13): the output devices the script's
    // helper lists, "System default" first. A remembered device that is gone shows as System
    // default, which is also what the script plays on.
    const helper = (p as unknown as { audio_devices?: string | null }).audio_devices;
    if (k.kind === "text" && helper) {
      const [devices, setDevices] = createSignal<{ key: string; label: string }[] | null>(null);
      const [failed, setFailed] = createSignal<string | null>(null);
      api.praatAudioDevices(helper).then(setDevices, (e) => setFailed(String(e)));
      const cur = () => (v()?.Text as string) || "SYSTEM_DEFAULT";
      const options = () => [
        { value: "SYSTEM_DEFAULT", label: "System default" },
        ...(devices() ?? (cur() !== "SYSTEM_DEFAULT" ? [{ key: cur(), label: cur() }] : [])).map((d) => ({ value: d.key, label: d.label })),
      ];
      const shown = () => (options().some((o) => o.value === cur()) ? cur() : "SYSTEM_DEFAULT");
      return (
        <div class="prm" title={p.description}>
          <div class="prm-label">
            <span>{labelOf(p)}</span>
          </div>
          <ChoiceField label={p.name} options={options()} value={shown()} onChange={(x) => setValue(i, { Text: x })} />
          <Show when={failed()}>{(f) => <div class="prm-note-line">{f()}</div>}</Show>
        </div>
      );
    }
    if (k.kind === "text") {
      return (
        <div class="prm" title={p.description}>
          <div class="prm-label">
            <span>{labelOf(p)}</span>
          </div>
          <input class="prm-text" type="text" aria-label={p.name} value={(v()?.Text as string) ?? ""} onChange={(e) => setValue(i, { Text: e.currentTarget.value })} />
          {/* Ready-made values under the field; any other can be typed (decided 2026-12-28). */}
          <Show when={(k.presets as string[] | undefined)?.length}>
            <div class="text-presets">
              <For each={k.presets as string[]}>
                {(x) => (
                  <button class="btn small" classList={{ on: v()?.Text === x }} onClick={() => setValue(i, { Text: x })}>
                    {x}
                  </button>
                )}
              </For>
            </div>
          </Show>
        </div>
      );
    }
    if (k.kind === "folder_list") {
      // Folders joined by the separator for the script (Gestural Correspondence, 2026-12-11).
      const sep = String(k.separator ?? ";");
      const max = Number(k.max ?? 0);
      const list = () => ((v()?.Text as string) ?? "").split(sep).filter((f) => f.trim() !== "");
      const put = (l: string[]) => setValue(i, { Text: l.join(sep) });
      return (
        <div class="prm" title={p.description}>
          <div class="prm-label">
            <span>{labelOf(p)}</span>
          </div>
          <For each={list()}>
            {(f, j) => (
              <div class="folder-row">
                <span class="folder-path" title={f}>{f}</span>
                <button class="icon" aria-label={`Remove ${f}`} onClick={() => put(list().filter((_, n) => n !== j()))}>
                  ×
                </button>
              </div>
            )}
          </For>
          <Show when={max === 0 || list().length < max}>
            <button
              class="prm-pick"
              onClick={async () => {
                const picked = await openDialog({ directory: true, multiple: false });
                if (typeof picked === "string" && !list().includes(picked)) put([...list(), picked]);
              }}
            >
              Add folder…
            </button>
          </Show>
        </div>
      );
    }
    if (k.kind === "scala_scale") {
      const fallback = String((k as unknown as { default: string }).default);
      return (
        <div class="prm" title={p.description}>
          <div class="prm-label">
            <span>{labelOf(p)}</span>
          </div>
          <ScalaPicker label={p.name} value={(v()?.Text as string) ?? fallback} fallback={fallback} onChange={(s) => setValue(i, { Text: s })} />
        </div>
      );
    }
    if (k.kind === "folder_path" || k.kind === "file_path") {
      const cur = () => ((v()?.Text as string) ?? (v()?.FilePath as string) ?? "") || "";
      return (
        <div class="prm" title={p.description}>
          <div class="prm-label">
            <span>{labelOf(p)}</span>
          </div>
          <button
            class="prm-pick"
            onClick={async () => {
              // A row with a starting folder opens there (the saved Draw contours).
              const rel = (p as unknown as { pick_dir?: string | null }).pick_dir;
              const defaultPath = cur() || (rel ? await api.praatPickDir(rel).catch(() => undefined) : undefined);
              // A file row offers its declared types first, then all files (decided 2026-12-13).
              const exts = k.kind === "file_path" ? String((k as { extension?: string }).extension ?? "").split(",").map((e) => e.trim()).filter(Boolean) : [];
              const filters = exts.length ? [{ name: exts.join(", "), extensions: exts }, { name: "All files", extensions: ["*"] }] : undefined;
              const picked = await openDialog({ directory: k.kind === "folder_path", multiple: false, defaultPath, filters });
              if (typeof picked === "string") setValue(i, k.kind === "folder_path" ? { Text: picked } : { FilePath: picked });
            }}
          >
            {cur() ? cur().split(/[\\/]/).pop() : "Choose…"}
          </button>
        </div>
      );
    }
    // Editors for the rarer kinds (lists, tables, marker times, bands, formant buffers) come
    // next; until then the default is used.
    return (
      <div class="prm" title={p.description}>
        <div class="prm-label">
          <span>{labelOf(p)}</span>
          <span class="prm-note">default</span>
        </div>
      </div>
    );
  };

  return (
    <Show
      when={props.limit === undefined}
      fallback={<For each={nodeParams(ctx, props.limit ?? 10)}>{(i) => Param(def().params[i], i)}</For>}
    >
      <For each={def().params}>
        {(p, i) => (
          <>
            <Show when={pageStarts(i()) && pageVisible(pageOf(i())!)}>
              <button class="page-head" aria-expanded={openPages().has(pageOf(i())!)} onClick={() => togglePage(pageOf(i())!)}>
                <span class="page-caret">{openPages().has(pageOf(i())!) ? "▾" : "▸"}</span>
                {pageTitle(pageOf(i())!)}
              </button>
            </Show>
            {/* A hidden page hides its section notes too, even when it was left open
                (LatentSTFTDecoder's Details page, 2026-12-13). */}
            <Show when={pageOf(i()) === null || (openPages().has(pageOf(i())!) && pageVisible(pageOf(i())!))}>
              <For each={notesBefore(i())}>{(n) => <div class="prm-group">{n.text}</div>}</For>
              <Show when={!ctx.hidden(p, i()) && shownNow(ctx, p)}>{Param(p, i())}</Show>
              <For each={notesAfter(i())}>{(n) => <div class="prm-group">{n.text}</div>}</For>
              <Show when={pageEnds(i()) && pageVisible(pageOf(i())!) && pageReset(pageOf(i())!)}>
                <button class="btn page-reset" onClick={() => resetPage(pageOf(i())!)}>
                  {pageReset(pageOf(i())!)}
                </button>
              </Show>
            </Show>
          </>
        )}
      </For>
      <For each={notesBefore(def().params.length)}>{(n) => <div class="prm-group">{n.text}</div>}</For>
    </Show>
  );
}

/** A page title without a leading "<script name> [vX.Y] - " when that name is the process's own
 * (decided 2026-12-07): "Vintage Glue Compressor v1.3.1 - Advanced settings" → "Advanced
 * settings". Script names often differ from process titles ("Spectral Soothe" is "Adaptive
 * Spectral Resonance Suppressor"), so a prefix counts as the script's name when it shares a
 * word of 4+ letters with the title, or is a short abbreviation ("DCE"). A prefix naming
 * something else ("Settings: Accelerando", "Advanced 1/3 — Analysis") stays. */
export function trimPageTitle(title: string, processTitle: string): string {
  const m = /^(.+?)\s*(?:v\d+(?:\.\d+)*)?\s*[-–—:]\s+(.+)$/.exec(title);
  if (!m) return title;
  const fold = (t: string) => t.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const proc = fold(processTitle).replace(/[^a-z0-9]/g, "");
  const words = fold(m[1]).split(/[^a-z0-9]+/).filter((w) => w.length >= 4);
  const abbreviation = /^[A-Z]{2,5}$/.test(m[1].trim());
  if (!abbreviation && !words.some((w) => proc.includes(w))) return title;
  return m[2].charAt(0).toUpperCase() + m[2].slice(1);
}
