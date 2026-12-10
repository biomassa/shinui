// The OPEN tab: every open buffer, the current one highlighted. Wording from the mockup,
// agreed 2026-12-07 as the starting text. Filter, rename, right-click menu and list keys added
// in M1′ K (decided 2026-12-10).
import { createMemo, createSignal, For, Show } from "solid-js";
import { Search, X } from "lucide-solid";
import type { BufferId, BufferInfo } from "./api";
import { duration, khz } from "./format";
import RowMenu from "./RowMenu";

/** The filter field shows from this many open files. */
const FILTER_FROM = 8;

export default function Files(props: {
  buffers: BufferInfo[];
  active: BufferId | null;
  onSelect: (id: BufferId) => void;
  onClose: (id: BufferId) => void;
  onSave: (id: BufferId) => void;
  onSaveAs: (id: BufferId) => void;
  onRename: (id: BufferId, name: string) => void;
  onReload: (id: BufferId) => void;
  onTrash: (id: BufferId) => void;
  /** Enter in the list: back to the waveform. */
  onDone: () => void;
}) {
  const [filter, setFilter] = createSignal("");
  const [renaming, setRenaming] = createSignal<BufferId | null>(null);
  const [menu, setMenu] = createSignal<{ b: BufferInfo; x: number; y: number } | null>(null);
  let listEl!: HTMLDivElement;
  let filterEl: HTMLInputElement | undefined;

  const showFilter = () => props.buffers.length >= FILTER_FROM;
  const rows = createMemo(() => {
    const q = showFilter() ? filter().trim().toLowerCase() : "";
    return q ? props.buffers.filter((b) => b.name.toLowerCase().includes(q)) : props.buffers;
  });

  function step(n: number) {
    const list = rows();
    if (list.length === 0) return;
    const i = list.findIndex((b) => b.buffer === props.active);
    const next = list[Math.max(0, Math.min(list.length - 1, (i < 0 ? 0 : i) + n))];
    if (next && next.buffer !== props.active) props.onSelect(next.buffer);
  }
  function focusFilter(initial?: string) {
    if (!showFilter() || !filterEl) return;
    if (initial !== undefined) setFilter(filter() + initial);
    filterEl.focus();
  }
  function onListKey(e: KeyboardEvent) {
    if (renaming() !== null) return;
    const done = () => {
      e.preventDefault();
      e.stopPropagation();
    };
    const cur = props.active;
    switch (e.key) {
      case "ArrowDown": step(1); return done();
      case "ArrowUp": step(-1); return done();
      case "Home": step(-rows().length); return done();
      case "End": step(rows().length); return done();
      case "Enter": props.onDone(); return done();
      case "F2": if (cur !== null) setRenaming(cur); return done();
      case "Delete": if (cur !== null) props.onTrash(cur); return done();
    }
    // While the list has focus, / and Ctrl+F reach the filter (decided 2026-12-10).
    if (showFilter() && (e.key === "/" || (e.ctrlKey && e.key.toLowerCase() === "f"))) {
      focusFilter();
      return done();
    }
    if (showFilter() && !e.ctrlKey && !e.altKey && !e.metaKey && e.key.length === 1 && e.key !== " ") {
      focusFilter(e.key);
      return done();
    }
  }

  return (
    <div class="browser">
      <Show when={showFilter()}>
        <label class="browser-search">
          <Search size={14} />
          <input
            ref={filterEl}
            type="search"
            aria-label="Filter"
            placeholder="Filter"
            value={filter()}
            onInput={(e) => setFilter(e.currentTarget.value)}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Escape") {
                setFilter("");
                listEl.focus();
              }
              if (e.key === "ArrowDown" || e.key === "Enter") {
                e.preventDefault();
                if (rows()[0] && !rows().some((b) => b.buffer === props.active)) props.onSelect(rows()[0].buffer);
                listEl.focus();
              }
            }}
          />
        </label>
      </Show>
      <div class="files-list" ref={listEl} tabIndex={0} onKeyDown={onListKey}>
        <For each={rows()}>
          {(b) => (
            <div
              class="file-row"
              classList={{ active: b.buffer === props.active }}
              role="button"
              onClick={() => {
                props.onSelect(b.buffer);
                listEl.focus();
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                setMenu({ b, x: e.clientX, y: e.clientY });
              }}
            >
              <div class="file-name">
                <Show when={renaming() === b.buffer} fallback={<span class="file-title">{b.name}</span>}>
                  <input
                    class="marker-rename browse-rename"
                    value={b.name}
                    aria-label="New name"
                    ref={(el) =>
                      setTimeout(() => {
                        el.focus();
                        const dot = b.name.lastIndexOf(".");
                        el.setSelectionRange(0, dot > 0 ? dot : b.name.length);
                      })
                    }
                    onClick={(e) => e.stopPropagation()}
                    onKeyDown={(e) => {
                      e.stopPropagation();
                      if (e.key === "Enter") {
                        const v = e.currentTarget.value.trim();
                        setRenaming(null);
                        if (v && v !== b.name) props.onRename(b.buffer, v);
                        listEl.focus();
                      }
                      if (e.key === "Escape") {
                        setRenaming(null);
                        listEl.focus();
                      }
                    }}
                    onBlur={() => setRenaming(null)}
                  />
                </Show>
                <Show when={b.dirty}>
                  <span class="dirty" title="Unsaved changes" />
                </Show>
                <button
                  class="file-close"
                  aria-label={`Close ${b.name}`}
                  title="Close (Ctrl+W)"
                  onClick={(e) => {
                    e.stopPropagation();
                    props.onClose(b.buffer);
                  }}
                >
                  <X size={14} />
                </button>
              </div>
              <div class="file-meta">
                {khz(b.sampleRate)} · {b.bitsPerSample}-bit · {b.channels} ch · {duration(b.frames, b.sampleRate)}
                {b.path === null ? " · not saved" : ""}
                {b.streamed ? " · streamed, read-only" : ""}
              </div>
            </div>
          )}
        </For>
        <Show when={showFilter() && rows().length === 0}>
          <div class="browse-empty">Nothing matches “{filter().trim()}”.</div>
        </Show>
      </div>
      <Show when={menu()}>
        {(m) => (
          <RowMenu
            x={m().x}
            y={m().y}
            onClose={() => setMenu(null)}
            items={[
              { label: "Save", disabled: m().b.streamed, run: () => props.onSave(m().b.buffer) },
              { label: "Save As…", run: () => props.onSaveAs(m().b.buffer) },
              { label: "Rename", run: () => setRenaming(m().b.buffer) },
              { label: "Reload from Disk", disabled: m().b.path === null || m().b.streamed, run: () => props.onReload(m().b.buffer) },
              { label: "Close", run: () => props.onClose(m().b.buffer) },
              { label: "Move to Trash", disabled: m().b.path === null, run: () => props.onTrash(m().b.buffer) },
            ]}
          />
        )}
      </Show>
    </div>
  );
}
