// The jobs list (status bar) and the cards for results and failures. Wording agreed
// 2026-12-07 (from the editor mockup).
import { createSignal, For, onCleanup } from "solid-js";
import { Show } from "./Show";
import type { JSX } from "solid-js";
import { TriangleAlert, X } from "lucide-solid";
import * as api from "./api";
import { dismissFailure, jobs, resolveDecision, running } from "./jobStore";

const clock = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

/** "N jobs running" in the status bar; opens the Jobs popover. */
export function JobsButton() {
  const [open, setOpen] = createSignal(false);
  const [now, setNow] = createSignal(Date.now());
  const timer = setInterval(() => setNow(Date.now()), 1000);
  onCleanup(() => clearInterval(timer));
  const count = () => running().length;
  return (
    // Only while something runs (decided 2026-12-07): failures have their own cards.
    <Show when={count() > 0}>
      <div class="jobs">
        <button class="jobs-button" onClick={() => setOpen((v) => !v)}>
          <span class="jobs-dot" />
          {count() === 1 ? "1 job running" : `${count()} jobs running`}
        </button>
        <Show when={open()}>
          <div class="jobs-pop" role="dialog" aria-label="Jobs">
            <div class="jobs-head">Jobs</div>
            <For each={jobs.jobs}>
              {(j) => (
                <div class="job" classList={{ failed: !!j.failed }}>
                  <div class="job-title">
                    <span>
                      <b>{j.label}</b>
                      {j.preview ? " (preview)" : ""}
                    </span>
                    <button
                      class="icon"
                      aria-label="Cancel job"
                      title={j.failed ? "Dismiss" : "Cancel job"}
                      onClick={() => (j.failed ? dismissFailure(j.job) : void api.cancelJob(j.job))}
                    >
                      <X size={14} />
                    </button>
                  </div>
                  <Show
                    when={!j.failed}
                    fallback={<div class="job-step failed-text">{j.failed!.reason}</div>}
                  >
                    <div class="job-bar">
                      <div
                        classList={{ indeterminate: j.fraction === null }}
                        style={{ width: j.fraction === null ? "100%" : `${Math.round(j.fraction * 100)}%` }}
                      />
                    </div>
                    <Show
                      when={j.overdueSeconds === null}
                      fallback={
                        <div class="job-step warn">
                          <TriangleAlert size={12} /> running {clock(now() - j.started)}, longer than usual
                        </div>
                      }
                    >
                      <div class="job-step">
                        {j.step ? `${j.step} · ` : ""}
                        {clock(now() - j.started)}
                      </div>
                    </Show>
                  </Show>
                </div>
              )}
            </For>
          </div>
        </Show>
      </div>
    </Show>
  );
}

/** Cards in the corner: results waiting for a decision, and failures. They stay until answered. */
export function Cards(props: { onOpened: (buffer: api.BufferId) => void; /** The node window: decisions only. */ decisionsOnly?: boolean; /** More cards (the recorder's), first. */ extra?: JSX.Element }) {
  const [details, setDetails] = createSignal<number | null>(null);
  const failures = () => (props.decisionsOnly ? [] : jobs.jobs.filter((j) => j.failed));
  const khz = (r: number) => `${+(r / 1000).toFixed(1)} kHz`;
  return (
    <div class="cards">
      {props.extra}
      <For each={jobs.decisions}>
        {(d) => (
          <div class="card decision" role="alert">
            <div class="card-text">
              <b>{d.title}</b> finished, but{" "}
              {d.reason.kind === "bufferChanged" ? (
                <>
                  <b>{d.fileName}</b> was edited while it ran.
                </>
              ) : d.reason.kind === "bufferClosed" ? (
                <>
                  <b>{d.fileName}</b> was closed.
                </>
              ) : (
                <>
                  its sample rate ({khz(d.reason.result)}) differs from <b>{d.fileName}</b> ({khz(d.reason.buffer)}).
                </>
              )}
            </div>
            <div class="card-buttons">
              <button
                class="primary"
                onClick={async () => {
                  const b = await api.decide(d.pending, true);
                  resolveDecision(d.pending);
                  if (b !== null) props.onOpened(b);
                }}
              >
                Open as new buffer
              </button>
              <button
                onClick={async () => {
                  await api.decide(d.pending, false);
                  resolveDecision(d.pending);
                }}
              >
                Discard
              </button>
            </div>
          </div>
        )}
      </For>
      <For each={failures()}>
        {(j) => (
          <div class="card failure" role="alert">
            <div class="card-text">
              <b>{j.title}</b> failed: {j.failed!.reason}
            </div>
            <Show when={details() === j.job}>
              <pre class="card-details">{j.failed!.details.join("\n")}</pre>
            </Show>
            <div class="card-buttons">
              <button onClick={() => setDetails(details() === j.job ? null : j.job)}>
                {details() === j.job ? "Hide details" : "Show details"}
              </button>
              <button onClick={() => dismissFailure(j.job)}>Dismiss</button>
            </div>
          </div>
        )}
      </For>
    </div>
  );
}
