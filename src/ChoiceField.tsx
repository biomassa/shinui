// shinui's own dropdown (decided 2026-12-08): drawn by the page in the app font, unlike GTK's
// native <select>, whose box and menu use the system font. Long names wrap instead of being cut;
// the open list floats above everything (it's rendered on <body>), wraps long options and scrolls.
// Keys: Enter, Space or ↓ open; ↑/↓ move; Enter picks; Esc closes.
import { createSignal, For, onCleanup } from "solid-js";
import { Show } from "./Show";
import { Portal } from "solid-js/web";

export interface ChoiceOption {
  value: string;
  label: string;
  /** A heading shown above the first option of each group (the panel's presets). */
  group?: string;
}

export default function ChoiceField(props: {
  options: ChoiceOption[];
  value: string;
  onChange: (value: string) => void;
  label?: string;
  disabled?: boolean;
  class?: string;
}) {
  const [open, setOpen] = createSignal<{ left: number; top: number; width: number; up: boolean } | null>(null);
  const [hi, setHi] = createSignal(0);
  let button!: HTMLButtonElement;
  let list: HTMLDivElement | undefined;
  const current = () => props.options.find((o) => o.value === props.value);

  function show() {
    if (props.disabled) return;
    const r = button.getBoundingClientRect();
    const below = window.innerHeight - r.bottom;
    const up = below < 220 && r.top > below;
    setHi(Math.max(0, props.options.findIndex((o) => o.value === props.value)));
    setOpen({ left: r.left, top: up ? r.top : r.bottom, width: Math.max(r.width, 160), up });
    const away = (e: MouseEvent) => {
      if (list?.contains(e.target as Node) || button.contains(e.target as Node)) return;
      close();
    };
    const blur = () => close();
    window.addEventListener("mousedown", away, true);
    window.addEventListener("blur", blur);
    window.addEventListener("wheel", blur, true);
    cleanup = () => {
      window.removeEventListener("mousedown", away, true);
      window.removeEventListener("blur", blur);
      window.removeEventListener("wheel", blur, true);
    };
  }
  let cleanup: (() => void) | null = null;
  function close() {
    cleanup?.();
    cleanup = null;
    setOpen(null);
  }
  onCleanup(close);
  function pick(i: number) {
    const o = props.options[i];
    close();
    if (o && o.value !== props.value) props.onChange(o.value);
    button.focus();
  }

  return (
    <>
      <button
        ref={button}
        type="button"
        class={`choice-field ${props.class ?? ""}`}
        classList={{ open: !!open() }}
        aria-label={props.label}
        aria-haspopup="listbox"
        aria-expanded={!!open()}
        disabled={props.disabled}
        onMouseDown={(e) => {
          e.stopPropagation();
          if (e.button !== 0) return;
          e.preventDefault();
          if (open()) close();
          else show();
        }}
        onKeyDown={(e) => {
          const n = props.options.length;
          if (!open()) {
            if (e.key === "Enter" || e.key === " " || e.key === "ArrowDown") {
              e.preventDefault();
              e.stopPropagation();
              show();
            }
            return;
          }
          e.stopPropagation();
          if (e.key === "Escape") {
            e.preventDefault();
            close();
          } else if (e.key === "ArrowDown") {
            e.preventDefault();
            setHi((h) => Math.min(n - 1, h + 1));
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setHi((h) => Math.max(0, h - 1));
          } else if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            pick(hi());
          }
        }}
      >
        <span class="choice-text">{current()?.label ?? "—"}</span>
        <span class="choice-caret" aria-hidden="true">
          ▾
        </span>
      </button>
      <Show when={open()}>
        {(o) => (
          <Portal>
            <div
              ref={list}
              class="choice-list"
              role="listbox"
              style={{
                left: `${Math.min(o().left, window.innerWidth - o().width - 8)}px`,
                width: `${o().width}px`,
                ...(o().up ? { bottom: `${window.innerHeight - o().top + 2}px` } : { top: `${o().top + 2}px` }),
              }}
              onMouseDown={(e) => e.stopPropagation()}
            >
              <For each={props.options}>
                {(opt, i) => (
                  <>
                  <Show when={opt.group && opt.group !== props.options[i() - 1]?.group}>
                    <div class="choice-group">{opt.group}</div>
                  </Show>
                  <div
                    role="option"
                    aria-selected={opt.value === props.value}
                    class="choice-option"
                    classList={{ hi: hi() === i(), on: opt.value === props.value }}
                    ref={(el) => hi() === i() && setTimeout(() => el.scrollIntoView({ block: "nearest" }))}
                    onMouseEnter={() => setHi(i())}
                    onClick={() => pick(i())}
                  >
                    {opt.label}
                  </div>
                  </>
                )}
              </For>
            </div>
          </Portal>
        )}
      </Show>
    </>
  );
}
