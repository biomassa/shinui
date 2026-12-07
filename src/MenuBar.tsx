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
}

export default function MenuBar(props: { menus: MenuDef[]; commands: Record<string, Command> }) {
  const [open, setOpen] = createSignal<number | null>(null);
  const [focus, setFocus] = createSignal(0);
  let bar!: HTMLDivElement;

  const rows = (items: MenuItem[]): Row[] =>
    items.flatMap((item): Row[] => {
      if ("separator" in item) return [{ label: "", enabled: false, separator: true }];
      if ("dynamic" in item) return item.dynamic().map((d) => ({ label: d.label, run: d.run, enabled: true, checked: d.checked }));
      const c = props.commands[item.command];
      if (!c) return [];
      return [{ label: c.label, keys: c.keys?.[0], run: c.run, enabled: c.enabled ? c.enabled() : true, checked: c.checked?.() }];
    });
  const current = () => {
    const i = open();
    return i === null ? [] : rows(props.menus[i].items);
  };

  function openMenu(i: number) {
    setOpen(i);
    setFocus(current().findIndex((r) => !r.separator && r.enabled));
  }
  const close = () => setOpen(null);
  function run(r: Row) {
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
      if (e.key === "Escape") close();
      else if (e.key === "ArrowDown") moveFocus(1);
      else if (e.key === "ArrowUp") moveFocus(-1);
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
                    ) : (
                      <button
                        class="menu-item"
                        role="menuitem"
                        classList={{ focus: focus() === k() }}
                        disabled={!r.enabled}
                        onMouseEnter={() => setFocus(k())}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => run(r)}
                      >
                        <span class="menu-check">
                          <Show when={r.checked}>
                            <Check size={14} />
                          </Show>
                        </span>
                        <span class="menu-label">{r.label}</span>
                        <span class="menu-keys">{r.keys ? showKey(r.keys) : ""}</span>
                      </button>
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
