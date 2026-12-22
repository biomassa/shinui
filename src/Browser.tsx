// The Processes tab of the sidebar (decided 2026-12-07): search, recents, and a tree of
// backend ▸ the tool's own groups ▸ processes.
import { createMemo, createSignal, For } from "solid-js";
import { Show } from "./Show";
import { ChevronDown, ChevronRight, Search } from "lucide-solid";
import type { ProcessSummary } from "./api";
import { BACKEND_LABEL, byKey, processes, processGroups, recentProcesses, search } from "./processes";

export default function Browser(props: { selected: string | null; onPick: (key: string) => void }) {
  const [query, setQuery] = createSignal("");
  const [open, setOpen] = createSignal<Set<string>>(new Set());
  const toggle = (id: string) =>
    setOpen((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  const results = createMemo(() => search(query(), 200));
  const recent = createMemo(() => recentProcesses().map(byKey).filter((p): p is ProcessSummary => !!p));
  const inGroup = (backend: string, group: string) =>
    processes()
      .filter((p) => p.backend === backend && (p.group ?? "") === group)
      .sort((a, b) => a.title.localeCompare(b.title));

  const Row = (p: ProcessSummary, indent: number) => (
    <button
      class="proc-row"
      classList={{ active: props.selected === p.key }}
      style={{ "padding-left": `${8 + indent * 12}px` }}
      title={p.shortDescription}
      onClick={() => props.onPick(p.key)}
    >
      {p.title}
    </button>
  );

  return (
    <div class="browser">
      <label class="browser-search">
        <Search size={14} />
        <input
          type="search"
          aria-label="Search processes"
          placeholder="Search processes"
          value={query()}
          onInput={(e) => setQuery(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") setQuery("");
            if (e.key === "Enter" && results()[0]) props.onPick(results()[0].key);
          }}
        />
      </label>
      <div class="browser-list">
        <Show
          when={query().trim() === ""}
          fallback={
            <For each={results()}>
              {(p) => (
                <button class="proc-row" classList={{ active: props.selected === p.key }} title={p.shortDescription} onClick={() => props.onPick(p.key)}>
                  {p.title}
                  <span class="proc-badge">
                    {BACKEND_LABEL[p.backend]}
                    {p.group ? ` · ${p.group}` : ""}
                  </span>
                </button>
              )}
            </For>
          }
        >
          <Show when={recent().length > 0}>
            <div class="tree-head static">Recent</div>
            <For each={recent()}>{(p) => Row(p, 0)}</For>
          </Show>
          <For each={processGroups()}>
            {(b) => (
              <>
                <button class="tree-head" onClick={() => toggle(b.backend)}>
                  {open().has(b.backend) ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                  {BACKEND_LABEL[b.backend]}
                </button>
                <Show when={open().has(b.backend)}>
                  <For each={b.groups.filter((g) => inGroup(b.backend, g).length > 0)}>
                    {(g) => (
                      <>
                        <button class="tree-group" onClick={() => toggle(`${b.backend}/${g}`)}>
                          {open().has(`${b.backend}/${g}`) ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                          {g}
                          <span class="tree-count">{inGroup(b.backend, g).length}</span>
                        </button>
                        <Show when={open().has(`${b.backend}/${g}`)}>
                          <For each={inGroup(b.backend, g)}>{(p) => Row(p, 2)}</For>
                        </Show>
                      </>
                    )}
                  </For>
                </Show>
              </>
            )}
          </For>
        </Show>
      </div>
    </div>
  );
}
