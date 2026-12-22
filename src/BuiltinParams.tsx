// Settings of the built-in processes (M1′ D, decided 2026-12-09; mockup
// `builtin_process_panels_mockup`): Gain's Both / Per channel, Mix to Mono's and Mix to Stereo's
// rows per channel, Auto-trim's measured threshold and live summary, and the simple rows.
import { createEffect, createSignal, For, on } from "solid-js";
import { Show } from "./Show";
import BarField from "./BarField";
import ChoiceField from "./ChoiceField";
import * as api from "./api";
import type { BufferInfo, ParamValue } from "./api";

const MUTE_DB = -200;
const RATES = [22050, 32000, 44100, 48000, 88200, 96000, 192000];
const DESTS = ["L", "R", "Both", "Skip"];

export const WHOLE_FILE = new Set(["builtin_resample", "builtin_remove_dc", "builtin_remove_empty_channels", "builtin_technical_fades"]);

const num = (v: ParamValue | undefined, d: number) => ((v as { Number?: number })?.Number ?? d);
const pick = (v: ParamValue | undefined) => ((v as { Choice?: number })?.Choice ?? 0);
const flag = (v: ParamValue | undefined, d: boolean) => ((v as { Toggle?: boolean })?.Toggle ?? d);
const list = (v: ParamValue | undefined) => ((v as { List?: number[] })?.List ?? []);

function Seg(props: { label: string; options: string[]; value: number; onChange: (i: number) => void }) {
  return (
    <div class="seg" role="radiogroup" aria-label={props.label}>
      <For each={props.options}>
        {(o, i) => (
          <button role="radio" aria-checked={props.value === i()} classList={{ on: props.value === i() }} onClick={() => props.onChange(i())}>
            {o}
          </button>
        )}
      </For>
    </div>
  );
}
function Row(props: { label: string; children: unknown }) {
  return (
    <div class="prm">
      <div class="prm-label">
        <span>{props.label}</span>
      </div>
      {props.children as never}
    </div>
  );
}
function Check(props: { label: string; value: boolean; onChange: (v: boolean) => void }) {
  return (
    <label class="prm prm-check">
      <input type="checkbox" checked={props.value} onChange={(e) => props.onChange(e.currentTarget.checked)} />
      {props.label}
    </label>
  );
}
function Db(props: { name: string; value: number; min?: number; max?: number; suffix?: string; onChange: (v: number) => void; onReset?: () => void }) {
  return (
    <BarField
      name={props.name}
      value={props.value}
      min={props.min ?? -60}
      max={props.max ?? 24}
      step={0.1}
      integer={false}
      exponential={false}
      suffix={props.suffix ?? " dB"}
      onChange={props.onChange}
      onReset={props.onReset}
    />
  );
}

export default function BuiltinParams(props: {
  processKey: string;
  values: ParamValue[];
  setValue: (i: number, v: ParamValue) => void;
  /** The file it acts on; null in the node window (rows follow the stored lists there). */
  buffer: BufferInfo | null;
  selection: { start: number; end: number } | null;
}) {
  const k = () => props.processKey;
  const v = (i: number) => props.values[i];
  const setNum = (i: number, x: number) => props.setValue(i, { Number: x } as ParamValue);
  const setPick = (i: number, x: number) => props.setValue(i, { Choice: x } as ParamValue);
  const setFlag = (i: number, x: boolean) => props.setValue(i, { Toggle: x } as ParamValue);
  const setList = (i: number, xs: number[]) => props.setValue(i, { List: xs } as ParamValue);

  // What the file says: channels, Auto-trim's measurement and summary, empty channels.
  const [info, setInfo] = createSignal<api.BuiltinInfo | null>(null);
  createEffect(
    on(
      () => [k(), props.buffer?.buffer, props.buffer?.generation, props.selection?.start, props.selection?.end, JSON.stringify(props.values)] as const,
      async ([key, id]) => {
        if (id === undefined || id === null) return setInfo(null);
        setInfo(await api.builtinInfo(id, key, props.values, key === "builtin_auto_trim" ? pick(v(0)) : null).catch(() => null));
      },
    ),
  );
  // Auto-trim opens on the measured threshold, and measures again when the method changes.
  let measuredFor: string | null = null;
  createEffect(() => {
    const i = info();
    if (k() !== "builtin_auto_trim" || !i || i.measuredThreshold === null) return;
    const tag = `${props.buffer?.buffer}:${props.buffer?.generation}:${props.selection?.start}:${props.selection?.end}:${pick(v(0))}`;
    if (tag === measuredFor) return;
    measuredFor = tag;
    setNum(1, Math.round(i.measuredThreshold * 10) / 10);
  });
  const channels = () => info()?.channels ?? Math.max(2, list(v(0)).length, list(v(1)).length);
  const fmtRate = (r: number) => `${+(r / 1000).toFixed(1)} kHz`;

  return (
    <>
      <Show when={k() === "builtin_normalize"}>
        <Db name="Target" value={num(v(0), 0)} min={-60} max={0} suffix=" dBFS" onChange={(x) => setNum(0, x)} onReset={() => setNum(0, 0)} />
      </Show>

      <Show when={k() === "builtin_gain"}>
        <Show when={channels() === 2}>
          <Row label="Mode">
            <Seg label="Mode" options={["Both", "Per channel"]} value={pick(v(0))} onChange={(i) => setPick(0, i)} />
          </Row>
        </Show>
        <Db name={pick(v(0)) === 1 && channels() === 2 ? "Left" : "Gain"} value={num(v(1), 0)} onChange={(x) => setNum(1, x)} onReset={() => setNum(1, 0)} />
        <Show when={pick(v(0)) === 1 && channels() === 2}>
          <Db name="Right" value={num(v(2), 0)} onChange={(x) => setNum(2, x)} onReset={() => setNum(2, 0)} />
        </Show>
        <Check label="Soft clip (tanh)" value={flag(v(3), false)} onChange={(x) => setFlag(3, x)} />
      </Show>

      <Show when={k() === "builtin_fade_in" || k() === "builtin_fade_out"}>
        <Row label="Curve">
          <Seg label="Curve" options={["Exp", "Log", "Linear"]} value={pick(v(0))} onChange={(i) => setPick(0, i)} />
        </Row>
      </Show>

      <Show when={k() === "builtin_resample"}>
        <Row label="Rate">
          <div class="panel-row">
            <ChoiceField
              class="grow"
              label="Rate"
              options={[...new Set([...RATES, Math.round(num(v(0), 48000))])].sort((a, b) => a - b).map((r) => ({ value: String(r), label: `${r} Hz` }))}
              value={String(Math.round(num(v(0), 48000)))}
              onChange={(x) => setNum(0, +x)}
            />
            <input
              class="prm-text"
              type="number"
              aria-label="Rate"
              style={{ width: "96px" }}
              value={Math.round(num(v(0), 48000))}
              onChange={(e) => {
                const x = Math.round(+e.currentTarget.value);
                if (x >= 8000 && x <= 384000) setNum(0, x);
              }}
            />
          </div>
        </Row>
      </Show>

      <Show when={k() === "builtin_mix_to_mono"}>
        <div class="builtin-rows">
          <For each={Array.from({ length: channels() }, (_, c) => c)}>
            {(c) => {
              const g = () => list(v(0))[c] ?? 0;
              const set = (x: number) => setList(0, Array.from({ length: channels() }, (_, j) => (j === c ? x : (list(v(0))[j] ?? 0))));
              return (
                <div class="builtin-row">
                  <span class="builtin-ch">Ch {(info()?.originalChannels[c] ?? c) + 1}</span>
                  <Show when={g() > MUTE_DB} fallback={<span class="builtin-muted">−inf dB</span>}>
                    <Db name="" value={g()} onChange={set} onReset={() => set(0)} />
                  </Show>
                  <button class="btn" classList={{ on: g() <= MUTE_DB }} aria-pressed={g() <= MUTE_DB} onClick={() => set(g() <= MUTE_DB ? 0 : MUTE_DB)}>
                    mute
                  </button>
                </div>
              );
            }}
          </For>
        </div>
        <Check label="Soft clip (tanh)" value={flag(v(1), false)} onChange={(x) => setFlag(1, x)} />
      </Show>

      <Show when={k() === "builtin_mix_to_stereo"}>
        <Show when={props.buffer && info()}>
          <div class="builtin-header">
            {props.buffer!.name} · {info()!.channels} ch · {fmtRate(info()!.sampleRate)} · {info()!.bits}-bit
          </div>
        </Show>
        <div class="builtin-rows">
          <For each={Array.from({ length: channels() }, (_, c) => c)}>
            {(c) => {
              const orig = () => info()?.originalChannels[c] ?? c;
              // Default routing: odd channels left, even right (by original number), −6 dB.
              const dest = () => list(v(0))[c] ?? (orig() % 2 === 0 ? 0 : 1);
              const gain = () => list(v(1))[c] ?? -6;
              const full = (i: number, x: number, d: (j: number) => number) => Array.from({ length: channels() }, (_, j) => (j === c ? x : (list(v(i))[j] ?? d(j))));
              const origOf = (j: number) => info()?.originalChannels[j] ?? j;
              return (
                <div class="builtin-row">
                  <span class="builtin-ch">Ch {orig() + 1}</span>
                  <Seg label={`Ch ${orig() + 1}`} options={DESTS} value={dest()} onChange={(i) => setList(0, full(0, i, (j) => (origOf(j) % 2 === 0 ? 0 : 1)))} />
                  <div class="builtin-db">
                    <Db name="" value={gain()} min={-60} max={12} onChange={(x) => setList(1, full(1, x, () => -6))} onReset={() => setList(1, full(1, -6, () => -6))} />
                  </div>
                </div>
              );
            }}
          </For>
        </div>
        <div class="builtin-row">
          <Check label="Limiter, ceiling" value={flag(v(2), true)} onChange={(x) => setFlag(2, x)} />
          <div class="builtin-db">
            <Db name="" value={num(v(3), -0.1)} min={-24} max={6} onChange={(x) => setNum(3, x)} onReset={() => setNum(3, -0.1)} />
          </div>
        </div>
        <div class="builtin-note">
          {(() => {
            const t = { L: 0, R: 0, Both: 0, dropped: 0 };
            for (let c = 0; c < channels(); c++) {
              const orig = info()?.originalChannels[c] ?? c;
              const d = list(v(0))[c] ?? (orig % 2 === 0 ? 0 : 1);
              const g = list(v(1))[c] ?? -6;
              if (d === 3 || g <= MUTE_DB) t.dropped++;
              else if (d === 2) t.Both++;
              else if (d === 0) t.L++;
              else t.R++;
            }
            return `L: ${t.L} · R: ${t.R} · Both: ${t.Both} · dropped: ${t.dropped}`;
          })()}
        </div>
      </Show>

      <Show when={k() === "builtin_remove_empty_channels"}>
        <Db name="Threshold" value={num(v(0), -48)} min={-120} max={0} suffix=" dBFS" onChange={(x) => setNum(0, x)} onReset={() => setNum(0, -48)} />
        <Show when={info()?.empty !== null && info()?.empty !== undefined}>
          <div class="builtin-note">
            Removes {info()!.empty} of {info()!.channels} channels.
          </div>
        </Show>
      </Show>

      <Show when={k() === "builtin_remove_dc"}>
        <Row label="Measure by">
          <Seg label="Measure by" options={["Median", "Mean"]} value={pick(v(0))} onChange={(i) => setPick(0, i)} />
        </Row>
      </Show>

      <Show when={k() === "builtin_high_pass"}>
        <BarField name="Cutoff" value={num(v(0), 20)} min={1} max={20000} step={1} integer={false} exponential={true} suffix=" Hz" onChange={(x) => setNum(0, x)} onReset={() => setNum(0, 20)} />
      </Show>

      <Show when={k() === "builtin_auto_trim"}>
        <Row label="Threshold by">
          <Seg label="Threshold by" options={["Noise floor", "Peak"]} value={pick(v(0))} onChange={(i) => setPick(0, i)} />
        </Row>
        <Db name="Threshold" value={num(v(1), -60)} min={-120} max={0} suffix=" dBFS" onChange={(x) => setNum(1, x)} />
        <BarField name="Min. silence" value={num(v(2), 0.1)} min={0} max={10} step={0.01} integer={false} exponential={false} suffix=" s" onChange={(x) => setNum(2, x)} onReset={() => setNum(2, 0.1)} />
        <BarField name="Keep before" value={num(v(3), 30)} min={0} max={2000} step={1} integer={true} exponential={false} suffix=" ms" onChange={(x) => setNum(3, x)} onReset={() => setNum(3, 30)} />
        <BarField name="Keep after" value={num(v(4), 100)} min={0} max={2000} step={1} integer={true} exponential={false} suffix=" ms" onChange={(x) => setNum(4, x)} onReset={() => setNum(4, 100)} />
        <BarField name="Fade" value={num(v(5), 5)} min={0} max={500} step={1} integer={true} exponential={false} suffix=" ms" onChange={(x) => setNum(5, x)} onReset={() => setNum(5, 5)} />
        <Check label="Remove gaps inside" value={flag(v(6), true)} onChange={(x) => setFlag(6, x)} />
        <Check label="Snap to zero crossings" value={flag(v(7), true)} onChange={(x) => setFlag(7, x)} />
        <Show when={info()?.trim}>
          {(t) => (
            <div class="builtin-note">
              {t()[0].toFixed(1)}s of {t()[1].toFixed(1)}s is silence · {t()[2]} {t()[2] === 1 ? "gap" : "gaps"}
            </div>
          )}
        </Show>
      </Show>

      <Show when={WHOLE_FILE.has(k())}>
        <div class="builtin-note">Acts on the whole file.</div>
      </Show>
    </>
  );
}
