//! Live recording (PLAN.md M1′ N, decided 2026-12-10).
//!
//! An armed [`Recorder`] owns one capture thread. The thread reads the input, keeps the meter
//! peaks, feeds monitoring and the count-in ticks to the output, and while a take runs writes it
//! to a float WAV in [`takes_dir`]. The WAV header is rewritten about once a second, so a take
//! survives a crash and can be recovered at the next start.
//!
//! Capture runs PipeWire's `pw-record` and reads raw float from its stdout. cpal (which playback
//! uses) only opens ALSA names, and the ALSA `pipewire` device can't open a monitor and quietly
//! falls back to the default microphone when the named input is missing (found 2026-12-10: a
//! test run recorded the room). `pw-record` opens sources and monitors by name and is told not
//! to fall back.

use std::fs;
use std::io::BufWriter;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;

use crossbeam_channel::{Receiver, Sender};
use serde::{Deserialize, Serialize};

/// Frames read from the input per pass.
const PERIOD: usize = 1024;
/// A sample at or above this is counted as clipped.
const CLIP: f32 = 0.999;
/// Count-in tick: length, pitches (first tick higher), level (−12 dBFS).
const TICK_SECONDS: f32 = 0.03;
const TICK_HZ_FIRST: f32 = 1760.0;
const TICK_HZ: f32 = 880.0;
const TICK_LEVEL: f32 = 0.25;

/// An input the user can pick. `id` is empty for the system default.
#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct InputDevice {
    pub id: String,
    pub name: String,
    pub rate: u32,
    pub channels: u16,
}

/// The inputs: the system default first, then every PipeWire/PulseAudio source.
pub fn list_inputs() -> Vec<InputDevice> {
    let sources = pactl_sources();
    let default = std::process::Command::new("pactl")
        .arg("get-default-source")
        .output()
        .ok()
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string());
    let def = default.and_then(|n| sources.iter().find(|s| s.id == n).cloned());
    let mut out = vec![InputDevice {
        id: String::new(),
        name: String::new(),
        rate: def.as_ref().map_or(48000, |d| d.rate),
        channels: def.as_ref().map_or(2, |d| d.channels),
    }];
    out.extend(sources);
    out
}

fn pactl_sources() -> Vec<InputDevice> {
    let Ok(o) = std::process::Command::new("pactl").args(["-f", "json", "list", "sources"]).output() else {
        return Vec::new();
    };
    parse_sources(&o.stdout)
}

fn parse_sources(json: &[u8]) -> Vec<InputDevice> {
    let Ok(serde_json::Value::Array(list)) = serde_json::from_slice::<serde_json::Value>(json) else {
        return Vec::new();
    };
    list.iter()
        .filter_map(|s| {
            let id = s.get("name")?.as_str()?.to_string();
            let name = s.get("description").and_then(|d| d.as_str()).unwrap_or(&id).to_string();
            let (rate, channels) = parse_spec(s.get("sample_specification").and_then(|v| v.as_str()).unwrap_or(""));
            Some(InputDevice { id, name, rate, channels })
        })
        .collect()
}

/// "float32le 2ch 48000Hz" → (48000, 2).
fn parse_spec(spec: &str) -> (u32, u16) {
    let mut rate = 48000;
    let mut channels = 2;
    for t in spec.split_whitespace() {
        if let Some(n) = t.strip_suffix("Hz").and_then(|n| n.parse().ok()) {
            rate = n;
        } else if let Some(n) = t.strip_suffix("ch").and_then(|n| n.parse().ok()) {
            channels = n;
        }
    }
    (rate, channels)
}

/// Where takes are written while they record: beside the node cache, not in it (that one is
/// evicted), and not in /tmp (a tmpfs here).
pub fn takes_dir() -> PathBuf {
    let base = std::env::var("XDG_CACHE_HOME")
        .ok()
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(std::env::var("HOME").unwrap_or_else(|_| ".".into())).join(".cache"));
    base.join("shinui").join("takes")
}

/// A fresh take path in [`takes_dir`].
pub fn new_take_path() -> PathBuf {
    let ms = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis());
    takes_dir().join(format!("take-{ms}.wav"))
}

/// Takes left in [`takes_dir`] (by a crash), except `active`, with their length in seconds.
pub fn leftover_takes(active: Option<&Path>) -> Vec<(PathBuf, f64)> {
    let Ok(dir) = fs::read_dir(takes_dir()) else { return Vec::new() };
    let mut out: Vec<(PathBuf, f64)> = dir
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|x| x == "wav") && Some(p.as_path()) != active)
        .map(|p| {
            let secs = hound::WavReader::open(&p).map_or(0.0, |r| r.duration() as f64 / r.spec().sample_rate.max(1) as f64);
            (p, secs)
        })
        .collect();
    out.sort_by(|a, b| a.0.cmp(&b.0));
    out
}

/// Reads a take back: planar samples and the sample rate. A take whose header was last written
/// before a crash reads up to that point.
pub fn read_take(path: &Path) -> Result<(Vec<Vec<f32>>, u32), String> {
    let mut r = hound::WavReader::open(path).map_err(|e| format!("can't read the take: {e}"))?;
    let spec = r.spec();
    let ch = spec.channels.max(1) as usize;
    let mut planes = vec![Vec::with_capacity(r.duration() as usize); ch];
    for (i, s) in r.samples::<f32>().enumerate() {
        let Ok(s) = s else { break };
        planes[i % ch].push(s);
    }
    let len = planes.iter().map(Vec::len).min().unwrap_or(0);
    for p in &mut planes {
        p.truncate(len);
    }
    Ok((planes, spec.sample_rate))
}

/// Which input channel a mono take records.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum MonoSource {
    #[default]
    Left,
    Right,
    Mix,
}

#[derive(Clone, Debug)]
pub struct ArmSettings {
    /// Empty for the system default.
    pub device: String,
    pub rate: u32,
    /// Channels of the take.
    pub channels: usize,
    pub mono_source: MonoSource,
    pub monitor: bool,
}

#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Phase {
    Armed,
    #[serde(rename_all = "camelCase")]
    CountIn { seconds_left: u32 },
    Recording,
    Paused,
}

/// What the panel shows. `peaks` is the highest level per input channel since the last call.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub phase: Phase,
    /// Frames written to the take.
    pub frames: u64,
    pub rate: u32,
    pub peaks: Vec<f32>,
    pub clipped: Vec<bool>,
    /// False once the input was lost and the thread ended.
    pub alive: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum StopReason {
    User,
    StopAfter,
    InputLost,
}

#[derive(Clone, Debug)]
pub struct Take {
    pub path: PathBuf,
    pub rate: u32,
    pub channels: usize,
    pub frames: u64,
    /// Marker positions in take frames.
    pub markers: Vec<u64>,
    pub reason: StopReason,
}

#[derive(Debug)]
pub enum RecorderEvent {
    /// A take ended (Stop, Stop after, or the input was lost mid-take).
    TakeDone(Take),
    /// Writing the take failed; what was written is at the path, if anything.
    TakeFailed(String),
    /// The input went away while armed (and no take was running).
    InputLost,
}

enum Cmd {
    Start { path: PathBuf, count_in: u32, stop_after: Option<u64> },
    Pause,
    Resume,
    Stop,
    Discard,
    Marker,
    SetMonitor(bool),
    Disarm,
}

struct Shared {
    status: Mutex<Status>,
    peaks: Vec<AtomicU32>,
    clips: Vec<AtomicBool>,
}

/// An armed input. Dropping it disarms; a running take is then stopped and delivered.
pub struct Recorder {
    tx: Sender<Cmd>,
    shared: Arc<Shared>,
    handle: Option<JoinHandle<()>>,
    /// Channels read from the input (what the meter shows).
    pub input_channels: usize,
    pub rate: u32,
}

impl Recorder {
    /// Opens the input and starts the meter. `on_event` runs on the capture thread.
    pub fn arm(settings: ArmSettings, on_event: impl Fn(RecorderEvent) + Send + 'static) -> Result<Self, String> {
        let (tx, rx) = crossbeam_channel::unbounded();
        let (ready_tx, ready_rx) = crossbeam_channel::bounded(1);
        let shared_slot: Arc<Mutex<Option<Arc<Shared>>>> = Arc::new(Mutex::new(None));
        let slot = shared_slot.clone();
        let handle = std::thread::Builder::new()
            .name("shinui-recorder".into())
            .spawn(move || capture::run(settings, rx, ready_tx, slot, Box::new(on_event)))
            .map_err(|e| e.to_string())?;
        match ready_rx.recv() {
            Ok(Ok((rate, input_channels))) => {
                let shared = shared_slot.lock().unwrap().clone().ok_or("the input did not start")?;
                Ok(Self { tx, shared, handle: Some(handle), input_channels, rate })
            }
            Ok(Err(e)) => {
                let _ = handle.join();
                Err(e)
            }
            Err(_) => Err("the input did not start".into()),
        }
    }

    /// Starts a take into `path`. `count_in` is in seconds; `stop_after` in frames.
    pub fn start(&self, path: PathBuf, count_in: u32, stop_after: Option<u64>) {
        let _ = self.tx.send(Cmd::Start { path, count_in, stop_after });
    }
    pub fn pause(&self) {
        let _ = self.tx.send(Cmd::Pause);
    }
    pub fn resume(&self) {
        let _ = self.tx.send(Cmd::Resume);
    }
    pub fn stop(&self) {
        let _ = self.tx.send(Cmd::Stop);
    }
    pub fn marker(&self) {
        let _ = self.tx.send(Cmd::Marker);
    }
    /// Ends the take and deletes it, without an event.
    pub fn discard(&self) {
        let _ = self.tx.send(Cmd::Discard);
    }
    pub fn set_monitor(&self, on: bool) {
        let _ = self.tx.send(Cmd::SetMonitor(on));
    }

    /// The current status; takes (resets) the peaks and clip flags gathered since last time.
    pub fn status(&self) -> Status {
        let mut s = self.shared.status.lock().unwrap().clone();
        s.peaks = self.shared.peaks.iter().map(|p| f32::from_bits(p.swap(0, Ordering::Relaxed))).collect();
        s.clipped = self.shared.clips.iter().map(|c| c.swap(false, Ordering::Relaxed)).collect();
        s
    }

    pub fn is_taking(&self) -> bool {
        !matches!(self.shared.status.lock().unwrap().phase, Phase::Armed)
    }
}

impl Drop for Recorder {
    fn drop(&mut self) {
        let _ = self.tx.send(Cmd::Disarm);
        if let Some(h) = self.handle.take() {
            let _ = h.join();
        }
    }
}

/// The take itself: maps input frames to take channels, counts in, writes, pauses, stops after
/// a length, keeps markers, and makes the monitor/tick signal. No device in here, so it is
/// tested by feeding it buffers.
struct TakeCore {
    rate: u32,
    in_ch: usize,
    take_ch: usize,
    mono: MonoSource,
    writer: Option<hound::WavWriter<BufWriter<fs::File>>>,
    path: PathBuf,
    count_in_total: u64,
    count_in_left: u64,
    paused: bool,
    frames: u64,
    since_flush: u64,
    stop_after: Option<u64>,
    markers: Vec<u64>,
    /// Sample index into the current tick and its frequency.
    tick: Option<(usize, f32)>,
}

impl TakeCore {
    fn new(rate: u32, in_ch: usize, take_ch: usize, mono: MonoSource) -> Self {
        Self {
            rate,
            in_ch: in_ch.max(1),
            take_ch: take_ch.max(1),
            mono,
            writer: None,
            path: PathBuf::new(),
            count_in_total: 0,
            count_in_left: 0,
            paused: false,
            frames: 0,
            since_flush: 0,
            stop_after: None,
            markers: Vec::new(),
            tick: None,
        }
    }

    fn running(&self) -> bool {
        self.writer.is_some()
    }

    fn phase(&self) -> Phase {
        if !self.running() {
            Phase::Armed
        } else if self.count_in_left > 0 {
            Phase::CountIn { seconds_left: self.count_in_left.div_ceil(self.rate as u64) as u32 }
        } else if self.paused {
            Phase::Paused
        } else {
            Phase::Recording
        }
    }

    fn start(&mut self, path: PathBuf, count_in: u32, stop_after: Option<u64>) -> Result<(), String> {
        if self.running() {
            return Ok(());
        }
        if let Some(dir) = path.parent() {
            fs::create_dir_all(dir).map_err(|e| format!("can't create the takes folder: {e}"))?;
        }
        let spec = hound::WavSpec { channels: self.take_ch as u16, sample_rate: self.rate, bits_per_sample: 32, sample_format: hound::SampleFormat::Float };
        self.writer = Some(hound::WavWriter::create(&path, spec).map_err(|e| format!("can't write the take: {e}"))?);
        self.path = path;
        self.count_in_total = count_in as u64 * self.rate as u64;
        self.count_in_left = self.count_in_total;
        self.paused = false;
        self.frames = 0;
        self.since_flush = 0;
        self.stop_after = stop_after.filter(|&n| n > 0);
        self.markers.clear();
        Ok(())
    }

    fn marker(&mut self) {
        if self.running() && self.count_in_left == 0 && self.markers.last() != Some(&self.frames) {
            self.markers.push(self.frames);
        }
    }

    /// One take frame from one input frame.
    fn map(&self, frame: &[f32], out: &mut [f32]) {
        if self.take_ch == 1 {
            let l = frame[0];
            let r = frame[1.min(self.in_ch - 1)];
            out[0] = match self.mono {
                MonoSource::Left => l,
                MonoSource::Right => r,
                MonoSource::Mix => 0.5 * (l + r),
            };
        } else {
            for (c, o) in out.iter_mut().enumerate() {
                *o = frame.get(c).copied().unwrap_or(0.0);
            }
        }
    }

    /// Feeds interleaved input. Appends the monitor signal (interleaved, `monitor_ch` channels)
    /// to `monitor_out` when `monitor` is on or a tick plays. Returns a stop reason when the
    /// take ended here.
    fn process(&mut self, input: &[f32], monitor: bool, monitor_ch: usize, monitor_out: &mut Vec<f32>) -> Result<Option<StopReason>, String> {
        let mut take = vec![0.0f32; self.take_ch];
        let mut stopped = None;
        for frame in input.chunks_exact(self.in_ch) {
            self.map(frame, &mut take);
            // Count-in: a tick at the start of each second.
            if self.running() && self.count_in_left > 0 {
                let elapsed = self.count_in_total - self.count_in_left;
                if elapsed % self.rate as u64 == 0 {
                    self.tick = Some((0, if elapsed == 0 { TICK_HZ_FIRST } else { TICK_HZ }));
                }
                self.count_in_left -= 1;
            } else if self.running() && !self.paused && stopped.is_none() {
                let w = self.writer.as_mut().expect("running");
                for &s in &take {
                    w.write_sample(s).map_err(|e| format!("can't write the take: {e}"))?;
                }
                self.frames += 1;
                self.since_flush += 1;
                if self.stop_after.is_some_and(|n| self.frames >= n) {
                    stopped = Some(StopReason::StopAfter);
                }
            }
            let tick = self.tick_sample();
            if monitor || tick != 0.0 {
                for c in 0..monitor_ch {
                    let s = if monitor { take[c.min(self.take_ch - 1)] } else { 0.0 };
                    monitor_out.push(s + tick);
                }
            }
        }
        if self.since_flush >= self.rate as u64 {
            self.since_flush = 0;
            if let Some(w) = self.writer.as_mut() {
                w.flush().map_err(|e| format!("can't write the take: {e}"))?;
            }
        }
        Ok(stopped)
    }

    fn tick_sample(&mut self) -> f32 {
        let Some((i, hz)) = self.tick else { return 0.0 };
        let len = (TICK_SECONDS * self.rate as f32) as usize;
        if i >= len {
            self.tick = None;
            return 0.0;
        }
        self.tick = Some((i + 1, hz));
        let t = i as f32 / self.rate as f32;
        // A quick fade in and out so the tick doesn't click at its edges.
        let edge = (len as f32 * 0.1).max(1.0);
        let env = (i as f32 / edge).min(1.0).min((len - i) as f32 / edge);
        TICK_LEVEL * env * (2.0 * std::f32::consts::PI * hz * t).sin()
    }

    /// Ends the take. `None` when none was running.
    fn finish(&mut self, reason: StopReason) -> Option<Result<Take, String>> {
        let w = self.writer.take()?;
        self.count_in_left = 0;
        self.tick = None;
        Some(match w.finalize() {
            Ok(()) => Ok(Take {
                path: std::mem::take(&mut self.path),
                rate: self.rate,
                channels: self.take_ch,
                frames: self.frames,
                markers: std::mem::take(&mut self.markers),
                reason,
            }),
            Err(e) => Err(format!("can't finish the take: {e}")),
        })
    }
}

mod capture {
    use super::*;
    use rodio::Source;
    use std::io::Read;
    use std::num::NonZero;
    use std::process::{Child, Command, Stdio};
    use std::time::{Duration, Instant};

    /// With no input data for this long, the input is taken as lost.
    const LOST_AFTER: Duration = Duration::from_secs(2);
    /// Arm fails when the input sends nothing for this long.
    const FIRST_DATA: Duration = Duration::from_millis(2500);

    /// Starts `pw-record` writing raw interleaved f32 to its stdout. It is told never to fall
    /// back to another input: a missing input must fail, not record the default microphone.
    /// A "<sink>.monitor" source is not a PipeWire node; it is the sink, captured with
    /// `stream.capture.sink`.
    fn spawn(settings: &ArmSettings, channels: usize) -> Result<Child, String> {
        let mut props = vec!["node.dont-fallback = true", "node.dont-reconnect = true", "node.name = shinui-recorder"];
        let mut cmd = Command::new("pw-record");
        cmd.args(["--raw", "--format", "f32", "--latency", "20ms"])
            .args(["--rate", &settings.rate.to_string(), "--channels", &channels.to_string()]);
        if !settings.device.is_empty() {
            let (target, monitor) = match settings.device.strip_suffix(".monitor") {
                Some(sink) => (sink, true),
                None => (settings.device.as_str(), false),
            };
            cmd.args(["--target", target]);
            if monitor {
                props.push("stream.capture.sink = true");
            }
        }
        cmd.args(["-P", &format!("{{ {} }}", props.join(" "))])
            .arg("-")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        cmd.spawn().map_err(|e| format!("can't start pw-record: {e}"))
    }

    /// Reads whole frames from `pw-record` and passes them on in chunks of about `PERIOD`.
    fn reader(mut out: impl Read, channels: usize, tx: Sender<Vec<f32>>) {
        let frame_bytes = channels * 4;
        let mut buf = vec![0u8; PERIOD * frame_bytes];
        let mut fill = 0;
        loop {
            match out.read(&mut buf[fill..]) {
                Ok(0) | Err(_) => return,
                Ok(n) => fill += n,
            }
            let whole = fill / frame_bytes * frame_bytes;
            if whole == 0 {
                continue;
            }
            let chunk: Vec<f32> = buf[..whole].chunks_exact(4).map(|b| f32::from_ne_bytes([b[0], b[1], b[2], b[3]])).collect();
            buf.copy_within(whole..fill, 0);
            fill -= whole;
            if tx.send(chunk).is_err() {
                return;
            }
        }
    }

    /// Plays monitoring and ticks: chunks from the capture thread, silence when none is waiting.
    struct MonitorSource {
        rx: Receiver<Vec<f32>>,
        chunk: Vec<f32>,
        pos: usize,
        channels: NonZero<u16>,
        rate: NonZero<u32>,
        stop: Arc<AtomicBool>,
    }

    impl Iterator for MonitorSource {
        type Item = rodio::Sample;
        fn next(&mut self) -> Option<rodio::Sample> {
            if self.pos >= self.chunk.len() {
                if self.stop.load(Ordering::Relaxed) {
                    return None;
                }
                // Keep latency bounded: when chunks pile up, skip to the newest. Only between
                // chunks, so frames never split across channels.
                while self.rx.len() > 3 {
                    let _ = self.rx.try_recv();
                }
                match self.rx.try_recv() {
                    Ok(c) => {
                        self.chunk = c;
                        self.pos = 0;
                    }
                    Err(_) => {
                        // Silence, one whole frame at a time.
                        self.chunk = vec![0.0; self.channels.get() as usize * 64];
                        self.pos = 0;
                    }
                }
            }
            let s = self.chunk.get(self.pos).copied().unwrap_or(0.0);
            self.pos += 1;
            Some(s)
        }
    }

    impl Source for MonitorSource {
        fn current_span_len(&self) -> Option<usize> {
            None
        }
        fn channels(&self) -> rodio::ChannelCount {
            self.channels
        }
        fn sample_rate(&self) -> rodio::SampleRate {
            self.rate
        }
        fn total_duration(&self) -> Option<Duration> {
            None
        }
    }

    struct MonitorOut {
        _sink: rodio::stream::MixerDeviceSink,
        tx: Sender<Vec<f32>>,
        stop: Arc<AtomicBool>,
    }

    impl Drop for MonitorOut {
        fn drop(&mut self) {
            self.stop.store(true, Ordering::Relaxed);
        }
    }

    fn open_monitor(channels: usize, rate: u32) -> Option<MonitorOut> {
        let mut sink = rodio::DeviceSinkBuilder::open_default_sink().ok()?;
        sink.log_on_drop(false);
        let (tx, rx) = crossbeam_channel::bounded(16);
        let stop = Arc::new(AtomicBool::new(false));
        sink.mixer().add(MonitorSource {
            rx,
            chunk: Vec::new(),
            pos: 0,
            channels: NonZero::new(channels as u16)?,
            rate: NonZero::new(rate)?,
            stop: stop.clone(),
        });
        Some(MonitorOut { _sink: sink, tx, stop })
    }

    pub(super) fn run(
        settings: ArmSettings,
        rx: Receiver<Cmd>,
        ready: Sender<Result<(u32, usize), String>>,
        slot: Arc<Mutex<Option<Arc<Shared>>>>,
        on_event: Box<dyn Fn(RecorderEvent) + Send>,
    ) {
        let rate = settings.rate;
        let in_ch = if settings.channels == 1 { 2 } else { settings.channels };
        let mut child = match spawn(&settings, in_ch) {
            Ok(c) => c,
            Err(e) => {
                let _ = ready.send(Err(e));
                return;
            }
        };
        let (data_tx, data_rx) = crossbeam_channel::bounded::<Vec<f32>>(64);
        let stdout = child.stdout.take().expect("piped");
        std::thread::Builder::new()
            .name("shinui-recorder-read".into())
            .spawn(move || reader(stdout, in_ch, data_tx))
            .ok();
        let first = match data_rx.recv_timeout(FIRST_DATA) {
            Ok(c) => c,
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                let _ = ready.send(Err("the input sent no audio".into()));
                return;
            }
        };
        let shared = Arc::new(Shared {
            status: Mutex::new(Status { phase: Phase::Armed, frames: 0, rate, peaks: vec![0.0; in_ch], clipped: vec![false; in_ch], alive: true }),
            peaks: (0..in_ch).map(|_| AtomicU32::new(0)).collect(),
            clips: (0..in_ch).map(|_| AtomicBool::new(false)).collect(),
        });
        *slot.lock().unwrap() = Some(shared.clone());
        let _ = ready.send(Ok((rate, in_ch)));

        let mut core = TakeCore::new(rate, in_ch, settings.channels, settings.mono_source);
        let mut monitor = settings.monitor;
        let monitor_ch = settings.channels.min(2);
        let mut out: Option<MonitorOut> = None;
        let mut pending = Some(first);
        let mut mon_chunk = Vec::with_capacity(PERIOD * 2);
        let mut last_data = Instant::now();
        let mut disarmed = false;

        let deliver = |core: &mut TakeCore, reason: StopReason| {
            if let Some(r) = core.finish(reason) {
                // Stopped before anything was written (during the count-in): no take.
                if let Ok(t) = &r {
                    if t.frames == 0 {
                        let _ = fs::remove_file(&t.path);
                        return;
                    }
                }
                on_event(match r {
                    Ok(t) => RecorderEvent::TakeDone(t),
                    Err(e) => RecorderEvent::TakeFailed(e),
                });
            }
        };

        'outer: loop {
            while let Ok(cmd) = rx.try_recv() {
                match cmd {
                    Cmd::Start { path, count_in, stop_after } => {
                        if let Err(e) = core.start(path, count_in, stop_after) {
                            on_event(RecorderEvent::TakeFailed(e));
                        }
                    }
                    Cmd::Pause => core.paused = core.running(),
                    Cmd::Resume => core.paused = false,
                    Cmd::Stop => deliver(&mut core, StopReason::User),
                    Cmd::Discard => {
                        if let Some(Ok(t)) = core.finish(StopReason::User) {
                            let _ = fs::remove_file(t.path);
                        }
                    }
                    Cmd::Marker => core.marker(),
                    Cmd::SetMonitor(on) => monitor = on,
                    Cmd::Disarm => {
                        deliver(&mut core, StopReason::User);
                        disarmed = true;
                        break 'outer;
                    }
                }
            }
            let chunk = match pending.take().map(Ok).unwrap_or_else(|| data_rx.recv_timeout(Duration::from_millis(100))) {
                Ok(c) => c,
                Err(crossbeam_channel::RecvTimeoutError::Timeout) => {
                    if last_data.elapsed() > LOST_AFTER {
                        break 'outer;
                    }
                    continue;
                }
                Err(crossbeam_channel::RecvTimeoutError::Disconnected) => break 'outer,
            };
            last_data = Instant::now();
            let data = &chunk[..];
            for frame in data.chunks_exact(in_ch) {
                for (c, &s) in frame.iter().enumerate() {
                    let a = s.abs();
                    if a > f32::from_bits(shared.peaks[c].load(Ordering::Relaxed)) {
                        shared.peaks[c].store(a.to_bits(), Ordering::Relaxed);
                    }
                    if a >= CLIP {
                        shared.clips[c].store(true, Ordering::Relaxed);
                    }
                }
            }
            mon_chunk.clear();
            let ticking = core.count_in_left > 0 || core.tick.is_some();
            let result = core.process(data, monitor, monitor_ch, &mut mon_chunk);
            if (monitor || ticking) && out.is_none() {
                out = open_monitor(monitor_ch, rate);
            }
            if !monitor && !ticking && core.tick.is_none() {
                // Nothing to play: release the output.
                out = None;
            }
            if let Some(o) = &out {
                if !mon_chunk.is_empty() {
                    let _ = o.tx.try_send(std::mem::take(&mut mon_chunk));
                    mon_chunk.reserve(PERIOD * 2);
                }
            }
            match result {
                Ok(Some(reason)) => deliver(&mut core, reason),
                Ok(None) => {}
                Err(e) => {
                    let _ = core.finish(StopReason::User);
                    on_event(RecorderEvent::TakeFailed(e));
                }
            }
            let mut st = shared.status.lock().unwrap();
            st.phase = core.phase();
            st.frames = core.frames;
        }
        // The loop ends on Disarm or a lost input.
        let _ = child.kill();
        let _ = child.wait();
        if !disarmed {
            if core.running() {
                deliver(&mut core, StopReason::InputLost);
            } else {
                on_event(RecorderEvent::InputLost);
            }
        }
        let mut st = shared.status.lock().unwrap();
        st.phase = Phase::Armed;
        st.alive = false;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("shinui-rec-test-{}-{name}", std::process::id()));
        let _ = fs::create_dir_all(&d);
        d.join("take.wav")
    }

    fn stereo(frames: usize, l: f32, r: f32) -> Vec<f32> {
        (0..frames).flat_map(|_| [l, r]).collect()
    }

    #[test]
    fn mono_sources_pick_left_right_or_mix() {
        for (src, want) in [(MonoSource::Left, 0.2), (MonoSource::Right, 0.6), (MonoSource::Mix, 0.4)] {
            let path = tmp(&format!("{src:?}"));
            let mut core = TakeCore::new(1000, 2, 1, src);
            core.start(path.clone(), 0, None).unwrap();
            core.process(&stereo(10, 0.2, 0.6), false, 1, &mut Vec::new()).unwrap();
            let t = core.finish(StopReason::User).unwrap().unwrap();
            let (planes, rate) = read_take(&t.path).unwrap();
            assert_eq!((planes.len(), planes[0].len(), rate), (1, 10, 1000));
            assert!((planes[0][3] - want).abs() < 1e-6, "{src:?}");
        }
    }

    #[test]
    fn count_in_pause_stop_after_and_markers() {
        let path = tmp("flow");
        let mut core = TakeCore::new(100, 2, 2, MonoSource::Left);
        core.start(path, 1, Some(150)).unwrap();
        let mut mon = Vec::new();
        // One second of count-in: nothing written, but ticks go to the output.
        core.process(&stereo(100, 0.5, 0.5), false, 2, &mut mon).unwrap();
        assert_eq!(core.frames, 0);
        assert!(!mon.is_empty(), "the count-in ticks");
        assert_eq!(core.phase(), Phase::Recording);
        core.process(&stereo(50, 0.5, 0.5), false, 2, &mut Vec::new()).unwrap();
        core.marker();
        core.paused = true;
        core.process(&stereo(500, 0.5, 0.5), false, 2, &mut Vec::new()).unwrap();
        assert_eq!(core.frames, 50, "nothing is written while paused");
        core.paused = false;
        let stop = core.process(&stereo(200, 0.5, 0.5), false, 2, &mut Vec::new()).unwrap();
        assert_eq!(stop, Some(StopReason::StopAfter));
        let t = core.finish(StopReason::StopAfter).unwrap().unwrap();
        assert_eq!((t.frames, t.markers.clone()), (150, vec![50]));
        assert_eq!(read_take(&t.path).unwrap().0[1].len(), 150);
    }

    #[test]
    fn a_take_is_readable_before_it_is_finished() {
        let path = tmp("crash");
        let mut core = TakeCore::new(100, 2, 2, MonoSource::Left);
        core.start(path.clone(), 0, None).unwrap();
        core.process(&stereo(250, 0.1, 0.1), false, 2, &mut Vec::new()).unwrap();
        // Not finished: as after a crash. The header was rewritten at the last flush.
        let (planes, _) = read_take(&path).unwrap();
        assert_eq!(planes[0].len(), 250);
        std::mem::forget(core.writer.take());
    }

    #[test]
    fn parses_pactl_sources() {
        let json = br#"[{"name":"mic","description":"Built-in mic","sample_specification":"s16le 1ch 44100Hz"}]"#;
        assert_eq!(parse_sources(json), vec![InputDevice { id: "mic".into(), name: "Built-in mic".into(), rate: 44100, channels: 1 }]);
    }
}
