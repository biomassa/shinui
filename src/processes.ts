// The process catalog on the frontend: loaded once, searched by the browser and the palette.
import { createSignal } from "solid-js";
import * as api from "./api";
import type { ProcessSummary } from "./api";

export const BACKEND_LABEL: Record<string, string> = { cdp: "CDP", praat: "Praat", airwindows: "Airwindows", native: "Native", builtin: "Built-in" };

const [all, setAll] = createSignal<ProcessSummary[]>([]);
/** Every process, combiners included (the node window's browser). */
const [everything, setEverything] = createSignal<ProcessSummary[]>([]);
export { everything as allProcesses };
const [groups, setGroups] = createSignal<{ backend: string; groups: string[] }[]>([]);
const [recent, setRecent] = createSignal<string[]>([]);
export { all as processes, groups as processGroups, recent as recentProcesses };

export async function loadProcesses() {
  const [list, g, r] = await Promise.all([api.listProcesses(), api.invokeGroups(), api.recentProcesses()]);
  // Combiners only work in the node window; the editor's browser leaves them out, and the curve
  // transforms too: the curve editor's Transform… offers them (decided 2026-12-10).
  setAll(list.filter((p) => !p.combiner && (p.input as string) !== "curve"));
  setEverything(list);
  setGroups(g);
  setRecent(r);
}

export async function markUsed(key: string) {
  await api.recordRecent(key);
  setRecent(await api.recentProcesses());
}

export const byKey = (key: string) => all().find((p) => p.key === key);

/** Search: every word must match. Ranked: title starting with the query, title containing it, all words in the title, then in group or key, then in the description. */
/** Lower case without accents, so "kotonski" finds "Kotoński" (decided 2026-12-11). Letters
 * that don't decompose get their usual plain spelling. */
export function fold(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/ł/g, "l")
    .replace(/ø/g, "o")
    .replace(/æ/g, "ae")
    .replace(/œ/g, "oe")
    .replace(/ß/g, "ss")
    .replace(/đ/g, "d");
}

export function search(query: string, limit = 50, within: ProcessSummary[] = all()): ProcessSummary[] {
  const q = fold(query.trim());
  if (!q) return [];
  // Every word must appear somewhere, in any order ("blur av" finds "Spectral Average — blur / average").
  const words = q.split(/\s+/);
  const scored: [number, ProcessSummary][] = [];
  for (const p of within) {
    const t = fold(p.title);
    const named = `${t} ${fold(p.group ?? "")} ${fold(p.key)}`;
    const all_ = `${named} ${fold(p.shortDescription)}`;
    let score = -1;
    if (t.startsWith(q)) score = 0;
    else if (t.includes(q)) score = 1;
    else if (words.every((w) => t.includes(w))) score = 2;
    else if (words.every((w) => named.includes(w))) score = 3;
    else if (words.every((w) => all_.includes(w))) score = 4;
    if (score >= 0) scored.push([score, p]);
  }
  scored.sort((a, b) => a[0] - b[0] || a[1].title.localeCompare(b[1].title));
  return scored.slice(0, limit).map(([, p]) => p);
}
