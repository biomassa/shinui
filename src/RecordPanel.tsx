// The Record panel, stacked above the Process panel (PLAN.md M1′ N, decided 2026-12-10;
// mockup `shinui_record_panel_labels`).
import { createEffect, For, on } from "solid-js";
import { Show } from "./Show";
import { ChevronDown, ChevronRight, X } from "lucide-solid";
import type { BufferInfo } from "./api";
import * as rec from "./recorder";

const RATES = [44100, 48000, 96000];
const khz = (r: number) => `${+(r / 1000).toFixed(2)} kHz`;
const pct = (db: number) => ((db - rec.FLOOR_DB) / -rec.FLOOR_DB) * 100;
const SCALE = [-60, -24, -12, -6, 0];

function parseTime(s: string): number | null {
  const m = s.trim().match(/^(?:(\d+):)?(\d+(?:\.\d*)?)$/);
  if (!m) return null;
  return (m[1] ? Number(m[1]) * 60 : 0) + Number(m[2]);
}

export default function RecordPanel(props: {
  buffer: BufferInfo | null;
  hasSelection: boolean;
  onStartStop: () => void;
  onPause: () => void;
}) {
  const fmt = () => rec.format(props.buffer);
  const phase = () => rec.status()?.phase;
  const taking = rec.taking;
  const dev = () => rec.inputs().find((i) => i.id === rec.device()) ?? rec.inputs()[0];
  const rateOptions = () => {
    const own = dev()?.rate;
    return own && !RATES.includes(own) ? [...RATES, own].sort((a, b) => a - b) : RATES;
  };
  const noSelection = () => rec.target() === "replace" && !props.hasSelection;
  const noBuffer = () => rec.target() !== "new" && !props.buffer;

  // Re-open the input when what it records changes (not during a take).
  createEffect(
    on(
      () => [rec.device(), fmt().rate, fmt().channels, rec.monoSource()] as const,
      () => {
        if (rec.armed() && !taking()) void rec.arm(props.buffer);
      },
      { defer: true },
    ),
  );

  const statusText = () => {
    const p = phase();
    if (!rec.armed()) return rec.armError() !== null ? `Can't open ${rec.armError()}` : "Not armed";
    if (!p || p.kind === "armed") return noSelection() ? "No selection" : "Armed";
    if (p.kind === "countIn") return `Counting in ${p.secondsLeft}`;
    if (p.kind === "paused") return "Paused";
    const l = rec.takeLabel();
    const head = l ? (l.into ? `Recording into ${l.name}` : `Recording ${l.name}`) : "Recording";
    return rec.stopAfterOn() ? `${head} · stops at ${rec.elapsed(rec.stopAfter() * (rec.status()?.rate ?? 1), rec.status()?.rate ?? 1, true)}` : head;
  };
  const chLabel = (i: number, n: number) => (n === 2 ? (i === 0 ? "L" : "R") : n === 1 ? "" : String(i + 1));

  return (
    <section class="rec-panel" aria-label="Record">
      <div class="rec-head">
        <h2>Record</h2>
        <button class="icon" aria-label={rec.collapsed() ? "Expand" : "Collapse"} onClick={() => rec.setCollapsed(!rec.collapsed())}>
          {rec.collapsed() ? <ChevronRight size={16} /> : <ChevronDown size={16} />}
        </button>
        <button class="icon" aria-label="Close record panel" onClick={() => rec.setPanelOpen(false)}>
          <X size={16} />
        </button>
      </div>
      <Show when={!rec.collapsed()}>
        <div class="rec-body">
          <div class="rec-row">
            <span class="rec-k">Input</span>
            <select class="prm-select grow" disabled={taking()} value={rec.device()} onChange={(e) => rec.setDevice(e.currentTarget.value)}>
              <For each={rec.inputs()}>{(i) => <option value={i.id}>{rec.inputName(i.id)}</option>}</For>
            </select>
          </div>
          <div class="rec-row">
            <span class="rec-k">Rate</span>
            <Show
              when={!fmt().fromBuffer}
              fallback={<select class="prm-select" disabled><option>{khz(fmt().rate)}</option></select>}
            >
              <select class="prm-select" disabled={taking()} value={fmt().rate} onChange={(e) => rec.setRate(Number(e.currentTarget.value))}>
                <For each={rateOptions()}>{(r) => <option value={r}>{khz(r)}</option>}</For>
              </select>
            </Show>
            <span class="rec-k2">Channels</span>
            <Show
              when={!fmt().fromBuffer}
              fallback={<select class="prm-select" disabled><option>{fmt().channels === 1 ? "Mono" : fmt().channels === 2 ? "Stereo" : `${fmt().channels} ch`}</option></select>}
            >
              <select class="prm-select" disabled={taking()} value={fmt().channels} onChange={(e) => rec.setChannels(Number(e.currentTarget.value) as 1 | 2)}>
                <option value={1}>Mono</option>
                <option value={2}>Stereo</option>
              </select>
            </Show>
          </div>
          <Show when={fmt().channels === 1}>
            <div class="rec-row">
              <span class="rec-k">Source</span>
              <div class="seg" role="radiogroup" aria-label="Source">
                <For each={[["left", "Left"], ["right", "Right"], ["mix", "Mix"]] as const}>
                  {([v, label]) => (
                    <button role="radio" disabled={taking()} aria-checked={rec.monoSource() === v} classList={{ on: rec.monoSource() === v }} onClick={() => rec.setMonoSource(v)}>
                      {label}
                    </button>
                  )}
                </For>
              </div>
            </div>
          </Show>
          <div class="rec-row">
            <span class="rec-k">Record to</span>
            <select class="prm-select grow" disabled={taking()} value={rec.target()} onChange={(e) => rec.setTarget(e.currentTarget.value as rec.TargetKind)}>
              <option value="new">New buffer</option>
              <option value="insert" disabled={!props.buffer}>Insert at cursor</option>
              <option value="replace" disabled={!props.buffer || !props.hasSelection}>Replace selection</option>
            </select>
          </div>

          <div class="rec-meters" classList={{ off: !rec.armed() }}>
            <For each={rec.armed() ? rec.levels() : [rec.FLOOR_DB, rec.FLOOR_DB]}>
              {(db, i) => (
                <div class="rec-meter">
                  <span class="rec-ch">{chLabel(i(), rec.armed() ? rec.levels().length : 2)}</span>
                  <div class="rec-bar">
                    <div class="rec-fill" style={{ "clip-path": `inset(0 ${100 - pct(db)}% 0 0)` }} />
                    <Show when={rec.armed()}>
                      <div class="rec-hold" style={{ left: `calc(${pct(rec.holds()[i()] ?? rec.FLOOR_DB)}% - 2px)` }} />
                    </Show>
                  </div>
                  <button class="rec-clip" classList={{ lit: !!rec.clips()[i()] }} aria-label={`Clip light ${chLabel(i(), rec.levels().length)}`} onClick={() => rec.resetClip(i())} />
                </div>
              )}
            </For>
            <div class="rec-scale">
              <For each={SCALE}>{(d) => <span style={{ left: `${pct(d)}%` }}>{d === 0 ? "0" : `−${-d}`}</span>}</For>
            </div>
          </div>

          <div class="rec-row rec-transport">
            <button class="btn" classList={{ on: rec.armed() }} aria-pressed={rec.armed()} disabled={taking()} onClick={() => void (rec.armed() ? rec.disarm() : rec.arm(props.buffer))}>
              Arm
            </button>
            <button class="btn rec-go" classList={{ on: taking() }} disabled={!rec.armed() || noSelection() || noBuffer()} onClick={props.onStartStop}>
              ● Record
            </button>
            <button class="btn" classList={{ on: phase()?.kind === "paused" }} disabled={!(phase()?.kind === "recording" || phase()?.kind === "paused")} onClick={props.onPause}>
              Pause
            </button>
            <button class="btn" disabled={!taking()} onClick={props.onStartStop}>
              Stop
            </button>
          </div>
          <div class="rec-row">
            <span class="rec-time">{rec.elapsed(rec.status()?.frames ?? 0, rec.status()?.rate ?? 1, true)}</span>
            <span class="rec-status">{statusText()}</span>
          </div>
          <label class="prm-check">
            <input type="checkbox" checked={rec.monitor()} onChange={(e) => rec.setMonitor(e.currentTarget.checked)} />
            Monitor
          </label>
          <div class="rec-row">
            <span class="rec-k">Count-in</span>
            <input
              class="prm-value rec-num"
              type="number"
              min={0}
              max={5}
              step={1}
              disabled={taking()}
              value={rec.countIn()}
              onChange={(e) => {
                const v = Math.max(0, Math.min(5, Math.round(Number(e.currentTarget.value) || 0)));
                rec.setCountIn(v);
                e.currentTarget.value = String(v);
              }}
            />
            <span class="rec-k2">s (0 = off)</span>
          </div>
          <div class="rec-row">
            <label class="prm-check">
              <input type="checkbox" disabled={taking()} checked={rec.stopAfterOn()} onChange={(e) => rec.setStopAfterOn(e.currentTarget.checked)} />
              Stop after
            </label>
            <input
              class="prm-value"
              disabled={taking()}
              value={rec.elapsed(rec.stopAfter() * 10, 10, true)}
              onChange={(e) => {
                const v = parseTime(e.currentTarget.value);
                if (v !== null && v > 0) rec.setStopAfter(Math.round(v * 10) / 10);
                e.currentTarget.value = rec.elapsed(rec.stopAfter() * 10, 10, true);
              }}
            />
          </div>
        </div>
      </Show>
    </section>
  );
}
