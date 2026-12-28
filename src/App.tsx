import { createEffect, createMemo, createSignal, For, Match, on, onCleanup, onMount, Switch } from "solid-js";
import { Show } from "./Show";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { invoke } from "@tauri-apps/api/core";
import { homeDir } from "@tauri-apps/api/path";
import { WebviewWindow } from "@tauri-apps/api/webviewWindow";
import { emitTo, listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { message, open, save as saveDialog } from "./dialog";
import { FolderOpen, Pause, Play, Redo2, Repeat, Save, Square, Undo2, Workflow } from "lucide-solid";
import RecordPanel from "./RecordPanel";
import * as rec from "./recorder";
import * as api from "./api";
import type { BufferId, BufferInfo } from "./api";
import Files from "./Files";
import Browse from "./Browse";
import RowMenu from "./RowMenu";
import { createCurveEditor, CurveGraph, CurvePanel } from "./CurveEditor";
import { BandsPanel, FormantPicture } from "./Formants";
import Browser from "./Browser";
import Palette from "./Palette";
import { helpAvailable, toggleHelp } from "./HelpPanel";
import ProcessPanel, { type AutomationResult } from "./ProcessPanel";
import AutomationEditor, { type AutomationSpec } from "./AutomationEditor";
import MarkerEditor, { type MarkerSpec } from "./MarkerEditor";
import TableEditor, { type TableSpec } from "./TableEditor";
import PictureViewer, { type PicturePages } from "./PictureViewer";
import LanesEditor, { type LanesSpec } from "./LanesEditor";
import ArcsEditor, { type Arc, type ArcsSpec } from "./ArcsEditor";
import { loadProcesses } from "./processes";
import MenuBar from "./MenuBar";
import SettingsPanel from "./SettingsPanel";
import { ChannelsPanel, ExportPanel, RegionsPanel } from "./ExportPanels";
import ChoiceField from "./ChoiceField";
import { Cards, JobsButton } from "./Jobs";
import * as jobStore from "./jobStore";
import type { DynamicItem, Command, MenuDef } from "./commands";
import { matches, showKey } from "./commands";
import { getVersion } from "@tauri-apps/api/app";
import { hms, niceStep, rulerLabel } from "./format";
import { alpha, C, ROLE, startTheme, themeError, themeMenu, themeVersion } from "./theme";
import { checkAtStart, checkNow, newVersion, runUpdate, setCheckAtStart, startUpdates, updateMessage, updatesAvailable } from "./update";

const GUTTER = 60; // dB scale and "Ch n" width, px
const SCROLLBAR = 12; // vertical lane scrollbar width, px
const MIN_LANE_H = 96;
const MAX_PX_PER_SAMPLE = 64; // deepest zoom
const DRAG_THRESHOLD = 3; // px before a press becomes a selection drag
const LANE_PAD = 4; // px between a lane edge and full scale
const DB_MARKS: [number, string][] = [
  [0, "0dB"], [-3, "-3"], [-6, "-6"], [-12, "-12"], [-18, "-18"], [-24, "-24"],
];

type PlayState = "stopped" | "playing" | "paused";
interface Sel { start: number; end: number }
/** What the editor remembers per buffer while another one is shown. */
interface ViewState { viewStart: number; fpp: number; cursor: number; selection: Sel | null; laneScroll: number }

/** The Process menu's built-ins and their groups ("|" is a separator line). */
const BUILTIN_MENU = [
  "builtin_reverse", "builtin_trim", "|",
  "builtin_normalize", "builtin_gain", "builtin_fade_in", "builtin_fade_out", "builtin_technical_fades", "|",
  "builtin_resample", "builtin_mix_to_mono", "builtin_mix_to_stereo", "builtin_remove_empty_channels", "|",
  "builtin_remove_dc", "builtin_high_pass", "builtin_auto_trim",
];
const BUILTIN_TITLE: Record<string, string> = {
  builtin_reverse: "Reverse", builtin_trim: "Trim", builtin_normalize: "Normalize", builtin_gain: "Gain",
  builtin_fade_in: "Fade In", builtin_fade_out: "Fade Out", builtin_technical_fades: "Technical Fades",
  builtin_resample: "Resample", builtin_mix_to_mono: "Mix to Mono", builtin_mix_to_stereo: "Mix Multichannel to Stereo",
  builtin_remove_empty_channels: "Remove Empty Channels", builtin_remove_dc: "Remove DC Offset",
  builtin_high_pass: "High-Pass Filter", builtin_auto_trim: "Auto-trim Silence",
};
/** tui-wave's keys where they're free here (decided 2026-12-09). */
/** Head/tail marks (M1′ F): orange, apart from the peach markers. */

const BUILTIN_KEYS: Record<string, string> = {
  builtin_reverse: "Ctrl+R", builtin_normalize: "Ctrl+N", builtin_gain: "Ctrl+G", builtin_trim: "Ctrl+T", builtin_mix_to_mono: "Ctrl+M",
};

export default function App() {
  // Nonzero while the process panel opens results behind the active file (`holdFocus`).
  let holdFocus = 0;
  const [buffers, setBuffers] = createSignal<BufferInfo[]>([]);
  // The node window lists the open files too: tell it whenever they change (opened, closed,
  // renamed, saved), or a file opened after it opened never reaches it (fixed 2026-12-15).
  createEffect(on(buffers, () => void emitTo("nodes", "editor-buffers").catch(() => undefined), { defer: true }));
  const [active, setActive] = createSignal<BufferId | null>(null);
  const file = createMemo(() => buffers().find((b) => b.buffer === active()) ?? null);
  const views = new Map<BufferId, ViewState>();
  const [sidebar, setSidebar] = createSignal(true);
  const [sidebarTab, setSidebarTab] = createSignal<"files" | "browse" | "processes">("files");
  const [selectedProcess, setSelectedProcess] = createSignal<string | null>(null);
  // ---- pitch curves and formant data (M1′ L, decided 2026-12-10) ----
  const [dataRows, setDataRows] = createSignal<api.DataInfo[]>([]);
  /** The curve or formant row being looked at (its editor or picture over the waveform). */
  const [selectedData, setSelectedData] = createSignal<api.DataId | null>(null);
  /** The band-count panel of Extract Formants, open with its unit. */
  const [bandsPanel, setBandsPanel] = createSignal<"pitch" | "frequency" | null>(null);
  const refreshData = async () => {
    setDataRows(await api.dataList());
  };
  const selectedRow = () => dataRows().find((d) => d.id === selectedData()) ?? null;
  const curveEd = createCurveEditor(() => (selectedRow()?.kind === "curve" ? selectedRow() : null), refreshData);
  const [paletteOpen, setPaletteOpen] = createSignal(false);
  // The editor drawn over the waveform: one at a time, a curve or markers.
  const [autoEdit, setAutoEdit] = createSignal<{ spec: AutomationSpec; done: (r: AutomationResult) => void } | null>(null);
  const [markerEdit, setMarkerEdit] = createSignal<{ spec: MarkerSpec; done: (r: [string | null, number][] | null) => void } | null>(null);
  const [tableEdit, setTableEdit] = createSignal<{ spec: TableSpec; done: (r: number[][] | null) => void } | null>(null);
  const [picture, setPicture] = createSignal<{ url: string; title: string; pages?: PicturePages } | null>(null);
  const [lanesEdit, setLanesEdit] = createSignal<{ spec: LanesSpec; done: (r: [number, number][][] | null) => void } | null>(null);
  const [arcsEdit, setArcsEdit] = createSignal<{ spec: ArcsSpec; done: (r: Arc[] | null) => void } | null>(null);
  /** Resolves with the six arcs, or null if cancelled. */
  const editArcs = (spec: ArcsSpec) =>
    new Promise<Arc[] | null>((resolve) => {
      closeOverlays();
      setArcsEdit({
        spec,
        done: (r) => {
          setArcsEdit(null);
          resolve(r);
        },
      });
    });
  /** Resolves with each lane's points, or null if cancelled. */
  const editLanes = (spec: LanesSpec) =>
    new Promise<[number, number][][] | null>((resolve) => {
      closeOverlays();
      setLanesEdit({
        spec,
        done: (r) => {
          setLanesEdit(null);
          resolve(r);
        },
      });
    });
  /** Only one editor is over the waveform at a time: opening one cancels the other. */
  const closeOverlays = () => {
    setPicture(null);
    lanesEdit()?.done(null);
    arcsEdit()?.done(null);
    autoEdit()?.done({ kind: "cancel" });
    markerEdit()?.done(null);
    tableEdit()?.done(null);
  };
  /** Resolves with the edited rows, or null if cancelled. */
  const editTable = (spec: TableSpec) =>
    new Promise<number[][] | null>((resolve) => {
      closeOverlays();
      setTableEdit({
        spec,
        done: (r) => {
          setTableEdit(null);
          resolve(r);
        },
      });
    });
  const editAutomation = (spec: AutomationSpec) =>
    new Promise<AutomationResult>((resolve) => {
      closeOverlays();
      setAutoEdit({
        spec,
        done: (r) => {
          setAutoEdit(null);
          resolve(r);
        },
      });
    });
  /** Resolves with the edited markers, or null if cancelled. */
  const editMarkers = (spec: MarkerSpec) =>
    new Promise<[string | null, number][] | null>((resolve) => {
      closeOverlays();
      setMarkerEdit({
        spec,
        done: (r) => {
          setMarkerEdit(null);
          resolve(r);
        },
      });
    });
  /** What a process will run on: the selection, or the whole file (frames). */
  const processRange = () => {
    const f = file();
    const sel = selection();
    return sel ? [sel.start, sel.end] : [0, f?.frames ?? 0];
  };
  void loadProcesses();
  const [viewStart, setViewStart] = createSignal(0); // frames, fractional
  const [fpp, setFpp] = createSignal(1); // frames per CSS pixel
  const [cursor, setCursor] = createSignal(0);
  // ---- view and playback options (M1′ G + H, decided 2026-12-09); toggles are remembered ----
  function remembered(key: string, initial: boolean) {
    const stored = localStorage.getItem(`shinui.${key}`);
    const [get, set] = createSignal(stored === null ? initial : stored === "1");
    return [get, (v: boolean) => { localStorage.setItem(`shinui.${key}`, v ? "1" : "0"); set(v); }] as const;
  }
  const [showRuler, setShowRuler] = remembered("timeRuler", true);
  // The shortcuts panel above the status bar (decided 2026-12-15): on at first; on/off and
  // expanded are remembered.
  const [shortcutsPanel, setShortcutsPanel] = remembered("shortcutsPanel", true);
  const [shortcutsFull, setShortcutsFull] = remembered("shortcutsFull", false);
  const [gradient, setGradient] = remembered("gradient", true);
  const [snap, setSnap] = remembered("snapZero", false);
  const [loop, setLoop] = remembered("loop", false);
  const [cursorFollows, setCursorFollows] = remembered("cursorFollows", false);
  const [viewFollows, setViewFollows] = remembered("viewFollows", true);
  /** Amplitude zoom (1 = full scale fills the lane); "Fit amplitude to peak" overrides it. */
  const [vZoom, setVZoom] = createSignal(1);
  const [fitAmp, setFitAmp] = createSignal(false);
  /** Where a key-extended selection's moving edge is (the other edge stays put). */
  let selHead: number | null = null;
  // ---- markers (M1′ E, decided 2026-12-09) ----
  const [markerList, setMarkerList] = createSignal<api.Marker[]>([]);
  const [markerTick, setMarkerTick] = createSignal(0);
  const [threshold, setThresholdRaw] = createSignal(Number(localStorage.getItem("shinui.transientDb") ?? 13) || 13);
  const setThreshold = (v: number) => {
    const x = Math.max(1, Math.min(24, Math.round(v)));
    localStorage.setItem("shinui.transientDb", String(x));
    setThresholdRaw(x);
  };
  /** "Transients <n> dB" in the status bar for a few seconds after + / − or T. */
  const [thresholdFlash, setThresholdFlash] = createSignal(false);
  let flashTimer: ReturnType<typeof setTimeout> | undefined;
  const flashThreshold = () => {
    setThresholdFlash(true);
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => setThresholdFlash(false), 3000);
  };
  /** A marker being dragged: its position while the mouse moves. */
  const [dragMarker, setDragMarker] = createSignal<{ from: number; at: number } | null>(null);
  const [renaming, setRenaming] = createSignal<number | null>(null);
  /** The frame under the mouse while it's over the waveform (null when it isn't). */
  let hoverFrame: number | null = null;
  const [flagMenu, setFlagMenu] = createSignal<{ position: number; x: number; y: number } | null>(null);
  const [selection, setSelection] = createSignal<Sel | null>(null);
  const [playState, setPlayState] = createSignal<PlayState>("stopped");
  const [playhead, setPlayhead] = createSignal<number | null>(null);
  const [follow, setFollow] = createSignal(true);
  const [laneScroll, setLaneScroll] = createSignal(0);
  const [area, setArea] = createSignal({ w: 0, h: 0 });
  const [overviewW, setOverviewW] = createSignal(0);

  // Playback range kept for Pause/resume: where a paused run should stop again.
  let runEnd: number | null = null;
  let startedAt = 0;

  let lanesBox!: HTMLDivElement;
  let waveCanvas!: HTMLCanvasElement;
  let overlayCanvas!: HTMLCanvasElement;
  let rulerCanvas!: HTMLCanvasElement;
  let overviewCanvas!: HTMLCanvasElement;
  let scrollbar!: HTMLDivElement;

  const dpr = () => window.devicePixelRatio || 1;
  const waveW = () => Math.max(1, area().w - GUTTER - SCROLLBAR);
  // ---- streamed files (M1′ J, decided 2026-12-10) ----
  /** Streamed files whose summary is still being read: how far (0–1). */
  const [loading, setLoading] = createSignal<Record<number, number>>({});
  /** Bumped when a streamed file's summary arrives, so the waveform redraws. */
  const [summaryTick, setSummaryTick] = createSignal(0);
  const streamed = () => !!file()?.streamed;
  const STREAM_NOTE = (label: string) => `${label.replace(/…$/, "")} doesn't work on a streamed file. Remove Empty Channels, then Save As or Export Channels to get a file you can edit.`;
  /** What works on a streamed file: tui-wave's allowlist (decided 2026-12-10). */
  const STREAM_OK = new Set([
    "open", "saveAs", "exportChannels", "settings", "close", "quit", "selectAll", "selectNone", "snapZero",
    "zoomIn", "zoomOut", "zoomSel", "fit", "sidebar", "ampIn", "ampOut", "fitAmp", "ruler", "gradient",
    "tallerLanes", "shorterLanes", "chUp", "chDown", "chPageUp", "chPageDown",
    "playStop", "pause", "goStart", "goEnd", "loop", "cursorFollows", "viewFollows",
    "curLeft", "curRight", "curLeftFine", "curRightFine", "pageBack", "pageFwd",
    "extLeft", "extRight", "extLeftFine", "extRightFine", "extStart", "extEnd", "extPageBack", "extPageFwd",
    "nextFile", "prevFile", "shortcuts", "help", "about", "checkUpdates", "nodeWindow", "b:builtin_remove_empty_channels",
    "undo", "redo", "mPrev", "mNext", "mExtPrev", "mExtNext", "mThrUp", "mThrDown",
  ]);

  /** What works while a curve or formant row is open over the waveform (M1′ L). */
  const DATA_VIEW_OK = new Set([
    ...[...STREAM_OK].filter((k) => !["b:builtin_remove_empty_channels", "undo", "redo", "mThrUp", "mThrDown", "browse"].includes(k)),
    "save", "saveAll", "exportFile", "exportRegions",
  ]);

  /** A lane height set with Taller / Shorter channels, per open file (decided 2026-12-10). */
  const [laneSet, setLaneSet] = createSignal<Record<number, number>>({});
  const laneH = () => {
    const f = file();
    if (!f) return MIN_LANE_H;
    return laneSet()[f.buffer] ?? Math.max(MIN_LANE_H, Math.floor(area().h / f.channels));
  };
  function laneHeightBy(factor: number) {
    const f = file();
    if (!f) return;
    const h = Math.max(24, Math.min(2000, Math.round(laneH() * factor)));
    // Keep the lane at the top of the view where it is.
    const topLane = laneScroll() / laneH();
    setLaneSet({ ...laneSet(), [f.buffer]: h });
    setLaneScroll(Math.max(0, Math.min(maxScroll(), topLane * h)));
  }
  /** Moves the channel window by `n` lanes. */
  function laneStep(n: number) {
    if (!file()) return;
    setLaneScroll(Math.max(0, Math.min(maxScroll(), (Math.round(laneScroll() / laneH()) + n) * laneH())));
  }
  const totalH = () => (file()?.channels ?? 0) * laneH();
  const maxScroll = () => Math.max(0, totalH() - area().h);
  const maxFpp = () => Math.max(1 / MAX_PX_PER_SAMPLE, (file()?.frames ?? 1) / waveW());

  function clampView(start: number, f: number) {
    const frames = file()?.frames ?? 0;
    const nf = Math.min(maxFpp(), Math.max(1 / MAX_PX_PER_SAMPLE, f));
    const visible = waveW() * nf;
    const ns = Math.max(0, Math.min(start, Math.max(0, frames - visible)));
    setFpp(nf);
    setViewStart(ns);
  }

  const frameAtX = (x: number) => {
    const frames = file()?.frames ?? 0;
    return Math.max(0, Math.min(frames, Math.round(viewStart() + x * fpp())));
  };
  const xOfFrame = (frame: number) => (frame - viewStart()) / fpp();

  // ---- opening ------------------------------------------------------------------------------

  async function openPath(path: string) {
    try {
      const info = await api.openFile(path);
      if (info.streamed) setLoading({ ...loading(), [info.buffer]: 0 });
      setBuffers((list) => [...list, info]);
      await switchTo(info.buffer);
    } catch (err) {
      const name = path.split(/[\\/]/).pop() ?? path;
      await message(`${name}: ${err}`, { title: "Can't open file", kind: "error" });
    }
  }

  // File ▸ Open Recent (decided 2026-12-28): read again each time a menu opens, so files that
  // came or went are right.
  const [recentFiles, setRecentFiles] = createSignal<string[]>([], { equals: (a, b) => a.join("\n") === b.join("\n") });
  const readRecentFiles = () => void api.recentFiles().then(setRecentFiles, () => {});
  readRecentFiles();
  const unlistenRecent = listen("recent-files-changed", readRecentFiles);
  onCleanup(() => void unlistenRecent.then((f) => f()));
  const recentMenu = (): DynamicItem[] => [{
    label: "Open Recent",
    disabled: recentFiles().length === 0,
    sub: [
      ...recentFiles().map((path) => {
        const cut = path.lastIndexOf("/");
        return { label: path.slice(cut + 1), detail: path.slice(0, cut) || "/", title: path, run: () => void openPath(path) };
      }),
      {
        label: "Clear Recent",
        run: () => void api.clearRecentFiles().catch((e) => message(String(e), { title: "Can't clear recent files", kind: "error" })),
      },
    ],
  }];

  // ---- buffers ------------------------------------------------------------------------------

  /** Shows `id`, keeping the view (zoom, scroll, cursor, selection) of the one it replaces. */
  async function switchTo(id: BufferId) {
    if (selectedRow()?.parent !== id) setSelectedData(null);
    if (id === active()) return;
    await stop();
    const current = active();
    if (current !== null) {
      views.set(current, { viewStart: viewStart(), fpp: fpp(), cursor: cursor(), selection: selection(), laneScroll: laneScroll() });
    }
    setActive(id);
    // The node window's patch presets point their Inputs at this file (decided 2026-12-09).
    localStorage.setItem("shinui.activeBuffer", String(id));
    // The node window follows the focused file (decided 2026-12-09).
    void emitTo("nodes", "active-buffer", id).catch(() => undefined);
    const info = file();
    if (!info) return;
    const v = views.get(id);
    setCursor(v?.cursor ?? 0);
    setSelection(v?.selection ?? null);
    setLaneScroll(v?.laneScroll ?? 0);
    if (v) clampView(v.viewStart, v.fpp);
    else clampView(0, info.frames / waveW());
  }

  /** Replaces one buffer's info (after an edit, undo, redo). */
  function updateInfo(info: BufferInfo) {
    setBuffers((list) => list.map((b) => (b.buffer === info.buffer ? info : b)));
  }

  async function refresh(id: BufferId) {
    try {
      updateInfo(await api.bufferInfo(id));
    } catch {
      // Closed meanwhile.
    }
  }

  async function closeBuffer(id: BufferId): Promise<boolean> {
    const info = buffers().find((b) => b.buffer === id);
    if (!info) return true;
    if (!(await closeChildren(id))) return false;
    if (info.dirty) {
      const r = await message(`Save changes to “${info.name}”?`, { title: `Close “${info.name}”?`, kind: "warning", buttons: { yes: "Save", no: "Don't save", cancel: "Cancel" } });
      if (r === "Yes" || r === "Save") {
        if (!(await saveFile(id))) return false;
      } else if (!(r === "No" || r === "Don't save")) return false;
    }
    if (id === active()) await stop();
    const list = buffers();
    const i = list.findIndex((b) => b.buffer === id);
    await api.closeBuffer(id);
    views.delete(id);
    if (dataRows().some((d) => d.id === selectedData() && d.parent === id)) setSelectedData(null);
    void refreshData();
    const rest = list.filter((b) => b.buffer !== id);
    setBuffers(rest);
    if (id === active()) {
      const next = rest[Math.min(i, rest.length - 1)];
      setActive(null);
      if (next) await switchTo(next.buffer);
    }
    return true;
  }

  // ---- Files and buffers (M1′ K, decided 2026-12-10) ----
  async function renameFile(id: BufferId, name: string) {
    try {
      updateInfo(await api.renameBuffer(id, name));
    } catch (e) {
      note(String(e));
    }
  }
  /** Reload from Disk: asks first when there are unsaved changes; starts a fresh undo history. */
  async function reloadFile(id: BufferId) {
    const info = buffers().find((b) => b.buffer === id);
    if (!info || info.path === null || info.streamed) return;
    if (info.dirty) {
      const r = await message(`Reload ${info.name}? Unsaved changes are lost.`, { title: "Reload from Disk", kind: "warning", buttons: { ok: "Reload", cancel: "Cancel" } });
      if (!(r === "Ok" || r === "Reload")) return;
    }
    if (id === active()) await stop();
    try {
      const fresh = await api.reloadBuffer(id);
      updateInfo(fresh);
      if (id === active()) {
        // The file on disk may be shorter now.
        setSelection(null);
        setCursor(Math.min(cursor(), fresh.frames));
        // A different length: show the whole file; the same length keeps the view.
        if (fresh.frames !== info.frames) clampView(0, fresh.frames / waveW());
        else clampView(viewStart(), fpp());
      } else views.delete(id);
    } catch (e) {
      await message(`${info.name}: ${e}`, { title: "Can't reload", kind: "error" });
    }
  }
  /** Before the browser trashes `path`: an open file there is closed first. */
  async function closeOpenAt(path: string): Promise<boolean> {
    for (const b of buffers().filter((b) => b.path === path || (b.path ?? "").startsWith(path + "/"))) {
      if (!(await closeBuffer(b.buffer))) return false;
    }
    return true;
  }
  /** Move to Trash on an open file's row: confirm, close it (asks about changes), then trash. */
  async function trashOpenFile(id: BufferId) {
    const info = buffers().find((b) => b.buffer === id);
    if (!info || info.path === null) return;
    const path = info.path;
    const r = await message(`Move ${info.name} to the Trash?`, { title: "Move to Trash", kind: "warning", buttons: { ok: "Move", cancel: "Cancel" } });
    if (!(r === "Ok" || r === "Move")) return;
    if (!(await closeBuffer(id))) return;
    try {
      await api.trashPath(path);
    } catch (e) {
      note(String(e));
    }
  }

  async function stepHistory(redo: boolean) {
    const f = file();
    if (!f || (redo ? !f.canRedo : !f.canUndo)) return;
    await stop();
    updateInfo(await (redo ? api.redo(f.buffer) : api.undo(f.buffer)));
    clampView(viewStart(), fpp());
  }

  // The engine's selection follows the editor's, so an apply processes what is selected.
  createEffect(() => {
    const f = file();
    const sel = selection();
    if (f) void api.setSelection(f.buffer, cursor(), sel?.start ?? null, sel?.end ?? null);
  });

  async function openDialog() {
    const picked = await open({
      multiple: false,
      directory: false,
      filters: [{ name: "Audio files", extensions: ["wav", "flac", "aif", "aiff"] }],
    });
    if (typeof picked === "string") await openPath(picked);
  }

  createEffect(() => {
    const f = file();
    void getCurrentWindow().setTitle(f ? `shinui — ${f.name}` : "shinui");
  });

  // ---- transport (Audacity model: Space = play/stop, P = pause/resume) ---------------------

  async function start() {
    const f = file();
    // No playback while a take runs (decided 2026-12-10).
    if (!f || !f.playbackAvailable || rec.taking()) return;
    await api.stopResult(); // the editor's playback replaces a preview's
    const sel = selection();
    const from = sel ? sel.start : cursor();
    runEnd = sel ? sel.end : null;
    if (from >= f.frames) return;
    // Loop: the selection, or the whole file without one (decided 2026-12-09).
    if (loop()) {
      runEnd = null;
      await api.play(f.buffer, from, null, sel ? [sel.start, sel.end] : [0, f.frames]);
    } else await api.play(f.buffer, from, runEnd);
    startedAt = performance.now();
    setPlayhead(from);
    setFollow(true);
    setPlayState("playing");
    poll();
  }

  async function stop() {
    if (playState() === "stopped") return;
    const f = file();
    if (f) await api.halt(f.buffer);
    const at = playhead();
    if (cursorFollows() && at !== null) setCursor(at);
    setPlayState("stopped");
    setPlayhead(null);
  }

  async function togglePause() {
    const f = file();
    if (!f) return;
    if (playState() === "playing") {
      await api.halt(f.buffer);
      setPlayState("paused");
    } else if (playState() === "paused") {
      const from = playhead() ?? cursor();
      await api.play(f.buffer, from, runEnd);
      startedAt = performance.now();
      setPlayState("playing");
      poll();
    }
  }

  const playOrStop = () => (playState() === "stopped" ? start() : stop());

  function poll() {
    const tick = async () => {
      const f = file();
      if (playState() !== "playing" || !f) return;
      const t = await api.transport(f.buffer);
      if (playState() !== "playing") return;
      // The engine flips `playing` only once its thread picks up the command, so a "not
      // playing" right after a start is the command still in flight, not the end of the run.
      if (!t.playing && performance.now() - startedAt > 300) {
        // Cursor follows playback: it stays where playback ended.
        if (cursorFollows()) setCursor(Math.min(f.frames, t.position));
        setPlayState("stopped");
        setPlayhead(null);
        return;
      }
      if (t.playing) {
        setPlayhead(t.position);
        if (viewFollows() && follow()) pageFollow(t.position);
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  function pageFollow(pos: number) {
    const visible = waveW() * fpp();
    if (pos < viewStart() || pos > viewStart() + visible) clampView(pos, fpp());
  }

  /** A manual scroll during playback stops following until the next Play. */
  const userScrolled = () => {
    if (playState() !== "stopped") setFollow(false);
  };

  // ---- keyboard, drag-and-drop, resize ------------------------------------------------------

  onMount(() => void startTheme());
  onMount(() => void startUpdates());
  onMount(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      // Help's function key works from a setting's field too.
      const help = /^F\d+$/.test(e.key) && !!commands.help.keys?.some((k) => matches(k, e));
      if (t && !help && (t.tagName === "INPUT" || t.tagName === "TEXTAREA")) return;
      if (paletteOpen()) return;
      for (const [id, c] of Object.entries(commands)) {
        if (c.keys?.some((k) => matches(k, e))) {
          e.preventDefault();
          if (!c.enabled || c.enabled()) c.run();
          else if (streamed() && !STREAM_OK.has(id)) note(STREAM_NOTE(c.label));
          return;
        }
      }
    };
    window.addEventListener("keydown", onKey);
    onCleanup(() => window.removeEventListener("keydown", onKey));
    // Curves and formant data landing in OPEN (M1′ L): from the editor's extraction or a node
    // Output; a file opened for them comes with them.
    void refreshData();
    const unsubData = jobStore.subscribe((ev) => {
      if (ev.kind !== "jobFinished") return;
      const data = ev.delivered.filter((d) => d.kind === "data");
      if (!data.length) return;
      void (async () => {
        if (data.some((d) => d.kind === "data" && d.opened)) setBuffers(await api.listBuffers());
        await refreshData();
      })();
    });
    onCleanup(unsubData);
    // A press outside the sidebar takes focus off its lists, so the waveform's keys (Delete,
    // arrows) don't go to a list the user has left (the canvas itself takes no focus).
    const leaveSidebar = (e: MouseEvent) => {
      const a = document.activeElement;
      if (a instanceof HTMLElement && a.closest("aside.files") && !(e.target as Element | null)?.closest("aside.files")) a.blur();
    };
    window.addEventListener("mousedown", leaveSidebar, true);
    onCleanup(() => window.removeEventListener("mousedown", leaveSidebar, true));

    // After a reload of the window, show what the engine already has open.
    void api.listBuffers().then(async (list) => {
      if (list.length > 0 && buffers().length === 0) {
        setBuffers(list);
        await switchTo(list[list.length - 1].buffer);
      }
    });

    // A process result opened as a buffer is shown at once (decided 2026-12-07); a buffer the
    // engine changed (a splice) is redrawn.
    let unlistenEngine: (() => void) | undefined;
    // Results the process panel opens behind the active file (Sonic Syntax's phrases, decided
    // 2026-12-10) are listed but not switched to.
    void api
      .onEngineEvent(async (ev) => {
        jobStore.onEngineEvent(ev);
        if (ev.kind === "bufferOpened") {
          // Read before the await: the job's end can release the hold meanwhile.
          const show = holdFocus === 0;
          setBuffers(await api.listBuffers());
          if (show) await switchTo(ev.buffer);
        } else if (ev.kind === "bufferChanged") {
          await refresh(ev.buffer);
        }
      })
      .then((u) => (unlistenEngine = u));
    onCleanup(() => unlistenEngine?.());
    // Jobs the node window starts show in this window's jobs list too.
    let unlistenPatch: (() => void) | undefined;
    void listen<[number, number]>("stream-progress", (e) => setLoading({ ...loading(), [e.payload[0]]: e.payload[1] }));
    void listen<number>("stream-ready", async (e) => {
      const { [e.payload]: _done, ...rest } = loading();
      setLoading(rest);
      await refresh(e.payload);
      setSummaryTick((t) => t + 1);
    });
    void listen<number>("stream-cancelled", async (e) => {
      const { [e.payload]: _gone, ...rest } = loading();
      setLoading(rest);
      const list = buffers();
      const i = list.findIndex((b) => b.buffer === e.payload);
      const left = list.filter((b) => b.buffer !== e.payload);
      setBuffers(left);
      if (active() === e.payload) {
        setActive(null);
        const next = left[Math.min(Math.max(0, i), left.length - 1)];
        if (next) await switchTo(next.buffer);
      }
    });
    void listen<{ job: number; label: string; preview: boolean }>("patch-job", (e) => jobStore.track(e.payload.job, e.payload.label, "", e.payload.preview, true)).then(
      (u) => (unlistenPatch = u),
    );
    onCleanup(() => unlistenPatch?.());
    // Files the node window opened (a patch's Inputs): list them, stay on the current file.
    let unlistenBuffers: (() => void) | undefined;
    void listen("buffers-changed", async () => setBuffers(await api.listBuffers())).then((u) => (unlistenBuffers = u));
    onCleanup(() => unlistenBuffers?.());

    let unlisten: (() => void) | undefined;
    void getCurrentWebview()
      .onDragDropEvent((ev) => {
        if (ev.payload.type === "drop" && ev.payload.paths.length > 0) void openPath(ev.payload.paths[0]);
      })
      .then((u) => (unlisten = u));
    onCleanup(() => unlisten?.());

    const ro = new ResizeObserver(() => {
      setArea({ w: lanesBox.clientWidth, h: lanesBox.clientHeight });
      setOverviewW(overviewCanvas.parentElement!.clientWidth);
    });
    ro.observe(lanesBox);
    ro.observe(overviewCanvas.parentElement!);
    onCleanup(() => ro.disconnect());
  });

  // Keep the view valid when the window or file changes size.
  createEffect(on([area, file], () => {
    if (file()) clampView(viewStart(), fpp());
    setLaneScroll((s) => Math.min(s, maxScroll()));
  }));

  createEffect(() => {
    const s = laneScroll();
    if (scrollbar && Math.abs(scrollbar.scrollTop - s) > 0.5) scrollbar.scrollTop = s;
  });

  // ---- canvases -----------------------------------------------------------------------------

  function sizeCanvas(c: HTMLCanvasElement, w: number, h: number) {
    const r = dpr();
    if (c.width !== Math.round(w * r) || c.height !== Math.round(h * r)) {
      c.width = Math.round(w * r);
      c.height = Math.round(h * r);
      c.style.width = `${w}px`;
      c.style.height = `${h}px`;
    }
    const ctx = c.getContext("2d")!;
    ctx.setTransform(r, 0, 0, r, 0, 0);
    return ctx;
  }

  const visibleLanes = createMemo(() => {
    const f = file();
    if (!f) return [] as number[];
    const lh = laneH();
    const first = Math.floor(laneScroll() / lh);
    const last = Math.min(f.channels - 1, Math.ceil((laneScroll() + area().h) / lh) - 1);
    const out: number[] = [];
    for (let ch = first; ch <= last; ch++) out.push(ch);
    return out;
  });

  /** The amplitude scale the waveform is drawn with: the fit to the file's peak, or the zoom. */
  const ampScale = () => {
    if (fitAmp()) {
      const peak = Math.max(0, ...(file()?.peaks ?? [0]));
      return peak > 1e-6 ? Math.min(1000, 0.98 / peak) : 1;
    }
    return vZoom();
  };
  /** tui-wave's heatmap: green at −30 dB and below, yellow at −6 dB, red at 0 dB, by level. */
  const HEAT_LOW = [0xa6, 0xe3, 0xa1], HEAT_MID = [0xf9, 0xe2, 0xaf], HEAT_HIGH = [0xf3, 0x8b, 0xa8];
  function heatColor(db: number): string {
    const mix = (a: number[], b: number[], t: number) => `rgb(${a.map((x, i) => Math.round(x + (b[i] - x) * t)).join(",")})`;
    if (db >= -6) return mix(HEAT_MID, HEAT_HIGH, Math.min(1, (db + 6) / 6));
    if (db <= -30) return mix(HEAT_LOW, HEAT_LOW, 0);
    return mix(HEAT_LOW, HEAT_MID, (db + 30) / 24);
  }
  /** A vertical gradient for one lane: colour by the level each height stands for. */
  function heatGradient(ctx: CanvasRenderingContext2D, mid: number, amp: number) {
    const g = ctx.createLinearGradient(0, mid - amp, 0, mid + amp);
    const STEPS = 48;
    for (let k = 0; k <= STEPS; k++) {
      const pos = k / STEPS; // 0 top (+1), 0.5 centre, 1 bottom (−1)
      const a = Math.abs(1 - 2 * pos);
      g.addColorStop(pos, heatColor(a > 0 ? 20 * Math.log10(a) : -120));
    }
    return g;
  }

  createEffect(
    on([active, () => file()?.generation, markerTick], async ([id]) => {
      if (id === null) return setMarkerList([]);
      const list = await api.markers(id).catch(() => [] as api.Marker[]);
      if (active() === id) setMarkerList(list);
    }),
  );
  const markersAt = () => markerList().map((m) => m.position).sort((a, b) => a - b);
  // ---- head and tail marks (M1′ F, decided 2026-12-10) ----
  const [htList, setHtList] = createSignal<number[]>([]);
  /** An analysis's marks on show, (frame, name): dashed, not yet markers (2026-12-10). */
  const [findings, setFindings] = createSignal<[number, string][] | null>(null);
  const [dragHt, setDragHt] = createSignal<{ from: number; at: number } | null>(null);
  const [htMenu, setHtMenu] = createSignal<{ position: number; x: number; y: number } | null>(null);
  createEffect(
    on([active, () => file()?.generation, markerTick], async ([id]) => {
      if (id === null) return setHtList([]);
      const list = await api.headTailMarks(id).catch(() => [] as number[]);
      if (active() === id) setHtList(list);
    }),
  );
  /** H1, T1, H2, T2… by position (the list is kept in order). */
  const htLabel = (i: number) => `${i % 2 === 0 ? "H" : "T"}${Math.floor(i / 2) + 1}`;
  async function htOp(op: "insert" | "delete" | "move" | "clear", position: number, to: number | null = null) {
    const id = active();
    if (id === null) return;
    try {
      updateInfo(await api.headTailEdit(id, op, position, to));
    } catch (e) {
      await message(String(e), { title: "Can't change the head/tail mark", kind: "error" });
    }
    setMarkerTick((t) => t + 1);
  }
  const nearestHt = (frame: number) => {
    let best: number | null = null;
    for (const p of htList()) if (best === null || Math.abs(p - frame) < Math.abs(best - frame)) best = p;
    return best;
  };
  /** Dragging a head/tail mark by its label or line; snaps with Snap on. */
  function startHtDrag(e: MouseEvent, position: number) {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const rect = lanesBox.getBoundingClientRect();
    let moved = false;
    setDragHt({ from: position, at: position });
    const move = (ev: MouseEvent) => {
      moved = true;
      const x = Math.max(0, Math.min(waveW(), ev.clientX - rect.left - GUTTER));
      setDragHt({ from: position, at: frameAtX(x) });
    };
    const up = async () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      const d = dragHt();
      let to = d?.at ?? position;
      const f = file();
      if (moved && snap() && f) to = (await api.snapRange(f.buffer, to, to + 1))[0];
      setDragHt(null);
      if (moved && to !== position) await htOp("move", position, to);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  }

  let drawToken = 0;
  createEffect(async () => {
    const f = file();
    const { w, h } = area();
    const start = viewStart();
    const perPx = fpp();
    const lanes = visibleLanes();
    const lh = laneH();
    const scroll = laneScroll();
    const scale = ampScale();
    const heat = gradient();
    summaryTick();
    themeVersion();
    const token = ++drawToken;
    if (!waveCanvas || w === 0 || h === 0) return;

    const ww = waveW();
    const r = dpr();
    let data: { ch: number; kind: "peaks" | "samples"; values: Float32Array }[] = [];
    if (f) {
      try {
      data = await Promise.all(
        lanes.map(async (ch) => {
          if (perPx < 1) {
            const first = Math.floor(start);
            const count = Math.ceil(ww * perPx) + 2;
            return { ch, kind: "samples" as const, values: await api.samples(f.buffer, ch, first, count) };
          }
          const cols = Math.round(ww * r);
          return { ch, kind: "peaks" as const, values: await api.peaks(f.buffer, ch, start, perPx / r, cols) };
        }),
      );
      } catch (err) {
        // The buffer was closed while this draw was in flight (another file was opened).
        if (file() !== f) return;
        throw err;
      }
    }
    if (token !== drawToken) return; // a newer view superseded this one

    const ctx = sizeCanvas(waveCanvas, w - SCROLLBAR, h);
    ctx.fillStyle = C.base;
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = C.mantle;
    ctx.fillRect(0, 0, GUTTER, h);
    if (!f) return;

    for (const d of data) {
      const top = d.ch * lh - scroll;
      const mid = top + lh / 2;
      const amp = (lh / 2 - LANE_PAD) * scale;
      drawDbGutter(ctx, top, lh, scale, d.ch === 0, d.ch === f.channels - 1);
      // "Ch n" at the top of the gutter: the original number (decided 2026-12-10).
      ctx.font = "600 10px Inter, \"Noto Sans\", sans-serif";
      ctx.textAlign = "left";
      ctx.textBaseline = "top";
      ctx.fillStyle = ROLE.dbScale;
      ctx.fillText(`Ch ${(f.originalChannels?.[d.ch] ?? d.ch) + 1}`, 4, top + 3);
      // zero line
      ctx.fillStyle = ROLE.zeroLine;
      ctx.fillRect(GUTTER, Math.round(mid), ww, 1 / r);
      ctx.save();
      ctx.beginPath();
      ctx.rect(GUTTER, top, ww, lh);
      ctx.clip();
      const paint = heat ? heatGradient(ctx, mid, amp) : ROLE.waveform;
      if (d.kind === "peaks") {
        // One anti-aliased shape (upper envelope out, lower envelope back) instead of a bar per
        // column, so every zoom reads as one smooth waveform (user, 2026-12-09). Still exact:
        // each column keeps its true min/max, joined to its neighbours' (the signal passes
        // continuously from one column to the next), so a fast slope is a line, not dashes.
        let cols = d.values.length / 2;
        for (let i = 0; i < cols; i++) if (Number.isNaN(d.values[2 * i])) { cols = i; break; }
        if (cols > 0) {
          const hi = new Float32Array(cols), lo = new Float32Array(cols);
          for (let i = 0; i < cols; i++) {
            let mn = d.values[2 * i], mx = d.values[2 * i + 1];
            if (i > 0) {
              const pmn = d.values[2 * i - 2], pmx = d.values[2 * i - 1];
              mn = Math.min(mn, pmx);
              mx = Math.max(mx, pmn);
            }
            // At least a hairline: a flat stretch still draws.
            const yTop = mid - mx * amp, yBot = mid - mn * amp;
            const pad = Math.max(0, (0.75 / r - (yBot - yTop)) / 2);
            hi[i] = yTop - pad;
            lo[i] = yBot + pad;
          }
          const xAt = (i: number) => GUTTER + (i + 0.5) / r;
          ctx.beginPath();
          ctx.moveTo(xAt(0), hi[0]);
          for (let i = 1; i < cols; i++) ctx.lineTo(xAt(i), hi[i]);
          for (let i = cols - 1; i >= 0; i--) ctx.lineTo(xAt(i), lo[i]);
          ctx.closePath();
          ctx.fillStyle = paint;
          ctx.fill();
          ctx.strokeStyle = paint;
          ctx.lineWidth = 0.8 / r;
          ctx.lineJoin = "round";
          ctx.stroke();
        }
      } else {
        const first = Math.floor(start);
        const pxPerSample = 1 / perPx;
        ctx.strokeStyle = paint;
        ctx.lineWidth = 1.25;
        ctx.lineJoin = "round";
        ctx.lineCap = "round";
        ctx.beginPath();
        for (let i = 0; i < d.values.length; i++) {
          const x = GUTTER + (first + i - start) * pxPerSample;
          const y = mid - d.values[i] * amp;
          if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        }
        ctx.stroke();
        if (pxPerSample >= 6) {
          ctx.fillStyle = paint;
          for (let i = 0; i < d.values.length; i++) {
            const x = GUTTER + (first + i - start) * pxPerSample;
            const y = mid - d.values[i] * amp;
            ctx.beginPath();
            ctx.arc(x, y, 2, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      }
      ctx.restore();
      // lane divider
      ctx.fillStyle = ROLE.laneDivider;
      ctx.fillRect(0, top + lh - 1, w, 1);
    }
  });

  /** `first` / `last`: the lane's 0 dB mark is drawn only at the very top and bottom, not where
   * two channels meet (user, 2026-12-09). */
  function drawDbGutter(ctx: CanvasRenderingContext2D, top: number, lh: number, scale = 1, first = true, last = true) {
    const mid = top + lh / 2;
    const amp = (lh / 2 - LANE_PAD) * scale;
    ctx.font = "10px Inter, \"Noto Sans\", sans-serif";
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    let lastUp = -Infinity;
    for (const [db, label] of DB_MARKS) {
      const a = Math.pow(10, db / 20);
      const yUp = mid - a * amp;
      const yDown = mid + a * amp;
      if (yUp < top + 1) continue; // zoomed in: this level is above the lane (the scale stays absolute)
      if (yUp - lastUp < 11 && lastUp !== -Infinity) continue; // too close to the previous mark
      if (mid - yUp < 11) break; // would collide with the centre
      lastUp = yUp;
      const showUp = db !== 0 || first;
      const showDown = db !== 0 || last;
      ctx.fillStyle = ROLE.dbScale;
      if (showUp) ctx.fillText(label, GUTTER - 8, yUp);
      if (showDown) ctx.fillText(label, GUTTER - 8, yDown);
      ctx.fillStyle = C.surface1;
      if (showUp) ctx.fillRect(GUTTER - 5, yUp, 4, 1);
      if (showDown) ctx.fillRect(GUTTER - 5, yDown, 4, 1);
    }
  }

  // Cursor, selection and playhead live on their own canvas so they redraw without refetching.
  createEffect(() => {
    const { w, h } = area();
    if (!overlayCanvas || w === 0) return;
    const ctx = sizeCanvas(overlayCanvas, waveW(), h);
    ctx.clearRect(0, 0, waveW(), h);
    if (!file()) return;
    const sel = selection();
    viewStart(); fpp();
    if (sel) {
      const x1 = xOfFrame(sel.start), x2 = xOfFrame(sel.end);
      ctx.fillStyle = ROLE.selection;
      ctx.fillRect(x1, 0, x2 - x1, h);
      ctx.fillStyle = ROLE.selectionEdge;
      ctx.fillRect(Math.round(x1), 0, 1, h);
      ctx.fillRect(Math.round(x2), 0, 1, h);
    }
    // Marker lines (peach), the one being dragged where it is now.
    const dm = dragMarker();
    ctx.fillStyle = C.peach;
    for (const m of markerList()) {
      const pos = dm && dm.from === m.position ? dm.at : m.position;
      const mx = Math.round(xOfFrame(pos));
      if (mx >= 0 && mx <= waveW()) ctx.fillRect(mx, 0, 1, h);
    }
    // An analysis's findings: peach, dashed (not yet markers).
    ctx.fillStyle = alpha(C.peach, 0.7);
    for (const [at] of findings() ?? []) {
      const mx = Math.round(xOfFrame(at));
      if (mx < 0 || mx > waveW()) continue;
      for (let y = 0; y < h; y += 9) ctx.fillRect(mx, y, 1, 5);
    }
    // Head/tail marks: orange, dashed (decided 2026-12-10).
    const dh = dragHt();
    ctx.fillStyle = C.orange;
    for (const p of htList()) {
      const pos = dh && dh.from === p ? dh.at : p;
      const mx = Math.round(xOfFrame(pos));
      if (mx < 0 || mx > waveW()) continue;
      for (let y = 0; y < h; y += 7) ctx.fillRect(mx, y, 1, 4);
    }
    const cx = Math.round(xOfFrame(cursor())) + 0.5;
    if (cx >= 0 && cx <= waveW()) {
      ctx.fillStyle = ROLE.cursor;
      ctx.fillRect(cx - 0.5, 0, 1, h);
    }
    const ph = playhead();
    if (ph !== null) {
      const px = Math.round(xOfFrame(ph));
      if (px >= 0 && px <= waveW()) {
        ctx.fillStyle = ROLE.playhead;
        ctx.fillRect(px, 0, 1.5, h);
      }
    }
  });

  createEffect(() => {
    const f = file();
    const { w } = area();
    if (!rulerCanvas || w === 0) return;
    const ww = waveW();
    const ctx = sizeCanvas(rulerCanvas, w, 24);
    ctx.fillStyle = C.mantle;
    ctx.fillRect(0, 0, w, 24);
    ctx.fillStyle = C.surface0;
    ctx.fillRect(0, 23, w, 1);
    if (!f) return;
    const rate = f.sampleRate;
    const secPerPx = fpp() / rate;
    const step = niceStep(secPerPx * 90); // a label at most every ~90 px
    const minor = step / 5;
    const t0 = viewStart() / rate;
    const t1 = t0 + ww * secPerPx;
    ctx.font = "10px Inter, \"Noto Sans\", sans-serif";
    ctx.textBaseline = "top";
    ctx.textAlign = "left";
    for (let t = Math.ceil(t0 / minor) * minor; t <= t1; t += minor) {
      const x = GUTTER + (t - t0) / secPerPx;
      const major = Math.abs(t / step - Math.round(t / step)) < 1e-6;
      ctx.fillStyle = major ? C.overlay0 : C.surface1;
      ctx.fillRect(Math.round(x), major ? 12 : 17, 1, major ? 11 : 6);
      if (major) {
        ctx.fillStyle = ROLE.timeRuler;
        ctx.fillText(rulerLabel(Math.round(t / step) * step, step), Math.round(x) + 3, 3);
      }
    }
  });

  // ---- overview -----------------------------------------------------------------------------

  const [overviewData, setOverviewData] = createSignal<Float32Array | null>(null);
  createEffect(on([file, overviewW], async ([f, w]) => {
    setOverviewData(null);
    if (!f || w === 0) return;
    const cols = Math.round(w * dpr());
    let per: Float32Array[];
    try {
      per = await Promise.all(Array.from({ length: f.channels }, (_, ch) => api.peaks(f.buffer, ch, 0, f.frames / cols, cols)));
    } catch (err) {
      if (file() !== f) return; // closed while in flight
      throw err;
    }
    const merged = new Float32Array(cols * 2);
    for (let i = 0; i < cols; i++) {
      let mn = 0, mx = 0;
      for (const p of per) {
        if (!Number.isNaN(p[2 * i])) { mn = Math.min(mn, p[2 * i]); mx = Math.max(mx, p[2 * i + 1]); }
      }
      merged[2 * i] = mn; merged[2 * i + 1] = mx;
    }
    if (file() === f) setOverviewData(merged);
  }));

  createEffect(() => {
    const w = overviewW();
    if (!overviewCanvas || w === 0) return;
    const h = 48, r = dpr();
    const ctx = sizeCanvas(overviewCanvas, w, h);
    ctx.fillStyle = C.crust;
    ctx.fillRect(0, 0, w, h);
    const f = file();
    const data = overviewData();
    if (!f) return;
    if (data) {
      const peak = Math.max(1e-6, ...f.peaks);
      const mid = h / 2, amp = (h / 2 - 3) / Math.min(1, peak * 1.05);
      ctx.fillStyle = C.surface2;
      for (let i = 0; i < data.length / 2; i++) {
        const y1 = mid - data[2 * i + 1] * amp, y2 = mid - data[2 * i] * amp;
        ctx.fillRect(i / r, y1, 1 / r, Math.max(1 / r, y2 - y1));
      }
    }
    const x0 = (viewStart() / f.frames) * w;
    const x1 = ((viewStart() + waveW() * fpp()) / f.frames) * w;
    ctx.fillStyle = ROLE.overviewWindow;
    ctx.fillRect(x0, 0, Math.max(2, x1 - x0), h);
    // No outline: the shaded band shows the visible range (user, 2026-12-09).
    const ph = playhead();
    if (ph !== null) {
      ctx.fillStyle = ROLE.playhead;
      ctx.fillRect((ph / f.frames) * w, 0, 1, h);
    }
  });

  function onOverviewDown(e: MouseEvent) {
    const f = file();
    if (!f) return;
    const w = overviewW();
    const rect = overviewCanvas.getBoundingClientRect();
    const visible = waveW() * fpp();
    const x = e.clientX - rect.left;
    const x0 = (viewStart() / f.frames) * w;
    const x1 = ((viewStart() + visible) / f.frames) * w;
    // A press outside the window centres it there first; either way the drag then pans it.
    let grab = x - x0;
    if (x < x0 || x > x1) {
      clampView((x / w) * f.frames - visible / 2, fpp());
      grab = x - (viewStart() / f.frames) * w;
    }
    userScrolled();
    const move = (ev: MouseEvent) => {
      const nx = ev.clientX - rect.left - grab;
      clampView((nx / w) * f.frames, fpp());
    };
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  }

  // ---- lanes: wheel and mouse ---------------------------------------------------------------

  function onWheel(e: WheelEvent) {
    if (!file()) return;
    e.preventDefault();
    const rect = lanesBox.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? area().h : 1;
    const dx = e.deltaX * unit, dy = e.deltaY * unit;
    if (e.ctrlKey && e.shiftKey) {
      // Lane height (decided 2026-12-10).
      laneHeightBy(Math.pow(1.0015, -(dy || dx)));
      return;
    }
    if (e.altKey) {
      // Amplitude zoom (decided 2026-12-09).
      ampZoom(Math.pow(1.0015, -(dy || dx)));
      return;
    }
    if (e.ctrlKey || x < GUTTER) {
      setLaneScroll((s) => Math.max(0, Math.min(maxScroll(), s + dy)));
    } else if (e.shiftKey || Math.abs(dx) > Math.abs(dy)) {
      userScrolled();
      clampView(viewStart() + (dx || dy) * fpp(), fpp());
    } else {
      const px = x - GUTTER;
      const anchor = viewStart() + px * fpp();
      const nf = fpp() * Math.pow(1.0015, dy);
      const clamped = Math.min(maxFpp(), Math.max(1 / MAX_PX_PER_SAMPLE, nf));
      clampView(anchor - px * clamped, clamped);
    }
  }

  function onLanesDown(e: MouseEvent) {
    if (!file() || e.button !== 0) return;
    const rect = lanesBox.getBoundingClientRect();
    const x0 = e.clientX - rect.left - GUTTER;
    if (x0 < 0 || x0 > waveW()) return;
    e.preventDefault();
    // On a marker's line: drag the marker instead of selecting.
    const onLine = markerList().find((m) => Math.abs(xOfFrame(m.position) - x0) <= 3);
    if (onLine) return startMarkerDrag(e, onLine.position);
    const onHt = htList().find((p) => Math.abs(xOfFrame(p) - x0) <= 3);
    if (onHt !== undefined) return startHtDrag(e, onHt);
    const pressed = frameAtX(x0);
    let anchor = pressed;
    let dragging = false;
    if (e.shiftKey) {
      // Extend from the end of the current range that is farther from the click.
      const sel = selection();
      if (sel) anchor = Math.abs(pressed - sel.start) > Math.abs(pressed - sel.end) ? sel.start : sel.end;
      else anchor = cursor();
      dragging = true;
      applyRange(anchor, pressed);
    }
    const move = (ev: MouseEvent) => {
      const x = ev.clientX - rect.left - GUTTER;
      if (!dragging && Math.abs(x - x0) < DRAG_THRESHOLD) return;
      dragging = true;
      applyRange(anchor, frameAtX(Math.max(0, Math.min(waveW(), x))));
    };
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      if (!dragging) {
        setCursor(pressed);
        setSelection(null);
      } else void snapSelection();
      selHead = null;
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  }

  function applyRange(a: number, b: number) {
    const start = Math.min(a, b), end = Math.max(a, b);
    if (end - start < 1) {
      setSelection(null);
      setCursor(start);
    } else {
      setSelection({ start, end });
      setCursor(start);
    }
  }

  // ---- commands and menus -------------------------------------------------------------------

  const hasFile = () => file() !== null;

  /** Zooms by `factor` around the cursor if it's in view, else around the middle of the view. */
  function zoomBy(factor: number) {
    if (!file()) return;
    const visible = waveW() * fpp();
    const c = cursor();
    const anchor = c >= viewStart() && c <= viewStart() + visible ? c : viewStart() + visible / 2;
    const px = (anchor - viewStart()) / fpp();
    const nf = Math.min(maxFpp(), Math.max(1 / MAX_PX_PER_SAMPLE, fpp() * factor));
    clampView(anchor - px * nf, nf);
  }

  function goTo(frame: number) {
    setSelection(null);
    setCursor(frame);
    const visible = waveW() * fpp();
    if (frame < viewStart() || frame > viewStart() + visible) clampView(frame - visible / 2, fpp());
  }

  // ---- moving and extending by keys (decided 2026-12-09) ----------------------------------------
  const clampFrame = (x: number) => Math.max(0, Math.min(file()?.frames ?? 0, Math.round(x)));
  /** Scrolls just enough to show `frame`. */
  function reveal(frame: number) {
    const visible = waveW() * fpp();
    if (frame < viewStart()) clampView(frame, fpp());
    else if (frame > viewStart() + visible) clampView(frame - visible, fpp());
  }
  /** One screen column, one sample, or one screen. */
  const step = (kind: "col" | "sample" | "page") => (kind === "col" ? Math.max(1, fpp()) : kind === "sample" ? 1 : waveW() * fpp());
  function moveCursor(to: number) {
    if (!file()) return;
    const f = clampFrame(to);
    setSelection(null);
    selHead = null;
    setCursor(f);
    reveal(f);
  }
  /** Moves the selection's moving edge to `to`; from the cursor when nothing is selected. */
  function extendTo(to: number) {
    if (!file()) return;
    const sel = selection();
    const anchor = sel ? (selHead === sel.start ? sel.end : sel.start) : cursor();
    const head = clampFrame(to);
    selHead = head;
    applyRange(anchor, head);
    reveal(head);
    void snapSelection();
  }
  const headNow = () => {
    const sel = selection();
    return sel ? (selHead ?? sel.end) : cursor();
  };
  /** Zero-crossing snap: a new selection's edges move to the nearest zero crossings. */
  async function snapSelection() {
    const f = file();
    const sel = selection();
    if (!snap() || !f || !sel) return;
    const [a, b] = await api.snapRange(f.buffer, sel.start, sel.end);
    if (selection() !== sel) return; // changed meanwhile
    if (selHead === sel.start) selHead = a;
    else if (selHead === sel.end) selHead = b;
    if (b > a) {
      setSelection({ start: a, end: b });
      setCursor(a);
    }
  }
  // ---- marker actions ----
  async function markerOp(op: "insert" | "delete" | "rename" | "move", position: number, label: string | null = null, to: number | null = null) {
    const id = active();
    if (id === null) return;
    try {
      updateInfo(await api.markerEdit(id, op, position, label, to));
    } catch (e) {
      await message(String(e), { title: "Can't change the marker", kind: "error" });
    }
    setMarkerTick((t) => t + 1);
  }
  const nearestMarker = (frame: number) => {
    let best: number | null = null;
    for (const p of markersAt()) if (best === null || Math.abs(p - frame) < Math.abs(best - frame)) best = p;
    return best;
  };
  const prevMarker = (frame: number) => [...markersAt()].reverse().find((p) => p < frame) ?? null;
  const nextMarker = (frame: number) => markersAt().find((p) => p > frame) ?? null;
  /** The span between the markers around `frame` (the file's ends when there are none). */
  function selectBetween(frame: number) {
    const f = file();
    if (!f) return;
    const a = [...markersAt()].reverse().find((p) => p <= frame) ?? 0;
    const b = markersAt().find((p) => p > frame) ?? f.frames;
    if (b > a) {
      applyRange(a, b);
      selHead = null;
      void snapSelection(); // with Snap on, the edges go to zero crossings, as in tui-wave
    }
  }
  async function transients() {
    const id = active();
    if (id === null) return;
    flashThreshold();
    const [info] = await api.markersAtTransients(id, threshold());
    updateInfo(info);
    setMarkerTick((t) => t + 1);
  }
  async function risingEdgeJump(forward: boolean) {
    const id = active();
    if (id === null) return;
    flashThreshold();
    const at = await api.risingEdge(id, cursor(), forward, threshold());
    if (at !== null) moveCursor(at);
  }
  /** Dragging a marker by its flag or line (decided 2026-12-09); snaps with Snap on. */
  function startMarkerDrag(e: MouseEvent, position: number) {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const rect = lanesBox.getBoundingClientRect();
    let moved = false;
    setDragMarker({ from: position, at: position });
    const move = (ev: MouseEvent) => {
      moved = true;
      const x = Math.max(0, Math.min(waveW(), ev.clientX - rect.left - GUTTER));
      setDragMarker({ from: position, at: frameAtX(x) });
    };
    const up = async () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      const d = dragMarker();
      let to = d?.at ?? position;
      const f = file();
      if (moved && snap() && f) to = (await api.snapRange(f.buffer, to, to + 1))[0];
      setDragMarker(null);
      if (moved && to !== position) await markerOp("move", position, null, to);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  }

  function ampZoom(factor: number) {
    setVZoom(Math.max(1, Math.min(1000, ampScale() * factor)));
    setFitAmp(false);
  }

  function cycleFile(dir: 1 | -1) {
    const list = buffers();
    if (list.length < 2) return;
    const i = list.findIndex((b) => b.buffer === active());
    void switchTo(list[(i + dir + list.length) % list.length].buffer);
  }

  // ---- editing (M1′ C, decided 2026-12-09) ----------------------------------------------------

  const [clip, setClip] = createSignal<api.ClipboardInfo | null>(null);
  const hasSelection = () => !!file() && selection() !== null;
  /** The engine sees the selection and cursor the user sees, before an edit reads them. */
  async function syncSelection(id: BufferId) {
    const sel = selection();
    await api.setSelection(id, cursor(), sel ? Math.min(sel.start, sel.end) : null, sel ? Math.max(sel.start, sel.end) : null);
  }
  async function copySel() {
    const id = active();
    if (id === null || !hasSelection()) return;
    await syncSelection(id);
    await api.editCopy(id);
    setClip(await api.clipboardInfo());
  }
  async function removeSel(cut: boolean) {
    const id = active();
    const sel = selection();
    if (id === null || !sel) return;
    await stop();
    await syncSelection(id);
    try {
      updateInfo(await api.editRemove(id, cut));
    } catch (e) {
      await message(String(e), { title: cut ? "Can't cut" : "Can't delete", kind: "error" });
      return;
    }
    if (cut) setClip(await api.clipboardInfo());
    setCursor(Math.min(sel.start, sel.end));
    setSelection(null);
  }
  /** The Paste panel, when the clipboard's rate or channel count differs from the file's. */
  const [pastePanel, setPastePanel] = createSignal<{ clip: api.ClipboardInfo; file: BufferInfo; done: (r: { resample: boolean; routing: api.PasteSource[] | null } | null) => void } | null>(null);
  async function paste() {
    const id = active();
    const f = file();
    const c = await api.clipboardInfo();
    setClip(c);
    if (id === null || !f || !c) return;
    let choice: { resample: boolean; routing: api.PasteSource[] | null } = { resample: false, routing: null };
    if (c.sampleRate !== f.sampleRate || c.channels !== f.channels) {
      const r = await new Promise<{ resample: boolean; routing: api.PasteSource[] | null } | null>((done) => setPastePanel({ clip: c, file: f, done }));
      setPastePanel(null);
      if (!r) return;
      choice = r;
    }
    const sel = selection();
    const at = sel ? Math.min(sel.start, sel.end) : cursor();
    const before = f.frames - (sel ? Math.abs(sel.end - sel.start) : 0);
    await stop();
    await syncSelection(id);
    try {
      const info = await api.editPaste(id, choice.resample, choice.routing);
      updateInfo(info);
      // Nothing selected afterwards; the cursor after the pasted audio (decided 2026-12-09).
      setSelection(null);
      setCursor(at + (info.frames - before));
    } catch (e) {
      await message(String(e), { title: "Can't paste", kind: "error" });
    }
  }
  async function newFile(channel: number | null) {
    const id = active();
    if (id === null) return;
    await syncSelection(id);
    try {
      const info = await api.newFileFrom(id, channel);
      setBuffers((list) => [...list, info]);
      await switchTo(info.buffer);
    } catch (e) {
      await message(String(e), { title: "Can't make a new file", kind: "error" });
    }
  }

  // ---- built-in processes (M1′ D, decided 2026-12-09) ----------------------------------------------

  const INSTANT = new Set(["builtin_reverse", "builtin_trim", "builtin_technical_fades"]);
  /** After a built-in's Apply: the edited file with its cursor and selection, or the new file. */
  async function builtinApplied(r: api.BuiltinApplied) {
    if (r.opened) {
      updateInfo(r.info);
      setBuffers((list) => [...list, r.opened!]);
      await switchTo(r.opened.buffer);
      return;
    }
    updateInfo(r.info);
    setCursor(r.cursor);
    setSelection(r.selection ? { start: r.selection[0], end: r.selection[1] } : null);
  }
  /** Opens a process in the panel; Reverse, Trim and Technical Fades apply at once instead. */
  async function pickProcess(key: string) {
    setBandsPanel(null);
    if (!INSTANT.has(key)) return setSelectedProcess(key);
    const id = active();
    if (id === null) return;
    await stop();
    await syncSelection(id);
    try {
      await builtinApplied(await api.applyBuiltin(id, key, [], false));
    } catch (e) {
      await message(String(e), { title: "Can't apply", kind: "error" });
    }
  }

  // ---- Pitch and Formants (M1′ L) ----
  function openBands(unit: "pitch" | "frequency") {
    const f = file();
    if (!f) return;
    if (f.streamed) return note(STREAM_NOTE(unit === "pitch" ? "Extract Formants (Pitch Bands)" : "Extract Formants (Frequency Bands)"));
    setSelectedProcess(null);
    setSelectedData(null);
    setBandsPanel(unit);
  }
  /** Extraction runs on the selection (whole file without one), first channel. */
  async function extractData(what: "pitch" | "formants", bands: "pitch" | "frequency" | null, count: number | null, label: string) {
    const f = file();
    if (!f) return;
    if (f.streamed) return note(STREAM_NOTE(label));
    await syncSelection(f.buffer);
    try {
      const job = await api.dataExtract(f.buffer, what, bands, count, label);
      jobStore.track(job, label, f.name, false);
    } catch (e) {
      await message(String(e), { title: label, kind: "error" });
    }
  }
  async function freezeSnapshot() {
    const f = file();
    const label = "Freeze Formant Snapshot at Cursor";
    if (!f) return;
    if (f.streamed) return note(STREAM_NOTE(label));
    try {
      const job = await api.dataFreezeSnapshot(f.buffer, cursor() / f.sampleRate, label);
      jobStore.track(job, label, f.name, false);
    } catch (e) {
      await message(String(e), { title: label, kind: "error" });
    }
  }
  async function loadCurve() {
    const path = await open({ multiple: false, filters: [{ name: "Pitch curves", extensions: ["txt", "brk"] }] });
    if (typeof path !== "string") return;
    try {
      const row = await api.curveLoad(path, active());
      await refreshData();
      setSelectedData(row.id);
    } catch (e) {
      await message(String(e), { title: "Load Pitch Curve", kind: "error" });
    }
  }
  /** Picks a curve or formant row: its file becomes the active one. */
  async function selectData(id: api.DataId) {
    const row = dataRows().find((d) => d.id === id);
    if (!row) return;
    if (row.parent !== null && row.parent !== active()) await switchTo(row.parent);
    setSelectedProcess(null);
    setBandsPanel(null);
    setSelectedData(id);
  }
  async function renameData(id: api.DataId, name: string) {
    try {
      await api.dataRename(id, name);
      await refreshData();
    } catch (e) {
      note(String(e));
    }
  }
  async function saveCurveAs(id: api.DataId): Promise<boolean> {
    const row = dataRows().find((d) => d.id === id);
    if (!row) return false;
    const path = await saveDialog({ defaultPath: row.path ?? `${lastSaveFolder ? lastSaveFolder + "/" : ""}${row.name}.txt`, filters: [{ name: "Pitch curves", extensions: ["txt"] }] });
    if (!path) return false;
    try {
      await api.curveSave(id, path);
      await refreshData();
      return true;
    } catch (e) {
      await message(String(e), { title: "Save Curve", kind: "error" });
      return false;
    }
  }
  /** Close on a curve or formant row; an edited curve asks first (decided 2026-12-10). */
  async function closeData(id: api.DataId): Promise<boolean> {
    const row = dataRows().find((d) => d.id === id);
    if (!row) return true;
    if (row.kind === "curve" && row.dirty) {
      const r = await message(`Save changes to ${row.name}?`, { title: `Close ${row.name}?`, kind: "warning", buttons: { yes: "Save", no: "Don't save", cancel: "Cancel" } });
      if (r === "Yes" || r === "Save") {
        if (!(await saveCurveAs(id))) return false;
      } else if (!(r === "No" || r === "Don't save")) return false;
    }
    await api.dataClose(id);
    if (selectedData() === id) setSelectedData(null);
    await refreshData();
    return true;
  }
  /** Before a file closes: its edited curves ask. */
  async function closeChildren(buffer: BufferId): Promise<boolean> {
    for (const d of dataRows().filter((d) => d.parent === buffer)) {
      if (d.kind === "curve" && d.dirty && !(await closeData(d.id))) return false;
    }
    return true;
  }

  function builtinCommands(): Record<string, Command> {
    const out: Record<string, Command> = {};
    for (const k of BUILTIN_MENU) {
      if (k === "|") continue;
      out[`b:${k}`] = {
        label: BUILTIN_TITLE[k],
        keys: BUILTIN_KEYS[k] ? [BUILTIN_KEYS[k]] : undefined,
        run: () => void pickProcess(k),
        enabled: () =>
          hasFile() &&
          (k !== "builtin_trim" || selection() !== null) &&
          (k !== "builtin_mix_to_mono" || (file()?.channels ?? 0) >= 2) &&
          (k !== "builtin_mix_to_stereo" || (file()?.channels ?? 0) >= 3),
      };
    }
    return out;
  }

  // ---- saving (M1′ A, decided 2026-12-09) ---------------------------------------------------------

  /** Dither as last chosen per file (plain Save reuses it). */
  const ditherFor = new Map<BufferId, boolean>();
  const [saveAsPanel, setSaveAsPanel] = createSignal<{ name: string; bits: number; dither: boolean; done: (r: { bits: number; dither: boolean } | null) => void } | null>(null);
  const isWav = (p: string | null) => !!p && /\.wav$/i.test(p);
  const folderOf = (p: string) => p.replace(/[\\/][^\\/]*$/, "");

  /** Save As: the system dialog, then the Format / Dither panel. False if cancelled or failed. */
  async function saveFileAs(id: BufferId): Promise<boolean> {
    const info = buffers().find((b) => b.buffer === id);
    if (!info) return false;
    const stem = info.name.replace(/\.[^.]+$/, "");
    const folder = info.path ? folderOf(info.path) : (lastSaveFolder ?? "");
    const chosen = await saveDialog({ defaultPath: folder ? `${folder}/${stem}.wav` : `${stem}.wav`, filters: [{ name: "WAV", extensions: ["wav"] }] });
    if (!chosen) return false;
    const target = /\.wav$/i.test(chosen) ? chosen : `${chosen}.wav`;
    const fmt = await new Promise<{ bits: number; dither: boolean } | null>((done) =>
      setSaveAsPanel({ name: target.split(/[\\/]/).pop()!, bits: info.bitsPerSample === 16 || info.bitsPerSample === 24 ? info.bitsPerSample : 32, dither: ditherFor.get(id) ?? false, done }),
    );
    setSaveAsPanel(null);
    if (!fmt) return false;
    return writeFile(id, target, fmt.bits, fmt.dither);
  }
  let lastSaveFolder: string | null = null;
  async function writeFile(id: BufferId, path: string | null, bits: number | null, dither: boolean): Promise<boolean> {
    const info = buffers().find((b) => b.buffer === id);
    try {
      const saved = await api.saveBuffer(id, path, bits, dither);
      if (saved.buffer !== id) {
        // A streamed file's Save As reopens it as the new file (another buffer).
        setBuffers((list) => list.map((b) => (b.buffer === id ? saved : b)));
        if (saved.streamed) setLoading({ ...loading(), [saved.buffer]: 0 });
        setActive(null);
        await switchTo(saved.buffer);
      } else updateInfo(saved);
      ditherFor.set(id, dither);
      if (path) lastSaveFolder = folderOf(path);
      return true;
    } catch (e) {
      await message(`${info?.name ?? ""}: ${e}`, { title: "Can't save file", kind: "error" });
      return false;
    }
  }
  /** Save: in place, keeping the file's format; a file with no WAV path goes through Save As. */
  async function saveFile(id: BufferId): Promise<boolean> {
    const info = buffers().find((b) => b.buffer === id);
    if (!info) return false;
    if (!isWav(info.path)) return saveFileAs(id);
    return writeFile(id, null, null, ditherFor.get(id) ?? false);
  }
  // ---- export (M1′ B, decided 2026-12-10) ----
  const [exportPath, setExportPath] = createSignal<string | null>(null);
  const [regionsOpen, setRegionsOpen] = createSignal<string | null>(null);
  const [channelsOpen, setChannelsOpen] = createSignal<string | null>(null);
  /** A short note in the status bar ("Exported …"), gone after a few seconds. */
  const [statusNote, setStatusNote] = createSignal<string | null>(null);
  let noteTimer: ReturnType<typeof setTimeout> | undefined;
  function note(text: string) {
    setStatusNote(text);
    clearTimeout(noteTimer);
    noteTimer = setTimeout(() => setStatusNote(null), 5000);
  }
  async function exportFolder(): Promise<string> {
    const f = file();
    if (f?.path) return folderOf(f.path);
    return lastSaveFolder ?? (await homeDir());
  }
  async function startExport() {
    const f = file();
    if (!f) return;
    const stem = f.name.replace(/\.[^.]+$/, "");
    const chosen = await saveDialog({
      defaultPath: `${await exportFolder()}/${stem}.flac`,
      filters: [
        { name: "FLAC", extensions: ["flac"] },
        { name: "MP3", extensions: ["mp3"] },
      ],
    });
    if (!chosen) return;
    setExportPath(/\.(flac|mp3)$/i.test(chosen) ? chosen : `${chosen}.flac`);
  }

  async function saveAll() {
    for (const b of buffers().filter((x) => x.dirty)) await saveFile(b.buffer);
  }

  // ---- settings (M1′ M, decided 2026-12-10) ----
  const [settingsOpen, setSettingsOpen] = createSignal(false);
  const [keyOverrides, setKeyOverrides] = createSignal<Record<string, string[]>>({});
  void invoke<[{ keybindings: Record<string, string[]> }, string]>("settings_get").then(([v]) => setKeyOverrides(v.keybindings ?? {}));
  /** Unsaved files are asked about first, as on quit; false when cancelled. */
  async function settleAll(title: string): Promise<boolean> {
    const dirty = buffers().filter((b) => b.dirty).length;
    if (dirty === 0) return true;
    const r = await message(dirty === 1 ? "1 file has unsaved changes." : `${dirty} files have unsaved changes.`, {
      title,
      kind: "warning",
      buttons: { yes: "Save all", no: "Don't save", cancel: "Cancel" },
    });
    if (r === "Yes" || r === "Save all") {
      await saveAll();
      return !buffers().some((b) => b.dirty);
    }
    return r === "No" || r === "Don't save";
  }
  async function offerRestart() {
    const r = await message("Restart shinui to use the new paths?", { title: "Settings", kind: "info", buttons: { ok: "Restart", cancel: "Later" } });
    if (r !== "Ok" && r !== "Restart") return;
    if (!(await settleAll("Restart shinui?"))) return;
    await (await WebviewWindow.getByLabel("nodes"))?.destroy();
    await invoke("restart_app");
  }

  // ---- recorder (PLAN.md M1′ N, decided 2026-12-10) ------------------------------------------

  type RecCardBody =
    | { kind: "decision"; bufferName: string; closed: boolean }
    | { kind: "lost"; seconds: number }
    | { kind: "failed"; message: string }
    | { kind: "leftover"; path: string; seconds: number };
  type RecCard = RecCardBody & { id: number };
  const [recCardList, setRecCardList] = createSignal<RecCard[]>([]);
  let recCardId = 0;
  const addRecCard = (c: RecCardBody) => setRecCardList((l) => [...l, { ...c, id: ++recCardId }]);
  const dropRecCard = (id: number) => setRecCardList((l) => l.filter((c) => c.id !== id));

  function toggleRecordPanel() {
    if (!rec.panelOpen()) void rec.loadInputs();
    rec.setPanelOpen(!rec.panelOpen());
  }
  const armRecorder = () => rec.arm(file() ?? null);

  // Closing the panel releases the input, unless a take runs; then it is released after the take.
  createEffect(() => {
    if (!rec.panelOpen() && rec.armed() && !rec.taking()) void rec.disarm();
  });

  async function recStartStop() {
    if (rec.taking()) {
      await api.recorderControl("stop");
      return;
    }
    if (!rec.armed()) return;
    const t = rec.target();
    const id = active();
    if (t !== "new" && id === null) return;
    if (t === "replace" && !hasSelection()) return;
    await stop();
    if (id !== null) await syncSelection(id);
    try {
      const name = await api.recorderStart(t === "new" ? { kind: "new" } : { kind: t, buffer: id! }, rec.countIn(), rec.stopAfterOn() ? rec.stopAfter() : null);
      rec.setTakeLabel({ name, into: t !== "new" });
    } catch (e) {
      await message(String(e), { title: "Recording failed", kind: "error" });
    }
  }

  async function recPause() {
    const p = rec.status()?.phase.kind;
    if (p === "recording") await api.recorderControl("pause");
    else if (p === "paused") await api.recorderControl("resume");
  }

  async function onRecEvent(e: api.RecEvent) {
    if (e.kind === "inputLost") {
      await rec.disarm().catch(() => undefined);
      rec.setArmError(rec.inputName(rec.device()));
      return;
    }
    rec.takeEventArrived();
    if (e.kind === "failed") return addRecCard({ kind: "failed", message: e.message });
    if (e.kind === "decision") {
      addRecCard({ kind: "decision", bufferName: e.bufferName, closed: e.closed });
    } else {
      setBuffers(await api.listBuffers());
      if (e.newBuffer) {
        await switchTo(e.buffer);
      } else {
        await refresh(e.buffer);
        await switchTo(e.buffer);
        setSelection({ start: e.start, end: e.end });
        setCursor(e.start);
      }
    }
    if (e.reason === "inputLost") {
      addRecCard({ kind: "lost", seconds: e.seconds });
      rec.setArmError(rec.inputName(rec.device()));
    }
    if (!rec.panelOpen()) void rec.disarm();
  }

  onMount(() => {
    const un = api.onRecorder((e) => void onRecEvent(e));
    onCleanup(() => void un.then((f) => f()));
    void api.recorderLeftovers().then((list) => list.forEach((t) => addRecCard({ kind: "leftover", path: t.path, seconds: t.seconds })));
  });

  async function openedTake(info: BufferInfo | null) {
    if (!info) return;
    setBuffers(await api.listBuffers());
    await switchTo(info.buffer);
  }

  const recCards = () => (
    <For each={recCardList()}>
      {(c) => (
        <div class="card" classList={{ failure: c.kind === "failed" || c.kind === "lost" }} role="alert">
          <div class="card-text">
            {c.kind === "decision" ? (
              <>
                Recording finished, but <b>{c.bufferName}</b> {c.closed ? "was closed." : "was edited while it ran."}
              </>
            ) : c.kind === "lost" ? (
              <>Input lost; the take was kept ({rec.elapsed(c.seconds, 1, false)})</>
            ) : c.kind === "failed" ? (
              <>Recording failed: {c.message}</>
            ) : (
              <>Unfinished take found ({rec.elapsed(c.seconds, 1, false)})</>
            )}
          </div>
          <div class="card-buttons">
            {c.kind === "decision" ? (
              <>
                <button class="primary" onClick={async () => { dropRecCard(c.id); await openedTake(await api.recorderDecide(true)); }}>
                  Open as new buffer
                </button>
                <button onClick={() => { dropRecCard(c.id); void api.recorderDecide(false); }}>Discard</button>
              </>
            ) : c.kind === "leftover" ? (
              <>
                <button class="primary" onClick={async () => { dropRecCard(c.id); await openedTake(await api.recorderRecover(c.path, true)); }}>
                  Open
                </button>
                <button onClick={() => { dropRecCard(c.id); void api.recorderRecover(c.path, false); }}>Delete</button>
              </>
            ) : (
              <button onClick={() => dropRecCard(c.id)}>Dismiss</button>
            )}
          </div>
        </div>
      )}
    </For>
  );

  async function requestQuit() {
    if (rec.taking()) {
      const r = await message("A take is recording", {
        title: "Quit shinui?",
        kind: "warning",
        buttons: { yes: "Stop and keep", no: "Discard and quit", cancel: "Cancel" },
      });
      if (r === "Yes" || r === "Stop and keep") {
        const delivered = rec.nextTakeEvent();
        await api.recorderControl("stop");
        await Promise.race([delivered, new Promise((d) => setTimeout(d, 3000))]);
        setBuffers(await api.listBuffers());
      } else if (r === "No" || r === "Discard and quit") {
        await api.recorderControl("discard");
      } else return;
    }
    // Edited curves ask one by one, as on Close (decided 2026-12-10).
    for (const d of dataRows().filter((d) => d.kind === "curve" && d.dirty)) {
      if (!(await closeData(d.id))) return;
    }
    const dirty = buffers().filter((b) => b.dirty).length;
    if (dirty > 0) {
      const r = await message(dirty === 1 ? "1 file has unsaved changes." : `${dirty} files have unsaved changes.`, {
        title: "Quit shinui?",
        kind: "warning",
        buttons: { yes: "Save all", no: "Don't save", cancel: "Cancel" },
      });
      if (r === "Yes" || r === "Save all") {
        await saveAll();
        // A Save As cancelled on the way leaves that file unsaved: stay open rather than lose it.
        if (buffers().some((b) => b.dirty)) return;
      } else if (!(r === "No" || r === "Don't save")) return;
    }
    // The node window goes with the editor: it can't work without it.
    await (await WebviewWindow.getByLabel("nodes"))?.destroy();
    await getCurrentWindow().destroy();
  }

  async function about() {
    const version = await getVersion();
    await message(`shinui ${version}`, { title: "About shinui", kind: "info" });
  }

  const commands: Record<string, Command> = {
    open: { label: "Open…", keys: ["Ctrl+O"], run: () => void openDialog() },
    record: { label: "Record…", listLabel: "Record panel", keys: ["Ctrl+Shift+R"], run: () => toggleRecordPanel(), checked: rec.panelOpen },
    recArm: { label: "Arm input", keys: ["Shift+R"], run: () => void (rec.armed() ? rec.disarm() : armRecorder()), enabled: () => !rec.taking(), checked: rec.armed },
    recStartStop: { label: "Start or stop recording", keys: ["R"], run: () => void recStartStop(), enabled: () => rec.taking() || rec.armed() },
    save: { label: "Save", keys: ["Ctrl+S"], run: () => { const id = active(); if (id !== null) void saveFile(id); }, enabled: hasFile },
    reloadFile: { label: "Reload from Disk", run: () => { const id = active(); if (id !== null) void reloadFile(id); }, enabled: () => !!file() && file()!.path !== null },
    saveAs: { label: "Save As…", keys: ["Ctrl+Shift+S"], run: () => { const id = active(); if (id !== null) void saveFileAs(id); }, enabled: hasFile },
    saveAll: { label: "Save All", keys: ["Ctrl+Alt+S"], run: () => void saveAll(), enabled: () => buffers().some((b) => b.dirty) },
    exportFile: { label: "Export…", run: () => void startExport(), enabled: hasFile },
    exportRegions: { label: "Export Regions…", keys: ["Ctrl+Shift+E"], run: () => void exportFolder().then(setRegionsOpen), enabled: () => hasFile() && markerList().length > 0 },
    exportChannels: { label: "Export Channels…", run: () => void exportFolder().then(setChannelsOpen), enabled: hasFile },
    settings: { label: "Settings…", keys: ["Ctrl+,"], run: () => setSettingsOpen(true) },
    close: { label: "Close", keys: ["Ctrl+W"], run: () => { const id = active(); if (id !== null) void closeBuffer(id); }, enabled: hasFile },
    quit: { label: "Quit", keys: ["Ctrl+Q"], run: () => void requestQuit() },
    undo: { label: "Undo", keys: ["Ctrl+Z"], run: () => void stepHistory(false), enabled: () => !!file()?.canUndo },
    redo: { label: "Redo", keys: ["Ctrl+Shift+Z", "Ctrl+Y"], run: () => void stepHistory(true), enabled: () => !!file()?.canRedo },
    cut: { label: "Cut", keys: ["Ctrl+X"], run: () => void removeSel(true), enabled: hasSelection },
    copy: { label: "Copy", keys: ["Ctrl+C"], run: () => void copySel(), enabled: hasSelection },
    paste: { label: "Paste", keys: ["Ctrl+V"], run: () => void paste(), enabled: () => hasFile() && clip() !== null },
    deleteSel: { label: "Delete", keys: ["Del"], run: () => void removeSel(false), enabled: hasSelection },
    copyToNew: { label: "Copy to New File", keys: ["Ctrl+Shift+C"], run: () => void newFile(null), enabled: hasFile },
    newFromLeft: { label: "New File from Left Channel", run: () => void newFile(0), enabled: () => (file()?.channels ?? 0) >= 2 },
    newFromRight: { label: "New File from Right Channel", run: () => void newFile(1), enabled: () => (file()?.channels ?? 0) >= 2 },
    selectAll: { label: "Select all", keys: ["Ctrl+A"], run: () => { const f = file(); if (f && f.frames > 0) { setSelection({ start: 0, end: f.frames }); setCursor(0); } }, enabled: hasFile },
    selectNone: { label: "Select none", keys: ["Esc"], run: () => setSelection(null), enabled: () => selection() !== null },
    zoomIn: { label: "Zoom in", keys: ["Ctrl+=", "Up"], run: () => zoomBy(0.5), enabled: hasFile },
    zoomOut: { label: "Zoom out", keys: ["Ctrl+-", "Down"], run: () => zoomBy(2), enabled: hasFile },
    tallerLanes: { label: "Taller channels", keys: ["Ctrl+Shift+Up"], run: () => laneHeightBy(1.25), enabled: hasFile },
    shorterLanes: { label: "Shorter channels", keys: ["Ctrl+Shift+Down"], run: () => laneHeightBy(0.8), enabled: hasFile },
    chUp: { label: "Channel up", keys: [","], run: () => laneStep(-1), enabled: hasFile },
    chDown: { label: "Channel down", keys: ["."], run: () => laneStep(1), enabled: hasFile },
    chPageUp: { label: "Channel page up", keys: ["Shift+<"], run: () => laneStep(-Math.max(1, Math.floor(area().h / laneH()))), enabled: hasFile },
    chPageDown: { label: "Channel page down", keys: ["Shift+>"], run: () => laneStep(Math.max(1, Math.floor(area().h / laneH()))), enabled: hasFile },
    ampIn: { label: "Amplitude zoom in", keys: ["Shift+Up"], run: () => ampZoom(1.5), enabled: hasFile },
    ampOut: { label: "Amplitude zoom out", keys: ["Shift+Down"], run: () => ampZoom(1 / 1.5), enabled: hasFile },
    fitAmp: { label: "Fit amplitude to peak", keys: ["A"], run: () => setFitAmp(!fitAmp()), checked: fitAmp, enabled: hasFile },
    ruler: { label: "Time ruler", run: () => setShowRuler(!showRuler()), checked: showRuler },
    gradient: { label: "Gradient", run: () => setGradient(!gradient()), checked: gradient },
    snapZero: { label: "Snap to zero crossings", keys: ["Z"], run: () => setSnap(!snap()), checked: snap },
    loop: { label: "Loop", keys: ["L"], run: () => setLoop(!loop()), checked: loop },
    cursorFollows: { label: "Cursor follows playback", keys: ["I"], run: () => setCursorFollows(!cursorFollows()), checked: cursorFollows },
    viewFollows: { label: "View follows playback", keys: ["F"], run: () => setViewFollows(!viewFollows()), checked: viewFollows },
    mInsert: {
      label: "Insert Marker",
      keys: ["M"],
      // At the cursor; when a marker is already there, where the mouse is (user, 2026-12-09).
      run: () => {
        // While a take runs, into the take at the recording position (decided 2026-12-10).
        if (rec.taking()) return void api.recorderControl("marker");
        const at = markersAt().includes(cursor()) ? hoverFrame : cursor();
        if (at !== null) void markerOp("insert", at);
      },
      enabled: () => hasFile() || rec.taking(),
    },
    mDelete: { label: "Delete Marker", keys: ["Shift+M"], run: () => { const p = nearestMarker(cursor()); if (p !== null) void markerOp("delete", p); }, enabled: () => markerList().length > 0 },
    htInsert: {
      label: "Add Head/Tail Mark",
      keys: ["H"],
      // At the cursor; when a mark is already there, where the mouse is (as M).
      run: () => {
        const at = htList().includes(cursor()) ? hoverFrame : cursor();
        if (at !== null) void htOp("insert", at);
      },
      enabled: hasFile,
    },
    htDelete: { label: "Delete Head/Tail Mark", keys: ["Shift+H"], run: () => { const p = nearestHt(cursor()); if (p !== null) void htOp("delete", p); }, enabled: () => htList().length > 0 },
    htClear: { label: "Clear Head/Tail Marks", run: () => void htOp("clear", 0), enabled: () => htList().length > 0 },
    mRename: { label: "Rename Marker…", run: () => setRenaming(nearestMarker(cursor())), enabled: () => markerList().length > 0 },
    mPrev: { label: "Previous Marker", keys: ["["], run: () => { const p = prevMarker(cursor()); if (p !== null) moveCursor(p); }, enabled: () => markerList().length > 0 },
    mNext: { label: "Next Marker", keys: ["]"], run: () => { const p = nextMarker(cursor()); if (p !== null) moveCursor(p); }, enabled: () => markerList().length > 0 },
    // With no marker that way, to the file's start / end, as tui-wave does.
    mExtPrev: { label: "Extend Selection to Previous Marker", keys: ["Shift+{"], run: () => extendTo(prevMarker(headNow()) ?? 0), enabled: hasFile },
    mExtNext: { label: "Extend Selection to Next Marker", keys: ["Shift+}"], run: () => extendTo(nextMarker(headNow()) ?? file()?.frames ?? 0), enabled: hasFile },
    mBetween: { label: "Select Between Markers", run: () => selectBetween(cursor()), enabled: hasFile },
    mTransients: { label: `Markers at Transients (${threshold()} dB)`, keys: ["T"], run: () => void transients(), enabled: hasFile },
    mThrUp: { label: "Transient Threshold Up", keys: ["="], run: () => { setThreshold(threshold() + 1); flashThreshold(); }, enabled: hasFile },
    mThrDown: { label: "Transient Threshold Down", keys: ["-"], run: () => { setThreshold(threshold() - 1); flashThreshold(); }, enabled: hasFile },
    mEdgePrev: { label: "Previous Rising Edge", keys: ["\\"], run: () => void risingEdgeJump(false), enabled: hasFile },
    mEdgeNext: { label: "Next Rising Edge", keys: ["/"], run: () => void risingEdgeJump(true), enabled: hasFile },
    curLeft: { label: "Cursor left", keys: ["Left"], run: () => moveCursor(cursor() - step("col")), enabled: hasFile },
    curRight: { label: "Cursor right", keys: ["Right"], run: () => moveCursor(cursor() + step("col")), enabled: hasFile },
    curLeftFine: { label: "Cursor left one sample", keys: ["Alt+Left"], run: () => moveCursor(cursor() - 1), enabled: hasFile },
    curRightFine: { label: "Cursor right one sample", keys: ["Alt+Right"], run: () => moveCursor(cursor() + 1), enabled: hasFile },
    pageBack: { label: "Page back", keys: ["PageUp"], run: () => { const v = step("page"); clampView(viewStart() - v, fpp()); moveCursor(cursor() - v); }, enabled: hasFile },
    pageFwd: { label: "Page forward", keys: ["PageDown"], run: () => { const v = step("page"); clampView(viewStart() + v, fpp()); moveCursor(cursor() + v); }, enabled: hasFile },
    extLeft: { label: "Extend selection left", keys: ["Shift+Left"], run: () => extendTo(headNow() - step("col")), enabled: hasFile },
    extRight: { label: "Extend selection right", keys: ["Shift+Right"], run: () => extendTo(headNow() + step("col")), enabled: hasFile },
    extLeftFine: { label: "Extend selection left one sample", keys: ["Shift+Alt+Left"], run: () => extendTo(headNow() - 1), enabled: hasFile },
    extRightFine: { label: "Extend selection right one sample", keys: ["Shift+Alt+Right"], run: () => extendTo(headNow() + 1), enabled: hasFile },
    extStart: { label: "Extend selection to start", keys: ["Shift+Home"], run: () => extendTo(0), enabled: hasFile },
    extEnd: { label: "Extend selection to end", keys: ["Shift+End"], run: () => extendTo(file()?.frames ?? 0), enabled: hasFile },
    extPageBack: { label: "Extend selection one page back", keys: ["Shift+PageUp"], run: () => extendTo(headNow() - step("page")), enabled: hasFile },
    extPageFwd: { label: "Extend selection one page forward", keys: ["Shift+PageDown"], run: () => extendTo(headNow() + step("page")), enabled: hasFile },
    zoomSel: { label: "Zoom to selection", keys: ["Ctrl+E"], run: () => { const sel = selection(); if (sel) clampView(sel.start, (sel.end - sel.start) / waveW()); }, enabled: () => selection() !== null },
    fit: { label: "Fit whole file", keys: ["Ctrl+F"], run: () => { const f = file(); if (f) clampView(0, f.frames / waveW()); }, enabled: hasFile },
    sidebar: { label: "Files sidebar", keys: ["Ctrl+B"], run: () => setSidebar((v) => !v), checked: sidebar },
    playStop: { label: "Play / stop", keys: ["Space"], run: () => void playOrStop(), enabled: () => !!file()?.playbackAvailable && !rec.taking() },
    // While a take runs, P pauses the take (decided 2026-12-10).
    pause: {
      label: "Pause or resume (playback or take)",
      keys: ["P"],
      run: () => void (rec.taking() ? recPause() : togglePause()),
      enabled: () => rec.taking() || playState() !== "stopped",
    },
    goStart: { label: "Go to start", keys: ["Home"], run: () => goTo(0), enabled: hasFile },
    goEnd: { label: "Go to end", keys: ["End"], run: () => goTo(file()?.frames ?? 0), enabled: hasFile },
    nextFile: { label: "Next file", keys: ["Ctrl+Tab"], run: () => cycleFile(1), enabled: () => buffers().length > 1 },
    prevFile: { label: "Previous file", keys: ["Ctrl+Shift+Tab"], run: () => cycleFile(-1), enabled: () => buffers().length > 1 },
    shortcuts: {
      label: "Keyboard shortcuts",
      run: () => {
        setShortcutsPanel(true);
        setShortcutsFull(true);
      },
    },
    shortcutsPanel: { label: "Shortcuts panel", keys: ["Ctrl+/"], run: () => setShortcutsPanel(!shortcutsPanel()), checked: shortcutsPanel },
    ...builtinCommands(),
    browse: { label: "Browse processes…", keys: ["Ctrl+K"], run: () => setPaletteOpen(true) },
    help: { label: "Help", keys: ["F1"], run: toggleHelp, enabled: helpAvailable },
    nodeWindow: { label: "Node window", keys: ["Ctrl+Shift+N"], run: () => void openNodeWindow() },
    about: { label: "About shinui", run: () => void about() },
    checkUpdates: { label: "Check for updates", run: () => void checkNow(), enabled: updatesAvailable },
  };

  // The one-line shortcuts panel (decided 2026-12-15): the keys for what has focus, in short
  // words. A key read from a command follows Settings ▸ Keys.
  const [focusArea, setFocusArea] = createSignal<"wave" | "side" | "panel">("wave");
  onMount(() => {
    const where = (e: Event) => {
      const t = e.target as HTMLElement | null;
      setFocusArea(t?.closest?.("aside.files") ? "side" : t?.closest?.(".panel") ? "panel" : t?.closest?.(".keys-panel, .menubar, .menu-pop") ? focusArea() : "wave");
    };
    document.addEventListener("focusin", where);
    document.addEventListener("mousedown", where, true);
    onCleanup(() => {
      document.removeEventListener("focusin", where);
      document.removeEventListener("mousedown", where, true);
    });
  });
  const keyOf = (id: string, fallback: string) => {
    const k = commands[id]?.keys?.[0];
    return k ? showKey(k).replace("Left", "←").replace("Right", "→").replace("Up", "↑").replace("Down", "↓") : fallback;
  };
  const keyLine = (): [string, string][] => {
    if (selectedData() !== null)
      return [
        ["drag", "move"],
        ["double-click", "add"],
        ["right-click", "remove"],
        ["Del", "delete point"],
        [keyOf("undo", "Ctrl+Z"), "undo"],
        ["Esc", "done"],
      ];
    if (focusArea() === "side" && sidebarTab() === "browse")
      return [
        ["↑↓", "move"],
        ["Enter", "open"],
        ["Backspace", "up"],
        ["A", "audition"],
        ["F2", "rename"],
        ["Del", "trash"],
        ["type", "to filter"],
      ];
    if (focusArea() === "side" && sidebarTab() === "files")
      return [
        ["↑↓", "switch"],
        ["F2", "rename"],
        ["Del", "trash"],
        [keyOf("save", "Ctrl+S"), "save"],
        [keyOf("close", "Ctrl+W"), "close"],
      ];
    if (focusArea() === "panel")
      return [
        [keyOf("playStop", "Space"), "preview"],
        ["Esc", "close"],
        [keyOf("browse", "Ctrl+K"), "processes"],
      ];
    return [
      [keyOf("playStop", "Space"), "play"],
      ["←→", "move"],
      ["↑↓", "zoom"],
      ["Shift+←→", "select"],
      [keyOf("mInsert", "M"), "marker"],
      ["[ ]", "jump"],
      [keyOf("htInsert", "H"), "head/tail"],
      [keyOf("mTransients", "T"), "transients"],
      [keyOf("snapZero", "Z"), "snap"],
      [keyOf("loop", "L"), "loop"],
      ["Ctrl+X/C/V", "cut/copy/paste"],
      [keyOf("undo", "Ctrl+Z"), "undo"],
      [keyOf("browse", "Ctrl+K"), "processes"],
    ];
  };
  // Menus as in the mockup (2026-12-07). Items appear only once they work; Process comes with M2.
  // Your own key assignments (Settings ▸ Keys) override the defaults.
  const defaultKeys: Record<string, string[]> = {};
  for (const [id, c] of Object.entries(commands)) {
    defaultKeys[id] = c.keys ?? [];
    Object.defineProperty(c, "keys", { get: () => keyOverrides()[id] ?? defaultKeys[id], configurable: true });
    // On a streamed file only tui-wave's allowlist works; the rest is greyed.
    if (!STREAM_OK.has(id)) {
      const base = c.enabled;
      c.enabled = () => !streamed() && (base ? base() : true);
    }
    // While a curve's editor or a formant picture is open, the audio underneath isn't edited
    // (decided 2026-12-10): edits greyed; playback, zoom, navigation and file commands work.
    if (!DATA_VIEW_OK.has(id)) {
      const base = c.enabled;
      c.enabled = () => selectedData() === null && (base ? base() : true);
    }
    // Remove Empty Channels reads the summary's peaks: not until it has been read.
    if (id === "b:builtin_remove_empty_channels") {
      const base = c.enabled;
      c.enabled = () => (base ? base() : true) && !(file() && loading()[file()!.buffer] !== undefined);
    }
  }

  const menus: MenuDef[] = [
    { label: "File", mnemonic: "f", items: [{ command: "open" }, { dynamic: recentMenu }, { command: "record" }, { command: "recArm" }, { command: "recStartStop" }, { separator: true }, { command: "save" }, { command: "saveAs" }, { command: "saveAll" }, { command: "reloadFile" }, { separator: true }, { command: "exportFile" }, { command: "exportRegions" }, { command: "exportChannels" }, { separator: true }, { command: "settings" }, { separator: true }, { command: "close" }, { command: "quit" }] },
    {
      label: "Edit",
      mnemonic: "e",
      items: [
        { command: "undo" },
        { command: "redo" },
        { separator: true },
        { command: "cut" },
        { command: "copy" },
        { command: "paste" },
        { command: "deleteSel" },
        { separator: true },
        { command: "copyToNew" },
        { command: "newFromLeft" },
        { command: "newFromRight" },
        { separator: true },
        { command: "selectAll" },
        { command: "selectNone" },
        { command: "snapZero" },
      ],
    },
    {
      label: "View",
      mnemonic: "v",
      items: [
        { command: "zoomIn" },
        { command: "zoomOut" },
        { command: "zoomSel" },
        { command: "fit" },
        { separator: true },
        { command: "ampIn" },
        { command: "ampOut" },
        { command: "fitAmp" },
        { separator: true },
        { command: "tallerLanes" },
        { command: "shorterLanes" },
        { command: "chUp" },
        { command: "chDown" },
        { command: "chPageUp" },
        { command: "chPageDown" },
        { separator: true },
        { command: "ruler" },
        { command: "gradient" },
        { dynamic: themeMenu },
        { separator: true },
        { command: "sidebar" },
        { command: "shortcutsPanel" },
      ],
    },
    {
      label: "Play",
      mnemonic: "p",
      items: [
        { command: "playStop" },
        { command: "pause" },
        { separator: true },
        { command: "loop" },
        { command: "cursorFollows" },
        { command: "viewFollows" },
        { separator: true },
        { command: "goStart" },
        { command: "goEnd" },
      ],
    },
    {
      label: "Markers",
      mnemonic: "m",
      items: [
        { command: "mInsert" },
        { command: "mDelete" },
        { command: "mRename" },
        { separator: true },
        { command: "mPrev" },
        { command: "mNext" },
        { command: "mExtPrev" },
        { command: "mExtNext" },
        { command: "mBetween" },
        { separator: true },
        { command: "mTransients" },
        { command: "mThrUp" },
        { command: "mThrDown" },
        { command: "mEdgePrev" },
        { command: "mEdgeNext" },
        { separator: true },
        { command: "htInsert" },
        { command: "htDelete" },
        { command: "htClear" },
      ],
    },
    {
      label: "Process",
      mnemonic: "r",
      items: [
        // The node window first, then the built-ins in tui-wave's groups (decided 2026-12-09).
        { command: "nodeWindow" },
        { separator: true },
        ...BUILTIN_MENU.map((k) => (k === "|" ? { separator: true as const } : { command: `b:${k}` })),
        { separator: true },
        {
          dynamic: () => [
            {
              label: "Pitch and Formants",
              sub: [
                { label: "Extract Pitch Curve", run: () => void extractData("pitch", null, null, "Extract Pitch Curve") },
                { label: "Load Pitch Curve…", run: () => void loadCurve() },
                { label: "Extract Formants (Pitch Bands)…", run: () => openBands("pitch") },
                { label: "Extract Formants (Frequency Bands)…", run: () => openBands("frequency") },
                { label: "Freeze Formant Snapshot at Cursor", run: () => void freezeSnapshot() },
              ],
            },
          ],
        },
        { separator: true },
        { command: "browse" },
      ],
    },
    {
      label: "Window",
      mnemonic: "w",
      items: [
        { command: "nextFile" },
        { command: "prevFile" },
        { separator: true },
        { dynamic: () => buffers().map((b) => ({ label: b.name, run: () => void switchTo(b.buffer), checked: b.buffer === active() })) },
      ],
    },
    { label: "Help", mnemonic: "h", items: [{ command: "shortcuts" }, { command: "checkUpdates" }, { command: "about" }] },
  ];

  /** Opens the node window (M3), or brings it forward. A new patch starts on the active file. */
  async function openNodeWindow() {
    const existing = await WebviewWindow.getByLabel("nodes");
    if (existing) {
      await existing.unminimize();
      await existing.setFocus();
      return;
    }
    const id = active();
    new WebviewWindow("nodes", {
      url: id === null ? "index.html" : `index.html?buffer=${id}`,
      title: "Nodes — Untitled patch",
      width: 1440,
      height: 900,
      minWidth: 800,
      minHeight: 500,
      maximized: true,
      // The browser drags processes onto the canvas; native file drops would swallow that.
      dragDropEnabled: false,
    });
  }

  // Closing the window the OS way asks about unsaved changes too.
  onMount(() => {
    let unlistenClose: (() => void) | undefined;
    void getCurrentWindow()
      .onCloseRequested((e) => {
        if (buffers().some((b) => b.dirty) || dataRows().some((d) => d.kind === "curve" && d.dirty)) {
          e.preventDefault();
          void requestQuit();
        } else {
          void WebviewWindow.getByLabel("nodes").then((w) => w?.destroy());
        }
      })
      .then((u) => (unlistenClose = u));
    onCleanup(() => unlistenClose?.());
  });

  /** The dry side of a preview's A/B: the selection (or whole file), looped, from `offset` in. */
  async function playDry(offset: number) {
    const f = file();
    if (!f) return;
    await stop();
    const sel = selection();
    const [a, b] = sel ? [sel.start, sel.end] : [0, f.frames];
    await api.play(f.buffer, Math.min(b - 1, a + offset), null, [a, b]);
  }

  // ---- view ---------------------------------------------------------------------------------

  const isPlaying = () => playState() === "playing";
  const canPlay = () => !!file()?.playbackAvailable;

  return (
    <div class="app">
      <MenuBar onOpen={readRecentFiles} menus={menus} commands={commands} />
      <Show when={settingsOpen()}>
        <SettingsPanel
          commands={Object.entries(commands).map(([id, c]) => ({ id, label: c.label, defaults: defaultKeys[id] }))}
          overrides={keyOverrides()}
          toggles={[
            { label: "Gradient", get: gradient, set: setGradient },
            { label: "Time ruler", get: showRuler, set: setShowRuler },
            { label: "Snap to zero crossings", get: snap, set: setSnap },
            { label: "Loop", get: loop, set: setLoop },
            { label: "Cursor follows playback", get: cursorFollows, set: setCursorFollows },
            { label: "View follows playback", get: viewFollows, set: setViewFollows },
          ]}
          threshold={{ get: threshold, set: setThreshold }}
          updates={updatesAvailable() ? { label: "Check for updates at start", get: checkAtStart, set: setCheckAtStart } : undefined}
          onClose={() => setSettingsOpen(false)}
          onSaved={(keys, changed) => {
            setKeyOverrides(keys);
            setSettingsOpen(false);
            if (changed) void offerRestart();
          }}
          onReset={() => {
            setGradient(true);
            setShowRuler(true);
            setSnap(false);
            setLoop(false);
            setCursorFollows(false);
            setViewFollows(true);
            setThreshold(13);
            setCheckAtStart(true);
            setKeyOverrides({});
            setSettingsOpen(false);
            void offerRestart();
          }}
        />
      </Show>
      <Show when={exportPath() && file()}>
        <ExportPanel file={file()!} path={exportPath()!} onClose={() => setExportPath(null)} onDone={(t) => { setExportPath(null); note(t); }} />
      </Show>
      <Show when={regionsOpen() && file()}>
        <RegionsPanel file={file()!} folder={regionsOpen()!} onClose={() => setRegionsOpen(null)} onDone={(t) => { setRegionsOpen(null); note(t); }} />
      </Show>
      <Show when={channelsOpen() && file()}>
        <ChannelsPanel file={file()!} folder={channelsOpen()!} onClose={() => setChannelsOpen(null)} onDone={(t) => { setChannelsOpen(null); note(t); }} />
      </Show>
      <Show when={pastePanel()}>
        {(p) => {
          const c = () => p().clip;
          const f = () => p().file;
          const rateDiffers = () => c().sampleRate !== f().sampleRate;
          const chDiffers = () => c().channels !== f().channels;
          const [resample, setResample] = createSignal(true);
          // Defaults by tui-wave's rule: mono into every channel; else channel by channel, and the
          // clipboard's first channel where it has fewer.
          const [routes, setRoutes] = createSignal<api.PasteSource[]>(
            Array.from({ length: f().channels }, (_, i) => ({ clip: c().channels === 1 ? 0 : i < c().channels ? i : 0 })),
          );
          const keyOf = (r: api.PasteSource) => (typeof r === "string" ? r : `c${r.clip}`);
          const options = () => [
            ...Array.from({ length: c().channels }, (_, i) => ({ value: `c${i}`, label: `Clip ${i + 1}` })),
            ...(c().channels > 1 ? [{ value: "all", label: c().channels === 2 ? "L + R" : "All (sum)" }] : []),
            { value: "silence", label: "Silence" },
          ];
          const fromKey = (k: string): api.PasteSource => (k === "all" || k === "silence" ? k : { clip: Number(k.slice(1)) });
          const kHz = (r: number) => `${+(r / 1000).toFixed(2)} kHz`;
          const ok = () => p().done({ resample: rateDiffers() && resample(), routing: chDiffers() ? routes() : null });
          return (
            <div
              class="modal-veil"
              onKeyDown={(e) => {
                if (e.key === "Enter" && !(e.target as HTMLElement).closest(".choice-field, .choice-list")) ok();
                if (e.key === "Escape") p().done(null);
                e.stopPropagation();
              }}
            >
              <div class="modal-card" role="dialog" aria-label="Paste">
                <h2>Paste</h2>
                <div class="modal-file">
                  Clipboard: {kHz(c().sampleRate)}, {c().channels} ch
                  <br />
                  This file: {kHz(f().sampleRate)}, {f().channels} ch
                </div>
                <Show when={rateDiffers()}>
                  <div class="prm">
                    <div class="prm-label">
                      <span>Sample rate</span>
                    </div>
                    <div class="seg" role="radiogroup" aria-label="Sample rate">
                      <button role="radio" aria-checked={resample()} classList={{ on: resample() }} onClick={() => setResample(true)}>
                        Resample
                      </button>
                      <button role="radio" aria-checked={!resample()} classList={{ on: !resample() }} onClick={() => setResample(false)}>
                        Paste as is
                      </button>
                    </div>
                  </div>
                </Show>
                <Show when={chDiffers()}>
                  <div class="prm">
                    <div class="prm-label">
                      <span>Channels</span>
                    </div>
                    <div class="paste-routes">
                      <For each={routes()}>
                        {(r, i) => (
                          <div class="prm-oneline">
                            <span>Ch {i() + 1} ←</span>
                            <ChoiceField
                              label={`Ch ${i() + 1}`}
                              options={options()}
                              value={keyOf(r)}
                              onChange={(k) => setRoutes((rs) => rs.map((x, j) => (j === i() ? fromKey(k) : x)))}
                            />
                          </div>
                        )}
                      </For>
                    </div>
                  </div>
                </Show>
                <div class="modal-buttons">
                  <button class="btn" onClick={() => p().done(null)}>
                    Cancel
                  </button>
                  <button class="btn primary-small" ref={(el) => setTimeout(() => el.focus())} onClick={ok}>
                    Paste
                  </button>
                </div>
              </div>
            </div>
          );
        }}
      </Show>
      <Show when={saveAsPanel()}>
        {(p) => {
          const [bits, setBits] = createSignal(p().bits);
          const [dither, setDither] = createSignal(p().dither);
          const ok = () => p().done({ bits: bits(), dither: bits() !== 32 && dither() });
          return (
            <div
              class="modal-veil"
              onKeyDown={(e) => {
                if (e.key === "Enter") ok();
                if (e.key === "Escape") p().done(null);
                e.stopPropagation();
              }}
            >
              <div class="modal-card" role="dialog" aria-label="Save As">
                <h2>Save As</h2>
                <div class="modal-file">{p().name}</div>
                <div class="prm">
                  <div class="prm-label">
                    <span>Format</span>
                  </div>
                  <div class="seg" role="radiogroup" aria-label="Format">
                    <For each={[16, 24, 32]}>
                      {(b) => (
                        <button role="radio" aria-checked={bits() === b} classList={{ on: bits() === b }} onClick={() => setBits(b)}>
                          {b === 32 ? "32-bit float" : `${b}-bit`}
                        </button>
                      )}
                    </For>
                  </div>
                </div>
                <label class="prm-check" classList={{ disabled: bits() === 32 }}>
                  <input type="checkbox" checked={bits() !== 32 && dither()} disabled={bits() === 32} onChange={(e) => setDither(e.currentTarget.checked)} />
                  Dither
                </label>
                <div class="modal-buttons">
                  <button class="btn" onClick={() => p().done(null)}>
                    Cancel
                  </button>
                  <button class="btn primary-small" ref={(el) => setTimeout(() => el.focus())} onClick={ok}>
                    Save
                  </button>
                </div>
              </div>
            </div>
          );
        }}
      </Show>
      <header class="toolbar">
        <button title="Open (Ctrl+O)" onClick={() => void openDialog()}>
          <FolderOpen size={16} /> <span>Open</span>
        </button>
        <button title="Save (Ctrl+S)" disabled={!file() || streamed()} onClick={() => { const id = active(); if (id !== null) void saveFile(id); }}>
          <Save size={16} /> <span>Save</span>
        </button>
        <div class="sep" />
        <button title="Undo (Ctrl+Z)" disabled={!file()?.canUndo} onClick={() => void stepHistory(false)}>
          <Undo2 size={16} /> <span>Undo</span>
        </button>
        <button title="Redo (Ctrl+Shift+Z)" disabled={!file()?.canRedo} onClick={() => void stepHistory(true)}>
          <Redo2 size={16} /> <span>Redo</span>
        </button>
        <div class="sep" />
        <button title="Play (Space)" disabled={!canPlay() || isPlaying() || rec.taking()}
          onClick={() => void (playState() === "paused" ? togglePause() : start())}>
          <Play size={16} /> <span>Play</span>
        </button>
        <button title="Pause (P)" disabled={!canPlay() || playState() === "stopped"}
          classList={{ active: playState() === "paused" }} onClick={() => void togglePause()}>
          <Pause size={16} /> <span>Pause</span>
        </button>
        <button title="Stop (Space)" disabled={!canPlay() || playState() === "stopped"} onClick={() => void stop()}>
          <Square size={16} /> <span>Stop</span>
        </button>
        <button title="Loop (L)" class="toggle" classList={{ on: loop() }} aria-pressed={loop()} onClick={() => setLoop(!loop())}>
          <Repeat size={16} /> <span>Loop</span>
        </button>
        <button title="Record panel (Ctrl+Shift+R)" classList={{ recording: rec.taking(), active: rec.panelOpen() && !rec.taking() }} onClick={() => toggleRecordPanel()}>
          <span class="rec-dot">●</span> <span>Record</span>
          <Show when={rec.taking()}>
            <span>{rec.elapsed(rec.status()?.frames ?? 0, rec.status()?.rate ?? 1, false)}</span>
          </Show>
        </button>
        <div class="sep" />
        <button title="Node window (Ctrl+Shift+N)" onClick={() => void openNodeWindow()}>
          <Workflow size={16} /> <span>Nodes</span>
        </button>
      </header>

      <div class="body">
      <Show when={sidebar()}>
        <aside class="files">
          <div class="side-tabs" role="tablist">
            <button role="tab" aria-selected={sidebarTab() === "files"} classList={{ on: sidebarTab() === "files" }} onClick={() => setSidebarTab("files")}>
              Open{buffers().length > 0 ? ` ${buffers().length}` : ""}
            </button>
            <button role="tab" aria-selected={sidebarTab() === "browse"} classList={{ on: sidebarTab() === "browse" }} onClick={() => setSidebarTab("browse")}>
              Browse
            </button>
            <button role="tab" aria-selected={sidebarTab() === "processes"} classList={{ on: sidebarTab() === "processes" }} onClick={() => setSidebarTab("processes")}>
              Processes
            </button>
          </div>
          <Switch>
            <Match when={sidebarTab() === "files"}>
              <Files
                buffers={buffers()}
                active={active()}
                onSelect={(id) => { setSelectedData(null); void switchTo(id); }}
                onClose={(id) => void closeBuffer(id)}
                onSave={(id) => void saveFile(id)}
                onSaveAs={(id) => void saveFileAs(id)}
                onRename={(id, name) => void renameFile(id, name)}
                onReload={(id) => void reloadFile(id)}
                onTrash={(id) => void trashOpenFile(id)}
                onDone={() => (document.activeElement as HTMLElement | null)?.blur()}
                data={dataRows()}
                selectedData={selectedData()}
                onSelectData={(id) => void selectData(id)}
                onRenameData={(id, name) => void renameData(id, name)}
                onCloseData={(id) => void closeData(id)}
                onSaveCurve={(id) => void saveCurveAs(id)}
              />
            </Match>
            <Match when={sidebarTab() === "browse"}>
              <Browse
                onOpen={(p) => void openPath(p)}
                beforeTrash={closeOpenAt}
                onRenamed={() => void api.listBuffers().then(setBuffers)}
                onNote={note}
              />
            </Match>
            <Match when={sidebarTab() === "processes"}>
              <Browser selected={selectedProcess()} onPick={(k) => void pickProcess(k)} />
            </Match>
          </Switch>
        </aside>
      </Show>
      <div class="main" classList={{ "no-ruler": !showRuler() }}>
      <div class="overview" onMouseDown={onOverviewDown}>
        <canvas ref={overviewCanvas} />
      </div>

      <canvas class="ruler" classList={{ hidden: !showRuler() }} ref={rulerCanvas} />
      {/* Marker flags, over the ruler row (or the lanes' top when the ruler is hidden). */}
      <div class="marker-flags" style={{ left: `${GUTTER}px`, width: `${waveW()}px` }}>
        <For each={markerList()}>
          {(m) => {
            const pos = () => {
              const d = dragMarker();
              return d && d.from === m.position ? d.at : m.position;
            };
            const x = () => xOfFrame(pos());
            return (
              <Show when={x() >= -200 && x() <= waveW()}>
                <div
                  class="marker-flag"
                  style={{ left: `${x()}px` }}
                  title={m.label}
                  onMouseDown={(e) => startMarkerDrag(e, m.position)}
                  onDblClick={(e) => {
                    e.stopPropagation();
                    setRenaming(m.position);
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    setFlagMenu({ position: m.position, x: e.clientX, y: e.clientY });
                  }}
                >
                  <Show when={renaming() === m.position} fallback={<span>{m.label}</span>}>
                    <input
                      class="marker-rename"
                      value={m.label}
                      aria-label="Marker name"
                      ref={(el) => setTimeout(() => { el.focus(); el.select(); })}
                      onMouseDown={(e) => e.stopPropagation()}
                      onKeyDown={(e) => {
                        e.stopPropagation();
                        if (e.key === "Enter") {
                          const v = e.currentTarget.value.trim();
                          setRenaming(null);
                          if (v && v !== m.label) void markerOp("rename", m.position, v);
                        }
                        if (e.key === "Escape") setRenaming(null);
                      }}
                      onBlur={() => setRenaming(null)}
                    />
                  </Show>
                </div>
              </Show>
            );
          }}
        </For>
      </div>
      {/* An analysis's findings, dashed, before they are added as markers (2026-12-10). */}
      <div class="marker-flags finding-flags" style={{ left: `${GUTTER}px`, width: `${waveW()}px` }}>
        <For each={findings() ?? []}>
          {([at, name]) => (
            <Show when={xOfFrame(at) >= -200 && xOfFrame(at) <= waveW()}>
              <div class="marker-flag finding-flag" style={{ left: `${xOfFrame(at)}px` }} title={name}>
                <span>{name}</span>
              </div>
            </Show>
          )}
        </For>
      </div>
      {/* Head/tail labels, one row below the marker flags (decided 2026-12-10). */}
      <div class="ht-flags" style={{ left: `${GUTTER}px`, width: `${waveW()}px` }}>
        <For each={htList()}>
          {(p, i) => {
            const pos = () => {
              const d = dragHt();
              return d && d.from === p ? d.at : p;
            };
            const x = () => xOfFrame(pos());
            return (
              <Show when={x() >= -60 && x() <= waveW()}>
                <div
                  class="ht-flag"
                  style={{ left: `${x()}px` }}
                  onMouseDown={(e) => startHtDrag(e, p)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    setHtMenu({ position: p, x: e.clientX, y: e.clientY });
                  }}
                >
                  {htLabel(i())}
                </div>
              </Show>
            );
          }}
        </For>
      </div>
      <Show when={htMenu()}>
        {(hm) => (
          <RowMenu x={hm().x} y={hm().y} onClose={() => setHtMenu(null)} items={[{ label: "Delete", run: () => void htOp("delete", hm().position) }]} />
        )}
      </Show>
      <Show when={flagMenu()}>
        {(fm) => (
          <div class="flag-menu menu-pop" style={{ left: `${fm().x}px`, top: `${fm().y}px` }} onMouseLeave={() => setFlagMenu(null)}>
            <button class="menu-item" onClick={() => { setRenaming(fm().position); setFlagMenu(null); }}>
              <span class="menu-check" />
              <span class="menu-label">Rename…</span>
              <span class="menu-keys" />
            </button>
            <button class="menu-item" onClick={() => { void markerOp("delete", fm().position); setFlagMenu(null); }}>
              <span class="menu-check" />
              <span class="menu-label">Delete</span>
              <span class="menu-keys" />
            </button>
          </div>
        )}
      </Show>

      <div
        class="lanes"
        ref={lanesBox}
        onWheel={onWheel}
        onMouseDown={onLanesDown}
        onMouseMove={(e) => {
          const x = e.clientX - lanesBox.getBoundingClientRect().left - GUTTER;
          hoverFrame = x >= 0 && x <= waveW() ? frameAtX(x) : null;
        }}
        onMouseLeave={() => (hoverFrame = null)}
        onDblClick={(e) => {
          // Selects between the markers around that point (decided 2026-12-09).
          const x = e.clientX - lanesBox.getBoundingClientRect().left - GUTTER;
          if (x >= 0 && x <= waveW()) selectBetween(frameAtX(x));
        }}
      >
        <canvas class="wave" ref={waveCanvas} />
        <canvas class="overlay" ref={overlayCanvas} style={{ left: `${GUTTER}px` }} />
        <div class="vscroll" ref={scrollbar} onScroll={() => setLaneScroll(scrollbar.scrollTop)}
          onMouseDown={(e) => e.stopPropagation()}>
          <div style={{ height: `${Math.max(totalH(), area().h)}px` }} />
        </div>
        <Show when={!file() && !selectedRow()}>
          <div class="empty">Drop an audio file here, or press Ctrl+O</div>
        </Show>
        <Show when={selectedRow()}>
          {(row) => {
            const rate = () => file()?.sampleRate ?? 48000;
            const x = (secs: number) => xOfFrame(secs * rate());
            return row().kind === "curve" ? (
              <CurveGraph ed={curveEd} left={GUTTER} width={waveW()} height={area().h} x={x} secs={(px) => frameAtX(px) / rate()} />
            ) : (
              <FormantPicture row={row()} left={GUTTER} width={waveW()} height={area().h} x={x} />
            );
          }}
        </Show>
        <Show when={file() && loading()[file()!.buffer] !== undefined}>
          {(() => {
            const pct = () => Math.floor((loading()[file()!.buffer] ?? 0) * 100);
            return (
              <div class="stream-loading" onMouseDown={(e) => e.stopPropagation()}>
                <div>Reading {file()!.name}… {pct()}%</div>
                <div class="stream-bar"><div style={{ width: `${pct()}%` }} /></div>
                <button onClick={() => void api.cancelStream(file()!.buffer)}>Cancel</button>
              </div>
            );
          })()}
        </Show>
        <Show when={autoEdit()}>
          {(a) => (
            <AutomationEditor
              spec={a().spec}
              x0={GUTTER + xOfFrame(processRange()[0])}
              x1={GUTTER + xOfFrame(processRange()[1])}
              width={area().w}
              height={area().h}
              tick={niceStep((80 * fpp()) / (file()?.sampleRate ?? 48000))}
              onDone={(points) => a().done({ kind: "done", points })}
              onCancel={() => a().done({ kind: "cancel" })}
              onRemove={() => a().done({ kind: "remove" })}
            />
          )}
        </Show>
        <Show when={markerEdit()}>
          {(m) => (
            <MarkerEditor
              spec={m().spec}
              x0={GUTTER + xOfFrame(processRange()[0])}
              x1={GUTTER + xOfFrame(processRange()[1])}
              width={area().w}
              height={area().h}
              tick={niceStep((80 * fpp()) / (file()?.sampleRate ?? 48000))}
              onDone={(list) => m().done(list)}
              onCancel={() => m().done(null)}
            />
          )}
        </Show>
        <Show when={arcsEdit()}>
          {(a) => <ArcsEditor spec={a().spec} width={area().w} height={area().h} onDone={(r) => a().done(r)} onCancel={() => a().done(null)} />}
        </Show>
        <Show when={lanesEdit()}>
          {(l) => {
            // Read once: `l()` throws once the editor has closed, and x0/x1 are read reactively.
            const own = !!l().spec.ownAxis;
            return (
              <LanesEditor
                spec={l().spec}
                x0={own ? GUTTER : GUTTER + xOfFrame(processRange()[0])}
                x1={own ? area().w - 24 : GUTTER + xOfFrame(processRange()[1])}
                width={area().w}
                height={area().h}
                onDone={(r) => l().done(r)}
                onCancel={() => l().done(null)}
              />
            );
          }}
        </Show>
        <Show when={picture()}>
          {(pic) => <PictureViewer url={pic().url} title={pic().title} pages={pic().pages} onClose={() => setPicture(null)} />}
        </Show>
        <Show when={tableEdit()}>
          {(t) => (
            <TableEditor
              spec={t().spec}
              x0={GUTTER + xOfFrame(processRange()[0])}
              x1={GUTTER + xOfFrame(processRange()[1])}
              width={area().w}
              height={area().h}
              onDone={(rows) => t().done(rows)}
              onCancel={() => t().done(null)}
            />
          )}
        </Show>
      </div>
      </div>
      <Show when={selectedRow()?.kind === "curve"}>
        <CurvePanel ed={curveEd} helpKey={keyOf("help", "")} onSave={() => { const id = selectedData(); if (id !== null) void saveCurveAs(id); }} onDone={() => setSelectedData(null)} />
      </Show>
      <Show when={bandsPanel()}>
        {(unit) => (
          <BandsPanel
            unit={unit()}
            onClose={() => setBandsPanel(null)}
            onExtract={(n) => {
              const u = unit();
              setBandsPanel(null);
              void extractData("formants", u, n, u === "pitch" ? "Extract Formants (Pitch Bands)" : "Extract Formants (Frequency Bands)");
            }}
          />
        )}
      </Show>
      <Show when={rec.panelOpen() || (!selectedRow() && selectedProcess())}>
      <div class="right-col">
      <Show when={rec.panelOpen()}>
        <RecordPanel buffer={file() ?? null} hasSelection={hasSelection()} onStartStop={() => void recStartStop()} onPause={() => void recPause()} />
      </Show>
      <Show when={!selectedRow() && selectedProcess()}>
        {(key) => (
          <ProcessPanel
            processKey={key()}
            helpKey={keyOf("help", "")}
            buffer={file()}
            buffers={buffers()}
            selection={selection()}
            stopEditorPlayback={stop}
            playDry={playDry}
            editAutomation={editAutomation}
            editMarkers={editMarkers}
            editTable={editTable}
            editLanes={editLanes}
            editArcs={editArcs}
            playAfterApply={() => {
              // After Apply's result has replaced the selection (or opened as the current file).
              void stop().then(() => setTimeout(() => void start(), 300));
            }}
            showPicture={(url, title, pages) => {
              closeOverlays();
              setPicture({ url, title, pages });
            }}
            duration={(processRange()[1] - processRange()[0]) / (file()?.sampleRate ?? 48000)}
            onClose={() => setSelectedProcess(null)}
            onBuiltinApplied={(r) => void builtinApplied(r)}
            onOpened={(b) => {
              setBuffers((list) => [...list, b]);
              void switchTo(b.buffer);
            }}
            data={dataRows()}
            headTailCount={htList().length}
            markers={markersAt()}
            focusFile={(id) => void switchTo(id)}
            holdFocus={(on) => (holdFocus = Math.max(0, holdFocus + (on ? 1 : -1)))}
            showFindings={setFindings}
            onMarkersAdded={(info) => {
              updateInfo(info);
              setMarkerTick((t) => t + 1);
            }}
          />
        )}
      </Show>
      </div>
      </Show>
      </div>

      <Show when={shortcutsPanel()}>
        <div class="keys-panel" classList={{ full: shortcutsFull() }} role="region" aria-label="Keyboard shortcuts">
          <Show
            when={shortcutsFull()}
            fallback={
              <div class="keys-line">
                <span class="keys-items">
                  <For each={keyLine()}>
                    {([k, w]) => (
                      <span class="keys-item">
                        <span class="menu-keys">{k}</span> {w}
                      </span>
                    )}
                  </For>
                </span>
                <button class="keys-toggle" onClick={() => setShortcutsFull(true)}>All shortcuts</button>
                <button class="keys-x" aria-label="Hide the shortcuts panel" title="Hide (Ctrl+/)" onClick={() => setShortcutsPanel(false)}>×</button>
              </div>
            }
          >
            <div class="keys-head">
              <h2>Keyboard shortcuts</h2>
              <span class="keys-flex" />
              <button class="keys-toggle" onClick={() => setShortcutsFull(false)}>Less</button>
              <button class="keys-x" aria-label="Hide the shortcuts panel" title="Hide (Ctrl+/)" onClick={() => setShortcutsPanel(false)}>×</button>
            </div>
            <div class="keys-body shortcuts">
        <div class="shortcuts-grid">
          <For each={menus}>
            {(m) => (
              <section>
                <h3>{m.label}</h3>
                <For each={m.items.flatMap((it) => ("command" in it && (commands[it.command]?.keys?.length ?? 0) > 0 ? [commands[it.command]] : []))}>
                  {(c) => (
                    <div class="shortcut-row">
                      <span>{c.listLabel ?? c.label}</span>
                      <span class="menu-keys">{c.keys!.map(showKey).join(", ")}</span>
                    </div>
                  )}
                </For>
              </section>
            )}
          </For>
        </div>
        <div class="shortcuts-grid">
          <section>
            <h3>Other keys</h3>
            <For each={Object.values(commands).filter((c) => (c.keys?.length ?? 0) > 0 && !menus.some((m) => m.items.some((it) => "command" in it && commands[it.command] === c)))}>
              {(c) => (
                <div class="shortcut-row">
                  <span>{c.label}</span>
                  <span class="menu-keys">{c.keys!.map(showKey).join(", ")}</span>
                </div>
              )}
            </For>
          </section>
          <section>
            <h3>Mouse</h3>
            <For
              each={[
                ["Select", "Drag"],
                ["Extend the selection", "Shift+click"],
                ["Select between markers", "Double-click"],
                ["Move a marker", "Drag its flag or line"],
                ["Rename a marker", "Double-click its flag"],
                ["Marker menu", "Right-click its flag"],
                ["Zoom", "Wheel"],
                ["Scroll in time", "Shift+wheel"],
                ["Scroll the channels", "Ctrl+wheel"],
                ["Amplitude zoom", "Alt+wheel"],
              ]}
            >
              {([what, how]) => (
                <div class="shortcut-row">
                  <span>{what}</span>
                  <span class="menu-keys">{how}</span>
                </div>
              )}
            </For>
          </section>
          <section>
            <h3>In panels</h3>
            <For
              each={[
                ["Confirm", "Enter"],
                ["Close / cancel", "Esc"],
                ["Reset a number to its default", "Ctrl+click"],
              ]}
            >
              {([what, how]) => (
                <div class="shortcut-row">
                  <span>{what}</span>
                  <span class="menu-keys">{how}</span>
                </div>
              )}
            </For>
          </section>
        </div>
            </div>
          </Show>
        </div>
      </Show>
      <footer class="status">
        <Show when={themeError()}>
          <span class="status-flag status-error" title={themeError()!}>
            {themeError()}
          </span>
        </Show>
        <Show when={newVersion()}>
          {(v) => (
            <span class="status-flag update-note">
              shinui {v()} is out ·{" "}
              <button class="update-button" onClick={() => void runUpdate()}>
                Update
              </button>
            </span>
          )}
        </Show>
        <Show when={updateMessage()}>
          <span class="status-flag">{updateMessage()}</span>
        </Show>
        <Show when={file()}>
          {(f) => (
            <>
              <span>
                {f().sampleRate} Hz · {f().bitsPerSample}-bit · {f().channels} ch · {hms(f().frames, f().sampleRate)}
              </span>
              <Show when={f().streamed}>
                <span class="status-flag">Streamed, read-only</span>
              </Show>
              <Show when={snap()}>
                <span class="status-flag">Snap</span>
              </Show>
              <Show when={statusNote()}>
                <span class="status-flag">{statusNote()}</span>
              </Show>
              <Show when={thresholdFlash()}>
                <span class="status-flag">Transients {threshold()} dB</span>
              </Show>
              <JobsButton />
              <span class="right">
                Cursor {hms(cursor(), f().sampleRate)}
                <Show when={selection()}>
                  {(s) => (
                    <>
                      {"  ·  "}Selection {hms(s().start, f().sampleRate)} – {hms(s().end, f().sampleRate)} (
                      {hms(s().end - s().start, f().sampleRate)})
                    </>
                  )}
                </Show>
              </span>
            </>
          )}
        </Show>
      </footer>
      <Cards onOpened={(b) => void api.listBuffers().then((l) => { setBuffers(l); void switchTo(b); })} extra={recCards()} />
      <Show when={paletteOpen()}>
        <Palette onPick={(k) => void pickProcess(k)} onClose={() => setPaletteOpen(false)} />
      </Show>
    </div>
  );
}
