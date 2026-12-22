// File ▸ Settings… (M1′ M, decided 2026-12-10): programs, limits, your own processes, the
// remembered view and playback toggles, and key assignments. Layout and wording as agreed.
import { createSignal, For, onMount } from "solid-js";
import { Show } from "./Show";
import { ask, open as openDialog } from "./dialog";
import { invoke } from "@tauri-apps/api/core";

export interface UiSettings {
  cdpDir: string;
  praatBin: string;
  praatAudiotoolsDir: string;
  maxResidentMb: number;
  resultCacheGb: number;
  keybindings: Record<string, string[]>;
}
type Check = { cdp: string | null; praat: string | null; audiotools: string | null };
export interface Toggle {
  label: string;
  get: () => boolean;
  set: (v: boolean) => void;
}

/** A key event as a shortcut spec ("Ctrl+Shift+E", "Left", "M"), or null for a bare modifier. */
export function specOf(e: KeyboardEvent): string | null {
  if (["Control", "Shift", "Alt", "Meta"].includes(e.key)) return null;
  const names: Record<string, string> = {
    ArrowLeft: "Left", ArrowRight: "Right", ArrowUp: "Up", ArrowDown: "Down", " ": "Space",
    Delete: "Del", Escape: "Esc", PageUp: "PageUp", PageDown: "PageDown", Home: "Home", End: "End", Tab: "Tab",
  };
  let key = names[e.key] ?? (e.key.length === 1 ? e.key.toUpperCase() : e.key);
  if (key === "+") key = "=";
  const mods = [e.ctrlKey || e.metaKey ? "Ctrl" : "", e.altKey ? "Alt" : "", e.shiftKey && key.length > 1 ? "Shift" : e.shiftKey && /[A-Z]/.test(key) ? "Shift" : ""].filter(Boolean);
  return [...mods, key].join("+");
}

export default function SettingsPanel(props: {
  commands: { id: string; label: string; defaults: string[] }[];
  overrides: Record<string, string[]>;
  toggles: Toggle[];
  threshold: { get: () => number; set: (v: number) => void };
  /** "Check for updates at start"; absent when this build has nothing to check against. */
  updates?: Toggle;
  onClose: () => void;
  /** After Save: the new key assignments, and whether program paths changed (restart). */
  onSaved: (keys: Record<string, string[]>, pathsChanged: boolean) => void;
  onReset: () => void;
}) {
  const [s, setS] = createSignal<UiSettings | null>(null);
  const [userDir, setUserDir] = createSignal("");
  const [check, setCheck] = createSignal<Check | null>(null);
  const [toggles, setToggles] = createSignal(props.toggles.map((t) => t.get()));
  const [thr, setThr] = createSignal(props.threshold.get());
  const [updatesOn, setUpdatesOn] = createSignal(props.updates?.get() ?? true);
  const [keys, setKeys] = createSignal<Record<string, string[]>>({ ...props.overrides });
  const [capturing, setCapturing] = createSignal<string | null>(null);
  const [search, setSearch] = createSignal("");

  async function recheck(v: UiSettings) {
    setCheck(await invoke<Check>("settings_check", { cdpDir: v.cdpDir, praatBin: v.praatBin, praatAudiotoolsDir: v.praatAudiotoolsDir }));
  }
  onMount(async () => {
    const [v, dir] = await invoke<[UiSettings, string]>("settings_get");
    setS(v);
    setUserDir(dir);
    void recheck(v);
  });
  const update = (patch: Partial<UiSettings>) => {
    const v = { ...s()!, ...patch };
    setS(v);
    void recheck(v);
  };
  const keysOf = (id: string) => keys()[id] ?? props.commands.find((c) => c.id === id)?.defaults ?? [];

  async function capture(e: KeyboardEvent) {
    const id = capturing();
    if (!id) return;
    e.preventDefault();
    if (e.key === "Escape") return setCapturing(null);
    if (e.key === "Backspace") {
      setKeys({ ...keys(), [id]: [] });
      return setCapturing(null);
    }
    const spec = specOf(e);
    if (!spec) return;
    setCapturing(null);
    const other = props.commands.find((c) => c.id !== id && keysOf(c.id).includes(spec));
    if (other) {
      const move = await ask(`${spec} is used by ${other.label}. Move it here?`, { title: "Settings", kind: "warning", okLabel: "Move", cancelLabel: "Cancel" });
      if (!move) return;
      setKeys({ ...keys(), [other.id]: keysOf(other.id).filter((k) => k !== spec), [id]: [spec] });
    } else setKeys({ ...keys(), [id]: [spec] });
  }

  async function save() {
    const v = s();
    if (!v) return;
    props.toggles.forEach((t, i) => t.set(toggles()[i]));
    props.threshold.set(thr());
    props.updates?.set(updatesOn());
    // Only real changes are stored as overrides.
    const out: Record<string, string[]> = {};
    for (const c of props.commands) {
      const k = keys()[c.id];
      if (k && JSON.stringify(k) !== JSON.stringify(c.defaults)) out[c.id] = k;
    }
    const changed = await invoke<boolean>("settings_save", { settings: { ...v, keybindings: out } });
    props.onSaved(out, changed);
  }
  async function reset() {
    const ok = await ask("Reset all settings? Your current settings are kept in config.toml.bak.", { title: "Settings", kind: "warning", okLabel: "Reset", cancelLabel: "Cancel" });
    if (!ok) return;
    await invoke("settings_reset");
    props.onReset();
  }

  const pathRow = (label: string, value: () => string, empty: string, set: (v: string) => void, status: () => string | null | undefined, dir: boolean) => (
    <div class="set-row">
      <span class="set-label">{label}</span>
      <input class="prm-text set-path" type="text" placeholder={empty} value={value()} onChange={(e) => set(e.currentTarget.value.trim())} />
      <button
        class="btn"
        onClick={async () => {
          const p = await openDialog({ directory: dir, multiple: false, defaultPath: value() || undefined });
          if (typeof p === "string") set(p);
        }}
      >
        Choose…
      </button>
      <span class="set-status" classList={{ bad: !!status() }} title={status() ?? "Found"}>
        {check() ? (status() ?? "Found") : ""}
      </span>
    </div>
  );

  return (
    <div
      class="modal-veil"
      onKeyDown={(e) => {
        if (capturing()) void capture(e);
        else if (e.key === "Escape") props.onClose();
        e.stopPropagation();
      }}
    >
      <div class="modal-card settings-card" role="dialog" aria-label="Settings">
        <h2>Settings</h2>
        <Show when={s()}>
          <div class="set-body">
            <h3>Programs</h3>
            {pathRow("CDP folder", () => s()!.cdpDir, "", (v) => update({ cdpDir: v }), () => check()?.cdp, true)}
            {pathRow("Praat program", () => s()!.praatBin, "(from PATH)", (v) => update({ praatBin: v }), () => check()?.praat, false)}
            {pathRow("praatAudioTools", () => s()!.praatAudiotoolsDir, "(bundled)", (v) => update({ praatAudiotoolsDir: v }), () => check()?.audiotools, true)}

            <h3>Limits</h3>
            <div class="set-row">
              <span class="set-label wide">Memory limit for opening files</span>
              <input class="prm-text set-num" type="number" min="64" value={s()!.maxResidentMb} onChange={(e) => update({ maxResidentMb: Math.max(64, Math.round(+e.currentTarget.value)) })} />
              <span>MB</span>
            </div>
            <div class="set-row">
              <span class="set-label wide">Result cache on disk</span>
              <input class="prm-text set-num" type="number" min="1" value={s()!.resultCacheGb} onChange={(e) => update({ resultCacheGb: Math.max(1, Math.round(+e.currentTarget.value)) })} />
              <span>GB</span>
            </div>

            <h3>Your own processes</h3>
            <div class="set-row">
              <span class="set-path-text">{userDir()}</span>
              <button class="btn" onClick={() => void invoke("open_folder", { path: userDir() })}>
                Open folder
              </button>
            </div>
            <div class="set-note">TOML files here add or replace processes; restart to load them.</div>

            <h3>View and playback</h3>
            <div class="set-toggles">
              <For each={props.toggles}>
                {(t, i) => (
                  <label class="prm-check">
                    <input type="checkbox" checked={toggles()[i()]} onChange={(e) => setToggles(toggles().map((x, j) => (j === i() ? e.currentTarget.checked : x)))} />
                    {t.label}
                  </label>
                )}
              </For>
            </div>
            <div class="set-row">
              <span class="set-label wide">Transient threshold</span>
              <input class="prm-text set-num" type="number" min="1" max="24" value={thr()} onChange={(e) => setThr(Math.max(1, Math.min(24, Math.round(+e.currentTarget.value))))} />
              <span>dB</span>
            </div>

            <Show when={props.updates}>
              {(u) => (
                <>
                  <h3>Updates</h3>
                  <div class="set-toggles">
                    <label class="prm-check">
                      <input type="checkbox" checked={updatesOn()} onChange={(e) => setUpdatesOn(e.currentTarget.checked)} />
                      {u().label}
                    </label>
                  </div>
                </>
              )}
            </Show>

            <h3>Keys</h3>
            <input class="prm-text" type="text" placeholder="Search" aria-label="Search" value={search()} onInput={(e) => setSearch(e.currentTarget.value)} />
            <div class="set-keys">
              <For each={props.commands.filter((c) => c.label.toLowerCase().includes(search().toLowerCase()))}>
                {(c) => (
                  <div class="set-key-row">
                    <span class="set-key-label">{c.label}</span>
                    <span class="menu-keys set-key-now">{capturing() === c.id ? "Press a key…" : keysOf(c.id).join(", ")}</span>
                    <button class="btn" onClick={() => setCapturing(c.id)}>
                      Change
                    </button>
                    <button class="btn" disabled={!keys()[c.id]} onClick={() => setKeys(Object.fromEntries(Object.entries(keys()).filter(([k]) => k !== c.id)))}>
                      Reset
                    </button>
                  </div>
                )}
              </For>
            </div>
          </div>
        </Show>
        <div class="modal-buttons">
          <button class="btn set-reset" onClick={() => void reset()}>
            Reset to defaults
          </button>
          <button class="btn" onClick={props.onClose}>
            Cancel
          </button>
          <button class="btn primary-small" onClick={() => void save()}>
            Save
          </button>
        </div>
      </div>
    </div>
  );
}
