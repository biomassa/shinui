// The node window (M3, slice 1): a patch of Input, process, Mixer, Analyse/Resynthesise and
// Output nodes on a canvas, after the approved mockup (Patcher.dc.html) and the choices of
// 2026-12-08 (PLAN.md, M3). The engine checks the patch after every edit (`graph_check`) and
// renders it on Render, or the node being listened at, automatically.
import { batch, createEffect, createMemo, createSignal, For, Index, on, onCleanup, onMount, type JSX } from "solid-js";
import { Show } from "../Show";
import { createStore, produce, reconcile, unwrap } from "solid-js/store";
import { emitTo, listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { ask, message as dialog, open as openDialog, save as saveDialog } from "../dialog";
import { homeDir } from "@tauri-apps/api/path";
import { Headphones, Maximize2, Play, Search, Square } from "lucide-solid";
import * as api from "../api";
import type { BufferInfo, EngineEvent, ParamValue, ProcessDef, ProcessSummary } from "../api";
import { allProcesses, BACKEND_LABEL, byEngine, byTitle, favourites, headings, loadProcesses, search, setByEngine } from "../processes";
import EngineMark from "../EngineMark";
import ProcessStar, { ViewSwitch } from "../ProcessStar";
import ParamList, { labelOf, nodeParams, visibleParams } from "../ParamList";
import RowMenu, { type RowMenuItem } from "../RowMenu";
import CurveEditor from "./CurveEditor";
import MarkerLane from "./MarkerLane";
import { C, startTheme, themeMenu } from "../theme";
import { nearestFree } from "./place";
import { distanceTo, MARGIN, midpoint, routeAll, type Pt, type Rect, type Req, type Route } from "./route";
import BarField, { EnvBar } from "../BarField";
import ArcsEditor, { ArcsThumb, type Arc, type ArcsSpec } from "../ArcsEditor";
import { TableGrid, type TableColumn } from "../TableEditor";
import { invoke } from "@tauri-apps/api/core";
import ChoiceField from "../ChoiceField";
import PresetRow, { presetOptions } from "../PresetRow";
import BuiltinParams from "../BuiltinParams";
import * as jobStore from "../jobStore";
import { Cards } from "../Jobs";
import PictureViewer from "../PictureViewer";
import MenuBar from "../MenuBar";
import { matches, type Command, type MenuDef } from "../commands";
import { baseName, folderOf, parseFile, PATCH_EXT, readPatchFile, resolveInputs, textWithCurrentKeys, toFile, withCurrentKeys, writePatchFile } from "./file";
import {
  cacheUsage,
  clearCache,
  defaultValue,
  forgetResult,
  graphCheck,
  loadStash,
  message,
  MIXER_KEY,
  nextId,
  nodeProcessDef,
  renderPatch,
  resultBytes,
  resultPeaks,
  saveStash,
  starter,
  toWire,
  replaceTarget,
  type Check,
  type EnvRef,
  envName,
  ownName,
  type Kind,
  type NodeCheck,
  type Patch,
  type PEdge,
  type PNode,
  type PortType,
  type Problem,
  srcBuffer,
} from "./model";
import "./nodes.css";

const NODE_W = 260;
/** The Arrange choices, in the Edit menu, the canvas menu and the toolbar button (2026-12-20). */
const ARRANGE_ITEMS: { label: string; how: "lr" | "tb" | "tidy" }[] = [
  { label: "Flow left to right", how: "lr" },
  { label: "Flow top to bottom", how: "tb" },
  { label: "Tidy in place", how: "tidy" },
];
/** Settings shown inside a node; the rest are under "Edit all" (decided 2026-12-08). */
const SHOWN = 10;
const PORT_Y0 = 18;
const PORT_DY = 22;
const UNTITLED = "Untitled patch";
const nodeForm = (key: string) => invoke<{ def: ProcessDef; values: ParamValue[] } | null>("node_form", { key });
const FOLDER_KEY = "shinui.patchFolder";
const FFT_SIZES = [256, 512, 1024, 2048, 4096, 8192, 16384];
const OVERLAPS = [1, 2, 3, 4];
// Pitch curve green, formants mauve, snapshot mauve dashed (decided 2026-12-10).
/** Port and cable colours by type; they follow the theme. */
const TYPE_COLOR: Record<PortType, string> = {
  get audio() { return C.sky; },
  get spectral() { return C.peach; },
  get audioSet() { return C.sky; },
  get envelope() { return C.yellow; },
  get curve() { return C.green; },
  get formants() { return C.mauve; },
  get snapshot() { return C.mauve; },
};
/** Picture outlets and cables (decided 2026-12-09). */
const pictureColor = () => C.lavender;
/** A Praat drawing switch, by name: the core's `praat::plan::is_picture_toggle_name`. */
const isPictureToggleName = (name: string) => ["draw", "show", "visuali"].some((p) => name.toLowerCase().startsWith(p));
/** A drawing switch: by name, but never a toggle that opens a settings page (2026-12-14). */
const isPictureToggle = (p: { kind: string; name: string }) => p.kind === "toggle" && isPictureToggleName(p.name) && !(p as unknown as { praat_page_toggle?: boolean }).praat_page_toggle;
const BACKEND_COLOR: Record<string, string> = {
  get cdp() { return C.blue; },
  get praat() { return C.mauve; },
  get airwindows() { return C.teal; },
  get native() { return C.green; },
  get builtin() { return C.pink; },
};

/** What the larger curve editor edits: an Envelope module, or a setting's own curve. */
type CurveTarget = { module: number } | { own: [number, number] } | { bp: [number, number] } | { lane: [number, number] };
type Utility = "input" | "output" | "analyse" | "resynthesise" | "envelope" | "picture" | "extract_pitch" | "extract_formants" | "formant_snapshot";
type DragItem = { utility: Utility } | { key: string };

const NODE_BUILTINS = new Set(["builtin_reverse", "builtin_normalize", "builtin_gain", "builtin_fade_in", "builtin_fade_out", "builtin_high_pass", "builtin_mix_to_mono", "builtin_mix_to_stereo"]);

export default function NodeWindow() {
  /** Seed-0 nodes' variation (`Patch.variation`): kept between renders, new on each Render. */
  let variation = Math.floor(Math.random() * Number.MAX_SAFE_INTEGER);
  const params = new URLSearchParams(location.search);
  const startBuffer = params.get("buffer") !== null ? Number(params.get("buffer")) : null;
  const stash = loadStash();
  if (stash) {
    // Kept from before an update that renamed a process.
    stash.patch.nodes = withCurrentKeys(stash.patch.nodes);
    if (stash.saved) stash.saved = textWithCurrentKeys(stash.saved);
  }
  const [patch, setPatch] = createStore<Patch>(stash?.patch ?? starter(startBuffer));
  // A stashed zoom near 100 % comes back as exactly 100 %: text is sharpest there.
  const [view, setView] = createSignal(((v) => ({ ...v, zoom: Math.abs(v.zoom - 1) < 0.06 ? 1 : v.zoom }))(stash?.view ?? { x: 0, y: 0, zoom: 1 }));
  // The patch's file (slice 2): its path, and its contents as last saved or opened.
  const [path, setPath] = createSignal<string | null>(stash?.path ?? null);
  const [saved, setSaved] = createSignal<string | null>(stash?.saved ?? null);
  /** An imported chain's name, until the patch is saved under a name of its own. */
  const [chainName, setChainName] = createSignal<string | null>(stash?.chainName ?? null);
  const name = () => (path() ? baseName(path()!) : (chainName() ?? UNTITLED));
  const label = () => `Patch: ${name()}`;
  /** Unsaved changes; a never-saved patch with nodes counts as changed. */
  /** The patch as compared for unsaved changes: an "Active file" Input's file follows the editor
   * and isn't a change of the patch (2026-12-09). */
  const comparable = (p: Patch) =>
    JSON.stringify({
      ...p,
      nodes: p.nodes.map((n) => (n.kind.type === "input" && n.kind.follow ? { ...n, kind: { ...n.kind, source: { type: n.kind.source.type === "whole" ? "whole" : "selection" } } } : n)),
    });
  const dirty = () => (saved() === null ? patch.nodes.length > 0 : comparable(patch) !== saved());
  const [selected, setSelected] = createSignal<Set<number>>(new Set());
  const [selectedEdge, setSelectedEdge] = createSignal<number | null>(null);
  const [check, setCheck] = createSignal<Check>({ nodes: [], problems: [], warnings: [] });
  /** Nodes that finished rendering since the last check: "Cached" at once, not "Needs render"
   * for the moment until the check catches up (user report 2026-12-09). */
  const [justDone, setJustDone] = createSignal<Set<number>>(new Set());
  const [buffers, setBuffers] = createSignal<BufferInfo[]>([]);
  /** Pitch curves and formant data in OPEN, for Inputs (M1′ L). */
  const [dataRows, setDataRows] = createSignal<api.DataInfo[]>([]);
  const [defs, setDefs] = createStore<Record<string, ProcessDef>>({});
  const [progress, setProgress] = createStore<Record<number, number | null>>({});
  const [failures, setFailures] = createStore<Record<number, string>>({});
  const [listening, setListening] = createSignal<number | null>(null);
  const [note, setNote] = createSignal<string | null>(null);
  // Render feedback (decided 2026-12-09): overall progress on the Render button, "Rendering" and
  // then "Done" on Output nodes, and "Rendered → <file>" in the top bar until the patch changes.
  const [renderTotal, setRenderTotal] = createSignal(0);
  const [renderDone, setRenderDone] = createSignal(0);
  const [doneOutputs, setDoneOutputs] = createSignal<Set<number>>(new Set());
  const [doneNote, setDoneNote] = createSignal<string | null>(null);
  /** A mono-or-stereo node got more channels: offer the stereo mixer in front of it (decided
   * 2026-12-09, the user's wording). */
  const [channelOffer, setChannelOffer] = createSignal<number | null>(null);
  /** Nodes whose preview failed: not tried again until the patch changes (otherwise the check
   * after the failure starts it again, and the error blinks; user report 2026-12-09). */
  const [previewFailed, setPreviewFailed] = createSignal<Set<number>>(new Set());
  const [cache, setCache] = createSignal<[number, number]>([0, 0]);
  const [finder, setFinder] = createSignal<{ x: number; y: number; cx: number; cy: number } | null>(null);
  const [hoverProblem, setHoverProblem] = createSignal<string | null>(null);
  /** Our jobs: id → the nodes it renders and whether it's a preview. */
  const jobs = new Map<number, { targets: number[]; preview: boolean }>();
  const [running, setRunning] = createSignal(0);
  let playingKey: string | null = null;

  const node = (id: number) => patch.nodes.find((n) => n.id === id);
  const nodeCheck = (id: number): NodeCheck | undefined => check().nodes.find((n) => n.id === id);
  const summary = (key: string) => allProcesses().find((p) => p.key === key);
  const defKey = (key: string, inlets: number | null | undefined) => (key === MIXER_KEY ? `${key}#${inlets ?? 2}` : key);

  // ---- undo ---------------------------------------------------------------------------------

  const undoStack: string[] = [];
  const redoStack: string[] = [];
  let lastPush = 0;
  /** Records the patch before an edit. `coalesce`: edits within half a second count as one. */
  function remember(coalesce = false) {
    const now = Date.now();
    if (coalesce && now - lastPush < 500) {
      lastPush = now;
      return;
    }
    lastPush = now;
    undoStack.push(JSON.stringify(unwrap(patch)));
    if (undoStack.length > 200) undoStack.shift();
    redoStack.length = 0;
  }
  function step(back: boolean) {
    const from = back ? undoStack : redoStack;
    const to = back ? redoStack : undoStack;
    const s = from.pop();
    if (!s) return;
    to.push(JSON.stringify(unwrap(patch)));
    setPatch(reconcile(JSON.parse(s) as Patch));
    setSelected(new Set<number>());
    setSelectedEdge(null);
  }

  // ---- checking and the stash ---------------------------------------------------------------

  let checkTimer: number | undefined;
  let checkSeq = 0;
  function recheck(delay = 150) {
    clearTimeout(checkTimer);
    checkTimer = window.setTimeout(async () => {
      const seq = ++checkSeq;
      const c = await graphCheck({ ...toWire(unwrap(patch)), variation });
      if (seq === checkSeq) {
        batch(() => {
          setCheck(c);
          // Kept until a check says cached (an older check can arrive after the node finished).
          setJustDone((d) => new Set([...d].filter((id) => !c.nodes.find((x) => x.id === id)?.cached)));
        });
      }
    }, delay);
  }
  createEffect(
    on(
      () => JSON.stringify(patch),
      () => {
        saveStash({ patch: unwrap(patch), view: view(), path: path(), saved: saved(), chainName: chainName() });
        recheck();
      },
    ),
  );
  createEffect(on([view, path, saved, chainName], () => saveStash({ patch: unwrap(patch), view: view(), path: path(), saved: saved(), chainName: chainName() }), { defer: true }));
  createEffect(() => void getCurrentWindow().setTitle(`Nodes — ${name()}`));

  // Edits make a node's last failure stale.
  createEffect(on(() => JSON.stringify(patch), () => setFailures(reconcile({})), { defer: true }));

  // ---- mixer inlets: always one free one (decided 2026-12-08) --------------------------------

  createEffect(
    on(
      () => JSON.stringify(patch.edges) + patch.nodes.length,
      () => {
        for (const n of patch.nodes) {
          if (n.kind.type !== "process" || n.kind.key !== MIXER_KEY) continue;
          const used = patch.edges.filter((e) => e.to === n.id && e.param === undefined).reduce((m, e) => Math.max(m, e.inlet + 1), 0);
          const want = Math.max(2, used + 1);
          if ((n.kind.inlets ?? 2) !== want) void setMixerInlets(n.id, want);
        }
      },
    ),
  );
  async function setMixerInlets(id: number, inlets: number) {
    const d = await loadDef(MIXER_KEY, inlets);
    if (!d) return;
    setPatch(
      produce((p) => {
        const n = p.nodes.find((x) => x.id === id);
        if (!n || n.kind.type !== "process") return;
        n.kind.inlets = inlets;
        const vals = n.kind.values.slice(0, d.params.length);
        for (let i = vals.length; i < d.params.length; i++) vals.push(defaultValue(d.params[i]));
        n.kind.values = vals;
      }),
    );
  }

  async function loadDef(key: string, inlets: number | null | undefined): Promise<ProcessDef | null> {
    const k = defKey(key, inlets);
    if (defs[k]) return defs[k];
    const d = await nodeProcessDef(key, key === MIXER_KEY ? (inlets ?? 2) : null);
    if (d) setDefs(k, d);
    return d;
  }
  // Every process node's definition, for its inspector and card.
  createEffect(() => {
    for (const n of patch.nodes) if (n.kind.type === "process") void loadDef(n.kind.key, n.kind.inlets);
  });

  // ---- engine events ------------------------------------------------------------------------

  async function refreshBuffers() {
    const [b, d] = await Promise.all([api.listBuffers(), api.dataList()]);
    batch(() => {
      setBuffers(b);
      setDataRows(d);
    });
  }
  /** The file focused in the editor (decided 2026-12-09): told by the editor on every switch. */
  const [editorActive, setEditorActive] = createSignal<number | null>(((v) => (v === null ? null : Number(v)))(localStorage.getItem("shinui.activeBuffer")));
  {
    let un: (() => void) | undefined;
    void listen<number>("active-buffer", (e) => setEditorActive(e.payload)).then((u) => (un = u));
    let unFiles: (() => void) | undefined;
    void listen("editor-buffers", () => void refreshBuffers().then(() => recheck(50))).then((u) => (unFiles = u));
    onCleanup(() => {
      un?.();
      unFiles?.();
    });
  }
  /** The focused file, if it's open (else none). */
  const focused = () => {
    const a = editorActive();
    return buffers().some((b) => b.buffer === a) ? a : null;
  };
  // "Active file" Inputs follow it. Inputs from before "Active file" existed (no `follow` at all)
  // become "Active file" once (decided 2026-12-09); a specific file picked later is kept.
  // Derived, so no undo step of its own.
  createEffect(() => {
    const a = focused();
    const follows = (k: Kind) => k.type === "input" && k.follow !== false;
    const stale = patch.nodes.filter(
      (n) =>
        n.kind.type === "input" &&
        follows(n.kind) &&
        (n.kind.follow === undefined || (a === null ? n.kind.source.type !== "unassigned" : srcBuffer(n.kind.source) !== a)),
    );
    if (!stale.length) return;
    setPatch(
      produce((p) => {
        for (const n of p.nodes)
          if (n.kind.type === "input" && stale.some((x) => x.id === n.id)) {
            n.kind.follow = true;
            n.kind.source = a === null ? { type: "unassigned" } : { type: n.kind.source.type === "whole" ? "whole" : "selection", buffer: a };
          }
      }),
    );
  });

  // The node pressed last is drawn on top. Kept apart from the patch: stacking is a view matter.
  const [stack, setStack] = createSignal<number[]>([]);
  const raise = (id: number) => setStack((s) => [...s.filter((x) => x !== id), id]);
  const zOf = (id: number) => stack().indexOf(id) + 1;

  /** A stashed patch can name files from an earlier run (file ids don't survive a restart):
   * those Inputs switch to the file active in the editor, else the first open one. */
  function retargetStaleInputs() {
    const open = buffers();
    if (!open.length) return;
    const target = open.find((b) => b.buffer === startBuffer)?.buffer ?? open[0].buffer;
    const stale = patch.nodes.filter((n) => n.kind.type === "input" && (n.kind.source.type === "unassigned" || !open.some((b) => b.buffer === (n.kind as { source: { buffer: number } }).source.buffer)));
    if (!stale.length) return;
    setPatch(
      produce((p) => {
        for (const n of p.nodes)
          if (n.kind.type === "input" && stale.some((x) => x.id === n.id)) n.kind.source = { type: n.kind.source.type === "whole" ? "whole" : "selection", buffer: target };
      }),
    );
  }
  async function refreshCache() {
    setCache(await cacheUsage());
  }

  // A job's events can arrive before `renderPatch` returns its id (a render with nothing to
  // compute finishes at once): they wait here and are replayed once the job is known.
  const early = new Map<number, EngineEvent[]>();
  function onEvent(ev: EngineEvent) {
    // This window's own job list: it asks the decisions its renders need (decided 2026-12-09).
    jobStore.onEngineEvent(ev);
    const job = (ev as { job?: number }).job;
    if (job !== undefined && !jobs.has(job) && ev.kind !== "bufferOpened" && ev.kind !== "bufferChanged") {
      early.set(job, [...(early.get(job) ?? []), ev]);
      if (early.size > 64) early.delete(early.keys().next().value!);
      return;
    }
    switch (ev.kind) {
      case "bufferOpened":
      case "bufferChanged":
        void refreshBuffers();
        recheck(50);
        break;
      case "nodeStarted":
        if (jobs.has(ev.job)) setProgress(ev.node, 0);
        break;
      case "nodeProgress":
        if (jobs.has(ev.job)) setProgress(ev.node, ev.fraction);
        break;
      case "nodeDone":
        if (jobs.has(ev.job)) {
          batch(() => {
            setJustDone((d) => new Set(d).add(ev.node));
            setProgress(produce((p) => delete p[ev.node]));
          });
          recheck(0);
          if (!jobs.get(ev.job)!.preview && node(ev.node)?.kind.type === "process") setRenderDone((n) => n + 1);
        }
        break;
      case "jobFinished": {
        const j = jobs.get(ev.job);
        // Curves or formant data landed in OPEN (from here or the editor).
        if (ev.delivered.some((d) => d.kind === "data")) void refreshBuffers();
        if (!j) break;
        finish(ev.job);
        if (!j.preview) void (async () => {
          // The new file's name: the list is fetched first (it isn't there yet otherwise).
          await refreshBuffers();
          const name = (b: number) => buffers().find((x) => x.buffer === b)?.name ?? "";
          const said = ev.delivered.flatMap((d) =>
            d.kind === "spliced"
              ? [`replaced the selection in ${name(d.buffer)}`]
              : d.kind === "newBuffers"
                ? d.buffers.map((b) => `Rendered → ${name(b)}`)
                : d.kind === "file"
                  ? [`Rendered → ${baseName(d.path)}`]
                  : d.kind === "files"
                    ? d.paths.map((p) => `Rendered → ${baseName(p)}`)
                    : d.kind === "data"
                      ? [`Rendered → ${dataRows().find((r) => r.id === d.item)?.name ?? ""}`]
                      : [],
          );
          batch(() => {
            setDoneOutputs(new Set(j.targets));
            if (said.length) setDoneNote(said.join(" · "));
          });
        })();
        if (j.preview) {
          const d = ev.delivered.find((x) => x.kind === "preview") as { key: string | null } | undefined;
          const at = listening();
          const target = at === null ? null : soundOf(at);
          if (d?.key && target !== null && j.targets.includes(target)) void playKey(d.key);
        }
        break;
      }
      case "jobFailed": {
        const failedJob = jobs.get(ev.job);
        if (!failedJob) break;
        finish(ev.job);
        if (!ev.cancelled) {
          if (failedJob.preview) setPreviewFailed((d) => new Set([...d, ...failedJob.targets]));
          setFailures(ev.node, ev.reason);
          // Shown here, not in the editor (decided 2026-12-09).
          if (ev.tooManyChannels && node(ev.node)) {
            setNote(null);
            setChannelOffer(ev.node);
          } else setNote(`Render failed: ${ev.reason}`);
        }
        break;
      }
      case "jobCancelled":
        if (jobs.has(ev.job)) finish(ev.job);
        break;
      case "jobRefused":
        if (jobs.has(ev.job)) {
          finish(ev.job);
          setNote(ev.reason);
        }
        break;
    }
  }
  function finish(job: number) {
    const j = jobs.get(job);
    jobs.delete(job);
    setRunning(jobs.size);
    // Nodes report their own end; anything left over goes once nothing of ours runs.
    if (j && jobs.size === 0) setProgress(reconcile({}));
    recheck(30);
    void refreshCache();
  }

  onMount(() => void startTheme());
  onMount(() => {
    void Promise.all([loadProcesses(), refreshBuffers(), refreshCache()]).then(() => {
      retargetStaleInputs();
      recheck(0);
    });
    // Listeners are registered here, before any await, so their cleanups belong to this window.
    let un: (() => void) | undefined;
    let gone = false;
    void api.onEngineEvent(onEvent).then((u) => (gone ? u() : (un = u)));
    const focus = () => void refreshBuffers();
    window.addEventListener("focus", focus);
    onCleanup(() => {
      gone = true;
      un?.();
      window.removeEventListener("focus", focus);
    });
  });

  // ---- rendering ----------------------------------------------------------------------------

  function inputName(): string {
    const inp = patch.nodes.find((n) => n.kind.type === "input" && n.kind.source.type !== "unassigned");
    const b = inp && inp.kind.type === "input" && inp.kind.source.type !== "unassigned" ? buffers().find((x) => x.buffer === (inp.kind as { source: { buffer: number } }).source.buffer) : null;
    return b ? b.name.replace(/\.[^.]+$/, "") : name();
  }

  async function render(targets: number[], preview: boolean) {
    setNote(null);
    setChannelOffer(null);
    // An Output that replaces a selection needs its Input's file (else the engine gets no file).
    const p0 = unwrap(patch);
    const orphan = targets.some((t) => {
      const n = node(t);
      return n?.kind.type === "output" && n.kind.dest.type === "replace_selection" && replaceTarget(p0, t) === null;
    });
    if (orphan) {
      setNote(message({ code: "inputNotOpen" } as Problem));
      return;
    }
    try {
      if (!preview) {
        // Each Render is a new variation for nodes with a seed at 0 (decided 2026-12-15).
        variation = Math.floor(Math.random() * Number.MAX_SAFE_INTEGER);
        // What this render has to compute: uncached process nodes feeding the targets.
        const up = new Set<number>();
        const walk = (id: number) => {
          if (up.has(id)) return;
          up.add(id);
          for (const e of patch.edges) if (e.to === id) walk(e.from);
        };
        targets.forEach(walk);
        const todo = [...up].filter((id) => {
          const c = nodeCheck(id);
          return node(id)?.kind.type === "process" && c?.ready && !c.cached;
        }).length;
        batch(() => {
          setRenderTotal(Math.max(1, todo));
          setRenderDone(0);
          setDoneNote(null);
          setDoneOutputs(new Set<number>());
        });
      }
      const job = await renderPatch({ patch: { ...toWire(unwrap(patch)), variation }, targets, preview, jobLabel: label(), undoLabel: label(), resultName: `${inputName()} – patch` });
      jobs.set(job, { targets, preview });
      setRunning(jobs.size);
      const waiting = early.get(job);
      early.delete(job);
      waiting?.forEach(onEvent);
      void emitTo("main", "patch-job", { job, label: label(), preview });
      jobStore.track(job, label(), inputName(), preview);
    } catch (e) {
      const refused = e as { problems?: Problem[] };
      setNote(refused.problems?.length ? refused.problems.map(message).join(" ") : String(e));
    }
  }
  const outputs = () => patch.nodes.filter((n) => n.kind.type === "output");
  /** A full render (not a preview) is running. */
  const rendering = () => running() > 0 && [...jobs.values()].some((j) => !j.preview);
  // "Done" and "Rendered → …" last until the patch changes.
  createEffect(
    on(
      () => JSON.stringify(patch),
      () => {
        setPreviewFailed(new Set<number>());
        setJustDone(new Set<number>());
        setDoneOutputs(new Set<number>());
        setDoneNote(null);
      },
      { defer: true },
    ),
  );
  function renderAll() {
    const t = outputs().map((n) => n.id);
    if (!t.length) return setNote(message({ code: "nothingToRender" } as Problem));
    void render(t, false);
  }
  function stopAll() {
    for (const job of jobs.keys()) void api.cancelJob(job);
  }

  // ---- listening ------------------------------------------------------------------------------

  async function playKey(key: string) {
    if (playingKey === key) return;
    playingKey = key;
    await api.playResult(key, null);
  }
  function toggleListen(id: number) {
    if (listening() === id) {
      setListening(null);
      playingKey = null;
      void api.stopResult();
    } else setListening(id);
  }
  /** What listening at a node plays: an Output plays what reaches it (its source). */
  const soundOf = (id: number): number | null => {
    const n = node(id);
    if (n?.kind.type !== "output") return id;
    return patch.edges.find((e) => e.to === id && e.param === undefined && e.inlet === 0)?.from ?? null;
  };
  /** The top bar's Play preview: the selected Output, else the first one (decided 2026-12-08). */
  const previewOutput = () => {
    const sel = [...selected()].map(node).find((n) => n?.kind.type === "output");
    return (sel ?? patch.nodes.find((n) => n.kind.type === "output"))?.id ?? null;
  };
  const previewing = () => listening() !== null && node(listening()!)?.kind.type === "output";
  function togglePreview() {
    if (previewing()) return toggleListen(listening()!);
    const o = previewOutput();
    if (o === null) return setNote(message({ code: "nothingToRender" } as Problem));
    if (listening() !== null) toggleListen(listening()!);
    toggleListen(o);
  }
  // The listened node renders by itself when it needs to, and plays once it's ready.
  createEffect(() => {
    const at = listening();
    if (at === null) return;
    const id = soundOf(at);
    if (id === null) return;
    const c = nodeCheck(id);
    if (!c) return;
    if (c.cached) void playKey(c.cached);
    else if (c.ready && !previewFailed().has(id) && ![...jobs.values()].some((j) => j.preview && j.targets.includes(id))) void render([id], true);
  });
  createEffect(() => {
    const id = listening();
    if (id !== null && !node(id)) {
      setListening(null);
      void api.stopResult();
    }
  });

  // ---- editing --------------------------------------------------------------------------------

  async function addNode(item: DragItem, x: number, y: number, remembered = false): Promise<number> {
    const id = nextId(patch);
    let kind: Kind;
    const ownCurves: { name: string; points: [number, number][] }[] = [];
    if ("utility" in item) {
      const firstInput = patch.nodes.find((n) => n.kind.type === "input");
      const buf = (firstInput?.kind.type === "input" ? srcBuffer(firstInput.kind.source) : null) ?? startBuffer;
      kind =
        item.utility === "input"
          ? { type: "input", source: focused() === null ? (buf === null ? { type: "unassigned" } : { type: "selection", buffer: buf }) : { type: "selection", buffer: focused()! }, follow: true }
          : item.utility === "output"
            ? { type: "output", dest: { type: "new_buffer" } }
            : item.utility === "analyse"
              ? { type: "analyse", points: 1024, overlap: 3 }
              : item.utility === "envelope"
                ? { type: "envelope", points: [[0, 0], [1, 1]] }
                : item.utility === "picture"
                  ? { type: "picture", w: 320, h: 240 }
                  : item.utility === "extract_pitch"
                    ? { type: "extract_pitch" }
                    : item.utility === "extract_formants"
                      ? { type: "extract_formants", bands: "pitch", count: 8 }
                      : item.utility === "formant_snapshot"
                        ? { type: "formant_snapshot", secs: 0 }
                        : { type: "resynthesise" };
    } else {
      // Starting values with times as fractions of the input (slice 3); curve-only settings
      // become curves of their own over 0–100 %.
      const form = item.key === MIXER_KEY ? null : await nodeForm(item.key);
      const d = form?.def ?? (await loadDef(item.key, item.key === MIXER_KEY ? 2 : null));
      const values = form?.values ?? d?.params.map(defaultValue) ?? [];
      d?.params.forEach((p, i) => {
        const k = p as unknown as { kind: string; min: number; max: number; required_envelope?: boolean; curve_axis?: string };
        const bp = (values[i] as { Breakpoints?: [number, number][] }).Breakpoints;
        if (k.kind !== "number" || !k.required_envelope || k.curve_axis === "own" || !bp || !isFinite(k.min) || !isFinite(k.max)) return;
        const span = k.max - k.min || 1;
        ownCurves.push({ name: ownName(id, i), points: bp.map(([t, v]) => [t, Math.min(1, Math.max(0, (v - k.min) / span))] as [number, number]) });
        values[i] = { EnvelopeRef: { name: ownName(id, i), min: k.min, max: k.max, invert: false } };
      });
      kind = { type: "process", key: item.key, values, inlets: item.key === MIXER_KEY ? 2 : null };
    }
    if (!remembered) remember();
    if (ownCurves.length) setPatch("envelopes", "envelopes", (cs) => [...cs, ...ownCurves]);
    setPatch("nodes", (ns) => [...ns, { id, kind, bypass: false, pos: [Math.round(x - NODE_W / 2), Math.round(y - 20)] }]);
    setSelected(new Set([id]));
    setSelectedEdge(null);
    return id;
  }

  // Nodes shinui places itself go to the free spot nearest to the wanted one (decided 2026-12-23).
  // The room a node needs is known once it's drawn, so it stays hidden until it has its place.
  const [placing, setPlacing] = createSignal<ReadonlySet<number>>(new Set());
  const drawn = () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
  const rectNow = (n: PNode): Rect => {
    const [w, h] = sizeOf(n.id);
    return { l: n.pos[0], t: n.pos[1], r: n.pos[0] + w, b: n.pos[1] + h };
  };
  const drawnRects = (except: Set<number>): Rect[] => patch.nodes.filter((n) => !except.has(n.id)).map(rectNow);
  /** Moves a new node from where it was wanted to the nearest free spot. No undo step of its own.
   *  `dir`: 1 after an outlet, -1 before an inlet, 0 anywhere. */
  async function settle(id: number, dir: -1 | 0 | 1) {
    setPlacing((s) => new Set([...s, id]));
    try {
      await drawn();
      const n = node(id);
      if (!n) return;
      const [x, y] = nearestFree(drawnRects(new Set([id])), n.pos[0], n.pos[1], ...sizeOf(id), dir);
      setPatch("nodes", (m) => m.id === id, "pos", [Math.round(x), Math.round(y)]);
      showNode(id);
    } finally {
      setPlacing((s) => new Set([...s].filter((x) => x !== id)));
    }
  }
  /** Adds a node with its top left corner at (x, y), or the free spot nearest to it. */
  async function addPlaced(item: DragItem, x: number, y: number, dir: -1 | 0 | 1, remembered = false): Promise<number> {
    const id = await addNode(item, x + NODE_W / 2, y + 20, remembered);
    await settle(id, dir);
    return id;
  }
  /** Pans just far enough to show the whole node; the zoom stays (decided 2026-12-23). */
  function showNode(id: number) {
    const n = node(id);
    if (!n) return;
    const PAD = 20;
    const r = canvas.getBoundingClientRect();
    const v = view();
    const [w, h] = sizeOf(id);
    const pan = (at: number, size: number, room: number) => (at < PAD || size > room - 2 * PAD ? PAD - at : Math.min(0, room - PAD - at - size));
    const dx = pan(v.x + n.pos[0] * v.zoom, w * v.zoom, r.width);
    const dy = pan(v.y + n.pos[1] * v.zoom, h * v.zoom, r.height);
    if (dx || dy) setView({ ...v, x: v.x + dx, y: v.y + dy });
  }

  function connect(from: number, to: number, inlet: number) {
    if (from === to) return;
    if (patch.edges.some((e) => e.from === from && e.to === to && e.inlet === inlet)) return;
    remember();
    // A cable into a taken inlet replaces the one there (decided 2026-12-08).
    setPatch("edges", (es) => [...es.filter((e) => !(e.to === to && e.inlet === inlet && e.param === undefined)), { from, to, inlet }]);
  }

  function removeSelection() {
    const nodes = selected();
    const edge = selectedEdge();
    if (!nodes.size && edge === null) return;
    remember();
    batch(() => {
      setPatch(
        produce((p) => {
          const gone = p.edges.filter((e, j) => j === edge || nodes.has(e.from) || nodes.has(e.to));
          for (const e of gone) if (e.param !== undefined && !nodes.has(e.to)) releaseSetting(p, e.to, e.param);
          p.nodes = p.nodes.filter((n) => !nodes.has(n.id));
          p.edges = p.edges.filter((e) => !gone.includes(e));
          // Curves of settings automated inside removed nodes go with them.
          p.envelopes.envelopes = p.envelopes.envelopes.filter((c) => !/^own(\d+)_/.test(c.name) || !nodes.has(Number(/^own(\d+)_/.exec(c.name)![1])));
        }),
      );
      setSelected(new Set<number>());
      setSelectedEdge(null);
    });
  }

  /** Delete and patch through (decided 2026-12-20): the selected nodes go; what fed them is
   *  cabled to what they fed. A chain of selected nodes closes up. A Mixer downstream takes
   *  every source, in new inlets; any other inlet takes the first. Audio ↔ spectral gets
   *  Analyse / Resynthesise in between, silently; a type that can't be converted stays apart. */
  function deleteAndPatchThrough() {
    const gone = selected();
    if (!gone.size) return;
    const signal = (e: PEdge) => e.param === undefined && !e.pic;
    // The outside sources behind a selected node, through any selected nodes, by inlet.
    const sourcesOf = (id: number, seen = new Set<number>()): number[] => {
      if (seen.has(id)) return [];
      seen.add(id);
      const out: number[] = [];
      for (const e of patch.edges.filter((x) => x.to === id && signal(x)).sort((a, b) => a.inlet - b.inlet)) {
        for (const s of gone.has(e.from) ? sourcesOf(e.from, seen) : [e.from]) if (!out.includes(s)) out.push(s);
      }
      return out;
    };
    type Link = { from: number; to: number; inlet: number };
    const links: Link[] = [];
    const extra = new Map<number, number>(); // Mixer id → next free inlet
    for (const e of patch.edges.filter((x) => gone.has(x.from) && !gone.has(x.to) && signal(x))) {
      const srcs = sourcesOf(e.from);
      if (!srcs.length) continue;
      const t = node(e.to);
      const mixer = t?.kind.type === "process" && t.kind.key === MIXER_KEY;
      links.push({ from: srcs[0], to: e.to, inlet: e.inlet });
      if (!mixer) continue;
      let next = extra.get(e.to) ?? patch.edges.filter((x) => x.to === e.to && signal(x)).reduce((m, x) => Math.max(m, x.inlet + 1), 0);
      for (const s of srcs.slice(1)) links.push({ from: s, to: e.to, inlet: next++ });
      extra.set(e.to, next);
    }
    remember();
    const added: number[] = [];
    batch(() => {
      setPatch(
        produce((p) => {
          let id = nextId(p);
          const add: PEdge[] = [];
          for (const l of links) {
            const a = p.nodes.find((n) => n.id === l.from);
            const b = p.nodes.find((n) => n.id === l.to);
            if (!a || !b) continue;
            const from = outletType(a);
            const to = b.kind.type === "process" && b.kind.key === MIXER_KEY ? "audio" : inletTypes(b)[l.inlet];
            if (!from || !to) continue;
            if (accepts(from, to, b.kind.type === "process" ? { type: b.kind.type, key: b.kind.key } : { type: b.kind.type }, inletTypes(b).length)) {
              add.push({ from: l.from, to: l.to, inlet: l.inlet });
              continue;
            }
            const via = conversion(from, to);
            if (!via) continue;
            const c = id++;
            added.push(c);
            const kind: Kind = via === "analyse" ? { type: "analyse", points: 1024, overlap: 3 } : { type: "resynthesise" };
            p.nodes.push({ id: c, kind, bypass: false, pos: [Math.round((a.pos[0] + b.pos[0]) / 2), Math.round((a.pos[1] + b.pos[1]) / 2)] });
            add.push({ from: l.from, to: c, inlet: 0 }, { from: c, to: l.to, inlet: l.inlet });
          }
          const dropped = p.edges.filter((e) => gone.has(e.from) || gone.has(e.to));
          for (const e of dropped) if (e.param !== undefined && !gone.has(e.to)) releaseSetting(p, e.to, e.param);
          p.nodes = p.nodes.filter((n) => !gone.has(n.id));
          p.edges = [...p.edges.filter((e) => !dropped.includes(e)), ...add];
          p.envelopes.envelopes = p.envelopes.envelopes.filter((c) => !/^own(\d+)_/.test(c.name) || !gone.has(Number(/^own(\d+)_/.exec(c.name)![1])));
        }),
      );
      setSelected(new Set<number>());
      setSelectedEdge(null);
    });
    void (async () => {
      for (const c of added) await settle(c, 0);
    })();
  }

  // ---- arranging (decided 2026-12-20) ---------------------------------------------------------

  const ARRANGE_GAP = 60;
  type Arrange = "lr" | "tb" | "tidy";
  /** A node's drawn size on the canvas (unzoomed). */
  function sizeOf(id: number): [number, number] {
    const el = canvas?.querySelector(`.nw-node[data-id="${id}"]`) as HTMLElement | null;
    return el ? [el.offsetWidth, el.offsetHeight] : [NODE_W, 160];
  }
  /** Arrange the selection (two or more nodes) or else the whole patch. One undo step. */
  function arrange(how: Arrange) {
    const sel = selected();
    const scope = new Set(sel.size >= 2 ? sel : patch.nodes.map((n) => n.id));
    if (!scope.size) return;
    const pos = new Map<number, [number, number]>();
    const nodesIn = patch.nodes.filter((n) => scope.has(n.id));
    const left = Math.min(...nodesIn.map((n) => n.pos[0]));
    const top = Math.min(...nodesIn.map((n) => n.pos[1]));
    if (how === "tidy") tidy(nodesIn, pos);
    else flow(how, nodesIn, scope, pos, left, top);
    if (!pos.size) return;
    remember();
    setPatch(
      produce((p) => {
        for (const n of p.nodes) {
          const q = pos.get(n.id);
          if (q) n.pos = [Math.round(q[0]), Math.round(q[1])];
        }
      }),
    );
  }
  function flow(how: "lr" | "tb", nodesIn: PNode[], scope: Set<number>, pos: Map<number, [number, number]>, left: number, top: number) {
    const G = ARRANGE_GAP;
    // Helpers ride with their node: an Envelope left of the node it drives, a Picture right
    // of its source.
    const envOf = new Map<number, number[]>();
    const picOf = new Map<number, number[]>();
    const helper = new Set<number>();
    for (const n of nodesIn) {
      if (n.kind.type === "envelope") {
        const t = patch.edges.find((e) => e.from === n.id && e.param !== undefined && scope.has(e.to));
        if (t) (envOf.get(t.to) ?? envOf.set(t.to, []).get(t.to)!).push(n.id), helper.add(n.id);
      } else if (n.kind.type === "picture") {
        const s = patch.edges.find((e) => e.to === n.id && e.pic && scope.has(e.from));
        if (s) (picOf.get(s.from) ?? picOf.set(s.from, []).get(s.from)!).push(n.id), helper.add(n.id);
      }
    }
    const main = nodesIn.filter((n) => !helper.has(n.id));
    const ids = new Set(main.map((n) => n.id));
    const links = patch.edges.filter((e) => e.param === undefined && !e.pic && ids.has(e.from) && ids.has(e.to));
    // Depth: the longest cable path from a node with no inlet cabled.
    const depth = new Map<number, number>(main.map((n) => [n.id, 0]));
    for (let pass = 0; pass < main.length; pass++) {
      let moved = false;
      for (const e of links) {
        const d = depth.get(e.from)! + 1;
        if (d > depth.get(e.to)!) {
          depth.set(e.to, d);
          moved = true;
        }
      }
      if (!moved) break;
    }
    const layers: number[][] = [];
    for (const n of main) (layers[depth.get(n.id)!] ??= []).push(n.id);
    // Order in a layer: start from where they are, then a few sweeps by the mean place of
    // their neighbours (fewer crossings).
    const across = (id: number) => { const n = node(id)!; return how === "lr" ? n.pos[1] : n.pos[0]; };
    for (const l of layers) l?.sort((x, y) => across(x) - across(y));
    const rank = new Map<number, number>();
    const setRanks = () => layers.forEach((l) => l?.forEach((id, i) => rank.set(id, i)));
    setRanks();
    for (let sweep = 0; sweep < 4; sweep++) {
      for (const l of layers) {
        if (!l) continue;
        const key = (id: number) => {
          const nb = links.filter((e) => e.to === id || e.from === id).map((e) => rank.get(e.to === id ? e.from : e.to)!);
          return nb.length ? nb.reduce((s, v) => s + v, 0) / nb.length : rank.get(id)!;
        };
        const keys = new Map(l.map((id) => [id, key(id)]));
        l.sort((x, y) => keys.get(x)! - keys.get(y)!);
        setRanks();
      }
    }
    // A slot: [envelopes][node][pictures] side by side, as tall as its tallest stack.
    const stack = (list: number[] | undefined) => {
      const sz = (list ?? []).map(sizeOf);
      return { w: Math.max(0, ...sz.map((s) => s[0])), h: sz.reduce((t, s) => t + s[1], 0) + Math.max(0, sz.length - 1) * G };
    };
    const slot = (id: number) => {
      const [w, h] = sizeOf(id);
      const e = stack(envOf.get(id));
      const p = stack(picOf.get(id));
      return { w, h: Math.max(h, e.h, p.h), envW: e.w, picW: p.w };
    };
    const place = (id: number, x: number, y: number) => {
      // x: where the node itself goes.
      pos.set(id, [x, y]);
      let ey = y;
      for (const h of envOf.get(id) ?? []) {
        pos.set(h, [x - G - sizeOf(h)[0], ey]);
        ey += sizeOf(h)[1] + G;
      }
      let py = y;
      for (const h of picOf.get(id) ?? []) {
        pos.set(h, [x + sizeOf(id)[0] + G, py]);
        py += sizeOf(h)[1] + G;
      }
    };
    if (how === "lr") {
      // Columns; each has an envelope lane, a node lane and a picture lane.
      const cols = layers.map((l) => {
        const ss = (l ?? []).map(slot);
        const envW = Math.max(0, ...ss.map((s) => s.envW));
        const nodeW = Math.max(0, ...ss.map((s) => s.w));
        const picW = Math.max(0, ...ss.map((s) => s.picW));
        const h = ss.reduce((t, s) => t + s.h, 0) + Math.max(0, ss.length - 1) * G;
        return { l: l ?? [], ss, envW, nodeW, picW, h };
      });
      const tallest = Math.max(0, ...cols.map((c) => c.h));
      let x = left;
      for (const c of cols) {
        const nodeX = x + (c.envW ? c.envW + G : 0);
        let y = top + (tallest - c.h) / 2;
        c.l.forEach((id, i) => {
          place(id, nodeX, y);
          y += c.ss[i].h + G;
        });
        x = nodeX + c.nodeW + (c.picW ? G + c.picW : 0) + G;
      }
    } else {
      // Rows; slots side by side, each row centred on the widest.
      const rows = layers.map((l) => {
        const ss = (l ?? []).map(slot);
        const width = (s: { w: number; envW: number; picW: number }) => (s.envW ? s.envW + G : 0) + s.w + (s.picW ? G + s.picW : 0);
        const w = ss.reduce((t, s) => t + width(s), 0) + Math.max(0, ss.length - 1) * G;
        return { l: l ?? [], ss, w, h: Math.max(0, ...ss.map((s) => s.h)), width };
      });
      const widest = Math.max(0, ...rows.map((r) => r.w));
      let y = top;
      for (const r of rows) {
        let x = left + (widest - r.w) / 2;
        r.l.forEach((id, i) => {
          const s = r.ss[i];
          place(id, x + (s.envW ? s.envW + G : 0), y);
          x += r.width(s) + G;
        });
        y += r.h + G;
      }
    }
  }
  /** Tidy in place: snap to a 20 px grid, line up nodes within 40 px of a shared row or
   *  column, then push overlapping nodes down until they clear. */
  function tidy(nodesIn: PNode[], pos: Map<number, [number, number]>) {
    const GRID = 20;
    const NEAR = 40;
    const snap = (v: number) => Math.round(v / GRID) * GRID;
    const line = (axis: 0 | 1) => {
      const sorted = [...nodesIn].sort((a, b) => a.pos[axis] - b.pos[axis]);
      let group: PNode[] = [];
      const flush = () => {
        if (!group.length) return;
        const v = snap(group.reduce((t, n) => t + n.pos[axis], 0) / group.length);
        for (const n of group) {
          const q = pos.get(n.id) ?? [n.pos[0], n.pos[1]];
          q[axis] = v;
          pos.set(n.id, q);
        }
        group = [];
      };
      for (const n of sorted) {
        if (group.length && n.pos[axis] - group[0].pos[axis] > NEAR) flush();
        group.push(n);
      }
      flush();
    };
    line(0);
    line(1);
    // Overlaps: top to bottom, each node clears the ones already placed.
    const order = [...nodesIn].sort((a, b) => pos.get(a.id)![1] - pos.get(b.id)![1] || pos.get(a.id)![0] - pos.get(b.id)![0]);
    const placed: { x: number; y: number; w: number; h: number }[] = [];
    for (const n of order) {
      const [w, h] = sizeOf(n.id);
      const q = pos.get(n.id)!;
      for (let guard = 0; guard < 200; guard++) {
        const hit = placed.find((r) => q[0] < r.x + r.w && q[0] + w > r.x && q[1] < r.y + r.h && q[1] + h > r.y);
        if (!hit) break;
        q[1] = snap(hit.y + hit.h + ARRANGE_GAP);
      }
      placed.push({ x: q[0], y: q[1], w, h });
    }
  }

  // ---- envelopes ------------------------------------------------------------------------------

  /** A setting's full range (automatable settings have one). */
  const rangeOf = (id: number, i: number): [number, number] => {
    const n = node(id);
    const d = n?.kind.type === "process" ? defs[defKey(n.kind.key, n.kind.inlets)] : undefined;
    const p = d?.params[i] as unknown as { min: number; max: number } | undefined;
    return [p?.min ?? 0, p?.max ?? 1];
  };
  const numberOf = (v: ParamValue | undefined, fallback: number) => ((v as { Number?: number })?.Number ?? fallback);
  /** Back to a plain number when a curve stops driving a setting (inside a store update). */
  function releaseSetting(p: Patch, id: number, i: number) {
    const n = p.nodes.find((x) => x.id === id);
    if (!n || n.kind.type !== "process") return;
    const r = (n.kind.values[i] as { EnvelopeRef?: EnvRef })?.EnvelopeRef;
    if (!r) return;
    const d = defs[defKey(n.kind.key, n.kind.inlets)];
    const dflt = d ? numberOf(defaultValue(d.params[i]), 0) : 0;
    n.kind.values[i] = { Number: r.restore ?? dflt };
    p.envelopes.envelopes = p.envelopes.envelopes.filter((c) => c.name !== ownName(id, i));
  }
  /** Cables an Envelope module into a setting, replacing what drove it. */
  function connectEnvelope(from: number, to: number, param: number, remembered = false) {
    if (node(from)?.kind.type !== "envelope" || node(to)?.kind.type !== "process") return;
    if (!remembered) remember();
    const [lo, hi] = rangeOf(to, param);
    setPatch(
      produce((p) => {
        releaseSetting(p, to, param);
        p.edges = p.edges.filter((e) => !(e.to === to && e.param === param));
        const n = p.nodes.find((x) => x.id === to);
        if (n?.kind.type !== "process") return;
        const restore = numberOf(n.kind.values[param], lo);
        n.kind.values[param] = { EnvelopeRef: { name: envName(from), min: lo, max: hi, invert: false, restore } };
        p.edges.push({ from, to, inlet: 0, param });
      }),
    );
  }
  /** ∿ inside a node: a curve of the setting's own, starting flat at its value. */
  function automateOwn(id: number, i: number) {
    const n = node(id);
    if (n?.kind.type !== "process") return;
    const [lo, hi] = rangeOf(id, i);
    const x = numberOf(n.kind.values[i], lo);
    const y = Math.min(1, Math.max(0, (x - lo) / (hi - lo || 1)));
    remember();
    setPatch(
      produce((p) => {
        const m = p.nodes.find((q) => q.id === id);
        if (m?.kind.type !== "process") return;
        p.envelopes.envelopes = [...p.envelopes.envelopes.filter((c) => c.name !== ownName(id, i)), { name: ownName(id, i), points: [[0, y], [1, y]] }];
        m.kind.values[i] = { EnvelopeRef: { name: ownName(id, i), min: lo, max: hi, invert: false, restore: x } };
      }),
    );
    openCurve({ own: [id, i] });
  }
  /** Right-click an envelope inlet ▸ Create envelope: an Envelope node left of the node, cabled
   * into the setting, flat at the setting's current value (decided 2026-12-15). One undo step. */
  function createEnvelope(id: number, i: number) {
    const n = node(id);
    if (n?.kind.type !== "process") return;
    const [lo, hi] = rangeOf(id, i);
    const r = (n.kind.values[i] as { EnvelopeRef?: EnvRef })?.EnvelopeRef;
    const x = r ? (r.restore ?? lo) : numberOf(n.kind.values[i], lo);
    const y = Math.min(1, Math.max(0, (x - lo) / (hi - lo || 1)));
    const m = nextId(patch);
    remember();
    setPatch(
      produce((p) => {
        releaseSetting(p, id, i);
        p.edges = p.edges.filter((e) => !(e.to === id && e.param === i));
        p.nodes.push({ id: m, kind: { type: "envelope", points: [[0, y], [1, y]] }, bypass: false, pos: [n.pos[0] - NODE_W - 80, n.pos[1]] });
        const q = p.nodes.find((z) => z.id === id);
        if (q?.kind.type !== "process") return;
        q.kind.values[i] = { EnvelopeRef: { name: envName(m), min: lo, max: hi, invert: false, restore: x } };
        p.edges.push({ from: m, to: id, inlet: 0, param: i });
      }),
    );
    setSelected(new Set([m]));
    setSelectedEdge(null);
    void settle(m, -1);
  }
  /** Right-click an envelope inlet ▸ Disconnect: the cable or the setting's own curve goes. */
  function disconnectSetting(id: number, i: number) {
    remember();
    setPatch(
      produce((p) => {
        releaseSetting(p, id, i);
        p.edges = p.edges.filter((e) => !(e.to === id && e.param === i));
      }),
    );
    const c = curveEdit();
    if (c && "own" in c.what && c.what.own[0] === id && c.what.own[1] === i) setCurveEdit(null);
  }
  function unautomateOwn(id: number, i: number) {
    remember();
    setPatch(produce((p) => releaseSetting(p, id, i)));
    const c = curveEdit();
    if (c && "own" in c.what && c.what.own[0] === id && c.what.own[1] === i) setCurveEdit(null);
  }
  /** A curve-only setting with its own time (a pattern, an event): its breakpoints seen as 0–1
   * both ways (time over its own length, value over the setting's range). */
  function bpCurve(id: number, i: number): [number, number][] | null {
    const n = node(id);
    if (n?.kind.type !== "process") return null;
    const bp = (n.kind.values[i] as { Breakpoints?: [number, number][] }).Breakpoints;
    if (!bp?.length) return null;
    const [lo, hi] = rangeOf(id, i);
    const len = bp[bp.length - 1][0] || 1;
    return bp.map(([t, v]) => [t / len, Math.min(1, Math.max(0, (v - lo) / (hi - lo || 1)))]);
  }
  function setBpCurve(id: number, i: number, pts: [number, number][]) {
    const n = node(id);
    if (n?.kind.type !== "process") return;
    const bp = (n.kind.values[i] as { Breakpoints?: [number, number][] }).Breakpoints ?? [];
    const len = bp[bp.length - 1]?.[0] || 1;
    const [lo, hi] = rangeOf(id, i);
    setKind(id, (k) => k.type === "process" && (k.values[i] = { Breakpoints: pts.map(([t, v]) => [+(t * len).toFixed(5), +(lo + v * (hi - lo)).toPrecision(6)]) }), true);
  }
  const bankCurve = (name: string): [number, number][] | null => {
    const m = /^env(\d+)$/.exec(name);
    if (m) {
      const n = node(Number(m[1]));
      return n?.kind.type === "envelope" ? n.kind.points : null;
    }
    return patch.envelopes.envelopes.find((c) => c.name === name)?.points ?? null;
  };
  function setCurve(what: CurveTarget, pts: [number, number][]) {
    if ("bp" in what) return setBpCurve(what.bp[0], what.bp[1], pts);
    if ("lane" in what) return setLane(what.lane[0], what.lane[1], pts);
    if ("module" in what) setKind(what.module, (k) => k.type === "envelope" && (k.points = pts), true);
    else {
      remember(true);
      const name = ownName(what.own[0], what.own[1]);
      setPatch("envelopes", "envelopes", (cs) => cs.map((c) => (c.name === name ? { ...c, points: pts } : c)));
    }
  }

  // The larger curve editor: a floating panel like Edit all.
  const [curveEdit, setCurveEdit] = createSignal<{ what: CurveTarget; x: number; y: number } | null>(null);
  function openCurve(what: CurveTarget) {
    const r = canvas.getBoundingClientRect();
    setCurveEdit({ what, x: Math.max(8, r.width / 2 - 300), y: 60 });
  }
  /** The waveform behind a curve: the input of the node it drives. */
  function curvePeaks(what: CurveTarget): number[] | undefined {
    if ("bp" in what) return undefined;
    if ("lane" in what) return inputPeaks(what.lane[0]);
    const target = "module" in what ? patch.edges.find((e) => e.from === what.module && e.param !== undefined)?.to : what.own[0];
    if (target === undefined) return undefined;
    const src = patch.edges.find((e) => e.to === target && e.param === undefined && e.inlet === 0)?.from;
    const sn = src !== undefined ? node(src) : undefined;
    const key = sn ? thumbKey(sn) : null;
    return key ? peaksFor[key] : undefined;
  }

  /** Bypass on or off for process nodes (decided 2026-12-09: an icon on the node, key B). With
   * several, they all follow the first one's new state. */
  function toggleBypass(ids: number[]) {
    const procs = ids.filter((id) => node(id)?.kind.type === "process");
    if (!procs.length) return;
    const on = !node(procs[0])!.bypass;
    remember();
    setPatch("nodes", (n) => procs.includes(n.id), "bypass", on);
  }
  function setKind(id: number, update: (k: Kind) => void, coalesce = false) {
    remember(coalesce);
    setPatch(
      produce((p) => {
        const n = p.nodes.find((x) => x.id === id);
        if (n) update(n.kind);
      }),
    );
  }

  // ---- presets (decided 2026-12-09): shared with the editor's process panel ----------------------

  const [yours, setYours] = createStore<Record<string, api.UserPreset[]>>({});
  async function loadYours(key: string) {
    setYours(key, await api.userPresets(key));
  }
  let unlistenPresets: (() => void) | undefined;
  void listen<string>("presets-changed", (e) => {
    if (e.payload in yours) void loadYours(e.payload);
  }).then((u) => (unlistenPresets = u));
  onCleanup(() => unlistenPresets?.());
  /** Factory presets: a Praat script's own, from its preset setting. */
  function factoryOf(d: ProcessDef | undefined) {
    const i = d?.preset_param;
    if (!d || i === null || i === undefined) return [];
    const p = d.params[i] as unknown as { kind: string; options?: string[] };
    if (p?.kind !== "choice") return [];
    return (p.options ?? []).map((name, option) => ({ name, option })).filter((o) => o.option !== d.preset_custom_option);
  }
  function presetChoices(n: PNode) {
    const k = n.kind.type === "process" ? n.kind.key : "";
    if (k && !(k in yours)) void loadYours(k);
    return { factory: factoryOf(procDef(n)), yours: (yours[k] ?? []).map((u) => u.name) };
  }
  /** The length (s) of what reaches the node's first inlet, if it has been rendered. */
  async function inputSeconds(id: number): Promise<number | null> {
    const src = patch.edges.find((e) => e.to === id && e.param === undefined && e.inlet === 0)?.from;
    const key = src !== undefined ? nodeCheck(src)?.cached : null;
    return key ? api.resultSeconds(key) : null;
  }
  /** Sets a node's settings from `vals` in one undo step. A setting driven by an envelope cable
   * keeps its cable; a curve over the input becomes a curve of the node's own. */
  function setNodeValues(id: number, vals: ParamValue[], preset: string | null) {
    const n = node(id);
    const d = n && procDef(n);
    if (n?.kind.type !== "process" || !d) return;
    remember();
    setPatch(
      produce((p) => {
        const m = p.nodes.find((x) => x.id === id);
        if (m?.kind.type !== "process") return;
        const mk = m.kind;
        mk.values.forEach((_, i) => {
          if (i >= vals.length || p.edges.some((e) => e.to === id && e.param === i)) return;
          releaseSetting(p, id, i);
          const v = vals[i];
          const q = d.params[i] as unknown as { kind: string; min: number; max: number; curve_axis?: string; praat_drawn_curve?: unknown };
          const bp = (v as { Breakpoints?: [number, number][] }).Breakpoints;
          if (bp && q.kind === "number" && q.curve_axis !== "own" && !q.praat_drawn_curve && isFinite(q.min) && isFinite(q.max)) {
            const span = q.max - q.min || 1;
            p.envelopes.envelopes = [
              ...p.envelopes.envelopes.filter((c) => c.name !== ownName(id, i)),
              { name: ownName(id, i), points: bp.map(([t, y]) => [t, Math.min(1, Math.max(0, (y - q.min) / span))] as [number, number]) },
            ];
            mk.values[i] = { EnvelopeRef: { name: ownName(id, i), min: q.min, max: q.max, invert: false, restore: numberOf(defaultValue(d.params[i]), q.min) } } as ParamValue;
          } else mk.values[i] = structuredClone(v);
        });
        mk.preset = preset;
      }),
    );
  }
  async function chooseNodePreset(id: number, value: string) {
    const n = node(id);
    const d = n && procDef(n);
    if (n?.kind.type !== "process" || !d) return;
    const key = n.kind.key;
    if (value === "default") {
      const form = key === MIXER_KEY ? null : await nodeForm(key);
      setNodeValues(id, form?.values ?? d.params.map(defaultValue), null);
    } else if (value.startsWith("f:")) {
      const option = Number(value.slice(2));
      const vals = structuredClone(unwrap(n.kind.values)) as ParamValue[];
      if (d.preset_param !== null && d.preset_param !== undefined) vals[d.preset_param] = { Choice: option } as ParamValue;
      const sp = d.script_presets.find((x) => x.option === option);
      sp?.params.forEach((param, k) => {
        const kind = d.params[param]?.kind;
        const v = sp.values[k];
        vals[param] = (kind === "toggle" ? { Toggle: v !== 0 } : kind === "choice" ? { Choice: Math.round(v) } : { Number: v }) as ParamValue;
      });
      setNodeValues(id, vals, value);
    } else if (value.startsWith("u:")) {
      const u = (yours[key] ?? []).find((x) => x.name === value.slice(2));
      if (!u) return;
      const vals = await api.presetToNode(key, u.values, u.duration ?? null, await inputSeconds(id));
      setNodeValues(id, vals, value);
    }
  }
  async function saveNodePreset(id: number, name: string) {
    const n = node(id);
    if (n?.kind.type !== "process") return;
    const key = n.kind.key;
    const secs = (await inputSeconds(id)) ?? 1;
    let vals = await api.presetFromNode(unwrap(n.kind.values) as ParamValue[], toWire(unwrap(patch) as Patch).envelopes, secs);
    // A Mixer holds only the settings of its used inlets; the stored preset has them all.
    const full = key === MIXER_KEY ? await loadDef(key, null) : null;
    if (full && vals.length < full.params.length) vals = [...vals, ...full.params.slice(vals.length).map(defaultValue)];
    const old = (yours[key] ?? []).find((x) => x.name === name) as Record<string, unknown> | undefined;
    await api.saveUserPreset(key, { ...(old ?? {}), name, values: vals, duration: secs });
    await loadYours(key);
    setPatch("nodes", (x) => x.id === id, "kind", produce((k) => k.type === "process" && (k.preset = `u:${name}`)));
  }
  async function renameNodePreset(id: number, from: string, to: string) {
    const n = node(id);
    if (n?.kind.type !== "process") return;
    const key = n.kind.key;
    await api.renameUserPreset(key, from, to);
    await loadYours(key);
    setPatch(
      produce((p) => {
        for (const m of p.nodes) if (m.kind.type === "process" && m.kind.key === key && m.kind.preset === `u:${from}`) m.kind.preset = `u:${to}`;
      }),
    );
  }
  async function deleteNodePreset(id: number, name: string) {
    const n = node(id);
    if (n?.kind.type !== "process") return;
    const key = n.kind.key;
    await api.deleteUserPreset(key, name);
    await loadYours(key);
    setPatch(
      produce((p) => {
        for (const m of p.nodes) if (m.kind.type === "process" && m.kind.key === key && m.kind.preset === `u:${name}`) m.kind.preset = null;
      }),
    );
  }
  function nodePresetRow(n: PNode) {
    return (
      <PresetRow
        choices={presetChoices(n)}
        value={n.kind.type === "process" ? (n.kind.preset ?? null) : null}
        onChoose={(v) => void chooseNodePreset(n.id, v)}
        onSave={(name) => saveNodePreset(n.id, name)}
        onRename={(a, b) => renameNodePreset(n.id, a, b)}
        onDelete={(name) => deleteNodePreset(n.id, name)}
      />
    );
  }

  // ---- canvas geometry ----------------------------------------------------------------------

  let canvas!: HTMLDivElement;
  const toCanvas = (cx: number, cy: number): [number, number] => {
    const r = canvas.getBoundingClientRect();
    const v = view();
    return [(cx - r.left - v.x) / v.zoom, (cy - r.top - v.y) / v.zoom];
  };

  function inletTypes(n: PNode): PortType[] {
    // A Mixer shows one more inlet than the engine sees (its free one).
    if (n.kind.type === "process" && n.kind.key === MIXER_KEY) return Array(n.kind.inlets ?? 2).fill("audio");
    const c = nodeCheck(n.id);
    if (c && c.inlets.length) return c.inlets;
    switch (n.kind.type) {
      case "input":
      case "envelope":
        return [];
      case "picture":
        return ["picture" as PortType];
      case "output":
      case "analyse":
      case "extract_pitch":
      case "extract_formants":
      case "formant_snapshot":
        return ["audio"];
      case "resynthesise":
        return ["spectral"];
      case "process": {
        if (n.kind.key === MIXER_KEY) return Array(n.kind.inlets ?? 2).fill("audio");
        const s = summary(n.kind.key);
        const input = s?.input ?? "wav";
        if (input === "none" || input === "photo") return [];
        if (input.startsWith("dual")) return input.endsWith("ana") ? ["spectral", "spectral"] : ["audio", "audio"];
        if (input === "ana") return ["spectral"];
        if (input === "curve") return ["curve"];
        return ["audio"];
      }
    }
  }
  const outletType = (n: PNode): PortType | null => {
    if (n.kind.type === "output" || n.kind.type === "picture") return null;
    if (n.kind.type === "envelope") return "envelope";
    const fallback: Partial<Record<Kind["type"], PortType>> = { analyse: "spectral", extract_pitch: "curve", extract_formants: "formants", formant_snapshot: "snapshot" };
    if (n.kind.type === "input" && n.kind.source.type === "data") return n.kind.source.data;
    if (n.kind.type === "input" && n.kind.source.type === "curve_file") return "curve";
    return nodeCheck(n.id)?.outlet ?? fallback[n.kind.type] ?? "audio";
  };
  const outPos = (n: PNode): [number, number] => [n.pos[0] + NODE_W, n.pos[1] + PORT_Y0];
  const inPos = (n: PNode, i: number): [number, number] => [n.pos[0], n.pos[1] + PORT_Y0 + PORT_DY * i];
  /** A drawing-capable Praat node's picture outlet: under its audio outlet. */
  const picOutPos = (n: PNode): [number, number] => [n.pos[0] + NODE_W, n.pos[1] + PORT_Y0 + PORT_DY];
  /** The setting indices of a node's drawing switches; empty when it can't draw. */
  // Drawing follows the picture cable: a node draws while its picture outlet is cabled
  // (decided 2026-12-09). Derived state, so no undo step of its own.
  createEffect(() => {
    const fix: [number, number, boolean][] = [];
    for (const n of patch.nodes) {
      const want = patch.edges.some((e) => e.pic && e.from === n.id);
      for (const i of pictureToggles(n)) {
        const v = n.kind.type === "process" ? (n.kind.values[i] as { Toggle?: boolean } | undefined)?.Toggle : undefined;
        if (v !== undefined && v !== want) fix.push([n.id, i, want]);
      }
    }
    if (!fix.length) return;
    setPatch(
      produce((p) => {
        for (const [id, i, want] of fix) {
          const m = p.nodes.find((x) => x.id === id);
          if (m?.kind.type === "process") m.kind.values[i] = { Toggle: want } as ParamValue;
        }
      }),
    );
  });
  // The pictures Picture nodes show: the source's latest cached result's, by cache key.
  const [pictures, setPictures] = createStore<Record<string, string | null>>({});
  function pictureOf(pictureNode: number): string | null {
    const src = patch.edges.find((e) => e.pic && e.to === pictureNode)?.from;
    const key = src !== undefined ? nodeCheck(src)?.cached : null;
    if (!key) return null;
    if (!(key in pictures)) {
      setPictures(key, null);
      void api.resultPicture(key).then((bytes) => {
        if (bytes.byteLength) setPictures(key, api.pngDataUrl(bytes));
      });
    }
    return pictures[key] ?? null;
  }
  const [bigPicture, setBigPicture] = createSignal<{ url: string; title: string } | null>(null);
  /** Resizing a Picture node by its corner (decided 2026-12-09). */
  function resizePicture(e: MouseEvent, id: number) {
    const n = node(id);
    if (n?.kind.type !== "picture") return;
    e.stopPropagation();
    e.preventDefault();
    remember();
    const start = { x: e.clientX, y: e.clientY, w: n.kind.w, h: n.kind.h };
    const z = view().zoom;
    const move = (ev: MouseEvent) =>
      setKind(id, (k) => {
        if (k.type !== "picture") return;
        k.w = Math.max(160, Math.round(start.w + (ev.clientX - start.x) / z));
        k.h = Math.max(100, Math.round(start.h + (ev.clientY - start.y) / z));
      }, true);
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  }
  function pictureToggles(n: PNode): number[] {
    if (n.kind.type !== "process" || summary(n.kind.key)?.backend !== "praat") return [];
    const d = procDef(n);
    return (d?.params ?? []).flatMap((p, i) => (isPictureToggle(p) ? [i] : []));
  }
  // Envelope inlets sit on setting rows, so their places are measured after layout.
  const [layoutTick, setLayoutTick] = createSignal(0);
  createEffect(on([() => JSON.stringify(patch), view, check, () => Object.keys(defs).length], () => requestAnimationFrame(() => setLayoutTick((t) => t + 1))));
  const envPortPos = (to: number, param: number): [number, number] | null => {
    layoutTick();
    const el = canvas?.querySelector(`[data-env-node="${to}"][data-env-param="${param}"]`);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return toCanvas(r.left + r.width / 2, r.top + r.height / 2);
  };
  const edgeEnds = (e: PEdge): [[number, number], [number, number]] | null => {
    const a = node(e.from);
    const b = node(e.to);
    if (!a || !b) return null;
    if (e.param !== undefined) {
      const end = envPortPos(e.to, e.param);
      return end ? [outPos(a), end] : null;
    }
    if (e.pic) return [picOutPos(a), inPos(b, 0)];
    return [outPos(a), inPos(b, e.inlet)];
  };
  // ---- cable routing (decided 2026-12-21): around the nodes, never behind them ----------------
  // View ▸ Orthogonal cables: right angles with rounded bends; off (the default), free curves the
  // shortest way (2026-12-23).
  const ORTHO_KEY = "shinui.orthogonalCables";
  const [ortho, setOrtho] = createSignal(localStorage.getItem(ORTHO_KEY) === "1");
  // Node sizes, read after layout; only a real change re-routes.
  const [sizes, setSizes] = createSignal(new Map<number, [number, number]>(), {
    equals: (a, b) => a.size === b.size && [...a].every(([k, v]) => b.get(k)?.[0] === v[0] && b.get(k)?.[1] === v[1]),
  });
  createEffect(on(layoutTick, () => setSizes(new Map(patch.nodes.map((n) => [n.id, sizeOf(n.id)])))));
  const rectOf = (n: PNode): Rect => {
    const [w, h] = sizes().get(n.id) ?? [NODE_W, 120];
    return { l: n.pos[0], t: n.pos[1], r: n.pos[0] + w, b: n.pos[1] + h };
  };
  /** One request per cable: out of the outlet to the right, into the inlet from the left. */
  const reqFor = (a: Pt, b: Pt, from: PNode, to: PNode, pic?: boolean): Req => ({
    net: `${from.id}${pic ? "p" : ""}`,
    a,
    s: [Math.max(a[0], rectOf(from).r) + MARGIN, a[1]],
    t: [Math.min(b[0], rectOf(to).l) - MARGIN, b[1]],
    b,
  });
  /** Whether nodes are being dragged: then cables they don't touch keep their curves, and all are
   *  laid out again on release. */
  const [dragging, setDragging] = createSignal(false);
  type Laid = { rects: Rect[]; reqs: Req[]; keys: string[]; got: Route[]; ortho: boolean; whole: boolean };
  let laid: Laid | null = null;
  const close = (a: Pt | null, b: Pt | null) => (a && b ? Math.abs(a[0] - b[0]) < 0.75 && Math.abs(a[1] - b[1]) < 0.75 : a === b);
  /** Every cable's route, by edge index (null where a cable has no ends). */
  const routes = createMemo(() => {
    const rects = patch.nodes.map(rectOf);
    const idx: number[] = [];
    const reqs: Req[] = [];
    const keys: string[] = [];
    patch.edges.forEach((e, i) => {
      const ends = edgeEnds(e);
      const a = node(e.from);
      const b = node(e.to);
      if (!ends || !a || !b) return;
      idx.push(i);
      reqs.push(reqFor(ends[0], ends[1], a, b, e.pic));
      keys.push(`${e.from}>${e.to}/${e.inlet}/${e.param}/${e.pic}`);
    });
    const out: (Route | null)[] = patch.edges.map(() => null);
    const o = laid;
    const sameEnds = (k: number, j: number) => close(reqs[k].a, o!.reqs[j].a) && close(reqs[k].b, o!.reqs[j].b);
    // Panning and zooming measure the inlets anew but move nothing.
    const same =
      o && o.ortho === ortho() && (o.whole || dragging()) && o.keys.length === keys.length && o.rects.length === rects.length &&
      keys.every((s, k) => s === o.keys[k] && sameEnds(k, k)) &&
      rects.every((r, k) => close([r.l, r.t], [o.rects[k].l, o.rects[k].t]) && close([r.r, r.b], [o.rects[k].r, o.rects[k].b]));
    if (!same) {
      const keep = o && dragging() && !ortho() && !o.ortho ? keys.map((s, k) => { const j = o.keys.indexOf(s); return j >= 0 && sameEnds(k, j) ? o.got[j] : null; }) : undefined;
      laid = { rects, reqs, keys, got: routeAll(rects, reqs, ortho(), keep), ortho: ortho(), whole: !keep };
    }
    laid!.got.forEach((p, k) => (out[idx[k]] = p));
    return out;
  });
  /** The cable passing within `r` canvas pixels of (x, y), for dropping a node onto it. */
  function cableAt(x: number, y: number, r = 12): number {
    let best = -1;
    let bestD = r;
    routes().forEach((p, i) => {
      const d = p ? distanceTo(p.pts, x, y) : Infinity;
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    });
    return best;
  }

  // ---- canvas interaction ---------------------------------------------------------------------

  const [wire, setWire] = createSignal<{ from: number; x: number; y: number; pic?: boolean } | null>(null);
  /** The cable being dragged: routed too, to the pointer; a node under the pointer isn't avoided. */
  const wireRoute = createMemo(() => {
    const w = wire();
    const from = w && node(w.from);
    if (!w || !from) return null;
    const a: Pt = w.pic ? picOutPos(from) : outPos(from);
    const rects = patch.nodes.map(rectOf).filter((r) => !(w.x > r.l - MARGIN && w.x < r.r + MARGIN && w.y > r.t - MARGIN && w.y < r.b + MARGIN));
    return routeAll(rects, [{ net: "wire", a, s: [Math.max(a[0], rectOf(from).r) + MARGIN, a[1]], t: [w.x, w.y], b: null }], ortho())[0];
  });
  const [box, setBox] = createSignal<{ x0: number; y0: number; x1: number; y1: number } | null>(null);

  function onCanvasDown(e: MouseEvent) {
    if (e.button !== 0 && e.button !== 1) return;
    setFinder(null);
    setConvert(null);
    if (e.button === 0 && e.shiftKey) {
      const [x, y] = toCanvas(e.clientX, e.clientY);
      setBox({ x0: x, y0: y, x1: x, y1: y });
      const move = (ev: MouseEvent) => {
        const [mx, my] = toCanvas(ev.clientX, ev.clientY);
        setBox((b) => b && { ...b, x1: mx, y1: my });
      };
      const up = () => {
        const b = box();
        if (b) {
          const [lx, hx, ly, hy] = [Math.min(b.x0, b.x1), Math.max(b.x0, b.x1), Math.min(b.y0, b.y1), Math.max(b.y0, b.y1)];
          setSelected(new Set(patch.nodes.filter((n) => n.pos[0] + NODE_W > lx && n.pos[0] < hx && n.pos[1] + 40 > ly && n.pos[1] < hy).map((n) => n.id)));
          setSelectedEdge(null);
        }
        setBox(null);
        window.removeEventListener("mousemove", move);
        window.removeEventListener("mouseup", up);
      };
      window.addEventListener("mousemove", move);
      window.addEventListener("mouseup", up);
      return;
    }
    // Dragging empty canvas pans; a click without a drag clears the selection.
    const start = { cx: e.clientX, cy: e.clientY, v: view() };
    let moved = false;
    const move = (ev: MouseEvent) => {
      const dx = ev.clientX - start.cx;
      const dy = ev.clientY - start.cy;
      if (Math.abs(dx) + Math.abs(dy) > 3) moved = true;
      setView({ ...start.v, x: start.v.x + dx, y: start.v.y + dy });
    };
    const up = () => {
      if (!moved) {
        setSelected(new Set<number>());
        setSelectedEdge(null);
      }
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  }

  function onWheel(e: WheelEvent) {
    e.preventDefault();
    const r = canvas.getBoundingClientRect();
    const v = view();
    let zoom = Math.min(2, Math.max(0.3, v.zoom * Math.exp(-e.deltaY * 0.0015)));
    // Snap to 100 % on the way through, where text is sharpest.
    if (Math.abs(zoom - 1) < 0.06 && Math.abs(v.zoom - 1) > 1e-6) zoom = 1;
    const px = e.clientX - r.left;
    const py = e.clientY - r.top;
    setView({ zoom, x: px - ((px - v.x) * zoom) / v.zoom, y: py - ((py - v.y) * zoom) / v.zoom });
  }

  /** Duplicate (Ctrl+D): copies of the selected nodes beside them, with the cables among them and
   * their own curves; a setting driven by an Envelope node left behind goes back to its value. */
  function duplicateSelection() {
    const sel = selected();
    const src = patch.nodes.filter((n) => sel.has(n.id));
    if (!src.length) return;
    let next = nextId(patch);
    const ids = new Map<number, number>();
    for (const n of src) ids.set(n.id, next++);
    const own = (name: string) => /^own(\d+)_(\d+)$/.exec(name);
    const nodes: PNode[] = src.map((n) => {
      const kind = structuredClone(unwrap(n.kind)) as Kind;
      if (kind.type === "process")
        kind.values = kind.values.map((v) => {
          const r = (v as { EnvelopeRef?: EnvRef }).EnvelopeRef;
          if (!r) return v;
          const o = own(r.name);
          if (o) return { EnvelopeRef: { ...r, name: ownName(ids.get(Number(o[1])) ?? Number(o[1]), Number(o[2])) } } as ParamValue;
          const env = /^env(\d+)$/.exec(r.name);
          if (env && ids.has(Number(env[1]))) return { EnvelopeRef: { ...r, name: envName(ids.get(Number(env[1]))!) } } as ParamValue;
          return { Number: r.restore ?? r.min } as ParamValue;
        });
      return { ...structuredClone(unwrap(n)), id: ids.get(n.id)!, kind, pos: [n.pos[0] + 40, n.pos[1] + 40] as [number, number] };
    });
    const edges = patch.edges.filter((e) => ids.has(e.from) && ids.has(e.to)).map((e) => ({ ...e, from: ids.get(e.from)!, to: ids.get(e.to)! }));
    const curves = patch.envelopes.envelopes
      .filter((c) => {
        const o = own(c.name);
        return !!o && ids.has(Number(o[1]));
      })
      .map((c) => {
        const o = own(c.name)!;
        return { ...structuredClone(unwrap(c)), name: ownName(ids.get(Number(o[1]))!, Number(o[2])) };
      });
    remember();
    setPatch(
      produce((p) => {
        p.nodes.push(...nodes);
        p.edges.push(...edges);
        p.envelopes.envelopes.push(...curves);
      }),
    );
    setSelected(new Set(nodes.map((n) => n.id)));
    setSelectedEdge(null);
  }
  /** Disconnect all: every cable to and from the node; settings its envelopes drove keep their values. */
  function disconnectAll(id: number) {
    if (!patch.edges.some((e) => e.from === id || e.to === id)) return;
    remember();
    setPatch(
      produce((p) => {
        const gone = p.edges.filter((e) => e.from === id || e.to === id);
        for (const e of gone) if (e.param !== undefined) releaseSetting(p, e.to, e.param);
        p.edges = p.edges.filter((e) => !gone.includes(e));
      }),
    );
    setSelectedEdge(null);
  }

  function onNodeDown(e: MouseEvent, id: number) {
    if (e.button !== 0) return;
    e.stopPropagation();
    raise(id);
    setConvert(null);
    setFinder(null);
    setSelectedEdge(null);
    let sel = selected();
    if (e.shiftKey) {
      sel = new Set(sel);
      if (sel.has(id)) sel.delete(id);
      else sel.add(id);
      setSelected(sel);
      return;
    }
    if (!sel.has(id)) {
      sel = new Set([id]);
      setSelected(sel);
    }
    const [sx, sy] = toCanvas(e.clientX, e.clientY);
    const origin = new Map(patch.nodes.filter((n) => sel.has(n.id)).map((n) => [n.id, [...n.pos] as [number, number]]));
    let moved = false;
    const move = (ev: MouseEvent) => {
      const [mx, my] = toCanvas(ev.clientX, ev.clientY);
      if (!moved) {
        if (Math.hypot(mx - sx, my - sy) < 3) return;
        moved = true;
        setDragging(true);
        remember();
      }
      setPatch(
        produce((p) => {
          for (const n of p.nodes) {
            const o = origin.get(n.id);
            if (o) n.pos = [Math.round(o[0] + mx - sx), Math.round(o[1] + my - sy)];
          }
        }),
      );
      const hit = portUnder(ev, sel);
      const c = hit && chainOf(sel);
      markDrop(hit && c && planFor(c.ports, hit.t) ? hit.el : null);
    };
    const up = (ev: MouseEvent) => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      markDrop(null);
      setDragging(false);
      if (moved) void dropDragged(ev, sel);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  }

  /** The inlet under the pointer when a cable is dropped. Looked up by position: WebKitGTK can
   * report the element the press started on as the mouse-up's target. */
  const inletAt = (ev: MouseEvent) => document.elementFromPoint(ev.clientX, ev.clientY)?.closest("[data-inlet]") as HTMLElement | null;
  const envPortAt = (ev: MouseEvent) => document.elementFromPoint(ev.clientX, ev.clientY)?.closest("[data-env-param]") as HTMLElement | null;

  /** Picks up the envelope cable at a setting's inlet: dropped on another one it moves, else it goes. */
  function grabEnvPort(e: MouseEvent, to: number, param: number) {
    const edge = patch.edges.find((x) => x.to === to && x.param === param);
    if (!edge) return;
    e.stopPropagation();
    e.preventDefault();
    const from = edge.from;
    remember();
    setPatch(
      produce((p) => {
        releaseSetting(p, to, param);
        p.edges = p.edges.filter((x) => !(x.to === to && x.param === param));
      }),
    );
    const [x, y] = toCanvas(e.clientX, e.clientY);
    setWire({ from, x, y });
    const move = (ev: MouseEvent) => {
      const [mx, my] = toCanvas(ev.clientX, ev.clientY);
      setWire({ from, x: mx, y: my });
    };
    const up = (ev: MouseEvent) => {
      setWire(null);
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      const ep = envPortAt(ev);
      if (ep) connectEnvelope(from, Number(ep.dataset.envNode), Number(ep.dataset.envParam));
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  }

  // A cable dropped on an inlet of the other kind (audio ↔ spectral) asks whether to put Analyse
  // or Resynthesise between them, in a small popup at the drop point (decided 2026-12-08).
  const [convert, setConvert] = createSignal<{ x: number; y: number; from: number; to: number; inlet: number; kind: "analyse" | "resynthesise" } | null>(null);
  function dropCable(ev: MouseEvent, from: number, to: number, inlet: number, alreadyRemembered: boolean) {
    if (to === from) return;
    const a = node(from);
    const b = node(to);
    const out = a ? outletType(a) : null;
    const into = b ? inletTypes(b)[inlet] : null;
    const kind = (out === "audio" || out === "audioSet") && into === "spectral" ? "analyse" : out === "spectral" && into === "audio" ? "resynthesise" : null;
    if (!kind) {
      if (alreadyRemembered) setPatch("edges", (es) => [...es.filter((x) => !(x.to === to && x.inlet === inlet && x.param === undefined)), { from, to, inlet }]);
      else connect(from, to, inlet);
      return;
    }
    setConvert({ ...freeSpot(ev, from, to, inlet), from, to, inlet, kind });
  }
  /** Where the popup covers no node: the cable's middle, else left of, above or below the
   * target node, else the drop point (user, 2026-12-08). Canvas-area pixels, top-left corner. */
  function freeSpot(ev: MouseEvent, from: number, to: number, inlet: number): { x: number; y: number } {
    const r = canvas.getBoundingClientRect();
    const w = 300;
    const h = 46;
    const nodes = [...canvas.querySelectorAll(".nw-node")].map((el) => el.getBoundingClientRect());
    const free = (x: number, y: number) =>
      x >= 0 && y >= 0 && x + w <= r.width && y + h <= r.height &&
      !nodes.some((n) => x + r.left < n.right + 6 && x + r.left + w > n.left - 6 && y + r.top < n.bottom + 6 && y + r.top + h > n.top - 6);
    const toScreen = ([cx, cy]: [number, number]): [number, number] => [cx * view().zoom + view().x, cy * view().zoom + view().y];
    const a = node(from);
    const b = node(to);
    const target = canvas.querySelector(`.nw-node[data-id="${to}"]`)?.getBoundingClientRect();
    const tries: [number, number][] = [];
    if (a && b) {
      const [x1, y1] = toScreen(outPos(a));
      const [x2, y2] = toScreen(inPos(b, inlet));
      tries.push([(x1 + x2) / 2 - w / 2, (y1 + y2) / 2 - h / 2]);
    }
    if (target) {
      const tx = target.left - r.left;
      const ty = target.top - r.top;
      tries.push([tx - w - 16, ty], [tx, ty - h - 12], [tx, target.bottom - r.top + 12], [target.right - r.left + 16, ty]);
    }
    const spot = tries.find(([x, y]) => free(x, y));
    return spot ? { x: spot[0], y: spot[1] } : { x: ev.clientX - r.left + 10, y: ev.clientY - r.top - 18 };
  }
  /** Yes: Mix Multichannel to Stereo between the node and what feeds its first inlet. */
  async function insertChannelMixer() {
    const id = channelOffer();
    setChannelOffer(null);
    const b = id === null ? undefined : node(id);
    const e = b && patch.edges.find((x) => x.to === b.id && x.inlet === 0 && x.param === undefined);
    const a = e && node(e.from);
    if (!b || !e || !a) return;
    const mix = await addPlaced({ key: "builtin_mix_to_stereo" }, b.pos[0] - NODE_W - 60, b.pos[1], -1);
    setPatch("edges", (es) => [
      ...es.filter((x) => !(x.to === b.id && x.inlet === 0 && x.param === undefined)),
      { from: a.id, to: mix, inlet: 0 },
      { from: mix, to: b.id, inlet: 0 },
    ]);
  }
  async function insertConversion() {
    const c = convert();
    setConvert(null);
    const a = c && node(c.from);
    const b = c && node(c.to);
    if (!c || !a || !b) return;
    const [x1, y1] = outPos(a);
    const [x2, y2] = inPos(b, c.inlet);
    const id = await addPlaced({ utility: c.kind }, (x1 + x2 - NODE_W) / 2, (y1 + y2) / 2 - 20, 0);
    setPatch("edges", (es) => [
      ...es.filter((x) => !(x.to === c.to && x.inlet === c.inlet && x.param === undefined)),
      { from: c.from, to: id, inlet: 0 },
      { from: id, to: c.to, inlet: c.inlet },
    ]);
  }

  /** Drags a new cable from `from`'s outlet; dropped on an inlet, it connects. */
  function startWire(e: MouseEvent, from: number, pic = false) {
    if (e.button === 2) return; // right-click opens the port menu
    e.stopPropagation();
    e.preventDefault();
    const [x, y] = toCanvas(e.clientX, e.clientY);
    setWire({ from, x, y, pic });
    const move = (ev: MouseEvent) => {
      const [mx, my] = toCanvas(ev.clientX, ev.clientY);
      setWire({ from, x: mx, y: my, pic });
    };
    const up = (ev: MouseEvent) => {
      setWire(null);
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      if (node(from)?.kind.type === "envelope") {
        const ep = envPortAt(ev);
        if (ep) connectEnvelope(from, Number(ep.dataset.envNode), Number(ep.dataset.envParam));
        return;
      }
      const t = inletAt(ev);
      if (!t) return;
      const to = Number(t.dataset.node);
      // Picture cables go only into Picture nodes, and nothing else does.
      if (pic) {
        if (node(to)?.kind.type === "picture" && !patch.edges.some((x) => x.pic && x.from === from && x.to === to)) {
          remember();
          setPatch("edges", (es) => [...es.filter((x) => x.to !== to), { from, to, inlet: 0, pic: true }]);
        }
        return;
      }
      if (node(to)?.kind.type === "picture") return;
      dropCable(ev, from, to, Number(t.dataset.inlet), false);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  }

  /** Picks up the cable in an inlet: dropped on another inlet it moves, on empty canvas it goes. */
  function grabInlet(e: MouseEvent, to: number, inlet: number) {
    if (e.button === 2) return; // right-click opens the port menu
    const i = patch.edges.findIndex((x) => x.to === to && x.inlet === inlet && x.param === undefined);
    if (i < 0) return;
    e.stopPropagation();
    e.preventDefault();
    const from = patch.edges[i].from;
    const pic = !!patch.edges[i].pic;
    remember();
    setPatch("edges", (es) => es.filter((_, j) => j !== i));
    const [x, y] = toCanvas(e.clientX, e.clientY);
    setWire({ from, x, y, pic });
    const move = (ev: MouseEvent) => {
      const [mx, my] = toCanvas(ev.clientX, ev.clientY);
      setWire({ from, x: mx, y: my, pic });
    };
    const up = (ev: MouseEvent) => {
      setWire(null);
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      const t = inletAt(ev);
      if (!t) return;
      const target = Number(t.dataset.node);
      if (pic) {
        if (node(target)?.kind.type === "picture") setPatch("edges", (es) => [...es.filter((x) => x.to !== target), { from, to: target, inlet: 0, pic: true }]);
        return;
      }
      if (node(target)?.kind.type === "picture") return;
      dropCable(ev, from, target, Number(t.dataset.inlet), true);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  }

  /** A node dropped onto a cable goes into it: the cable's source feeds it, it feeds the target. */
  async function place(item: DragItem, x: number, y: number) {
    const hit = cableAt(x, y);
    const id = await addNode(item, x, y);
    if (hit < 0) return;
    const e = patch.edges[hit];
    const n = node(id);
    if (!e || !n || !inletTypes(n).length || outletType(n) === null) return;
    setPatch("edges", (es) => [...es.filter((_, j) => j !== hit), { from: e.from, to: id, inlet: 0 }, { from: id, to: e.to, inlet: e.inlet }]);
  }

  function onDrop(e: DragEvent) {
    e.preventDefault();
    const raw = e.dataTransfer?.getData("application/x-shinui-node");
    markDrop(null);
    setDragItem(null);
    if (!raw) return;
    const item = JSON.parse(raw) as DragItem;
    const t = portTarget(document.elementFromPoint(e.clientX, e.clientY));
    if (t && dropPlan(item, t)) {
      void patchAtPort(item, t);
      return;
    }
    const [x, y] = toCanvas(e.clientX, e.clientY);
    void place(item, x, y);
  }

  // ---- a palette node dropped on a port is patched there (decided 2026-12-16) -----------------
  // On an outlet: after it (a branch when the outlet already feeds others). On an inlet: before
  // it (in between when the inlet is fed; the old source is left unconnected when it can't feed
  // the new node). Audio ↔ spectral gets Analyse or Resynthesise in between, without asking.
  // A picture outlet takes a Picture node, a setting's envelope inlet an Envelope node.

  type PortTarget = { kind: "out"; node: number } | { kind: "in"; node: number; inlet: number } | { kind: "pic"; node: number } | { kind: "env"; node: number; param: number };
  type Conv = "analyse" | "resynthesise" | null;
  const [dragItem, setDragItem] = createSignal<DragItem | null>(null);
  const onDragEnd = () => {
    markDrop(null);
    setDragItem(null);
  };
  window.addEventListener("dragend", onDragEnd);
  onCleanup(() => window.removeEventListener("dragend", onDragEnd));
  let lit: Element | null = null;
  function markDrop(el: Element | null) {
    if (lit === el) return;
    lit?.classList.remove("drop-ok");
    el?.classList.add("drop-ok");
    lit = el;
  }
  function onCanvasDragOver(e: DragEvent) {
    const item = dragItem();
    const el = (document.elementFromPoint(e.clientX, e.clientY)?.closest(".nw-port, .nw-env-port") ?? null) as Element | null;
    const t = item && portTarget(el);
    markDrop(item && t && dropPlan(item, t) ? el : null);
  }
  function portTarget(el: Element | null): PortTarget | null {
    const p = el?.closest(".nw-port, .nw-env-port") as HTMLElement | null | undefined;
    if (!p) return null;
    if (p.classList.contains("nw-env-port")) return { kind: "env", node: Number(p.dataset.envNode), param: Number(p.dataset.envParam) };
    const id = Number((p.closest(".nw-node") as HTMLElement | null)?.dataset.id);
    if (!Number.isFinite(id) || !node(id)) return null;
    if (p.classList.contains("in")) return { kind: "in", node: id, inlet: Number(p.dataset.inlet) };
    return p.title === "Picture" ? { kind: "pic", node: id } : { kind: "out", node: id };
  }
  /** What a palette item's node takes and gives, before it exists (as the engine's ports). */
  function itemPorts(item: DragItem): { type: Kind["type"]; key?: string; ins: PortType[]; out: PortType | null } {
    if ("utility" in item) {
      const u: Record<Utility, [PortType[], PortType | null]> = {
        input: [[], "audio"],
        output: [["audio"], null],
        analyse: [["audio"], "spectral"],
        resynthesise: [["spectral"], "audio"],
        envelope: [[], "envelope"],
        picture: [["picture" as PortType], null],
        extract_pitch: [["audio"], "curve"],
        extract_formants: [["audio"], "formants"],
        formant_snapshot: [["audio"], "snapshot"],
      };
      return { type: item.utility, ins: u[item.utility][0], out: u[item.utility][1] };
    }
    if (item.key === MIXER_KEY) return { type: "process", key: item.key, ins: ["audio", "audio"], out: "audio" };
    const sm = summary(item.key);
    const input = sm?.input ?? "wav";
    const ins: PortType[] =
      input === "none" || input === "photo" ? [] : input.startsWith("dual") ? (input.endsWith("ana") ? ["spectral", "spectral"] : ["audio", "audio"]) : input === "ana" ? ["spectral"] : input === "curve" ? ["curve"] : ["audio"];
    for (const q of defs[defKey(item.key, null)]?.params ?? []) {
      const k = q as unknown as { kind: string; buffer_kind?: string; required_envelope?: boolean; curve_axis?: string };
      if (k.kind === "formant_buffer_ref") ins.push(k.buffer_kind === "snapshot" ? "snapshot" : "formants");
      else if (k.required_envelope && k.curve_axis === "pitch_track") ins.push("curve");
    }
    const o = sm?.output ?? "wav";
    const out: PortType = o === "ana" || o === "dual_ana" ? "spectral" : o === "wav_glob" ? "audioSet" : o === "curve" ? "curve" : "audio";
    return { type: "process", key: item.key, ins, out };
  }
  /** The engine's `graph::accepts`: can `from` go into an inlet of type `to` on this node? */
  function accepts(from: PortType, to: PortType, target: { type: Kind["type"]; key?: string }, inletCount: number): boolean {
    if (from === to) return true;
    if (target.type === "formant_snapshot" && from === "formants" && to === "audio") return true;
    if (target.type === "output" && to === "audio" && (from === "curve" || from === "formants" || from === "snapshot")) return true;
    if (from !== "audioSet" || to !== "audio") return false;
    if (target.type === "output") return true;
    return target.type === "process" && (target.key === MIXER_KEY || inletCount === 1);
  }
  const conversion = (from: PortType, to: PortType): Conv => ((from === "audio" || from === "audioSet") && to === "spectral" ? "analyse" : from === "spectral" && to === "audio" ? "resynthesise" : null);
  /** The first inlet of the new node `from` fits, exactly, else through a conversion. */
  function intoNew(from: PortType, it: ReturnType<typeof itemPorts>): { inlet: number; via: Conv } | null {
    const j = it.ins.findIndex((t) => accepts(from, t, it, it.ins.length));
    if (j >= 0) return { inlet: j, via: null };
    const k = it.ins.findIndex((t) => conversion(from, t));
    return k >= 0 ? { inlet: k, via: conversion(from, it.ins[k]) } : null;
  }
  type Ports = ReturnType<typeof itemPorts>;
  /** A cable out of `t.node`'s outlet that the new node can take over: it feeds `to` instead. */
  type Through = { to: number; inlet: number; via: Conv };
  type Plan =
    | { kind: "pic" | "env" }
    | { kind: "out"; inlet: number; via: Conv; through: Through[] }
    | { kind: "in"; via: Conv; feed: { from: number; inlet: number; via: Conv } | null };
  const dropPlan = (item: DragItem, t: PortTarget): Plan | null => planFor(itemPorts(item), t);
  /** What dropping something with ports `it` on port `t` does, or null when it can't go there. */
  function planFor(it: Ports, t: PortTarget): Plan | null {
    const n = node(t.node);
    if (!n) return null;
    if (t.kind === "pic") return it.type === "picture" ? { kind: "pic" } : null;
    if (t.kind === "env") return it.type === "envelope" && n.kind.type === "process" ? { kind: "env" } : null;
    if (t.kind === "out") {
      const from = outletType(n);
      const m = from && from !== "envelope" ? intoNew(from, it) : null;
      if (!m) return null;
      // A cabled outlet: the new node goes in between, on every cable it can feed (decided
      // 2026-12-21); a cable it can't feed, even through a conversion, stays as it is.
      const through: Through[] = [];
      for (const e of patch.edges) {
        if (e.from !== t.node || e.param !== undefined || e.pic || !it.out || it.out === "envelope") continue;
        const tn = node(e.to);
        const to = tn && inletTypes(tn)[e.inlet];
        if (!tn || !to) continue;
        const ok = accepts(it.out, to, tn.kind, inletTypes(tn).length);
        const via = ok ? null : conversion(it.out, to);
        if (ok || via) through.push({ to: e.to, inlet: e.inlet, via });
      }
      return { kind: "out", ...m, through };
    }
    const to = inletTypes(n)[t.inlet];
    if (!to || !it.out || it.out === "envelope") return null;
    const via = accepts(it.out, to, n.kind, inletTypes(n).length) ? null : conversion(it.out, to);
    if (via === null && !accepts(it.out, to, n.kind, inletTypes(n).length)) return null;
    const e = patch.edges.find((x) => x.to === t.node && x.inlet === t.inlet && x.param === undefined && !x.pic);
    const src = e && node(e.from);
    const st = src && outletType(src);
    const m = st && st !== "envelope" ? intoNew(st, it) : null;
    return { kind: "in", via, feed: e && m ? { from: e.from, ...m } : null };
  }
  async function patchAtPort(item: DragItem, t: PortTarget) {
    const plan = dropPlan(item, t);
    if (!plan || !node(t.node)) return;
    if (plan.kind === "pic") return void addPictureNode(t.node);
    if (plan.kind === "env" && t.kind === "env") return createEnvelope(t.node, t.param);
    remember();
    const ids = await patchIn(t, plan, async (x, y, end) => {
      const id = await addPlaced(item, x, y, end === "head" ? 1 : -1, true);
      return { head: id, tail: id };
    });
    if (ids) setSelected(new Set([ids.head]));
  }
  /** Carries out a port plan. `put` places what was dropped with its head (for an outlet) or its
   *  tail (for an inlet) near (x, y) and says which nodes are its ends. No undo step of its own. */
  async function patchIn(t: PortTarget, plan: Plan, put: (x: number, y: number, end: "head" | "tail") => Promise<{ head: number; tail: number }>) {
    const n = node(t.node);
    if (!n || plan.kind === "pic" || plan.kind === "env") return null;
    const step = NODE_W + 60;
    const at = (what: DragItem, x: number, y: number) => addPlaced(what, x, y, plan.kind === "out" ? 1 : -1, true);
    const chain = (from: number, to: number, inlet: number, via: number | null): PEdge[] =>
      via === null ? [{ from, to, inlet }] : [{ from, to: via, inlet: 0 }, { from: via, to, inlet }];
    if (plan.kind === "out") {
      const conv = plan.via ? await at({ utility: plan.via }, n.pos[0] + step, n.pos[1]) : null;
      const ends = await put(n.pos[0] + step * (conv === null ? 1 : 2), n.pos[1], "head");
      const tailN = node(ends.tail)!;
      const convs: (number | null)[] = [];
      for (const d of plan.through) convs.push(d.via ? await at({ utility: d.via }, tailN.pos[0] + step, tailN.pos[1]) : null);
      const taken = (e: PEdge) => e.from === t.node && e.param === undefined && !e.pic && plan.through.some((d) => d.to === e.to && d.inlet === e.inlet);
      setPatch("edges", (es) => [
        ...es.filter((e) => !taken(e)),
        ...chain(t.node, ends.head, plan.inlet, conv),
        ...plan.through.flatMap((d, k) => chain(ends.tail, d.to, d.inlet, convs[k])),
      ]);
      return ends;
    }
    if (t.kind !== "in" || plan.kind !== "in") return null;
    const conv = plan.via ? await at({ utility: plan.via }, n.pos[0] - step, n.pos[1]) : null;
    const ends = await put(n.pos[0] - step * (conv === null ? 1 : 2), n.pos[1], "tail");
    const headN = node(ends.head)!;
    const f = plan.feed;
    const fconv = f?.via ? await at({ utility: f.via }, headN.pos[0] - step, headN.pos[1]) : null;
    setPatch("edges", (es) => [
      ...es.filter((e) => !(e.to === t.node && e.inlet === t.inlet && e.param === undefined)),
      ...chain(ends.tail, t.node, t.inlet, conv),
      ...(f ? chain(f.from, ends.head, f.inlet, fconv) : []),
    ]);
    return ends;
  }

  // ---- canvas nodes dropped on a port are patched there too (decided 2026-12-21) ----------------
  // A single node, or selected nodes forming one chain, with no cable to the rest of the patch
  // (envelopes driving their settings may stay). Same rules as palette drops.

  /** The dragged selection as one chain: its ends and what it takes and gives, else null. */
  function chainOf(sel: Set<number>): { head: number; tail: number; ports: Ports } | null {
    const outside = patch.edges.some((e) => sel.has(e.from) !== sel.has(e.to) && !(e.param !== undefined && sel.has(e.to)));
    if (outside) return null;
    const inner = patch.edges.filter((e) => sel.has(e.from) && sel.has(e.to));
    if (inner.some((e) => e.param !== undefined || e.pic) || inner.length !== sel.size - 1) return null;
    const next = new Map<number, number>();
    const hasIn = new Set<number>();
    for (const e of inner) {
      if (next.has(e.from) || hasIn.has(e.to)) return null;
      next.set(e.from, e.to);
      hasIn.add(e.to);
    }
    const heads = [...sel].filter((id) => !hasIn.has(id));
    if (heads.length !== 1) return null;
    let tail = heads[0];
    let seen = 1;
    while (next.has(tail)) {
      tail = next.get(tail)!;
      seen++;
    }
    if (seen !== sel.size) return null;
    const h = node(heads[0]);
    const tl = node(tail);
    if (!h || !tl) return null;
    const key = h.kind.type === "process" ? h.kind.key : undefined;
    const out = outletType(tl);
    return { head: heads[0], tail, ports: { type: h.kind.type, key, ins: inletTypes(h), out } as Ports };
  }
  /** The port under the pointer that isn't on one of the dragged nodes. */
  function portUnder(ev: MouseEvent, sel: Set<number>): { el: Element; t: PortTarget } | null {
    for (const el of document.elementsFromPoint(ev.clientX, ev.clientY)) {
      if (!el.closest(".nw-port, .nw-env-port")) continue;
      const t = portTarget(el);
      if (t && !sel.has(t.node)) return { el: el.closest(".nw-port, .nw-env-port")!, t };
    }
    return null;
  }
  /** Moves the dragged nodes so `anchor` sits at (x, y), or the whole block at the free spot
   *  nearest to that. */
  function moveBlock(sel: Set<number>, anchor: number, x: number, y: number, dir: -1 | 1) {
    const a = node(anchor);
    if (!a) return;
    const block = patch.nodes.filter((n) => sel.has(n.id)).map(rectNow);
    const [l, t] = [Math.min(...block.map((r) => r.l)), Math.min(...block.map((r) => r.t))];
    const [w, h] = [Math.max(...block.map((r) => r.r)) - l, Math.max(...block.map((r) => r.b)) - t];
    const [fx, fy] = nearestFree(drawnRects(sel), l + x - a.pos[0], t + y - a.pos[1], w, h, dir);
    setPatch(produce((p) => p.nodes.forEach((n) => sel.has(n.id) && (n.pos = [Math.round(n.pos[0] + fx - l), Math.round(n.pos[1] + fy - t)]))));
    showNode(anchor);
  }
  /** On release of a node drag: patch the dragged chain in at the port under the pointer. */
  async function dropDragged(ev: MouseEvent, sel: Set<number>) {
    const hit = portUnder(ev, sel);
    const c = chainOf(sel);
    if (!hit || !c) return;
    const plan = planFor(c.ports, hit.t);
    if (!plan) return;
    const n = node(hit.t.node)!;
    const step = NODE_W + 60;
    if (plan.kind === "pic") {
      moveBlock(sel, c.head, n.pos[0] + step, n.pos[1], 1);
      setPatch("edges", (es) => [...es.filter((e) => !(e.to === c.head && e.pic)), { from: hit.t.node, to: c.head, inlet: 0, pic: true }]);
      return;
    }
    if (plan.kind === "env" && hit.t.kind === "env") {
      moveBlock(sel, c.head, n.pos[0] - step, n.pos[1], -1);
      connectEnvelope(c.head, hit.t.node, hit.t.param, true);
      return;
    }
    await patchIn(hit.t, plan, async (x, y, end) => {
      moveBlock(sel, end === "head" ? c.head : c.tail, x, y, end === "head" ? 1 : -1);
      return { head: c.head, tail: c.tail };
    });
  }

  // ---- patch files (slice 2) -------------------------------------------------------------------

  async function startFolder(): Promise<string> {
    const last = localStorage.getItem(FOLDER_KEY);
    if (last) return last;
    // First time: the folder of the patch's first Input file, else the home folder.
    const first = patch.nodes.find((n) => n.kind.type === "input" && n.kind.source.type !== "unassigned");
    const p = first && first.kind.type === "input" && first.kind.source.type !== "unassigned" ? buffers().find((b) => b.buffer === (first.kind as { source: { buffer: number } }).source.buffer)?.path : null;
    return p ? folderOf(p) : await homeDir();
  }
  const rememberFolder = (p: string) => localStorage.setItem(FOLDER_KEY, folderOf(p));

  async function writeTo(p: string): Promise<boolean> {
    const { text, unsaved } = toFile(unwrap(patch), view(), buffers());
    try {
      await writePatchFile(p, text);
    } catch (e) {
      await dialog(`${baseName(p)}${PATCH_EXT}: ${e}`, { title: "Can't save patch", kind: "error" });
      return false;
    }
    batch(() => {
      setPath(p);
      setSaved(comparable(unwrap(patch)));
    });
    rememberFolder(p);
    for (const n of unsaved) await dialog(`Input ${n} uses a result that isn't saved as a file; it's saved without a source.`, { title: "Input without a file", kind: "warning" });
    return true;
  }
  async function saveAs(): Promise<boolean> {
    const chosen = await saveDialog({ defaultPath: `${await startFolder()}/${name()}${PATCH_EXT}`, filters: [{ name: "shinui patch", extensions: ["shinui-patch"] }] });
    if (!chosen) return false;
    return writeTo(chosen.endsWith(PATCH_EXT) ? chosen : `${chosen}${PATCH_EXT}`);
  }
  const save = () => (path() ? writeTo(path()!) : saveAs());

  /** Before replacing the patch: false if the user cancels. */
  async function settleUnsaved(): Promise<boolean> {
    if (!dirty()) return true;
    const r = await dialog(`Save changes to “${name()}”?`, { title: "Unsaved patch", buttons: { yes: "Save", no: "Don't save", cancel: "Cancel" } });
    if (r === "Yes" || r === "Save") return save();
    return r === "No" || r === "Don't save";
  }

  /** Cables into the audio inlet of a process that reads no Sound (its inlet was removed,
   *  decided 2026-12-17) are dropped quietly when a patch loads; the source stays. */
  function dropRemovedInlets(p: Patch): Patch {
    const byId = new Map(p.nodes.map((n) => [n.id, n]));
    const soundOut = (n: PNode): boolean => {
      if (n.kind.type === "analyse") return true;
      if (n.kind.type === "input") return n.kind.source.type !== "data" && n.kind.source.type !== "curve_file";
      if (n.kind.type !== "process") return false;
      const o = summary(n.kind.key)?.output ?? "wav";
      return o !== "curve";
    };
    const edges = p.edges.filter((e) => {
      if (e.pic || e.param !== undefined) return true;
      const to = byId.get(e.to);
      const from = byId.get(e.from);
      if (!to || !from || to.kind.type !== "process" || to.kind.key === MIXER_KEY) return true;
      const input = summary(to.kind.key)?.input;
      return !((input === "none" || input === "photo") && soundOut(from));
    });
    return edges.length === p.edges.length ? p : { ...p, edges };
  }

  // The stashed patch comes back before the process list has loaded, so its stale cables go
  // once the list is there (no undo step; same rule as opening a file).
  createEffect(on(allProcesses, (list, prev) => {
    if (!list.length || prev?.length) return;
    const p = dropRemovedInlets(unwrap(patch));
    if (p.edges.length !== patch.edges.length) setPatch("edges", p.edges);
  }));

  function replacePatch(loaded: Patch, file: string | null, v?: { x: number; y: number; zoom: number }) {
    const p = dropRemovedInlets(loaded);
    batch(() => {
      if (listening() !== null) toggleListen(listening()!);
      setEditAll(null);
      setFinder(null);
      setPatch(reconcile(p));
      setPath(file);
      setChainName(null);
      // A fresh starter counts as unchanged until it's edited; an opened file as saved.
      setSaved(comparable(p));
      setSelected(new Set<number>());
      setSelectedEdge(null);
      if (v) setView(v);
      undoStack.length = 0;
      redoStack.length = 0;
    });
  }

  async function newPatch() {
    if (!(await settleUnsaved())) return;
    const open = buffers();
    const buf = open.find((b) => b.buffer === startBuffer)?.buffer ?? open[0]?.buffer ?? null;
    replacePatch(starter(buf), null, { x: 0, y: 0, zoom: 1 });
  }

  async function openPatch() {
    if (!(await settleUnsaved())) return;
    const chosen = await openDialog({ defaultPath: await startFolder(), multiple: false, filters: [{ name: "shinui patch", extensions: ["shinui-patch"] }] });
    if (typeof chosen !== "string") return;
    const file = `${baseName(chosen)}${PATCH_EXT}`;
    let text: string;
    try {
      text = await readPatchFile(chosen);
    } catch (e) {
      await dialog(`${file}: ${e}`, { title: "Can't open patch", kind: "error" });
      return;
    }
    const parsed = parseFile(text);
    if (!parsed.ok) {
      await dialog(parsed.reason === "newer" ? `${file} was saved by a newer shinui.` : `${file} isn't a shinui patch.`, { title: "Can't open patch", kind: "error" });
      return;
    }
    rememberFolder(chosen);
    // Files the Inputs name that aren't open: ask, then open them in the editor.
    const missing = parsed.paths.filter((p) => !buffers().some((b) => b.path === p));
    if (missing.length) {
      const r = await dialog(`This patch uses files that aren't open:\n${missing.map((p) => `• ${p}`).join("\n")}`, { title: "Files not open", buttons: { ok: "Open files", cancel: "Leave unassigned" } });
      if (r === "Ok" || r === "Open files") {
        for (const p of missing) await api.openFile(p).catch(() => undefined);
        // The editor lists them too (opening a file doesn't announce itself the way a result does).
        void emitTo("main", "buffers-changed");
      }
      await refreshBuffers();
    }
    replacePatch(resolveInputs(parsed.nodes, parsed.edges, parsed.envelopes, buffers(), focused()), chosen, parsed.view);
  }

  // ---- tui-wave chains (slice 4) ------------------------------------------------------------------

  type ChainEntry = { name: string; steps: number; group: "user" | "vector"; path: string };
  const [importList, setImportList] = createSignal<{ entries: ChainEntry[]; x: number; y: number } | null>(null);
  async function showImport() {
    const entries = await invoke<ChainEntry[]>("list_tui_chains");
    const r = canvas.getBoundingClientRect();
    setImportList({ entries, x: Math.max(8, r.width / 2 - 200), y: 40 });
  }
  async function importChain(entry: ChainEntry) {
    if (!(await settleUnsaved())) return;
    setImportList(null);
    const got = await chainPatch(entry);
    if (!got) return;
    const [chainTitle, p, modules] = got;
    replacePatch(p, null, { x: 0, y: modules ? 300 : 0, zoom: 1 });
    // Named after the chain until saved; counts as unsaved.
    setChainName(chainTitle);
    setSaved(null);
  }
  /** A tui-wave chain as a patch: [title, patch, number of Envelope modules made]. */
  async function chainPatch(entry: ChainEntry): Promise<[string, Patch, number] | null> {
    let chainTitle: string;
    let p: Patch;
    try {
      [chainTitle, p] = await invoke<[string, Patch]>("import_tui_chain", { path: entry.path });
    } catch (e) {
      await dialog(`${entry.name}: ${e}`, { title: "Can't open patch", kind: "error" });
      return null;
    }
    // The main Input takes the active file's selection (decided 2026-12-08).
    const open = buffers();
    const buf = open.find((b) => b.buffer === startBuffer)?.buffer ?? open[0]?.buffer ?? null;
    const main = p.nodes.find((n) => n.id === 1 && n.kind.type === "input");
    if (main) main.kind = { type: "input", source: buf === null ? { type: "unassigned" } : { type: "selection", buffer: buf }, follow: true };
    // Each shared bank curve becomes an Envelope module cabled into every setting using it.
    let next = nextId(p);
    const modules = new Map<string, number>();
    const used = (name: string) => p.envelopes.envelopes.find((c) => c.name === name);
    for (const n of [...p.nodes]) {
      if (n.kind.type !== "process") continue;
      n.kind.values.forEach((v, i) => {
        const r = (v as { EnvelopeRef?: EnvRef }).EnvelopeRef;
        const curve = r && used(r.name);
        if (!r || !curve) return;
        let m = modules.get(r.name);
        if (m === undefined) {
          m = next++;
          modules.set(r.name, m);
          p.nodes.push({ id: m, kind: { type: "envelope", points: curve.points.map(([t, y]) => [t, y] as [number, number]) }, bypass: false, pos: [n.pos[0] - 300, n.pos[1] - 300] });
        }
        (n.kind as { values: ParamValue[] }).values[i] = { EnvelopeRef: { ...r, name: envName(m) } };
        p.edges.push({ from: m, to: n.id, inlet: 0, param: i });
      });
    }
    p.envelopes = { envelopes: p.envelopes.envelopes.filter((c) => !modules.has(c.name)) };
    return [chainTitle, p, modules.size];
  }

  // ---- patch presets (decided 2026-12-09) -------------------------------------------------------

  const [yourPatches, setYourPatches] = createSignal<string[]>([]);
  const [factoryPatches, setFactoryPatches] = createSignal<ChainEntry[]>([]);
  async function loadPatchPresets() {
    setYourPatches(await api.listPatchPresets());
    setFactoryPatches((await invoke<ChainEntry[]>("list_tui_chains")).filter((e) => e.group === "vector"));
  }
  void loadPatchPresets();
  type PresetRef = { factory: ChainEntry } | { yours: string };
  /** The editor's active file, else the first open one. */
  function activeBuffer(): number | null {
    const open = buffers();
    const a = editorActive() ?? Number(localStorage.getItem("shinui.activeBuffer"));
    return open.find((b) => b.buffer === a)?.buffer ?? open.find((b) => b.buffer === startBuffer)?.buffer ?? open[0]?.buffer ?? null;
  }
  /** A preset as a patch, its Inputs on the active file (keeping Selection / Whole file). */
  async function presetPatch(ref: PresetRef): Promise<[string, Patch] | null> {
    let p: Patch;
    let title: string;
    if ("factory" in ref) {
      const got = await chainPatch(ref.factory);
      if (!got) return null;
      [title, p] = got;
    } else {
      title = ref.yours;
      let text: string;
      try {
        text = await api.readPatchPreset(ref.yours);
      } catch (e) {
        await dialog(`${ref.yours}: ${e}`, { title: "Can't open patch", kind: "error" });
        return null;
      }
      const parsed = parseFile(text);
      if (!parsed.ok) {
        await dialog(parsed.reason === "newer" ? `${ref.yours} was saved by a newer shinui.` : `${ref.yours} isn't a shinui patch.`, { title: "Can't open patch", kind: "error" });
        return null;
      }
      p = { nodes: parsed.nodes as PNode[], edges: parsed.edges, envelopes: parsed.envelopes };
    }
    const buf = activeBuffer();
    for (const n of p.nodes) {
      if (n.kind.type !== "input") continue;
      const t = n.kind.source.type === "whole" ? "whole" : "selection";
      n.kind = { type: "input", source: buf === null ? { type: "unassigned" } : { type: t, buffer: buf }, follow: true };
    }
    return [title, p];
  }
  async function openPreset(ref: PresetRef) {
    if (!(await settleUnsaved())) return;
    const got = await presetPatch(ref);
    if (!got) return;
    replacePatch(got[1], null, { x: 0, y: 0, zoom: 1 });
    // Named after the preset until saved; counts as unsaved, like an imported chain.
    setChainName(got[0]);
    setSaved(null);
  }
  /** Adds a preset's nodes to the right of the current ones, as one undo step. */
  async function insertPreset(ref: PresetRef) {
    const got = await presetPatch(ref);
    if (!got) return;
    const q = got[1];
    let next = nextId(patch);
    const ids = new Map<number, number>();
    for (const n of q.nodes) ids.set(n.id, next++);
    const right = patch.nodes.length ? Math.max(...patch.nodes.map((n) => n.pos[0])) + NODE_W + 80 : 0;
    const top = patch.nodes.length ? Math.min(...patch.nodes.map((n) => n.pos[1])) : 0;
    const qLeft = q.nodes.length ? Math.min(...q.nodes.map((n) => n.pos[0])) : 0;
    const qTop = q.nodes.length ? Math.min(...q.nodes.map((n) => n.pos[1])) : 0;
    const rename = (name: string) => {
      const own = /^own(\d+)_(\d+)$/.exec(name);
      if (own) return ownName(ids.get(Number(own[1])) ?? Number(own[1]), Number(own[2]));
      const env = /^env(\d+)$/.exec(name);
      return env ? envName(ids.get(Number(env[1])) ?? Number(env[1])) : name;
    };
    const nodes: PNode[] = q.nodes.map((n) => {
      const kind = structuredClone(n.kind);
      if (kind.type === "process")
        kind.values = kind.values.map((v) => {
          const r = (v as { EnvelopeRef?: EnvRef }).EnvelopeRef;
          return r ? ({ EnvelopeRef: { ...r, name: rename(r.name) } } as ParamValue) : v;
        });
      return { ...n, id: ids.get(n.id)!, kind, pos: [n.pos[0] - qLeft + right, n.pos[1] - qTop + top] as [number, number] };
    });
    const edges = q.edges.filter((e) => ids.has(e.from) && ids.has(e.to)).map((e) => ({ ...e, from: ids.get(e.from)!, to: ids.get(e.to)! }));
    const curves = q.envelopes.envelopes.map((c) => ({ ...c, name: rename(c.name) }));
    remember();
    setPatch(
      produce((p) => {
        p.nodes.push(...nodes);
        p.edges.push(...edges);
        p.envelopes.envelopes.push(...curves);
      }),
    );
    setSelected(new Set(nodes.map((n) => n.id)));
    setSelectedEdge(null);
    // Scroll to them when any is out of view (decided 2026-12-09).
    if (!nodes.length) return;
    const r = canvas.getBoundingClientRect();
    const v = view();
    const x0 = Math.min(...nodes.map((n) => n.pos[0]));
    const y0 = Math.min(...nodes.map((n) => n.pos[1]));
    const x1 = Math.max(...nodes.map((n) => n.pos[0])) + NODE_W;
    const y1 = Math.max(...nodes.map((n) => n.pos[1])) + 120;
    const inView = v.x + x0 * v.zoom >= 0 && v.y + y0 * v.zoom >= 0 && v.x + x1 * v.zoom <= r.width && v.y + y1 * v.zoom <= r.height;
    if (!inView) setView({ ...v, x: 40 - x0 * v.zoom, y: 40 - y0 * v.zoom });
  }
  /** Saving the patch as a preset: the "Preset name" prompt. */
  const [presetSave, setPresetSave] = createSignal<{ name: string } | null>(null);
  async function savePatchPreset(name: string) {
    const n = name.trim();
    if (!n) return;
    if (yourPatches().includes(n) && !(await ask(`Replace “${n}”?`, { title: "Replace preset?", kind: "warning", okLabel: "Replace", cancelLabel: "Cancel" }))) return;
    const { text } = toFile(unwrap(patch), view(), buffers());
    try {
      await api.writePatchPreset(n, text);
    } catch (e) {
      await dialog(`${n}: ${e}`, { title: "Can't save patch", kind: "error" });
      return;
    }
    setPresetSave(null);
    await loadPatchPresets();
  }
  /** The "Patch presets" panel. */
  const [managing, setManaging] = createSignal<{ x: number; y: number; pick: PresetRef | null; renaming: string | null } | null>(null);
  function showManage() {
    const r = canvas.getBoundingClientRect();
    void loadPatchPresets();
    setManaging({ x: Math.max(8, r.width / 2 - 200), y: 40, pick: null, renaming: null });
  }
  async function renamePatch(from: string, to: string) {
    const n = to.trim();
    if (managing()?.renaming !== from) return;
    if (!n || n === from) return setManaging((m) => m && { ...m, renaming: null });
    if (yourPatches().includes(n)) {
      if (!(await ask(`Replace “${n}”?`, { title: "Replace preset?", kind: "warning", okLabel: "Replace", cancelLabel: "Cancel" }))) return;
      await api.deletePatchPreset(n);
    }
    try {
      await api.renamePatchPreset(from, n);
    } catch (e) {
      await dialog(`${from}: ${e}`, { title: "Can't rename preset", kind: "error" });
    }
    await loadPatchPresets();
    setManaging((m) => m && { ...m, renaming: null, pick: { yours: n } });
  }
  async function deletePatch(name: string) {
    await api.deletePatchPreset(name);
    await loadPatchPresets();
    setManaging((m) => m && { ...m, pick: null });
  }

  // ---- menus and keys ---------------------------------------------------------------------------

  const typingIn = (e: Event) => {
    const t = e.target as HTMLElement | null;
    return !!t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA");
  };
  const commands: Record<string, Command> = {
    newPatch: { label: "New patch", keys: ["Ctrl+N"], run: () => void newPatch() },
    openPatch: { label: "Open patch…", keys: ["Ctrl+O"], run: () => void openPatch() },
    importChain: { label: "Import tui-wave chain…", run: () => void showImport() },
    savePatchPreset: { label: "Save Patch as Preset…", run: () => setPresetSave({ name: chainName() ?? "" }) },
    managePresets: { label: "Manage Presets…", run: () => showManage() },
    save: { label: "Save", keys: ["Ctrl+S"], run: () => void save() },
    saveAs: { label: "Save as…", keys: ["Ctrl+Shift+S"], run: () => void saveAs() },
    closeWindow: { label: "Close window", keys: ["Ctrl+W"], run: () => void getCurrentWindow().close() },
    undo: { label: "Undo", keys: ["Ctrl+Z"], run: () => step(true), enabled: () => undoStack.length > 0 },
    redo: { label: "Redo", keys: ["Ctrl+Shift+Z", "Ctrl+Y"], run: () => step(false), enabled: () => redoStack.length > 0 },
    bypass: {
      label: "Bypass",
      keys: ["B"],
      run: () => toggleBypass([...selected()]),
      enabled: () => [...selected()].some((id) => node(id)?.kind.type === "process"),
    },
    remove: { label: "Delete", keys: ["Del", "Backspace"], run: () => removeSelection(), enabled: () => selected().size > 0 || selectedEdge() !== null },
    patchThrough: { label: "Delete and patch through", keys: ["Shift+Del"], run: () => deleteAndPatchThrough(), enabled: () => selected().size > 0 },
    duplicate: { label: "Duplicate", keys: ["Ctrl+D"], run: () => duplicateSelection(), enabled: () => selected().size > 0 },
    help: {
      label: "Help",
      keys: ["F1"],
      run: () => openHelp([...selected()][0]),
      enabled: () => selected().size === 1 && node([...selected()][0])?.kind.type === "process",
    },
    orthogonalCables: {
      label: "Orthogonal cables",
      checked: () => ortho(),
      run: () => {
        const on = !ortho();
        setOrtho(on);
        localStorage.setItem(ORTHO_KEY, on ? "1" : "0");
      },
    },
    selectAll: {
      label: "Select all",
      keys: ["Ctrl+A"],
      run: () => {
        setSelected(new Set(patch.nodes.map((n) => n.id)));
        setSelectedEdge(null);
      },
    },
  };
  const menus: MenuDef[] = [
    { label: "File", mnemonic: "f", items: [{ command: "newPatch" }, { command: "openPatch" }, { command: "importChain" }, { separator: true }, { command: "save" }, { command: "saveAs" }, { separator: true }, { command: "closeWindow" }] },
    { label: "Edit", mnemonic: "e", items: [{ command: "undo" }, { command: "redo" }, { separator: true }, { command: "bypass" }, { command: "remove" }, { command: "patchThrough" }, { command: "selectAll" }, { separator: true }, { dynamic: () => [{ label: "Arrange", sub: ARRANGE_ITEMS.map((a) => ({ label: a.label, run: () => arrange(a.how) })) }] }] },
    { label: "View", mnemonic: "v", items: [{ command: "orthogonalCables" }, { separator: true }, { dynamic: themeMenu }] },
    {
      label: "Presets",
      mnemonic: "p",
      items: [
        { command: "savePatchPreset" },
        { command: "managePresets" },
        { separator: true },
        {
          dynamic: () => {
            const entry = (label: string, ref: PresetRef) => ({ label, sub: [{ label: "Open", run: () => void openPreset(ref) }, { label: "Insert", run: () => void insertPreset(ref) }] });
            return [
              // Factory, a line, then yours (decided 2026-12-09: no group headings in the menu).
              ...factoryPatches().map((e) => entry(e.name, { factory: e })),
              ...(factoryPatches().length ? [{ label: "", separator: true }] : []),
              ...(yourPatches().length ? yourPatches().map((n) => entry(n, { yours: n })) : [{ label: "No patch presets yet.", note: true }]),
            ];
          },
        },
      ],
    },
  ];

  onMount(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (managing()) setManaging(null);
        else if (presetSave()) setPresetSave(null);
        else if (importList()) setImportList(null);
        else if (convert()) setConvert(null);
        else if (finder()) setFinder(null);
        else if (timeEdit()) setTimeEdit(null);
        else if (curveEdit()) setCurveEdit(null);
        else if (help()) setHelp(null);
        else if (editAll()) setEditAll(null);
        else if (!typingIn(e)) {
          setSelected(new Set<number>());
          setSelectedEdge(null);
        }
        return;
      }
      // Typing in a field keeps its own keys (Ctrl+A, Backspace, Ctrl+Z); the file commands work anywhere.
      for (const [id, c] of Object.entries(commands)) {
        if (!c.keys?.some((k) => matches(k, e))) continue;
        if (typingIn(e) && !["newPatch", "openPatch", "save", "saveAs", "closeWindow"].includes(id)) return;
        e.preventDefault();
        if (!c.enabled || c.enabled()) c.run();
        return;
      }
    };
    window.addEventListener("keydown", key);
    onCleanup(() => window.removeEventListener("keydown", key));
  });

  // The window closes as such; its patch stays in the stash, so nothing is lost.

  // ---- what the cards and inspector show ------------------------------------------------------

  // "Inlet n isn't connected." is left out: an unpatched inlet is obvious (decided 2026-12-08).
  const shown = (p: Problem) => p.code !== "missingInput";
  const problemsOf = (id: number) => check().problems.filter((p) => p.node === id && p.edge === null && shown(p));
  const warningsOf = (id: number) => check().warnings.filter((p) => p.node === id && p.edge === null);
  const edgeProblem = (i: number) => check().problems.find((p) => p.edge === i && shown(p)) ?? check().warnings.find((p) => p.edge === i);
  const needsRender = () => patch.nodes.filter((n) => n.kind.type !== "input" && n.kind.type !== "output" && nodeCheck(n.id)?.ready && !nodeCheck(n.id)?.cached).length;
  const destLabel = (k: Kind) =>
    k.type !== "output" ? "" : k.dest.type === "new_buffer" ? "New buffer" : k.dest.type === "replace_selection" ? "Replace selection" : k.dest.path.split(/[\\/]/).pop()!;

  function title(n: PNode): string {
    switch (n.kind.type) {
      case "input":
        return "Input";
      case "output":
        return "Output";
      case "analyse":
        return "Analyse";
      case "resynthesise":
        return "Resynthesise";
      case "envelope":
        return "Envelope";
      case "picture":
        return "Picture";
      case "extract_pitch":
        return "Extract Pitch";
      case "extract_formants":
        return "Extract Formants";
      case "formant_snapshot":
        return "Formant Snapshot";
      case "process":
        return summary(n.kind.key)?.title ?? n.kind.key;
    }
  }
    function tag(n: PNode): [string, string] {
    switch (n.kind.type) {
      case "input":
      case "output":
        return ["I/O", C.subtext0];
      case "analyse":
      case "resynthesise":
        return ["Spectral", C.peach];
      case "envelope":
        return ["Env", C.yellow];
      case "picture":
        return ["", pictureColor()];
      case "extract_pitch":
      case "extract_formants":
      case "formant_snapshot":
        return [BACKEND_LABEL.cdp, BACKEND_COLOR.cdp];
      case "process": {
        if (n.kind.key === MIXER_KEY) return ["Mix", C.green];
        const s = summary(n.kind.key);
        return [BACKEND_LABEL[s?.backend ?? ""] ?? "", BACKEND_COLOR[s?.backend ?? ""] ?? C.subtext0];
      }
    }
  }
  /** Spectral processes stand out in the browser (peach, "spectral" badge). */
  const isSpectral = (p: ProcessSummary) => p.input.includes("ana") || p.output.includes("ana");

  // Thumbnails: the input file's outline, or a node's cached result.
  const [peaksFor, setPeaksFor] = createStore<Record<string, number[]>>({});
  function thumbKey(n: PNode): string | null {
    if (n.kind.type === "input") {
      const src = n.kind.source;
      if (src.type === "data") return `data:${src.id}`;
      if (src.type === "curve_file") return `file:${src.path}`;
      const b = srcBuffer(src);
      return b === null ? null : `buf:${b}:${buffers().find((x) => x.buffer === b)?.generation ?? 0}`;
    }
    if (n.kind.type === "analyse" || n.kind.type === "output") return null;
    const c = nodeCheck(n.id);
    return c?.cached && c.outlet !== "spectral" ? c.cached : null;
  }
  createEffect(() => {
    for (const n of patch.nodes) {
      const k = thumbKey(n);
      if (!k || peaksFor[k]) continue;
      if (k.startsWith("buf:")) {
        const b = Number(k.split(":")[1]);
        const info = buffers().find((x) => x.buffer === b);
        // Not known yet (the file list loads after the patch): try again when it arrives.
        if (!info || !info.frames) continue;
        setPeaksFor(k, []);
        void api.peaks(b, 0, 0, info.frames / 87, 87).then((p) => {
          const out: number[] = [];
          for (let i = 0; i < p.length; i += 2) out.push(Math.max(Math.abs(p[i] || 0), Math.abs(p[i + 1] || 0)));
          setPeaksFor(k, out);
        });
      } else {
        setPeaksFor(k, []);
        void resultPeaks(k, 87).then((p) => setPeaksFor(k, p));
      }
    }
  });
  // Small graphs of pitch curves and formant data (decided 2026-12-10): the curve's line, a
  // formant heat map, a snapshot's line.
  type DataThumb = { line: string } | { image: string } | null;
  const [dataThumbs, setDataThumbs] = createStore<Record<string, DataThumb>>({});
  const curveLine = (pts: [number, number][]) => {
    const voiced = pts.filter((p) => p[1] > 0);
    if (!voiced.length) return "";
    const t1 = Math.max(1e-9, pts[pts.length - 1][0]);
    const lo = Math.log(Math.min(...voiced.map((p) => p[1])));
    const hi = Math.log(Math.max(...voiced.map((p) => p[1])));
    const span = hi - lo || 1;
    let d = "";
    let pen = false;
    for (const [t, hz] of pts) {
      if (hz <= 0) {
        pen = false;
        continue;
      }
      d += `${pen ? "L" : "M"}${((t / t1) * 244).toFixed(1)},${(27 - ((Math.log(hz) - lo) / span) * 24).toFixed(1)}`;
      pen = true;
    }
    return d;
  };
  const formantThumb = (windows: number, bins: number, db: number[]): DataThumb => {
    if (!bins) return null;
    if (windows <= 1) {
      const d = db.slice(0, bins).map((v, b) => `${b ? "L" : "M"}${((b / Math.max(1, bins - 1)) * 244).toFixed(1)},${(3 + (Math.min(0, Math.max(-60, v)) / -60) * 24).toFixed(1)}`).join("");
      return { line: d };
    }
    const c = document.createElement("canvas");
    c.width = 244;
    c.height = 30;
    const ctx = c.getContext("2d")!;
    const img = ctx.createImageData(244, 30);
    for (let x = 0; x < 244; x++) {
      const w = Math.min(windows - 1, Math.floor((x / 244) * windows));
      for (let y = 0; y < 30; y++) {
        const b = Math.min(bins - 1, Math.floor(((29 - y) / 30) * bins));
        const f = Math.max(0, Math.min(1, (db[w * bins + b] + 60) / 60));
        const o = (y * 244 + x) * 4;
        img.data[o] = 0x45 + (0xcb - 0x45) * f;
        img.data[o + 1] = 0x47 + (0xa6 - 0x47) * f;
        img.data[o + 2] = 0x5a + (0xf7 - 0x5a) * f;
        img.data[o + 3] = f > 0 ? 230 : 0;
      }
    }
    ctx.putImageData(img, 0, 0);
    return { image: c.toDataURL() };
  };
  const dataKey = (n: PNode): string | null => {
    const t = outletType(n);
    if (t !== "curve" && t !== "formants" && t !== "snapshot") return null;
    if (n.kind.type === "input") return n.kind.source.type === "data" ? `data:${n.kind.source.id}:${dataRows().find((d) => d.id === (n.kind as { source: { id: number } }).source.id)?.generation ?? 0}` : null;
    return nodeCheck(n.id)?.cached ?? null;
  };
  createEffect(() => {
    for (const n of patch.nodes) {
      const k = dataKey(n);
      if (!k || k in dataThumbs) continue;
      setDataThumbs(k, null);
      if (k.startsWith("data:")) {
        const id = Number(k.split(":")[1]);
        const row = dataRows().find((d) => d.id === id);
        if (row?.kind === "curve") void api.curvePoints(id).then((p) => setDataThumbs(k, { line: curveLine(p) }));
        else if (row) void api.formantView(id).then((v) => setDataThumbs(k, formantThumb(v.windows, v.bins, v.db)));
      } else {
        void invoke<{ kind: "curve"; points: [number, number][] } | { kind: "formants"; windows: number; bins: number; db: number[] } | { kind: "none" }>("result_data", { key: k }).then((r) => {
          if (r.kind === "curve") setDataThumbs(k, { line: curveLine(r.points) });
          else if (r.kind === "formants") setDataThumbs(k, formantThumb(r.windows, r.bins, r.db));
        });
      }
    }
  });

  /** A node you can listen at: its result is (or becomes) sound, not a curve or formant data. */
  const sounds = (n: PNode) => !["curve", "formants", "snapshot"].includes(outletType(n) ?? "");
  /** Nodes whose result is audio show its waveform: Input, processes, Mixer, Resynthesise. */
  const hasWaveform = (n: PNode) => n.kind.type !== "output" && n.kind.type !== "analyse" && n.kind.type !== "envelope" && n.kind.type !== "picture" && outletType(n) !== "spectral";
  const thumbPath = (p: number[]) => {
    if (!p.length) return "";
    const max = Math.max(1e-6, ...p);
    const w = 244 / Math.max(1, p.length - 1);
    const top = p.map((v, i) => `${(i * w).toFixed(1)},${(15 - (v / max) * 13).toFixed(1)}`);
    const bottom = p.map((v, i) => `${(i * w).toFixed(1)},${(15 + (v / max) * 13).toFixed(1)}`).reverse();
    return `M${top.join(" L")} L${bottom.join(" L")}Z`;
  };

  const [bytes, setBytes] = createSignal<number | null>(null);
  const selectedNode = () => (selected().size === 1 ? node([...selected()][0]) : undefined);
  createEffect(() => {
    const n = selectedNode();
    const k = n ? nodeCheck(n.id)?.cached : null;
    setBytes(null);
    if (k) void resultBytes(k).then(setBytes);
  });

  const fmtBytes = (b: number) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : b >= 1e6 ? `${Math.round(b / 1e6)} MB` : `${Math.max(1, Math.round(b / 1e3))} kB`);

  /** Nodes that can show a status (and a progress bar): they keep room for it at all times. */
  const hasStatus = (n: PNode) => n.kind.type !== "input" && n.kind.type !== "envelope" && n.kind.type !== "picture";
  function status(n: PNode): { text: string; color: string; fraction: number | null } | null {
    if (n.id in progress) {
      const f = progress[n.id];
      return { text: f === null ? "Rendering" : `Rendering ${Math.round(f * 100)}%`, color: tag(n)[1], fraction: f };
    }
    if (n.kind.type === "output") {
      const busy = [...jobs.values()].some((j) => !j.preview && j.targets.includes(n.id));
      if (busy && running() > 0) return { text: "Rendering", color: tag(n)[1], fraction: null };
      return doneOutputs().has(n.id) ? { text: "Done", color: C.green, fraction: null } : null;
    }
    if (n.kind.type === "input" || n.kind.type === "envelope") return null;
    if (justDone().has(n.id)) return { text: "Cached", color: C.green, fraction: null };
    const c = nodeCheck(n.id);
    if (!c?.ready) return null;
    return c.cached ? { text: "Cached", color: C.green, fraction: null } : { text: "Needs render", color: C.yellow, fraction: null };
  }

  // ---- browser --------------------------------------------------------------------------------

  const [query, setQuery] = createSignal("");
  const [openGroups, setOpenGroups] = createSignal<Set<string>>(new Set(["utility"]));
  const natives = () => allProcesses().filter((p) => p.backend === "native");
  const UTILITY: { label: string; item: DragItem }[] = [
    { label: "Input", item: { utility: "input" } },
    { label: "Output", item: { utility: "output" } },
    { label: "Analyse", item: { utility: "analyse" } },
    { label: "Resynthesise", item: { utility: "resynthesise" } },
    { label: "Envelope", item: { utility: "envelope" } },
    { label: "Picture", item: { utility: "picture" } },
  ];
  /** A utility chip's colour: the type of what the node puts out. */
  const chipColor = (item: DragItem) =>
    "utility" in item
      ? item.utility === "analyse"
        ? TYPE_COLOR.spectral
        : item.utility === "envelope"
          ? TYPE_COLOR.envelope
          : item.utility === "picture"
            ? pictureColor()
            : TYPE_COLOR.audio
      : TYPE_COLOR.audio;
  const utilityRows = () => [...UTILITY, ...natives().map((p) => ({ label: p.title, item: { key: p.key } as DragItem }))];
  const PITCH: { label: string; item: DragItem }[] = [
    { label: "Extract Pitch", item: { utility: "extract_pitch" } },
    { label: "Extract Formants", item: { utility: "extract_formants" } },
    { label: "Formant Snapshot", item: { utility: "formant_snapshot" } },
  ];
  /** The curve → curve transforms. */
  const isCurveTransform = (p: ProcessSummary) => (p.input as string) === "curve";
  const pitchRows = () => [...PITCH, ...allProcesses().filter(isCurveTransform).map((p) => ({ label: p.title, item: { key: p.key } as DragItem }))];
  /** Built-ins that are nodes: the range ones (decided 2026-12-09). */
  const nodeable = (p: ProcessSummary) => p.backend !== "native" && (p.backend !== "builtin" || NODE_BUILTINS.has(p.key));
  const byBackend = (b: string) => allProcesses().filter((p) => p.backend === b && nodeable(p) && !isCurveTransform(p)).sort(byTitle);
  // By category (decided 2026-12-28): Utility is the group of utility nodes, with its processes after them.
  const underHeading = createMemo(() => {
    const m = new Map<string, ProcessSummary[]>(headings().map((h) => [h, []]));
    for (const p of allProcesses()) if (nodeable(p) && !isCurveTransform(p)) m.get(p.heading)?.push(p);
    for (const list of m.values()) list.sort(byTitle);
    return m;
  });
  const utilityProcesses = () => (byEngine() ? [] : (underHeading().get("Utility") ?? []));
  const starred = () => allProcesses().filter((p) => favourites().includes(p.key) && nodeable(p) && !isCurveTransform(p)).sort(byTitle);
  const ProcRow = (p: ProcessSummary, engine: boolean) => (
    <div class="nw-item" classList={{ spectral: isSpectral(p) }} draggable={true} title={p.shortDescription} onDragStart={(e) => dragStart(e, { key: p.key })}>
      {p.title}
      <span class="nw-item-end">
        <Show when={isSpectral(p)}>
          <span class="nw-badge spectral">spectral</span>
        </Show>
        <Show when={engine}>
          <span class="nw-badge"><EngineMark backend={p.backend} /></span>
        </Show>
        <ProcessStar key={p.key} />
      </span>
    </div>
  );
  const results = createMemo(() => {
    const q = query().trim();
    if (!q) return [];
    const words = q.toLowerCase().split(/\s+/);
    const util = [...utilityRows(), ...PITCH]
      .filter((u) => words.every((w) => u.label.toLowerCase().includes(w)))
      .map((u) => ({ label: u.label, item: u.item, badge: "Utility", backend: null as string | null, spectral: false, key: null as string | null }));
    const procs = search(q, 100, allProcesses().filter(nodeable)).map((p: ProcessSummary) => ({
      label: p.title,
      item: { key: p.key } as DragItem,
      backend: p.backend as string | null,
      badge: isSpectral(p) ? " · spectral" : "",
      spectral: isSpectral(p),
      key: p.key,
    }));
    return [...util, ...procs];
  });
  const dragStart = (e: DragEvent, item: DragItem) => {
    e.dataTransfer?.setData("application/x-shinui-node", JSON.stringify(item));
    setDragItem(item);
    // Its settings inlets (formants, pitch curve) count when it's dropped on an outlet.
    if ("key" in item && item.key !== MIXER_KEY) void loadDef(item.key, null);
    if (e.dataTransfer) e.dataTransfer.effectAllowed = "copy";
  };
  const toggleGroup = (g: string) =>
    setOpenGroups((s) => {
      const n = new Set(s);
      if (n.has(g)) n.delete(g);
      else n.add(g);
      return n;
    });

  // Double-click on the canvas: a search at the pointer.
  const [finderQuery, setFinderQuery] = createSignal("");
  const finderResults = createMemo(() => {
    const q = finderQuery().trim().toLowerCase();
    if (!q) return [];
    const words = q.split(/\s+/);
    const util = [...utilityRows(), ...PITCH]
      .filter((u) => words.every((w) => u.label.toLowerCase().includes(w)))
      .map((u) => ({ label: u.label, item: u.item, badge: "Utility", backend: null as string | null }));
    return [
      ...util,
      ...search(q, 30, allProcesses().filter(nodeable)).map((p) => ({ label: p.title, item: { key: p.key } as DragItem, badge: "", backend: p.backend as string | null })),
    ].slice(0, 30);
  });
  function openFinder(e: MouseEvent) {
    if ((e.target as Element).closest(".nw-node")) return;
    const r = canvas.getBoundingClientRect();
    const [cx, cy] = toCanvas(e.clientX, e.clientY);
    setFinderQuery("");
    setFinder({ x: e.clientX - r.left, y: e.clientY - r.top, cx, cy });
  }
  function pickFinder(item: DragItem) {
    const f = finder();
    setFinder(null);
    if (f) void place(item, f.cx, f.cy);
  }

  // ---- inspector pieces -----------------------------------------------------------------------

  // ---- time-based settings (slice 3): times are fractions of the node's input ------------------

  type Rel = {
    RelativeTimes: {
      value: { List?: number[]; MarkerTimeList?: [string, number][]; Table?: number[][]; Breakpoints?: [number, number][]; Number?: number };
      column: number | null;
    };
  };
  type DrawnCurve = { lane: string; arc?: number | null; role?: string | null; optional?: boolean; range_param?: string | null; snap_zero?: number };
  const drawnOf = (id: number, i: number): DrawnCurve | null => {
    const n = node(id);
    const d = n && procDef(n);
    return ((d?.params[i] as unknown as { praat_drawn_curve?: DrawnCurve | null })?.praat_drawn_curve ?? null) as DrawnCurve | null;
  };
  /** A drawn lane's value range: ± its range setting (Range_dB), else the setting's own. */
  function laneRangeOf(id: number, i: number): [number, number] {
    const n = node(id);
    const d = n && procDef(n);
    const c = drawnOf(id, i);
    if (n?.kind.type === "process" && d && c?.range_param) {
      const j = d.params.findIndex((q) => q.name === c.range_param);
      const r = j >= 0 ? numberOf(n.kind.values[j], NaN) : NaN;
      if (r > 0) return [-r, r];
    }
    return rangeOf(id, i);
  }
  function laneCurve(id: number, i: number): [number, number][] {
    const bp = relOf(id, i)?.value.Breakpoints ?? [];
    const [lo, hi] = laneRangeOf(id, i);
    return bp.map(([t, v]) => [t, Math.min(1, Math.max(0, (v - lo) / (hi - lo || 1)))]);
  }
  function setLane(id: number, i: number, pts: [number, number][]) {
    const [lo, hi] = laneRangeOf(id, i);
    const snap = drawnOf(id, i)?.snap_zero ?? 0;
    const bp = pts.map(([t, y]) => {
      let v = lo + y * (hi - lo);
      if (Math.abs(v) < snap) v = 0;
      return [t, +v.toPrecision(5)] as [number, number];
    });
    setKind(id, (k) => k.type === "process" && (k.values[i] = { RelativeTimes: { value: { Breakpoints: bp }, column: null } } as ParamValue), true);
  }
  const [timeEdit, setTimeEdit] = createSignal<{ id: number; param: number; x: number; y: number } | null>(null);
  /** The waveform behind a setting's editor: the node's input, once rendered. */
  function inputPeaks(id: number): number[] | undefined {
    const src = patch.edges.find((e) => e.to === id && e.param === undefined && e.inlet === 0)?.from;
    const sn = src !== undefined ? node(src) : undefined;
    const key = sn ? thumbKey(sn) : null;
    return key ? peaksFor[key] : undefined;
  }
  const envOf = (id: number, i: number) => {
    const n = node(id);
    return n?.kind.type === "process" ? ((n.kind.values[i] as { EnvelopeRef?: EnvRef })?.EnvelopeRef ?? null) : null;
  };
  const relOf = (id: number, i: number) => {
    const n = node(id);
    return n?.kind.type === "process" ? ((n.kind.values[i] as Rel)?.RelativeTimes ?? null) : null;
  };
  const marksOf = (r: Rel["RelativeTimes"]): [string | null, number][] =>
    r.value.MarkerTimeList ? r.value.MarkerTimeList.map(([l, t]) => [l, t] as [string, number]) : (r.value.List ?? []).map((t) => [null, t] as [null, number]);
  function setMarks(id: number, i: number, marks: [string | null, number][]) {
    const r = relOf(id, i);
    if (!r) return;
    const value = r.value.MarkerTimeList ? { MarkerTimeList: marks.map(([l, t]) => [l ?? " ", t]) } : { List: marks.map(([, t]) => t) };
    setKind(id, (k) => k.type === "process" && (k.values[i] = { RelativeTimes: { value, column: r.column } } as ParamValue), true);
  }
  function openTimes(id: number, i: number) {
    const r = canvas.getBoundingClientRect();
    setTimeEdit({ id, param: i, x: Math.max(8, r.width / 2 - 300), y: 60 });
  }
  // ---- UPIC's arcs in a node --------------------------------------------------------------------

  const drawingDef = (id: number) => {
    const n = node(id);
    const d = n && procDef(n);
    return (d as unknown as { praat_drawing?: { title: string; fields?: Record<string, string> } | null })?.praat_drawing ?? null;
  };
  function fieldNumber(id: number, role: string, fallback: number): number {
    const n = node(id);
    const d = n && procDef(n);
    const name = drawingDef(id)?.fields?.[role];
    const j = name && d ? d.params.findIndex((q) => q.name === name) : -1;
    if (j < 0 || n?.kind.type !== "process") return fallback;
    const v = n.kind.values[j] as { Number?: number; Choice?: number };
    return v?.Number ?? v?.Choice ?? fallback;
  }
  /** Setting indices per arc (1-based arc → role → index). */
  function arcSlots(id: number): Record<number, Record<string, number>> {
    const out: Record<number, Record<string, number>> = {};
    const n = node(id);
    const d = n && procDef(n);
    d?.params.forEach((p, i) => {
      const c = drawnOf(id, i);
      if (c?.arc && c.role) (out[c.arc] ??= {})[c.role] = i;
      const m = /^Arc (\d+) realization$/.exec(p.name);
      if (m && (p as unknown as { praat_assign?: string }).praat_assign) (out[+m[1]] ??= {}).realization = i;
    });
    return out;
  }
  function currentArcs(id: number): Arc[] {
    const n = node(id);
    if (n?.kind.type !== "process") return [];
    const vals = n.kind.values;
    const slots = arcSlots(id);
    const pts = (i: number | undefined) => (i === undefined ? [] : (((vals[i] as { Breakpoints?: [number, number][] })?.Breakpoints ?? []).map(([t, v]) => [t, v]) as [number, number][]));
    return [1, 2, 3, 4, 5, 6].map((k) => ({
      pitch: pts(slots[k]?.pitch),
      waveform: pts(slots[k]?.waveform),
      envelope: pts(slots[k]?.envelope),
      realization: slots[k]?.realization !== undefined ? ((vals[slots[k].realization] as { Choice?: number })?.Choice ?? 0) : 0,
    }));
  }
  function putArcs(id: number, arcs: Arc[]) {
    const slots = arcSlots(id);
    setKind(
      id,
      (k) => {
        if (k.type !== "process") return;
        arcs.forEach((a, j) => {
          const sl = slots[j + 1];
          if (!sl) return;
          if (sl.pitch !== undefined) k.values[sl.pitch] = { Breakpoints: a.pitch };
          if (sl.waveform !== undefined) k.values[sl.waveform] = { Breakpoints: a.waveform };
          if (sl.envelope !== undefined) k.values[sl.envelope] = { Breakpoints: a.envelope };
          if (sl.realization !== undefined) k.values[sl.realization] = { Choice: a.realization };
        });
      },
      true,
    );
  }
  const [arcsEdit, setArcsEdit] = createSignal<{ id: number; x: number; y: number; before: Arc[] } | null>(null);
  function openArcs(id: number) {
    const r = canvas.getBoundingClientRect();
    setArcsEdit({ id, x: Math.max(8, r.width / 2 - 450), y: 40, before: currentArcs(id) });
  }

  /** The node's editor for a time-based setting, or null for the usual one. */
  function timeEditor(id: number, i: number, inPanel: boolean): JSX.Element | null {
    const n = node(id);
    if (n?.kind.type !== "process") return null;
    const d = procDef(n);
    const p = d?.params[i] as unknown as { name: string; description: string; kind: string; min: number; max: number; required_envelope?: boolean; integer?: boolean; markers?: string[]; columns?: TableColumn[] } | undefined;
    if (!p) return null;
    const v = n.kind.values[i] as Rel & { EnvelopeRef?: EnvRef };
    // Curve-only settings: their own curve, shown like an automated one.
    if (p.required_envelope && v.EnvelopeRef) {
      return (
        <div class="prm prm-env" title={p.description}>
          <div class="bar-row">
            <EnvBar
              name={p.name}
              value={envOf(id, i) ?? v.EnvelopeRef}
              curve={bankCurve((envOf(id, i) ?? v.EnvelopeRef).name) ?? []}
              bounds={[p.min, p.max]}
              integer={!!p.integer}
              onChange={(r) => setKind(id, (k) => k.type === "process" && (k.values[i] = { EnvelopeRef: r }), true)}
              onOpen={() => openCurve({ own: [id, i] })}
            />
          </div>
        </div>
      );
    }
    // Curve-only with its own time: edited in place, the larger editor on request.
    if (p.required_envelope && (v as { Breakpoints?: unknown }).Breakpoints) {
      return (
        <div class="prm" title={p.description}>
          <div class="prm-label">
            <span>{p.name}</span>
            <Show when={!inPanel}>
              <button class="nw-edit-all" aria-label="Open larger editor" title="Open larger editor" onMouseDown={(e) => e.stopPropagation()} onClick={() => openCurve({ bp: [id, i] })}>
                <Maximize2 size={12} />
              </button>
            </Show>
          </div>
          <CurveEditor width={inPanel ? 300 : 240} height={60} color={C.sky} points={bpCurve(id, i) ?? []} onChange={(pts) => setBpCurve(id, i, pts)} />
        </div>
      );
    }
    // UPIC's arcs: one "Drawing" row (all arcs) that opens the arcs editor in a floating panel.
    const dc = drawnOf(id, i);
    if (dc?.arc === 1 && dc.role === "pitch") {
      return (
        <div class="prm">
          <div class="prm-label">
            <span>Drawing</span>
          </div>
          <ArcsThumb arcs={currentArcs(id)} duration={fieldNumber(id, "duration", 8)} low={fieldNumber(id, "low", 55)} high={fieldNumber(id, "high", 1760)} onClick={() => openArcs(id)} />
        </div>
      );
    }
    const r = v.RelativeTimes;
    if (!r) return null;
    // A length as % of the input (a setting whose range scales with it).
    if (r.value.Number !== undefined) {
      return (
        <div class="prm" title={p.description}>
          <div class="bar-row">
            <BarField
              name={p.name}
              value={+(((relOf(id, i)?.value.Number ?? r.value.Number) * 100).toPrecision(6))}
              min={p.min * 100}
              max={p.max * 100}
              step={null}
              integer={false}
              exponential={false}
              suffix="%"
              onChange={(x) => setKind(id, (k) => k.type === "process" && (k.values[i] = { RelativeTimes: { value: { Number: x / 100 }, column: null } } as ParamValue), true)}
            />
          </div>
        </div>
      );
    }
    // A Praat drawn lane over the input: drawn in place (held outside its ends), larger editor
    // on request; an optional lane with no points is off, and a click turns it on.
    if (r.value.Breakpoints) {
      const optional = !!dc?.optional;
      return (
        <div class="prm" title={p.description}>
          <div class="prm-label">
            <span>{p.name}</span>
            <Show when={!inPanel}>
              <button class="nw-edit-all" aria-label="Open larger editor" title="Open larger editor" onMouseDown={(e) => e.stopPropagation()} onClick={() => openCurve({ lane: [id, i] })}>
                <Maximize2 size={12} />
              </button>
            </Show>
          </div>
          <Show
            when={laneCurve(id, i).length}
            fallback={
              <button
                class="curve-thumb curve-off"
                onMouseDown={(e) => e.stopPropagation()}
                onClick={() => {
                  const [lo, hi] = laneRangeOf(id, i);
                  setLane(id, i, [[0.5, Math.min(1, Math.max(0, (0 - lo) / (hi - lo || 1)))]]);
                }}
              >
                off: channel count unchanged
              </button>
            }
          >
            <CurveEditor width={inPanel ? 300 : 240} height={70} free minPoints={optional ? 0 : 1} points={laneCurve(id, i)} peaks={inputPeaks(id)} onChange={(pts) => setLane(id, i, pts)} />
          </Show>
        </div>
      );
    }
    if (r.value.Table) {
      // A table's time column in % of the input.
      const tc = r.column;
      const columns = (p.columns ?? []).map((c, j) => (j === tc ? { ...c, suffix: "%", min: 0, max: 100 } : c));
      const rows = () => ((relOf(id, i)?.value.Table ?? []) as number[][]).map((row) => row.map((x, j) => (j === tc ? +(x * 100).toFixed(3) : x)));
      return (
        <div class="prm" title={p.description}>
          <div class="prm-label">
            <span>{p.name}</span>
          </div>
          <TableGrid
            name={p.name}
            columns={columns}
            rows={rows()}
            timeColumn={null}
            fixedRows={false}
            onChange={(rs) =>
              setKind(id, (k) => k.type === "process" && (k.values[i] = { RelativeTimes: { value: { Table: rs.map((row) => row.map((x, j) => (j === tc ? x / 100 : x))) }, column: tc } } as ParamValue), true)
            }
          />
        </div>
      );
    }
    // A time list or markers: a lane over 0–100 % of the input.
    const letters = p.kind === "marker_time_list" ? (p.markers ?? []) : [];
    return (
      <div class="prm" title={p.description}>
        <div class="prm-label">
          <span>{p.name}</span>
          <Show when={!inPanel}>
            <button class="nw-edit-all" aria-label="Open larger editor" title="Open larger editor" onMouseDown={(e) => e.stopPropagation()} onClick={() => openTimes(id, i)}>
              <Maximize2 size={12} />
            </button>
          </Show>
        </div>
        <MarkerLane width={inPanel ? 300 : 240} height={34} marks={marksOf(relOf(id, i) ?? r)} letters={letters} peaks={inputPeaks(id)} onChange={(m) => setMarks(id, i, m)} />
      </div>
    );
  }

  const ctxFor = (n: PNode, inPanel = false) => {
    const k = () => node(n.id)?.kind as Extract<Kind, { type: "process" }> | undefined;
    const d = () => defs[defKey(k()?.key ?? "", k()?.inlets)];
    return {
      def: () => d()!,
      get values() {
        return (k()?.values ?? []) as ParamValue[];
      },
      defaults: () => d()?.params.map(defaultValue) ?? [],
      setValue: (i: number, v: ParamValue) =>
        setKind(
          n.id,
          (kk) => {
            if (kk.type !== "process") return;
            kk.values[i] = v;
            // A hand edit: the node is no longer on its preset, and a Praat script must use the
            // values, not one of its own presets (as in the process panel).
            kk.preset = null;
            const dd = d();
            if (dd && dd.preset_param !== null && dd.preset_param !== undefined && i !== dd.preset_param) kk.values[dd.preset_param] = { Choice: dd.preset_custom_option } as ParamValue;
          },
          true,
        ),
      duration: () => 1,
      inputCount: () => patch.edges.filter((e) => e.to === n.id && e.param === undefined).length || 1,
      // Praat's own Play toggles are silenced, as in the process panel.
      hidden: (p: { kind: string; name: string }, i: number) =>
        d()?.preset_param === i ||
        // Formant data comes in on the node's formant inlet (M1′ L).
        p.kind === "formant_buffer_ref" ||
        // A drawing switch follows the picture cable here (decided 2026-12-09).
        (summary(k()?.key ?? "")?.backend === "praat" && isPictureToggle(p)) || (summary(k()?.key ?? "")?.backend === "praat" && p.kind === "toggle" && p.name.toLowerCase().startsWith("play")),
      curveOf: (i: number) => ((d()?.params[i] as unknown as { praat_drawn_curve?: null })?.praat_drawn_curve ?? null) as never,
      laneRange: (i: number): [number, number] => {
        const p = d()?.params[i] as unknown as { min: number; max: number };
        return [p?.min ?? 0, p?.max ?? 1];
      },
      currentArcs: () => [],
      fieldNumber: (_r: string, fallback: number) => fallback,
      envelopes: {
        curve: bankCurve,
        cabled: (i: number) => patch.edges.some((e) => e.to === n.id && e.param === i),
        automate: (i: number) => automateOwn(n.id, i),
        unautomate: (i: number) => unautomateOwn(n.id, i),
        edit: (i: number) => openCurve({ own: [n.id, i] }),
        custom: (i: number) => timeEditor(n.id, i, inPanel),
        // The inlet sits on the row in the node; the Edit all panel shows none.
        port: (i: number) =>
          inPanel ? null : (
            <span
              class="nw-env-port"
              classList={{ free: !patch.edges.some((e) => e.to === n.id && e.param === i) }}
              data-env-node={n.id}
              data-env-param={i}
              onMouseDown={(e) => grabEnvPort(e, n.id, i)}
              onContextMenu={(e) => onEnvPortContext(e, n.id, i)}
            />
          ),
      },
    };
  };

  /** "CDP · Spectral › Combine"; a category that only repeats the backend ("praat") is left out. */
  const crumb = (key: string, d: ProcessDef | undefined) => {
    const backend = BACKEND_LABEL[summary(key)?.backend ?? ""] ?? "";
    const plain = (x: string) => x.toLowerCase().replace(/[^a-z]/g, "");
    const parts = [d?.category, d?.subcategory].filter((x): x is string => !!x && plain(x) !== plain(backend));
    return (
      <>
        <EngineMark backend={summary(key)?.backend} />
        {parts.length ? ` · ${parts.join(" › ")}` : ""}
      </>
    );
  };
  const isBuiltin = (n: PNode) => n.kind.type === "process" && n.kind.key.startsWith("builtin_");
  const procDef = (n: PNode) => (n.kind.type === "process" ? defs[defKey(n.kind.key, n.kind.inlets)] : undefined);
  const moreThanShown = (n: PNode) => !isBuiltin(n) && !!procDef(n) && nodeParams(ctxFor(n), SHOWN).length < visibleParams(ctxFor(n)).length;

  // "Edit all": a floating panel beside the node with every setting (decided 2026-12-08).
  const [editAll, setEditAll] = createSignal<{ id: number; x: number; y: number } | null>(null);
  function openEditAll(id: number, e: MouseEvent) {
    const r = canvas.getBoundingClientRect();
    const card = (e.currentTarget as HTMLElement).closest(".nw-node")!.getBoundingClientRect();
    const x = Math.min(card.right - r.left + 12, r.width - 340);
    setEditAll({ id, x: Math.max(8, x), y: Math.max(8, Math.min(card.top - r.top, r.height - 200)) });
  }
  /** Where a floating panel opens beside a node (Edit all, Help). */
  function besideNode(id: number): { x: number; y: number } | null {
    const el = canvas?.querySelector(`.nw-node[data-id="${id}"]`);
    if (!el) return null;
    const r = canvas.getBoundingClientRect();
    const card = el.getBoundingClientRect();
    const x = Math.min(card.right - r.left + 12, r.width - 340);
    return { x: Math.max(8, x), y: Math.max(8, Math.min(card.top - r.top, r.height - 200)) };
  }
  function openEditAllFor(id: number) {
    const at = besideNode(id);
    if (at) setEditAll({ id, ...at });
  }
  // Help (decided 2026-12-15): a floating panel like Edit all with the description and each setting's.
  const [help, setHelp] = createSignal<{ id: number; x: number; y: number } | null>(null);
  function openHelp(id: number) {
    const at = besideNode(id);
    if (at && node(id)?.kind.type === "process") setHelp({ id, ...at });
  }
  createEffect(() => {
    const h = help();
    if (h && !node(h.id)) setHelp(null);
  });
  // Right-click menus (decided 2026-12-15): on a node, and on a setting's envelope inlet.
  const [nodeMenu, setNodeMenu] = createSignal<{ x: number; y: number; id: number } | null>(null);
  const [envMenu, setEnvMenu] = createSignal<{ x: number; y: number; id: number; i: number } | null>(null);
  /** Right-click a picture outlet or Output's inlet (decided 2026-12-16). */
  /** Right-click the empty canvas, or the toolbar's Arrange button: the Arrange choices. */
  const [arrangeMenu, setArrangeMenu] = createSignal<{ x: number; y: number } | null>(null);
  const arrangeItems = (): RowMenuItem[] => ARRANGE_ITEMS.map((a) => ({ label: a.label, run: () => arrange(a.how) }));
  const [portMenu, setPortMenu] = createSignal<{ x: number; y: number; id: number; port: "picture" | "output" } | null>(null);
  function onPortContext(e: MouseEvent, id: number, port: "picture" | "output") {
    e.preventDefault();
    e.stopPropagation();
    setNodeMenu(null);
    setEnvMenu(null);
    setPortMenu({ x: e.clientX, y: e.clientY, id, port });
  }
  function portMenuItems(id: number, port: "picture" | "output"): RowMenuItem[] {
    return port === "picture"
      ? [{ label: "Add picture node", run: () => void addPictureNode(id) }]
      : [{ label: "Add mixer", run: () => void addMixerBefore(id) }];
  }
  /** Picture outlet ▸ Add picture node: a Picture node right of the source, cabled to the
   * outlet (so the source draws), even when the outlet already feeds one. */
  async function addPictureNode(id: number) {
    const a = node(id);
    if (!a) return;
    const pic = await addPlaced({ utility: "picture" }, a.pos[0] + NODE_W + 60, a.pos[1], 1);
    setPatch("edges", (es) => [...es, { from: id, to: pic, inlet: 0, pic: true }]);
  }
  /** Output inlet ▸ Add mixer: a Mixer left of Output; what fed Output goes into the Mixer's
   * first inlet. */
  async function addMixerBefore(id: number) {
    const b = node(id);
    if (b?.kind.type !== "output") return;
    const fed = patch.edges.find((x) => x.to === id && x.inlet === 0 && x.param === undefined);
    const mix = await addPlaced({ key: MIXER_KEY }, b.pos[0] - NODE_W - 60, b.pos[1], -1);
    setPatch("edges", (es) => [
      ...es.filter((x) => !(x.to === id && x.inlet === 0 && x.param === undefined)),
      ...(fed ? [{ from: fed.from, to: mix, inlet: 0 }] : []),
      { from: mix, to: id, inlet: 0 },
    ]);
  }
  function onNodeContext(e: MouseEvent, id: number) {
    e.preventDefault();
    e.stopPropagation();
    if (!selected().has(id)) {
      setSelected(new Set([id]));
      setSelectedEdge(null);
    }
    setEnvMenu(null);
    setPortMenu(null);
    setNodeMenu({ x: e.clientX, y: e.clientY, id });
  }
  function nodeMenuItems(id: number): RowMenuItem[] {
    const n = node(id);
    if (!n) return [];
    const proc = n.kind.type === "process";
    const cabled = patch.edges.some((e) => e.from === id || e.to === id);
    return [
      ...(proc
        ? [
            { label: "Edit all…", disabled: !procDef(n), run: () => openEditAllFor(id) },
            { label: "Help", keys: "F1", disabled: !procDef(n), run: () => openHelp(id) },
            { label: "Bypass", keys: "B", checked: n.bypass, run: () => toggleBypass([...selected()]) },
          ]
        : []),
      ...(n.kind.type !== "envelope" && sounds(n) ? [{ label: "Listen here", checked: listening() === id, run: () => toggleListen(id) }] : []),
      { label: "Duplicate", keys: "Ctrl+D", run: () => duplicateSelection() },
      { label: "Disconnect all", disabled: !cabled, run: () => disconnectAll(id) },
      { label: "Delete node", keys: "Del", danger: true, run: () => removeSelection() },
      { label: "Delete and patch through", keys: "Shift+Del", danger: true, run: () => deleteAndPatchThrough() },
    ];
  }
  function onEnvPortContext(e: MouseEvent, id: number, i: number) {
    e.preventDefault();
    e.stopPropagation();
    setNodeMenu(null);
    setPortMenu(null);
    setEnvMenu({ x: e.clientX, y: e.clientY, id, i });
  }
  function envMenuItems(id: number, i: number): RowMenuItem[] {
    const n = node(id);
    if (n?.kind.type !== "process") return [];
    const driven = !!(n.kind.values[i] as { EnvelopeRef?: EnvRef })?.EnvelopeRef || patch.edges.some((e) => e.to === id && e.param === i);
    const ownCurve = (n.kind.values[i] as { EnvelopeRef?: EnvRef })?.EnvelopeRef?.name === ownName(id, i);
    return [
      { label: "Create envelope", run: () => createEnvelope(id, i) },
      { label: "Draw its own curve", run: () => (ownCurve ? openCurve({ own: [id, i] }) : automateOwn(id, i)) },
      { label: "Disconnect", disabled: !driven, run: () => disconnectSetting(id, i) },
    ];
  }
  function dragPanel<T extends { x: number; y: number }>(e: MouseEvent, get: () => T | null, set: (f: (g: T | null) => T | null) => void) {
    const f = get();
    if (!f || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const start = { cx: e.clientX, cy: e.clientY, x: f.x, y: f.y };
    const move = (ev: MouseEvent) => set((g) => g && { ...g, x: start.x + ev.clientX - start.cx, y: start.y + ev.clientY - start.cy });
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  }
  function dragEditAll(e: MouseEvent) {
    const f = editAll();
    if (!f || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const start = { cx: e.clientX, cy: e.clientY, x: f.x, y: f.y };
    const move = (ev: MouseEvent) => setEditAll((g) => g && { ...g, x: start.x + ev.clientX - start.cx, y: start.y + ev.clientY - start.cy });
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  }
  createEffect(() => {
    const f = editAll();
    if (f && !node(f.id)) setEditAll(null);
  });

  /** Input, Output and Analyse settings, inside their nodes as one-line rows. */
  function utilityControls(id: number) {
    const k = () => node(id)?.kind;
    const input = () => k() as Extract<Kind, { type: "input" }>;
    const output = () => k() as Extract<Kind, { type: "output" }>;
    return (
      <>
        <Show when={k()?.type === "input"}>
          <div class="prm-oneline">
            <span>Source</span>
            <ChoiceField
              label="Source"
              options={[
                { value: "active", label: "Active file" },
                ...(input().source.type === "unassigned" && !input().follow ? [{ value: "", label: "—" }] : []),
                ...buffers().map((b) => ({ value: String(b.buffer), label: b.name })),
                // Curves and formant data of OPEN, and a curve file (M1′ L).
                ...dataRows().map((d) => ({ value: `d:${d.id}`, label: d.name })),
                ...(input().source.type === "curve_file" ? [{ value: "cf", label: baseName((input().source as { path: string }).path) }] : []),
                { value: "curvefile", label: "Pitch curve file…" },
              ]}
              value={(() => {
                const src = input().source;
                if (input().follow) return "active";
                if (src.type === "data") return `d:${src.id}`;
                if (src.type === "curve_file") return "cf";
                const b = srcBuffer(src);
                return b === null ? "" : String(b);
              })()}
              onChange={async (x) => {
                if (x === "cf") return;
                if (x === "curvefile") {
                  const path = await openDialog({ multiple: false, filters: [{ name: "Pitch curves", extensions: ["txt", "brk"] }] });
                  if (typeof path === "string") setKind(id, (kk) => kk.type === "input" && ((kk.follow = false), (kk.source = { type: "curve_file", path })));
                  return;
                }
                if (x.startsWith("d:")) {
                  const row = dataRows().find((d) => d.id === Number(x.slice(2)));
                  if (row) setKind(id, (kk) => kk.type === "input" && ((kk.follow = false), (kk.source = { type: "data", id: row.id, data: row.kind })));
                  return;
                }
                setKind(id, (kk) => {
                  if (kk.type !== "input") return;
                  const t = kk.source.type === "whole" ? "whole" : "selection";
                  if (x === "active") {
                    kk.follow = true;
                    const a = focused();
                    kk.source = a === null ? { type: "unassigned" } : { type: t, buffer: a };
                  } else {
                    kk.follow = false;
                    kk.source = { type: t, buffer: Number(x) };
                  }
                });
              }}
            />
          </div>
          <div class="prm-oneline" style={{ display: srcBuffer(input().source) === null && input().source.type !== "unassigned" ? "none" : undefined }}>
            <span>Range</span>
            <ChoiceField
              label="Range"
              options={[
                { value: "selection", label: "Selection" },
                { value: "whole", label: "Whole file" },
              ]}
              value={input().source.type === "whole" ? "whole" : "selection"}
              disabled={input().source.type === "unassigned"}
              onChange={(r) =>
                setKind(id, (kk) => {
                  if (kk.type === "input" && srcBuffer(kk.source) !== null) kk.source = { type: r as "whole" | "selection", buffer: srcBuffer(kk.source)! };
                })
              }
            />
          </div>
        </Show>
        <Show when={k()?.type === "output"}>
          <div class="prm-oneline">
            <span>To</span>
            <ChoiceField
              label="To"
              options={[
                { value: "new_buffer", label: "New buffer" },
                { value: "replace_selection", label: "Replace selection" },
                { value: "file", label: "File…" },
              ]}
              value={output().dest.type}
              onChange={async (t) => {
                if (t === "file") {
                  const path = await saveDialog({ filters: [{ name: "WAV", extensions: ["wav"] }] });
                  if (path) setKind(id, (kk) => kk.type === "output" && (kk.dest = { type: "file", path }));
                } else setKind(id, (kk) => kk.type === "output" && (kk.dest = t === "new_buffer" ? { type: "new_buffer" } : { type: "replace_selection", buffer: -1 }));
              }}
            />
          </div>
          <Show when={output().dest.type === "file"}>
            <div class="prm-note-line nw-path" title={(output().dest as { path: string }).path}>
              {(output().dest as { path: string }).path.split(/[\\/]/).pop()}
            </div>
          </Show>
          {/* Length (decided 2026-12-21): room for tails, or an exact length. */}
          <div class="prm-oneline">
            <span>Length</span>
            <span class="nw-length">
              <ChoiceField
                label="Length"
                options={[
                  { value: "source", label: "Same as source" },
                  { value: "plus", label: "Source +" },
                  { value: "exactly", label: "Exactly" },
                ]}
                value={output().length?.type ?? "source"}
                onChange={(t) =>
                  setKind(id, (kk) => {
                    if (kk.type !== "output") return;
                    const secs = kk.length && kk.length.type !== "source" ? kk.length.secs : 5;
                    kk.length = t === "source" ? { type: "source" } : { type: t as "plus" | "exactly", secs };
                  })
                }
              />
              <Show when={output().length && output().length!.type !== "source"}>
                <input
                  class="prm-text nw-num"
                  type="number"
                  min="0"
                  max="600"
                  step="0.1"
                  aria-label="Seconds"
                  value={(output().length as { secs: number }).secs}
                  onMouseDown={(e) => e.stopPropagation()}
                  onKeyDown={(e) => e.stopPropagation()}
                  onChange={(e) => {
                    const v = Math.max(0, Math.min(600, Math.round(Number(e.currentTarget.value) * 10) / 10 || 0));
                    e.currentTarget.value = String(v);
                    setKind(id, (kk) => kk.type === "output" && kk.length && kk.length.type !== "source" && (kk.length.secs = v));
                  }}
                />
                <span class="nw-unit">s</span>
              </Show>
            </span>
          </div>
        </Show>
        <Show when={k()?.type === "extract_formants"}>
          <div class="prm-oneline">
            <span>Bands</span>
            <ChoiceField
              label="Bands"
              options={[
                { value: "pitch", label: "Pitch bands" },
                { value: "frequency", label: "Frequency bands" },
              ]}
              value={(k() as { bands: string }).bands}
              onChange={(x) =>
                setKind(id, (kk) => {
                  if (kk.type !== "extract_formants") return;
                  kk.bands = x as "pitch" | "frequency";
                  kk.count = Math.min(kk.count, x === "pitch" ? 12 : 256);
                })
              }
            />
          </div>
          <div class="prm-oneline">
            <span>Count</span>
            <input
              class="prm-text nw-num"
              type="number"
              min="1"
              max={(k() as { bands: string }).bands === "pitch" ? 12 : 256}
              step="1"
              value={(k() as { count: number }).count}
              onMouseDown={(e) => e.stopPropagation()}
              onKeyDown={(e) => e.stopPropagation()}
              onChange={(e) => {
                const max = (k() as { bands: string }).bands === "pitch" ? 12 : 256;
                const v = Math.max(1, Math.min(max, Math.round(Number(e.currentTarget.value)) || 8));
                setKind(id, (kk) => kk.type === "extract_formants" && (kk.count = v));
              }}
            />
          </div>
        </Show>
        <Show when={k()?.type === "formant_snapshot"}>
          <div class="prm-oneline">
            <span>Time (s)</span>
            <input
              class="prm-text nw-num"
              type="number"
              min="0"
              step="0.01"
              value={(k() as { secs: number }).secs}
              onMouseDown={(e) => e.stopPropagation()}
              onKeyDown={(e) => e.stopPropagation()}
              onChange={(e) => {
                const v = Math.max(0, Number(e.currentTarget.value) || 0);
                setKind(id, (kk) => kk.type === "formant_snapshot" && (kk.secs = v));
              }}
            />
          </div>
        </Show>
        <Show when={k()?.type === "analyse"}>
          <div class="prm-oneline">
            <span>FFT size</span>
            <ChoiceField
              label="FFT size"
              options={FFT_SIZES.map((x) => ({ value: String(x), label: String(x) }))}
              value={String((k() as { points: number }).points)}
              onChange={(x) => setKind(id, (kk) => kk.type === "analyse" && (kk.points = Number(x)))}
            />
          </div>
          <div class="prm-oneline">
            <span>Overlap</span>
            <ChoiceField
              label="Overlap"
              options={OVERLAPS.map((x) => ({ value: String(x), label: String(x) }))}
              value={String((k() as { overlap: number }).overlap)}
              onChange={(x) => setKind(id, (kk) => kk.type === "analyse" && (kk.overlap = Number(x)))}
            />
          </div>
        </Show>
      </>
    );
  }

  return (
    <div class="nw">
      <MenuBar menus={menus} commands={commands} />
      <div class="nw-top">
        <button class="nw-btn" onClick={() => void newPatch()}>
          New
        </button>
        <button class="nw-btn" onClick={() => void openPatch()}>
          Open…
        </button>
        <button class="nw-btn" onClick={() => void save()}>
          Save
        </button>
        <span class="nw-sep" />
        {/* The utility nodes, always at hand (decided 2026-12-15): drag onto the canvas, or click
            to add one in the middle of the view. */}
        <For each={utilityRows()}>
          {(u) => (
            <button
              class="nw-chip"
              style={{ color: chipColor(u.item), "border-color": chipColor(u.item) }}
              title="Drag onto the canvas, or click to add"
              draggable={true}
              onDragStart={(e) => dragStart(e, u.item)}
              onClick={() => {
                const r = canvas.getBoundingClientRect();
                const [x, y] = toCanvas(r.left + r.width / 2, r.top + r.height / 2);
                void addPlaced(u.item, x - NODE_W / 2, y - 20, 0);
              }}
            >
              {u.label}
            </button>
          )}
        </For>
        <button
          class="nw-btn"
          onClick={(e) => {
            const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
            setArrangeMenu({ x: r.left, y: r.bottom + 4 });
          }}
        >
          Arrange
        </button>
        <span class="nw-sep" />
        <span class="nw-name">
          {name()}
          <Show when={dirty()}>
            <span class="nw-dirty" aria-label="unsaved changes" />
          </Show>
        </span>
        <Show when={channelOffer() !== null && node(channelOffer()!)}>
          <span class="nw-note nw-offer">
            <span class="nw-offer-text">Too many channels for {title(node(channelOffer()!)!)} process, insert the channel mixer?</span>
            <button class="nw-btn primary" onClick={() => void insertChannelMixer()}>
              Yes
            </button>
            <button class="nw-btn" onClick={() => setChannelOffer(null)}>
              No
            </button>
          </span>
        </Show>
        <span class="nw-flex" />
        <button class="nw-btn primary nw-render" onClick={renderAll}>
          <Play size={16} />
          {rendering() ? "Rendering…" : "Render"}
          <Show when={rendering()}>
            <span class="nw-render-bar">
              <span style={{ width: `${Math.min(100, (renderDone() / Math.max(1, renderTotal())) * 100)}%` }} />
            </span>
          </Show>
        </button>
        <button class="nw-btn" classList={{ on: previewing() }} onClick={togglePreview}>
          <Show when={previewing()} fallback={<Play size={16} />}>
            <Square size={16} />
          </Show>
          {previewing() ? "Stop preview" : "Play preview"}
        </button>
        <button class="nw-btn" disabled={running() === 0} onClick={stopAll}>
          <Square size={16} />
          Stop
        </button>
        <span class="nw-sep" />
        <span class="nw-sub">
          Cache {fmtBytes(cache()[0])} of {fmtBytes(cache()[1])}
        </span>
        <button
          class="nw-btn"
          onClick={async () => {
            await clearCache();
            await refreshCache();
            recheck(0);
          }}
        >
          Clear cache
        </button>
      </div>

      <div class="nw-body">
        <aside class="nw-browser">
          <label class="nw-search">
            <Search size={14} />
            <input aria-label="Search processes" placeholder={`Search ${allProcesses().filter((p) => p.backend !== "builtin" || NODE_BUILTINS.has(p.key)).length} processes`} value={query()} onInput={(e) => setQuery(e.currentTarget.value)} onKeyDown={(e) => e.key === "Escape" && setQuery("")} />
          </label>
          <ViewSwitch byEngine={byEngine()} onChange={setByEngine} />
          <div class="nw-list">
            <Show
              when={!query().trim()}
              fallback={
                <For each={results()}>
                  {(r) => (
                    <div class="nw-item" classList={{ spectral: r.spectral }} draggable={true} onDragStart={(e) => dragStart(e, r.item)}>
                      {r.label}
                      <span class="nw-item-end">
                        <span class="nw-badge">
                          <Show when={r.backend}>{(b) => <EngineMark backend={b()} />}</Show>
                          {r.badge}
                        </span>
                        <Show when={r.key}>{(k) => <ProcessStar key={k()} />}</Show>
                      </span>
                    </div>
                  )}
                </For>
              }
            >
              <Show when={starred().length > 0}>
                <div class="nw-group static" style={{ color: C.subtext0 }}>Favourites</div>
                <For each={starred()}>{(p) => ProcRow(p, true)}</For>
              </Show>
              <For each={byEngine() ? [] : headings().filter((h) => h !== "Utility" && (underHeading().get(h)?.length ?? 0) > 0)}>
                {(h) => (
                  <>
                    <button class="nw-group" style={{ color: C.subtext0 }} onClick={() => toggleGroup(`h/${h}`)}>
                      <span>{h}</span>
                      <span class="nw-count">{underHeading().get(h)?.length ?? 0}</span>
                    </button>
                    <Show when={openGroups().has(`h/${h}`)}>
                      <For each={underHeading().get(h) ?? []}>{(p) => ProcRow(p, true)}</For>
                    </Show>
                  </>
                )}
              </For>
              <For each={byEngine() ? ["cdp", "praat", "airwindows", "builtin"] : []}>
                {(b) => (
                  <>
                    <button class="nw-group" style={{ color: BACKEND_COLOR[b] }} onClick={() => toggleGroup(b)}>
                      <span>{BACKEND_LABEL[b]}</span>
                      <span class="nw-count">{byBackend(b).length}</span>
                    </button>
                    <Show when={openGroups().has(b)}>
                      <For each={byBackend(b)}>{(p) => ProcRow(p, false)}</For>
                    </Show>
                  </>
                )}
              </For>
              {/* Pitch and Formants (decided 2026-12-10): the extract nodes, then the curve transforms. */}
              <button class="nw-group" style={{ color: TYPE_COLOR.curve }} onClick={() => toggleGroup("pitch")}>
                <span>Pitch and Formants</span>
                <span class="nw-count">{pitchRows().length}</span>
              </button>
              <Show when={openGroups().has("pitch")}>
                <For each={pitchRows()}>
                  {(u) => (
                    <div class="nw-item" draggable={true} onDragStart={(e) => dragStart(e, u.item)}>
                      {u.label}
                    </div>
                  )}
                </For>
              </Show>
              <button class="nw-group" style={{ color: C.subtext0 }} onClick={() => toggleGroup("utility")}>
                <span>Utility</span>
                <span class="nw-count">{utilityRows().length + utilityProcesses().length}</span>
              </button>
              <Show when={openGroups().has("utility")}>
                <For each={utilityRows()}>
                  {(u) => (
                    <div class="nw-item" draggable={true} onDragStart={(e) => dragStart(e, u.item)}>
                      {u.label}
                    </div>
                  )}
                </For>
                <For each={utilityProcesses()}>{(p) => ProcRow(p, true)}</For>
              </Show>
            </Show>
          </div>
        </aside>

        <div
          ref={canvas}
          class="nw-canvas"
          style={{ "background-position": `${view().x}px ${view().y}px`, "background-size": `${22 * view().zoom}px ${22 * view().zoom}px` }}
          onMouseDown={onCanvasDown}
          onContextMenu={(e) => {
            // Only the empty canvas; nodes, ports and cables have menus of their own.
            if ((e.target as HTMLElement).closest(".nw-node, .nw-port, .nw-env-port, path")) return;
            e.preventDefault();
            setNodeMenu(null);
            setPortMenu(null);
            setEnvMenu(null);
            setArrangeMenu({ x: e.clientX, y: e.clientY });
          }}
          onWheel={onWheel}
          onDblClick={openFinder}
          onDragOver={(e) => {
            e.preventDefault();
            if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
            onCanvasDragOver(e);
          }}
          // WebKitGTK ends the drag over a child (a port) whose dragenter isn't cancelled.
          onDragEnter={(e) => {
            e.preventDefault();
            onCanvasDragOver(e);
          }}
          onDragLeave={(e) => {
            if (!(e.relatedTarget instanceof Node && canvas.contains(e.relatedTarget))) markDrop(null);
          }}
          onDrop={onDrop}
        >
          {/* Pan as a whole-pixel translate, zoom in as CSS zoom, which lays the text out at
              its real size (WebKitGTK drops parts of glyphs in a scale() transform). Zoom out as
              scale(): WebKit draws no text under 9 px, so with CSS zoom the text stayed large
              while the nodes shrank, and the labels wrapped. */}
          <div class="nw-pan" style={{ transform: `translate(${Math.round(view().x)}px, ${Math.round(view().y)}px)` }}>
          <div class="nw-layer" style={view().zoom < 1 ? { transform: `scale(${view().zoom})`, "transform-origin": "0 0" } : { zoom: view().zoom }}>
            <svg class="nw-cables" width="1" height="1">
              <Index each={patch.edges}>
                {(e, i) => {
                  const ends = () => edgeEnds(e());
                  const from = () => node(e().from);
                  const type = () => (e().pic ? ("picture" as PortType) : (from() ? outletType(from()!) : null) ?? "audio");
                  return (
                    <Show when={ends()}>
                      <path
                        d={routes()[i]?.d ?? ""}
                        class="nw-cable"
                        classList={{ sel: selectedEdge() === i, set: type() === "audioSet" }}
                        stroke={type() === ("picture" as PortType) ? pictureColor() : TYPE_COLOR[type()]}
                        stroke-dasharray={check().warnings.some((w) => w.edge === i) ? "5 4" : type() === "snapshot" ? "3 3" : undefined}
                      />
                      <path
                        d={routes()[i]?.d ?? ""}
                        class="nw-cable-hit"
                        onMouseDown={(ev) => {
                          ev.stopPropagation();
                          setSelected(new Set<number>());
                          setSelectedEdge(i);
                        }}
                      />
                    </Show>
                  );
                }}
              </Index>
              <Show when={wire()}>
                {(w) => {
                  const from = () => node(w().from);
                  return (
                    <Show when={from()}>
                      <path
                        d={wireRoute()?.d ?? ""}
                        class="nw-cable"
                        stroke={w().pic ? pictureColor() : TYPE_COLOR[outletType(from()!) ?? "audio"]}
                      />
                    </Show>
                  );
                }}
              </Show>
            </svg>

            <For each={patch.nodes}>
              {(n) => {
                const live = () => node(n.id) ?? n;
                const errs = () => [...problemsOf(n.id).map(message), ...(failures[n.id] ? [failures[n.id]] : [])];
                const warns = () => warningsOf(n.id).map(message);
                const st = () => status(live());
                const thumb = () => {
                  const k = thumbKey(live());
                  return k ? thumbPath(peaksFor[k] ?? []) : "";
                };
                return (
                  <div
                    class="nw-node"
                    data-id={n.id}
                    classList={{ sel: selected().has(n.id), bypass: live().bypass }}
                    style={{
                      left: `${live().pos[0]}px`,
                      top: `${live().pos[1]}px`,
                      "z-index": zOf(n.id),
                      visibility: placing().has(n.id) ? "hidden" : undefined,
                      "min-height": `${PORT_Y0 + PORT_DY * Math.max(0, inletTypes(live()).length - 1, pictureToggles(live()).length ? 1 : 0) + 22}px`,
                      ...(live().kind.type === "picture" ? { width: `${(live().kind as { w: number }).w + 20}px` } : {}),
                    }}
                    onMouseDown={(e) => onNodeDown(e, n.id)}
                    onContextMenu={(e) => onNodeContext(e, n.id)}
                  >
                    <div class="nw-head">
                      <span class="nw-stripe" style={{ background: tag(live())[1] }} />
                      <span class="nw-title" title={title(live())}>
                        {title(live())}
                      </span>
                      <div class="nw-head-side">
                        <div class="nw-head-tags">
                          <Show when={live().kind.type === "process"}>
                            <button
                              class="nw-listen-btn nw-bypass-btn"
                              classList={{ on: !live().bypass }}
                              aria-pressed={!live().bypass}
                              aria-label={live().bypass ? "Off (bypassed)" : "On"}
                              title={live().bypass ? "Off (bypassed)" : "On"}
                              onMouseDown={(e) => e.stopPropagation()}
                              onClick={() => toggleBypass([n.id])}
                            >
                              {live().bypass ? "Off" : "On"}
                            </button>
                          </Show>
                          <Show when={live().kind.type !== "envelope" && sounds(live())}>
                            <button
                              class="nw-listen-btn"
                              classList={{ on: listening() === n.id }}
                              aria-label={listening() === n.id ? "Stop listening" : "Listen here"}
                              title={listening() === n.id ? "Stop listening" : "Listen here"}
                              onMouseDown={(e) => e.stopPropagation()}
                              onClick={() => toggleListen(n.id)}
                            >
                              <Headphones size={13} />
                            </button>
                          </Show>
                          <span class="nw-tag" style={{ color: tag(live())[1] }}>
                            {tag(live())[0]}
                          </span>
                        </div>
                        <Show when={live().kind.type === "envelope"}>
                          <button class="nw-edit-all" aria-label="Open larger editor" title="Open larger editor" onMouseDown={(e) => e.stopPropagation()} onClick={() => openCurve({ module: n.id })}>
                            <Maximize2 size={12} />
                          </button>
                        </Show>
                        <Show when={moreThanShown(live())}>
                          <button class="nw-edit-all" onMouseDown={(e) => e.stopPropagation()} onClick={(e) => openEditAll(n.id, e)}>
                            Edit all
                          </button>
                        </Show>
                      </div>
                    </div>
                    {/* The progress bar's and status line's places are kept from the start, so a node never
                        changes size as its status comes and goes (user report 2026-12-09). */}
                    <Show when={hasStatus(live())}>
                      <div class="nw-progress" classList={{ idle: st()?.fraction === null || st()?.fraction === undefined }}>
                        <div style={{ width: `${(st()?.fraction ?? 0) * 100}%`, background: st()?.color }} />
                      </div>
                    </Show>
                    <div class="nw-card-body">
                      {/* The waveform's place is kept from the start, so the card doesn't grow when the
                          first render arrives (decided 2026-12-08). */}
                      <Show when={dataKey(live())}>
                        {(k) => (
                          <div class="nw-thumb">
                            <Show when={dataThumbs[k()]}>
                              {(t) =>
                                "image" in t() ? (
                                  <img src={(t() as { image: string }).image} width="244" height="30" alt="" />
                                ) : (
                                  <svg width="244" height="30" viewBox="0 0 244 30">
                                    <path d={(t() as { line: string }).line} fill="none" stroke={TYPE_COLOR[outletType(live()) ?? "curve"]} stroke-width="1.5" />
                                  </svg>
                                )
                              }
                            </Show>
                          </div>
                        )}
                      </Show>
                      <Show when={hasWaveform(live()) && !dataKey(live()) && !["curve", "formants", "snapshot"].includes(outletType(live()) ?? "")}>
                        <div class="nw-thumb">
                          <Show when={thumb()}>
                            <svg width="244" height="30" viewBox="0 0 244 30">
                              <path d={thumb()} fill={C.green} opacity="0.8" />
                            </svg>
                          </Show>
                        </div>
                      </Show>
                      <div
                        class="nw-controls"
                        onMouseDown={(e) => {
                          // Controls work in place; a press on them selects the node, not drags it.
                          e.stopPropagation();
                          if (!selected().has(n.id)) {
                            setSelected(new Set([n.id]));
                            setSelectedEdge(null);
                          }
                        }}
                      >
                        {utilityControls(n.id)}
                        <Show when={live().kind.type === "picture"}>
                          {(() => {
                            const k = () => live().kind as { w: number; h: number };
                            const src = () => patch.edges.find((e) => e.pic && e.to === n.id)?.from;
                            return (
                              <div class="nw-picture" style={{ width: `${k().w}px`, height: `${k().h}px` }}>
                                <Show when={pictureOf(n.id)} fallback={<span class="nw-picture-empty">No picture yet.</span>}>
                                  {(url) => (
                                    <img
                                      src={url()}
                                      alt={src() !== undefined && node(src()!) ? title(node(src()!)!) : "Picture"}
                                      onClick={() => setBigPicture({ url: url(), title: src() !== undefined && node(src()!) ? title(node(src()!)!) : "Picture" })}
                                    />
                                  )}
                                </Show>
                              </div>
                            );
                          })()}
                        </Show>
                        <Show when={live().kind.type === "envelope"}>
                          <CurveEditor
                            width={240}
                            height={84}
                            points={(live().kind as { points: [number, number][] }).points}
                            onChange={(pts) => setCurve({ module: n.id }, pts)}
                          />
                        </Show>
                        <Show when={procDef(live()) && isBuiltin(live())}>
                          <BuiltinParams processKey={(live().kind as { key: string }).key} values={(live().kind as { values: ParamValue[] }).values} setValue={ctxFor(live()).setValue} buffer={null} selection={null} />
                        </Show>
                        <Show when={procDef(live()) && !isBuiltin(live())} keyed>
                          <ChoiceField
                            class="nw-preset"
                            label="Preset"
                            options={presetOptions(presetChoices(live()))}
                            value={(live().kind as { preset?: string | null }).preset ?? "default"}
                            onChange={(v) => void chooseNodePreset(n.id, v)}
                          />
                          <ParamList ctx={ctxFor(live())} limit={SHOWN} />
                        </Show>
                      </div>
                      <Show when={hasStatus(live())}>
                        <div class="nw-status" style={{ color: st()?.color }}>
                          <Show when={st() && st()!.fraction === null && !st()!.text.startsWith("Rendering")}>
                            <span class="nw-dot" style={{ background: st()!.color }} />
                          </Show>
                          {st()?.text ?? ""}
                        </div>
                      </Show>
                    </div>
                    <Show when={errs().length || warns().length}>
                      <span
                        class="nw-badge-bang"
                        classList={{ warn: !errs().length }}
                        onMouseEnter={() => setHoverProblem(`n${n.id}`)}
                        onMouseLeave={() => setHoverProblem(null)}
                      >
                        !
                      </span>
                      <Show when={hoverProblem() === `n${n.id}` || selected().has(n.id)}>
                        <div class="nw-callout" classList={{ warn: !errs().length }}>
                          <For each={[...errs(), ...warns()]}>{(m) => <div>{m}</div>}</For>
                        </div>
                      </Show>
                    </Show>
                    {/* ports */}
                    <For each={inletTypes(live())}>
                      {(t, i) => (
                        <span
                          class="nw-port in"
                          data-inlet={i()}
                          data-node={n.id}
                          style={{ top: `${PORT_Y0 + PORT_DY * i() - 8}px`, "border-color": t === ("picture" as PortType) ? pictureColor() : TYPE_COLOR[t] }}
                          classList={{ free: !patch.edges.some((e) => e.to === n.id && e.inlet === i() && e.param === undefined) }}
                          onMouseDown={(e) => grabInlet(e, n.id, i())}
                          onContextMenu={(e) => (live().kind.type === "output" ? onPortContext(e, n.id, "output") : undefined)}
                        />
                      )}
                    </For>
                    <Show when={outletType(live())}>
                      <span class="nw-port out" style={{ top: `${PORT_Y0 - 8}px`, background: TYPE_COLOR[outletType(live())!] }} onMouseDown={(e) => startWire(e, n.id)} />
                    </Show>
                    {/* A drawing-capable Praat node's picture outlet; cabling it turns drawing on. */}
                    <Show when={pictureToggles(live()).length}>
                      <span class="nw-port out" title="Picture" style={{ top: `${PORT_Y0 + PORT_DY - 8}px`, background: pictureColor() }} onMouseDown={(e) => startWire(e, n.id, true)} onContextMenu={(e) => onPortContext(e, n.id, "picture")} />
                    </Show>
                    <Show when={live().kind.type === "picture"}>
                      <span class="nw-resize" title="Resize" onMouseDown={(e) => resizePicture(e, n.id)} />
                    </Show>
                  </div>
                );
              }}
            </For>

            {/* problems on cables */}
            <Index each={patch.edges}>
              {(e, i) => {
                const p = () => edgeProblem(i);
                const mid = () => {
                  void e();
                  const p = routes()[i];
                  return p ? midpoint(p.pts) : null;
                };
                return (
                  <Show when={p() && mid()}>
                    <span
                      class="nw-badge-bang edge"
                      classList={{ warn: !check().problems.includes(p()!) }}
                      style={{ left: `${mid()![0] - 9}px`, top: `${mid()![1] - 9}px` }}
                      onMouseEnter={() => setHoverProblem(`e${i}`)}
                      onMouseLeave={() => setHoverProblem(null)}
                      onMouseDown={(ev) => {
                        ev.stopPropagation();
                        setSelected(new Set<number>());
                        setSelectedEdge(i);
                      }}
                    >
                      !
                    </span>
                    <Show when={hoverProblem() === `e${i}` || selectedEdge() === i}>
                      <div class="nw-callout" classList={{ warn: !check().problems.includes(p()!) }} style={{ left: `${mid()![0] + 16}px`, top: `${mid()![1] - 14}px` }}>
                        {message(p()!)}
                      </div>
                    </Show>
                  </Show>
                );
              }}
            </Index>

            <Show when={box()}>
              {(b) => (
                <div
                  class="nw-box"
                  style={{ left: `${Math.min(b().x0, b().x1)}px`, top: `${Math.min(b().y0, b().y1)}px`, width: `${Math.abs(b().x1 - b().x0)}px`, height: `${Math.abs(b().y1 - b().y0)}px` }}
                />
              )}
            </Show>
          </div>
          </div>

          <Show when={arcsEdit()}>
            {(a) => {
              const spec = (): ArcsSpec => ({
                title: drawingDef(a().id)?.title ?? "",
                duration: fieldNumber(a().id, "duration", 8),
                low: fieldNumber(a().id, "low", 55),
                high: fieldNumber(a().id, "high", 1760),
                spread: fieldNumber(a().id, "spread", 0),
                dispersion: fieldNumber(a().id, "dispersion", 0) / 100,
                voices: fieldNumber(a().id, "voices", 1),
                defaultRealization: fieldNumber(a().id, "realization", 0),
                arcs: a().before,
                // Render: apply and listen at this node.
                render: (arcs) => {
                  putArcs(a().id, arcs);
                  if (listening() !== a().id) toggleListen(a().id);
                },
              });
              return (
                <div class="nw-editall nw-arcs-panel" style={{ left: `${a().x}px`, top: `${a().y}px`, "--top": `${a().y}px` }} onMouseDown={(e) => e.stopPropagation()} onWheel={(e) => e.stopPropagation()} onDblClick={(e) => e.stopPropagation()}>
                  <div class="nw-arcs-box">
                    <ArcsEditor
                      spec={spec()}
                      width={880}
                      height={480}
                      onDone={(arcs) => {
                        putArcs(a().id, arcs);
                        setArcsEdit(null);
                      }}
                      onCancel={() => {
                        putArcs(a().id, a().before);
                        setArcsEdit(null);
                      }}
                    />
                  </div>
                </div>
              );
            }}
          </Show>

          <Show when={timeEdit()}>
            {(t) => {
              const r = () => relOf(t().id, t().param);
              const heading = () => {
                const n = node(t().id);
                const d = n && procDef(n);
                return `${n ? title(n) : ""} · ${d?.params[t().param]?.name ?? ""}`;
              };
              const letters = () => {
                const n = node(t().id);
                const p = n && (procDef(n)?.params[t().param] as unknown as { kind: string; markers?: string[] } | undefined);
                return p?.kind === "marker_time_list" ? (p.markers ?? []) : [];
              };
              return (
                <Show when={r()}>
                  <div class="nw-editall nw-curve-panel" style={{ left: `${t().x}px`, top: `${t().y}px`, "--top": `${t().y}px` }} onMouseDown={(e) => e.stopPropagation()} onWheel={(e) => e.stopPropagation()} onDblClick={(e) => e.stopPropagation()}>
                    <div class="nw-editall-head" onMouseDown={(e) => dragPanel(e, timeEdit, setTimeEdit)}>
                      <span>{heading()}</span>
                      <button class="nw-x" aria-label="Close" onMouseDown={(e) => e.stopPropagation()} onClick={() => setTimeEdit(null)}>
                        ×
                      </button>
                    </div>
                    <div class="nw-editall-body">
                      <MarkerLane width={600} height={120} marks={marksOf(r()!)} letters={letters()} peaks={inputPeaks(t().id)} onChange={(m) => setMarks(t().id, t().param, m)} />
                    </div>
                  </div>
                </Show>
              );
            }}
          </Show>

          <Show when={curveEdit()}>
            {(c) => {
              const pts = () => {
                const w = c().what;
                if ("lane" in w) return laneCurve(w.lane[0], w.lane[1]);
                return ("module" in w ? bankCurve(envName(w.module)) : "bp" in w ? bpCurve(w.bp[0], w.bp[1]) : bankCurve(ownName(...w.own))) ?? [];
              };
              const heading = () => {
                const w = c().what;
                if ("module" in w) return "Envelope";
                const [id, i] = "bp" in w ? w.bp : "lane" in w ? w.lane : w.own;
                const n = node(id);
                const d = n && procDef(n);
                return `${n ? title(n) : ""} · ${d?.params[i]?.name ?? ""}`;
              };
              return (
                <Show when={pts().length || "lane" in c().what}>
                  <div class="nw-editall nw-curve-panel" style={{ left: `${c().x}px`, top: `${c().y}px`, "--top": `${c().y}px` }} onMouseDown={(e) => e.stopPropagation()} onWheel={(e) => e.stopPropagation()} onDblClick={(e) => e.stopPropagation()}>
                    <div class="nw-editall-head" onMouseDown={(e) => dragPanel(e, curveEdit, setCurveEdit)}>
                      <span>{heading()}</span>
                      <button class="nw-x" aria-label="Close" onMouseDown={(e) => e.stopPropagation()} onClick={() => setCurveEdit(null)}>
                        ×
                      </button>
                    </div>
                    <div class="nw-editall-body">
                      <CurveEditor
                        width={600}
                        height={240}
                        points={pts()}
                        free={"lane" in c().what}
                        minPoints={"lane" in c().what ? (drawnOf(...(c().what as { lane: [number, number] }).lane)?.optional ? 0 : 1) : 2}
                        peaks={"bp" in c().what ? undefined : curvePeaks(c().what)}
                        onChange={(p) => setCurve(c().what, p)}
                      />
                    </div>
                  </div>
                </Show>
              );
            }}
          </Show>

          <Show when={editAll()}>
            {(f) => {
              const n = () => node(f().id);
              return (
                <Show when={n() && procDef(n()!)}>
                  <div class="nw-editall" style={{ left: `${f().x}px`, top: `${f().y}px`, "--top": `${f().y}px` }} onMouseDown={(e) => e.stopPropagation()} onWheel={(e) => e.stopPropagation()} onDblClick={(e) => e.stopPropagation()}>
                    <div class="nw-editall-head" onMouseDown={dragEditAll}>
                      <span>{title(n()!)}</span>
                      <button class="nw-x" aria-label="Close" onMouseDown={(e) => e.stopPropagation()} onClick={() => setEditAll(null)}>
                        ×
                      </button>
                    </div>
                    <div class="nw-editall-body">
                      <Show when={procDef(n()!)} keyed>
                        <div class="nw-preset-row">{nodePresetRow(n()!)}</div>
                        <ParamList ctx={ctxFor(n()!, true)} />
                      </Show>
                    </div>
                  </div>
                </Show>
              );
            }}
          </Show>

          <Show when={help()}>
            {(f) => {
              const n = () => node(f().id);
              const d = () => (n() ? procDef(n()!) : undefined);
              return (
                <Show when={n() && d()}>
                  <div class="nw-editall nw-help" style={{ left: `${f().x}px`, top: `${f().y}px`, "--top": `${f().y}px` }} onMouseDown={(e) => e.stopPropagation()} onWheel={(e) => e.stopPropagation()} onDblClick={(e) => e.stopPropagation()}>
                    <div class="nw-editall-head" onMouseDown={(e) => dragPanel(e, help, setHelp)}>
                      <span>{title(n()!)}</span>
                      <button class="nw-x" aria-label="Close" onMouseDown={(e) => e.stopPropagation()} onClick={() => setHelp(null)}>
                        ×
                      </button>
                    </div>
                    <div class="nw-editall-body">
                      <p class="nw-help-desc">{d()!.description}</p>
                      <For each={visibleParams(ctxFor(n()!, true))}>
                        {(i) => (
                          <div class="nw-help-param">
                            <div class="nw-help-name">{labelOf(d()!.params[i])}</div>
                            <Show when={d()!.params[i].description}>
                              <div class="nw-help-text">{d()!.params[i].description}</div>
                            </Show>
                          </div>
                        )}
                      </For>
                    </div>
                  </div>
                </Show>
              );
            }}
          </Show>
          {/* Inside the canvas: a press on a menu item mustn't reach it and clear the selection. */}
          <div onMouseDown={(e) => e.stopPropagation()} onDblClick={(e) => e.stopPropagation()}>
            <Show when={nodeMenu()}>{(m) => <RowMenu x={m().x} y={m().y} items={nodeMenuItems(m().id)} onClose={() => setNodeMenu(null)} />}</Show>
            <Show when={envMenu()}>{(m) => <RowMenu x={m().x} y={m().y} items={envMenuItems(m().id, m().i)} onClose={() => setEnvMenu(null)} />}</Show>
            <Show when={arrangeMenu()}>{(m) => <RowMenu x={m().x} y={m().y} items={arrangeItems()} onClose={() => setArrangeMenu(null)} />}</Show>
            <Show when={portMenu()}>{(m) => <RowMenu x={m().x} y={m().y} items={portMenuItems(m().id, m().port)} onClose={() => setPortMenu(null)} />}</Show>
          </div>

          <div class="nw-legend">
            <span>
              <i style={{ background: TYPE_COLOR.audio }} />
              Audio
            </span>
            <span>
              <i style={{ background: TYPE_COLOR.spectral }} />
              Spectral
            </span>
            <span>
              <i style={{ background: TYPE_COLOR.envelope }} />
              Envelope
            </span>
            <span>
              <i style={{ background: pictureColor() }} />
              Picture
            </span>
            <span>
              <i style={{ background: TYPE_COLOR.curve }} />
              Pitch curve
            </span>
            <span>
              <i style={{ background: TYPE_COLOR.formants }} />
              Formants
            </span>
            <span>
              <i style={{ background: `repeating-linear-gradient(90deg, ${TYPE_COLOR.snapshot} 0 3px, transparent 3px 6px)` }} />
              Formant snapshot
            </span>
          </div>

          <Show when={presetSave()}>
            {(ps) => (
              <div class="nw-convert nw-preset-save" style={{ left: "50%", top: "40px", transform: "translateX(-50%)" }} onMouseDown={(e) => e.stopPropagation()} onDblClick={(e) => e.stopPropagation()}>
                <input
                  class="prm-text"
                  type="text"
                  aria-label="Preset name"
                  placeholder="Preset name"
                  value={ps().name}
                  onInput={(e) => setPresetSave({ name: e.currentTarget.value })}
                  onKeyDown={(e) => {
                    e.stopPropagation();
                    if (e.key === "Enter") void savePatchPreset(presetSave()!.name);
                    if (e.key === "Escape") setPresetSave(null);
                  }}
                  ref={(el) => setTimeout(() => { el.focus(); el.select(); })}
                />
                <button class="nw-btn primary" onClick={() => void savePatchPreset(presetSave()!.name)}>
                  Save
                </button>
                <button class="nw-btn" onClick={() => setPresetSave(null)}>
                  Cancel
                </button>
              </div>
            )}
          </Show>

          <Show when={managing()}>
            {(m) => {
              const picked = (ref: PresetRef) => {
                const p = m().pick;
                return !!p && ("factory" in p ? "factory" in ref && p.factory.path === ref.factory.path : "yours" in ref && p.yours === ref.yours);
              };
              const pickedYours = () => {
                const p = m().pick;
                return p && "yours" in p ? p.yours : null;
              };
              return (
                <div class="nw-editall nw-import" style={{ left: `${m().x}px`, top: `${m().y}px`, "--top": `${m().y}px` }} onMouseDown={(e) => e.stopPropagation()} onWheel={(e) => e.stopPropagation()} onDblClick={(e) => e.stopPropagation()}>
                  <div class="nw-editall-head" onMouseDown={(e) => dragPanel(e, managing, setManaging)}>
                    <span>Patch presets</span>
                    <button class="nw-x" aria-label="Close" onMouseDown={(e) => e.stopPropagation()} onClick={() => setManaging(null)}>
                      ×
                    </button>
                  </div>
                  <div class="nw-editall-body">
                    <Show when={factoryPatches().length}>
                      <div class="prm-group">Factory</div>
                      <For each={factoryPatches()}>
                        {(e) => (
                          <button class="nw-item nw-chain" classList={{ on: picked({ factory: e }) }} onClick={() => setManaging((x) => x && { ...x, pick: { factory: e }, renaming: null })} onDblClick={() => void openPreset({ factory: e })}>
                            <span>{e.name}</span>
                          </button>
                        )}
                      </For>
                    </Show>
                    <div class="prm-group">Yours</div>
                    <Show when={yourPatches().length} fallback={<div class="nw-empty-note">No patch presets yet.</div>}>
                      <For each={yourPatches()}>
                        {(n) => (
                          <Show
                            when={m().renaming === n}
                            fallback={
                              <button class="nw-item nw-chain" classList={{ on: picked({ yours: n }) }} onClick={() => setManaging((x) => x && { ...x, pick: { yours: n }, renaming: null })} onDblClick={() => void openPreset({ yours: n })}>
                                <span>{n}</span>
                              </button>
                            }
                          >
                            <input
                              class="prm-text"
                              type="text"
                              aria-label="Preset name"
                              placeholder="Preset name"
                              value={n}
                              onKeyDown={(e) => {
                                e.stopPropagation();
                                if (e.key === "Enter") void renamePatch(n, e.currentTarget.value);
                                if (e.key === "Escape") setManaging((x) => x && { ...x, renaming: null });
                              }}
                              onBlur={(e) => void renamePatch(n, e.currentTarget.value)}
                              ref={(el) => setTimeout(() => { el.focus(); el.select(); })}
                            />
                          </Show>
                        )}
                      </For>
                    </Show>
                  </div>
                  <div class="nw-btn-row nw-manage-buttons">
                    <button class="nw-btn" disabled={!m().pick} onClick={() => void openPreset(m().pick!)}>
                      Open
                    </button>
                    <button class="nw-btn" disabled={!m().pick} onClick={() => void insertPreset(m().pick!)}>
                      Insert
                    </button>
                    <button class="nw-btn" disabled={!pickedYours()} onClick={() => setManaging((x) => x && { ...x, renaming: pickedYours() })}>
                      Rename
                    </button>
                    <button class="nw-btn" disabled={!pickedYours()} onClick={() => void deletePatch(pickedYours()!)}>
                      Delete
                    </button>
                    <button class="nw-btn" onClick={() => setManaging(null)}>
                      Close
                    </button>
                  </div>
                </div>
              );
            }}
          </Show>

          <Show when={bigPicture()}>
            {(pic) => <PictureViewer url={pic().url} title={pic().title} onClose={() => setBigPicture(null)} />}
          </Show>
          <div class="nw-cards">
            <Cards decisionsOnly onOpened={() => void emitTo("main", "buffers-changed").then(() => refreshBuffers())} />
          </div>

          <Show when={importList()}>
            {(l) => (
              <div class="nw-editall nw-import" style={{ left: `${l().x}px`, top: `${l().y}px`, "--top": `${l().y}px` }} onMouseDown={(e) => e.stopPropagation()} onWheel={(e) => e.stopPropagation()} onDblClick={(e) => e.stopPropagation()}>
                <div class="nw-editall-head" onMouseDown={(e) => dragPanel(e, importList, setImportList)}>
                  <span>Import tui-wave chain</span>
                  <button class="nw-x" aria-label="Close" onMouseDown={(e) => e.stopPropagation()} onClick={() => setImportList(null)}>
                    ×
                  </button>
                </div>
                <div class="nw-editall-body">
                  <For each={[["user", "Your chains"], ["vector", "Vector Chain presets"]] as const}>
                    {([group, heading]) => (
                      <Show when={l().entries.some((e) => e.group === group)}>
                        <div class="prm-group">{heading}</div>
                        <For each={l().entries.filter((e) => e.group === group)}>
                          {(e) => (
                            <button class="nw-item nw-chain" onClick={() => void importChain(e)}>
                              <span>{e.name}</span>
                              <span class="nw-badge">{e.steps === 1 ? "1 step" : `${e.steps} steps`}</span>
                            </button>
                          )}
                        </For>
                      </Show>
                    )}
                  </For>
                </div>
              </div>
            )}
          </Show>

          <Show when={convert()}>
            {(c) => (
              <div class="nw-convert" style={{ left: `${c().x}px`, top: `${c().y}px` }} onMouseDown={(e) => e.stopPropagation()} onDblClick={(e) => e.stopPropagation()}>
                <span>{c().kind === "analyse" ? "Insert Analyse?" : "Insert Resynthesise?"}</span>
                <button class="nw-btn primary" ref={(el) => setTimeout(() => el.focus())} onClick={() => void insertConversion()}>
                  Insert
                </button>
                <button class="nw-btn" onClick={() => setConvert(null)}>
                  Cancel
                </button>
              </div>
            )}
          </Show>

          <Show when={finder()}>
            {(f) => (
              <div class="nw-finder" style={{ left: `${f().x}px`, top: `${f().y}px`, "--top": `${f().y}px` }} onMouseDown={(e) => e.stopPropagation()} onDblClick={(e) => e.stopPropagation()}>
                <label class="nw-search">
                  <Search size={14} />
                  <input
                    ref={(el) => setTimeout(() => el.focus())}
                    aria-label="Search processes"
                    placeholder={`Search ${allProcesses().filter((p) => p.backend !== "builtin" || NODE_BUILTINS.has(p.key)).length} processes`}
                    value={finderQuery()}
                    onInput={(e) => setFinderQuery(e.currentTarget.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && finderResults()[0]) pickFinder(finderResults()[0].item);
                    }}
                  />
                </label>
                <div class="nw-finder-list">
                  <For each={finderResults()}>
                    {(r) => (
                      <button class="nw-item" onClick={() => pickFinder(r.item)}>
                        {r.label}
                        <span class="nw-badge">
                          <Show when={r.backend}>{(b) => <EngineMark backend={b()} />}</Show>
                          {r.badge}
                        </span>
                      </button>
                    )}
                  </For>
                </div>
              </div>
            )}
          </Show>
        </div>

        <aside class="nw-inspector">
          {/* Render errors and refusals, here so the canvas never moves (decided 2026-12-15). */}
          <Show when={note()}>
            <div class="nw-error" role="alert">
              <span>{note()}</span>
              <button class="nw-error-x" aria-label="Close" onClick={() => setNote(null)}>
                ×
              </button>
            </div>
          </Show>
          <Show
            when={selectedNode()}
            fallback={
              <div class="nw-insp-sec">
                <p class="nw-hint">Select a node to edit it. Double-click the canvas to add a process.</p>
                <div class="nw-summary">
                  <h2>{name()}</h2>
                  <div class="nw-sub">
                    {patch.nodes.length} nodes · {needsRender()} need render
                  </div>
                  <For each={outputs()}>
                    {(o) => (
                      <div class="nw-out-row">
                        <span>Output → {destLabel(o.kind)}</span>
                        <button class="nw-btn" onClick={() => void render([o.id], false)}>
                          <Play size={14} />
                          Render
                        </button>
                      </div>
                    )}
                  </For>
                </div>
              </div>
            }
          >
            {(n) => {
              const k = () => n().kind;
              const proc = () => (k().type === "process" ? (k() as Extract<Kind, { type: "process" }>) : null);
              const d = () => (proc() ? defs[defKey(proc()!.key, proc()!.inlets)] : undefined);
              const st = () => status(n());
              return (
                <>
                  <div class="nw-insp-head">
                    <div class="nw-crumb">
                      {proc() ? crumb(proc()!.key, d()) : "Utility"}
                    </div>
                    <h2>{title(n())}</h2>
                  </div>
                  <Show when={proc() && d()}>
                    <div class="nw-insp-sec nw-preset-row">{nodePresetRow(n())}</div>
                  </Show>
                  <Show when={k().type !== "input" && k().type !== "output" && k().type !== "envelope" && k().type !== "picture"}>
                    <div class="nw-insp-sec nw-actions">
                      <Show when={st()}>
                        <div class="nw-status big" style={{ color: st()!.color }}>
                          <span class="nw-dot" style={{ background: st()!.color }} />
                          {st()!.text}
                          {st()!.text === "Cached" && bytes() !== null ? ` · ${fmtBytes(bytes()!)}` : ""}
                        </div>
                      </Show>
                      <div class="nw-btn-row">
                        <Show when={sounds(n())}>
                        <button class="nw-btn grow" classList={{ on: listening() === n().id }} onClick={() => toggleListen(n().id)}>
                          <Show when={listening() === n().id} fallback={<Play size={16} />}>
                            <Square size={16} />
                          </Show>
                          {listening() === n().id ? "Stop listening" : "Listen here"}
                        </button>
                        </Show>
                        <Show when={inletTypes(n())[0] === outletType(n())}>
                        <button class="nw-btn" classList={{ on: n().bypass }} aria-pressed={n().bypass} onClick={() => { remember(); setPatch("nodes", (x) => x.id === n().id, "bypass", (b) => !b); }}>
                          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
                            <path d="M4 12h5 M15 12h5 M9 12c0-5 6-5 6 0" />
                          </svg>
                          Bypass
                        </button>
                        </Show>
                      </div>
                      <button
                        class="nw-btn"
                        disabled={!nodeCheck(n().id)?.ready}
                        onClick={async () => {
                          const key = nodeCheck(n().id)?.cached;
                          if (key) await forgetResult(key);
                          if (playingKey === key) playingKey = null;
                          await render([n().id], true);
                        }}
                      >
                        Re-render this node
                      </button>
                    </div>
                  </Show>
                  <Show when={k().type === "input" || k().type === "output"}>
                    <div class="nw-insp-sec nw-actions">
                      <Show when={(k().type === "input" || k().type === "output") && sounds(n())}>
                        <button class="nw-btn grow" classList={{ on: listening() === n().id }} onClick={() => toggleListen(n().id)}>
                          <Show when={listening() === n().id} fallback={<Play size={16} />}>
                            <Square size={16} />
                          </Show>
                          {listening() === n().id ? "Stop listening" : "Listen here"}
                        </button>
                      </Show>
                      <Show when={k().type === "output"}>
                        <button class="nw-btn grow" onClick={() => void render([n().id], false)}>
                          <Play size={16} />
                          Render
                        </button>
                      </Show>
                    </div>
                  </Show>
                </>
              );
            }}
          </Show>
        </aside>
      </div>
      {/* The patch summary and render messages, in a line of fixed height so nothing above moves
          (decided 2026-12-21). */}
      <footer class="status nw-status-line">
        <span class="nw-count">
          {patch.nodes.length} nodes · {needsRender()} need render
          {focused() !== null ? ` · Active: ${buffers().find((b) => b.buffer === focused())?.name ?? ""}` : ""}
        </span>
        <Show when={doneNote() && !note()}>
          <span class="nw-done-note" title={doneNote()!}>
            {doneNote()}
          </span>
        </Show>
      </footer>
    </div>
  );
}
