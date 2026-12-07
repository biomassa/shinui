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

  // Load the form whenever the process or the buffer changes.
  createEffect(
    on([() => props.processKey, () => props.buffer?.buffer], async ([key, buffer]) => {
      setStatus({ kind: "idle" });
      const form = await api.processForm(key, buffer ?? null);
      if (!form || key !== props.processKey) return;
      setDef(form.def);
      setDefaults(form.values);
      setValues(reconcile(structuredClone(form.values)));
      setPresetName(null);
      setUserList(await api.userPresets(key));
    }),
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
  async function run(preview: boolean) {
    const d = def();
    if (!d) return;
    if (readsAudio() && !props.buffer) return;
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
      [() => JSON.stringify(values), pvoc, second, extras, photo, () => props.buffer?.generation, () => props.selection?.start, () => props.selection?.end, def],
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
        // A new render replaces what is looping, at the same position.
        if (playing() === "wet") void api.playResult(key, null);
      }
    } else if (ev.kind === "jobFailed" && ev.job === previewJob && !ev.cancelled) {
      setStatus({ kind: "failed", reason: ev.reason });
    } else if (ev.kind === "jobFinished" && applyJobs.has(ev.job)) {
      applyJobs.delete(ev.job);
      void markUsed(props.processKey);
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

  const notesBefore = (i: number) => def()?.param_notes.filter((n) => n.before === i) ?? [];

  const Param = (p: ParamDef, i: number) => {
    // serde flattens the parameter's kind into it: { name, kind: "number", min, max, … }.
    const k = p as unknown as Record<string, unknown> & { kind: string };
    const v = () => values[i] as Record<string, unknown>;
    if (k.kind === "number") {
      const min = k.min as number | null, max = k.max as number | null;
      const bounded = typeof min === "number" && typeof max === "number" && isFinite(min) && isFinite(max) && max > min;
      const log = bounded && (k.exponential as boolean) && (min as number) > 0;
      const num = () => (v()?.Number as number) ?? (k.default as number);
      const points = () => v()?.Breakpoints as [number, number][] | undefined;
      const spec = (pts: [number, number][]): AutomationSpec => ({
        name: p.name,
        min: bounded ? min! : 0,
        max: bounded ? max! : 1,
        exponential: !!log,
        integer: !!k.integer,
        points: pts,
        duration: Math.max(0.001, props.duration),
      });
      /** Opens the editor on `pts`; `fallback` is the value to return to if it's cancelled. */
      async function edit(pts: [number, number][], fallback: ParamValue) {
        const r = await props.editAutomation(spec(pts));
        if (r.kind === "done") setValue(i, { Breakpoints: r.points });
        else if (r.kind === "remove") setValue(i, { Number: lastNumber.get(i) ?? (k.default as number) });
        else setValue(i, fallback);
      }
      const automate = () => {
        const cur = points();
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
                    <For each={notesBefore(i())}>{(n) => <div class="prm-group">{n.text}</div>}</For>
                    <Show when={i() !== presetParam() && !isPlayToggle(p)}>{Param(p, i())}</Show>
                  </>
                )}
              </For>
              <For each={notesBefore(d().params.length)}>{(n) => <div class="prm-group">{n.text}</div>}</For>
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
                {status().kind === "rendering"
                  ? "Rendering…"
                  : status().kind === "ready"
                    ? "● Preview ready"
                    : status().kind === "failed"
                      ? (status() as { reason: string }).reason
                      : readsAudio() && !props.buffer
                        ? "Open a file to preview"
                        : ""}
              </div>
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
              <button class="btn primary" disabled={readsAudio() && !props.buffer} onClick={() => void run(false)}>
                Apply
              </button>
            </div>
          </>
        )}
      </Show>
    </aside>
  );
}
