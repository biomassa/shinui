// A Praat picture, large over the waveform area (decided 2026-12-07): fitted at first, the
// wheel zooms around the pointer, drag pans, Esc or the close button closes it.
import { createSignal, onCleanup, onMount } from "solid-js";
import { X } from "lucide-solid";

export default function PictureViewer(props: { url: string; title: string; onClose: () => void }) {
  const [zoom, setZoom] = createSignal(1);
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
        <span class="auto-spacer" />
        <button class="icon" aria-label="Close" onClick={props.onClose}>
          <X size={16} />
        </button>
      </div>
      <div class="picture-box" ref={box}>
        <img
          src={props.url}
          alt={props.title}
          draggable={false}
          style={{ transform: `translate(${pan()[0]}px, ${pan()[1]}px) scale(${zoom()})`, cursor: zoom() > 1 ? "grab" : "default" }}
        />
      </div>
    </div>
  );
}
