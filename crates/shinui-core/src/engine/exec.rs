//! Running one node: the [`NodeExecutor`] trait and the real implementation over the backends.
//!
//! The scheduler hands a node and its input values to an executor on a pool thread. Tests use
//! fake executors; [`RealExecutor`] runs CDP, Praat, Airwindows and the native combiners with
//! the same rules tui-wave applied (copied as behaviour, see design note §2):
//! - automation curves (`EnvelopeRef`) are projected onto the node's real input duration;
//! - extra inputs of a multi-input process are resampled to the main input's rate;
//! - a run that returns no samples is an error, not silent empty audio;
//! - Praat timeouts: unbounded for interactive scripts, longer for drawings.
//!
//! Errors stay structured (`NodeError`); the wording users see is the UI's job (M1 step 9).

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use crate::cdp::runner::{CdpError, Job as CdpJob, JobPurpose};
use crate::engine::backends::{run_airwindows, run_cdp, run_praat};
use crate::engine::graph::{InputSource, NodeKind, ProcessNode};
use crate::engine::pool::{TaskCtx, PRAAT_SHARED_LANE};
use crate::engine::spectral::{self, SpectralValue};
use crate::engine::graph::param_inlets;
use crate::engine::value::{AudioValue, CurveValue, FormantValue, NodeOutput, Notice, SideOutputs, Value};
use crate::model::cdp::pipeline::{plan_curve_transform_job, plan_extract_formants, plan_extract_pitch_curve, plan_oneform_get, FormantExtractionMode};
use crate::model::formant::FormantBufferKind;
use crate::model::cdp::def::{Backend, IoKind, ParamValue, ProcessDef};
use crate::model::cdp::envelope_bank::{BankError, EnvelopeBank};
use crate::model::cdp::native;
use crate::model::cdp::pipeline::{plan_job, InputSpec, PlanError, PvocSettings};
use crate::praat::PraatError;

/// Where the external programs are.
#[derive(Debug, Clone, PartialEq)]
pub struct ExecConfig {
    pub cdp_dir: PathBuf,
    /// As configured (`praat`, or a path); resolved with `praat::praat_bin_for`.
    pub praat_bin: String,
    pub audiotools_dir: PathBuf,
    /// shinui's Praat state folder (Python venv, prefs).
    pub praat_state_dir: PathBuf,
}

/// One node to run, with its inputs in inlet order.
#[derive(Debug, Clone)]
pub struct NodeTask {
    pub kind: NodeKind,
    pub def: Option<ProcessDef>,
    pub inputs: Vec<Value>,
    pub envelopes: EnvelopeBank,
    pub purpose: JobPurpose,
    /// FFT settings for formant extraction, or the sizes that disagree: see
    /// `Graph::formant_pvoc`.
    pub formant_pvoc: Result<PvocSettings, Vec<u32>>,
}

/// Why a node run failed.
#[derive(Debug)]
pub enum NodeError {
    Cancelled,
    /// The CDP folder isn't usable (message from `cdp::validate_cdp_dir`).
    CdpSetup(String),
    /// Praat or praatAudioTools isn't usable (message from the core's checks).
    PraatSetup(String),
    Plan(PlanError),
    Cdp(CdpError),
    /// A process that needs shinui's CDP fixes failed on a CDP without them.
    OldCdp(CdpError),
    Praat(PraatError),
    Airwindows(crate::airwindows::runner::Error),
    Envelope(BankError),
    /// Loading an input file failed.
    Input(String),
    /// The run finished without error but returned no samples.
    NoAudio,
    /// Something this engine doesn't run yet (named), or a graph that reached the executor in a
    /// shape validation should have refused.
    Unsupported(String),
    /// The run panicked (a bug); the message is the panic's.
    Panicked(String),
    /// The input's channel count doesn't suit the process (message from
    /// `ProcessDef::input_source_channels`).
    Channels(String),
    /// A mono-or-stereo process got more than two channels: the node window offers to put the
    /// Mix Multichannel to Stereo node in front of it (decided 2026-12-09).
    TooManyChannels(String),
    /// A photo sonifier without its picture.
    MissingPhoto,
    /// CDP found no pitch in the audio (M1′ L).
    NoPitch,
    /// A curve transform on a curve with no CDP pitch file behind it (loaded or typed).
    CurveNeedsTemplate,
    /// A required row is empty; the row's own note ("Choose a folder for Folder.").
    Required(String),
    /// A formant node feeds Put nodes analysed at these different FFT sizes (ascending).
    FormantFftMismatch(Vec<u32>),
}

pub type NodeResult = Result<NodeOutput, Arc<NodeError>>;

pub trait NodeExecutor: Send + Sync + 'static {
    /// The pool lane this task must run in, if any (see `pool::PRAAT_SHARED_LANE`).
    fn lane(&self, task: &NodeTask) -> Option<&'static str>;
    fn run(&self, task: &NodeTask, ctx: &TaskCtx) -> Result<NodeOutput, NodeError>;
}

pub struct RealExecutor {
    pub config: ExecConfig,
}

impl NodeExecutor for RealExecutor {
    /// Every Praat run goes in the shared-writes lane for now: about 60 scripts write to places
    /// all Praat runs share, and the converter doesn't flag them yet (PLAN.md, M1). Interim.
    fn lane(&self, task: &NodeTask) -> Option<&'static str> {
        task.def.as_ref().filter(|d| d.backend() == Backend::Praat).map(|_| PRAAT_SHARED_LANE)
    }

    fn run(&self, task: &NodeTask, ctx: &TaskCtx) -> Result<NodeOutput, NodeError> {
        let out = match &task.kind {
            NodeKind::Input(InputSource::File(path)) => {
                let doc = crate::model::io::load_audio(path).map_err(|e| NodeError::Input(e.to_string()))?;
                let audio = AudioValue {
                    channels: Arc::new(doc.channels.to_vec()),
                    sample_rate: doc.sample_rate,
                    head_tail_marks: doc.head_tail_marks.clone(),
                    markers: Vec::new(),
                    tail_frames: 0,
                    name: path.file_stem().map(|s| s.to_string_lossy().into_owned()),
                };
                plain(Value::Audio(audio))
            }
            NodeKind::Input(InputSource::CurveFile(path)) => {
                let c = crate::model::curve::load_curve(path).map_err(|e| NodeError::Input(e.to_string()))?;
                let len_secs = c.points.last().map_or(0.0, |p| p.0);
                plain(Value::Curve(CurveValue { points: Arc::new(c.points), template: None, len_secs }))
            }
            NodeKind::ExtractPitch => {
                let audio = audio_input(task, 0)?;
                self.check_cdp()?;
                plain(Value::Curve(self.extract_pitch(audio, task.purpose, ctx)?))
            }
            NodeKind::ExtractFormants { mode } => {
                let pvoc = task.formant_pvoc.clone().map_err(NodeError::FormantFftMismatch)?;
                let audio = audio_input(task, 0)?;
                self.check_cdp()?;
                let bytes = self.extract_formants(audio, *mode, &pvoc, task.purpose, ctx)?;
                plain(Value::Formants(FormantValue { kind: FormantBufferKind::Formant, bytes: Arc::new(bytes) }))
            }
            NodeKind::FormantSnapshot { secs } => {
                let pvoc = task.formant_pvoc.clone().map_err(NodeError::FormantFftMismatch)?;
                self.check_cdp()?;
                // From formant data as it is, or from audio (pitch bands, 8, as tui-wave).
                let (bytes, len, rate) = match task.inputs.first() {
                    Some(Value::Formants(f)) => {
                        let len = crate::model::formant::read_formant_duration_secs(&f.bytes).unwrap_or(f64::MAX);
                        (f.bytes.as_ref().clone(), len, 44_100)
                    }
                    _ => {
                        let audio = audio_input(task, 0)?;
                        (self.extract_formants(audio, FormantExtractionMode::PitchWise(8), &pvoc, task.purpose, ctx)?, audio.duration_secs(), audio.sample_rate)
                    }
                };
                let at = secs.clamp(0.0, len);
                let job = CdpJob { id: 0, cdp_dir: self.config.cdp_dir.clone(), planned: plan_oneform_get(&bytes, at), inputs: Vec::new(), input_sample_rate: rate, purpose: task.purpose };
                let out = run_cdp(&job, ctx).map_err(cdp_err)?;
                let snap = out.formant_buffer_bytes.ok_or_else(|| NodeError::Unsupported("oneform get returned nothing".into()))?;
                plain(Value::Formants(FormantValue { kind: FormantBufferKind::Snapshot, bytes: Arc::new(snap) }))
            }
            NodeKind::PadSilence { specs } => {
                let audio = audio_input(task, 0)?;
                plain(Value::Audio(pad_silence(audio, specs)))
            }
            NodeKind::Input(_) | NodeKind::Output(_) => {
                return Err(NodeError::Unsupported("buffer inputs and outputs are handled by the scheduler".into()))
            }
            NodeKind::Analyse { pvoc } => {
                let audio = audio_input(task, 0)?;
                self.check_cdp()?;
                let job = spectral::analyse_job(0, self.config.cdp_dir.clone(), &audio.channels, audio.sample_rate, *pvoc, task.purpose);
                let out = run_cdp(&job, ctx).map_err(cdp_err)?;
                plain(Value::Spectral(spectral::analyse_value(out, &audio.channels, audio.sample_rate, *pvoc)))
            }
            NodeKind::Resynthesise => {
                let spec = spectral_input(task, 0)?;
                self.check_cdp()?;
                let out = run_cdp(&spectral::resynthesise_job(0, self.config.cdp_dir.clone(), spec, task.purpose), ctx).map_err(cdp_err)?;
                let mut side = SideOutputs::default();
                if out.lane_pad_samples > 0 {
                    side.notices.push(Notice::LanePadded { frames: out.lane_pad_samples });
                }
                let rate = out.sample_rate;
                let channels = out.results.into_iter().next().unwrap_or_default();
                NodeOutput { value: Value::Audio(AudioValue::new(channels, rate)), side }
            }
            NodeKind::Process(p) => {
                let def = task.def.as_ref().ok_or_else(|| NodeError::Unsupported(format!("unknown process {}", p.key)))?;
                self.run_process(task, p, def, ctx)?
            }
        };
        let empty = match &out.value {
            Value::Curve(c) => c.points.is_empty(),
            Value::Formants(f) => f.bytes.is_empty(),
            Value::Empty => true,
            Value::Audio(a) => !a.has_audio(),
            Value::AudioSet(items) => items.is_empty() || items.iter().all(|a| !a.has_audio()),
            Value::Spectral(s) => s.lanes.is_empty() || s.lanes.iter().all(Vec::is_empty),
        };
        if empty {
            return Err(NodeError::NoAudio);
        }
        Ok(out)
    }
}

/// How many of a process node's inlets are audio or spectral (the rest feed parameters).
fn process_io_inlets(def: &ProcessDef, p: &ProcessNode) -> usize {
    crate::engine::graph::process_ports(crate::engine::graph::NodeId(0), p, def).map_or(0, |ports| ports.inlets.len() - param_inlets(def).len())
}

fn plain(value: Value) -> NodeOutput {
    NodeOutput { value, side: SideOutputs::default() }
}

fn cdp_err(e: CdpError) -> NodeError {
    match e {
        CdpError::Cancelled => NodeError::Cancelled,
        other => NodeError::Cdp(other),
    }
}

fn audio_input(task: &NodeTask, i: usize) -> Result<&AudioValue, NodeError> {
    task.inputs.get(i).and_then(Value::audio).ok_or_else(|| NodeError::Unsupported(format!("inlet {i} has no audio")))
}

fn spectral_input(task: &NodeTask, i: usize) -> Result<&SpectralValue, NodeError> {
    task.inputs.get(i).and_then(Value::spectral).ok_or_else(|| NodeError::Unsupported(format!("inlet {i} has no spectral data")))
}

/// Brings `audio` to `rate` (the main input's), as tui-wave's `chain_audio_at_rate`.
fn at_rate(audio: &AudioValue, rate: u32) -> Vec<Vec<f32>> {
    if audio.sample_rate == rate || audio.sample_rate == 0 || rate == 0 {
        return audio.channels.as_ref().clone();
    }
    crate::commands::resample::resample_channels(&audio.channels, f64::from(rate) / f64::from(audio.sample_rate))
}

/// Linear interpolation over breakpoints (tui-wave's `interp_cdp_envelope`).
fn interp(points: &[(f64, f64)], t: f64) -> f64 {
    let Some(&(first_t, first_v)) = points.first() else { return 0.0 };
    if t <= first_t {
        return first_v;
    }
    let Some(&(last_t, last_v)) = points.last() else { return first_v };
    if t >= last_t {
        return last_v;
    }
    for pair in points.windows(2) {
        let ((t0, v0), (t1, v1)) = (pair[0], pair[1]);
        if t >= t0 && t <= t1 {
            return if t1 > t0 { v0 + (v1 - v0) * (t - t0) / (t1 - t0) } else { v0 };
        }
    }
    last_v
}

/// Times given as fractions of the input, in seconds of `duration`.
fn project_times(value: &ParamValue, column: Option<usize>, duration: f64) -> ParamValue {
    match value {
        ParamValue::List(times) => ParamValue::List(times.iter().map(|t| t * duration).collect()),
        ParamValue::MarkerTimeList(marks) => ParamValue::MarkerTimeList(marks.iter().map(|&(m, t)| (m, t * duration)).collect()),
        ParamValue::Table(rows) => ParamValue::Table(
            rows.iter()
                .map(|row| row.iter().enumerate().map(|(c, &x)| if Some(c) == column { x * duration } else { x }).collect())
                .collect(),
        ),
        ParamValue::Breakpoints(points) => ParamValue::Breakpoints(points.iter().map(|&(t, v)| (t * duration, v)).collect()),
        // A length given as a fraction of the input (a setting whose range scales with it).
        ParamValue::Number(x) => ParamValue::Number(x * duration),
        other => other.clone(),
    }
}

/// Replaces every `EnvelopeRef` with breakpoints projected onto `duration` seconds, and every
/// `RelativeTimes` with its times in seconds of `duration`.
pub fn resolve_values(values: &[ParamValue], bank: &EnvelopeBank, duration: f64) -> Result<Vec<ParamValue>, NodeError> {
    values
        .iter()
        .map(|v| match v {
            ParamValue::EnvelopeRef(r) => bank.resolve(r, duration).map(ParamValue::Breakpoints).map_err(NodeError::Envelope),
            ParamValue::RelativeTimes { value, column } => Ok(project_times(value, *column, duration)),
            other => Ok(other.clone()),
        })
        .collect()
}

impl RealExecutor {
    fn check_cdp(&self) -> Result<(), NodeError> {
        crate::cdp::validate_cdp_dir(&self.config.cdp_dir).map_err(NodeError::CdpSetup)
    }

    /// CDP's pitch track of the first channel, keeping its binary pitch file for transforms.
    /// Frames with no pitch come back as 0 Hz.
    fn extract_pitch(&self, audio: &AudioValue, purpose: JobPurpose, ctx: &TaskCtx) -> Result<CurveValue, NodeError> {
        let first = audio.channels.first().cloned().unwrap_or_default();
        let job = CdpJob { id: 0, cdp_dir: self.config.cdp_dir.clone(), planned: plan_extract_pitch_curve(&PvocSettings::default()), inputs: vec![vec![first]], input_sample_rate: audio.sample_rate, purpose };
        let out = run_cdp(&job, ctx).map_err(|e| match e {
            CdpError::Cancelled => NodeError::Cancelled,
            other if format!("{other:?}").contains("No valid pitch") => NodeError::NoPitch,
            other => NodeError::Cdp(other),
        })?;
        let points: Vec<(f64, f64)> = out.curve_points.unwrap_or_default().into_iter().map(|(t, hz)| (t, hz.max(0.0))).collect();
        if !points.iter().any(|p| p.1 > 0.0) {
            return Err(NodeError::NoPitch);
        }
        Ok(CurveValue { points: Arc::new(points), template: out.curve_binary_template.map(Arc::new), len_secs: audio.duration_secs() })
    }

    /// `distwarp` is in shinui's CDP build only from the first version with every fix, so its
    /// absence tells an older CDP.
    fn process_err(&self, def: &ProcessDef, e: CdpError) -> NodeError {
        let needs_fixes = def.cdp_layout.as_ref().is_some_and(|l| l.needs_cdp_fixes);
        match cdp_err(e) {
            NodeError::Cdp(e) if needs_fixes && !self.config.cdp_dir.join(format!("distwarp{}", std::env::consts::EXE_SUFFIX)).exists() => NodeError::OldCdp(e),
            other => other,
        }
    }

    /// `formants get` on the first channel.
    fn extract_formants(&self, audio: &AudioValue, mode: FormantExtractionMode, pvoc: &PvocSettings, purpose: JobPurpose, ctx: &TaskCtx) -> Result<Vec<u8>, NodeError> {
        let first = audio.channels.first().cloned().unwrap_or_default();
        let job = CdpJob { id: 0, cdp_dir: self.config.cdp_dir.clone(), planned: plan_extract_formants(pvoc, mode), inputs: vec![vec![first]], input_sample_rate: audio.sample_rate, purpose };
        let out = run_cdp(&job, ctx).map_err(cdp_err)?;
        out.formant_buffer_bytes.ok_or_else(|| NodeError::Unsupported("formants get returned nothing".into()))
    }

    /// A curve → curve process (CDP's repitch transforms).
    fn run_curve_transform(&self, task: &NodeTask, def: &ProcessDef, values: &[ParamValue], ctx: &TaskCtx) -> Result<NodeOutput, NodeError> {
        let c = task.inputs.first().and_then(Value::curve).ok_or_else(|| NodeError::Unsupported("inlet 0 has no pitch curve".into()))?;
        let template = c.template.as_ref().ok_or(NodeError::CurveNeedsTemplate)?;
        self.check_cdp()?;
        let planned = plan_curve_transform_job(def, values, template, &c.points).map_err(NodeError::Plan)?;
        let job = CdpJob { id: 0, cdp_dir: self.config.cdp_dir.clone(), planned, inputs: Vec::new(), input_sample_rate: 44_100, purpose: task.purpose };
        let out = run_cdp(&job, ctx).map_err(cdp_err)?;
        let points = out.curve_points.ok_or_else(|| NodeError::Unsupported("the transform returned no curve".into()))?;
        Ok(plain(Value::Curve(CurveValue { points: Arc::new(points), template: out.curve_binary_template.map(Arc::new).or_else(|| c.template.clone()), len_secs: c.len_secs })))
    }

    fn run_process(&self, task: &NodeTask, p: &ProcessNode, def: &ProcessDef, ctx: &TaskCtx) -> Result<NodeOutput, NodeError> {
        let duration = match task.inputs.first() {
            Some(Value::Audio(a)) => a.duration_secs(),
            Some(Value::Spectral(s)) => s.len_samples as f64 / f64::from(s.sample_rate.max(1)),
            _ => 0.0,
        };
        let mut values = resolve_values(&p.values, &task.envelopes, duration)?;
        if let Some(note) = def.missing_required(&values) {
            return Err(NodeError::Required(note.to_string()));
        }
        // Inlets for parameters come after the audio or spectral ones (M1′ L): a curve replaces
        // a pitch-curve parameter's own, stretched to this input's length; formant data goes
        // to CDP as the file the parameter names.
        let extra = param_inlets(def);
        let io = task.inputs.len().min(process_io_inlets(def, p));
        let mut binary_inputs: Vec<(String, Vec<u8>)> = Vec::new();
        for (k, (param, _, _)) in extra.iter().enumerate() {
            match task.inputs.get(io + k) {
                Some(Value::Curve(c)) => {
                    let scale = if c.len_secs > 0.0 && duration > 0.0 { duration / c.len_secs } else { 1.0 };
                    values[*param] = ParamValue::Breakpoints(c.points.iter().map(|&(t, hz)| (t * scale, hz)).collect());
                }
                Some(Value::Formants(f)) => {
                    if let crate::model::cdp::def::ParamKind::FormantBufferRef { relative_name, .. } = &def.params[*param].kind {
                        binary_inputs.push((relative_name.clone(), f.bytes.as_ref().clone()));
                    }
                }
                _ => {}
            }
        }
        let trimmed;
        let task = if io < task.inputs.len() {
            trimmed = NodeTask { inputs: task.inputs[..io].to_vec(), ..task.clone() };
            &trimmed
        } else {
            task
        };
        if def.input == IoKind::Curve {
            return self.run_curve_transform(task, def, &values, ctx);
        }
        // The channel-width demand some processes make of their input (tui-wave checked it
        // before enabling Apply; here it is an error rather than a silent fallback).
        if let Some(Value::Audio(a)) = task.inputs.first() {
            if let Some(Err(reason)) = def.input_source_channels(a.channels.len()) {
                use crate::model::cdp::def::InputChannels;
                let too_many = matches!(def.input_channels, Some(InputChannels::MonoOrStereo | InputChannels::MonoFromStereo)) && a.channels.len() > 2;
                return Err(if too_many { NodeError::TooManyChannels(reason) } else { NodeError::Channels(reason) });
            }
        }

        let mixed;
        let task = if def.input_channels == Some(crate::model::cdp::def::InputChannels::MonoFromStereo) {
            mixed = NodeTask { inputs: task.inputs.iter().map(mixed_to_mono).collect(), ..task.clone() };
            &mixed
        } else {
            task
        };

        match def.backend() {
            Backend::Cdp if matches!(def.input, IoKind::Ana | IoKind::DualAna) => {
                self.check_cdp()?;
                let inputs: Vec<&SpectralValue> = (0..task.inputs.len()).map(|i| spectral_input(task, i)).collect::<Result<_, _>>()?;
                let mut job = spectral::spectral_job(0, self.config.cdp_dir.clone(), def, &values, &inputs, task.purpose).map_err(NodeError::Plan)?;
                job.planned.binary_input_files.extend(binary_inputs);
                let out = run_cdp(&job, ctx).map_err(|e| self.process_err(def, e))?;
                Ok(plain(Value::Spectral(spectral::spectral_value(out, inputs[0]))))
            }
            Backend::Cdp => self.run_cdp_audio(task, def, &values, binary_inputs, ctx),
            Backend::Praat => self.run_praat_process(task, p, def, &values, ctx),
            Backend::Airwindows => run_airwindows_process(task, def, &values, ctx),
            Backend::Native => run_native(task, def, &values),
            Backend::Builtin => run_builtin(task, def, &values),
        }
    }

    fn run_cdp_audio(&self, task: &NodeTask, def: &ProcessDef, values: &[ParamValue], binary_inputs: Vec<(String, Vec<u8>)>, ctx: &TaskCtx) -> Result<NodeOutput, NodeError> {
        self.check_cdp()?;
        let audios: Vec<&AudioValue> = (0..task.inputs.len()).map(|i| audio_input(task, i)).collect::<Result<_, _>>()?;
        let rate = audios.first().map_or(44_100, |a| a.sample_rate);
        let inputs: Vec<Vec<Vec<f32>>> = audios.iter().map(|a| at_rate(a, rate)).collect();
        let specs: Vec<InputSpec> = audios
            .iter()
            .zip(&inputs)
            .enumerate()
            .map(|(i, (a, ch))| InputSpec {
                // Only the main input carries head/tail marks (the DISTMORE marklist).
                head_tail_marks: if i == 0 { a.head_tail_marks.clone() } else { Vec::new() },
                channels: ch.len(),
                sample_rate: rate,
                len_samples: ch.first().map_or(0, Vec::len),
            })
            .collect();
        let mut planned = plan_job(def, values, &specs, &PvocSettings::default()).map_err(NodeError::Plan)?;
        planned.binary_input_files.extend(binary_inputs);
        let job = CdpJob { id: 0, cdp_dir: self.config.cdp_dir.clone(), planned, inputs, input_sample_rate: rate, purpose: task.purpose };
        let out = run_cdp(&job, ctx).map_err(|e| self.process_err(def, e))?;
        let mut side = SideOutputs { sidecar: out.sidecar_bytes.filter(|b| !b.is_empty()), ..SideOutputs::default() };
        if let Some(db) = out.clip_headroom_reduction_db {
            side.notices.push(Notice::ClipHeadroom { db });
        }
        if out.lane_pad_samples > 0 {
            side.notices.push(Notice::LanePadded { frames: out.lane_pad_samples });
        }
        let value = if def.output == IoKind::WavGlob {
            Value::AudioSet(out.results.into_iter().map(|c| AudioValue::new(c, out.sample_rate)).collect())
        } else {
            Value::Audio(AudioValue::new(out.results.into_iter().next().unwrap_or_default(), out.sample_rate))
        };
        Ok(NodeOutput { value, side })
    }

    fn run_praat_process(
        &self,
        task: &NodeTask,
        p: &ProcessNode,
        def: &ProcessDef,
        values: &[ParamValue],
        ctx: &TaskCtx,
    ) -> Result<NodeOutput, NodeError> {
        let c = &self.config;
        crate::praat::validate_audiotools_dir(&c.audiotools_dir).map_err(NodeError::PraatSetup)?;
        crate::praat::probe_praat(&c.praat_bin).map_err(NodeError::PraatSetup)?;
        if crate::model::praat::praat_uses_cdp_engine(def) {
            self.check_cdp()?;
        }
        let audios: Vec<&AudioValue> = (0..task.inputs.len()).map(|i| audio_input(task, i)).collect::<Result<_, _>>()?;
        let rate = audios.first().map_or(44_100, |a| a.sample_rate);
        let inputs: Vec<Vec<Vec<f32>>> = audios.iter().map(|a| at_rate(a, rate)).collect();

        // Script playback is silenced (decided 2026-12-07): every "Play…" toggle runs off, so a
        // script never plays over shinui's own preview. (A few scripts call Play with no toggle;
        // see PLAN.md.)
        let values: Vec<ParamValue> = def
            .params
            .iter()
            .zip(values)
            .map(|(p, v)| if is_play_toggle(p) { ParamValue::Toggle(false) } else { v.clone() })
            .collect();
        let values = &values[..];
        let interpreter = crate::praat::runner::python_venv_interpreter(&c.praat_state_dir);
        let mut planned = crate::model::praat::plan_praat_job_with(def, values, &c.audiotools_dir, interpreter.as_deref(), inputs.len())
            .map_err(|e| NodeError::PraatSetup(e.to_string()))?;
        planned.set_cdp_dir(&c.cdp_dir.to_string_lossy());
        // shinui's markers in the range, in seconds from its start (Peephole Montage).
        if def.praat_marker_input {
            let first = audios.first();
            let text: String = first
                .map(|a| a.markers.iter().map(|&m| format!("{}\n", m as f64 / f64::from(a.sample_rate.max(1)))).collect())
                .unwrap_or_default();
            planned.staged.push(("marks.txt".to_string(), text.into_bytes()));
        }
        // The inputs' file names, for the driver to rename them in Praat (Rhythmic Imprinting).
        if def.praat_name_inputs {
            for (i, a) in audios.iter().enumerate() {
                if let Some(n) = &a.name {
                    planned.staged.push((format!("input_name_{}.txt", i + 1), n.clone().into_bytes()));
                }
            }
        }

        // Each job gets its own prefs folder (holding the plugin link), so jobs never share one.
        let prefs_root = PrefsDir::new()?;
        // A run whose effect is outside its result (PlayMultichannel's playback, as long as the
        // selection) has no limit either; Stop ends it (decided 2026-12-13).
        let timeout = if def.interactive || def.praat_uncached {
            Duration::MAX
        } else if planned.picture_name.is_some() {
            crate::praat::DRAWING_TIMEOUT
        } else {
            crate::praat::DEFAULT_TIMEOUT
        };
        let photo_path = match (planned.photo_input, &p.files.photo) {
            (true, Some(path)) => Some(path.clone()),
            (true, None) => return Err(NodeError::MissingPhoto),
            (false, _) => None,
        };
        let job = crate::praat::PraatJob {
            id: 0,
            praat_bin: crate::praat::praat_bin_for(&c.praat_bin),
            prefs_dir: crate::praat::runner::prepare_prefs_dir(&prefs_root.0, &c.audiotools_dir),
            python_venv_bin: crate::praat::runner::python_venv_bin(&c.praat_state_dir),
            state_dir: Some(c.praat_state_dir.clone()),
            // The helper's log line as the job's progress (Wave Gesture Path Performer's
            // countdown, decided 2026-12-13).
            live_log: def.praat_live_log.clone().map(|(name, prefix)| {
                let ctx = ctx.clone();
                let report: crate::praat::runner::LiveLog = std::sync::Arc::new(move |line: String| ctx.progress(line, None));
                (name, prefix, report)
            }),
            timeout,
            // Past the limit the job reports "overdue" and keeps running; the user decides.
            ask_on_timeout: true,
            inputs,
            photo_path,
            planned,
            input_sample_rate: rate,
            purpose: task.purpose,
        };
        let item_names: Vec<String> = Vec::new();
        let out = run_praat(&job, ctx).map_err(|e| match e {
            PraatError::Cancelled => NodeError::Cancelled,
            other => NodeError::Praat(other),
        })?;
        let mut out = out;
        if def.praat_extra_split_channels {
            out.extras = out.extras.into_iter().flat_map(|(rate, chans)| chans.into_iter().map(move |c| (rate, vec![c]))).collect();
        }
        // The number each extra's object name ends with ("…_poly_voice_2" → "voice 2").
        let trailing = |n: &str| -> Option<String> {
            let digits: String = n.chars().rev().take_while(char::is_ascii_digit).collect();
            (!digits.is_empty()).then(|| digits.chars().rev().collect())
        };
        let item_names: Vec<String> = match &def.praat_extra_label {
            Some(label) if !out.extras.is_empty() && def.praat_extra_number_from_name && out.extra_names.len() == out.extras.len() =>
                std::iter::once("{name}".to_string())
                    .chain(out.extra_names.iter().enumerate().map(|(k, n)| {
                        let num = trailing(n).unwrap_or_else(|| (k + 1).to_string());
                        format!("{{name}} – {label} {num}")
                    }))
                    .collect(),
            Some(label) if !out.extras.is_empty() && def.praat_extra_split_channels => std::iter::once("{name}".to_string())
                .chain((1..=out.extras.len()).map(|k| format!("{{name}} – {label} {k}")))
                .collect(),
            // One extra: no letter ("<result> – comparison", CorpusMosaic, 2026-12-12).
            Some(label) if out.extras.len() == 1 => vec!["{name}".to_string(), format!("{{name}} – {label}")],
            Some(label) if !out.extras.is_empty() => std::iter::once("{name}".to_string())
                .chain((0..out.extras.len()).map(|k| format!("{{name}} – {label} {}", (b'A' + (k % 26) as u8) as char)))
                .collect(),
            // Under their Praat names; the main result too when the run named it (Rhythmic
            // Imprinting's Compare all three, decided 2026-12-13).
            _ if def.praat_extra_names_verbatim && !out.extras.is_empty() && out.extra_names.len() == out.extras.len() =>
                std::iter::once(out.main_name.clone().unwrap_or_else(|| "{name}".to_string())).chain(out.extra_names.iter().cloned()).collect(),
            _ => item_names,
        };
        let picture_png = out.picture.and_then(|img| {
            let mut bytes = std::io::Cursor::new(Vec::new());
            img.write_to(&mut bytes, image::ImageFormat::Png).ok().map(|_| bytes.into_inner())
        });
        Ok(NodeOutput {
            // Extra Sounds (Sonic Syntax's phrases) are the result when the run returned any.
            value: if out.extras.is_empty() {
                Value::Audio(AudioValue::new(out.result, out.sample_rate))
            } else if def.praat_extra_label.is_some() || def.praat_extra_names_verbatim {
                // The main result first, then the extras (Gestural Interplay's mix and voices).
                let mut items = vec![AudioValue::new(out.result, out.sample_rate)];
                items.extend(out.extras.into_iter().map(|(rate, ch)| AudioValue::new(ch, rate)));
                Value::AudioSet(items)
            } else {
                Value::AudioSet(out.extras.into_iter().map(|(rate, ch)| AudioValue::new(ch, rate)).collect())
            },
            side: SideOutputs {
                picture_png,
                pages: out.pages,
                item_names: item_names.clone(),
                marks: out.marks,
                report: out.report,
                sidecar: out.side_file,
                keep_path: def.praat_kept_file.as_ref().zip(out.kept_name).map(|((_, dir), name)| c.praat_state_dir.join(dir).join(name)),
                ..SideOutputs::default()
            },
        })
    }
}

/// The identity strings of the external programs, for cache keys (design note §6.1): a new CDP
/// build, Praat version or praatAudioTools commit must not be served old results.
pub fn program_identities(c: &ExecConfig) -> (String, String) {
    let stamp = |p: &std::path::Path| {
        std::fs::metadata(p)
            .ok()
            .and_then(|m| Some((m.len(), m.modified().ok()?.duration_since(std::time::UNIX_EPOCH).ok()?.as_secs())))
            .map_or_else(|| "missing".to_string(), |(len, t)| format!("{len}:{t}"))
    };
    let cdp = format!("{}|{}|{}", c.cdp_dir.display(), stamp(&c.cdp_dir.join("pvoc")), stamp(&c.cdp_dir));
    let praat = format!(
        "{}|{}",
        crate::praat::probe_praat(&c.praat_bin).unwrap_or_else(|_| "unavailable".into()),
        crate::praat::runner::checkout_commit(&c.audiotools_dir).unwrap_or_else(|| "no-commit".into()),
    );
    (cdp, praat)
}

/// A Praat "Play…" toggle (the converter's own pattern for them, `^play`).
pub fn is_play_toggle(p: &crate::model::cdp::def::ParamDef) -> bool {
    matches!(p.kind, crate::model::cdp::def::ParamKind::Toggle { .. }) && p.name.to_lowercase().starts_with("play")
}

/// A per-job temp folder for Praat's prefs, removed afterwards.
struct PrefsDir(PathBuf);

impl PrefsDir {
    fn new() -> Result<Self, NodeError> {
        static SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let n = SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("shinui-praat-prefs-{}-{n}", std::process::id()));
        std::fs::create_dir_all(&dir).map_err(|e| NodeError::PraatSetup(e.to_string()))?;
        Ok(Self(dir))
    }
}

impl Drop for PrefsDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn run_airwindows_process(task: &NodeTask, def: &ProcessDef, values: &[ParamValue], ctx: &TaskCtx) -> Result<NodeOutput, NodeError> {
    let audio = audio_input(task, 0)?;
    let name = def.bin.rsplit('/').next().unwrap_or(&def.bin);
    let plugin_index = crate::airwindows::find_by_name(name)
        .ok_or_else(|| NodeError::Unsupported(format!("{} is not in the Airwindows registry", def.bin)))?;
    // Only the channels the process declares it takes (one or two). A refused width was already
    // reported by `run_process`; without a declaration, channel 0 (as tui-wave).
    let source = def.input_source_channels(audio.channels.len()).and_then(Result::ok).unwrap_or_else(|| vec![0]);
    let input: Vec<Vec<f32>> = source.iter().filter_map(|&c| audio.channels.get(c).cloned()).collect();
    let job = crate::airwindows::runner::Job {
        id: 0,
        plugin_index,
        // Every Airwindows parameter is a normalized 0..1 number.
        values: values.iter().map(|v| if let ParamValue::Number(n) = v { *n as f32 } else { 0.0 }).collect(),
        input,
        sample_rate: audio.sample_rate,
        purpose: task.purpose,
        label: def.title.clone(),
    };
    let out = run_airwindows(&job, ctx).map_err(|e| match e {
        crate::airwindows::runner::Error::Cancelled => NodeError::Cancelled,
        other => NodeError::Airwindows(other),
    })?;
    let mut value = AudioValue::new(out.result, out.sample_rate);
    value.tail_frames = out.tail_frames;
    Ok(plain(Value::Audio(value)))
}

/// The Mixer and the Crossfade (tui-wave's `submit_native_chain_step`).
/// A built-in process (`model::cdp::builtin`): the edit Apply makes, over the whole input.
fn run_builtin(task: &NodeTask, def: &ProcessDef, values: &[ParamValue]) -> Result<NodeOutput, NodeError> {
    let a = audio_input(task, 0)?;
    let (channels, rate) = crate::model::cdp::builtin::render(&def.key, values, a.channels.as_ref().clone(), a.sample_rate).map_err(NodeError::Unsupported)?;
    Ok(plain(Value::Audio(AudioValue::new(channels, rate))))
}

fn run_native(task: &NodeTask, def: &ProcessDef, values: &[ParamValue]) -> Result<NodeOutput, NodeError> {
    let legs: Vec<&AudioValue> = (0..task.inputs.len()).map(|i| audio_input(task, i)).collect::<Result<_, _>>()?;
    if legs.len() < 2 {
        return Err(NodeError::Unsupported(format!("{} needs at least two inputs", def.title)));
    }
    let rate = legs[0].sample_rate;
    let resampled: Vec<Vec<Vec<f32>>> = legs.iter().map(|a| at_rate(a, rate)).collect();
    let number = |i: usize, fallback: f64| match values.get(i) {
        Some(ParamValue::Number(v)) => *v,
        _ => fallback,
    };
    let toggle = |i: usize, fallback: bool| match values.get(i) {
        Some(ParamValue::Toggle(v)) => *v,
        _ => fallback,
    };
    let result = if def.key == native::CROSSFADE_KEY {
        let frames = resampled.iter().flatten().map(Vec::len).max().unwrap_or(0);
        let blend = match values.first() {
            Some(ParamValue::Breakpoints(points)) if !points.is_empty() => {
                (0..frames).map(|i| interp(points, i as f64 / f64::from(rate.max(1)))).collect()
            }
            _ => vec![number(0, 0.5)],
        };
        native::crossfade(&resampled[0], &resampled[1], &blend)
    } else {
        // A leg gain is a number or, when automated, a curve evaluated per output frame (tui-wave
        // declared the gains automatable but read them as numbers only, so a curve fell back to
        // the default gain).
        let frames = resampled.iter().flatten().map(Vec::len).max().unwrap_or(0);
        let legs: Vec<(&Vec<Vec<f32>>, Vec<f64>, bool)> = resampled
            .iter()
            .enumerate()
            .map(|(leg, c)| {
                let gain = match values.get(native::leg_gain_param(leg)) {
                    Some(ParamValue::Breakpoints(points)) if !points.is_empty() => {
                        (0..frames).map(|i| interp(points, i as f64 / f64::from(rate.max(1)))).collect()
                    }
                    _ => vec![number(native::leg_gain_param(leg), native::LEG_GAIN_DEFAULT_DB)],
                };
                (c, gain, toggle(native::leg_invert_param(leg), false))
            })
            .collect();
        native::mix_automated(&legs, toggle(native::MIX_LIMIT_PARAM, true), number(native::MIX_CEILING_PARAM, native::MIX_CEILING_DEFAULT_DB))
    };
    Ok(plain(Value::Audio(AudioValue::new(result, rate))))
}

/// Left and right averaged, for the processes that spread one sound over speakers; other values
/// and mono sounds unchanged.
fn mixed_to_mono(value: &Value) -> Value {
    match value {
        Value::Audio(a) if a.channels.len() == 2 => {
            let mono = a.channels[0].iter().zip(&a.channels[1]).map(|(l, r)| (l + r) * 0.5).collect();
            Value::Audio(AudioValue { channels: Arc::new(vec![mono]), ..a.clone() })
        }
        other => other.clone(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::graph::NodeFiles;
    use crate::engine::pool::{JobId, PoolEvent, TaskOutcome, WorkerPool};
    use crate::model::cdp::envelope_bank::{BankEnvelope, EnvelopeRef};
    use crate::model::cdp::CdpCatalog;

    fn def(key: &str) -> ProcessDef {
        CdpCatalog::load(None).0.processes.into_iter().find(|p| p.key == key).unwrap()
    }

    fn task(kind: NodeKind, def: Option<ProcessDef>, inputs: Vec<Value>) -> NodeTask {
        NodeTask { kind, def, inputs, envelopes: EnvelopeBank::default(), purpose: JobPurpose::Preview, formant_pvoc: Ok(PvocSettings::default()) }
    }

    #[test]
    fn spreading_processes_get_both_channels_mixed_to_mono() {
        let mut stereo = AudioValue::new(vec![vec![0.5, 1.0], vec![-0.5, 0.5]], 44_100);
        stereo.markers = vec![1];
        let Value::Audio(mono) = mixed_to_mono(&Value::Audio(stereo)) else { panic!() };
        assert_eq!(*mono.channels, vec![vec![0.0, 0.75]]);
        assert_eq!(mono.markers, vec![1]);
        let spreading: Vec<_> = CdpCatalog::load(None).0.processes.into_iter()
            .filter(|p| p.input_channels == Some(crate::model::cdp::def::InputChannels::MonoFromStereo)).collect();
        assert!(!spreading.is_empty() && spreading.iter().all(|p| p.output_is_stereo));
    }

    fn run(t: NodeTask) -> Result<NodeOutput, NodeError> {
        let exec = Arc::new(RealExecutor {
            config: ExecConfig {
                cdp_dir: PathBuf::from(crate::REPO_ROOT).join("cdp"),
                praat_bin: "praat".into(),
                audiotools_dir: PathBuf::from(crate::REPO_ROOT).join("third_party/praat-audiotools"),
                praat_state_dir: std::env::temp_dir(),
            },
        });
        let pool: WorkerPool<Result<NodeOutput, NodeError>> = WorkerPool::new(1);
        pool.submit(JobId(1), exec.lane(&t), move |ctx| exec.run(&t, ctx));
        loop {
            if let PoolEvent::Finished { outcome, .. } = pool.events().recv().unwrap() {
                match outcome {
                    TaskOutcome::Done(r) => return r,
                    other => panic!("{other:?}"),
                }
            }
        }
    }

    fn tone(frames: usize, rate: u32) -> Vec<f32> {
        (0..frames).map(|i| 0.3 * (2.0 * std::f32::consts::PI * 220.0 * i as f32 / rate as f32).sin()).collect()
    }

    fn process(key: &str, values: Vec<ParamValue>) -> NodeKind {
        NodeKind::Process(ProcessNode { key: key.into(), values, seed: None, inlets: Some(2), files: NodeFiles::default() })
    }

    /// A 220 Hz tone with eight harmonics: CDP's pitch tracker finds nothing in a pure sine.
    fn voiced(secs: f32, rate: u32) -> Vec<f32> {
        (0..(secs * rate as f32) as usize)
            .map(|n| (1..=8).map(|h| (2.0 * std::f32::consts::PI * 220.0 * h as f32 * n as f32 / rate as f32).sin() / h as f32).sum::<f32>() * 0.3)
            .collect()
    }

    fn cdp_available() -> bool {
        crate::cdp::validate_cdp_dir(&PathBuf::from(crate::REPO_ROOT).join("cdp")).is_ok()
    }

    /// Extract Pitch keeps CDP's pitch file, so a transform runs on the result (M1′ L).
    #[test]
    fn an_extracted_curve_runs_a_transform() {
        if !cdp_available() {
            eprintln!("skipping: no real CDP install");
            return;
        }
        let audio = AudioValue::new(vec![voiced(1.0, 44_100)], 44_100);
        let out = run(task(NodeKind::ExtractPitch, None, vec![Value::Audio(audio)])).unwrap();
        let Value::Curve(curve) = out.value else { panic!() };
        assert!(curve.template.is_some() && (curve.len_secs - 1.0).abs() < 1e-6);
        let mut hz: Vec<f64> = curve.points.iter().map(|p| p.1).filter(|&h| h > 0.0).collect();
        hz.sort_by(f64::total_cmp);
        assert!((hz[hz.len() / 2] - 220.0).abs() < 10.0, "{hz:?}");
        // Pitch Shift up an octave (12 semitones).
        let d = def("repitch_pchshift");
        let mut values: Vec<ParamValue> = d.params.iter().map(|p| p.default_value()).collect();
        values[0] = ParamValue::Number(12.0);
        let shifted = run(task(process("repitch_pchshift", values), Some(d), vec![Value::Curve(curve.clone())])).unwrap();
        let Value::Curve(after) = shifted.value else { panic!() };
        let mut up: Vec<f64> = after.points.iter().map(|p| p.1).filter(|&h| h > 0.0).collect();
        up.sort_by(f64::total_cmp);
        assert!((up[up.len() / 2] - 440.0).abs() < 20.0, "{up:?}");
        // A hand-made gap (0 Hz) goes back to CDP as its no-pitch value and still runs.
        let mut gapped = after.points.as_ref().clone();
        let mid = gapped.len() / 2;
        gapped[mid].1 = 0.0;
        let d = def("repitch_smooth_1");
        let values: Vec<ParamValue> = d.params.iter().map(|p| p.default_value()).collect();
        let smoothed = run(task(process("repitch_smooth_1", values), Some(d), vec![Value::Curve(CurveValue { points: Arc::new(gapped), ..after.clone() })]));
        assert!(smoothed.is_ok(), "{smoothed:?}");
        // A curve with no pitch file can't be transformed.
        let bare = CurveValue { template: None, ..curve };
        let d = def("repitch_smooth_1");
        let values: Vec<ParamValue> = d.params.iter().map(|p| p.default_value()).collect();
        assert!(matches!(run(task(process("repitch_smooth_1", values), Some(d), vec![Value::Curve(bare)])), Err(NodeError::CurveNeedsTemplate)));
    }

    /// Extract Formants into Formants Put's formant inlet; a snapshot into Oneform Put's.
    #[test]
    fn formant_data_feeds_the_put_processes() {
        if !cdp_available() {
            eprintln!("skipping: no real CDP install");
            return;
        }
        let audio = AudioValue::new(vec![voiced(1.0, 44_100)], 44_100);
        let f = run(task(NodeKind::ExtractFormants { mode: FormantExtractionMode::PitchWise(8) }, None, vec![Value::Audio(audio.clone())])).unwrap();
        let Value::Formants(formants) = f.value else { panic!() };
        assert_eq!(formants.kind, FormantBufferKind::Formant);
        // The put processes work on an analysis.
        let ana = run(task(NodeKind::Analyse { pvoc: PvocSettings::default() }, None, vec![Value::Audio(audio.clone())])).unwrap().value;
        let spectral = |v: &Value| matches!(v, Value::Spectral(s) if s.lanes.iter().any(|l| !l.is_empty()));
        let d = def("formants_put_1");
        let values: Vec<ParamValue> = d.params.iter().map(|p| p.default_value()).collect();
        let out = run(task(process("formants_put_1", values), Some(d), vec![ana.clone(), Value::Formants(formants)])).unwrap();
        assert!(spectral(&out.value));
        let s = run(task(NodeKind::FormantSnapshot { secs: 0.5 }, None, vec![Value::Audio(audio.clone())])).unwrap();
        let Value::Formants(snap) = s.value else { panic!() };
        assert_eq!(snap.kind, FormantBufferKind::Snapshot);
        let d = def("oneform_put_1");
        let values: Vec<ParamValue> = d.params.iter().map(|p| p.default_value()).collect();
        let out = run(task(process("oneform_put_1", values), Some(d), vec![ana, Value::Formants(snap)])).unwrap();
        assert!(spectral(&out.value));
    }

    /// An empty required folder stops the node before Praat starts: Bayesian Drone Weaver's
    /// blank Folder reached `chooseFolder$` and crashed Praat (user report, 2026-12-17).
    #[test]
    fn an_empty_required_folder_is_refused_before_praat_runs() {
        let d = def("praat_ai_adaptive_bayesian_drone_weaver");
        let values: Vec<ParamValue> = d.params.iter().map(|p| p.default_value()).collect();
        let audio = AudioValue::new(vec![vec![0.0; 4410]], 44_100);
        let err = run(task(process("praat_ai_adaptive_bayesian_drone_weaver", values), Some(d), vec![Value::Audio(audio)])).unwrap_err();
        assert!(matches!(&err, NodeError::Required(n) if n == "Choose a folder for Folder."), "{err:?}");
    }

    /// A snapshot made with the analysis' own FFT size goes into Oneform Put at 512 too; at the
    /// default 1024 CDP refuses it with INVALID DATA (user report, 2026-12-17).
    #[test]
    fn a_snapshot_matches_a_512_point_analysis() {
        if !cdp_available() {
            eprintln!("skipping: no real CDP install");
            return;
        }
        let audio = AudioValue::new(vec![voiced(1.0, 44_100)], 44_100);
        let pvoc = PvocSettings { points: 512, overlap: 3 };
        let ana = run(task(NodeKind::Analyse { pvoc }, None, vec![Value::Audio(audio.clone())])).unwrap().value;
        let mut t = task(NodeKind::FormantSnapshot { secs: 0.03 }, None, vec![Value::Audio(audio.clone())]);
        t.formant_pvoc = Ok(pvoc);
        let Value::Formants(snap) = run(t).unwrap().value else { panic!() };
        let d = def("oneform_put_1");
        let values: Vec<ParamValue> = d.params.iter().map(|p| p.default_value()).collect();
        let out = run(task(process("oneform_put_1", values), Some(d), vec![ana, Value::Formants(snap)])).unwrap();
        assert!(matches!(&out.value, Value::Spectral(s) if s.lanes.iter().any(|l| !l.is_empty())));
    }

    /// A curve on a pitch-curve inlet replaces the parameter's own, stretched to the input.
    #[test]
    fn a_curve_inlet_drives_psow() {
        if !cdp_available() {
            eprintln!("skipping: no real CDP install");
            return;
        }
        let audio = AudioValue::new(vec![voiced(1.0, 44_100)], 44_100);
        let out = run(task(NodeKind::ExtractPitch, None, vec![Value::Audio(audio.clone())])).unwrap();
        let Value::Curve(curve) = out.value else { panic!() };
        let d = def("psow_stretch");
        let (_, values) = crate::engine::forms::form_for(&d, None, None);
        let r = run(task(process("psow_stretch", values), Some(d), vec![Value::Audio(audio), Value::Curve(curve)])).unwrap();
        assert!(r.value.audio().is_some_and(AudioValue::has_audio));
    }

    #[test]
    fn the_mixer_resamples_to_the_first_input_and_sums() {
        let mixer = def(native::MIXER_KEY);
        let values: Vec<ParamValue> = mixer.params.iter().map(|p| p.default_value()).collect();
        let a = AudioValue::new(vec![tone(4_800, 48_000)], 48_000);
        let b = AudioValue::new(vec![tone(2_400, 24_000)], 24_000); // same length in seconds
        let out = run(task(process(native::MIXER_KEY, values), Some(mixer), vec![Value::Audio(a), Value::Audio(b)])).unwrap();
        let Value::Audio(mixed) = out.value else { panic!() };
        assert_eq!(mixed.sample_rate, 48_000);
        assert!((mixed.frames() as i64 - 4_800).abs() <= 2, "{}", mixed.frames());
    }

    #[test]
    fn airwindows_keeps_its_tail_and_takes_only_its_channels() {
        let d = def(&CdpCatalog::load(None).0.processes.iter().find(|p| p.title == "Galactic").unwrap().key.clone());
        let values: Vec<ParamValue> = d.params.iter().map(|p| p.default_value()).collect();
        let audio = AudioValue::new(vec![tone(24_000, 48_000), tone(24_000, 48_000)], 48_000);
        let out = run(task(process(&d.key, values), Some(d), vec![Value::Audio(audio)])).unwrap();
        let Value::Audio(v) = out.value else { panic!() };
        assert!(v.tail_frames > 0, "a reverb has a tail");
        assert_eq!(v.frames(), 24_000 + v.tail_frames);
    }

    #[test]
    fn envelopes_are_projected_onto_the_input_duration() {
        let mut bank = EnvelopeBank::default();
        bank.envelopes.push(BankEnvelope { name: "up".into(), points: vec![(0.0, 0.0), (1.0, 1.0)] });
        let r = EnvelopeRef { name: "up".into(), min: 10.0, max: 20.0, invert: false };
        let out = resolve_values(&[ParamValue::EnvelopeRef(r), ParamValue::Number(3.0)], &bank, 4.0).unwrap();
        let ParamValue::Breakpoints(points) = &out[0] else { panic!("{out:?}") };
        assert_eq!(points.first(), Some(&(0.0, 10.0)));
        assert_eq!(points.last(), Some(&(4.0, 20.0)));
        assert_eq!(out[1], ParamValue::Number(3.0));
    }


    #[test]
    fn relative_times_are_projected_onto_the_input() {
        let rel = |value, column| ParamValue::RelativeTimes { value: Box::new(value), column };
        let out = resolve_values(
            &[
                rel(ParamValue::List(vec![0.0, 0.25, 1.0]), None),
                rel(ParamValue::MarkerTimeList(vec![('a', 0.5), (' ', 0.75)]), None),
                rel(ParamValue::Table(vec![vec![0.5, 9.0], vec![1.0, 3.0]]), Some(0)),
            ],
            &EnvelopeBank::default(),
            4.0,
        )
        .unwrap();
        assert_eq!(out[0], ParamValue::List(vec![0.0, 1.0, 4.0]));
        assert_eq!(out[1], ParamValue::MarkerTimeList(vec![('a', 2.0), (' ', 3.0)]));
        assert_eq!(out[2], ParamValue::Table(vec![vec![2.0, 9.0], vec![4.0, 3.0]]));
        let n = resolve_values(&[rel(ParamValue::Number(0.5), None), rel(ParamValue::Breakpoints(vec![(0.0, 3.0), (1.0, 5.0)]), None)], &EnvelopeBank::default(), 4.0).unwrap();
        assert_eq!(n, vec![ParamValue::Number(2.0), ParamValue::Breakpoints(vec![(0.0, 3.0), (4.0, 5.0)])]);
    }
    #[test]
    fn only_praat_tasks_take_the_shared_lane() {
        let exec = RealExecutor {
            config: ExecConfig { cdp_dir: PathBuf::new(), praat_bin: String::new(), audiotools_dir: PathBuf::new(), praat_state_dir: PathBuf::new() },
        };
        let cat = CdpCatalog::load(None).0;
        let praat = cat.processes.iter().find(|p| p.backend() == Backend::Praat).unwrap().clone();
        let cdp = def("blur_avrg");
        assert_eq!(exec.lane(&task(process(&praat.key, vec![]), Some(praat), vec![])), Some(PRAAT_SHARED_LANE));
        assert_eq!(exec.lane(&task(process("blur_avrg", vec![]), Some(cdp), vec![])), None);
    }

    #[test]
    fn a_five_input_mixer_applies_each_inputs_gain() {
        let mixer = native::mixer_def(5);
        assert_eq!(mixer.params.len(), 12);
        assert_eq!(mixer.params[native::leg_gain_param(4)].name, "Branch E gain");
        let mut values: Vec<ParamValue> = mixer.params.iter().map(|p| p.default_value()).collect();
        values[native::MIX_LIMIT_PARAM] = ParamValue::Toggle(false);
        for leg in 0..5 {
            // 0 dB on leg 2, -60 dB (near silence) on the others.
            values[native::leg_gain_param(leg)] = ParamValue::Number(if leg == 2 { 0.0 } else { -60.0 });
        }
        let one = |v: f32| Value::Audio(AudioValue::new(vec![vec![v; 100]], 48_000));
        let inputs = vec![one(0.1), one(0.1), one(0.5), one(0.1), one(0.1)];
        let mut node = process(native::MIXER_KEY, values);
        if let NodeKind::Process(p) = &mut node {
            p.inlets = Some(5);
        }
        let out = run(task(node, Some(mixer), inputs)).unwrap();
        let Value::Audio(a) = out.value else { panic!() };
        let s = a.channels[0][50];
        assert!((s - 0.5).abs() < 0.001, "leg 2 at 0 dB, the rest at -60 dB: {s}");
    }

    #[test]
    fn an_automated_leg_gain_changes_over_time() {
        let mixer = native::mixer_def(2);
        let mut values: Vec<ParamValue> = mixer.params.iter().map(|p| p.default_value()).collect();
        values[native::MIX_LIMIT_PARAM] = ParamValue::Toggle(false);
        values[native::leg_gain_param(0)] = ParamValue::Breakpoints(vec![(0.0, -60.0), (1.0, 0.0)]);
        values[native::leg_gain_param(1)] = ParamValue::Number(-60.0);
        let one = |v: f32| Value::Audio(AudioValue::new(vec![vec![v; 48_000]], 48_000));
        let out = run(task(process(native::MIXER_KEY, values), Some(mixer), vec![one(0.5), one(0.5)])).unwrap();
        let Value::Audio(a) = out.value else { panic!() };
        let (start, end) = (a.channels[0][0], a.channels[0][47_999]);
        assert!(start < 0.01, "starts near silence: {start}");
        assert!(end > 0.45, "ends near 0 dB: {end}");
    }

    #[test]
    fn an_empty_result_is_an_error() {
        let mixer = def(native::MIXER_KEY);
        let values: Vec<ParamValue> = mixer.params.iter().map(|p| p.default_value()).collect();
        let empty = AudioValue::new(vec![Vec::new()], 48_000);
        let r = run(task(process(native::MIXER_KEY, values), Some(mixer), vec![Value::Audio(empty.clone()), Value::Audio(empty)]));
        assert!(matches!(r, Err(NodeError::NoAudio)), "{r:?}");
    }
}

/// An Input's audio with silence at its end, for the Output lengths downstream: `Plus(n)` asks
/// for n seconds, `Exactly(n)` for what reaches n seconds; the longest wins.
pub fn pad_silence(audio: &AudioValue, specs: &[crate::engine::graph::OutputLength]) -> AudioValue {
    use crate::engine::graph::OutputLength;
    let dur = audio.duration_secs();
    let secs = specs
        .iter()
        .map(|l| match *l {
            OutputLength::Source => 0.0,
            OutputLength::Plus(n) => n,
            OutputLength::Exactly(n) => (n - dur).max(0.0),
        })
        .fold(0.0_f64, f64::max);
    let extra = (secs * f64::from(audio.sample_rate)).round() as usize;
    if extra == 0 {
        return audio.clone();
    }
    let mut out = audio.clone();
    out.channels = Arc::new(audio.channels.iter().map(|c| c.iter().copied().chain(std::iter::repeat_n(0.0, extra)).collect()).collect());
    out
}

/// A result padded with silence or cut to `secs` (an Output's `Exactly` length).
pub fn fit_length(audio: &AudioValue, secs: f64) -> AudioValue {
    let frames = (secs.max(0.0) * f64::from(audio.sample_rate)).round() as usize;
    let mut out = audio.clone();
    out.channels = Arc::new(audio.channels.iter().map(|c| {
        let mut v: Vec<f32> = c.iter().copied().take(frames).collect();
        v.resize(frames, 0.0);
        v
    }).collect());
    out.tail_frames = out.tail_frames.min(frames);
    out.head_tail_marks.retain(|&m| m < frames);
    out.markers.retain(|&m| m < frames);
    out
}

#[cfg(test)]
mod length_tests {
    use super::*;
    use crate::engine::graph::OutputLength;

    fn one_second() -> AudioValue {
        AudioValue::new(vec![vec![0.5; 1000], vec![0.25; 1000]], 1000)
    }

    #[test]
    fn plus_adds_that_much_silence_and_the_longest_wins() {
        let a = pad_silence(&one_second(), &[OutputLength::Plus(0.5), OutputLength::Plus(2.0)]);
        assert_eq!(a.frames(), 3000);
        assert_eq!(a.channels[1][999], 0.25);
        assert_eq!(a.channels[1][1000], 0.0);
    }

    #[test]
    fn exactly_pads_only_up_to_its_length() {
        assert_eq!(pad_silence(&one_second(), &[OutputLength::Exactly(4.0)]).frames(), 4000);
        assert_eq!(pad_silence(&one_second(), &[OutputLength::Exactly(0.5)]).frames(), 1000);
        assert_eq!(pad_silence(&one_second(), &[OutputLength::Source]).frames(), 1000);
    }

    #[test]
    fn fit_length_pads_or_cuts() {
        assert_eq!(fit_length(&one_second(), 2.5).frames(), 2500);
        let cut = fit_length(&one_second(), 0.25);
        assert_eq!(cut.frames(), 250);
        assert_eq!(cut.channels.len(), 2);
    }
}
