// The Scala scale drop-down (Scala Scale Auralizer, decided 2026-12-10): bundled scales, then
// the user's loaded .scl files (remembered across sessions; a missing file drops off), then
// "Load .scl…" and "Remove from list".
import { createResource, createSignal, For } from "solid-js";
import { Show } from "./Show";
import { open as openDialog } from "./dialog";
import * as api from "./api";

const LOADED_KEY = "shinui.scala.loaded";
const LOAD = "__load__";
const REMOVE = "__remove__";

const [loaded, setLoadedSignal] = createSignal<string[]>(JSON.parse(localStorage.getItem(LOADED_KEY) ?? "[]"));
function setLoaded(list: string[]) {
  localStorage.setItem(LOADED_KEY, JSON.stringify(list));
  setLoadedSignal(list);
}
let checked = false;
async function dropMissing() {
  if (checked) return;
  checked = true;
  const list = loaded();
  if (!list.length) return;
  const exist = await api.filesExist(list);
  setLoaded(list.filter((_, i) => exist[i]));
}

const stem = (path: string) => (path.split(/[\\/]/).pop() ?? path).replace(/\.scl$/i, "");

export default function ScalaPicker(props: { label: string; value: string; fallback: string; onChange: (v: string) => void }) {
  const [bundled] = createResource(api.scalaBundled);
  void dropMissing();
  const isLoaded = () => loaded().includes(props.value);
  // A value from elsewhere (a preset, a patch) that is neither bundled nor in the list.
  const stray = () => !props.value.startsWith("bundled:") && props.value !== "" && !isLoaded();
  let select!: HTMLSelectElement;
  async function pick(v: string) {
    if (v === LOAD) {
      select.value = props.value;
      const p = await openDialog({ multiple: false, filters: [{ name: "Scala scale", extensions: ["scl"] }] });
      if (typeof p !== "string") return;
      if (!loaded().includes(p)) setLoaded([...loaded(), p]);
      props.onChange(p);
    } else if (v === REMOVE) {
      const cur = props.value;
      setLoaded(loaded().filter((x) => x !== cur));
      props.onChange(props.fallback);
    } else props.onChange(v);
  }
  return (
    <select ref={select} class="prm-text prm-source" aria-label={props.label} value={props.value} onChange={(e) => void pick(e.currentTarget.value)}>
      <For each={bundled() ?? []}>{([v, name]) => <option value={v} selected={v === props.value}>{name}</option>}</For>
      <Show when={loaded().length || stray()}>
        <option disabled>──────────</option>
      </Show>
      <For each={loaded()}>{(p) => <option value={p} title={p} selected={p === props.value}>{stem(p)}</option>}</For>
      <Show when={stray()}>
        <option value={props.value} title={props.value} selected>{stem(props.value)}</option>
      </Show>
      <option disabled>──────────</option>
      <option value={LOAD}>Load .scl…</option>
      <option value={REMOVE} disabled={!isLoaded()}>Remove from list</option>
    </select>
  );
}
