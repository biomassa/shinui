// Formant data in the editor (M1′ L, decided 2026-12-10): the picture over the waveform area
// (formants: time × bins heat map over the source's length; snapshot: one envelope line, dB
// up, bins across, unlabelled like tui-wave), and Extract Formants' band-count panel.
import { alpha, C } from "./theme";
import { createEffect, createSignal, on } from "solid-js";
import { Show } from "./Show";
import { X } from "lucide-solid";
import * as api from "./api";
import type { DataInfo, FormantViewData } from "./api";

/** −60 dB and below: nothing; then dark mauve → yellow → red at 0 dB. */
function heat(db: number): [number, number, number, number] {
  const f = Math.max(0, Math.min(1, (db + 60) / 60));
  if (f <= 0) return [0, 0, 0, 0];
  const stops: [number, number[]][] = [
    [0, [0x45, 0x47, 0x5a]],
    [0.5, [0xcb, 0xa6, 0xf7]],
    [0.8, [0xf9, 0xe2, 0xaf]],
    [1, [0xf3, 0x8b, 0xa8]],
  ];
  for (let k = 1; k < stops.length; k++) {
    const [f1, c1] = stops[k];
    const [f0, c0] = stops[k - 1];
    if (f <= f1) {
      const u = (f - f0) / (f1 - f0);
      return [c0[0] + (c1[0] - c0[0]) * u, c0[1] + (c1[1] - c0[1]) * u, c0[2] + (c1[2] - c0[2]) * u, 235];
    }
  }
  return [0xf3, 0x8b, 0xa8, 235];
}

export function FormantPicture(props: {
  row: DataInfo;
  left: number;
  width: number;
  height: number;
  /** Seconds in the source file → pixels. */
  x: (secs: number) => number;
}) {
  const [view, setView] = createSignal<FormantViewData | null>(null);
  createEffect(on(() => [props.row.id, props.row.generation], () => void api.formantView(props.row.id).then(setView).catch(() => setView(null))));
  let canvas!: HTMLCanvasElement;
  createEffect(() => {
    const v = view();
    const w = Math.max(1, Math.floor(props.width));
    const h = Math.max(1, Math.floor(props.height));
    const dpr = window.devicePixelRatio || 1;
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    const ctx = canvas.getContext("2d")!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = alpha(C.base, 0.82);
    ctx.fillRect(0, 0, w, h);
    if (!v || !v.bins) return;
    if (v.windows > 1) {
      // Time across (over the source's length), bins up.
      const x0 = props.x(props.row.startSecs);
      const x1 = props.x(props.row.startSecs + v.lenSecs);
      const cw = Math.max(1, Math.ceil(x1 - x0));
      const img = ctx.createImageData(cw, h);
      for (let px = 0; px < cw; px++) {
        const win = Math.min(v.windows - 1, Math.floor((px / cw) * v.windows));
        for (let py = 0; py < h; py++) {
          const bin = Math.min(v.bins - 1, Math.floor(((h - 1 - py) / h) * v.bins));
          const [r, g, b, a] = heat(v.db[win * v.bins + bin]);
          const o = (py * cw + px) * 4;
          img.data[o] = r;
          img.data[o + 1] = g;
          img.data[o + 2] = b;
          img.data[o + 3] = a;
        }
      }
      const tmp = document.createElement("canvas");
      tmp.width = cw;
      tmp.height = h;
      tmp.getContext("2d")!.putImageData(img, 0, 0);
      ctx.drawImage(tmp, x0, 0);
    } else {
      // One envelope: bins across, dB up (0 at the top, −60 at the bottom).
      const pad = 16;
      const yOf = (db: number) => pad + (Math.min(0, Math.max(-60, db)) / -60) * (h - 2 * pad);
      ctx.font = "10px Inter, \"Noto Sans\", sans-serif";
      ctx.fillStyle = C.subtext0;
      ctx.strokeStyle = alpha(C.surface2, 0.6);
      for (const db of [0, -20, -40, -60]) {
        ctx.beginPath();
        ctx.moveTo(0, yOf(db));
        ctx.lineTo(w, yOf(db));
        ctx.stroke();
        ctx.fillText(`${db} dB`, 4, yOf(db) - 3);
      }
      ctx.strokeStyle = C.mauve;
      ctx.lineWidth = 2;
      ctx.beginPath();
      for (let b = 0; b < v.bins; b++) {
        const px = (b / Math.max(1, v.bins - 1)) * w;
        if (b === 0) ctx.moveTo(px, yOf(v.db[b]));
        else ctx.lineTo(px, yOf(v.db[b]));
      }
      ctx.stroke();
    }
  });
  return (
    <canvas
      ref={canvas}
      class="formant-picture"
      style={{ left: `${props.left}px`, width: `${props.width}px`, height: `${props.height}px` }}
      onMouseDown={(e) => e.stopPropagation()}
    />
  );
}

/** Extract Formants' panel: the band count, then Extract (decided 2026-12-10). */
export function BandsPanel(props: { unit: "pitch" | "frequency"; onExtract: (count: number) => void; onClose: () => void }) {
  const [count, setCount] = createSignal(8);
  const max = () => (props.unit === "pitch" ? 12 : 256);
  const ok = () => Number.isFinite(count()) && count() >= 1 && count() <= max();
  return (
    <aside class="panel">
      <div class="panel-sec">
        <div class="panel-title">
          <h2>{props.unit === "pitch" ? "Extract Formants (Pitch Bands)" : "Extract Formants (Frequency Bands)"}</h2>
          <button class="icon" aria-label="Close" onClick={props.onClose}>
            <X size={16} />
          </button>
        </div>
      </div>
      <div class="panel-sec panel-params">
        <label class="prm">
          <div class="prm-label">
            <span>{props.unit === "pitch" ? "Bands per octave" : "Channels per band"}</span>
          </div>
          <input
            class="prm-text"
            type="number"
            min="1"
            max={max()}
            step="1"
            value={count()}
            onInput={(e) => setCount(Math.round(Number(e.currentTarget.value)))}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Enter" && ok()) props.onExtract(count());
            }}
          />
        </label>
        <Show when={!ok()}>
          <div class="prm-note-line failed">1–{max()}</div>
        </Show>
      </div>
      <div class="panel-sec panel-apply">
        <button class="btn primary" disabled={!ok()} onClick={() => props.onExtract(count())}>
          Extract
        </button>
      </div>
    </aside>
  );
}
