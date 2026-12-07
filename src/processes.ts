// The process catalog on the frontend: loaded once, searched by the browser and the palette.
import { createSignal } from "solid-js";
import * as api from "./api";
import type { ProcessSummary } from "./api";

export const BACKEND_LABEL: Record<string, string> = { cdp: "CDP", praat: "Praat", airwindows: "Airwindows", native: "Native" };

const [all, setAll] = createSignal<ProcessSummary[]>([]);
const [groups, setGroups] = createSignal<{ backend: string; groups: string[] }[]>([]);
const [recent, setRecent] = createSignal<string[]>([]);
export { all as processes, groups as processGroups, recent as recentProcesses };

export async function loadProcesses() {
  const [list, g, r] = await Promise.all([api.listProcesses(), api.invokeGroups(), api.recentProcesses()]);
  // Combiners only work in the node window; the editor's browser leaves them out.
  setAll(list.filter((p) => !p.combiner));
  setGroups(g);
  setRecent(r);
}

export async function markUsed(key: string) {
  await api.recordRecent(key);
  setRecent(await api.recentProcesses());
}

export const byKey = (key: string) => all().find((p) => p.key === key);

/** Search: title starting with the query first, then title containing it, then group, key or description. */
export function search(query: string, limit = 50): ProcessSummary[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const scored: [number, ProcessSummary][] = [];
  for (const p of all()) {
    const t = p.title.toLowerCase();
    let score = -1;
    if (t.startsWith(q)) score = 0;
    else if (t.includes(q)) score = 1;
    else if ((p.group ?? "").toLowerCase().includes(q) || p.key.toLowerCase().includes(q)) score = 2;
    else if (p.shortDescription.toLowerCase().includes(q)) score = 3;
    if (score >= 0) scored.push([score, p]);
  }
  scored.sort((a, b) => a[0] - b[0] || a[1].title.localeCompare(b[1].title));
  return scored.slice(0, limit).map(([, p]) => p);
}
