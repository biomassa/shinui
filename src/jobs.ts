// What the UI knows about running jobs, results waiting for a decision, and failures.
// Fed by engine events (api.onEngineEvent) and by `track`, called when a job is started.
import { createStore, produce } from "solid-js/store";
import type { BufferId, DecisionReason, EngineEvent } from "./api";

export interface Job {
  job: number;
  /** Shown in the jobs list: "<process> → <file>". */
  label: string;
  preview: boolean;
  /** For the cards: the process title and the file it works on. */
  title: string;
  fileName: string;
  step: string;
  fraction: number | null;
  started: number;
  overdueSeconds: number | null;
  failed: { reason: string; details: string[] } | null;
  /** Started in the node window: its failures show there, not as cards here (decided 2026-12-09). */
  quiet?: boolean;
}

export interface Decision {
  pending: number;
  title: string;
  fileName: string;
  buffer: BufferId;
  reason: DecisionReason;
}

const [state, setState] = createStore<{ jobs: Job[]; decisions: Decision[] }>({ jobs: [], decisions: [] });
export const jobs = state;

/** Called when the UI starts a job, so the list and cards can name it. */
export function track(job: number, title: string, fileName: string, preview: boolean, quiet = false) {
  const ended = early.get(job);
  early.delete(job);
  setState(
    produce((s) => {
      if (s.jobs.some((j) => j.job === job)) return;
      s.jobs.push({
        job,
        label: fileName ? `${title} → ${fileName}` : title,
        preview,
        title,
        fileName,
        step: "",
        fraction: null,
        started: Date.now(),
        overdueSeconds: null,
        failed: null,
        quiet,
      });
    }),
  );
  // It ended before the UI learned its id (a cached result can): replay that now.
  if (ended) deliver(ended);
}

const find = (s: { jobs: Job[] }, job: number) => s.jobs.find((j) => j.job === job);

const listeners = new Set<(ev: EngineEvent) => void>();
/** Lets a component follow engine events (the process panel follows its preview jobs). */
export function subscribe(fn: (ev: EngineEvent) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Events that ended a job the UI hasn't tracked yet. `applyProcess` resolves after the
 * engine may already have finished the job, so `track` replays these. */
const early = new Map<number, EngineEvent>();
const ENDING = new Set(["jobFinished", "jobCancelled", "jobFailed", "jobRefused"]);

export function onEngineEvent(ev: EngineEvent) {
  if (ENDING.has(ev.kind) && "job" in ev && !find(state, ev.job)) {
    early.set(ev.job, ev);
    if (early.size > 200) early.delete(early.keys().next().value!);
  }
  deliver(ev);
}

function deliver(ev: EngineEvent) {
  for (const fn of listeners) fn(ev);
  setState(
    produce((s) => {
      switch (ev.kind) {
        case "nodeProgress": {
          const j = find(s, ev.job);
          if (j) {
            j.step = ev.label;
            j.fraction = ev.fraction;
          }
          break;
        }
        case "nodeOverdue": {
          const j = find(s, ev.job);
          if (j) j.overdueSeconds = ev.seconds;
          break;
        }
        case "jobFinished":
        case "jobCancelled":
          s.jobs = s.jobs.filter((j) => j.job !== ev.job);
          break;
        case "jobFailed": {
          const j = find(s, ev.job);
          if (!j) break;
          if (ev.cancelled || j.quiet) s.jobs = s.jobs.filter((x) => x.job !== ev.job);
          else j.failed = { reason: ev.reason, details: ev.details };
          break;
        }
        case "jobRefused": {
          const j = find(s, ev.job);
          if (j?.quiet) s.jobs = s.jobs.filter((x) => x.job !== ev.job);
          else if (j) j.failed = { reason: ev.reason, details: [ev.reason] };
          break;
        }
        case "needsDecision": {
          const j = find(s, ev.job);
          if (j?.quiet) break; // asked in the node window instead
          s.decisions.push({ pending: ev.pending, title: j?.title ?? "", fileName: j?.fileName ?? "", buffer: ev.buffer, reason: ev.reason });
          break;
        }
      }
    }),
  );
}

export function dismissFailure(job: number) {
  setState("jobs", (list) => list.filter((j) => j.job !== job));
}

export function resolveDecision(pending: number) {
  setState("decisions", (list) => list.filter((d) => d.pending !== pending));
}

export const running = () => state.jobs.filter((j) => !j.failed);
