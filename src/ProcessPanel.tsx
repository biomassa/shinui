// The process panel, docked right (decided 2026-12-07; wording from the panel mockup).
// Presets, parameters (grouped by the script's own notes), analysis settings for spectral
// processes, extra inputs, auto-preview (0.4 s after the last change, played on request,
// looped, with A/B against the dry selection), Apply to Selection / New buffer, Apply.
import { createEffect, createMemo, createSignal, For, on, onCleanup } from "solid-js";
import { Show } from "./Show";
import { createStore, reconcile } from "solid-js/store";
import { message, open as openDialog, save as saveDialog } from "./dialog";
import { ChevronDown, ChevronRight, Play, Square, X } from "lucide-solid";
import * as rec from "./recorder";
import * as api from "./api";
import type { BufferInfo, ParamDef, ParamValue, ProcessDef, UserPreset } from "./api";
import PresetRow from "./PresetRow";
import BuiltinParams, { WHOLE_FILE } from "./BuiltinParams";
import { listen } from "@tauri-apps/api/event";
import { subscribe, track } from "./jobStore";
import type { AutomationSpec } from "./AutomationEditor";
import type { MarkerSpec } from "./MarkerEditor";
import { newRow, type TableColumn, type TableSpec } from "./TableEditor";
import type { LanesSpec } from "./LanesEditor";
import { type Arc, type ArcsSpec } from "./ArcsEditor";
import type { PicturePages } from "./PictureViewer";
import EngineMark from "./EngineMark";
import HelpButton from "./HelpPanel";
import ParamList, { shownNow, visibleParams, type Curve, type ParamListCtx } from "./ParamList";
import StochasticPanel from "./StochasticPanel";
import ChoiceField from "./ChoiceField";

export type AutomationResult = { kind: "done"; points: [number, number][] } | { kind: "cancel" } | { kind: "remove" };
import { BACKEND_LABEL, byKey, markUsed } from "./processes";

const FFT_SIZES = [256, 512, 1024, 2048, 4096, 8192, 16384];
const OVERLAPS = [1, 2, 3, 4];
const PREVIEW_DELAY_MS = 400;
const DEST_KEY = "shinui.applyTo";
/** A row that picks an output device (PlayMultichannel's Device, `audio_devices`). */
const deviceRow = (p: unknown) => !!(p as { audio_devices?: string | null }).audio_devices;
const newVariation = () => Math.floor(Math.random() * Number.MAX_SAFE_INTEGER);
const deviceStoreKey = (process: string, param: string) => `shinui.device.${process}.${param}`;

type Status = { kind: "idle" } | { kind: "rendering" } | { kind: "ready"; key: string } | { kind: "failed"; reason: string };

export default function ProcessPanel(props: {
  processKey: string;
  /** The key that opens Help, for the button's tooltip. */
  helpKey: string;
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
  /** Makes a file the active one (UPIC's main result after its kept arcs). */
  focusFile: (id: api.BufferId) => void;
  /** Open results behind the active file while on (Sonic Syntax's phrases). */
  holdFocus: (on: boolean) => void;
  /** An analysis's marks shown dashed on the waveform, (frame, name), or none (2026-12-10). */
  showFindings: (marks: [number, string][] | null) => void;
  /** "Add chord markers" added markers: the editor takes the new info. */
  onMarkersAdded: (info: api.BufferInfo) => void;
  /** Plays Apply's result (the selection it replaced, or the new file). */
  playAfterApply: () => void;
  /** Opens a Praat picture large over the waveform. */
  showPicture: (url: string, title: string, pages?: PicturePages) => void;
  /** Length of what will be processed (the selection, or the whole file), in seconds. */
  duration: number;
  onClose: () => void;
  /** Pitch curves and formant data in OPEN (M1′ L). */
  data: api.DataInfo[];
  /** How many head/tail marks the file has (M1′ F). */
  headTailCount: number;
  /** Marker positions in the active file (frames), for a process that reads them. */
  markers: number[];
  /** A built-in's Apply (an edit of the file, or a new file): the editor takes it from here. */
  onBuiltinApplied: (r: api.BuiltinApplied) => void;
  /** A file a native panel made (Stochastic Composer's Finish). */
  onOpened: (b: api.BufferInfo) => void;
}) {
  const [def, setDef] = createSignal<ProcessDef | null>(null);
  const [defaults, setDefaults] = createSignal<ParamValue[]>([]);
  const [values, setValues] = createStore<ParamValue[]>([]);
  const [userList, setUserList] = createSignal<UserPreset[]>([]);
  const [presetName, setPresetName] = createSignal<string | null>(null);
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
  let applyJobs = new Set<number>();

  const summary = () => byKey(props.processKey);
  const spectral = () => ["ana", "dual_ana"].includes(def()?.input ?? "");
  /** A process that reads the selection only in one mode (Kotoński's "Selected Sound object"). */
  /** Whether any condition group holds: each named choice has one of its 1-based options (a
   * toggle counts as 1 on, 0 off). */
  const groupsHold = (groups: [string, number[]][][]) => {
    const d = def();
    if (!d) return false;
    const pick = (name: string) => {
      const j = d.params.findIndex((q) => q.name === name);
      const v = j >= 0 ? (values[j] as { Choice?: number; Toggle?: boolean } | undefined) : undefined;
      return v?.Choice !== undefined ? v.Choice + 1 : v?.Toggle !== undefined ? (v.Toggle ? 1 : 0) : -1;
    };
    return groups.some((g) => g.every(([n, opts]) => opts.includes(pick(n))));
  };
  /** Apply runs the script and shows its report; no preview, no file (Corpus Concatenative
   * Codec's Build mode, decided 2026-12-12). */
  const runOnly = () => {
    const r = (def() as unknown as {
      praat_run_only?: { when: [string, number[]][][]; running: string; done: string; button?: string | null; opens?: boolean; play_toggle?: string | null } | null;
    } | null)?.praat_run_only;
    return r && groupsHold(r.when) ? r : null;
  };
  /** The rows a run-only result was made from. */
  let runOnlyValues: string | null = null;
  /** The run's live log line while it runs (Wave Gesture Path Performer's countdown). */
  const [liveLine, setLiveLine] = createSignal<string | null>(null);
  const inputWhen = () => {
    const d = def() as unknown as { praat_input_when?: [string, number] | null; praat_input_any?: [string, number[]][][]; params: { name: string }[] } | null;
    if (d?.praat_input_any?.length) return groupsHold(d.praat_input_any);
    const w = d?.praat_input_when;
    if (!d || !w) return null;
    const j = d.params.findIndex((p) => p.name === w[0]);
    return ((values[j] as { Choice?: number } | undefined)?.Choice ?? -1) + 1 === w[1];
  };
  /** The Second input picker shows: a two-input process, or Rhythmic Imprinting's Existing
   * Sound A (decided 2026-12-13). */
  const secondShown = () => {
    const d = def() as unknown as { input?: string; praat_second_input_any?: [string, number[]][][] } | null;
    if (d?.praat_second_input_any?.length) return groupsHold(d.praat_second_input_any);
    return d?.input === "dual_wav" || d?.input === "dual_ana";
  };
  /** Stop instead of Apply while a run-only job of a process whose effect is outside its result
   * runs (PlayMultichannel's playback, decided 2026-12-13). */
  const stoppable = () => !!runOnly() && !!(def() as unknown as { praat_uncached?: boolean } | null)?.praat_uncached && status().kind === "rendering";
  /** "Sound: name   (N ch, rate Hz, duration s)", as the script's dialog wrote it. */
  const soundLine = () => {
    const b = props.buffer;
    if (!b || !(def() as unknown as { praat_sound_line?: boolean } | null)?.praat_sound_line) return null;
    const sel = props.selection;
    const frames = sel && sel.end > sel.start ? sel.end - sel.start : b.frames;
    const stem = b.name.replace(/\.[^.]+$/, "");
    return `Sound: ${stem}   (${b.channels} ch, ${b.sampleRate} Hz, ${(frames / b.sampleRate).toFixed(2)} s)`;
  };
  const readsAudio = () => inputWhen() ?? !["none", "photo"].includes(def()?.input ?? "");
  const forcedNew = () => !!summary()?.newBuffer;

  // Load the form whenever the process or the buffer changes. By id: the App replaces the buffer's
  // info object after every splice, undo or redo, and reloading on that wiped every setting back
  // to its default after each Apply.
  /** A seed-0 process's current variation (`ApplyArgs.variation`). */
  let variation = newVariation();
  const bufferId = createMemo(() => props.buffer?.buffer ?? null);
  let loadedKey: string | null = null;
  createEffect(
    on([() => props.processKey, bufferId], async ([key, buffer]) => {
      // A process that reads no audio keeps its rows when only the active file changes (a take
      // or a generated file opening, decided 2026-12-13).
      const cur = def() as unknown as { key?: string; input?: string; praat_input_when?: unknown; praat_input_any?: unknown[] } | null;
      if (key === loadedKey && cur?.key === key && cur.input === "none" && !cur.praat_input_when && !cur.praat_input_any?.length) return;
      // The same for one whose rows now read no audio (Rhythmic Imprinting with Generate only).
      if (key === loadedKey && cur?.key === key && inputWhen() === false) return;
      loadedKey = key;
      setStatus({ kind: "idle" });
      setPlayOnReady(false);
      setPictureUrl(null);
      const form = await api.processForm(key, buffer ?? null);
      if (!form || key !== props.processKey) return;
      setDef(form.def);
      setDefaults(form.values);
      setValues(reconcile(structuredClone(form.values)));
      applyLinkedRows(form.def, null);
      // A device row (PlayMultichannel) gets the device chosen last, kept across restarts.
      form.def.params.forEach((p, i) => {
        const kept = deviceRow(p) ? localStorage.getItem(deviceStoreKey(key, p.name)) : null;
        if (kept !== null) setValues(i, reconcile({ Text: kept }));
      });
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

  // ---- preset menus that fill rows (Bolero, decided 2026-12-11)
  type PresetMenus = { param: string; custom: number; options: { option: number; values: [string, string][] }[] }[];
  const presetMenus = (): PresetMenus => (def() as unknown as { praat_preset_menus?: PresetMenus } | null)?.praat_preset_menus ?? [];
  /** A table value as the row's kind wants it (a choice's value is its 1-based option). */
  const asValue = (j: number, text: string): ParamValue | null => {
    const k = def()?.params[j] as unknown as { kind: string; options?: string[] } | undefined;
    if (!k) return null;
    if (k.kind === "text") return { Text: text };
    const n = Number(text);
    if (!Number.isFinite(n)) return null;
    if (k.kind === "choice") return Number.isInteger(n) && n >= 1 && n <= (k.options?.length ?? 0) ? { Choice: n - 1 } : null;
    if (k.kind === "toggle") return { Toggle: n !== 0 };
    return { Number: n };
  };
  /** Sets the rows of `menu`'s current option (only those in `only` when given). */
  function fillFromMenu(menu: PresetMenus[number], only?: Set<number>) {
    const d = def();
    if (!d) return;
    const m = d.params.findIndex((p) => p.name === menu.param);
    const choice = ((values[m] as { Choice?: number } | undefined)?.Choice ?? -1) + 1;
    const table = menu.options.find((o) => o.option === choice);
    if (!table) return;
    for (const [name, text] of table.values) {
      const j = d.params.findIndex((p) => p.name === name);
      if (j < 0 || (only && !only.has(j))) continue;
      const v = asValue(j, text);
      if (v) setValues(j, reconcile(v));
    }
  }
  /** After row `i` changed: a menu changed fills its rows; a row a menu sets switches that menu
   * to its custom option. */
  function presetMenusAfter(i: number) {
    const d = def();
    if (!d) return;
    const name = d.params[i]?.name;
    for (const menu of presetMenus()) {
      if (menu.param === name) {
        fillFromMenu(menu);
        continue;
      }
      const covers = menu.options.some((o) => o.values.some(([n]) => n === name));
      const m = d.params.findIndex((p) => p.name === menu.param);
      if (covers && m >= 0) setValues(m, reconcile({ Choice: menu.custom - 1 }));
    }
  }
  /** Standards: a page back to its defaults, then to what the current presets give. */
  function resetPage(page: number) {
    const d = def();
    if (!d) return;
    const rows = new Set<number>();
    d.params.forEach((p, j) => {
      if ((p as unknown as { praat_pause_block?: number | null }).praat_pause_block === page) {
        rows.add(j);
        const dv = defaults()[j];
        if (dv !== undefined) setValues(j, reconcile(JSON.parse(JSON.stringify(dv)) as ParamValue));
      }
    });
    // The playback menu first, then the compositional one over it, as the script's Standards.
    for (const menu of [...presetMenus()].reverse()) fillFromMenu(menu, rows);
  }

  function setValue(i: number, v: ParamValue) {
    setValues(i, reconcile(v)); // replace whole: a store set merges objects, which would mix kinds
    const dp = def()?.params[i];
    const text = (v as { Text?: string }).Text;
    if (dp && deviceRow(dp) && text !== undefined) localStorage.setItem(deviceStoreKey(props.processKey, dp.name), text);
    setPresetName(null);
    // A hand edit means the script must use the values, not one of its own presets. Not a page
    // toggle: it only shows a page, and Custom would keep that page open (2026-12-15).
    const d = def();
    const pp = presetParam();
    const pageToggle = !!(dp as unknown as { praat_page_toggle?: boolean } | undefined)?.praat_page_toggle;
    if (d && pp !== null && i !== pp && !pageToggle) setValues(pp, { Choice: d.preset_custom_option });
    if (d) applyLinkedRows(d, i);
    if (d) presetMenusAfter(i);
  }

  /** Rows filled from other settings (Spatial Dramaturgy's Mapping rows follow the strategy,
   * decided 2026-12-10): editing a row selects Custom; otherwise the first matching rule
   * fills them. `changed` null: just refill (a form load). */
  function applyLinkedRows(d: ProcessDef, changed: number | null) {
    const lr = (d as unknown as { praat_linked_rows?: { targets: string[]; custom: [string, number]; rules: { when: [string, number][]; values: string[] }[] } | null }).praat_linked_rows;
    if (!lr) return;
    const idx = (name: string) => d.params.findIndex((p) => p.name === name);
    const choice = (name: string) => ((values[idx(name)] as { Choice?: number } | undefined)?.Choice ?? -1) + 1;
    const sel = idx(lr.custom[0]);
    if (changed !== null && lr.targets.includes(d.params[changed]?.name ?? "")) {
      if (choice(lr.custom[0]) !== lr.custom[1]) setValues(sel, reconcile({ Choice: lr.custom[1] - 1 }));
      return;
    }
    if (choice(lr.custom[0]) === lr.custom[1]) return;
    const rule = lr.rules.find((r) => r.when.every(([n, v]) => choice(n) === v));
    if (!rule) return;
    lr.targets.forEach((t, k) => {
      const j = idx(t);
      if (j >= 0) setValues(j, reconcile({ Text: rule.values[k] }));
    });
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
      if (kind === "choice") {
        // The script numbers options from 1 (as `script_preset_choice` in the core does); a value
        // that is not one of them is left alone. It was used as-is, one option too far
        // (found 2026-12-11).
        const n = ((d.params[param] as unknown as { options?: string[] }).options ?? []).length;
        if (Number.isInteger(v) && v >= 1 && v <= n) setValues(param, reconcile({ Choice: v - 1 }));
        return;
      }
      setValues(param, reconcile(kind === "toggle" ? { Toggle: v !== 0 } : { Number: v }));
    });
  }

  /** Settings a preset could hold: params shown in the panel, or factory presets. */
  const hasSettings = () => {
    const dd = def();
    if (!dd || nativeKind()) return false;
    return factory().length > 0 || dd.params.some((p, i) => !(i === presetParam() || isPlayToggle(p) || trajHidden(p)));
  };
  function choosePreset(value: string) {
    if (value === "default") {
      setValues(reconcile(structuredClone(defaults())));
      setPresetName(null);
    } else if (value.startsWith("f:")) {
      applyFactory(Number(value.slice(2)));
      setPresetName(value);
    } else if (value.startsWith("u:")) {
      const p = userList().find((u) => u.name === value.slice(2));
      if (p) {
        setValues(reconcile(structuredClone(p.values)));
        // Its times stretch from the length they were saved over to this selection (2026-12-09).
        const ps = def()?.params;
        const k = p.duration && props.duration > 0 ? props.duration / p.duration : 1;
        if (ps && Math.abs(k - 1) > 1e-9)
          ps.forEach((q, i) => {
            const next = stretched(q as unknown as Record<string, unknown>, values[i], k);
            if (next) setValues(i, reconcile(next));
          });
      }
      setPresetName(value);
    }
  }

  async function savePreset(name: string) {
    const old = userList().find((u) => u.name === name) as (UserPreset & Record<string, unknown>) | undefined;
    // Kept: what else was stored with a preset of that name (its input files).
    await api.saveUserPreset(props.processKey, { ...(old ?? {}), name, values: JSON.parse(JSON.stringify(values)) as ParamValue[], duration: props.duration > 0 ? props.duration : null });
    setUserList(await api.userPresets(props.processKey));
    setPresetName(`u:${name}`);
  }
  async function renamePreset(from: string, to: string) {
    await api.renameUserPreset(props.processKey, from, to);
    setUserList(await api.userPresets(props.processKey));
    if (presetName() === `u:${from}`) setPresetName(`u:${to}`);
  }
  async function deletePreset(name: string) {
    await api.deleteUserPreset(props.processKey, name);
    setUserList(await api.userPresets(props.processKey));
    if (presetName() === `u:${name}`) setPresetName(null);
  }
  // The node window saves to the same presets (decided 2026-12-09).
  let unlistenPresets: (() => void) | undefined;
  void listen<string>("presets-changed", async (e) => {
    if (e.payload === props.processKey) setUserList(await api.userPresets(props.processKey));
  }).then((u) => (unlistenPresets = u));
  onCleanup(() => unlistenPresets?.());

  // ---- pitch curves and formant data from OPEN (M1′ L, decided 2026-12-10)
  const ownRows = () => props.data.filter((r) => r.parent === null || r.parent === props.buffer?.buffer);
  const formantKind = () => {
    const p = def()?.params.find((q) => (q as unknown as { kind: string }).kind === "formant_buffer_ref") as unknown as { buffer_kind?: string } | undefined;
    return p ? (p.buffer_kind ?? "formant") : null;
  };
  const formantRows = (kind: string) => ownRows().filter((r) => r.kind === (kind === "snapshot" ? "snapshot" : "formants")).reverse();
  const [formantPick, setFormantPick] = createSignal<number | null>(null);
  /** The pick, kept while it is still listed; else the newest of the active file. */
  const formantData = () => {
    const k = formantKind();
    if (!k) return null;
    const rows = formantRows(k);
    return rows.find((r) => r.id === formantPick())?.id ?? rows[0]?.id ?? null;
  };
  const needsFormants = () => formantKind() !== null && formantData() === null;
  // DISTMORE needs two head/tail pairs, scramble's cut modes one mark (decided 2026-12-10). A
  // selection with too few widens to the whole file, so the whole file's marks count.
  const marksShortfall = () => {
    const d = def() as unknown as { needs_head_tail_marks?: boolean; head_tail_marks_unpaired?: boolean } | null;
    if (!d?.needs_head_tail_marks) return null;
    const n = props.headTailCount;
    if (d.head_tail_marks_unpaired) return n >= 1 ? null : "Needs a head/tail mark. Add marks with H.";
    const pairs = Math.floor(n / 2);
    return pairs >= 2 ? null : `Needs 2 head/tail pairs; ${pairs} found. Add marks with H.`;
  };
  // Peephole Montage's peepholes are the markers in the selection, or in the file without one
  // (decided 2026-12-11).
  const markerShortfall = () => {
    const d = def() as unknown as { praat_marker_input?: boolean } | null;
    if (!d?.praat_marker_input) return null;
    const sel = props.selection;
    const n = props.markers.filter((m) => !sel || sel.start === sel.end || (m >= sel.start && m < sel.end)).length;
    return n >= 1 ? null : "Needs at least one marker. Add markers with M.";
  };
  // Folder lists below their minimum, and rows required while a toggle is on (Gestural
  // Correspondence / Interplay, decided 2026-12-11).
  const fieldNotes = () => {
    const d = def();
    if (!d) return [] as string[];
    const out: string[] = [];
    // Settings that don't work together (Bolero's continuous delay, decided 2026-12-11).
    type Groups = [string, number[]][][];
    const c = (d as unknown as { praat_conflicts?: { header: string; items: { when: Groups; text: string }[] } | null }).praat_conflicts;
    if (c) {
      const choiceOf = (name: string) => {
        const j = d.params.findIndex((q) => q.name === name);
        const v = values[j] as { Choice?: number; Toggle?: boolean } | undefined;
        // A toggle counts as 1 on, 0 off (Rhythmic Imprinting's Imprint row).
        return v?.Toggle !== undefined ? (v.Toggle ? 1 : 0) : (v?.Choice ?? -1) + 1;
      };
      const fill = (t: string) =>
        t.replace(/\{([^}]+)\}/g, (_, name: string) => {
          const j = d.params.findIndex((q) => q.name === name);
          const opts = (d.params[j] as unknown as { option_labels?: string[] | null; options?: string[] } | undefined);
          return (opts?.option_labels ?? opts?.options ?? [])[choiceOf(name) - 1] ?? name;
        });
      const hits = c.items.filter((it) => it.when.some((g) => g.every(([n, vs]) => vs.includes(choiceOf(n)))));
      if (hits.length) out.push(...(c.header ? [fill(c.header)] : []), ...hits.map((it) => fill(it.text)));
    }
    // Kotoński's "Selected Sound object" with nothing open (decided 2026-12-11).
    if (inputWhen() && !props.buffer) out.push("Open a file to use as source.");
    d.params.forEach((p, i) => {
      const k = p as unknown as { kind: string; min?: number; separator?: string; note?: string; required_when?: [string, string] | null };
      // A row on a closed page: the script does not read it and uses its own default instead.
      const pb = (p as unknown as { praat_pause_block?: number | null }).praat_pause_block;
      const onClosedPage = pb !== null && pb !== undefined && !shownNow({ def: () => d, values, inputCount } as unknown as ParamListCtx, p);
      const val = (onClosedPage ? defaults()[i] : values[i]) as { Text?: string; FilePath?: string } | undefined;
      const text = (val?.Text ?? val?.FilePath ?? "").trim();
      if (k.kind === "folder_list") {
        const n = text.split(k.separator ?? ";").filter((f) => f.trim() !== "").length;
        if (n < (k.min ?? 0) && k.note) out.push(k.note);
      }
      if (k.required_when && text === "") {
        // An empty toggle name: always required (CorpusMosaic's corpus folder), or while a
        // condition group holds and the row is shown (Corpus Concatenative Codec).
        const t = d.params.findIndex((q) => q.name === k.required_when![0]);
        const cond = (p as unknown as { required_if?: [string, number[]][][] }).required_if ?? [];
        // A toggle on a closed page counts with its default too.
        const tb = t >= 0 ? (d.params[t] as unknown as { praat_pause_block?: number | null }).praat_pause_block : null;
        const toggleClosed = tb !== null && tb !== undefined && !shownNow({ def: () => d, values, inputCount } as unknown as ParamListCtx, d.params[t]);
        const on = k.required_when[0] === "" ? cond.length === 0 || (groupsHold(cond) && shownNow({ def: () => d, values } as unknown as ParamListCtx, p)) : ((toggleClosed ? defaults()[t] : values[t]) as { Toggle?: boolean } | undefined)?.Toggle;
        // Gestural Interplay's Output folder on its closed page: the script gets an empty folder
        // while Export_files (a main row) is on, so the note shows (decided 2026-12-15).
        if (on) out.push(k.required_when[1]);
      }
    });
    // A mono-only mode with a selection of more channels (Corpus Concatenative Codec).
    const mono = (d as unknown as { praat_mono_when?: [[string, number[]][][], string] | null }).praat_mono_when;
    if (mono && groupsHold(mono[0]) && (props.buffer?.channels ?? 1) > 1) out.push(mono[1]);
    return out;
  };
  const blocked = () => needsFormants() || marksShortfall() !== null || markerShortfall() !== null || fieldNotes().length > 0;
  const [pitchPicks, setPitchPicks] = createSignal<Record<number, number>>({});
  async function pickPitch(i: number, v: number | "detected") {
    if (v === "detected") {
      setPitchPicks(({ [i]: _, ...rest }) => rest);
      void seedPitchTracks(props.processKey, props.buffer?.buffer ?? null, def()!, [i]);
      return;
    }
    const row = props.data.find((r) => r.id === v);
    if (!row) return;
    setPitchPicks((m) => ({ ...m, [i]: v }));
    const k = def()!.params[i] as unknown as { min: number; max: number };
    const pts = await api.curvePoints(v);
    // Stretched to the selection (decided 2026-12-10); no-pitch frames stay 0.
    const len = row.lenSecs > 0 ? row.lenSecs : 1;
    const scale = Math.max(0.001, props.duration) / len;
    const stretchedPts: [number, number][] = pts.map(([t, hz]) => [t * scale, hz > 0 ? Math.min(k.max, Math.max(k.min, hz)) : 0]);
    setValues(i, reconcile({ Breakpoints: stretchedPts }));
    detected.delete(i);
    setPitchError(({ [i]: _, ...rest }) => rest);
  }

  // ---- running

  function args(preview: boolean): api.ApplyArgs {
    const d = def()!;
    const extraBuffers = secondShown() ? (second() !== null ? [second()!] : []) : d.input === "variadic_wav" ? extras() : [];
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
      formantData: formantData(),
      // tui-wave's undo labels: "CDP: <title>", "Praat: <title>", "Airwindows: <title>".
      undoLabel: `${backend}: ${d.title}`,
      variation,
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
  // ---- an analysis's findings (CHORD DETECTION, decided 2026-12-10): marks shown dashed on the
  // waveform, the Info text as a collapsible "Report", and an Apply that adds the marks.
  /** A script's side file, saved from the last render (Formant to MusicXML's score, decided
   * 2026-12-10). */
  const sideFile = () => (def() as unknown as { praat_side_file?: [string, string] | null } | null)?.praat_side_file ?? null;
  async function saveSideFile() {
    const st = status();
    if (st.kind !== "ready") return;
    const stem = (props.buffer?.name ?? "score").replace(/\.[^.]+$/, "");
    const path = await saveDialog({ defaultPath: `${stem}_formant_chords.xml`, filters: [{ name: "MusicXML", extensions: ["xml", "musicxml"] }] });
    if (!path) return;
    try {
      await api.saveResultSideFile(st.key, path);
    } catch (e) {
      await message(String(e), { title: "Save MusicXML", kind: "error" });
    }
  }
  /** An interactive script opened in Praat's own window (decided 2026-12-10). */
  /** A process shinui runs with its own panel, not the script (Stochastic Composer). */
  const nativeKind = () => (def() as unknown as { native_panel?: string | null } | null)?.native_panel ?? null;
  const openKind = () => !!(def() as unknown as { praat_open_in_praat?: boolean } | null)?.praat_open_in_praat || !!nativeKind();
  async function openInPraat() {
    try {
      await api.openInPraat(props.processKey, JSON.parse(JSON.stringify(values)) as ParamValue[], props.buffer?.buffer ?? null);
    } catch (e) {
      await message(String(e), { title: "Open in Praat", kind: "error" });
    }
  }
  /** Extra Sounds (Sonic Syntax's phrases): while their toggle is on, Apply adds the markers
   * and opens each as <file>_phrase<N> (decided 2026-12-10). */
  const extraOn = () => {
    const d = def() as unknown as { praat_extra_sounds?: [string, string] | null; params: { name: string }[] } | null;
    const t = d?.praat_extra_sounds?.[0];
    if (!d || !t) return false;
    const k = d.params.findIndex((p) => p.name === t);
    const v = values[k] as { Toggle?: boolean; Choice?: number } | undefined;
    return k >= 0 && (v?.Toggle === true || (v?.Choice ?? 0) > 0);
  };
  /** Apply only in one mode (Spectral Inharmonicity Analyzer's Bell Synthesis); the other modes
   * are analysis only (decided 2026-12-11). */
  const applyShown = () => {
    const d = def() as unknown as { praat_apply_when?: [string, number] | null; params: { name: string }[] } | null;
    const w = d?.praat_apply_when;
    if (!d || !w) return true;
    const j = d.params.findIndex((p) => p.name === w[0]);
    return ((values[j] as { Choice?: number } | undefined)?.Choice ?? -1) + 1 === w[1];
  };
  const applyLabel = () => {
    const d = def() as unknown as { praat_apply_label?: string | null; praat_apply_label_extra?: string | null } | null;
    return (extraOn() ? d?.praat_apply_label_extra : null) ?? d?.praat_apply_label ?? null;
  };
  async function addMarksAndOpen() {
    await addMarks();
    if (!extraOn() || !props.buffer) return;
    const stem = props.buffer.name.replace(/\.[^.]+$/, "");
    // The phrases open behind the source file, which stays active (decided 2026-12-10).
    let job: number | null = null;
    const early: api.EngineEvent[] = [];
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      un();
      props.holdFocus(false);
    };
    const handle = (ev: api.EngineEvent) => {
      if ("job" in ev && ev.job === job && ["jobFinished", "jobFailed", "jobCancelled", "jobRefused"].includes(ev.kind)) release();
    };
    props.holdFocus(true);
    const un = subscribe((ev) => (job === null ? early.push(ev) : handle(ev)));
    try {
      job = await api.applyProcess({ ...args(false), newBuffer: true, resultName: `${stem}_phrase{n}` });
      early.splice(0).forEach(handle);
    } catch (e) {
      release();
      await message(String(e), { title: applyLabel() ?? "Apply", kind: "error" });
    }
  }
  const findingsKind = () => {
    const d = def() as unknown as { praat_textgrid_tiers?: number[]; praat_report?: boolean } | null;
    return !!d && ((d.praat_textgrid_tiers?.length ?? 0) > 0 || !!d.praat_report);
  };
  const [report, setReport] = createSignal<string | null>(null);
  const [reportOpen, setReportOpen] = createSignal(false);
  /** Where the analysed range starts in the file, in frames. */
  const rangeStart = () => props.selection?.start ?? 0;
  async function loadFindings(key: string) {
    if (!findingsKind() && !runOnly()) return;
    try {
      const f = await api.resultFindings(key);
      setReport(f.report);
      // Marks of a new file (Relational Gesture Diffusion's gestures) aren't this file's.
      if (!applyLabel()) return;
      const rate = props.buffer?.sampleRate ?? 48000;
      props.showFindings(f.marks.map(([t, n]) => [rangeStart() + Math.round(t * rate), n]));
    } catch {
      setReport(null);
      props.showFindings(null);
    }
  }
  onCleanup(() => props.showFindings(null));
  async function addMarks() {
    const st = status();
    if (st.kind !== "ready" || !props.buffer) return;
    try {
      const [info] = await api.addResultMarkers(props.buffer.buffer, st.key, rangeStart());
      props.onMarkersAdded(info);
      props.showFindings(null);
    } catch (e) {
      await message(String(e), { title: applyLabel() ?? "Apply", kind: "error" });
    }
  }
  /** A paginated score (Pitch Contour Graphic Score): its page count; the thumbnail is page 1. */
  const pagesKind = () => !!(def() as unknown as { praat_pages?: boolean } | null)?.praat_pages;
  const [pageKey, setPageKey] = createSignal<{ key: string; count: number } | null>(null);
  async function loadPicture(key: string) {
    if (pagesKind()) {
      try {
        const count = await api.resultPageCount(key);
        setPageKey(count ? { key, count } : null);
        const bytes = count ? await api.resultPage(key, 0) : new ArrayBuffer(0);
        setPictureUrl(bytes.byteLength ? api.pngDataUrl(bytes) : null);
      } catch {
        setPictureUrl(null);
      }
      return;
    }
    try {
      const bytes = await api.resultPicture(key);
      setPictureUrl(bytes.byteLength ? api.pngDataUrl(bytes) : null);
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
  const curveOf = (i: number) => (def()?.params[i] as unknown as { praat_drawn_curve?: Curve | null })?.praat_drawn_curve ?? null;
  /** A lane's value range: ± its range parameter's value, else the param's own bounds. */
  const laneRange = (i: number): [number, number] => {
    const c = curveOf(i);
    const p = def()!.params[i] as unknown as { min: number; max: number };
    // The trajectory's range follows the representation (channels, or degrees).
    if (trajKind() && c?.lane === "Position (channel)") {
      const t = traj();
      return t.amb ? [-180, 180] : [1, t.ring ? t.n + 1 : t.n];
    }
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

  // ---- Spatial Trajectory Painter (decided 2026-12-10) ----
  /** A drawing with curves to draw (UPIC, Trajectory…), not one that only skips a Demo session. */
  const drawnCurves = () => !!drawing() && !!def()?.params.some((p) => (p as unknown as { praat_drawn_curve?: unknown }).praat_drawn_curve);
  const trajKind = () => (drawing() as { kind?: string | null } | null)?.kind === "trajectory";
  /** The representation its form fields choose. */
  const traj = () => {
    const amb = fieldNumber("representation", 0) === 1;
    const chOpt = fieldIndex("channels") >= 0 ? (def()!.params[fieldIndex("channels")] as unknown as { options: string[] }).options : ["8"];
    const n = Number(chOpt[fieldNumber("channels", 2)] ?? 8);
    const ring = fieldNumber("topology", 0) === 1;
    const order = fieldNumber("order", 0) + 1;
    return { amb, n, ring, channels: amb ? (order + 1) * (order + 1) : n };
  };
  /** The script's stereo monitor gains per output channel (its `monitorMix`). */
  const monitorGains = (): [number, number][] | null => {
    if (!trajKind()) return null;
    const t = traj();
    return Array.from({ length: t.channels }, (_, i): [number, number] => {
      const c = i + 1;
      if (t.amb) return c === 1 ? [0.5, 0.5] : c === 2 ? [0.5, -0.5] : [0, 0];
      if (t.ring) {
        const a = ((c - 1) / t.n) * 2 * Math.PI;
        return [0.5 * (1 - Math.sin(a)), 0.5 * (1 + Math.sin(a))];
      }
      const x = t.n > 1 ? (c - 1) / (t.n - 1) : 0.5;
      return [Math.cos((x * Math.PI) / 2), Math.sin((x * Math.PI) / 2)];
    });
  };
  /** Fields that don't apply to the chosen representation, and the Elevation row (it is drawn
   * in the Trajectory editor). */
  const trajHidden = (p: ParamDef) => {
    if (!trajKind()) return false;
    const f = (drawing() as { fields?: Record<string, string> }).fields ?? {};
    const amb = traj().amb;
    if (p.name === f.channels || p.name === f.topology) return amb;
    if (p.name === f.order) return !amb;
    return (p as unknown as { praat_drawn_curve?: { lane?: string } }).praat_drawn_curve?.lane === "Elevation (°)";
  };
  // An untouched path follows the representation: still at the front (decided 2026-12-10).
  createEffect(
    on(
      () => (trajKind() ? traj().amb : null),
      (amb, prev) => {
        if (amb === null || prev === undefined || prev === null || amb === prev) return;
        const i = def()!.params.findIndex((p) => (p as unknown as { praat_drawn_curve?: unknown }).praat_drawn_curve);
        const pts = (values[i] as { Breakpoints?: [number, number][] })?.Breakpoints ?? [];
        const still = pts.every(([, v]) => v === (prev ? 0 : 1));
        const v = amb ? 0 : 1;
        if (still) setValue(i, { Breakpoints: [[0, v], [Math.max(0.001, props.duration), v]] });
      },
    ),
  );

  async function openLanes() {
    const d = def();
    const dr = drawing();
    if (!d || !dr) return;
    if (trajKind()) return openTrajectory();
    const idx = d.params.map((_, i) => i).filter((i) => curveOf(i));
    const before = snapshot(idx);
    const put = (lanes: [number, number][][]) => idx.forEach((i, k) => setValue(i, { Breakpoints: lanes[k] }));
    const r = await props.editLanes({
      render: rendering(put),
      title: dr.title,
      // A drawing with its own duration field draws over that, on its own axis.
      duration: Math.max(0.001, fieldIndex("duration") >= 0 ? fieldNumber("duration", props.duration) : props.duration),
      ownAxis: fieldIndex("duration") >= 0,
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
          log: !!c.log,
        };
      }),
    });
    if (r) put(r);
    else restore(before);
  }

  /** The Trajectory editor: lane 1 relabelled and ranged by the representation, Elevation for
   * ambisonic only, and the top-view map. */
  async function openTrajectory() {
    const d = def()!;
    const idx = d.params.map((_, i) => i).filter((i) => curveOf(i));
    const [posI, elI] = idx;
    const t = traj();
    const pts = (i: number) => ((values[i] as { Breakpoints?: [number, number][] })?.Breakpoints ?? []).map(([a, b]) => [a, b] as [number, number]);
    const before = snapshot(idx);
    const lanes = [
      t.amb
        ? { label: "Azimuth (°)", min: -180, max: 180, points: pts(posI), optional: false, snapZero: 2, marks: [[180, "Back"], [90, "Left"], [0, "Front"], [-90, "Right"], [-180, "Back"]] as [number, string][], wrap: true }
        : {
            label: "Position (channel)",
            min: 1,
            max: t.ring ? t.n + 1 : t.n,
            points: pts(posI).map(([a, v]) => [a, Math.min(t.ring ? t.n + 1 : t.n, Math.max(1, v))] as [number, number]),
            optional: false,
            snapZero: 0,
            marks: Array.from({ length: t.ring ? t.n + 1 : t.n }, (_, c) => [c + 1, String(c >= t.n ? 1 : c + 1)] as [number, string]),
            wrap: t.ring,
          },
      ...(t.amb ? [{ label: "Elevation (°)", min: -90, max: 90, points: pts(elI), optional: true, snapZero: 2, marks: [] as [number, string][] }] : []),
    ];
    const put = (r: [number, number][][]) => {
      setValue(posI, { Breakpoints: r[0] });
      if (t.amb) setValue(elI, { Breakpoints: r[1] ?? [] });
    };
    const r = await props.editLanes({
      render: rendering(put),
      title: drawing()!.title,
      duration: Math.max(0.001, props.duration),
      lanes,
      map: t.amb ? { kind: "azimuth" } : { kind: t.ring ? "ring" : "line", n: t.n },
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
  /** The panel's settings with every arc but `k` emptied (`k` keeps its number, so its voices). */
  function arcAlone(arcs: Arc[], k: number): ParamValue[] {
    const slots = arcSlots();
    const vals = JSON.parse(JSON.stringify(values)) as ParamValue[];
    arcs.forEach((a, j) => {
      const sl = slots[j + 1];
      if (!sl) return;
      if (sl.pitch !== undefined) vals[sl.pitch] = { Breakpoints: j === k ? a.pitch : [] } as ParamValue;
      if (sl.waveform !== undefined) vals[sl.waveform] = { Breakpoints: a.waveform } as ParamValue;
      if (sl.envelope !== undefined) vals[sl.envelope] = { Breakpoints: a.envelope } as ParamValue;
      if (sl.realization !== undefined) vals[sl.realization] = { Choice: a.realization } as ParamValue;
    });
    return vals;
  }
  /** Keep individual arcs (decided 2026-12-08): after Apply, each arc opens as its own file. */
  const [keepArcs, setKeepArcs] = createSignal(false);
  /** Play arc: the panel's settings with every other arc emptied, rendered and played. */
  async function playArcAlone(arcs: Arc[], k: number) {
    const d = def();
    if (!d) return;
    const vals = arcAlone(arcs, k);
    await props.stopEditorPlayback();
    await stopPreview();
    // Listening before the job starts: a cached render can end before its id comes back.
    let job: number | null = null;
    const early: api.EngineEvent[] = [];
    let finish: () => void = () => {};
    const ended = new Promise<void>((done) => (finish = done));
    const handle = (ev: api.EngineEvent) => {
      if (!("job" in ev) || ev.job !== job) return;
      if (ev.kind === "jobFinished") {
        const r = ev.delivered.find((x) => x.kind === "preview");
        if (r && r.kind === "preview" && r.key) void api.playResult(r.key, 0);
      } else if (ev.kind !== "jobFailed" && ev.kind !== "jobCancelled" && ev.kind !== "jobRefused") return;
      finish();
    };
    const un = subscribe((ev) => (job === null ? early.push(ev) : handle(ev)));
    try {
      job = await api.applyProcess({ ...args(true), values: vals });
      early.forEach(handle);
      await ended;
    } catch {
      // Refused before it started: nothing to play.
    } finally {
      un();
    }
  }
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
      playArc: (arcs, k) => playArcAlone(arcs, k),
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

  // A lanes drawing with its own duration field: its curves keep their shape when the duration
  // changes (Corpus Concatenative Codec's Draw duration s, 2026-12-12).
  let lastOwnDuration = 0;
  createEffect(
    on(
      () => (!arcsKind() && fieldIndex("duration") >= 0 ? fieldNumber("duration", 0) : null),
      (dur) => {
        if (dur === null) return;
        const k = lastOwnDuration > 0 && dur > 0 ? dur / lastOwnDuration : 1;
        lastOwnDuration = dur;
        if (k === 1) return;
        def()?.params.forEach((_, i) => {
          if (!curveOf(i)) return;
          const pts = (values[i] as { Breakpoints?: [number, number][] })?.Breakpoints ?? [];
          if (pts.length) setValues(i, reconcile({ Breakpoints: pts.map(([t, v]) => [t * k, v] as [number, number]) }));
        });
      },
    ),
  );

  /** A process this panel can't run yet (formant data comes with the node window). */
  const builtin = () => summary()?.backend === "builtin";
  const wholeFile = () => WHOLE_FILE.has(props.processKey);
  async function run(preview: boolean) {
    const d = def();
    if (!d) return;
    // Built-ins: Apply is an undoable edit in the core (or a new file); whole-file ones have no
    // preview (decided 2026-12-09).
    if (builtin()) {
      if (preview && wholeFile()) return;
      if (!preview) {
        if (!props.buffer) return;
        await props.stopEditorPlayback();
        try {
          props.onBuiltinApplied(await api.applyBuiltin(props.buffer.buffer, props.processKey, JSON.parse(JSON.stringify(values)) as ParamValue[], !wholeFile() && (newBuffer() || forcedNew())));
          void markUsed(props.processKey);
        } catch (e) {
          await message(String(e), { title: "Can't apply", kind: "error" });
        }
        return;
      }
    }
    if (readsAudio() && !props.buffer) return;
    if (blocked() || openKind()) return;
    if (preview && detecting() > 0) return; // waits for the pitch track
    // Kept arcs (UPIC): their files open after the main result, which then becomes the active
    // file again (decided 2026-12-10). Listening from the start: a job can end before its id
    // comes back.
    const keeping = !preview && arcsKind() && keepArcs();
    let mainJob: number | null = null;
    let mainFile: number | null = null;
    const arcJobs = new Set<number>();
    const ended = new Set<number>();
    let submitted = false;
    const early: api.EngineEvent[] = [];
    const settle = () => {
      if (!submitted || mainJob === null || !ended.has(mainJob) || [...arcJobs].some((j) => !ended.has(j))) return;
      unKeep?.();
      // After the editor's own "a file opened" switches, which run asynchronously.
      const file = mainFile;
      if (file !== null) setTimeout(() => props.focusFile(file), 500);
    };
    const onKeepEvent = (ev: api.EngineEvent) => {
      if (!("job" in ev)) return;
      if (ev.job !== mainJob && !arcJobs.has(ev.job)) return;
      if (ev.kind === "jobFinished" && ev.job === mainJob) {
        const nb = ev.delivered.find((x) => x.kind === "newBuffers");
        if (nb && nb.kind === "newBuffers") mainFile = nb.buffers[0] ?? null;
      }
      if (["jobFinished", "jobFailed", "jobCancelled", "jobRefused"].includes(ev.kind)) {
        ended.add(ev.job);
        settle();
      }
    };
    const unKeep = keeping ? subscribe((ev) => (submitted ? onKeepEvent(ev) : early.push(ev))) : undefined;
    try {
      if (preview && previewJob !== null) void api.cancelJob(previewJob);
      const job = await api.applyProcess(args(preview));
      mainJob = job;
      if (preview && disposed) {
        // The panel closed while the job was being started.
        void api.cancelJob(job);
        return;
      }
      // Note the job before tracking it: `track` replays an end that already arrived.
      if (preview) {
        previewJob = job;
        runOnlyValues = runOnly() ? JSON.stringify(values) : null;
        setStatus({ kind: "rendering" });
      } else {
        applyJobs.add(job);
        // The next Apply of a seed-0 process gives a new variation.
        variation = newVariation();
      }
      track(job, d.title, readsAudio() ? props.buffer?.name ?? "" : "", preview);
      // Each drawn arc as its own new file, "<result name> – arc N" (decided 2026-12-08).
      if (!preview && arcsKind() && keepArcs()) {
        const arcs = currentArcs();
        for (let k = 0; k < arcs.length; k++) {
          if (!arcs[k].pitch.length) continue;
          const name = `${d.title} \u2013 arc ${k + 1}`;
          const kj = await api.applyProcess({ ...args(false), values: arcAlone(arcs, k), newBuffer: true, resultName: name });
          arcJobs.add(kj);
          track(kj, name, "", false);
        }
        submitted = true;
        early.forEach(onKeepEvent);
        settle();
      }
    } catch (reason) {
      unKeep?.();
      if (preview) setStatus({ kind: "failed", reason: String(reason) });
    }
  }

  // Auto-preview: 0.4 s after the last change of anything that changes the result.
  let timer: ReturnType<typeof setTimeout> | undefined;
  createEffect(
    on(
      [() => JSON.stringify(values), detecting, pvoc, second, extras, photo, () => props.buffer?.generation, () => props.selection?.start, () => props.selection?.end, def, formantData, () => props.headTailCount, () => props.markers.join(",")],
      () => {
        if (!def()) return;
        clearTimeout(timer);
        // Run-only (Build mode): nothing runs until Apply; a result from another mode goes.
        if (runOnly()) {
          // A recorded take opening as the active file changes nothing it was made from: its
          // status and Report stay (Wave Gesture Path Performer, 2026-12-13).
          if (!readsAudio() && runOnlyValues === JSON.stringify(values)) return;
          if (previewJob !== null) void api.cancelJob(previewJob);
          previewJob = null;
          setStatus({ kind: "idle" });
          setReport(null);
          return;
        }
        // A seed at 0: each new preview is a new variation; Apply then reuses it (2026-12-15).
        variation = newVariation();
        timer = setTimeout(() => void run(true), PREVIEW_DELAY_MS);
      },
    ),
  );
  onCleanup(() => clearTimeout(timer));

  const unsub = subscribe((ev) => {
    if (ev.kind === "nodeProgress" && ev.job === previewJob) setLiveLine(ev.label);
    if ("job" in ev && ev.job === previewJob && ev.kind !== "nodeProgress" && ev.kind !== "nodeStarted") setLiveLine(null);
    if (ev.kind === "jobFinished" && ev.job === previewJob) {
      const d = ev.delivered.find((x) => x.kind === "preview");
      const key = d && d.kind === "preview" ? d.key : null;
      const ro = runOnly();
      if (key && ro?.opens) {
        // The take opens as a new file; Auto_play plays it once it is the active file.
        const t = ro.play_toggle ? def()?.params.findIndex((p) => p.name === ro.play_toggle) ?? -1 : -1;
        const play = t >= 0 && (values[t] as { Toggle?: boolean } | undefined)?.Toggle === true;
        void api.openResult(key, props.processKey).then(
          () => {
            void markUsed(props.processKey);
            if (play) setTimeout(() => props.playAfterApply(), 800);
          },
          (e) => setStatus({ kind: "failed", reason: String(e) }),
        );
      }
      if (key) {
        setStatus({ kind: "ready", key });
        void loadPicture(key);
        void loadFindings(key);
        // An editor's Render plays the result once it is ready (decided 2026-12-08); otherwise a
        // new render replaces what is looping, at the same position.
        if (playOnReady()) {
          setPlayOnReady(false);
          void playWet();
        } else if (playing() === "wet") void api.playResult(key, null, monitorGains());
      }
    } else if ("job" in ev && ev.job === previewJob && (ev.kind === "jobCancelled" || (ev.kind === "jobFailed" && ev.cancelled)) && runOnly()) {
      // Stopped (PlayMultichannel's Stop): back to idle, ready to play again.
      setStatus({ kind: "idle" });
    } else if (ev.kind === "jobFailed" && ev.job === previewJob && !ev.cancelled) {
      setPlayOnReady(false);
      setStatus({ kind: "failed", reason: ev.reason });
    } else if (ev.kind === "jobFinished" && applyJobs.has(ev.job)) {
      applyJobs.delete(ev.job);
      void markUsed(props.processKey);
      if (drawnCurves() && playAfter()) props.playAfterApply();
      // A main result opened with extra files (Gestural Interplay's voices) ends active, as
      // UPIC's does (decided 2026-12-11). After the editor's own switches, which run async.
      const nb = ev.delivered.find((x) => x.kind === "newBuffers");
      const withExtras = !!(def() as unknown as { praat_extra_label?: string | null } | null)?.praat_extra_label;
      if (withExtras && nb && nb.kind === "newBuffers" && nb.buffers.length > 1) {
        const main = nb.buffers[0];
        setTimeout(() => props.focusFile(main), 500);
      }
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
    await api.playResult(s.key, playing() === null ? 0 : null, monitorGains());
    setPlaying("wet");
  }

  async function stopPreview() {
    await api.stopResult();
    await props.stopEditorPlayback();
    setPlaying(null);
  }

  async function togglePreview() {
    if (!applyShown()) return; // analysis only: nothing of its own to play
    if (playing()) await stopPreview();
    else if (rec.taking()) return;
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

  const [collapsed, setCollapsed] = createSignal(false);

  const others = () => props.buffers.filter((b) => b.buffer !== props.buffer?.buffer);
  // Script playback is silenced (decided 2026-12-07): Praat's "Play…" toggles aren't shown,
  // and the engine runs them off.
  const isPlayToggle = (p: ParamDef) => summary()?.backend === "praat" && p.kind === "toggle" && p.name.toLowerCase().startsWith("play");

  return (
    <aside
      class="panel"
      classList={{ collapsed: collapsed() }}
      // Focusable, so a click anywhere in the panel gives it the keys: Space previews, as the
      // shortcuts line says, instead of playing the file (fixed 2026-12-15).
      tabIndex={-1}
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
                <EngineMark backend={summary()?.backend} />
                {summary()?.group && summary()!.group !== BACKEND_LABEL[summary()!.backend] ? ` · ${summary()!.group}` : ""}
              </div>
              <div class="panel-title">
                <h2 title={d().description}>{d().title}</h2>
                <HelpButton
                  def={d()}
                  keyLabel={props.helpKey}
                  params={() => visibleParams({ def: () => d(), values, inputCount, curveOf, hidden: (p: ParamDef, i: number) => i === presetParam() || isPlayToggle(p) || trajHidden(p) } as unknown as ParamListCtx)}
                />
                <button class="icon" aria-label={collapsed() ? "Expand" : "Collapse"} onClick={() => setCollapsed(!collapsed())}>
                  {collapsed() ? <ChevronRight size={16} /> : <ChevronDown size={16} />}
                </button>
                <button class="icon" aria-label="Close process panel" onClick={props.onClose}>
                  <X size={16} />
                </button>
              </div>
              {/* Hidden when there is nothing to keep in a preset (decided 2026-12-10). */}
              <Show when={hasSettings()}>
                <PresetRow
                  choices={{ factory: factory().map((f) => ({ option: f.option, name: f.name })), yours: userList().map((u) => u.name) }}
                  value={presetName()}
                  onChoose={choosePreset}
                  onSave={savePreset}
                  onRename={renamePreset}
                  onDelete={deletePreset}
                />
              </Show>
            </div>

            <Show when={nativeKind() === "stochastic_composer"}>
              <StochasticPanel buffer={props.buffer} onOpened={props.onOpened} />
            </Show>
            <div class="panel-sec panel-params" style={{ display: hasSettings() ? undefined : "none" }}>
              <Show when={builtin()}>
                <BuiltinParams processKey={props.processKey} values={values} setValue={setValue} buffer={props.buffer} selection={props.selection} />
              </Show>
              <Show when={!builtin()}>
              {/* The script's own line about the sound it gets (PlayMultichannel, 2026-12-13). */}
              <Show when={soundLine()}>{(t) => <div class="prm-note-line">{t()}</div>}</Show>
              <ParamList
                ctx={{
                  def: () => d(),
                  values,
                  defaults,
                  setValue,
                  duration: () => props.duration,
                  inputCount,
                  hidden: (p, i) => i === presetParam() || isPlayToggle(p) || trajHidden(p),
                  resetPage: presetMenus().length ? resetPage : undefined,
                  pitchError,
                  pitchSource: {
                    options: () => ownRows().filter((r) => r.kind === "curve").map((r) => ({ id: r.id, name: r.name })),
                    value: (i) => pitchPicks()[i] ?? "detected",
                    set: (i, v) => void pickPitch(i, v),
                  },
                  formantSource: {
                    options: (kind) => formantRows(kind).map((r) => ({ id: r.id, name: r.name })),
                    value: formantData,
                    set: setFormantPick,
                  },
                  curveOf,
                  laneRange,
                  currentArcs,
                  fieldNumber,
                  editors: {
                    editAutomation: props.editAutomation,
                    editMarkers: props.editMarkers,
                    editTable: props.editTable,
                    rendering,
                    openLanes: () => void openLanes(),
                    openArcs: () => void openArcs(),
                  },
                }}
              />
              </Show>
              {/* Only while a curve row is shown (Corpus Concatenative Codec's Draw mode). */}
              <Show when={drawnCurves() && d().params.some((p, i) => curveOf(i) && shownNow({ def: () => d(), values } as unknown as ParamListCtx, p))}>
                <label class="prm prm-check">
                  <input type="checkbox" checked={playAfter()} onChange={(e) => setPlayAfter(e.currentTarget.checked)} />
                  Play after Apply
                </label>
              </Show>
              <Show when={arcsKind()}>
                <label class="prm prm-check">
                  <input type="checkbox" checked={keepArcs()} onChange={(e) => setKeepArcs(e.currentTarget.checked)} />
                  Keep individual arcs
                </label>
              </Show>
            </div>

            <Show when={spectral()}>
              <div class="panel-sec">
                <div class="prm-group">Analysis</div>
                <div class="panel-row">
                  <div class="prm-inline">
                    FFT size
                    <ChoiceField label="FFT size" options={FFT_SIZES.map((n) => ({ value: String(n), label: String(n) }))} value={String(pvoc().points)} onChange={(x) => setPvoc({ ...pvoc(), points: +x })} />
                  </div>
                  <div class="prm-inline">
                    Overlap
                    <ChoiceField label="Overlap" options={OVERLAPS.map((n) => ({ value: String(n), label: String(n) }))} value={String(pvoc().overlap)} onChange={(x) => setPvoc({ ...pvoc(), overlap: +x })} />
                  </div>
                </div>
              </div>
            </Show>

            <Show when={secondShown()}>
              <div class="panel-sec">
                <div class="prm-group">Second input</div>
                <ChoiceField
                  label="Second input"
                  options={[{ value: "", label: "Choose a file…" }, ...props.buffers.map((b) => ({ value: String(b.buffer), label: b.name }))]}
                  value={second() === null ? "" : String(second())}
                  onChange={(x) => setSecond(x === "" ? null : +x)}
                />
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

            <Show when={openKind() && !nativeKind()}>
              <div class="panel-sec panel-apply">
                <button class="btn primary" onClick={() => void openInPraat()}>
                  Open in Praat
                </button>
              </div>
            </Show>
            <Show when={!(builtin() && wholeFile()) && !openKind()}>
            <div class="panel-sec">
              <Show when={marksShortfall()}>
                <div class="prm-note-line">{marksShortfall()}</div>
              </Show>
              <Show when={markerShortfall()}>
                <div class="prm-note-line">{markerShortfall()}</div>
              </Show>
              <For each={fieldNotes()}>{(n) => <div class="prm-note-line">{n}</div>}</For>
              <div class="preview-status" classList={{ failed: status().kind === "failed", ready: status().kind === "ready" }}>
                {blocked()
                  ? ""
                  : detecting() > 0
                  ? "Detecting pitch…"
                  : status().kind === "rendering"
                  ? (runOnly()?.running ?? "Rendering…") + (liveLine() ? `  ${liveLine()}` : "")
                  : status().kind === "ready"
                    ? runOnly()?.done ?? "● Preview ready"
                    : status().kind === "failed"
                      ? (status() as { reason: string }).reason
                      : readsAudio() && !props.buffer
                        ? "Open a file to preview"
                        : ""}
              </div>
              <Show when={picture()}>
                {(url) => (
                  <button
                    class="pic-thumb"
                    onClick={() => {
                      const pk = pageKey();
                      const stem = (props.buffer?.name ?? "score").replace(/\.[^.]+$/, "");
                      props.showPicture(url(), def()?.title ?? "", pk && pagesKind() ? { key: pk.key, count: pk.count, stem } : undefined);
                    }}
                  >
                    <img src={url()} alt={def()?.title ?? ""} />
                  </button>
                )}
              </Show>
              {/* Hidden in an analysis-only mode: it would play your own sound (decided 2026-12-11). */}
              <div class="panel-row" style={{ display: pagesKind() || !applyShown() || runOnly() ? "none" : undefined }}>
                <button class="btn grow" disabled={((status().kind !== "ready" || blocked()) && !playing()) || rec.taking()} onClick={() => void togglePreview()}>
                  {playing() ? <Square size={14} /> : <Play size={14} />}
                  {playing() ? " Stop preview" : " Play preview"}
                </button>
                <button class="btn" aria-pressed={playing() === "dry"} classList={{ on: playing() === "dry" }} disabled={!playing()} onClick={() => void toggleAB()}>
                  A/B
                </button>
              </div>
            </div>
            </Show>

            <Show when={sideFile()}>
              <div class="panel-sec">
                <button class="btn" disabled={status().kind !== "ready"} onClick={() => void saveSideFile()}>
                  Save MusicXML…
                </button>
              </div>
            </Show>
            <Show when={report()}>
              {(r) => (
                <div class="panel-sec">
                  <button class="page-head" aria-expanded={reportOpen()} onClick={() => setReportOpen(!reportOpen())}>
                    <span class="page-caret">{reportOpen() ? "▾" : "▸"}</span>
                    Report
                  </button>
                  <Show when={reportOpen()}>
                    <pre class="report-text">{r().trim()}</pre>
                  </Show>
                </div>
              )}
            </Show>
            {/* A score changes no audio: no Apply (decided 2026-12-10). */}
            <div class="panel-sec panel-apply" style={{ display: pagesKind() || openKind() || !applyShown() ? "none" : undefined }}>
              <Show when={!(builtin() && wholeFile()) && !applyLabel() && !runOnly()}>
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
              </Show>
              <button
                class="btn primary"
                disabled={!stoppable() && ((readsAudio() && !props.buffer) || blocked() || (!!applyLabel() && status().kind !== "ready") || (!!runOnly() && status().kind === "rendering"))}
                onClick={() => {
                  if (stoppable()) {
                    if (previewJob !== null) void api.cancelJob(previewJob);
                    return;
                  }
                  void (applyLabel() ? addMarksAndOpen() : runOnly() ? run(true) : run(false));
                }}
              >
                {stoppable() ? "Stop" : applyLabel() ?? runOnly()?.button ?? "Apply"}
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
  // An arcs drawing (UPIC) keeps its own time axis (Duration_s), not the selection's; so does
  // a curve on its drawing's own duration (Corpus Concatenative Codec's Draw curve).
  if ((p.praat_drawn_curve as { arc?: number; own_time?: boolean } | null)?.arc) return null;
  if ((p.praat_drawn_curve as { own_time?: boolean } | null)?.own_time) return null;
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

export { trimPageTitle } from "./ParamList";
