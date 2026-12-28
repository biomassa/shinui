// The in-window menu bar (decided 2026-12-07): themed, mouse and keyboard driven.
// Mouse: click a title to open, move across titles while open, click an item or outside.
// Keyboard: Alt+letter or F10 opens, arrows move, Enter runs, Esc closes.
import { createSignal, For, onCleanup, onMount } from "solid-js";
import { Show } from "./Show";
import { Check } from "lucide-solid";
import type { Command, MenuDef, MenuItem, SubItem } from "./commands";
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
  sub?: SubItem[];
  subCancel?: () => void;
}

export default function MenuBar(props: { menus: MenuDef[]; commands: Record<string, Command>; onOpen?: () => void }) {
  const [open, setOpen] = createSignal<number | null>(null);
  const [focus, setFocus] = createSignal(0);
  /** The open submenu (a row index of the open menu) and its focused entry. */
  const [sub, setSub] = createSignal<number | null>(null);
  const [subFocus, setSubFocus] = createSignal(0);
  let bar!: HTMLDivElement;

  const rows = (items: MenuItem[]): Row[] =>
    items.flatMap((item): Row[] => {
      if ("separator" in item) return [{ label: "", enabled: false, separator: true }];
      if ("dynamic" in item) return item.dynamic().map((d) => d.separator ? { label: "", enabled: false, separator: true } : ({ label: d.label, run: d.run, enabled: !d.heading && !d.note && !d.disabled, checked: d.checked, heading: d.heading || d.note, note: d.note, sub: d.sub, subCancel: d.subCancel }));
      const c = props.commands[item.command];
      if (!c) return [];
      return [{ label: c.label, keys: c.keys?.[0], run: c.run, enabled: c.enabled ? c.enabled() : true, checked: c.checked?.() }];
    });
  const current = () => {
    const i = open();
    return i === null ? [] : rows(props.menus[i].items);
  };

  function openMenu(i: number) {
    props.onOpen?.();
    setSub(null);
    setOpen(i);
    setFocus(current().findIndex((r) => !r.separator && r.enabled));
  }
  /** The cancel of a submenu whose entry is being previewed (a theme on hover). */
  let previewed: (() => void) | null = null;
  const endPreview = () => {
    const c = previewed;
    previewed = null;
    c?.();
  };
  /** Focuses a submenu entry; one with a preview shows it. */
  function focusSub(row: Row | undefined, j: number) {
    setSubFocus(j);
    const x = row?.sub?.[j];
    if (x?.preview) {
      previewed = row?.subCancel ?? null;
      x.preview();
    }
  }
  /** Runs a submenu entry: the menu closes without going back from its preview. */
  function runSub(x: SubItem) {
    previewed = null;
    close();
    x.run();
  }
  const close = () => {
    endPreview();
    setSub(null);
    setOpen(null);
  };
  function run(r: Row) {
    if (!r.enabled) return;
    if (r.sub) {
      // By label: generated rows are new objects each time the list is built.
      setSub(current().findIndex((x) => x.sub && x.label === r.label));
      setSubFocus(Math.max(0, r.sub.findIndex((x) => x.checked)));
      return;
    }
    if (!r.run) return;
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
        if (e.key === "Escape" || e.key === "ArrowLeft") {
          endPreview();
          setSub(null);
        } else if (e.key === "ArrowDown") focusSub(current()[s], (subFocus() + 1) % subRows.length);
        else if (e.key === "ArrowUp") focusSub(current()[s], (subFocus() - 1 + subRows.length) % subRows.length);
        else if (e.key === "Enter" || e.key === " ") {
          const r = subRows[subFocus()];
          if (r) runSub(r);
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
                          if (r.sub && r.enabled) {
                            if (sub() !== k()) {
                              endPreview();
                              setSub(k());
                              setSubFocus(Math.max(0, r.sub.findIndex((x) => x.checked)));
                            }
                          } else {
                            endPreview();
                            setSub(null);
                          }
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
                                  title={x.title}
                                  onMouseEnter={() => focusSub(r, j())}
                                  onMouseDown={(e) => e.preventDefault()}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    runSub(x);
                                  }}
                                >
                                  <span class="menu-check">
                                    <Show when={x.checked}>
                                      <Check size={14} />
                                    </Show>
                                  </span>
                                  <span class="menu-label">{x.label}</span>
                                  <span class="menu-keys" classList={{ "menu-detail": !!x.detail }}>{x.detail}</span>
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
