// The process panel, docked right (decided 2026-12-07; wording from the panel mockup).
// Presets, parameters (grouped by the script's own notes), analysis settings for spectral
// processes, extra inputs, auto-preview (0.4 s after the last change, played on request,
// looped, with A/B against the dry selection), Apply to Selection / New buffer, Apply.
import { createEffect, createMemo, createSignal, For, on, onCleanup, Show } from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { Play, Square, X } from "lucide-solid";
import * as api from "./api";
import type { BufferInfo, ParamDef, ParamValue, ProcessDef, UserPreset } from "./api";
import { subscribe, track } from "./jobs";
import { CurveThumb, type AutomationSpec } from "./AutomationEditor";
import ListEditor from "./ListEditor";
import { MarkerStrip, type MarkerSpec } from "./MarkerEditor";
import { newRow, TableGrid, type TableColumn, type TableSpec } from "./TableEditor";
import HiliteBands from "./HiliteBands";
import type { LanesSpec } from "./LanesEditor";
import { ArcsThumb, type Arc, type ArcsSpec } from "./ArcsEditor";

export type AutomationResult = { kind: "done"; points: [number, number][] } | { kind: "cancel" } | { kind: "remove" };
import { BACKEND_LABEL, byKey, markUsed } from "./processes";

const FFT_SIZES = [256, 512, 1024, 2048, 4096, 8192, 16384];
const OVERLAPS = [1, 2, 3, 4];
const PREVIEW_DELAY_MS = 400;
const DEST_KEY = "shinui.applyTo";

type Status = { kind: "idle" } | { kind: "rendering" } | { kind: "ready"; key: string } | { kind: "failed"; reason: string };

export default function ProcessPanel(props: {
  processKey: string;
  buffer: BufferInfo | null;
  buffers: BufferInfo[];
  selection: { start: number; end: number } | null;
  /** Stops the editor's own playback before the preview plays, and plays the dry selection for A/B. */
  stopEditorPlayback: () => Promise<void>;
  playDry: (from: number) => Promise<void>;
  /** Opens the big automation editor over the waveform; resolves when it closes. */
  editAutomation: (spec: AutomationSpec) => Promise<AutomationResult>;
  /** Opens the marker editor over the waveform; null when cancelled. */
  editMarkers: (spec: MarkerSpec) => Promise<[string | null, number][] | null>;
  /** Opens the wide table editor over the waveform; null when cancelled. */
  editTable: (spec: TableSpec) => Promise<number[][] | null>;
  /** Opens the drawing lanes (a Praat Demo-window script's curves) over the waveform. */
  editLanes: (spec: LanesSpec) => Promise<[number, number][][] | null>;
  /** Opens UPIC's arcs editor over the waveform area. */
  editArcs: (spec: ArcsSpec) => Promise<Arc[] | null>;
  /** Plays Apply's result (the selection it replaced, or the new file). */
  playAfterApply: () => void;
  /** Opens a Praat picture large over the waveform. */
  showPicture: (url: string, title: string) => void;
  /** Length of what will be processed (the selection, or the whole file), in seconds. */
  duration: number;
  onClose: () => void;
}) {
  const [def, setDef] = createSignal<ProcessDef | null>(null);
  const [defaults, setDefaults] = createSignal<ParamValue[]>([]);
  const [values, setValues] = createStore<ParamValue[]>([]);
  const [userList, setUserList] = createSignal<UserPreset[]>([]);
  const [presetName, setPresetName] = createSignal<string | null>(null);
  const [saving, setSaving] = createSignal(false);
  const [saveName, setSaveName] = createSignal("");
  const [pvoc, setPvoc] = createSignal({ points: 1024, overlap: 3 });
  const [second, setSecond] = createSignal<number | null>(null);
  const [extras, setExtras] = createSignal<number[]>([]);
  const [photo, setPhoto] = createSignal<string | null>(null);
  const [status, setStatus] = createSignal<Status>({ kind: "idle" });
  /** An editor's Render is waiting for its preview, to play it. */
  const [playOnReady, setPlayOnReady] = createSignal(false);
  const [playing, setPlaying] = createSignal<"wet" | "dry" | null>(null);
  const storedDest = (() => {
    try {
      return localStorage.getItem(DEST_KEY) === "newBuffer";
    } catch {
      return false;
    }
  })();
  const [newBuffer, setNewBuffer] = createSignal(storedDest);
  let previewJob: number | null = null;
  /** The number a parameter had before it was automated, to return to when automation is removed. */
  const lastNumber = new Map<number, number>();
  let applyJobs = new Set<number>();

  const summary = () => byKey(props.processKey);
  const spectral = () => ["ana", "dual_ana"].includes(def()?.input ?? "");
  const readsAudio = () => !["none", "photo"].includes(def()?.input ?? "");
  const forcedNew = () => !!summary()?.newBuffer;

  // Load the form whenever the process or the buffer changes. By id: the App replaces the buffer's
  // info object after every splice, undo or redo, and reloading on that wiped every setting back
  // to its default after each Apply.
  const bufferId = createMemo(() => props.buffer?.buffer ?? null);
  createEffect(
    on([() => props.processKey, bufferId], async ([key, buffer]) => {
      setStatus({ kind: "idle" });
      setPlayOnReady(false);
      setPictureUrl(null);
      const form = await api.processForm(key, buffer ?? null);
      if (!form || key !== props.processKey) return;
      setDef(form.def);
      setDefaults(form.values);
      setValues(reconcile(structuredClone(form.values)));
      formDuration = props.duration;
      void seedPitchTracks(key, buffer ?? null, form.def);
      setPresetName(null);
      setUserList(await api.userPresets(key));
    }),
  );

  /** How many sounds go in: the buffer plus the extra inputs of a variadic process. */
  const inputCount = () => (def()?.input === "variadic_wav" ? 1 + extras().length : 1);
  // Tables whose rows are one per input (Tesselate) and Crystal's vertices (with more than one
  // input) follow the number of inputs: rows are added at their defaults or dropped from the end.
  createEffect(
    on([inputCount, def], ([n]) => {
      const ps = def()?.params;
      if (!ps) return;
      ps.forEach((p, i) => {
        const k = p as unknown as Record<string, unknown>;
        const val = values[i] as Record<string, unknown> | undefined;
        if (k.kind === "table" && k.rows_match_input_count && Array.isArray(val?.Table)) {
          const rows = (val!.Table as number[][]).map((r) => [...r]);
          while (rows.length < n) rows.push(newRow(k.columns as TableColumn[], rows));
          if (rows.length !== (val!.Table as number[][]).length || rows.length > n) setValues(i, reconcile({ Table: rows.slice(0, n) }));
        }
        if (k.kind === "crystal_vdat" && n > 1 && val?.CrystalVdat) {
          const c = val.CrystalVdat as { vertices: number[][]; envelope: [number, number][] };
          if (c.vertices.length === n) return;
          const vs = c.vertices.slice(0, n).map((r) => [...r]);
          while (vs.length < n) vs.push([0, 0, 0]);
          setValues(i, reconcile({ CrystalVdat: { vertices: vs, envelope: c.envelope.map(([t, x]) => [t, x]) } }));
        }
      });
    }),
  );

  // Pitch-track curves start from the selection's detected pitch (decided 2026-12-07); the
  // preview waits for it. If none is found, the flat curve stays and the row says why.
  const [detecting, setDetecting] = createSignal(0);
  const [pitchError, setPitchError] = createSignal<Record<number, string>>({});
  /** What each pitch track was detected as, to tell an untouched one from an edited one. */
  const detected = new Map<number, string>();
  async function seedPitchTracks(key: string, buffer: number | null, d: ProcessDef, only?: number[]) {
    if (!only) {
      setPitchError({});
      detected.clear();
    }
    if (buffer === null) return;
    const wanted = d.params
      .map((p, i) => [p as unknown as Record<string, unknown>, i] as const)
      .filter(([k, i]) => k.curve_axis === "pitch_track" && (!only || only.includes(i)));
    if (!wanted.length) return;
    setDetecting((n) => n + 1);
    try {
      await Promise.all(
        wanted.map(async ([k, i]) => {
          try {
            const pts = await api.detectPitch(key, buffer, k.min as number, k.max as number);
            if (key !== props.processKey) return;
            setValues(i, reconcile({ Breakpoints: pts }));
            detected.set(i, JSON.stringify(pts));
            setPitchError((m) => {
              const { [i]: _, ...rest } = m;
              return rest;
            });
          } catch (e) {
            setPitchError((m) => ({ ...m, [i]: String(e) }));
          }
        }),
      );
    } finally {
      setDetecting((n) => n - 1);
    }
  }

  // Time-based values follow the selection: when its length changes, curves, time lists,
  // markers and table positions stretch to the new length, keeping their shape (decided
  // 2026-12-07). Curves with their own time and delays aren't positions, so they stay.
  let formDuration = 0;
  let redetectTimer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(redetectTimer));
  createEffect(
    on(
      () => props.duration,
      (d) => {
        const ps = def()?.params;
        if (!ps || !(formDuration > 0) || !(d > 0) || Math.abs(d - formDuration) < 1e-9) return;
        const k = d / formDuration;
        formDuration = d;
        // An untouched pitch track is detected again for the new selection instead (decided
        // 2026-12-07); an edited one stretches like any curve.
        const redetect: number[] = [];
        ps.forEach((p, i) => {
          const kp = p as unknown as Record<string, unknown>;
          if (kp.curve_axis === "pitch_track" && detected.get(i) === JSON.stringify((values[i] as Record<string, unknown>).Breakpoints)) {
            redetect.push(i);
            return;
          }
          const next = stretched(kp, values[i], k);
          if (next) setValues(i, reconcile(next));
        });
        if (redetect.length) {
          clearTimeout(redetectTimer);
          // After the selection has settled (and reached the engine).
          redetectTimer = setTimeout(() => void seedPitchTracks(props.processKey, props.buffer?.buffer ?? null, def()!, redetect), PREVIEW_DELAY_MS);
        }
      },
      { defer: true },
    ),
  );

  const presetParam = () => def()?.preset_param ?? null;
  const factory = createMemo(() => {
    const d = def();
    const i = presetParam();
    if (!d || i === null) return [];
    const param = d.params[i] as unknown as { kind: string; options?: string[] };
    if (param?.kind !== "choice") return [];
    const opts = param.options ?? [];
    return opts.map((name, option) => ({ name, option })).filter((o) => o.option !== d.preset_custom_option);
  });

  function setValue(i: number, v: ParamValue) {
    setValues(i, reconcile(v)); // replace whole: a store set merges objects, which would mix kinds
    setPresetName(null);
    // A hand edit means the script must use the values, not one of its own presets.
    const d = def();
    const pp = presetParam();
    if (d && pp !== null && i !== pp) setValues(pp, { Choice: d.preset_custom_option });
  }

  function applyFactory(option: number) {
    const d = def();
    const pp = presetParam();
    if (!d || pp === null) return;
    setValues(pp, { Choice: option });
    const sp = d.script_presets.find((p) => p.option === option);
    sp?.params.forEach((param, k) => {
      const kind = d.params[param]?.kind;
      const v = sp.values[k];
      setValues(param, reconcile(kind === "toggle" ? { Toggle: v !== 0 } : kind === "choice" ? { Choice: Math.round(v) } : { Number: v }));
    });
  }

  function choosePreset(value: string) {
    if (value === "default") {
      setValues(reconcile(structuredClone(defaults())));
      setPresetName(null);
    } else if (value.startsWith("f:")) {
      applyFactory(Number(value.slice(2)));
      setPresetName(value);
    } else if (value.startsWith("u:")) {
      const p = userList().find((u) => u.name === value.slice(2));
      if (p) setValues(reconcile(structuredClone(p.values)));
      setPresetName(value);
    }
  }

  async function savePreset() {
    const name = saveName().trim();
    if (!name) return;
    await api.saveUserPreset(props.processKey, { name, values: JSON.parse(JSON.stringify(values)) as ParamValue[] });
    setUserList(await api.userPresets(props.processKey));
    setPresetName(`u:${name}`);
    setSaving(false);
    setSaveName("");
  }

  async function deletePreset() {
    const n = presetName();
    if (!n?.startsWith("u:")) return;
    await api.deleteUserPreset(props.processKey, n.slice(2));
    setUserList(await api.userPresets(props.processKey));
    setPresetName(null);
  }

  // ---- running

  function args(preview: boolean): api.ApplyArgs {
    const d = def()!;
    const extraBuffers = d.input === "dual_wav" || d.input === "dual_ana" ? (second() !== null ? [second()!] : []) : d.input === "variadic_wav" ? extras() : [];
    const backend = BACKEND_LABEL[summary()?.backend ?? "cdp"];
    return {
      buffer: readsAudio() ? props.buffer?.buffer ?? null : props.buffer?.buffer ?? null,
      key: props.processKey,
      values: JSON.parse(JSON.stringify(values)) as ParamValue[],
      newBuffer: newBuffer(),
      extraBuffers,
      photo: photo(),
      pvocPoints: pvoc().points,
      pvocOverlap: pvoc().overlap,
      snapToZero: false,
      preview,
      jobLabel: d.title,
      // tui-wave's undo labels: "CDP: <title>", "Praat: <title>", "Airwindows: <title>".
      undoLabel: `${backend}: ${d.title}`,
    };
  }

  let disposed = false;
  // The picture the latest preview drew (a Praat "Draw…" toggle), as an object URL. Apply runs
  // the same computation, so this is also what Apply drew.
  const [picture, setPicture] = createSignal<string | null>(null);
  const setPictureUrl = (url: string | null) => {
    const old = picture();
    if (old) URL.revokeObjectURL(old);
    setPicture(url);
  };
  onCleanup(() => setPictureUrl(null));
  async function loadPicture(key: string) {
    try {
      const bytes = await api.resultPicture(key);
      setPictureUrl(bytes.byteLength ? URL.createObjectURL(new Blob([bytes], { type: "image/png" })) : null);
    } catch {
      setPictureUrl(null);
    }
  }

  // A Praat Demo-window drawing script (M2′): its curves are drawn in lanes over the waveform,
  // and "Play after Apply" plays the result once Apply finishes (off at first; Praat's own Play
  // is dropped from the run).
  const drawing = () => (def() as unknown as { praat_drawing?: { title: string } | null })?.praat_drawing ?? null;
  const [playAfter, setPlayAfter] = createSignal(false);
  createEffect(on(() => props.processKey, () => setPlayAfter(false)));
  type Curve = { lane: string; arc?: number | null; role?: string | null; optional?: boolean; range_param?: string | null; snap_zero?: number; marks?: [number, string][] };
  const curveOf = (i: number) => (def()?.params[i] as unknown as { praat_drawn_curve?: Curve | null })?.praat_drawn_curve ?? null;
  /** A lane's value range: ± its range parameter's value, else the param's own bounds. */
  const laneRange = (i: number): [number, number] => {
    const c = curveOf(i);
    const p = def()!.params[i] as unknown as { min: number; max: number };
    if (c?.range_param) {
      const j = def()!.params.findIndex((q) => q.name === c.range_param);
      const r = j >= 0 ? ((values[j] as { Number?: number })?.Number ?? NaN) : NaN;
      if (r > 0) return [-r, r];
    }
    return [p.min, p.max];
  };
  // Render in an editor: apply, then play the preview when it is ready — at once if nothing
  // changed and the preview is already there.
  function rendering<T>(put: (v: T) => void) {
    return (v: T) => {
      const before = JSON.stringify(values);
      put(v);
      if (JSON.stringify(values) === before && status().kind === "ready") void playWet();
      else setPlayOnReady(true);
    };
  }
  /** What the given params hold now, to put back when an editor is cancelled after a Render. */
  const snapshot = (idx: number[]) => idx.map((i) => [i, JSON.parse(JSON.stringify(values[i])) as ParamValue] as const);
  const restore = (snap: (readonly [number, ParamValue])[]) => snap.forEach(([i, v]) => setValue(i, v));

  async function openLanes() {
    const d = def();
    const dr = drawing();
    if (!d || !dr) return;
    const idx = d.params.map((_, i) => i).filter((i) => curveOf(i));
    const before = snapshot(idx);
    const put = (lanes: [number, number][][]) => idx.forEach((i, k) => setValue(i, { Breakpoints: lanes[k] }));
    const r = await props.editLanes({
      render: rendering(put),
      title: dr.title,
      duration: Math.max(0.001, props.duration),
      lanes: idx.map((i) => {
        const c = curveOf(i)!;
        const [min, max] = laneRange(i);
        return {
          label: c.lane,
          min,
          max,
          points: ((values[i] as { Breakpoints?: [number, number][] })?.Breakpoints ?? []).map(([t, v]) => [t, v] as [number, number]),
          optional: !!c.optional,
          snapZero: c.snap_zero ?? 0,
          marks: c.marks ?? [],
        };
      }),
    });
    if (r) put(r);
    else restore(before);
  }

  // UPIC's arcs (an arcs drawing): six slots of pitch / waveform / envelope curves plus a hidden
  // realization each, edited together in the arcs editor.
  const arcsKind = () => (drawing() as { kind?: string | null } | null)?.kind === "arcs";
  const fieldIndex = (role: string) => {
    const name = (drawing() as { fields?: Record<string, string> } | null)?.fields?.[role];
    return name ? def()?.params.findIndex((p) => p.name === name) ?? -1 : -1;
  };
  const fieldNumber = (role: string, fallback: number) => {
    const j = fieldIndex(role);
    const v = j >= 0 ? (values[j] as { Number?: number; Choice?: number }) : undefined;
    return v?.Number ?? v?.Choice ?? fallback;
  };
  /** Param indices per arc (1-based arc → role → index). */
  const arcSlots = () => {
    const out: Record<number, Record<string, number>> = {};
    def()?.params.forEach((p, i) => {
      const c = curveOf(i);
      if (c?.arc && c.role) (out[c.arc] ??= {})[c.role as string] = i;
      const m = /^Arc (\d+) realization$/.exec(p.name);
      if (m && (p as unknown as { praat_assign?: string }).praat_assign) (out[+m[1]] ??= {}).realization = i;
    });
    return out;
  };
  const currentArcs = (): Arc[] => {
    const slots = arcSlots();
    const pts = (i: number | undefined) => (i === undefined ? [] : (((values[i] as { Breakpoints?: [number, number][] })?.Breakpoints ?? []).map(([t, v]) => [t, v]) as [number, number][]));
    return [1, 2, 3, 4, 5, 6].map((k) => ({
      pitch: pts(slots[k]?.pitch),
      waveform: pts(slots[k]?.waveform),
      envelope: pts(slots[k]?.envelope),
      realization: slots[k]?.realization !== undefined ? ((values[slots[k].realization] as { Choice?: number })?.Choice ?? 0) : 0,
    }));
  };
  async function openArcs() {
    const dr = drawing();
    if (!dr) return;
    const slots = arcSlots();
    const before = snapshot(Object.values(slots).flatMap((sl) => Object.values(sl)));
    const put = (arcs: Arc[]) =>
      arcs.forEach((a, k) => {
        const sl = slots[k + 1];
        if (!sl) return;
        if (sl.pitch !== undefined) setValue(sl.pitch, { Breakpoints: a.pitch });
        if (sl.waveform !== undefined) setValue(sl.waveform, { Breakpoints: a.waveform });
        if (sl.envelope !== undefined) setValue(sl.envelope, { Breakpoints: a.envelope });
        if (sl.realization !== undefined) setValue(sl.realization, { Choice: a.realization });
      });
    const r = await props.editArcs({
      render: rendering(put),
      title: dr.title,
      duration: fieldNumber("duration", 8),
      low: fieldNumber("low", 55),
      high: fieldNumber("high", 1760),
      spread: fieldNumber("spread", 0),
      dispersion: fieldNumber("dispersion", 0) / 100,
      voices: fieldNumber("voices", 1),
      defaultRealization: fieldNumber("realization", 0),
      arcs: currentArcs(),
    });
    if (r) put(r);
    else restore(before);
  }
  // Changing Duration_s stretches the arcs' times; Hz are kept, clamped into a changed range
  // (decided 2026-12-08).
  let lastArcDuration = 0;
  createEffect(
    on(
      () => (arcsKind() ? [fieldNumber("duration", 0), fieldNumber("low", 0), fieldNumber("high", 0)] : null),
      (now) => {
        if (!now) return;
        const [dur, lo, hi] = now;
        const k = lastArcDuration > 0 && dur > 0 ? dur / lastArcDuration : 1;
        lastArcDuration = dur;
        const slots = arcSlots();
        for (const sl of Object.values(slots)) {
          for (const role of ["pitch", "envelope"] as const) {
            const i = sl[role];
            if (i === undefined) continue;
            const pts = (values[i] as { Breakpoints?: [number, number][] })?.Breakpoints ?? [];
            if (!pts.length) continue;
            const next = pts.map(([t, v]) => [t * k, role === "pitch" && lo > 0 && hi > lo ? Math.min(hi, Math.max(lo, v)) : v] as [number, number]);
            if (JSON.stringify(next) !== JSON.stringify(pts)) setValues(i, reconcile({ Breakpoints: next }));
          }
        }
      },
    ),
  );

  /** A process this panel can't run yet (formant data comes with the node window). */
  const unavailable = () => !!def()?.params.some((p) => p.kind === "formant_buffer_ref");
  async function run(preview: boolean) {
    const d = def();
    if (!d || unavailable()) return;
    if (readsAudio() && !props.buffer) return;
    if (preview && detecting() > 0) return; // waits for the pitch track
    try {
      if (preview && previewJob !== null) void api.cancelJob(previewJob);
      const job = await api.applyProcess(args(preview));
      if (preview && disposed) {
        // The panel closed while the job was being started.
        void api.cancelJob(job);
        return;
      }
      // Note the job before tracking it: `track` replays an end that already arrived.
      if (preview) {
        previewJob = job;
        setStatus({ kind: "rendering" });
      } else applyJobs.add(job);
      track(job, d.title, readsAudio() ? props.buffer?.name ?? "" : "", preview);
    } catch (reason) {
      if (preview) setStatus({ kind: "failed", reason: String(reason) });
    }
  }

  // Auto-preview: 0.4 s after the last change of anything that changes the result.
  let timer: ReturnType<typeof setTimeout> | undefined;
  createEffect(
    on(
      [() => JSON.stringify(values), detecting, pvoc, second, extras, photo, () => props.buffer?.generation, () => props.selection?.start, () => props.selection?.end, def],
      () => {
        if (!def()) return;
        clearTimeout(timer);
        timer = setTimeout(() => void run(true), PREVIEW_DELAY_MS);
      },
    ),
  );
  onCleanup(() => clearTimeout(timer));

  const unsub = subscribe((ev) => {
    if (ev.kind === "jobFinished" && ev.job === previewJob) {
      const d = ev.delivered.find((x) => x.kind === "preview");
      const key = d && d.kind === "preview" ? d.key : null;
      if (key) {
        setStatus({ kind: "ready", key });
        void loadPicture(key);
        // An editor's Render plays the result once it is ready (decided 2026-12-08); otherwise a
        // new render replaces what is looping, at the same position.
        if (playOnReady()) {
          setPlayOnReady(false);
          void playWet();
        } else if (playing() === "wet") void api.playResult(key, null);
      }
    } else if (ev.kind === "jobFailed" && ev.job === previewJob && !ev.cancelled) {
      setPlayOnReady(false);
      setStatus({ kind: "failed", reason: ev.reason });
    } else if (ev.kind === "jobFinished" && applyJobs.has(ev.job)) {
      applyJobs.delete(ev.job);
      void markUsed(props.processKey);
      if (drawing() && playAfter()) props.playAfterApply();
    }
  });
  onCleanup(() => {
    disposed = true;
    unsub();
    if (previewJob !== null) void api.cancelJob(previewJob);
    void api.stopResult();
  });

  async function playWet() {
    const s = status();
    if (s.kind !== "ready") return;
    await props.stopEditorPlayback();
    await api.playResult(s.key, playing() === null ? 0 : null);
    setPlaying("wet");
  }

  async function stopPreview() {
    await api.stopResult();
    await props.stopEditorPlayback();
    setPlaying(null);
  }

  async function togglePreview() {
    if (playing()) await stopPreview();
    else await playWet();
  }

  /** A/B: switch between the processed loop and the dry selection, keeping the position. */
  async function toggleAB() {
    if (playing() === "wet") {
      const t = await api.resultTransport();
      await api.stopResult();
      await props.playDry(t.position);
      setPlaying("dry");
    } else if (playing() === "dry") {
      await props.stopEditorPlayback();
      await playWet();
    }
  }

  function setDest(nb: boolean) {
    setNewBuffer(nb);
    try {
      localStorage.setItem(DEST_KEY, nb ? "newBuffer" : "selection");
    } catch {
      // Not remembered; still applies now.
    }
  }

  // ---- rendering

  // Praat's settings pages (hoisted `beginPause` blocks) as collapsible sections, closed at
  // first, under the page's own title, else "More settings" (numbered when there are several).
  const [openPages, setOpenPages] = createSignal<Set<number>>(new Set());
  createEffect(on(() => props.processKey, () => setOpenPages(new Set<number>())));
  const pageOf = (i: number) => (def()?.params[i] as unknown as { praat_pause_block?: number | null })?.praat_pause_block ?? null;
  const pageStarts = (i: number) => pageOf(i) !== null && (i === 0 || pageOf(i - 1) !== pageOf(i));
  const togglePage = (b: number) =>
    setOpenPages((s) => {
      const n = new Set(s);
      if (n.has(b)) n.delete(b);
      else n.add(b);
      return n;
    });
  const pageTitle = (b: number) => {
    const titles = (def() as unknown as { praat_pause_titles?: string[] })?.praat_pause_titles ?? [];
    if (titles[b]) return trimPageTitle(titles[b], def()?.title ?? "");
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
  const notesBefore = (i: number) => def()?.param_notes.filter((n) => n.before === i) ?? [];

  const Param = (p: ParamDef, i: number) => {
    // serde flattens the parameter's kind into it: { name, kind: "number", min, max, … }.
    const k = p as unknown as Record<string, unknown> & { kind: string };
    const v = () => values[i] as Record<string, unknown>;
    // An arcs drawing (UPIC): one "Drawing" row (a thumbnail of every arc) where arc 1's pitch
    // would be; its other fields are edited in the arcs editor. The field its arc count goes to
    // is set from the drawing.
    if (curveOf(i)?.arc === 1 && curveOf(i)?.role === "pitch") {
      return (
        <div class="prm">
          <label class="prm-label">
            <span>
              Drawing
              <button class="auto-toggle on" aria-label="Edit drawing" title="Draw" onClick={(e) => { e.preventDefault(); void openArcs(); }}>
                ∿
              </button>
            </span>
          </label>
          <ArcsThumb arcs={currentArcs()} duration={fieldNumber("duration", 8)} low={fieldNumber("low", 55)} high={fieldNumber("high", 1760)} onClick={() => void openArcs()} />
        </div>
      );
    }
    if (curveOf(i)?.arc || (k as { praat_assign?: string | null }).praat_assign) return null;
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
              <button class="auto-toggle" classList={{ on: pts().length > 0 }} aria-label={`Draw ${p.name}`} title="Draw" onClick={(e) => { e.preventDefault(); void openLanes(); }}>
                ∿
              </button>
            </span>
          </label>
          <Show
            when={pts().length}
            fallback={
              <button class="curve-thumb curve-off" onClick={() => void openLanes()}>
                off: channel count unchanged
              </button>
            }
          >
            <CurveThumb
              spec={{ name: p.name, min: laneRange(i)[0], max: laneRange(i)[1], exponential: false, integer: false, points: pts(), duration: Math.max(0.001, props.duration) }}
              onClick={() => void openLanes()}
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
            <span>{p.name}</span>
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
        const before = snapshot([i]);
        const put = (t: number[][]) => setValue(i, { Table: t });
        const r = await props.editTable({ render: rendering(put), name: p.name, columns, rows: rows(), timeColumn, fixedRows, duration: Math.max(0.001, props.duration) });
        if (r) put(r);
        else restore(before);
      };
      return (
        <div class="prm" title={p.description}>
          <div class="prm-label">
            <span>{p.name}</span>
            <button class="btn small" onClick={() => void openWide()}>
              Edit
            </button>
          </div>
          <TableGrid name={p.name} columns={columns} rows={rows()} timeColumn={timeColumn} fixedRows={fixedRows} onChange={(r) => setValue(i, { Table: r })} />
        </div>
      );
    }
    if (k.kind === "hilite_band") {
      return (
        <div class="prm" title={p.description}>
          <div class="prm-label">
            <span>{p.name}</span>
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
        const before = snapshot([i]);
        const put = (pts: [number, number][]) => setValue(i, { CrystalVdat: { vertices: cv().vertices, envelope: pts } });
        const r = await props.editAutomation({ ...envSpec(cv().envelope), render: rendering(put) });
        if (r.kind === "done") put(r.points);
        else restore(before);
      };
      // A vertex outside the unit sphere is refused by CDP.
      const outside = () => cv().vertices.findIndex((vx) => vx.reduce((a, c) => a + c * c, 0) > 1);
      return (
        <div class="prm" title={p.description}>
          <div class="prm-label">
            <span>{p.name}</span>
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
      // Deferred to the node window's data types (decided 2026-12-07).
      return (
        <div class="prm" title={p.description}>
          <div class="prm-label">
            <span>{p.name}</span>
          </div>
          <div class="prm-note-line">Needs formant data, which comes with the node window.</div>
        </div>
      );
    }
    // Times in the sound: CDP's time lists and Focus Freeze's a/b markers.
    const timeList = k.kind === "number" && !!k.required_list && !!k.list_is_time_sequence;
    if (timeList || k.kind === "marker_time_list") {
      const markers = (): [string | null, number][] =>
        timeList ? ((v()?.List as number[]) ?? []).map((t) => [null, t]) : ((v()?.MarkerTimeList as [string, number][]) ?? []);
      const open = async () => {
        const before = snapshot([i]);
        const put = (list: [string | null, number][]) =>
          setValue(i, timeList ? { List: list.map(([, t]) => t) } : { MarkerTimeList: list.map(([m, t]) => [m ?? "a", t]) });
        const r = await props.editMarkers({
          render: rendering(put),
          name: p.name,
          markers: markers(),
          letters: timeList ? [] : (k.markers as string[]),
          duration: Math.max(0.001, props.duration),
        });
        if (r) put(r);
        else restore(before);
      };
      return (
        <div class="prm" title={p.description}>
          <div class="prm-label">
            <span>{p.name}</span>
          </div>
          <MarkerStrip markers={markers()} duration={Math.max(0.001, props.duration)} name={p.name} onClick={() => void open()} />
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
        duration: ownTime ? pts[pts.length - 1]?.[0] ?? 1 : Math.max(0.001, props.duration),
        removable: !curveOnly,
        ownTime,
      });
      /** Opens the editor on `pts`; `fallback` is the value to return to if it's cancelled. */
      async function edit(pts: [number, number][], fallback: ParamValue) {
        const r = await props.editAutomation({ ...spec(pts), render: rendering((points: [number, number][]) => setValue(i, { Breakpoints: points })) });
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
        const d = Math.max(0.001, props.duration);
        void edit([[0, x], [d, x]], { Number: x });
      };
      const toPos = (x: number) => (log ? Math.log(x / min!) / Math.log(max! / min!) : (x - min!) / (max! - min!));
      const fromPos = (t: number) => {
        let x = log ? min! * Math.pow(max! / min!, t) : min! + t * (max! - min!);
        if (k.integer) x = Math.round(x);
        return +x.toPrecision(6);
      };
      return (
        <div class="prm">
          <label class="prm-label" title={p.description}>
            <span>
              {p.name}
              <Show when={p.automatable && bounded}>
                <button class="auto-toggle" classList={{ on: !!points() }} aria-label={`Automate ${p.name}`} title="Automate" onClick={(e) => { e.preventDefault(); automate(); }}>
                  ∿
                </button>
              </Show>
            </span>
            <Show when={!points()} fallback={<span class="prm-value auto-label">automated</span>}>
            <input
              class="prm-value"
              type="number"
              value={num()}
              step={(k.step as number) || "any"}
              onChange={(e) => {
                const x = parseFloat(e.currentTarget.value);
                if (!isNaN(x)) setValue(i, { Number: x });
              }}
            />
            </Show>
          </label>
          <Show when={points()}>
            <CurveThumb spec={spec(points()!)} onClick={() => void edit(points()!, { Breakpoints: points()! })} />
          </Show>
          <Show when={pitchError()[i]}>
            <div class="prm-error">{pitchError()[i]}</div>
          </Show>
          <Show when={bounded && !points()}>
            <input
              class="prm-slider"
              type="range"
              min="0"
              max="1000"
              aria-label={p.name}
              value={Math.round(Math.min(1, Math.max(0, toPos(num()))) * 1000)}
              onInput={(e) => setValue(i, { Number: fromPos(+e.currentTarget.value / 1000) })}
              onDblClick={() => setValue(i, structuredClone(defaults()[i]))}
            />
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
      const options = k.options as string[];
      const cur = () => (v()?.Choice as number) ?? 0;
      return (
        <div class="prm" title={p.description}>
          <div class="prm-label">
            <span>{p.name}</span>
          </div>
          <Show
            when={options.length <= 4}
            fallback={
              <select class="prm-select" aria-label={p.name} value={cur()} onChange={(e) => setValue(i, { Choice: +e.currentTarget.value })}>
                <For each={options}>{(o, j) => <option value={j()}>{o}</option>}</For>
              </select>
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
    if (k.kind === "text") {
      return (
        <div class="prm" title={p.description}>
          <div class="prm-label">
            <span>{p.name}</span>
          </div>
          <input class="prm-text" type="text" value={(v()?.Text as string) ?? ""} onChange={(e) => setValue(i, { Text: e.currentTarget.value })} />
        </div>
      );
    }
    if (k.kind === "folder_path" || k.kind === "file_path") {
      const cur = () => ((v()?.Text as string) ?? (v()?.FilePath as string) ?? "") || "";
      return (
        <div class="prm" title={p.description}>
          <div class="prm-label">
            <span>{p.name}</span>
          </div>
          <button
            class="prm-pick"
            onClick={async () => {
              const picked = await openDialog({ directory: k.kind === "folder_path", multiple: false });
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
          <span>{p.name}</span>
          <span class="prm-note">default</span>
        </div>
      </div>
    );
  };

  const others = () => props.buffers.filter((b) => b.buffer !== props.buffer?.buffer);
  // Script playback is silenced (decided 2026-12-07): Praat's "Play…" toggles aren't shown,
  // and the engine runs them off.
  const isPlayToggle = (p: ParamDef) => summary()?.backend === "praat" && p.kind === "toggle" && p.name.toLowerCase().startsWith("play");

  return (
    <aside
      class="panel"
      onKeyDown={(e) => {
        const t = e.target as HTMLElement;
        if (e.key === " " && !["INPUT", "SELECT", "TEXTAREA", "BUTTON"].includes(t.tagName)) {
          e.preventDefault();
          e.stopPropagation();
          void togglePreview();
        }
      }}
    >
      <Show when={def()}>
        {(d) => (
          <>
            <div class="panel-sec">
              <div class="panel-crumb">
                {BACKEND_LABEL[summary()?.backend ?? ""]}
                {summary()?.group ? ` · ${summary()!.group}` : ""}
              </div>
              <div class="panel-title">
                <h2 title={d().description}>{d().title}</h2>
                <button class="icon" aria-label="Close process panel" onClick={props.onClose}>
                  <X size={16} />
                </button>
              </div>
              <div class="panel-row">
                <select
                  class="prm-select"
                  aria-label="Preset"
                  value={presetName() ?? "default"}
                  onChange={(e) => choosePreset(e.currentTarget.value)}
                >
                  <option value="default">Preset: Default</option>
                  <Show when={factory().length > 0}>
                    <optgroup label="Factory">
                      <For each={factory()}>{(f) => <option value={`f:${f.option}`}>{f.name}</option>}</For>
                    </optgroup>
                  </Show>
                  <Show when={userList().length > 0}>
                    <optgroup label="Yours">
                      <For each={userList()}>{(u) => <option value={`u:${u.name}`}>{u.name}</option>}</For>
                    </optgroup>
                  </Show>
                </select>
                <button class="btn" onClick={() => setSaving(true)}>
                  Save
                </button>
                <Show when={presetName()?.startsWith("u:")}>
                  <button class="btn" onClick={() => void deletePreset()}>
                    Delete
                  </button>
                </Show>
              </div>
              <Show when={saving()}>
                <div class="panel-row">
                  <input
                    class="prm-text"
                    type="text"
                    aria-label="Preset name"
                    placeholder="Preset name"
                    value={saveName()}
                    onInput={(e) => setSaveName(e.currentTarget.value)}
                    onKeyDown={(e) => e.key === "Enter" && void savePreset()}
                    ref={(el) => setTimeout(() => el.focus())}
                  />
                  <button class="btn" onClick={() => void savePreset()}>
                    Save
                  </button>
                  <button class="btn" onClick={() => setSaving(false)}>
                    Cancel
                  </button>
                </div>
              </Show>
            </div>

            <div class="panel-sec panel-params">
              <For each={d().params}>
                {(p, i) => (
                  <>
                    <Show when={pageStarts(i())}>
                      <button class="page-head" aria-expanded={openPages().has(pageOf(i())!)} onClick={() => togglePage(pageOf(i())!)}>
                        <span class="page-caret">{openPages().has(pageOf(i())!) ? "▾" : "▸"}</span>
                        {pageTitle(pageOf(i())!)}
                      </button>
                    </Show>
                    <Show when={pageOf(i()) === null || openPages().has(pageOf(i())!)}>
                      <For each={notesBefore(i())}>{(n) => <div class="prm-group">{n.text}</div>}</For>
                      <Show when={i() !== presetParam() && !isPlayToggle(p)}>{Param(p, i())}</Show>
                    </Show>
                  </>
                )}
              </For>
              <For each={notesBefore(d().params.length)}>{(n) => <div class="prm-group">{n.text}</div>}</For>
              <Show when={drawing()}>
                <label class="prm prm-check">
                  <input type="checkbox" checked={playAfter()} onChange={(e) => setPlayAfter(e.currentTarget.checked)} />
                  Play after Apply
                </label>
              </Show>
            </div>

            <Show when={spectral()}>
              <div class="panel-sec">
                <div class="prm-group">Analysis</div>
                <div class="panel-row">
                  <label class="prm-inline">
                    FFT size
                    <select class="prm-select" value={pvoc().points} onChange={(e) => setPvoc({ ...pvoc(), points: +e.currentTarget.value })}>
                      <For each={FFT_SIZES}>{(n) => <option value={n}>{n}</option>}</For>
                    </select>
                  </label>
                  <label class="prm-inline">
                    Overlap
                    <select class="prm-select" value={pvoc().overlap} onChange={(e) => setPvoc({ ...pvoc(), overlap: +e.currentTarget.value })}>
                      <For each={OVERLAPS}>{(n) => <option value={n}>{n}</option>}</For>
                    </select>
                  </label>
                </div>
              </div>
            </Show>

            <Show when={d().input === "dual_wav" || d().input === "dual_ana"}>
              <div class="panel-sec">
                <div class="prm-group">Second input</div>
                <select class="prm-select" aria-label="Second input" value={second() ?? ""} onChange={(e) => setSecond(e.currentTarget.value === "" ? null : +e.currentTarget.value)}>
                  <option value="">Choose a file…</option>
                  <For each={props.buffers}>{(b) => <option value={b.buffer}>{b.name}</option>}</For>
                </select>
              </div>
            </Show>
            <Show when={d().input === "variadic_wav"}>
              <div class="panel-sec">
                <div class="prm-group">Extra inputs</div>
                <For each={others()}>
                  {(b) => (
                    <label class="prm-check">
                      <input
                        type="checkbox"
                        checked={extras().includes(b.buffer)}
                        onChange={(e) => setExtras(e.currentTarget.checked ? [...extras(), b.buffer] : extras().filter((x) => x !== b.buffer))}
                      />
                      {b.name}
                    </label>
                  )}
                </For>
              </div>
            </Show>
            <Show when={d().input === "photo"}>
              <div class="panel-sec">
                <div class="prm-group">Image</div>
                <button
                  class="prm-pick"
                  onClick={async () => {
                    const picked = await openDialog({ multiple: false, filters: [{ name: "PNG images", extensions: ["png"] }] });
                    if (typeof picked === "string") setPhoto(picked);
                  }}
                >
                  {photo() ? photo()!.split(/[\\/]/).pop() : "Choose…"}
                </button>
              </div>
            </Show>

            <div class="panel-sec">
              <div class="preview-status" classList={{ failed: status().kind === "failed", ready: status().kind === "ready" }}>
                {detecting() > 0
                  ? "Detecting pitch…"
                  : status().kind === "rendering"
                  ? "Rendering…"
                  : status().kind === "ready"
                    ? "● Preview ready"
                    : status().kind === "failed"
                      ? (status() as { reason: string }).reason
                      : readsAudio() && !props.buffer
                        ? "Open a file to preview"
                        : ""}
              </div>
              <Show when={picture()}>
                {(url) => (
                  <button class="pic-thumb" onClick={() => props.showPicture(url(), def()?.title ?? "")}>
                    <img src={url()} alt={def()?.title ?? ""} />
                  </button>
                )}
              </Show>
              <div class="panel-row">
                <button class="btn grow" disabled={status().kind !== "ready" && !playing()} onClick={() => void togglePreview()}>
                  {playing() ? <Square size={14} /> : <Play size={14} />}
                  {playing() ? " Stop preview" : " Play preview"}
                </button>
                <button class="btn" aria-pressed={playing() === "dry"} classList={{ on: playing() === "dry" }} disabled={!playing()} onClick={() => void toggleAB()}>
                  A/B
                </button>
              </div>
            </div>

            <div class="panel-sec panel-apply">
              <div class="prm-label">
                <span>Apply to</span>
              </div>
              <div class="seg" role="radiogroup" aria-label="Apply to">
                <button role="radio" aria-checked={!newBuffer() && !forcedNew()} classList={{ on: !newBuffer() && !forcedNew() }} disabled={forcedNew()} onClick={() => setDest(false)}>
                  Selection
                </button>
                <button role="radio" aria-checked={newBuffer() || forcedNew()} classList={{ on: newBuffer() || forcedNew() }} onClick={() => setDest(true)}>
                  New buffer
                </button>
              </div>
              <button class="btn primary" disabled={unavailable() || (readsAudio() && !props.buffer)} onClick={() => void run(false)}>
                Apply
              </button>
            </div>
          </>
        )}
      </Show>
    </aside>
  );
}

/** `value` with its positions in the sound scaled by `k`, or null if it has none. */
function stretched(p: Record<string, unknown>, value: ParamValue, k: number): ParamValue | null {
  const v = value as Record<string, unknown>;
  // An arcs drawing (UPIC) keeps its own time axis (Duration_s), not the selection's.
  if ((p.praat_drawn_curve as { arc?: number } | null)?.arc) return null;
  if (Array.isArray(v.Breakpoints) && p.curve_axis !== "own") {
    return { Breakpoints: (v.Breakpoints as [number, number][]).map(([t, x]) => [t * k, x] as [number, number]) };
  }
  if (Array.isArray(v.List) && p.required_list && p.list_is_time_sequence) {
    return { List: (v.List as number[]).map((t) => t * k) };
  }
  if (Array.isArray(v.MarkerTimeList)) {
    return { MarkerTimeList: (v.MarkerTimeList as [string, number][]).map(([m, t]) => [m, t * k]) };
  }
  if (Array.isArray(v.Table) && p.kind === "table") {
    const cols = (p.columns as { scale: string }[]).map((c) => c.scale === "capped_at_input_duration");
    if (!cols.some(Boolean)) return null;
    return { Table: (v.Table as number[][]).map((row) => row.map((x, c) => (cols[c] ? x * k : x))) };
  }
  return null;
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
