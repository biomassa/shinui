// UPIC Draw Synthesis's arcs (M2′, decided 2026-12-08), drawn on the drawing's own time axis
// (Duration_s), over the waveform area. One overlay: the pitch canvas with every arc (the current
// one bold, with an approximate mass band), the current arc's dB envelope below it, its waveform
// cycle beside. Bar: "Arcs", a chip per arc ("1 · Mass": click selects; a click on the selected
// chip opens a menu: Line / Mass / Stochastic Mass, then "Remove arc"), "+ arc" (the lowest free
// number; up to 6), Cancel, Done. Click adds a point, drag moves it, double-click or Delete
// removes it. Removing an arc leaves the others' numbers alone (their voices are seeded by them).
import { createSignal, For, Index, onCleanup, onMount } from "solid-js";
import { Show } from "./Show";

export interface Arc {
  pitch: [number, number][];
  waveform: [number, number][];
  envelope: [number, number][];
  /** 0 Line, 1 Mass, 2 Stochastic Mass. */
  realization: number;
}

export interface ArcsSpec {
  title: string;
  /** Seconds (Duration_s). */
  duration: number;
  low: number;
  high: number;
  /** For the mass band: ± cents, the glissando dispersion (0..1) and the voices per arc. */
  spread: number;
  dispersion: number;
  voices: number;
  /** A new arc's realization (the panel's Realization). */
  defaultRealization: number;
  /** Six slots; an arc is shown when it has pitch points or was just added. */
  arcs: Arc[];
  /** Render: applies the arcs and renders the preview, keeping the editor open. */
  render?: (arcs: Arc[]) => void;
  /** Play arc (decided 2026-12-08): renders arc `k` alone, under its own number, and plays
   * it; the panel's settings and preview are left as they are. Resolves when it plays. */
  playArc?: (arcs: Arc[], k: number) => Promise<void>;
}

const REALIZATIONS = ["Line", "Mass", "Stochastic Mass"];
/** The script's arc colours, exact (decided 2026-12-08). */
const COLOURS: [number, number, number][] = [
  [0.2, 0.48, 0.75],
  [0.85, 0.38, 0.18],
  [0.25, 0.55, 0.45],
  [0.55, 0.35, 0.65],
  [0.7, 0.55, 0.1],
  [0.4, 0.4, 0.45],
];
const rgb = ([r, g, b]: [number, number, number]) => `rgb(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)})`;
const light = ([r, g, b]: [number, number, number]) => rgb([r + 0.55 * (1 - r), g + 0.55 * (1 - g), b + 0.55 * (1 - b)]);
const WAVE_DEFAULT: [number, number][] = [
  [0, 0],
  [0.25, 0.8],
  [0.75, -0.8],
];
const ENV_LO = -60;
const ENV_HI = 12;
const ENV_OFF = -120;
const ENV_OFF_BAND = 3;

type Region = "pitch" | "envelope" | "waveform";

export default function ArcsEditor(props: {
  spec: ArcsSpec;
  width: number;
  height: number;
  onDone: (arcs: Arc[]) => void;
  onCancel: () => void;
}) {
  const s = props.spec;
  /** Play arc's render is running. */
  const [playingArc, setPlayingArc] = createSignal(false);
  const copy = (a: Arc): Arc => ({
    pitch: a.pitch.map(([t, v]) => [t, v] as [number, number]),
    waveform: a.waveform.map(([t, v]) => [t, v] as [number, number]),
    envelope: a.envelope.map(([t, v]) => [t, v] as [number, number]),
    realization: a.realization,
  });
  const [arcs, setArcs] = createSignal<Arc[]>(s.arcs.map(copy));
  const [shown, setShown] = createSignal<Set<number>>(new Set(s.arcs.map((a, k) => (a.pitch.length ? k : -1)).filter((k) => k >= 0)));
  const [cur, setCur] = createSignal(Math.max(0, s.arcs.findIndex((a) => a.pitch.length)));
  const [menu, setMenu] = createSignal(false);
  const [sel, setSel] = createSignal<[Region, number] | null>(null);
  if (shown().size === 0) setShown(new Set([0]));

  // ---- layout
  const top = 34;
  const L = 60;
  const waveW = () => Math.min(260, props.width * 0.28);
  const R = () => props.width - waveW() - 40;
  const pTop = top + 12;
  const pBot = () => top + (props.height - top) * 0.66;
  const eTop = () => pBot() + 22;
  const eBot = () => props.height - 26;
  const wL = () => R() + 24;
  const wR = () => props.width - 16;

  // ---- axes
  const lfLo = Math.log2(s.low);
  const lfHi = Math.log2(s.high);
  const tx = (t: number) => L + (t / s.duration) * (R() - L);
  const xt = (x: number) => Math.min(s.duration, Math.max(0, ((x - L) / Math.max(1, R() - L)) * s.duration));
  const fy = (f: number) => pBot() - ((Math.log2(Math.max(1e-6, f)) - lfLo) / (lfHi - lfLo)) * (pBot() - pTop);
  const yf = (y: number) => {
    const u = Math.min(1, Math.max(0, (pBot() - y) / (pBot() - pTop)));
    return +Math.pow(2, lfLo + u * (lfHi - lfLo)).toPrecision(5);
  };
  const ey = (db: number) => eBot() - ((Math.max(ENV_LO, db) - ENV_LO) / (ENV_HI - ENV_LO)) * (eBot() - eTop());
  const ye = (y: number) => {
    const db = ENV_LO + Math.min(1, Math.max(0, (eBot() - y) / (eBot() - eTop()))) * (ENV_HI - ENV_LO);
    return db < ENV_LO + ENV_OFF_BAND ? ENV_OFF : +db.toFixed(1);
  };
  const wx = (p: number) => wL() + p * (wR() - wL());
  const xw = (x: number) => Math.min(0.999, Math.max(0, (x - wL()) / Math.max(1, wR() - wL())));
  const wy = (a: number) => eBot() - ((a + 1) / 2) * (eBot() - pTop);
  const yw = (y: number) => +(-1 + 2 * Math.min(1, Math.max(0, (eBot() - y) / (eBot() - pTop)))).toFixed(3);

  const regionAt = (x: number, y: number): Region | null => {
    if (x >= L && x <= R() && y >= pTop && y <= pBot()) return "pitch";
    if (x >= L && x <= R() && y >= eTop() && y <= eBot()) return "envelope";
    if (x >= wL() && x <= wR() && y >= pTop && y <= eBot()) return "waveform";
    return null;
  };
  const toXY = (r: Region, [a, b]: [number, number]): [number, number] =>
    r === "pitch" ? [tx(a), fy(b)] : r === "envelope" ? [tx(a), ey(b)] : [wx(a), wy(b)];
  const fromXY = (r: Region, x: number, y: number): [number, number] =>
    r === "pitch" ? [xt(x), yf(y)] : r === "envelope" ? [xt(x), ye(y)] : [xw(x), yw(y)];
  const xMax = (r: Region) => (r === "waveform" ? 0.999 : s.duration);
  const minPoints = (r: Region) => (r === "waveform" ? 2 : 0);

  const points = (r: Region, k = cur()) => arcs()[k][r];
  const setPoints = (r: Region, pts: [number, number][], k = cur()) =>
    setArcs((all) => all.map((a, j) => (j === k ? { ...a, [r]: pts } : a)));

  let svg!: SVGSVGElement;
  const local = (e: MouseEvent) => {
    const rect = svg.getBoundingClientRect();
    return [e.clientX - rect.left, e.clientY - rect.top] as const;
  };

  function onDown(e: MouseEvent) {
    if (e.button !== 0) return;
    setMenu(false);
    const [x, y] = local(e);
    const r = regionAt(x, y);
    if (!r) return;
    let pts = points(r);
    let i = pts.findIndex((p) => {
      const [px, py] = toXY(r, p);
      return Math.hypot(px - x, py - y) <= 8;
    });
    if (i < 0) {
      const [t, v] = fromXY(r, x, y);
      if (pts.some(([u]) => Math.abs(u - t) < 1e-3)) return;
      i = pts.findIndex(([u]) => u > t);
      if (i < 0) i = pts.length;
      pts = [...pts];
      pts.splice(i, 0, [t, v]);
      setPoints(r, pts);
    }
    setSel([r, i]);
    const idx = i;
    const move = (ev: MouseEvent) => {
      const [mx, my] = local(ev);
      const list = points(r);
      const lo = idx > 0 ? list[idx - 1][0] + 1e-3 : 0;
      const hi = idx < list.length - 1 ? list[idx + 1][0] - 1e-3 : xMax(r);
      const [t, v] = fromXY(r, mx, my);
      setPoints(r, list.map((p, j) => (j === idx ? [Math.min(hi, Math.max(lo, t)), v] : p)));
    };
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  }

  function remove(r: Region, i: number) {
    const pts = points(r);
    if (pts.length <= minPoints(r)) return;
    setPoints(r, pts.filter((_, j) => j !== i));
    setSel(null);
  }

  function addArc() {
    const free = [0, 1, 2, 3, 4, 5].find((k) => !shown().has(k));
    if (free === undefined) return;
    setArcs((all) => all.map((a, j) => (j === free ? { pitch: [], waveform: WAVE_DEFAULT.map(([t, v]) => [t, v] as [number, number]), envelope: [], realization: s.defaultRealization } : a)));
    setShown(new Set([...shown(), free]));
    setCur(free);
    setMenu(false);
  }

  function removeArc(k: number) {
    setArcs((all) => all.map((a, j) => (j === k ? { pitch: [], waveform: WAVE_DEFAULT.map(([t, v]) => [t, v] as [number, number]), envelope: [], realization: s.defaultRealization } : a)));
    const next = new Set(shown());
    next.delete(k);
    setShown(next);
    setCur([...next].sort()[0] ?? 0);
    setMenu(false);
  }

  onMount(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (menu()) setMenu(false);
        else props.onCancel();
      } else if (e.key === "Enter") {
        e.preventDefault();
        e.stopImmediatePropagation();
        props.onDone(arcs());
      } else if (e.key === "Delete" || e.key === "Backspace") {
        const at = sel();
        if (at) {
          e.preventDefault();
          e.stopImmediatePropagation();
          remove(at[0], at[1]);
        }
      } else if (e.key === " ") {
        e.stopImmediatePropagation();
      }
    };
    window.addEventListener("keydown", key, true);
    onCleanup(() => window.removeEventListener("keydown", key, true));
  });

  // ---- drawing helpers
  const line = (r: Region, pts: [number, number][]) => pts.map((p) => toXY(r, p).join(",")).join(" ");
  /** The approximate mass band around an arc: ± spread, widening by the glissando dispersion. */
  const band = (k: number) => {
    const a = arcs()[k];
    if (a.realization === 0 || s.voices <= 1 || a.pitch.length === 0) return "";
    const L0 = Math.log2(a.pitch[0][1]);
    const half = (f: number) => s.dispersion * Math.abs(Math.log2(f) - L0) + s.spread / 1200;
    const upper = a.pitch.map(([t, f]) => `${tx(t)},${fy(Math.pow(2, Math.log2(f) + half(f)))}`);
    const lower = a.pitch.map(([t, f]) => `${tx(t)},${fy(Math.pow(2, Math.log2(f) - half(f)))}`).reverse();
    return [...upper, ...lower].join(" ");
  };
  const octaves = () => {
    const out: number[] = [];
    for (let f = s.low; f <= s.high * 1.0001; f *= 2) out.push(f);
    return out;
  };
  const timeTicks = () => {
    const raw = s.duration / 8;
    const p = Math.pow(10, Math.floor(Math.log10(raw)));
    const step = [1, 2, 5, 10].map((m) => m * p).find((m) => m >= raw) ?? raw;
    const out: number[] = [];
    for (let t = 0; t <= s.duration + 1e-9; t += step) out.push(+t.toFixed(6));
    return out;
  };
  const fmtHz = (f: number) => (f >= 1000 ? `${+(f / 1000).toFixed(2)} kHz` : `${Math.round(f)} Hz`);
  const sorted = () => [...shown()].sort((a, b) => a - b);
  const colour = (k: number) => rgb(COLOURS[k]);

  return (
    <div class="auto-editor arcs-editor" onMouseDown={(e) => e.stopPropagation()} onWheel={(e) => e.stopPropagation()}>
      <div class="auto-bar">
        <b>{s.title}</b>
        <For each={sorted()}>
          {(k) => (
            <span class="arc-chip-wrap">
              <button
                class="arc-chip"
                classList={{ on: cur() === k }}
                style={{ "border-color": cur() === k ? colour(k) : undefined }}
                onClick={() => {
                  if (cur() === k) setMenu(!menu());
                  else {
                    setCur(k);
                    setMenu(false);
                    setSel(null);
                  }
                }}
              >
                <span class="arc-dot" style={{ background: colour(k) }} />
                {`${k + 1} · ${REALIZATIONS[arcs()[k].realization]}`}
              </button>
              <Show when={menu() && cur() === k}>
                <div class="arc-menu" role="menu">
                  <For each={REALIZATIONS}>
                    {(name, r) => (
                      <button
                        role="menuitemradio"
                        aria-checked={arcs()[k].realization === r()}
                        onClick={() => {
                          setArcs((all) => all.map((a, j) => (j === k ? { ...a, realization: r() } : a)));
                          setMenu(false);
                        }}
                      >
                        <span class="arc-tick">{arcs()[k].realization === r() ? "✓" : ""}</span>
                        {name}
                      </button>
                    )}
                  </For>
                  <div class="arc-menu-sep" />
                  <button role="menuitem" onClick={() => removeArc(k)}>
                    <span class="arc-tick" />
                    Remove arc
                  </button>
                </div>
              </Show>
            </span>
          )}
        </For>
        <Show when={shown().size < 6}>
          <button class="add-row" onClick={addArc}>
            + arc
          </button>
        </Show>
        <Show when={s.playArc}>
          <button
            class="btn"
            disabled={playingArc()}
            onClick={() => {
              setPlayingArc(true);
              void s.playArc!(arcs(), cur()).finally(() => setPlayingArc(false));
            }}
          >
            Play arc
          </button>
        </Show>
        <span class="auto-spacer" />
        <button class="btn" onClick={props.onCancel}>
          Cancel
        </button>
        <Show when={s.render}>
          <button class="btn" onClick={() => s.render?.(arcs())}>
            Render
          </button>
        </Show>
        <button class="btn primary-small" onClick={() => props.onDone(arcs())}>
          Close
        </button>
      </div>
      <svg
        ref={svg}
        class="auto-svg"
        width={props.width}
        height={props.height}
        onMouseDown={onDown}
        onDblClick={(e) => {
          const [x, y] = local(e);
          const r = regionAt(x, y);
          if (!r) return;
          const i = points(r).findIndex((p) => {
            const [px, py] = toXY(r, p);
            return Math.hypot(px - x, py - y) <= 8;
          });
          if (i >= 0) remove(r, i);
        }}
      >
        <rect x="0" y={top} width={props.width} height={props.height - top} class="auto-own-bg" />
        {/* Pitch canvas */}
        <rect x={L} y={pTop} width={R() - L} height={pBot() - pTop} class="lane-bg" />
        <For each={octaves()}>
          {(f) => (
            <>
              <line x1={L} x2={R()} y1={fy(f)} y2={fy(f)} class="auto-grid" />
              <text x={L - 6} y={fy(f) + 4} class="auto-scale" text-anchor="end">{fmtHz(f)}</text>
            </>
          )}
        </For>
        <For each={timeTicks()}>
          {(t) => (
            <>
              <line x1={tx(t)} x2={tx(t)} y1={pTop} y2={eBot()} class="auto-grid" />
              <text x={tx(t)} y={props.height - 10} class="auto-scale" text-anchor="middle">{`${+t.toFixed(2)} s`}</text>
            </>
          )}
        </For>
        <Show when={band(cur())}>
          <polygon points={band(cur())} fill={light(COLOURS[cur()])} opacity="0.35" />
        </Show>
        <For each={sorted()}>
          {(k) => (
            <Show when={arcs()[k].pitch.length}>
              <polyline points={line("pitch", arcs()[k].pitch)} fill="none" stroke={colour(k)} stroke-width={k === cur() ? 3 : 1.5} opacity={k === cur() ? 1 : 0.7} />
            </Show>
          )}
        </For>
        <Index each={arcs()[cur()].pitch}>
          {(p, i) => {
            const on = () => sel()?.[0] === "pitch" && sel()?.[1] === i;
            return <circle cx={tx(p()[0])} cy={fy(p()[1])} r={on() ? 6 : 5} fill={on() ? colour(cur()) : "var(--base)"} stroke={colour(cur())} stroke-width="2" />;
          }}
        </Index>
        {/* Envelope lane of the current arc */}
        <rect x={L} y={eTop()} width={R() - L} height={eBot() - eTop()} class="lane-bg" />
        <rect x={L} y={ey(ENV_LO + ENV_OFF_BAND)} width={R() - L} height={eBot() - ey(ENV_LO + ENV_OFF_BAND)} class="arc-off-band" />
        <line x1={L} x2={R()} y1={ey(0)} y2={ey(0)} class="lane-zero" />
        <text x={L + 6} y={eTop() + 13} class="lane-label">{`Envelope (dB), arc ${cur() + 1}`}</text>
        <text x={R() - 4} y={eBot() - 3} class="auto-scale" text-anchor="end">off</text>
        <Show
          when={arcs()[cur()].envelope.length}
          fallback={<line x1={L} x2={R()} y1={ey(0)} y2={ey(0)} class="lane-hold" stroke={colour(cur())} />}
        >
          <polyline points={line("envelope", arcs()[cur()].envelope)} fill="none" stroke={colour(cur())} stroke-width="2" />
          <Index each={arcs()[cur()].envelope}>
            {(p, i) => {
              const on = () => sel()?.[0] === "envelope" && sel()?.[1] === i;
              return <circle cx={tx(p()[0])} cy={ey(p()[1])} r={on() ? 6 : 5} fill={on() ? colour(cur()) : "var(--base)"} stroke={colour(cur())} stroke-width="2" />;
            }}
          </Index>
        </Show>
        {/* Waveform cycle of the current arc (periodic: the last point joins the first) */}
        <rect x={wL()} y={pTop} width={wR() - wL()} height={eBot() - pTop} class="lane-bg" />
        <line x1={wL()} x2={wR()} y1={wy(0)} y2={wy(0)} class="lane-zero" />
        <text x={wL() + 6} y={pTop + 13} class="lane-label">{`Waveform, one cycle, arc ${cur() + 1}`}</text>
        <Show when={arcs()[cur()].waveform.length}>
          <polyline
            points={`${line("waveform", arcs()[cur()].waveform)} ${wx(1)},${wy(arcs()[cur()].waveform[0][1])}`}
            fill="none"
            stroke={colour(cur())}
            stroke-width="2"
          />
          <Index each={arcs()[cur()].waveform}>
            {(p, i) => {
              const on = () => sel()?.[0] === "waveform" && sel()?.[1] === i;
              return <circle cx={wx(p()[0])} cy={wy(p()[1])} r={on() ? 6 : 5} fill={on() ? colour(cur()) : "var(--base)"} stroke={colour(cur())} stroke-width="2" />;
            }}
          </Index>
        </Show>
      </svg>
    </div>
  );
}

/** The panel's thumbnail: every arc's pitch line, in its colour, over the drawing's time and range. */
export function ArcsThumb(props: { arcs: Arc[]; duration: number; low: number; high: number; onClick: () => void }) {
  const W = 300, H = 44;
  const y = (f: number) => H - 4 - ((Math.log2(Math.max(1e-6, f)) - Math.log2(props.low)) / (Math.log2(props.high) - Math.log2(props.low))) * (H - 8);
  return (
    <button class="curve-thumb" aria-label="Edit drawing" onClick={props.onClick}>
      <svg width="100%" height={H} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
        <For each={props.arcs}>
          {(a, k) => (
            <Show when={a.pitch.length}>
              <polyline
                points={a.pitch.map(([t, f]) => `${(t / props.duration) * W},${y(f)}`).join(" ")}
                fill="none"
                stroke={rgb(COLOURS[k()])}
                stroke-width="2"
                vector-effect="non-scaling-stroke"
              />
            </Show>
          )}
        </For>
      </svg>
    </button>
  );
}
