// The node window's patch (M3), in the shape `shinui_core::engine::patch::Patch` reads, plus
// what the window shows about it: problem messages (wording decided 2026-12-08) and the calls
// to the backend.
import { invoke } from "@tauri-apps/api/core";
import type { ParamDef, ParamValue, ProcessDef } from "../api";

export type Source =
  | { type: "selection"; buffer: number }
  | { type: "whole"; buffer: number }
  | { type: "unassigned" }
  /** A pitch curve or formant data in OPEN (M1′ L). */
  | { type: "data"; id: number; data: "curve" | "formants" | "snapshot" }
  /** A pitch curve saved as text breakpoints. */
  | { type: "curve_file"; path: string };
/** The file an Input reads, if it reads one. */
export const srcBuffer = (s: Source): number | null => (s.type === "selection" || s.type === "whole" ? s.buffer : null);

/** An Output's Length (decided 2026-12-21): the source's, the source plus silence, or exactly
 *  that many seconds (padded or cut). Seconds 0–600. */
export type OutLength = { type: "source" } | { type: "plus"; secs: number } | { type: "exactly"; secs: number };
export type Dest = { type: "new_buffer" } | { type: "replace_selection"; buffer: number } | { type: "file"; path: string };

export type Kind =
  /** `follow`: the source is the file focused in the editor ("Active file", decided 2026-12-09);
   * `source` then holds that file, kept in step by the window. */
  | { type: "input"; source: Source; follow?: boolean }
  | { type: "output"; dest: Dest; length?: OutLength }
  | {
      type: "process";
      key: string;
      values: ParamValue[];
      seed?: number | null;
      inlets?: number | null;
      photo?: string | null;
      /** The preset the settings came from ("f:<option>" factory, "u:<name>" yours) until one is
       * edited (decided 2026-12-09). The window's only: never sent to the engine. */
      preset?: string | null;
    }
  | { type: "analyse"; points: number; overlap: number }
  | { type: "resynthesise" }
  /** The Envelope module: a 0–1 curve over 0–100 % of the input it drives. The window's own:
   * the engine gets it as a curve in the patch's bank. */
  | { type: "envelope"; points: [number, number][] }
  /** The Picture node: shows the picture a Praat node drew (decided 2026-12-09). The window's
   * own, like an Envelope module: the engine never sees it. */
  | { type: "picture"; w: number; h: number }
  /** Pitch and formants (M1′ L, decided 2026-12-10). */
  | { type: "extract_pitch" }
  | { type: "extract_formants"; bands: "pitch" | "frequency"; count: number }
  | { type: "formant_snapshot"; secs: number };

export interface PNode {
  id: number;
  kind: Kind;
  bypass: boolean;
  pos: [number, number];
}

export interface PEdge {
  from: number;
  to: number;
  inlet: number;
  /** An envelope cable: the setting (parameter index) of `to` it drives. */
  param?: number;
  /** A picture cable: from a Praat node's picture outlet to a Picture node. Window-only. */
  pic?: boolean;
}

export interface BankCurve {
  name: string;
  points: [number, number][];
}

export interface Patch {
  nodes: PNode[];
  edges: PEdge[];
  /** Curves of settings automated inside their node (∿), normalized 0–1 on both axes. */
  envelopes: { envelopes: BankCurve[] };
  /** The window's current variation for seed-0 nodes; sent to the engine, never saved. */
  variation?: number;
}

/** How a setting reads a curve: the engine's EnvelopeRef, plus the number to return to. */
export interface EnvRef {
  name: string;
  min: number;
  max: number;
  invert: boolean;
  restore?: number;
}
export const envName = (envelopeNode: number) => `env${envelopeNode}`;
export const ownName = (node: number, param: number) => `own${node}_${param}`;

export type PortType = "audio" | "spectral" | "audioSet" | "envelope" | "curve" | "formants" | "snapshot";

export interface NodeCheck {
  id: number;
  inlets: PortType[];
  outlet: PortType | null;
  cached: string | null;
  ready: boolean;
}

export interface Problem {
  code: string;
  node: number | null;
  edge: number | null;
  nodes: number[];
  inlet: number | null;
  numbers: number[];
  types: PortType[];
}

export interface Check {
  nodes: NodeCheck[];
  problems: Problem[];
  warnings: Problem[];
}

export const MIXER_KEY = "native_mixer";

// ---- backend

export const graphCheck = (patch: Patch) => invoke<Check>("graph_check", { patch });
export const renderPatch = (args: { patch: Patch; targets: number[]; preview: boolean; jobLabel: string; undoLabel: string; resultName: string }) =>
  invoke<number>("render_patch", { args });
export const nodeProcessDef = (key: string, inlets: number | null) => invoke<ProcessDef | null>("node_process_def", { key, inlets });
export const cacheUsage = () => invoke<[number, number]>("cache_usage");
export const clearCache = () => invoke<number>("clear_cache");
export const forgetResult = (key: string) => invoke<void>("forget_result", { key });
export const resultBytes = (key: string) => invoke<number | null>("result_bytes", { key });
export const resultPeaks = (key: string, columns: number) => invoke<number[]>("result_peaks", { key, columns });

// ---- messages (decided 2026-12-08)

// Pitch and formant wording decided 2026-12-10.
const CARRIES: Record<PortType, string> = { audio: "audio", spectral: "spectral data", audioSet: "a set of results", envelope: "an envelope", curve: "a pitch curve", formants: "formant data", snapshot: "a formant snapshot" };
const TAKES: Record<PortType, string> = { audio: "audio", spectral: "spectral data", audioSet: "a set of results", envelope: "an envelope", curve: "a pitch curve", formants: "formant data", snapshot: "a formant snapshot" };

export function message(p: Problem): string {
  switch (p.code) {
    case "missingInput":
      return `Inlet ${(p.inlet ?? 0) + 1} isn't connected.`;
    case "inletTaken":
      return "This inlet already has a cable.";
    case "typeMismatch": {
      const [from, to] = p.types;
      if (from === "audioSet" && to === "audio") return "This cable carries a set of results; the inlet takes a single input.";
      return `This cable carries ${CARRIES[from] ?? from}; the inlet takes ${TAKES[to] ?? to}.`;
    }
    case "cycle":
    case "selfLoop":
      return "The cables go round in a loop.";
    case "tooFewInlets": {
      const [min, got] = p.numbers;
      return `Needs at least ${min} inputs; ${got} ${got === 1 ? "is" : "are"} connected.`;
    }
    case "unknownProcess":
      return "This process isn't in the catalog.";
    case "unsupportedProcess":
      return "This process can't run in a patch yet.";
    case "setIntoSelection":
      return "Several results can't replace one selection. Send them to a new buffer.";
    case "spectralSettingsDiffer": {
      const [ap, ao, bp, bo] = p.numbers;
      return `Both inputs must be analysed with the same FFT settings (${ap} × ${ao} and ${bp} × ${bo}).`;
    }
    case "bypassNotPossible":
      return "This node can't be bypassed: what comes in differs from what goes out.";
    case "inputNotOpen":
      return "The input's file isn't open.";
    case "inputStreamed":
      return "Streamed file: too large to use as input";
    case "nothingToRender":
      return "Add an Output node to render.";
    case "dualSpectralIntoSpectral":
      return "Two-input spectral output feeds a spectral process directly. Resynthesising first usually sounds different.";
    default:
      // Codes the window prevents (a duplicate id, a cable to a removed node or inlet).
      return p.code;
  }
}

// ---- helpers

/** A parameter's own default, for inlets a Mixer gains after it was added. */
export function defaultValue(p: ParamDef): ParamValue {
  const d = p.default as unknown;
  switch (p.kind) {
    case "number":
      return { Number: (d as number) ?? 0 };
    case "toggle":
      return { Toggle: !!d };
    case "choice":
      return { Choice: (d as number) ?? 0 };
    default:
      return { Text: "" };
  }
}

export const nextId = (p: Patch) => p.nodes.reduce((m, n) => Math.max(m, n.id), 0) + 1;

/** The file a Replace-selection Output would replace: its upstream Input's, or null. */
export function replaceTarget(p: Patch, outputId: number): number | null {
  const seen = new Set<number>();
  const walk = (id: number): number | null => {
    if (seen.has(id)) return null;
    seen.add(id);
    const n = p.nodes.find((x) => x.id === id);
    if (n?.kind.type === "input") return srcBuffer(n.kind.source);
    for (const e of p.edges.filter((e) => e.to === id && e.param === undefined)) {
      const b = walk(e.from);
      if (b !== null) return b;
    }
    return null;
  };
  return walk(outputId);
}

/** The patch as the engine reads it: a Replace-selection Output points at its Input's file
 * (buffer 0, which is never a real file, when it has none; rendering refuses that first). */
export function toWire(p: Patch): Patch {
  const inputOf = (id: number, seen = new Set<number>()): number | null => {
    if (seen.has(id)) return null;
    seen.add(id);
    const n = p.nodes.find((x) => x.id === id);
    if (n?.kind.type === "input") return srcBuffer(n.kind.source);
    for (const e of p.edges.filter((e) => e.to === id && e.param === undefined)) {
      const b = inputOf(e.from, seen);
      if (b !== null) return b;
    }
    return null;
  };
  const modules = p.nodes.filter((n) => n.kind.type === "envelope");
  return {
    ...p,
    // Envelope modules and their cables are the window's: the engine reads the curves from the
    // bank, through each driven setting's EnvelopeRef.
    edges: p.edges.filter((e) => e.param === undefined && !e.pic),
    envelopes: {
      envelopes: [
        ...p.envelopes.envelopes,
        ...modules.map((n) => ({ name: envName(n.id), points: (n.kind as { points: [number, number][] }).points })),
      ],
    },
    nodes: p.nodes.filter((n) => n.kind.type !== "envelope" && n.kind.type !== "picture").map((n0) => {
      // The preset name stays out of the engine (and so out of the render key).
      // Window-only fields stay out of the engine (and so out of the render key).
      const n =
        n0.kind.type === "process" && "preset" in n0.kind
          ? { ...n0, kind: (({ preset: _p, ...k }) => k)(n0.kind) }
          : n0.kind.type === "input" && "follow" in n0.kind
            ? { ...n0, kind: (({ follow: _f, ...k }) => k)(n0.kind) }
            : n0;
      if (n.kind.type === "output" && n.kind.dest.type === "replace_selection")
        return { ...n, kind: { ...n.kind, dest: { type: "replace_selection", buffer: inputOf(n.id) ?? 0 } } };
      // A Mixer's always-free inlet is the window's, not the engine's: the engine gets the inlets up
      // to the last connected one (at least 2), and the settings of those branches (two whole-mix
      // settings, then a gain and an invert per branch).
      if (n.kind.type === "process" && n.kind.key === MIXER_KEY) {
        const used = Math.max(2, p.edges.filter((e) => e.to === n.id && e.param === undefined).reduce((m, e) => Math.max(m, e.inlet + 1), 0));
        return { ...n, kind: { ...n.kind, inlets: used, values: n.kind.values.slice(0, 2 + 2 * used) } };
      }
      return n;
    }),
  };
}

/** A new patch: an Input on `buffer`'s selection cabled to an Output that opens a new buffer. */
export function starter(buffer: number | null): Patch {
  return {
    nodes: [
      { id: 1, kind: { type: "input", source: buffer === null ? { type: "unassigned" } : { type: "selection", buffer }, follow: true }, bypass: false, pos: [60, 120] },
      { id: 2, kind: { type: "output", dest: { type: "new_buffer" } }, bypass: false, pos: [520, 120] },
    ],
    edges: [{ from: 1, to: 2, inlet: 0 }],
    envelopes: { envelopes: [] },
  };
}

// ---- stash: the patch survives a reload or closing the window (slice 2 adds files)

const STASH = "shinui.patch.v1";

export interface Stash {
  patch: Patch;
  view: { x: number; y: number; zoom: number };
  /** The patch's file, and its contents as last saved or opened (to tell unsaved changes). */
  path?: string | null;
  saved?: string | null;
  /** An imported tui-wave chain's name, until saved. */
  chainName?: string | null;
}

export function loadStash(): Stash | null {
  try {
    const s = localStorage.getItem(STASH);
    return s ? JSON.parse(s) : null;
  } catch {
    return null;
  }
}

export function saveStash(stash: Stash) {
  localStorage.setItem(STASH, JSON.stringify(stash));
}
