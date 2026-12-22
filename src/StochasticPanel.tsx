// Stochastic Composer, native (praatAudioTools Stochastic_Composer v1.4, decided 2026-12-11):
// recordings proposed at random from a corpus folder; audition, accept or reject; Finish gives one
// new file. The session lives in the backend and is kept while shinui runs.
import { createSignal, For, onMount } from "solid-js";
import { Show } from "./Show";
import { message, open as openDialog } from "./dialog";
import * as api from "./api";

const FOLDER_KEY = "shinui.stochastic.folder";

const clock = (s: number) => {
  const m = Math.floor(s / 60);
  return `${m}:${(s - m * 60).toFixed(1).padStart(4, "0")}`;
};

export default function StochasticPanel(props: { buffer: api.BufferInfo | null; onOpened: (b: api.BufferInfo) => void }) {
  const [st, setSt] = createSignal<api.ScState | null>(null);
  const [against, setAgainst] = createSignal(false);
  const [auto, setAuto] = createSignal(true);
  const [autoKind, setAutoKind] = createSignal<"local" | "global">("local");
  const [gap, setGap] = createSignal(0);
  const [fade, setFade] = createSignal(0);
  const [seed, setSeed] = createSignal(0);
  const [voice, setVoice] = createSignal("New_Voice");
  const [busy, setBusy] = createSignal(false);

  onMount(async () => {
    const s = await api.scState();
    setSt(s);
    if (s) setAgainst(s.against);
  });

  const fail = (e: unknown) => message(String(e), { title: "Stochastic Composer", kind: "error" });
  async function autoPlay(prev: api.ScState | null, next: api.ScState) {
    if (auto() && next.candidate && next.candidate.name !== prev?.candidate?.name) await api.scAudition(autoKind()).catch(fail);
  }
  async function start() {
    const picked = await openDialog({ directory: true, multiple: false, defaultPath: localStorage.getItem(FOLDER_KEY) ?? undefined });
    if (typeof picked !== "string") return;
    localStorage.setItem(FOLDER_KEY, picked);
    setBusy(true);
    try {
      const s = await api.scStart(picked, seed(), gap(), fade(), against() ? props.buffer?.buffer ?? null : null);
      setSt(s);
      await autoPlay(null, s);
    } catch (e) {
      await fail(e);
    } finally {
      setBusy(false);
    }
  }
  async function step(action: "accept" | "reject" | "undo") {
    const prev = st();
    try {
      const s = await api.scStep(action);
      setSt(s);
      await autoPlay(prev, s);
    } catch (e) {
      await fail(e);
    }
  }
  async function settings() {
    const s = await api.scSettings(gap(), fade());
    if (s) setSt(s);
  }
  async function finish() {
    try {
      const b = await api.scFinish(voice());
      setSt(null);
      props.onOpened(b);
    } catch (e) {
      await fail(e);
    }
  }
  const num = (v: string) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const locked = () => (st()?.accepted.length ?? 0) > 0;

  return (
    <div class="panel-sec sc">
      <div class="sc-head">Corpus</div>
      <div class="sc-row">
        <div class="prm-text sc-path" title={st()?.folder ?? ""}>{st()?.folder ?? localStorage.getItem(FOLDER_KEY) ?? ""}</div>
        <button class="btn" disabled={busy() || locked()} onClick={() => void start()}>
          Choose…
        </button>
      </div>
      <Show when={st()}>
        {(s) => (
          <div class="prm-note-line">
            {s().count} recordings · {s().skipped.length} skipped
          </div>
        )}
      </Show>

      <div class="sc-head">Compose</div>
      <div class="seg">
        <button classList={{ on: !against() }} disabled={!!st()} onClick={() => setAgainst(false)}>
          Solo
        </button>
        <button classList={{ on: against() }} disabled={!!st() || !props.buffer} onClick={() => setAgainst(true)}>
          Against the selection
        </button>
      </div>

      <Show when={st()?.candidate}>
        {(c) => (
          <div class="sc-cand">
            <div class="sc-row">
              <span class="sc-name">{c().name}</span>
              <span class="sc-time">{clock(c().seconds)}</span>
            </div>
            <div class="sc-buttons">
              <button class="btn" onClick={() => void api.scAudition("candidate").catch(fail)}>▶ Candidate</button>
              <button class="btn" onClick={() => void api.scAudition("local").catch(fail)}>▶ Local</button>
              <button class="btn" onClick={() => void api.scAudition("global").catch(fail)}>▶ Global</button>
              <button class="btn" onClick={() => void api.scAudition("composition").catch(fail)}>▶ Composition</button>
              <button class="btn" onClick={() => void api.auditionStop()}>■ Stop</button>
            </div>
            <label class="prm prm-check">
              <input type="checkbox" checked={auto()} onChange={(e) => setAuto(e.currentTarget.checked)} />
              Auto-audition:
              <select class="prm-text sc-auto" value={autoKind()} onChange={(e) => setAutoKind(e.currentTarget.value as "local" | "global")}>
                <option value="local">Local</option>
                <option value="global">Global</option>
              </select>
            </label>
          </div>
        )}
      </Show>
      <Show when={st()}>
        <div class="sc-buttons sc-main">
          <button class="btn primary" disabled={!st()?.candidate} onClick={() => void step("accept")}>Accept</button>
          <button class="btn" disabled={!st()?.candidate} onClick={() => void step("reject")}>Reject</button>
          <button class="btn" disabled={!locked()} onClick={() => void step("undo")}>Undo last</button>
        </div>
        <div class="sc-head">
          Composition · {st()!.accepted.length} recordings · {clock(st()!.total_seconds)}
        </div>
        <div class="sc-list">
          <For each={st()!.accepted}>
            {(a, i) => (
              <div class="sc-row">
                <span class="sc-name">
                  {i() + 1} · {a.name}
                </span>
                <span class="sc-time">{clock(a.seconds)}</span>
              </div>
            )}
          </For>
        </div>
      </Show>

      <div class="sc-grid">
        <span>Transition_gap_ms</span>
        <input class="prm-text" value={gap()} onChange={(e) => { setGap(num(e.currentTarget.value)); void settings(); }} />
        <span>Edge_fade_ms</span>
        <input class="prm-text" value={fade()} onChange={(e) => { setFade(num(e.currentTarget.value)); void settings(); }} />
        <span>Random_seed</span>
        <input class="prm-text" value={seed()} disabled={!!st()} onChange={(e) => setSeed(Math.max(0, Math.round(num(e.currentTarget.value))))} />
        <span>New_voice_name</span>
        <input class="prm-text" value={voice()} onChange={(e) => setVoice(e.currentTarget.value)} />
      </div>
      <div class="sc-buttons">
        <button class="btn primary sc-finish" disabled={!locked()} onClick={() => void finish()}>Finish → new file</button>
        <button class="btn" disabled={!st()} onClick={() => { void api.scClear(); setSt(null); }}>New session</button>
      </div>
    </div>
  );
}
