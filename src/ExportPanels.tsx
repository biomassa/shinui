// The export panels (M1′ B, decided 2026-12-10): Export… (FLAC / MP3, after the save dialog),
// Export Regions… and Export Channels… (into a folder). Wording as agreed.
import { createEffect, createSignal, For, on } from "solid-js";
import { Show } from "./Show";
import { ask, message, open as openDialog } from "./dialog";
import * as api from "./api";
import type { BufferInfo } from "./api";

function Seg(props: { label: string; options: { value: string; label: string; disabled?: boolean }[]; value: string; onChange: (v: string) => void }) {
  return (
    <div class="seg" role="radiogroup" aria-label={props.label}>
      <For each={props.options}>
        {(o) => (
          <button role="radio" aria-checked={props.value === o.value} classList={{ on: props.value === o.value }} disabled={o.disabled} onClick={() => props.onChange(o.value)}>
            {o.label}
          </button>
        )}
      </For>
    </div>
  );
}

function Veil(props: { label: string; onClose: () => void; onEnter?: () => void; children: unknown }) {
  return (
    <div
      class="modal-veil"
      onKeyDown={(e) => {
        if (e.key === "Escape") props.onClose();
        if (e.key === "Enter" && props.onEnter && (e.target as HTMLElement).tagName !== "BUTTON") props.onEnter();
        e.stopPropagation();
      }}
    >
      <div class="modal-card export-card" role="dialog" aria-label={props.label}>
        {props.children as never}
      </div>
    </div>
  );
}

const baseName = (p: string) => p.split(/[\\/]/).pop() ?? p;

/** Export… : FLAC "Depth" or MP3 "Bitrate", for the file chosen in the save dialog. */
export function ExportPanel(props: { file: BufferInfo; path: string; onClose: () => void; onDone: (note: string) => void }) {
  const mp3 = () => /\.mp3$/i.test(props.path);
  const [bits, setBits] = createSignal(props.file.bitsPerSample === 16 ? 16 : 24);
  const [bitrate, setBitrate] = createSignal(320);
  const [blocked, setBlocked] = createSignal<string | null>(null);
  createEffect(on(bitrate, async (b) => setBlocked(await api.exportBlocker(props.file.buffer, mp3() ? b : null))));
  async function go() {
    if (blocked()) return;
    try {
      await api.exportFile(props.file.buffer, props.path, mp3() ? null : bits(), mp3() ? bitrate() : null);
      props.onDone(`Exported ${baseName(props.path)}`);
    } catch (e) {
      await message(`${baseName(props.path)}: ${e}`, { title: "Can't export", kind: "error" });
      props.onClose();
    }
  }
  return (
    <Veil label="Export" onClose={props.onClose} onEnter={() => void go()}>
      <h2>Export</h2>
      <div class="modal-file">{baseName(props.path)}</div>
      <Show
        when={mp3()}
        fallback={
          <div class="prm">
            <div class="prm-label">
              <span>Depth</span>
            </div>
            <Seg label="Depth" options={[{ value: "16", label: "16-bit" }, { value: "24", label: "24-bit" }]} value={String(bits())} onChange={(v) => setBits(+v)} />
          </div>
        }
      >
        <div class="prm">
          <div class="prm-label">
            <span>Bitrate</span>
          </div>
          <Seg label="Bitrate" options={[128, 160, 192, 256, 320].map((b) => ({ value: String(b), label: `${b} kbps` }))} value={String(bitrate())} onChange={(v) => setBitrate(+v)} />
        </div>
      </Show>
      <Show when={blocked()}>
        <div class="export-reason">{blocked()}</div>
      </Show>
      <div class="modal-buttons">
        <button class="btn" onClick={props.onClose}>
          Cancel
        </button>
        <Show when={!blocked()}>
          <button class="btn primary-small" ref={(el) => setTimeout(() => el.focus())} onClick={() => void go()}>
            Export
          </button>
        </Show>
      </div>
    </Veil>
  );
}

/** The Folder row shared by both folder exports. */
function FolderRow(props: { folder: string; onChange: (f: string) => void }) {
  return (
    <div class="prm">
      <div class="prm-label">
        <span>Folder</span>
      </div>
      <div class="panel-row">
        <span class="export-folder" title={props.folder}>
          {props.folder}
        </span>
        <button
          class="btn"
          onClick={async () => {
            const d = await openDialog({ directory: true, defaultPath: props.folder });
            if (typeof d === "string") props.onChange(d);
          }}
        >
          Choose…
        </button>
      </div>
    </div>
  );
}
function TextRow(props: { label: string; value: string; onInput: (v: string) => void; focus?: boolean }) {
  return (
    <div class="prm">
      <div class="prm-label">
        <span>{props.label}</span>
      </div>
      <input class="prm-text" type="text" aria-label={props.label} value={props.value} onInput={(e) => props.onInput(e.currentTarget.value)} ref={(el) => props.focus && setTimeout(() => el.focus())} />
    </div>
  );
}
/** Asks before replacing files; true to go on. */
async function replaceOk(plan: api.ExportPlan, dir: string, title: string) {
  if (plan.existing === 0) return true;
  return ask(`${plan.existing} files already exist in ${dir}. Replace them?`, { title, kind: "warning", okLabel: "Replace", cancelLabel: "Cancel" });
}

/** Export Regions… : the audio between markers as separate files. */
export function RegionsPanel(props: { file: BufferInfo; folder: string; onClose: () => void; onDone: (note: string) => void }) {
  const [folder, setFolder] = createSignal(props.folder);
  const [sub, setSub] = createSignal("");
  const [base, setBase] = createSignal("");
  const [bits, setBits] = createSignal(props.file.bitsPerSample === 16 || props.file.bitsPerSample === 24 ? props.file.bitsPerSample : 32);
  const [dither, setDither] = createSignal(false);
  const opt = (on: boolean, v: string) => {
    const [o, setO] = createSignal(on);
    const [val, setVal] = createSignal(v);
    return { o, setO, val, setVal };
  };
  const limit = opt(false, "1000");
  const norm = opt(false, "0.0");
  const fin = opt(true, "5");
  const fout = opt(true, "5");
  const [plan, setPlan] = createSignal<api.ExportPlan | null>(null);
  createEffect(on([folder, sub, base], async ([f, s, b]) => setPlan(await api.exportRegionsPlan(props.file.buffer, f, s.trim(), b.trim() || "x"))));
  const ready = () => sub().trim() !== "" && base().trim() !== "";
  const num = (o: { o: () => boolean; val: () => string }) => (o.o() ? Number(o.val()) : null);
  const bad = () => [limit, norm, fin, fout].some((o) => o.o() && !Number.isFinite(Number(o.val())));
  async function go() {
    const p = plan();
    if (!ready() || bad() || !p) return;
    const dir = `${folder()}/${sub().trim()}`;
    const real = await api.exportRegionsPlan(props.file.buffer, folder(), sub().trim(), base().trim());
    if (!(await replaceOk(real, dir, "Export Regions"))) return;
    try {
      const n = await api.exportRegions(props.file.buffer, folder(), sub().trim(), base().trim(), bits(), dither(), {
        limitMs: num(limit),
        normalizeDb: num(norm),
        fadeInMs: num(fin),
        fadeOutMs: num(fout),
      });
      props.onDone(`Exported ${n} files to ${dir}`);
    } catch (e) {
      await message(`${dir}: ${e}`, { title: "Can't export", kind: "error" });
    }
  }
  const optRow = (label: string, o: ReturnType<typeof opt>) => (
    <div class="export-opt">
      <label class="prm-check">
        <input type="checkbox" checked={o.o()} onChange={(e) => o.setO(e.currentTarget.checked)} />
        {label}
      </label>
      <input class="prm-text" type="text" aria-label={label} value={o.val()} disabled={!o.o()} onInput={(e) => o.setVal(e.currentTarget.value)} />
    </div>
  );
  const n = () => plan()?.files.length ?? 0;
  const b = () => base().trim() || "…";
  return (
    <Veil label="Export Regions" onClose={props.onClose} onEnter={() => void go()}>
      <h2>Export Regions</h2>
      <FolderRow folder={folder()} onChange={setFolder} />
      <TextRow label="Subfolder" value={sub()} onInput={setSub} focus />
      <TextRow label="Base name" value={base()} onInput={setBase} />
      <div class="prm">
        <div class="prm-label">
          <span>Depth</span>
        </div>
        <Seg label="Depth" options={[{ value: "16", label: "16-bit" }, { value: "24", label: "24-bit" }, { value: "32", label: "32-bit float" }]} value={String(bits())} onChange={(v) => setBits(+v)} />
      </div>
      <label class="prm-check" classList={{ disabled: bits() === 32 }}>
        <input type="checkbox" checked={bits() !== 32 && dither()} disabled={bits() === 32} onChange={(e) => setDither(e.currentTarget.checked)} />
        Dither
      </label>
      {optRow("Limit length (ms)", limit)}
      {optRow("Normalize (dBFS)", norm)}
      {optRow("Fade in (ms)", fin)}
      {optRow("Fade out (ms)", fout)}
      <div class="modal-file">
        {n()} regions → {b()}-001.wav … {b()}-{String(n()).padStart(3, "0")}.wav
      </div>
      <div class="modal-buttons">
        <button class="btn" onClick={props.onClose}>
          Cancel
        </button>
        <button class="btn primary-small" disabled={!ready() || bad()} onClick={() => void go()}>
          Export
        </button>
      </div>
    </Veil>
  );
}

/** Export Channels… : per channel Mono / Skip / Pair with next. */
export function ChannelsPanel(props: { file: BufferInfo; folder: string; onClose: () => void; onDone: (note: string) => void }) {
  const [folder, setFolder] = createSignal(props.folder);
  const [sub, setSub] = createSignal("");
  const [modes, setModes] = createSignal<string[]>([]);
  const [originals, setOriginals] = createSignal<number[]>([]);
  const [stem, setStem] = createSignal("");
  void api.exportChannelsStart(props.file.buffer).then((s) => {
    setModes(s.modes);
    setOriginals(s.originalChannels);
    setStem(s.stem);
  });
  /** A row taken by the pair above it. */
  const consumed = (i: number): boolean => i > 0 && modes()[i - 1] === "pair" && !consumed(i - 1);
  const width = () => String(Math.max(0, ...originals()) + 1).length;
  const num = (i: number) => String((originals()[i] ?? i) + 1).padStart(width(), "0");
  const nameOf = (i: number) => {
    const m = modes()[i];
    if (consumed(i) || m === "skip") return "";
    if (m === "pair" && i + 1 < modes().length) return `${stem()}_ch${num(i)}-${num(i + 1)}.wav`;
    return `${stem()}_ch${num(i)}.wav`;
  };
  const ready = () => sub().trim() !== "" && modes().some((m, i) => !consumed(i) && m !== "skip");
  async function go() {
    if (!ready()) return;
    const dir = `${folder()}/${sub().trim()}`;
    const plan = await api.exportChannelsPlan(props.file.buffer, folder(), sub().trim(), modes());
    if (!(await replaceOk(plan, dir, "Export Channels"))) return;
    try {
      const n = await api.exportChannels(props.file.buffer, folder(), sub().trim(), modes());
      props.onDone(`Exported ${n} files to ${dir}`);
    } catch (e) {
      await message(`${dir}: ${e}`, { title: "Can't export", kind: "error" });
    }
  }
  return (
    <Veil label="Export Channels" onClose={props.onClose} onEnter={() => void go()}>
      <h2>Export Channels</h2>
      <FolderRow folder={folder()} onChange={setFolder} />
      <TextRow label="Subfolder" value={sub()} onInput={setSub} focus />
      <div class="export-channels">
        <For each={modes()}>
          {(_, i) => (
            <div class="export-ch-row">
              <span class="builtin-ch">Ch {num(i())}</span>
              <Seg
                label={`Ch ${num(i())}`}
                options={[
                  { value: "mono", label: "Mono", disabled: consumed(i()) },
                  { value: "skip", label: "Skip", disabled: consumed(i()) },
                  { value: "pair", label: "Pair with next", disabled: consumed(i()) || i() + 1 >= modes().length },
                ]}
                value={consumed(i()) ? "" : modes()[i()]}
                onChange={(v) => setModes((ms) => ms.map((m, j) => (j === i() ? v : m)))}
              />
              <span class="export-ch-name">{nameOf(i())}</span>
            </div>
          )}
        </For>
      </div>
      <div class="modal-buttons">
        <button class="btn" onClick={props.onClose}>
          Cancel
        </button>
        <button class="btn primary-small" disabled={!ready()} onClick={() => void go()}>
          Export
        </button>
      </div>
    </Veil>
  );
}
