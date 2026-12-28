// The Processes tab of the sidebar: search, favourites, recents, and the processes under
// shinui's headings (decided 2026-12-28) or as a tree of backend ▸ the tool's own groups
// (decided 2026-12-07).
import { createMemo, createSignal, For } from "solid-js";
import { Show } from "./Show";
import { ChevronDown, ChevronRight, Search } from "lucide-solid";
import type { ProcessSummary } from "./api";
import EngineMark from "./EngineMark";
import { byEngine, byKey, byTitle, favourites, headings, processes, processGroups, recentProcesses, search, setByEngine } from "./processes";
import ProcessStar, { ViewSwitch } from "./ProcessStar";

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
      .sort(byTitle);
  const starred = createMemo(() => favourites().map(byKey).filter((p): p is ProcessSummary => !!p).sort(byTitle));
  const underHeading = createMemo(() => {
    const m = new Map<string, ProcessSummary[]>(headings().map((h) => [h, []]));
    for (const p of processes()) m.get(p.heading)?.push(p);
    for (const list of m.values()) list.sort(byTitle);
    return m;
  });

  const Row = (p: ProcessSummary, indent: number, badge: "none" | "engine" | "group" = "none") => (
    <div class="proc-line">
      <button
        class="proc-row"
        classList={{ active: props.selected === p.key }}
        style={{ "padding-left": `${8 + indent * 12}px` }}
        title={p.shortDescription}
        onClick={() => props.onPick(p.key)}
      >
        {p.title}
        <Show when={badge !== "none"}>
          <span class="proc-badge">
            <EngineMark backend={p.backend} />
            {badge === "group" && p.group ? ` · ${p.group}` : ""}
          </span>
        </Show>
      </button>
      <ProcessStar key={p.key} />
    </div>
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
      <ViewSwitch byEngine={byEngine()} onChange={setByEngine} />
      <div class="browser-list">
        <Show
          when={query().trim() === ""}
          fallback={
            <For each={results()}>
              {(p) => Row(p, 0, "group")}
            </For>
          }
        >
          <Show when={starred().length > 0}>
            <div class="tree-head static">Favourites</div>
            <For each={starred()}>{(p) => Row(p, 0, "engine")}</For>
          </Show>
          <Show when={recent().length > 0}>
            <div class="tree-head static">Recent</div>
            <For each={recent()}>{(p) => Row(p, 0)}</For>
          </Show>
          <Show when={!byEngine()}>
            <For each={headings()}>
              {(h) => (
                <>
                  <button class="tree-head" aria-expanded={open().has(`h/${h}`)} onClick={() => toggle(`h/${h}`)}>
                    {open().has(`h/${h}`) ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                    {h}
                    <span class="tree-count">{underHeading().get(h)?.length ?? 0}</span>
                  </button>
                  <Show when={open().has(`h/${h}`)}>
                    <For each={underHeading().get(h) ?? []}>{(p) => Row(p, 1, "engine")}</For>
                  </Show>
                </>
              )}
            </For>
          </Show>
          <For each={byEngine() ? processGroups() : []}>
            {(b) => (
              <>
                <button class="tree-head" onClick={() => toggle(b.backend)}>
                  {open().has(b.backend) ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                  <EngineMark backend={b.backend} />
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
