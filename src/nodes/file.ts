// Patch files (M3 slice 2, decided 2026-12-08): `*.shinui-patch`, JSON. A file names its Inputs'
// files by path (buffer ids only live for one run of the app); an Input fed by a result that was
// never saved as a file is kept without a source.
import { invoke } from "@tauri-apps/api/core";
import renamed from "../../crates/shinui-core/src/model/cdp/renamed.json";
import type { BufferInfo } from "../api";
import type { Kind, Patch, PEdge, PNode } from "./model";

export const PATCH_EXT = ".shinui-patch";
const FORMAT = "shinui-patch";
const VERSION = 1;

type FileSource = { type: "selection" | "whole"; path: string } | { type: "unassigned" } | { type: "curve_file"; path: string };
type FileKind = Exclude<Kind, { type: "input" }> | { type: "input"; source: FileSource; follow?: boolean };

interface PatchFile {
  format: string;
  version: number;
  nodes: { id: number; kind: FileKind; bypass: boolean; pos: [number, number] }[];
  edges: PEdge[];
  envelopes: Patch["envelopes"];
  view?: { x: number; y: number; zoom: number };
}

export const readPatchFile = (path: string) => invoke<string>("read_patch_file", { path });
export const writePatchFile = (path: string, contents: string) => invoke<void>("write_patch_file", { path, contents });

export const baseName = (path: string) => path.split(/[\\/]/).pop()!.replace(/\.shinui-patch$/, "");
export const folderOf = (path: string) => path.replace(/[\\/][^\\/]*$/, "");

/** The file's text, and the Inputs (numbered 1, 2, … in canvas order) saved without a source
 * because their buffer has no file. */
export function toFile(patch: Patch, view: { x: number; y: number; zoom: number }, buffers: BufferInfo[]): { text: string; unsaved: number[] } {
  const unsaved: number[] = [];
  let inputNo = 0;
  const nodes = patch.nodes.map((n) => {
    if (n.kind.type !== "input") return { ...n, kind: n.kind as FileKind };
    inputNo++;
    const src = n.kind.source;
    // "Active file": no file of its own; only Selection / Whole file is kept.
    if (n.kind.follow) return { ...n, kind: { type: "input" as const, follow: true, source: { type: src.type === "whole" ? ("whole" as const) : ("selection" as const), path: "" } } };
    if (src.type === "unassigned") return { ...n, kind: { type: "input" as const, source: { type: "unassigned" as const } } };
    if (src.type === "curve_file") return { ...n, kind: { type: "input" as const, source: { type: "curve_file" as const, path: src.path } } };
    // A curve or formant row of OPEN lives only while open (M1′ L): saved as an Input to pick.
    if (src.type === "data") {
      unsaved.push(inputNo);
      return { ...n, kind: { type: "input" as const, source: { type: "unassigned" as const } } };
    }
    const path = buffers.find((b) => b.buffer === src.buffer)?.path ?? null;
    if (!path) {
      unsaved.push(inputNo);
      return { ...n, kind: { type: "input" as const, source: { type: "unassigned" as const } } };
    }
    return { ...n, kind: { type: "input" as const, source: { type: src.type, path } } };
  });
  const file: PatchFile = { format: FORMAT, version: VERSION, nodes, edges: patch.edges, envelopes: patch.envelopes, view };
  return { text: JSON.stringify(file, null, 2), unsaved };
}

/** A process's key now: some changed since patches were saved with them (renamed.json). */
export const currentKey = (key: string) => (Object.hasOwn(renamed, key) ? (renamed as Record<string, string>)[key] : key);

/** Nodes with their processes' current keys. */
export const withCurrentKeys = <N extends { kind: { type: string } }>(nodes: N[]): N[] =>
  nodes.map((n) => {
    const kind = n.kind as { type: string; key?: string };
    return kind.type === "process" && kind.key && currentKey(kind.key) !== kind.key ? { ...n, kind: { ...kind, key: currentKey(kind.key) } } : n;
  });

/** The same in a patch's text, as JSON.stringify writes it. */
export const textWithCurrentKeys = (text: string) => text.replace(/("key": ?")([^"\\]+)"/g, (_, k: string, key: string) => `${k}${currentKey(key)}"`);

export type ParseResult =
  | { ok: true; nodes: PatchFile["nodes"]; edges: PEdge[]; envelopes: Patch["envelopes"]; view: PatchFile["view"]; paths: string[] }
  | { ok: false; reason: "notPatch" | "newer" };

/** Reads a patch file's text; `paths` are the files its Inputs name. */
export function parseFile(text: string): ParseResult {
  let f: PatchFile;
  try {
    f = JSON.parse(text);
  } catch {
    return { ok: false, reason: "notPatch" };
  }
  if (!f || f.format !== FORMAT || !Array.isArray(f.nodes) || !Array.isArray(f.edges)) return { ok: false, reason: "notPatch" };
  if (typeof f.version !== "number" || f.version > VERSION) return { ok: false, reason: "newer" };
  const paths = [...new Set(f.nodes.flatMap((n) => (n.kind.type === "input" && !n.kind.follow && (n.kind.source.type === "selection" || n.kind.source.type === "whole") ? [n.kind.source.path] : [])))];
  return { ok: true, nodes: withCurrentKeys(f.nodes), edges: f.edges, envelopes: f.envelopes ?? { envelopes: [] }, view: f.view, paths };
}

/** The patch with each Input pointed at the open buffer holding its file (unassigned if none). */
export function resolveInputs(nodes: PatchFile["nodes"], edges: PEdge[], envelopes: Patch["envelopes"], buffers: BufferInfo[], active: number | null = null): Patch {
  const out: PNode[] = nodes.map((n) => {
    if (n.kind.type !== "input") return n as PNode;
    const src = n.kind.source;
    if (n.kind.follow) {
      const t = src.type === "whole" ? "whole" : "selection";
      return { ...n, kind: { type: "input", follow: true, source: active === null ? { type: "unassigned" } : { type: t, buffer: active } } };
    }
    if (src.type === "unassigned") return { ...n, kind: { type: "input", source: { type: "unassigned" } } };
    if (src.type === "curve_file") return { ...n, kind: { type: "input", source: { type: "curve_file", path: src.path } } };
    const b = buffers.find((x) => x.path === src.path);
    return { ...n, kind: { type: "input", source: b ? { type: src.type, buffer: b.buffer } : { type: "unassigned" } } };
  });
  return { nodes: out, edges, envelopes };
}
