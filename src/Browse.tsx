// The BROWSE tab: a folder's sub-folders and audio files, with filter, rename, Trash and
// audition (M1′ K, decided 2026-12-10).
import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount } from "solid-js";
import { Show } from "./Show";
import { ArrowUp, AudioLines, Folder, Search, Volume2, VolumeX } from "lucide-solid";
import { message, open } from "./dialog";
import * as api from "./api";
import type { DirEntry, DirListing } from "./api";
import { duration, khz } from "./format";
import RowMenu from "./RowMenu";

const DIR_KEY = "shinui.browseDir";
const AUDITION_KEY = "shinui.audition";
/** How long the selection rests on a file before audition plays it. */
const AUDITION_DELAY_MS = 300;

export default function Browse(props: {
  /** Opens an audio file in the editor. */
  onOpen: (path: string) => void;
  /** Before a file goes to the Trash: closes it if it's open (false: the user cancelled). */
  beforeTrash: (path: string) => Promise<boolean>;
  /** After a rename on disk: open files may have moved. */
  onRenamed: () => void;
  onNote: (text: string) => void;
}) {
  const [listing, setListing] = createSignal<DirListing | null>(null);
  const [filter, setFilter] = createSignal("");
  const [sel, setSel] = createSignal(0);
  const [renaming, setRenaming] = createSignal<string | null>(null);
  const [menu, setMenu] = createSignal<{ entry: DirEntry; x: number; y: number } | null>(null);
  const [audition, setAudition] = createSignal(localStorage.getItem(AUDITION_KEY) === "1");
  let listEl!: HTMLDivElement;
  let filterEl!: HTMLInputElement;

  /** The parent row ("..") first, then what matches the filter. */
  const rows = createMemo<DirEntry[]>(() => {
    const l = listing();
    if (!l) return [];
    const q = filter().trim().toLowerCase();
    const shown = q ? l.entries.filter((e) => e.name.toLowerCase().includes(q)) : l.entries;
    return l.parent !== null ? [{ name: "..", path: l.parent, dir: true, info: null }, ...shown] : shown;
  });

  async function load(path: string | null, keep?: string) {
    try {
      const l = await api.listDir(path);
      setListing(l);
      localStorage.setItem(DIR_KEY, l.path);
      const i = keep ? rows().findIndex((e) => e.path === keep) : -1;
      setSel(i >= 0 ? i : 0);
    } catch (e) {
      // A remembered folder that's gone: fall back to home.
      if (path !== null && !keep) return load(null);
      props.onNote(`${path}: ${e}`);
    }
  }
  const refresh = () => {
    const l = listing();
    if (l) void load(l.path, rows()[sel()]?.path);
  };
  onMount(() => {
    void load(localStorage.getItem(DIR_KEY));
    window.addEventListener("focus", refresh);
    onCleanup(() => {
      window.removeEventListener("focus", refresh);
      void api.auditionStop();
    });
  });

  function enter(e: DirEntry) {
    if (e.dir) {
      setFilter("");
      void load(e.path, listing()?.path);
    } else props.onOpen(e.path);
  }
  function up() {
    const l = listing();
    if (l?.parent) {
      setFilter("");
      void load(l.parent, l.path);
    }
  }
  async function choose() {
    const dir = await open({ directory: true, defaultPath: listing()?.path });
    if (typeof dir === "string") {
      setFilter("");
      void load(dir);
    }
  }
  async function rename(e: DirEntry, name: string) {
    setRenaming(null);
    if (!name.trim() || name === e.name) return;
    try {
      const to = await api.renamePath(e.path, name);
      props.onRenamed();
      const l = listing();
      if (l) await load(l.path, to);
    } catch (err) {
      props.onNote(String(err));
    }
  }
  async function trash(e: DirEntry) {
    const r = await message(`Move ${e.name} to the Trash?`, { title: "Move to Trash", kind: "warning", buttons: { ok: "Move", cancel: "Cancel" } });
    if (!(r === "Ok" || r === "Move")) return;
    if (!(await props.beforeTrash(e.path))) return;
    try {
      await api.trashPath(e.path);
    } catch (err) {
      props.onNote(String(err));
    }
    const l = listing();
    if (l) await load(l.path, rows()[sel() + 1]?.path ?? rows()[sel() - 1]?.path);
  }

  // Audition: the selected file plays once the selection rests on it.
  let timer: ReturnType<typeof setTimeout> | undefined;
  createEffect(
    on([() => rows()[sel()]?.path, audition], () => {
      clearTimeout(timer);
      void api.auditionStop();
      const e = rows()[sel()];
      if (!audition() || !e || e.dir) return;
      timer = setTimeout(() => void api.auditionPlay(e.path).catch((err) => props.onNote(String(err))), AUDITION_DELAY_MS);
    }, { defer: true }),
  );
  function toggleAudition() {
    const v = !audition();
    setAudition(v);
    localStorage.setItem(AUDITION_KEY, v ? "1" : "0");
  }

  function move(to: number) {
    const n = rows().length;
    if (n === 0) return;
    setSel(Math.max(0, Math.min(n - 1, to)));
    listEl.querySelectorAll<HTMLElement>(".browse-row")[sel()]?.scrollIntoView({ block: "nearest" });
  }
  const page = () => Math.max(1, Math.floor(listEl.clientHeight / 44));

  function onListKey(e: KeyboardEvent) {
    if (renaming() !== null) return;
    const cur = rows()[sel()];
    const done = () => {
      e.preventDefault();
      e.stopPropagation();
    };
    switch (e.key) {
      case "ArrowDown": move(sel() + 1); return done();
      case "ArrowUp": move(sel() - 1); return done();
      case "Home": move(0); return done();
      case "End": move(rows().length - 1); return done();
      case "PageDown": move(sel() + page()); return done();
      case "PageUp": move(sel() - page()); return done();
      case "Enter": if (cur) enter(cur); return done();
      case "Backspace": up(); return done();
      case "F2": if (cur && cur.name !== "..") setRenaming(cur.path); return done();
      case "Delete": if (cur && cur.name !== "..") void trash(cur); return done();
      case " ": void api.auditionStop(); return done();
    }
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    if (e.key === "a" || e.key === "A") {
      toggleAudition();
      return done();
    }
    // Any other character starts the filter.
    if (e.key.length === 1) {
      done();
      setFilter(filter() + e.key);
      filterEl.focus();
    }
  }

  return (
    <div class="browser">
      <div class="browse-head">
        <button class="icon-btn" title="Parent folder (Backspace)" aria-label="Parent folder" disabled={!listing()?.parent} onClick={up}>
          <ArrowUp size={14} />
        </button>
        <span class="browse-path" title={listing()?.path}><span dir="ltr">{listing()?.path}</span></span>
        <button class="btn small" onClick={() => void choose()}>Choose…</button>
      </div>
      <div class="browse-filter">
        <label class="browser-search">
          <Search size={14} />
          <input
            ref={filterEl}
            type="search"
            aria-label="Filter"
            placeholder="Filter"
            value={filter()}
            onInput={(e) => {
              setFilter(e.currentTarget.value);
              setSel(0);
            }}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Escape") {
                setFilter("");
                listEl.focus();
              }
              if (e.key === "ArrowDown" || e.key === "Enter") {
                e.preventDefault();
                listEl.focus();
                if (e.key === "Enter" && rows()[sel()]) enter(rows()[sel()]);
              }
            }}
          />
        </label>
        <button
          class="icon-btn"
          classList={{ on: audition() }}
          aria-pressed={audition()}
          title="Audition (A)"
          aria-label="Audition"
          onClick={toggleAudition}
        >
          <Show when={audition()} fallback={<VolumeX size={15} />}>
            <Volume2 size={15} />
          </Show>
        </button>
      </div>
      <div class="files-list browse-list" ref={listEl} tabIndex={0} onKeyDown={onListKey}>
        <For each={rows()}>
          {(e, i) => (
            <div
              class="file-row browse-row"
              classList={{ active: i() === sel() }}
              onMouseDown={() => setSel(i())}
              onDblClick={() => enter(e)}
              onContextMenu={(ev) => {
                ev.preventDefault();
                setSel(i());
                if (e.name !== "..") setMenu({ entry: e, x: ev.clientX, y: ev.clientY });
              }}
            >
              <div class="file-name">
                <span class="browse-icon">{e.dir ? <Folder size={14} /> : <AudioLines size={14} />}</span>
                <Show when={renaming() === e.path} fallback={<span class="file-title">{e.name}</span>}>
                  <input
                    class="marker-rename browse-rename"
                    value={e.name}
                    aria-label="New name"
                    ref={(el) =>
                      setTimeout(() => {
                        el.focus();
                        // The name without its extension, ready to type over.
                        const dot = e.dir ? -1 : e.name.lastIndexOf(".");
                        el.setSelectionRange(0, dot > 0 ? dot : e.name.length);
                      })
                    }
                    onMouseDown={(ev) => ev.stopPropagation()}
                    onKeyDown={(ev) => {
                      ev.stopPropagation();
                      if (ev.key === "Enter") void rename(e, ev.currentTarget.value).then(() => listEl.focus());
                      if (ev.key === "Escape") {
                        setRenaming(null);
                        listEl.focus();
                      }
                    }}
                    onBlur={() => setRenaming(null)}
                  />
                </Show>
              </div>
              <Show when={e.info}>
                {(h) => (
                  <div class="file-meta">
                    {khz(h().sampleRate)} · {h().bitsPerSample}-bit · {h().channels} ch · {duration(h().frames, h().sampleRate)}
                  </div>
                )}
              </Show>
            </div>
          )}
        </For>
        <Show when={listing() && rows().filter((e) => e.name !== "..").length === 0}>
          <div class="browse-empty">
            {filter().trim() ? `Nothing matches “${filter().trim()}”.` : "No folders or audio files here."}
          </div>
        </Show>
      </div>
      <Show when={menu()}>
        {(m) => (
          <RowMenu
            x={m().x}
            y={m().y}
            onClose={() => setMenu(null)}
            items={[
              { label: "Open", run: () => enter(m().entry) },
              { label: "Rename", run: () => setRenaming(m().entry.path) },
              { label: "Move to Trash", run: () => void trash(m().entry) },
              { label: "Show in File Manager", run: () => void api.revealPath(m().entry.path).catch((err) => props.onNote(String(err))) },
            ]}
          />
        )}
      </Show>
    </div>
  );
}
