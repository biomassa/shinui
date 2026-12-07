# Engine design: executor and node graph

Status: **draft for review** (2026-12-07). No code exists yet. Items in §13 need the user's
decision. Everything else follows from decisions already taken (see `PLAN.md` §1), or is
marked as a technical choice with its reason.

## 1. Purpose and scope

One engine in `shinui-core` runs **every** process in shinui:

- a process applied from the editor, and
- a patch in the node window.

An editor apply is a **small graph that shinui builds by itself**:
- Input (the selection) → Process → Output (splice or new buffer).
- For a spectral process, an Analyse node goes before the process and a Resynthesise node after
  it.

So the editor and the node window share one scheduler, one cache, one job list and one set of
backend adapters. Nothing in the engine knows about Tauri, windows or widgets.

Out of scope here: the node-window UI, the process browser and forms (M2), the Praat drawing
canvases (M2′) and packaging.

## 2. What is reused, and what is new

**Reused from `shinui-core` as it is:**
- `ProcessDef`, `ParamDef`, `ParamValue` and the four catalogs. These are the node definitions.
  The native Mixer and Crossfade come from `model/cdp/native.rs::process_defs()`.
- CDP planning (`model/cdp/pipeline.rs::plan_job`) and the runner body (`cdp/runner.rs::run_job`,
  which already takes a cancel flag and a per-job temp directory). That covers:
  - temp WAVs and argument order;
  - breakpoint files and deferred window parameters;
  - clip-headroom restore and matrix gain calibration;
  - lane padding;
  - the channel-split rules (`InputChannels`, `independent_lanes`).
- Praat planning (`model/praat/{plan,driver,rewrite,python}.rs`) and the runner body
  (`praat/runner.rs`). That covers:
  - the generated driver, pause hoisting and folder choosers;
  - the venv and photo input;
  - timeouts (an `interactive` process runs unbounded);
  - the picture output.
- The Airwindows render (`airwindows/runner.rs`). Its result is the processed input followed by
  `tail_frames` of tail.
- `Document`, `Channels` (copy-on-write `Arc`), `Command` and `History`.
  `commands/cdp.rs::cdp_process_command` is the splice, which is one undo step.
- The envelope bank's normalization (`model/cdp/envelope_bank.rs`).

**Copied from `reference/tui-wave/src/ui/app.rs` as behaviour, rewritten as engine code:**
- input gathering (`cdp_run`, `praat_submit`): selection range, second input, variadic inputs,
  photo path, head/tail marks within the range, formant-buffer references;
- "a step produced no audio" becomes a clear error (`chain_output_has_audio`);
- sample-rate matching of extra inputs (`chain_audio_at_rate`);
- which processes always write a new buffer (`process_forces_new_buffer`, `praat_opens_new_buffer`);
- result delivery from `tick_cdp`, `tick_praat` and `tick_airwindows` (§7):
  - the Airwindows tail rules;
  - one new buffer per glob output;
  - the rate-mismatch refusal;
  - the clip-headroom and lane-padding notices;
  - sidecar files;
  - pictures.

**Replaced:** the modal one-job runners, `CdpPending`, the tree-walking chain engine
(`run_cdp_chain`, `ChainRunFrame`, `submit_current_chain_stage`, `finish_chain_run`) and the
per-run `finished_outputs` memo.

**New:**
- the graph model, the scheduler, the worker pool and the node cache;
- buffer IDs and the stale-result check;
- the event stream;
- one new CDP planner entry for explicit spectral nodes (§5.4).

## 3. Layers

```
src-tauri (shinui)        commands + event bridge, two windows
        │  calls / subscribes
shinui-core::engine       Engine: buffers, jobs, scheduler, cache, events   ← NEW
        │  uses
shinui-core::{model, commands, cdp, praat, airwindows}   catalogs, planners, job bodies
```
`engine` depends on the existing modules, and nothing existing depends on `engine`. It has no
Tauri dependency and is tested with plain `cargo test`.

## 4. Data model

### 4.1 Buffers
```rust
pub struct BufferId(u64);            // stable for the session, never reused
pub struct Buffer {
    pub id: BufferId,
    pub doc: Document,               // samples, rate, selection, markers, path, dirty
    pub history: History,            // per-buffer undo (existing type)
    pub generation: u64,             // +1 on every sample change: edit, undo, redo, splice, reload
}
```
The frontend refers to buffers only by `BufferId`.

### 4.2 Graphs
```rust
pub struct Graph { pub nodes: Vec<Node>, pub edges: Vec<Edge>, pub defaults: GraphDefaults,
                   pub envelopes: EnvelopeBank }
pub struct Node { pub id: NodeId, pub kind: NodeKind, pub bypass: bool, pub pos: (f32, f32) }

pub enum NodeKind {
    Input(InputSource),       // BufferSelection(BufferId) | WholeBuffer(BufferId) | File(PathBuf)
    Output(OutputDest),       // ReplaceSelection(BufferId) | NewBuffer | File(PathBuf, Format)
    Process {                 // CDP, Praat, Airwindows or native (Mixer, Crossfade)
        key: String,
        values: Vec<ParamValue>,        // envelopes as EnvelopeRef into Graph.envelopes
        seed: Option<u64>,
        inlets: Option<u8>,             // chosen inlet count: multi-input processes and the Mixer
        files: NodeFiles,               // non-audio inputs: photo path, formant buffer, etc.
    },
    Analyse { fft: FftSettings },       // pvoc anal: audio → spectral
    Resynthesise,                       // pvoc synth: spectral → audio
}
pub enum PortType { Audio, Spectral, AudioSet }
pub struct Edge { pub from: (NodeId, u8), pub to: (NodeId, u8) }   // one edge per inlet
```

**Mixer and Crossfade** are `Process` nodes over the existing native definitions. They keep
everything tui-wave's had: per-input gain and invert, the limiter and its ceiling, automatable
gains, and the equal-power crossfade blend. Only the input count is new. `MAX_MIX_LEGS = 2`
becomes a variable N, which needs `native::process_defs()` to describe a per-input parameter
group instead of a fixed list.

**Ports by `IoKind`** (inlets → outlets):

| `IoKind` | Node ports | Status |
|---|---|---|
| `None` (generator) | 0 → 1 audio | M1 |
| `Wav` | 1 audio → 1 audio | M1 |
| `Ana` | 1 spectral → 1 spectral | M1 (§5.4) |
| `DualWav` | 2 audio → 1 audio | M1 |
| `DualAna` | 2 spectral → 1 spectral | M1 (§5.4) |
| `VariadicWav` | N audio (N from the process's input range) → 1 audio | M1 |
| `Photo` | 0 → 1 audio. The PNG is a **file on the node** (`NodeFiles`), not a port, because Praat needs it as a separate driver argument. | M1 |
| `WavGlob` (distcut, envcut, …) | 1 audio → **a set** of audio, a count known only after the run. In the editor, each result becomes its own new buffer, as in tui-wave. In a graph, the node has one **set outlet** (`PortType::AudioSet`). A single-input audio node fed a set **runs once per item** and outputs a set. The set ends at an Output (one new buffer per item) or a Mixer (every item becomes a leg). Each item is cached under its own key. | editor M1, graph M3 |
| `GroupedWav` | grouped multi-input | later (not chainable in tui-wave either) |
| `Curve` (pitch-curve and formant extraction) | analysis tools whose output feeds *parameters* of other processes | later (editor tools in M2) |

**Side outputs** are not cables. They are stored with the node's cached result and shown by the
UI:
- the Praat **picture**;
- the CDP **sidecar** file;
- **notices**: "peaks were scaled down by X dB" (clip headroom) and "Y ms of padding was
  added" (lane padding).

### 4.3 Validation
`Graph::validate()` rejects the following, naming the node and the port each time:
- cycles;
- a port-type mismatch, or a second edge into an inlet;
- a missing required input;
- an Output that no Input or generator reaches;
- on a two-input spectral node: inputs whose **FFT settings, sample rates or lane counts
  differ**. Spectral data can't be resampled, so this is an error and not something shinui
  fixes by itself.

`Graph::warnings()` reports, without blocking:
- a two-input spectral output feeding a spectral process directly (the measured
  0.94 → 0.52 case).

### 4.4 Envelopes
Automated parameters keep the envelope bank's **normalized 0–1 curves** (tui-wave's measured
rule). The curve is projected onto the node's **actual input duration only at run time**. The
cache key uses the normalized curve (§6), because the upstream keys already fix that duration.

### 4.5 Values on cables
```rust
pub enum Value {
    Audio(AudioValue),        // Channels, sample_rate, head/tail marks, tail_frames (Airwindows)
    Spectral(SpectralValue),  // one .ana file per lane + FftSettings + source rate and length
}
```
CDP's pvoc is mono, so an N-channel sound becomes **N lanes**. This is tui-wave's
`independent_lanes` rule, and SoundThread's dual-mono split generalized to any channel count.

### 4.6 Patch file
A `Graph` saved as versioned JSON (`"version": 1`). An Input that refers to a buffer is saved
by that buffer's file path. For an unsaved buffer, see §13.

## 5. Scheduler and workers

### 5.1 A render
`Engine::render(graph, targets, purpose) -> JobId`
1. **Validate** (§4.3).
2. **Snapshot** the inputs. For each Input node, copy the selection range and the buffer
   `generation` now. Moving the selection afterwards changes nothing in the running job.
3. **Resolve** the targets: the requested Outputs, or one node for "listen here", plus
   everything upstream. A bypassed node passes its first inlet through, which is only
   defined when that inlet and the outlet have the same type. **Decided:** the bypass toggle
   exists only on such nodes, so not on Analyse or Resynthesise.
4. **Key** every node (§6). Cached nodes are done at once.
5. **Run** the rest in dependency order. A node starts as soon as all its inputs exist, and
   **independent nodes run in parallel**.
6. **Deliver** the Outputs (§7).

**Two jobs that need the same node key share one run**, so a preview and an Apply never compute
the same thing twice.

### 5.2 Worker pool
- **Slots = CPU cores − 1** (at least 1), from `Config`, changeable at run time.
- Each node run takes one slot. The CDP, Praat and Airwindows bodies run on pool threads,
  each with **its own job's cancel flag**. Their signatures already take one: `run_job` takes
  `&AtomicBool`. So cancelling a job stops only that job's processes. Nodes another job also
  waits on keep running.
- Native work (Mixer, Crossfade, resampling) runs on pool threads too.

### 5.3 Running backends in parallel: checks before M1 step 4
tui-wave ran one job per backend at a time, which hid any shared state. These must be checked:
1. **CDP:** each job runs in its own temp directory (`TEMP_DIR_PREFIX` + pid + job + sequence
   number). Confirm that every CDP binary writes only to its working directory, including
   `_cdptemp` files.
2. **Praat:** each job has its own temp directory, but all jobs share one prefs directory
   (`prepare_prefs_dir`, which re-points a symlink). The engine creates it **once at start-up**,
   not per job. Confirm that Praat doesn't write prefs on exit in a way concurrent runs would
   clash over.
3. **praatAudioTools `py` scripts:** confirm that none writes next to itself in the checkout.

If any of these fails, that backend gets a lower concurrency cap. Because that would depart from
"cores − 1", it goes to the user first.

**Results (measured 2026-12-07, M1 step 1):**
- **CDP: safe in parallel.** Each step runs with its job's temp dir as the working directory, and
  CDP derives its `_cdptemp` names from the output file name (`cdp2k/mainfuncs.c`
  `get_other_filename_x`), so temp files stay in the job dir. An anal → blur → synth chain on a
  stereo file was run 8× in parallel. All 8 outputs were byte-identical to a serial run, and
  nothing was written outside the job dirs.
- **Praat itself: safe in parallel.** `--no-pref-files` means the shared `--pref-dir` is never
  written. 8 parallel runs gave byte-identical output.
- **Some praatAudioTools scripts are not safe in parallel.** They write to places that every
  Praat run shares:
  - **`temporaryDirectory$`** is the user's **home folder** on Linux. Praat ignores `TMPDIR`,
    `TMP` and `TEMP`; only `HOME` moves it. 30 catalog scripts write there, often with fixed
    names. Files like `~/ps_input.wav` and `~/temp_neural_input.wav` from earlier tui-wave runs
    are still there.
  - **`preferencesDirectory$`** is the one shared `--pref-dir`: 2 catalog scripts.
  - **`homeDirectory$`**: 2 catalog scripts.
  - **`defaultDirectory$`**, the script's own folder in the user's checkout: 4 catalog scripts.
    This includes relative paths, which Praat resolves against the script's folder, not the
    working directory.
  - **A path held in a variable** that the scan could not resolve: 30 catalog scripts, to
    review.
  - **Python helpers** that write beside themselves or in home/`/tmp`: 4 catalog scripts
    (`AudioTools_CallResponse`, `NeuralResynthesisVocoder`, `Generative_Exploration_Map`,
    `Gestural_Lineage_Composer`).
  - The scan script is in the session scratchpad. It should become a converter pass that sets
    a per-process flag.
- **Decided (2026-12-07): flag and serialize.**
  - The catalog converter scans each script, and its Python helpers, for writes to shared
    places.
  - It sets `ProcessDef.praat_shared_writes`.
  - Flagged scripts run **one at a time** among themselves.
  - Every other Praat script, CDP and Airwindows run in parallel.
  - Each Praat job also gets **its own `--pref-dir`**, holding a symlink to the scripts.
  - The flag list can shrink as scripts are reviewed, or if per-job `HOME` is tried later.

### 5.4 Node execution by kind
| Node | How it runs |
|---|---|
| `Input` | A slice of the buffer (or the whole buffer) taken at snapshot time, or a file read with `io::load_audio`. |
| `Process`, CDP, audio | `plan_job` + `run_job`, as today |
| `Process`, CDP, spectral (`Ana`, `DualAna`) | **New** `plan_spectral_node(def, values, &[SpectralValue])`: runs on existing `.ana` files and returns `.ana` files, with no anal/synth around it. See the list below. |
| `Process`, Praat | Praat planner + runner, as today (audio only) |
| `Process`, Airwindows | the Airwindows render (mono or stereo, as `input_source_channels` allows) |
| `Process`, native | `native::mix` / `native::crossfade` with N legs. Legs are padded to the longest, widened to the most channels, and resampled to leg 1's rate. |
| `Analyse` | `pvoc anal` per lane with the node's `FftSettings` |
| `Resynthesise` | `pvoc synth` per lane |
| `Output` | §7 |

**What `plan_ana`, `plan_ana_chain` and `plan_dual_ana` do besides anal/synth, and which node now
owns each duty.** Read line by line when built (step 6, 2026-12-07):
- **Per-lane analysis and channel split:** Analyse.
- **Deferred window parameters.** Values counted in analysis windows are computed from the real
  `.ana` header (`parse_ana_decfactor`): the spectral process node.
- **`brk_index_base` per step.** This kept the breakpoint files of different processes from
  overwriting each other in one shared job directory. With one node per job it isn't needed.
- **Clip-headroom restore and matrix gain calibration:** none of the three spectral planners
  sets them (checked when built, step 6), so spectral nodes don't carry them. Audio processes
  keep them as part of `plan_job`.
- **Lane padding:** Resynthesise, which reports the notice.
- **Dual-input analysis.** `plan_dual_ana` analysed both inputs with the same settings. Now two
  Analyse nodes do it, and validation enforces matching settings (§4.3).
- **Duration and rate for scaled parameters** come from the analysed source (input A for two
  inputs) and are carried unchanged through spectral nodes, as `plan_ana_chain` resolves every
  step against the original selection. A spectral process that changes length doesn't update
  them; that matches tui-wave.
- **Built as:** `pipeline::plan_analyse`, `plan_spectral_node`, `plan_resynthesise`;
  `engine::spectral` (value type and job builders). Equivalence with `plan_job`,
  `plan_ana_chain` and `plan_dual_ana` (mono reuse, `spec grab`) is bit-exact against the real
  binaries.

**Rate and channel rules** (copied behaviour):
- Extra inputs of a multi-input audio process are resampled to the main input's rate.
- A run that returns no samples fails the node, with tui-wave's explanation.

## 6. The node cache

### 6.1 Key
A hash over:
- an **engine version** (Airwindows and the Praat rewrites are shinui code);
- the node kind, the process key and a **catalog fingerprint**;
- the identity of the external program:
  - for CDP, the binary's size and modification time;
  - for Praat, its `--version` string;
  - for praatAudioTools scripts, the **checkout commit**;
- the parameter values, with envelopes as **normalized curves**;
- the `seed`, the files in `NodeFiles` (path + size + modification time), and the FFT settings;
- the **keys of its input nodes**, in inlet order.

For an Input node, the key covers the audio's identity (§6.3), the range, the sample rate, the
channel layout and the head/tail marks.

A key changes exactly when something that can change the output changes, and everything
downstream follows.

### 6.2 Storage
- **On disk:** `~/.cache/shinui/nodes/<key>/`, with the value, its side outputs, and an index
  entry recording size and last use. Audio is stored as **32-bit float WAV** (lossless between
  nodes, no clipping of over-full intermediates).
- **In memory:** recently used audio values are kept as `Channels` within a **2 GB** budget
  (adjustable).
- **Eviction:** least recently used first, down to the size limit (default 10 GB, adjustable).
  Entries that a running job reads are never evicted. "Clear cache" removes everything not in
  use. The cache survives restarts.

### 6.3 Input identity
**Decided: a content hash** (for example xxHash3) of the selected samples, taken at snapshot
time. It stays correct after undo/redo and after a restart. It costs one pass over the
selection: measured at about 3.2 GB/s in a release build (0.14 s for 5 minutes of 8-channel
48 kHz audio, about 1.3 s for a 4 GB selection). The generation counter is still used, but only
for the stale-result check (§7). A file Input is identified by path + size + modification time,
with a content hash when those change.

### 6.4 Randomness
- A random process's node has a `seed`. The seed is part of the key, and re-roll draws a new
  one.
- **Seed parameters already in the catalogs.** 84 mentions in `catalog_extra.toml` and 213 in
  `praat_catalog.toml`. For a process that has one, re-roll writes the new seed **into that
  parameter**, so the result is reproducible.
- **Random processes without one.** The node seed only changes the key: re-roll gives a new
  result, and a reopened patch reuses the cached result instead of reproducing it.
- The converters must flag random processes (`ProcessDef.random`) and name their seed
  parameter, if any.

## 7. Delivering results

| Output | What happens |
|---|---|
| `ReplaceSelection(buf)` | If the generation recorded at snapshot time still matches: splice the snapshot range with `cdp_process_command` (one undo step, existing timing tolerance). **Airwindows tail:** the tail rings over the audio after the range, mixed with it, and lengthens the buffer only by the part with nothing to ring over (tui-wave's rule). **Different sample rate:** this is refused as a splice and offered as a new buffer. **Generation changed:** emit `StaleResult`, and the UI asks whether to open it as a new buffer or discard it. |
| `NewBuffer` | Register a buffer, emit `BufferOpened`, and the UI switches to it. The full Airwindows tail is kept, and no dry audio is mixed in. A glob process opens one buffer per result. |
| `File(path, format)` | Written with the existing writers. |
| Preview (no Output) | The result stays in the cache, and the job reports its key. The UI plays it from there. |

**Apply after a preview** uses the same graph and keys. Every node is cached, so delivery is
immediate; this is tui-wave's "Apply reuses the preview". The "recent" and "last process"
records are written when a result is delivered. Side outputs (picture, sidecar, notices) travel
in `JobFinished`.

## 8. Jobs and events

```rust
pub enum Purpose { Preview, Apply }
pub enum EngineEvent {
    JobQueued     { job, label, purpose },
    NodeStarted   { job, node, label },                 // e.g. "pvoc synth · step 3 of 3"
    NodeProgress  { job, node, fraction: Option<f32> }, // CDP gives step counts; Praat none
    NodeOverdue   { job, node, seconds },               // a warning, never a modal
    NodeDone      { job, node, from_cache: bool, notices: Vec<Notice> },
    JobFinished   { job, delivered: Vec<Delivery>, side: Vec<SideOutput> },
    JobFailed     { job, node, error },                 // CDP stderr / Praat lines, per node
    JobCancelled  { job },
    StaleResult   { job, buffer, pending: PendingResultId },
    BufferOpened  { buffer }, BufferChanged { buffer, generation },
    CacheUsage    { bytes, limit },
}
```
- `Engine::cancel(job)` affects that job only.
- Playback is separate and is **not** paused by jobs.
- Events go out on one `crossbeam` channel. The Tauri layer forwards them, and tests drain the
  same channel.

## 9. Tauri bridge (summary)
- **Commands:**
  - `open_file`, `close_buffer`, `undo`, `redo`;
  - `apply_process(ApplyRequest)`. `ApplyRequest` holds the buffer, process key, values,
    destination, extra inputs (buffers or files, in order), photo path and formant buffer.
    The engine turns it into the small graph from §1;
  - `render(graph, targets, purpose)`, `cancel(job)`;
  - `resolve_stale(pending, open_as_new | discard)`;
  - `cache_usage`, `clear_cache`;
  - today's `peaks`, `samples`, `play`, `halt` and `transport`, keyed by `BufferId` or by a
    cache key, so cached node results can be drawn and played.
- **Events:** `EngineEvent` as camelCase JSON.
- **Sample data never goes as JSON.** It is sent as binary `Response`s, bounded by screen width.
- **Both windows** use the same `Engine` in Tauri state.

## 10. Implementation order (M1)
1. **Concurrency checks** (§5.3): measurements only, no engine code.
2. `BufferStore` + generation. Move the current single-document state of
   `src-tauri/src/lib.rs` onto it.
3. Graph types, validation, ports by `IoKind`, warnings. Pure tests.
4. Cache keys, disk store, LRU. Tests with fake values.
5. Worker pool + per-job cancel. Adapters for the CDP audio, Praat and Airwindows bodies.
6. `plan_spectral_node`, Analyse and Resynthesise. **This comes before the editor path**,
   because an editor spectral apply needs them.
7. Scheduler + the editor's small graphs → `apply_process` end to end, plus the delivery rules
   (§7). Smoke tests per backend, env-gated like today's `SHINUI_*_SMOKE`.
8. N-input Mixer/Crossfade, envelope projection per node.
9. Tauri bridge → Files sidebar, jobs list, stale prompt, undo/redo keys.

## 10½. As built (steps 2–7, 2026-12-07)
- **Modules** (`shinui-core/src/engine/`):
  - `buffers`: IDs, history, generation, and the waveform pyramid, which now lives in `Buffer`
    so samples and pyramid change together under one lock.
  - `graph`, `cache`, `pool`, `backends`, `spectral`.
  - `value`: cable values and the cache's disk format.
  - `exec`: `NodeExecutor` and `RealExecutor`.
  - `scheduler`: `Engine`.
  - `apply`: the editor's small graphs.
- **Runs vs renders.** Each node run has its own pool ID and cancel flag, and a list of renders
  waiting for it. Cancelling a render stops only runs nobody else waits for. A cancelled run is
  detached from its key at once, so a new render starts fresh.
- **Inputs.** The editor passes an exact `InputSource::BufferRange`, already snapped and with the
  DISTMORE widening applied. A splice uses the range of the Input reached through the Output's
  first-inlet chain (the main input), never a side input from the same buffer.
- **Pre-run checks** become `ApplyError`s (for an apply) or `NodeError`s (at run time):
  - input count;
  - channel-width demand;
  - a missing photo;
  - Mixer/Crossfade outside a graph;
  - backend setup, including Praat scripts that need CDP.
- **Interim:** every Praat job runs in `PRAAT_SHARED_LANE`, one at a time, until the converter
  flags the scripts with shared writes.
- **Program identities** for keys: `exec::program_identities` (CDP folder and `pvoc` stamp;
  Praat `--version` and the praatAudioTools commit).
- **Rule:** never call an engine method while holding `Engine::buffers()`.
- **Applies on one buffer queue** (user, 2026-12-07): an apply that splices into a buffer waits
  for the apply already running on it, then builds its graph and snapshot against the buffer as
  it is then. Previews never queue. A queued apply that can no longer start reports
  `JobRefused`. A result whose buffer was closed meanwhile is offered (new buffer or discard). A
  set written to a file becomes `name_1.wav, name_2.wav, …`.

## 11. Testing
- **Pure tests:** validation, keys, eviction order, the stale check, and scheduling order with
  fake executors.
- **Equivalence tests against the existing planners**, which stay in `shinui-core`:
  - a graph Analyse → S1 → S2 → Resynthesise must null against `plan_ana_chain([S1, S2])` run
    by `run_job`;
  - a one-process graph must null against `plan_job` alone;
  - a two-input spectral graph must null against `plan_dual_ana`.
  - All within the existing timing tolerance.
- **Smoke tests:** the env-gated CDP and Praat sweeps, run through the engine.

## 12. Known gaps to keep in view
- tui-wave's chain presets carry `BranchSource::Buffer` picks and `Tap` legs. The importer (M3)
  maps a `Tap` to a cable from the tap point, and a `Buffer` pick to an Input node.
- `Curve`, `GroupedWav` and glob outputs inside graphs are deferred (table in §4.2).

## 13. Decisions

Settled with the user on 2026-12-07:
1. Input identity: **content hash** (§6.3).
2. In-memory cache budget: **2 GB**, adjustable (§6.2).
3. Cached audio: **32-bit float WAV** (§6.2).
4. **Bypass** toggle on nodes whose first inlet and outlet have the same type (§5.1).
5. **Editor spectral processes always show FFT size and overlap** in the process panel. Their
   defaults match tui-wave's. These values go to the Analyse node of the editor's small graph.
6. **Unsaved buffer in a saved patch:** shinui offers to save the buffer first. If you decline,
   that Input is stored as unassigned, and you pick a source when the patch is reopened.
7. **Glob outputs in graphs:** a set outlet. Downstream nodes run once per item, and the set ends
   at an Output or a Mixer (§4.2).
8. **A buffer with a running job:** progress shows in the Files sidebar, and a subtle overlay
   marks the range being processed on the waveform.

Still open (asked before M1 step 9): the wording of the jobs list, the stale-result prompt and
the Files sidebar. The mockups use placeholders.
