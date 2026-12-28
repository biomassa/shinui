// Ctrl+K quick search (decided 2026-12-07): type, arrows, Enter opens the process.
import { createMemo, createSignal, For, onMount } from "solid-js";
import EngineMark from "./EngineMark";
import { search } from "./processes";

export default function Palette(props: { onPick: (key: string) => void; onClose: () => void }) {
  const [query, setQuery] = createSignal("");
  const [focus, setFocus] = createSignal(0);
  const results = createMemo(() => search(query(), 12));
  let input!: HTMLInputElement;
  onMount(() => input.focus());
  const pick = (i: number) => {
    const p = results()[i];
    if (p) {
      props.onClose();
      props.onPick(p.key);
    }
  };
  return (
    <div class="overlay-backdrop palette-backdrop" onMouseDown={props.onClose}>
      <div class="palette" role="dialog" aria-label="Search processes" onMouseDown={(e) => e.stopPropagation()}>
        <input
          ref={input}
          type="search"
          aria-label="Search processes"
          placeholder="Search processes"
          value={query()}
          onInput={(e) => {
            setQuery(e.currentTarget.value);
            setFocus(0);
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape") props.onClose();
            else if (e.key === "ArrowDown") {
              e.preventDefault();
              setFocus((f) => Math.min(results().length - 1, f + 1));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setFocus((f) => Math.max(0, f - 1));
            } else if (e.key === "Enter") pick(focus());
          }}
        />
        <For each={results()}>
          {(p, i) => (
            <button class="palette-row" classList={{ focus: focus() === i() }} onMouseEnter={() => setFocus(i())} onClick={() => pick(i())}>
              <span>{p.title}</span>
              <span class="proc-badge">
                <EngineMark backend={p.backend} />
                {p.group ? ` · ${p.group}` : ""}
              </span>
            </button>
          )}
        </For>
      </div>
    </div>
  );
}
