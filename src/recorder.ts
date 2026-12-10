// The recorder's state, shared by the Record panel, the toolbar, the keys and Quit
// (PLAN.md M1′ N, decided 2026-12-10).
import { createSignal } from "solid-js";
import * as api from "./api";

export type TargetKind = "new" | "insert" | "replace";

function stored<T>(key: string, fallback: T): [() => T, (v: T) => void] {
  let first = fallback;
  try {
    const raw = localStorage.getItem(`shinui.rec.${key}`);
    if (raw !== null) first = JSON.parse(raw) as T;
  } catch {
    // Not remembered: the default.
  }
  const [get, set] = createSignal<T>(first);
  return [
    get,
    (v: T) => {
      try {
        localStorage.setItem(`shinui.rec.${key}`, JSON.stringify(v));
      } catch {
        // Not remembered; still applies now.
      }
      set(() => v);
    },
  ];
}

export const [device, setDevice] = stored<string>("device", "");
/** null: the device's own. */
export const [rate, setRate] = stored<number | null>("rate", null);
export const [channels, setChannels] = stored<1 | 2 | null>("channels", null);
export const [monoSource, setMonoSource] = stored<api.MonoSource>("monoSource", "left");
export const [target, setTarget] = stored<TargetKind>("target", "new");
export const [monitor, setMonitorRaw] = stored<boolean>("monitor", false);
export const [countIn, setCountIn] = stored<number>("countIn", 0);
export const [stopAfterOn, setStopAfterOn] = stored<boolean>("stopAfterOn", false);
/** Seconds. */
export const [stopAfter, setStopAfter] = stored<number>("stopAfter", 60);

export const [panelOpen, setPanelOpen] = createSignal(false);
export const [collapsed, setCollapsed] = createSignal(false);
export const [inputs, setInputs] = createSignal<api.InputDevice[]>([]);
export const [armed, setArmed] = createSignal(false);
/** The input name Arm couldn't open. */
export const [armError, setArmError] = createSignal<string | null>(null);
export const [inputChannels, setInputChannels] = createSignal(0);
export const [status, setStatus] = createSignal<api.RecStatus | null>(null);
/** What the status line names while a take runs. */
export const [takeLabel, setTakeLabel] = createSignal<{ name: string; into: boolean } | null>(null);
/** Meter, per input channel: shown level and peak-hold in dB, clip lights. */
export const [levels, setLevels] = createSignal<number[]>([]);
export const [holds, setHolds] = createSignal<number[]>([]);
export const [clips, setClips] = createSignal<boolean[]>([]);

export const FLOOR_DB = -60;
const FALL_DB_PER_S = 30;
const HOLD_MS = 1500;
const HOLD_FALL_DB_PER_S = 20;

export const taking = () => {
  const p = status()?.phase.kind;
  return armed() && p !== undefined && p !== "armed";
};

export const inputName = (id: string) => (id === "" ? "System default" : inputs().find((i) => i.id === id)?.name ?? id);

export async function loadInputs() {
  try {
    setInputs(await api.recorderInputs());
  } catch {
    setInputs([{ id: "", name: "", rate: 48000, channels: 2 }]);
  }
}

/** The format a take records in: the target buffer's, or the panel's choice over the device's own. */
export function format(buf: api.BufferInfo | null): { rate: number; channels: number; fromBuffer: boolean } {
  if (target() !== "new" && buf) return { rate: buf.sampleRate, channels: buf.channels, fromBuffer: true };
  const dev = inputs().find((i) => i.id === device()) ?? inputs()[0];
  return { rate: rate() ?? dev?.rate ?? 48000, channels: channels() ?? (dev && dev.channels < 2 ? 1 : 2), fromBuffer: false };
}

let timer: number | undefined;
let holdAt: number[] = [];
let last = 0;

function poll() {
  void api.recorderStatus().then((s) => {
    if (!s || !s.alive) {
      if (armed()) disarmed();
      return;
    }
    const now = performance.now();
    const dt = last ? (now - last) / 1000 : 0;
    last = now;
    const lv = levels().slice();
    const hd = holds().slice();
    const cl = clips().slice();
    s.peaks.forEach((p, i) => {
      const db = p > 0 ? Math.max(FLOOR_DB, 20 * Math.log10(p)) : FLOOR_DB;
      lv[i] = Math.max(db, (lv[i] ?? FLOOR_DB) - FALL_DB_PER_S * dt);
      if (hd[i] === undefined || db >= hd[i]) {
        hd[i] = db;
        holdAt[i] = now;
      } else if (now - (holdAt[i] ?? 0) > HOLD_MS) {
        hd[i] = Math.max(lv[i], hd[i] - HOLD_FALL_DB_PER_S * dt);
      }
      cl[i] = (cl[i] ?? false) || s.clipped[i];
    });
    setLevels(lv);
    setHolds(hd);
    setClips(cl);
    setStatus(s);
  });
}

function disarmed() {
  window.clearInterval(timer);
  timer = undefined;
  setArmed(false);
  setStatus(null);
  setLevels([]);
  setHolds([]);
  setClips([]);
}

export async function arm(buf: api.BufferInfo | null) {
  const f = format(buf);
  try {
    const r = await api.recorderArm(device(), f.rate, f.channels, monoSource(), monitor());
    setInputChannels(r.inputChannels);
    setArmError(null);
    setArmed(true);
    setLevels(Array(r.inputChannels).fill(FLOOR_DB));
    setHolds(Array(r.inputChannels).fill(FLOOR_DB));
    setClips(Array(r.inputChannels).fill(false));
    holdAt = [];
    last = 0;
    if (timer === undefined) timer = window.setInterval(poll, 33);
  } catch {
    disarmed();
    setArmError(inputName(device()));
  }
}

export async function disarm() {
  if (taking()) return;
  await api.recorderDisarm();
  disarmed();
}

export function resetClip(i: number) {
  setClips((c) => c.map((x, k) => (k === i ? false : x)));
}

export function setMonitor(on: boolean) {
  setMonitorRaw(on);
  if (armed()) void api.recorderControl("monitor", on);
}

/** Resolves on the next take event (delivered, decision, failed). */
let waiters: (() => void)[] = [];
export const nextTakeEvent = () => new Promise<void>((done) => waiters.push(done));
export function takeEventArrived() {
  setTakeLabel(null);
  const w = waiters;
  waiters = [];
  w.forEach((f) => f());
}

export const elapsed = (frames: number, rate: number, tenths: boolean) => {
  const s = frames / Math.max(1, rate);
  const m = Math.floor(s / 60);
  const sec = s - m * 60;
  return tenths ? `${m}:${sec.toFixed(1).padStart(4, "0")}` : `${m}:${String(Math.floor(sec)).padStart(2, "0")}`;
};
