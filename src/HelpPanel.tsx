// Help in the main window (decided 2026-12-28): a ? button beside the process title and F1 open
// a floating panel left of the process panel, with the description and each explained setting.
// The node window has its own (NodeWindow.tsx), beside the node.
import { createSignal, For, onCleanup, onMount } from "solid-js";
import { Portal } from "solid-js/web";
import { CircleHelp } from "lucide-solid";
import { Show } from "./Show";
import type { ProcessDef } from "./api";
import { labelOf } from "./ParamList";

const WIDTH = 330;
const GAP = 12;
const [toggle, setToggle] = createSignal<(() => void) | null>(null);
const [close, setClose] = createSignal<(() => void) | null>(null);

export const helpAvailable = () => toggle() !== null;
export const toggleHelp = () => toggle()?.();

// Registered when the module loads, so it comes before the editors' own Esc handlers. Esc stays
// with a field being edited and with anything open on top.
window.addEventListener(
  "keydown",
  (e) => {
    const shut = close();
    if (e.key !== "Escape" || !shut) return;
    const t = e.target as HTMLElement | null;
    if (t && ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName)) return;
    if (document.querySelector(".modal-veil, .palette, .menu-pop")) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    shut();
  },
  true,
);

/** The ? button and the panel it opens. `params`: the settings on show, by index. */
export default function HelpButton(props: { def: ProcessDef; params: () => number[]; keyLabel: string }) {
  let button!: HTMLButtonElement;
  const [at, setAt] = createSignal<{ x: number; y: number } | null>(null);
  const keepIn = (x: number, y: number) => ({
    x: Math.max(8, Math.min(x, window.innerWidth - WIDTH - 8)),
    y: Math.max(8, Math.min(y, window.innerHeight - 80)),
  });
  const shut = () => {
    setAt(null);
    setClose(null);
  };
  const flip = () => {
    if (at()) return shut();
    const r = (button.closest(".panel") ?? button).getBoundingClientRect();
    setAt(keepIn(r.left - WIDTH - GAP, r.top + 8));
    setClose(() => shut);
  };
  onMount(() => setToggle(() => flip));
  onCleanup(() => {
    // The next panel can mount before this one goes.
    if (toggle() === flip) setToggle(null);
    if (close() === shut) setClose(null);
  });
  function drag(e: MouseEvent) {
    const p = at();
    if (!p || e.button !== 0) return;
    e.preventDefault();
    const move = (ev: MouseEvent) => setAt((g) => g && keepIn(p.x + ev.clientX - e.clientX, p.y + ev.clientY - e.clientY));
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  }
  const explained = () => props.params().filter((i) => props.def.params[i].description);
  const tip = () => (props.keyLabel ? `Help (${props.keyLabel})` : "Help");
  return (
    <>
      <button ref={button} class="icon" aria-label="Help" title={tip()} aria-expanded={!!at()} onClick={flip}>
        <CircleHelp size={16} />
      </button>
      <Show when={at()}>
        {(p) => (
          <Portal>
            <div class="help-panel" role="dialog" aria-label="Help" style={{ left: `${p().x}px`, top: `${p().y}px`, "max-height": `calc(100vh - ${p().y + 8}px)` }}>
              <div class="help-head" onMouseDown={drag}>
                <span>{props.def.title}</span>
                <button class="help-x" aria-label="Close" onMouseDown={(e) => e.stopPropagation()} onClick={shut}>
                  ×
                </button>
              </div>
              <div class="help-body">
                <p class="help-desc">{props.def.description}</p>
                <For each={explained()}>
                  {(i) => (
                    <div class="help-param">
                      <div class="help-name">{labelOf(props.def.params[i])}</div>
                      <div class="help-text">{props.def.params[i].description}</div>
                    </div>
                  )}
                </For>
              </div>
            </div>
          </Portal>
        )}
      </Show>
    </>
  );
}
