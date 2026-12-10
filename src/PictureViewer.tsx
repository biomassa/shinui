// A Praat picture, large over the waveform area (decided 2026-12-07): fitted at first, the
// wheel zooms around the pointer, drag pans, Esc or the close button closes it.
import { createSignal, onCleanup, onMount, Show } from "solid-js";
import { X } from "lucide-solid";
import { message, open } from "@tauri-apps/plugin-dialog";
import * as api from "./api";

/** A paginated score's pages in the result cache (decided 2026-12-10). */
export interface PicturePages {
  key: string;
  count: number;
  /** The file's name without extension, for Export all…'s file names. */
  stem: string;
}

export default function PictureViewer(props: { url: string; title: string; pages?: PicturePages; onClose: () => void }) {
  const [zoom, setZoom] = createSignal(1);
  // The page browser: Previous / Next, "Page n of N", Export all….
  const [page, setPage] = createSignal(0);
  const [pageUrl, setPageUrl] = createSignal<string | null>(null);
  const shownUrl = () => pageUrl() ?? props.url;
  async function goTo(i: number) {
    const p = props.pages;
    if (!p || i < 0 || i >= p.count) return;
    const bytes = await api.resultPage(p.key, i);
    const old = pageUrl();
    setPageUrl(URL.createObjectURL(new Blob([bytes], { type: "image/png" })));
    if (old) URL.revokeObjectURL(old);
    setPage(i);
    setZoom(1);
    setPan([0, 0]);
  }
  onCleanup(() => {
    const u = pageUrl();
    if (u) URL.revokeObjectURL(u);
  });
  async function exportAll() {
    const p = props.pages;
    if (!p) return;
    const folder = await open({ directory: true });
    if (typeof folder !== "string") return;
    try {
      await api.exportPages(p.key, folder, p.stem);
    } catch (e) {
      await message(String(e), { title: "Export all", kind: "error" });
    }
  }
  const [pan, setPan] = createSignal<[number, number]>([0, 0]);
  let box!: HTMLDivElement;

  onMount(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        props.onClose();
      } else if (e.key === " ") {
        e.stopImmediatePropagation();
      }
    };
    window.addEventListener("keydown", key, true);
    onCleanup(() => window.removeEventListener("keydown", key, true));
  });

  function onWheel(e: WheelEvent) {
    e.preventDefault();
    e.stopPropagation();
    const r = box.getBoundingClientRect();
    // Zoom around the pointer: the point under it stays put.
    const px = e.clientX - r.left - r.width / 2;
    const py = e.clientY - r.top - r.height / 2;
    const z0 = zoom();
    const z1 = Math.min(16, Math.max(1, z0 * Math.pow(1.0015, -e.deltaY)));
    const [x, y] = pan();
    const k = z1 / z0;
    setZoom(z1);
    setPan(z1 === 1 ? [0, 0] : [px - (px - x) * k, py - (py - y) * k]);
  }

  function onDown(e: MouseEvent) {
    if (e.button !== 0) return;
    e.stopPropagation();
    const [x0, y0] = pan();
    const sx = e.clientX, sy = e.clientY;
    const move = (ev: MouseEvent) => setPan([x0 + ev.clientX - sx, y0 + ev.clientY - sy]);
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  }

  return (
    <div class="auto-editor picture-viewer" onMouseDown={onDown} onWheel={onWheel}>
      <div class="auto-bar" onMouseDown={(e) => e.stopPropagation()}>
        <b>{props.title}</b>
        <Show when={props.pages}>
          {(p) => (
            <>
              <button class="btn" disabled={page() === 0} onClick={() => void goTo(page() - 1)}>
                Previous
              </button>
              <span class="page-of">
                Page {page() + 1} of {p().count}
              </span>
              <button class="btn" disabled={page() >= p().count - 1} onClick={() => void goTo(page() + 1)}>
                Next
              </button>
              <button class="btn" onClick={() => void exportAll()}>
                Export all…
              </button>
            </>
          )}
        </Show>
        <span class="auto-spacer" />
        <button class="icon" aria-label="Close" onClick={props.onClose}>
          <X size={16} />
        </button>
      </div>
      <div class="picture-box" ref={box}>
        <img
          src={shownUrl()}
          alt={props.title}
          draggable={false}
          style={{ transform: `translate(${pan()[0]}px, ${pan()[1]}px) scale(${zoom()})`, cursor: zoom() > 1 ? "grab" : "default" }}
        />
      </div>
    </div>
  );
}
