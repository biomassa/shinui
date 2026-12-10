// Time formatting for the status bar (h:mm:ss.mmm) and the time ruler.

export function hms(frames: number, rate: number): string {
  const totalMs = Math.round((frames / rate) * 1000);
  const ms = totalMs % 1000;
  const totalS = Math.floor(totalMs / 1000);
  const s = totalS % 60;
  const m = Math.floor(totalS / 60) % 60;
  const h = Math.floor(totalS / 3600);
  return `${h}:${pad(m, 2)}:${pad(s, 2)}.${pad(ms, 3)}`;
}

/** Ruler label: m:ss with as many decimals as the tick step needs. */
export function rulerLabel(seconds: number, step: number): string {
  const decimals = step >= 1 ? 0 : Math.min(6, Math.ceil(-Math.log10(step) - 1e-9));
  const m = Math.floor(seconds / 60);
  const rest = seconds - m * 60;
  const width = decimals > 0 ? 3 + decimals : 2;
  return `${m}:${rest.toFixed(decimals).padStart(width, "0")}`;
}

/** A 1/2/5 × 10^n step at least `min` long. */
export function niceStep(min: number): number {
  const p = Math.pow(10, Math.floor(Math.log10(min)));
  for (const k of [1, 2, 5, 10]) if (k * p >= min) return k * p;
  return 10 * p;
}

function pad(n: number, w: number): string {
  return String(n).padStart(w, "0");
}

/** A length for the Files sidebar: m:ss, or h:mm:ss from an hour up. */
export function duration(frames: number, rate: number): string {
  const total = Math.round(frames / rate);
  const s = total % 60;
  const m = Math.floor(total / 60) % 60;
  const h = Math.floor(total / 3600);
  return h > 0 ? `${h}:${pad(m, 2)}:${pad(s, 2)}` : `${m}:${pad(s, 2)}`;
}

/** 44100 → "44.1 kHz", 48000 → "48 kHz" (file rows). */
export function khz(rate: number): string {
  return `${+(rate / 1000).toFixed(1)} kHz`;
}
