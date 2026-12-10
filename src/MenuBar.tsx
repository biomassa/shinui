// The in-window menu bar (decided 2026-12-07): themed, mouse and keyboard driven.
// Mouse: click a title to open, move across titles while open, click an item or outside.
// Keyboard: Alt+letter or F10 opens, arrows move, Enter runs, Esc closes.
import { createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { Check } from "lucide-solid";
import type { Command, MenuDef, MenuItem } from "./commands";
import { showKey } from "./commands";

interface Row {
  label: string;
  keys?: string;
  run?: () => void;
  enabled: boolean;
  checked?: boolean;
  separator?: boolean;
  heading?: boolean;
  note?: boolean;
  sub?: { label: string; run: () => void }[];
}

export default function MenuBar(props: { menus: MenuDef[]; commands: Record<string, Command> }) {
  const [open, setOpen] = createSignal<number | null>(null);
  const [focus, setFocus] = createSignal(0);
  /** The open submenu (a row index of the open menu) and its focused entry. */
  const [sub, setSub] = createSignal<number | null>(null);
  const [subFocus, setSubFocus] = createSignal(0);
  let bar!: HTMLDivElement;

  const rows = (items: MenuItem[]): Row[] =>
    items.flatMap((item): Row[] => {
      if ("separator" in item) return [{ label: "", enabled: false, separator: true }];
      if ("dynamic" in item) return item.dynamic().map((d) => d.separator ? { label: "", enabled: false, separator: true } : ({ label: d.label, run: d.run, enabled: !d.heading && !d.note, checked: d.checked, heading: d.heading || d.note, note: d.note, sub: d.sub }));
      const c = props.commands[item.command];
      if (!c) return [];
      return [{ label: c.label, keys: c.keys?.[0], run: c.run, enabled: c.enabled ? c.enabled() : true, checked: c.checked?.() }];
    });
  const current = () => {
    const i = open();
    return i === null ? [] : rows(props.menus[i].items);
  };

  function openMenu(i: number) {
    setSub(null);
    setOpen(i);
    setFocus(current().findIndex((r) => !r.separator && r.enabled));
  }
  const close = () => {
    setSub(null);
    setOpen(null);
  };
  function run(r: Row) {
    if (r.sub) {
      // By label: generated rows are new objects each time the list is built.
      setSub(current().findIndex((x) => x.sub && x.label === r.label));
      setSubFocus(0);
      return;
    }
    if (!r.enabled || !r.run) return;
    close();
    r.run();
  }
  function moveFocus(dir: 1 | -1) {
    const list = current();
    if (list.length === 0) return;
    let i = focus();
    for (let n = 0; n < list.length; n++) {
      i = (i + dir + list.length) % list.length;
      if (!list[i].separator && list[i].enabled) break;
    }
    setFocus(i);
  }

  onMount(() => {
    const onKey = (e: KeyboardEvent) => {
      const i = open();
      if (e.altKey && !e.ctrlKey && !e.metaKey && e.key.length === 1) {
        const m = props.menus.findIndex((menu) => menu.mnemonic.toLowerCase() === e.key.toLowerCase());
        if (m >= 0) {
          e.preventDefault();
          e.stopImmediatePropagation();
          openMenu(m);
          return;
        }
      }
      if (e.key === "F10" && i === null) {
        e.preventDefault();
        e.stopImmediatePropagation();
        openMenu(0);
        return;
      }
      if (i === null) return;
      // While a menu is open it takes every key.
      e.preventDefault();
      e.stopImmediatePropagation();
      const n = props.menus.length;
      const s = sub();
      const subRows = s !== null ? (current()[s]?.sub ?? []) : [];
      if (s !== null && subRows.length) {
        if (e.key === "Escape" || e.key === "ArrowLeft") setSub(null);
        else if (e.key === "ArrowDown") setSubFocus((subFocus() + 1) % subRows.length);
        else if (e.key === "ArrowUp") setSubFocus((subFocus() - 1 + subRows.length) % subRows.length);
        else if (e.key === "Enter" || e.key === " ") {
          const r = subRows[subFocus()];
          close();
          r?.run();
        }
        return;
      }
      if (e.key === "Escape") close();
      else if (e.key === "ArrowDown") moveFocus(1);
      else if (e.key === "ArrowUp") moveFocus(-1);
      else if (e.key === "ArrowRight" && current()[focus()]?.sub) run(current()[focus()]);
      else if (e.key === "ArrowRight") openMenu((i + 1) % n);
      else if (e.key === "ArrowLeft") openMenu((i - 1 + n) % n);
      else if (e.key === "Enter" || e.key === " ") {
        const r = current()[focus()];
        if (r) run(r);
      }
    };
    const onDown = (e: MouseEvent) => {
      if (open() !== null && !bar.contains(e.target as Node)) close();
    };
    // Capture phase: the menu sees keys before the editor's own shortcuts.
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("mousedown", onDown, true);
    onCleanup(() => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("mousedown", onDown, true);
    });
  });

  return (
    <div class="menubar" ref={bar} role="menubar">
      <For each={props.menus}>
        {(menu, i) => (
          <div class="menu">
            <button
              class="menu-title"
              classList={{ open: open() === i() }}
              role="menuitem"
              aria-haspopup="true"
              aria-expanded={open() === i()}
              onMouseDown={(e) => {
                e.preventDefault();
                if (open() === i()) close();
                else openMenu(i());
              }}
              onMouseEnter={() => open() !== null && open() !== i() && openMenu(i())}
            >
              {menu.label}
            </button>
            <Show when={open() === i()}>
              <div class="menu-pop" role="menu">
                <For each={current()}>
                  {(r, k) =>
                    r.separator ? (
                      <div class="menu-sep" role="separator" />
                    ) : r.heading ? (
                      <div class="menu-heading" classList={{ note: r.note }}>{r.label}</div>
                    ) : (
                      <div class="menu-row">
                      <button
                        class="menu-item"
                        role="menuitem"
                        classList={{ focus: focus() === k() }}
                        disabled={!r.enabled}
                        onMouseEnter={() => {
                          setFocus(k());
                          if (r.sub) {
                            setSub(k());
                            setSubFocus(0);
                          } else setSub(null);
                        }}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => run(r)}
                      >
                        <span class="menu-check">
                          <Show when={r.checked}>
                            <Check size={14} />
                          </Show>
                        </span>
                        <span class="menu-label">{r.label}</span>
                        <span class="menu-keys">{r.sub ? "▸" : r.keys ? showKey(r.keys) : ""}</span>
                      </button>
                        <Show when={r.sub && sub() === k()}>
                          <div class="menu-pop menu-sub" role="menu">
                            <For each={r.sub}>
                              {(x, j) => (
                                <button
                                  class="menu-item"
                                  role="menuitem"
                                  classList={{ focus: subFocus() === j() }}
                                  onMouseEnter={() => setSubFocus(j())}
                                  onMouseDown={(e) => e.preventDefault()}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    close();
                                    x.run();
                                  }}
                                >
                                  <span class="menu-check" />
                                  <span class="menu-label">{x.label}</span>
                                  <span class="menu-keys" />
                                </button>
                              )}
                            </For>
                          </div>
                        </Show>
                      </div>
                    )
                  }
                </For>
              </div>
            </Show>
          </div>
        )}
      </For>
    </div>
  );
}
