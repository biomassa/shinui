// Typed wrappers over the Tauri commands in src-tauri/src/lib.rs.
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

/** A buffer's session-wide ID (`BufferId` in shinui-core). Never reused after a close. */
export type BufferId = number;

export interface BufferInfo {
  buffer: BufferId;
  name: string;
  /** The file it came from or was saved to; null for a result not saved yet. */
  path: string | null;
  channels: number;
  sampleRate: number;
  bitsPerSample: number;
  frames: number;
  peaks: number[];
  dirty: boolean;
  generation: number;
  canUndo: boolean;
  canRedo: boolean;
  playbackAvailable: boolean;
  /** Each channel's number before any was removed (0-based). */
  originalChannels: number[];
  /** Opened streamed and read-only (over the memory limit). */
  streamed: boolean;
}

export interface Transport {
  playing: boolean;
  position: number;
}

export type DecisionReason =
  | { kind: "bufferChanged" }
  | { kind: "bufferClosed" }
  | { kind: "sampleRateDiffers"; result: number; buffer: number };

export type Delivery =
  | { kind: "spliced"; buffer: BufferId }
  | { kind: "newBuffers"; buffers: BufferId[] }
  | { kind: "file"; path: string }
  | { kind: "files"; paths: string[] }
  | { kind: "fileFailed"; path: string; message: string }
  | { kind: "pending"; pending: number }
  | { kind: "preview"; key: string | null }
  | { kind: "data"; item: number; parent: BufferId | null; opened: boolean };

export type EngineEvent =
  | { kind: "bufferOpened"; buffer: BufferId }
  | { kind: "bufferChanged"; buffer: BufferId; generation: number }
  | { kind: "jobQueued"; job: number; label: string; preview: boolean }
  | { kind: "nodeStarted"; job: number; node: number }
  | { kind: "nodeProgress"; job: number; node: number; label: string; fraction: number | null }
  | { kind: "nodeOverdue"; job: number; node: number; seconds: number }
  | { kind: "nodeDone"; job: number; node: number; fromCache: boolean; notices: string[]; hasPicture: boolean }
  | { kind: "jobFinished"; job: number; delivered: Delivery[] }
  | { kind: "jobFailed"; job: number; node: number; reason: string; details: string[]; cancelled: boolean; tooManyChannels?: boolean }
  | { kind: "jobCancelled"; job: number }
  | { kind: "needsDecision"; job: number; pending: number; buffer: BufferId; reason: DecisionReason }
  | { kind: "jobRefused"; job: number; reason: string };

export interface ProcessSummary {
  key: string;
  title: string;
  backend: "cdp" | "praat" | "airwindows" | "native" | "builtin";
  group: string | null;
  /** shinui's own heading ("By category"). */
  heading: string;
  shortDescription: string;
  input: string;
  output: string;
  newBuffer: boolean;
  combiner: boolean;
}

export interface ApplyArgs {
  buffer: BufferId | null;
  key: string;
  values: unknown[];
  newBuffer: boolean;
  extraBuffers: BufferId[];
  photo: string | null;
  pvocPoints: number | null;
  pvocOverlap: number | null;
  snapToZero: boolean;
  preview: boolean;
  jobLabel: string;
  undoLabel: string;
  /** Formant data for Formants / Oneform Put (a row in OPEN). */
  formantData?: number | null;
  /** The name of a result opened as a new file, when not the usual one. */
  resultName?: string | null;
  /** A seed-0 process's variation: the same for a preview and its Apply (2026-12-15). */
  variation?: number | null;
}

export const listProcesses = () => invoke<ProcessSummary[]>("list_processes");
export const processDef = (key: string) => invoke<unknown>("process_def", { key });
export const applyProcess = (args: ApplyArgs) => invoke<number>("apply_process", { args });
export const cancelJob = (job: number) => invoke<void>("cancel_job", { job });
export const decide = (pending: number, openAsNew: boolean) => invoke<BufferId | null>("decide", { pending, openAsNew });
/** `mix`: per-channel (left, right) gains for a stereo monitor of a multichannel result. */
export const openResult = (key: string, process: string) => invoke<BufferId[]>("open_result", { key, process });
export const playResult = (key: string, from: number | null, mix: [number, number][] | null = null) => invoke<void>("play_result", { key, from, mix });
export const resultPageCount = (key: string) => invoke<number>("result_page_count", { key });
export const resultPage = (key: string, index: number) => invoke<ArrayBuffer>("result_page", { key, index });
export const exportPages = (key: string, folder: string, stem: string) => invoke<number>("export_pages", { key, folder, stem });
export const resultFindings = (key: string) => invoke<{ marks: [number, string][]; report: string | null }>("result_findings", { key });
export const addResultMarkers = (buffer: BufferId, key: string, from: number) => invoke<[BufferInfo, number]>("add_result_markers", { buffer, key, from });
export const openInPraat = (key: string, values: ParamValue[], buffer: BufferId | null) => invoke<void>("open_in_praat", { key, values, buffer });
export const scalaBundled = () => invoke<[string, string][]>("scala_bundled");
export const filesExist = (paths: string[]) => invoke<boolean[]>("files_exist", { paths });
export const saveResultSideFile = (key: string, path: string) => invoke<void>("save_result_side_file", { key, path });
export const stopResult = () => invoke<void>("stop_result");
export const resultTransport = () => invoke<{ key: string | null; playing: boolean; position: number }>("result_transport");

/** File ▸ Open Recent: the files that exist now, most recent first. */
export const recentFiles = () => invoke<string[]>("recent_files");
export const clearRecentFiles = () => invoke<void>("clear_recent_files");
export const openFile = (path: string) => invoke<BufferInfo>("open_file", { path });
export const listBuffers = () => invoke<BufferInfo[]>("list_buffers");
export const bufferInfo = (buffer: BufferId) => invoke<BufferInfo>("buffer_info", { buffer });
export const closeBuffer = (buffer: BufferId) => invoke<void>("close_buffer", { buffer });
/** Saves to `path` (Save As) or the file's own path; `bits` 16, 24 or 32 (float), null = keep. */
// ---- Built-in processes (M1′ D) ----
export interface BuiltinApplied { info: BufferInfo; cursor: number; selection: [number, number] | null; opened: BufferInfo | null }
export const applyBuiltin = (buffer: BufferId, key: string, values: ParamValue[], newBuffer: boolean) =>
  invoke<BuiltinApplied>("apply_builtin", { buffer, key, values, newBuffer });
export interface BuiltinInfo {
  channels: number;
  originalChannels: number[];
  sampleRate: number;
  bits: number;
  measuredThreshold: number | null;
  /** Auto-trim: [silence seconds, of seconds, inner gaps]. */
  trim: [number, number, number] | null;
  empty: number | null;
}
export const builtinInfo = (buffer: BufferId, key: string, values: ParamValue[], method: number | null) =>
  invoke<BuiltinInfo>("builtin_info", { buffer, key, values, method });
// ---- Edit (M1′ C) ----
export interface ClipboardInfo { sampleRate: number; channels: number; frames: number }
/** A routed paste: per channel of the file, a clipboard channel, the sum of all, or silence. */
export type PasteSource = { clip: number } | "all" | "silence";
export const clipboardInfo = () => invoke<ClipboardInfo | null>("clipboard_info");
export const editCopy = (buffer: BufferId) => invoke<void>("edit_copy", { buffer });
/** Cut (`cut` true) or Delete the selection. */
export const editRemove = (buffer: BufferId, cut: boolean) => invoke<BufferInfo>("edit_remove", { buffer, cut });
export const editPaste = (buffer: BufferId, resample: boolean, routing: PasteSource[] | null) => invoke<BufferInfo>("edit_paste", { buffer, resample, routing });
/** A new file from the selection (or all): every channel (`channel` null) or one. */
export const newFileFrom = (buffer: BufferId, channel: number | null) => invoke<BufferInfo>("new_file_from", { buffer, channel });
/** A range with its edges moved to the nearest zero crossings. */
export const snapRange = (buffer: BufferId, start: number, end: number) => invoke<[number, number]>("snap_range", { buffer, start, end });
// ---- Markers (M1′ E) ----
export interface Marker { position: number; label: string }
export const markers = (buffer: BufferId) => invoke<Marker[]>("markers", { buffer });
/** One undoable marker edit: "insert" | "delete" | "rename" | "move". */
/** Head/tail marks, in order: even index Head, odd Tail (M1′ F). */
export const headTailMarks = (buffer: BufferId) => invoke<number[]>("head_tail_marks", { buffer });
export const headTailEdit = (buffer: BufferId, op: "insert" | "delete" | "move" | "clear", position: number, to: number | null = null) =>
  invoke<BufferInfo>("head_tail_edit", { buffer, op, position, to });
export const markerEdit = (buffer: BufferId, op: "insert" | "delete" | "rename" | "move", position: number, label: string | null = null, to: number | null = null) =>
  invoke<BufferInfo>("marker_edit", { buffer, op, position, label, to });
export const markersAtTransients = (buffer: BufferId, thresholdDb: number) => invoke<[BufferInfo, number]>("markers_at_transients", { buffer, thresholdDb });
export const risingEdge = (buffer: BufferId, from: number, forward: boolean, thresholdDb: number) => invoke<number | null>("rising_edge", { buffer, from, forward, thresholdDb });
// ---- Export (M1′ B) ----
export interface ExportPlan { files: string[]; existing: number }
export const exportBlocker = (buffer: BufferId, bitrate: number | null) => invoke<string | null>("export_blocker", { buffer, bitrate });
export const exportFile = (buffer: BufferId, path: string, bits: number | null, bitrate: number | null) => invoke<void>("export_file", { buffer, path, bits, bitrate });
export const exportRegionsPlan = (buffer: BufferId, folder: string, subfolder: string, base: string) => invoke<ExportPlan>("export_regions_plan", { buffer, folder, subfolder, base });
export const exportRegions = (
  buffer: BufferId,
  folder: string,
  subfolder: string,
  base: string,
  bits: number,
  dither: boolean,
  o: { limitMs: number | null; normalizeDb: number | null; fadeInMs: number | null; fadeOutMs: number | null },
) => invoke<number>("export_regions", { buffer, folder, subfolder, base, bits, dither, ...o });
export const exportChannelsStart = (buffer: BufferId) => invoke<{ modes: string[]; originalChannels: number[]; stem: string }>("export_channels_start", { buffer });
export const exportChannelsPlan = (buffer: BufferId, folder: string, subfolder: string, modes: string[]) => invoke<ExportPlan>("export_channels_plan", { buffer, folder, subfolder, modes });
export const exportChannels = (buffer: BufferId, folder: string, subfolder: string, modes: string[]) => invoke<number>("export_channels", { buffer, folder, subfolder, modes });
export interface DirEntry {
  name: string;
  path: string;
  dir: boolean;
  info: { sampleRate: number; bitsPerSample: number; channels: number; frames: number } | null;
}
export interface DirListing { path: string; parent: string | null; entries: DirEntry[] }
export const listDir = (path: string | null) => invoke<DirListing>("list_dir", { path });
/** A folder under the app's Praat state folder, made if missing (a picker row's `pick_dir`). */
export const praatPickDir = (rel: string) => invoke<string>("praat_pick_dir", { rel });
export const praatAudioDevices = (helper: string) => invoke<{ key: string; label: string }[]>("praat_audio_devices", { helper });
export const renamePath = (path: string, name: string) => invoke<string>("rename_path", { path, name });
export const renameBuffer = (buffer: BufferId, name: string) => invoke<BufferInfo>("rename_buffer", { buffer, name });
export const trashPath = (path: string) => invoke<void>("trash_path", { path });
export const revealPath = (path: string) => invoke<void>("reveal_path", { path });
export const reloadBuffer = (buffer: BufferId) => invoke<BufferInfo>("reload_buffer", { buffer });
export const auditionPlay = (path: string) => invoke<void>("audition_play", { path });
export const auditionStop = () => invoke<void>("audition_stop");
// Stochastic Composer, native (decided 2026-12-11).
export interface ScItem { name: string; seconds: number }
export interface ScState { folder: string; count: number; skipped: [string, string][]; against: boolean; candidate: ScItem | null; accepted: ScItem[]; total_seconds: number }
export const scState = () => invoke<ScState | null>("sc_state");
export const scStart = (folder: string, seed: number, gapMs: number, fadeMs: number, against: BufferId | null) => invoke<ScState>("sc_start", { folder, seed, gapMs, fadeMs, against });
export const scStep = (action: "accept" | "reject" | "undo") => invoke<ScState>("sc_step", { action });
export const scSettings = (gapMs: number, fadeMs: number) => invoke<ScState | null>("sc_settings", { gapMs, fadeMs });
export const scAudition = (kind: string) => invoke<void>("sc_audition", { kind });
export const scFinish = (name: string) => invoke<BufferInfo>("sc_finish", { name });
export const scClear = () => invoke<void>("sc_clear");
export const cancelStream = (buffer: BufferId) => invoke<void>("cancel_stream", { buffer });
export const saveBuffer = (buffer: BufferId, path: string | null, bits: number | null, dither: boolean) =>
  invoke<BufferInfo>("save_buffer", { buffer, path, bits, dither });
export const undo = (buffer: BufferId) => invoke<BufferInfo>("undo", { buffer });
export const redo = (buffer: BufferId) => invoke<BufferInfo>("redo", { buffer });
export const setSelection = (buffer: BufferId, cursor: number, start: number | null, end: number | null) =>
  invoke<void>("set_selection", { buffer, cursor, start, end });

/** Min/max pairs, one per column: [min0, max0, min1, max1, ...]. NaN past the end of the file. */
export async function peaks(buffer: BufferId, channel: number, start: number, framesPerColumn: number, columns: number) {
  const buf = await invoke<ArrayBuffer>("peaks", { buffer, channel, start, framesPerColumn, columns });
  return new Float32Array(buf);
}

export async function samples(buffer: BufferId, channel: number, start: number, count: number) {
  const buf = await invoke<ArrayBuffer>("samples", { buffer, channel, start, count });
  return new Float32Array(buf);
}

export const play = (buffer: BufferId, from: number, end: number | null, looped: [number, number] | null = null) =>
  invoke<void>("play", { buffer, from, end, looped });
export const halt = (buffer: BufferId) => invoke<void>("halt", { buffer });
export const transport = (buffer: BufferId) => invoke<Transport>("transport", { buffer });

export const onEngineEvent = (handler: (e: EngineEvent) => void): Promise<UnlistenFn> =>
  listen<EngineEvent>("engine", (ev) => handler(ev.payload));

export const invokeGroups = () => invoke<{ backend: string; groups: string[] }[]>("process_groups");
export const processHeadings = () => invoke<string[]>("process_headings");
export const favourites = () => invoke<string[]>("favourites");
export const setFavourite = (key: string, on: boolean) => invoke<void>("set_favourite", { key, on });
export const recentProcesses = () => invoke<string[]>("recent_processes");
export const recordRecent = (key: string) => invoke<void>("record_recent", { key });
/** The PNG a cached result drew (empty when none). */
export const resultPicture = (key: string) => invoke<ArrayBuffer>("result_picture", { key });
/** The selection's pitch track for a pitch-track curve: (seconds, Hz) pairs. */
export const detectPitch = (key: string, buffer: BufferId, min: number, max: number) =>
  invoke<[number, number][]>("detect_pitch", { key, buffer, min, max });
export const processForm = (key: string, buffer: BufferId | null) =>
  invoke<{ def: ProcessDef; values: ParamValue[] } | null>("process_form", { key, buffer });

// The catalog's shapes, as serde serializes them (shinui-core model/cdp/def.rs).
export type ParamValue =
  | { Number: number }
  | { Toggle: boolean }
  | { Choice: number }
  | { Text: string }
  | { FilePath: string }
  | { Breakpoints: [number, number][] }
  | { List: number[] }
  | Record<string, unknown>;

/** A parameter. serde flattens its kind into it: `kind` is the tag ("number", "toggle", "choice",
 * "text", "file_path", "folder_path", …) and the kind's own fields (min, max, default, options…)
 * sit beside it. */
export interface ParamDef {
  name: string;
  description: string;
  automatable: boolean;
  kind: string;
  [field: string]: unknown;
}

export interface ProcessDef {
  key: string;
  title: string;
  category: string;
  subcategory: string;
  short_description: string;
  description: string;
  input: string;
  output: string;
  interactive: boolean;
  params: ParamDef[];
  param_notes: { before: number; text: string }[];
  script_presets: { option: number; params: number[]; values: number[] }[];
  preset_custom_option: number;
  preset_param: number | null;
}

/** `duration`: the length (s) the times were saved over; absent in older presets. */
export interface UserPreset { name: string; values: ParamValue[]; duration?: number | null }
export const userPresets = (key: string) => invoke<UserPreset[]>("user_presets", { key });
export const saveUserPreset = (key: string, preset: UserPreset) => invoke<void>("save_user_preset", { key, preset });
export const deleteUserPreset = (key: string, name: string) => invoke<void>("delete_user_preset", { key, name });
export const renameUserPreset = (key: string, from: string, to: string) => invoke<void>("rename_user_preset", { key, from, to });
/** A stored preset's values as node `key` holds them (times as fractions of the input). */
export const presetToNode = (key: string, values: ParamValue[], duration: number | null, input: number | null) =>
  invoke<ParamValue[]>("preset_to_node", { key, values, duration, input });
/** A node's values in the stored form, over `duration` seconds; `bank` holds its curves. */
export const presetFromNode = (values: ParamValue[], bank: { envelopes: { name: string; points: [number, number][] }[] }, duration: number) =>
  invoke<ParamValue[]>("preset_from_node", { values, bank, duration });
export const resultSeconds = (key: string) => invoke<number | null>("result_seconds", { key });
export const listPatchPresets = () => invoke<string[]>("list_patch_presets");
export const readPatchPreset = (name: string) => invoke<string>("read_patch_preset", { name });
export const writePatchPreset = (name: string, contents: string) => invoke<void>("write_patch_preset", { name, contents });
export const renamePatchPreset = (from: string, to: string) => invoke<void>("rename_patch_preset", { from, to });
export const deletePatchPreset = (name: string) => invoke<void>("delete_patch_preset", { name });

// ---- pitch curves and formant data (M1′ L) ----
export type DataId = number;
export interface DataInfo {
  id: DataId;
  parent: BufferId | null;
  name: string;
  kind: "curve" | "formants" | "snapshot";
  startSecs: number;
  lenSecs: number;
  dirty: boolean;
  path: string | null;
  canTransform: boolean;
  canUndo: boolean;
  canRedo: boolean;
  generation: number;
}
export interface FormantViewData { windows: number; bins: number; db: number[]; lenSecs: number }
export const dataList = () => invoke<DataInfo[]>("data_list");
export const dataExtract = (buffer: BufferId, what: "pitch" | "formants", bands: "pitch" | "frequency" | null, count: number | null, label: string) =>
  invoke<number>("data_extract", { buffer, what, bands, count, label });
export const dataFreezeSnapshot = (buffer: BufferId, secs: number, label: string) => invoke<number>("data_freeze_snapshot", { buffer, secs, label });
export const curvePoints = (id: DataId) => invoke<[number, number][]>("curve_points", { id });
export const curveEdit = (id: DataId, points: [number, number][], label: string) => invoke<DataInfo>("curve_edit", { id, points, label });
export const curveUndo = (id: DataId, redo: boolean) => invoke<DataInfo>("curve_undo", { id, redo });
export const curveTransforms = () => invoke<{ key: string; title: string }[]>("curve_transforms");
export const curveTransform = (id: DataId, key: string, values: ParamValue[], apply: boolean) =>
  invoke<[number, number][]>("curve_transform", { id, key, values, apply });
export const curveSave = (id: DataId, path: string) => invoke<DataInfo>("curve_save", { id, path });
export const curveLoad = (path: string, parent: BufferId | null) => invoke<DataInfo>("curve_load", { path, parent });
export const dataRename = (id: DataId, name: string) => invoke<DataInfo>("data_rename", { id, name });
export const dataClose = (id: DataId) => invoke<void>("data_close", { id });
export const formantView = (id: DataId) => invoke<FormantViewData>("formant_view", { id });

// ---- Recorder (M1′ N, decided 2026-12-10) ----
/** An input; `id` "" is the system default. */
export interface InputDevice { id: string; name: string; rate: number; channels: number }
export type MonoSource = "left" | "right" | "mix";
export type RecPhase = { kind: "armed" } | { kind: "countIn"; secondsLeft: number } | { kind: "recording" } | { kind: "paused" };
export interface RecStatus { phase: RecPhase; frames: number; rate: number; peaks: number[]; clipped: boolean[]; alive: boolean }
export type StopReason = "user" | "stopAfter" | "inputLost";
export type RecTarget = { kind: "new" } | { kind: "insert"; buffer: BufferId } | { kind: "replace"; buffer: BufferId };
export type RecEvent =
  | { kind: "delivered"; buffer: BufferId; newBuffer: boolean; start: number; end: number; reason: StopReason; seconds: number }
  | { kind: "decision"; bufferName: string; closed: boolean; reason: StopReason; seconds: number }
  | { kind: "failed"; message: string }
  | { kind: "inputLost" };
export const recorderInputs = () => invoke<InputDevice[]>("recorder_inputs");
export const recorderArm = (device: string, rate: number, channels: number, monoSource: MonoSource, monitor: boolean) =>
  invoke<{ rate: number; inputChannels: number }>("recorder_arm", { device, rate, channels, monoSource, monitor });
export const recorderDisarm = () => invoke<void>("recorder_disarm");
/** Starts a take; returns the take's name or the target buffer's. `stopAfter` in seconds. */
export const recorderStart = (target: RecTarget, countIn: number, stopAfter: number | null) => invoke<string>("recorder_start", { target, countIn, stopAfter });
export const recorderControl = (action: "pause" | "resume" | "stop" | "discard" | "marker" | "monitor", on?: boolean) => invoke<void>("recorder_control", { action, on: on ?? null });
export const recorderStatus = () => invoke<RecStatus | null>("recorder_status");
export const recorderDecide = (keep: boolean) => invoke<BufferInfo | null>("recorder_decide", { keep });
export const recorderLeftovers = () => invoke<{ path: string; seconds: number }[]>("recorder_leftovers");
export const recorderRecover = (path: string, open: boolean) => invoke<BufferInfo | null>("recorder_recover", { path, open });
export const onRecorder = (f: (e: RecEvent) => void): Promise<UnlistenFn> => listen<RecEvent>("recorder", (e) => f(e.payload));

/** PNG bytes as a `data:` URL. `blob:` URLs don't load in this webview (WebKitGTK under
 *  `tauri://`, found 2026-12-17: every picture showed its alt text), `data:` ones do. */
export function pngDataUrl(bytes: ArrayBuffer): string {
  const u = new Uint8Array(bytes);
  let bin = "";
  for (let i = 0; i < u.length; i += 0x8000) bin += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return "data:image/png;base64," + btoa(bin);
}
