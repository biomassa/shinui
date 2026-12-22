// A right-click menu for a sidebar row (M1′ K): closes on a pick, a click elsewhere or Esc.
import { For, onCleanup, onMount } from "solid-js";
import { Show } from "./Show";
import { Check } from "lucide-solid";

export interface RowMenuItem {
  label: string;
  disabled?: boolean;
  /** Shown at the right, as in the menu bar. */
  keys?: string;
  /** A tick in front, for an on/off item. */
  checked?: boolean;
  /** Destructive: drawn in red. */
  danger?: boolean;
  run: () => void;
}

export default function RowMenu(props: { x: number; y: number; items: RowMenuItem[]; onClose: () => void }) {
  let el!: HTMLDivElement;
  onMount(() => {
    const away = (e: MouseEvent) => {
      if (!el.contains(e.target as Node)) props.onClose();
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        props.onClose();
      }
    };
    // After this event: the right-click that opened the menu must not close it.
    setTimeout(() => window.addEventListener("mousedown", away, true));
    window.addEventListener("keydown", esc, true);
    onCleanup(() => {
      window.removeEventListener("mousedown", away, true);
      window.removeEventListener("keydown", esc, true);
    });
    // Kept inside the window.
    const r = el.getBoundingClientRect();
    if (r.bottom > window.innerHeight) el.style.top = `${Math.max(0, window.innerHeight - r.height - 4)}px`;
    if (r.right > window.innerWidth) el.style.left = `${Math.max(0, window.innerWidth - r.width - 4)}px`;
  });
  return (
    <div ref={el} class="flag-menu menu-pop" style={{ left: `${props.x}px`, top: `${props.y}px` }}>
      <For each={props.items}>
        {(it) => (
          <button
            class="menu-item"
            classList={{ danger: !!it.danger }}
            disabled={it.disabled}
            onClick={() => {
              it.run();
              props.onClose();
            }}
          >
            <span class="menu-check">
              <Show when={it.checked}>
                <Check size={14} />
              </Show>
            </span>
            <span class="menu-label">{it.label}</span>
            <span class="menu-keys">{it.keys ?? ""}</span>
          </button>
        )}
      </For>
    </div>
  );
}
