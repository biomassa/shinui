//! Turning a Praat `ProcessDef` plus concrete `ParamValue`s into everything the runner needs
//! to execute one job. Pure — no filesystem access, no spawning; it returns file *contents* and
//! *names*, and `src/praat/runner.rs` is what writes and runs them.
//!
//! This is the Praat counterpart of `model::cdp::pipeline::plan_job`, and deliberately a
//! separate type rather than a reuse of `PlannedJob`. That struct carries roughly a dozen
//! CDP-only result shapes (`output_curve`, `output_formant_buffer`, `glob_output`,
//! `matrix_gain_calibration`, …) which a Praat job can never produce; threading `None` through
//! all of them would say less than a three-field struct that says exactly what happens.

use std::path::{Path, PathBuf};

use std::collections::BTreeMap;

use super::driver::{driver_script, DriverArg, DriverError, DriverOptions};
use super::rewrite::Assignment;
use crate::model::cdp::def::{Backend, FormLockValue, IoKind, ParamDef, ParamKind, ParamValue, ProcessDef};

/// Temp-file names inside the job's own directory. Fixed rather than generated: the directory
/// is per-job and disposable, so there is nothing to collide with, and a fixed name makes a
/// failed run's leftovers readable when debugging. Inputs are numbered by `input_wav_name`.
pub const OUTPUT_WAV: &str = "out.wav";
pub const DRIVER_SCRIPT: &str = "driver.praat";
pub const PICTURE_PNG: &str = "picture.png";
/// Name the pause-rewritten copy of a plugin script is written under. See [`PauseRewrite`].
pub const REWRITTEN_SCRIPT: &str = "process.praat";

/// Everything the runner must materialise and execute for one Praat job.
#[derive(Debug, Clone, PartialEq)]
pub struct PraatPlannedJob {
    /// Filename to write `driver_source` to, relative to the job's temp directory.
    pub driver_name: String,
    /// The generated driver script's full text.
    pub driver_source: String,
    /// Temp WAVs the runner writes the inputs to, in order, relative to the job's temp
    /// directory. One entry for an ordinary process; two for a `DualWav` one, where the script
    /// reads them as `selected("Sound", 1)` and `selected("Sound", 2)`.
    pub input_names: Vec<String>,
    /// Temp WAV the driver saves its result to, which the runner reads back afterwards.
    pub output_name: String,
    /// Temp PNG the driver saves Praat's Picture window to, relative to the job's temp
    /// directory, or `None` when this run draws nothing (see [`draws_picture`]). Doubles as the
    /// signal to the runner: `Some` means pass a third path on argv and try to read it back.
    pub picture_name: Option<String>,
    /// The script saves its picture as PNG pages into its own folder (`ProcessDef::praat_pages`):
    /// the runner collects them afterwards.
    pub collect_pages: bool,
    /// Read back the last TextGrid the script made, this tier (1-based) as markers
    /// (`ProcessDef::praat_textgrid_tier`).
    pub textgrid_tiers: Vec<u32>,
    /// Keep what the script wrote to the Info window (`ProcessDef::praat_report`).
    pub keep_report: bool,
    /// A side file the script writes into its folder, read back after the run.
    pub side_file: Option<String>,
    /// Files written into the run's folder before the run: (name, bytes).
    pub staged: Vec<(String, Vec<u8>)>,
    /// The Praat-name filter of extra Sounds to read back (`praat_extra_sounds`, toggle on).
    pub extra_sounds: Option<String>,
    /// Exact replacements applied to the run copy first (`praat_source_edits`).
    pub source_edits: Vec<(String, String)>,
    /// For a script that runs in Praat's own window (`ProcessDef::praat_open_in_praat`): the
    /// GUI driver, without and with an input sound.
    pub gui_driver: Option<(String, String)>,
    /// Whether the driver expects a `Photo_file` path on argv — true exactly for an
    /// `IoKind::Photo` process. The *path* is not here: unlike every other file this struct
    /// names, it is one the **user** already has on disk rather than one the runner
    /// materialises, so it travels on `PraatJob.photo_path` beside the input audio, and this
    /// module stays free of any real filesystem path it did not derive itself.
    pub photo_input: bool,
    /// Absolute path to the plugin script being run — resolved here so the runner never has to
    /// know how the submodule is laid out.
    pub script_path: PathBuf,
    /// Short human-readable label for the progress display.
    pub label: String,
    /// `Some` when this process's settings live in a Praat `beginPause` dialog, which cannot be
    /// shown under `--run` (it segfaults). The runner writes a rewritten copy of the script into
    /// the job's temp directory and the driver calls *that* instead. See `praat::rewrite`.
    pub pause_rewrite: Option<PauseRewrite>,
    /// `Some` for a process whose script tui-wave ships itself — the runner writes this text
    /// into the job's temp directory and the driver calls it. See `praat::builtin`.
    pub builtin_source: Option<BuiltinScript>,
    /// `Some` when the script picks its own Python interpreter and we have one to point it at.
    /// The runner writes a copy with every interpreter assignment repointed. See
    /// `praat::python` for why `PATH` alone cannot do this on macOS.
    pub python_rewrite: Option<PythonRewrite>,
    /// Vector Chain only: arguments to put back into calls upstream left one short — see
    /// `ProcessDef::praat_argument_fixes`. Applied to the same single copy as the passes above.
    pub argument_fixes: Vec<crate::model::cdp::def::PraatArgumentFix>,
    /// `Some` for a script that runs CDP through upstream's `cdp_engine.praat`. The planner sets
    /// `Some(empty)`, because `cdp_dir` is configuration it does not know; the caller fills it
    /// with [`PraatPlannedJob::set_cdp_dir`]. See `rewrite::rewrite_cdp_engine`.
    pub cdp_dir: Option<String>,
    /// The script reads `temporaryDirectory$`, which Praat 7 on Linux answers with the home
    /// folder. The runner points it at a folder of its own that it deletes after the run, so a
    /// stopped or failed run leaves nothing in `~`. See `python::rewrite_temporary_directory`.
    pub pin_temporary_directory: bool,
}

impl PraatPlannedJob {
    /// Tell a script that drives CDP where the programs are. Does nothing for any other script.
    pub fn set_cdp_dir(&mut self, dir: &str) {
        if let Some(slot) = &mut self.cdp_dir {
            *slot = dir.to_string();
        }
    }

    /// The filename of the rewritten copy the driver calls, when the script runs as one. The one
    /// place that decides, so the runner writes the copy under the name the driver was given.
    pub fn rewritten_script_name(&self) -> Option<&str> {
        let rewritten = self.pause_rewrite.is_some()
            || !self.source_edits.is_empty()
            || self.python_rewrite.is_some()
            || !self.argument_fixes.is_empty()
            || self.cdp_dir.is_some()
            || self.pin_temporary_directory;
        rewritten.then_some(REWRITTEN_SCRIPT)
    }
}

/// Repointing a `py`-group script's interpreter.
#[derive(Debug, Clone, PartialEq)]
pub struct PythonRewrite {
    /// Name to write the rewritten copy under, inside the job's temp directory — relative for
    /// the same reason [`PauseRewrite::script_name`] is.
    pub script_name: String,
    /// Absolute path to the interpreter every assignment is repointed at.
    pub interpreter: String,
}

/// A script the app carries rather than reads from the submodule.
#[derive(Debug, Clone, PartialEq)]
pub struct BuiltinScript {
    /// Name to write it under inside the job's temp directory. Relative for the same reason
    /// [`PauseRewrite::script_name`] is: `runScript:` resolves a relative path against the
    /// calling script's folder, and the driver sits in that same directory.
    pub script_name: String,
    /// The script's full text.
    pub source: String,
}

/// What the runner must do to turn a pause-dialog script into a runnable one.
#[derive(Debug, Clone, PartialEq)]
pub struct PauseRewrite {
    /// Name to write the rewritten copy under, inside the job's temp directory. Relative on
    /// purpose: `runScript:` resolves a relative path against the *calling* script's folder,
    /// and the generated driver sits in that same directory, so the two always agree however
    /// the temp directory is named.
    pub script_name: String,
    /// Assignments replacing each pause block, keyed by the block's index in the original
    /// script. A block with no entry is deleted outright — see `rewrite_pause_blocks`.
    pub blocks: BTreeMap<usize, Vec<Assignment>>,
    /// Pages left out of the dialog but kept for the run, as the Praat lines standing in for
    /// each. See [`crate::model::cdp::def::PraatPauseKeep`].
    pub kept: BTreeMap<usize, Vec<String>>,
    /// `boolean` form fields to delete from the script and assign instead, as (label, value).
    /// For a switch that exists only to gate a hoisted block: once its parameters are in this
    /// app's dialog the switch controls nothing, so it is removed rather than shown as a
    /// checkbox that refuses to be clicked.
    pub form_locks: Vec<(String, FormLockValue)>,
    /// Leave the script's pause code as it is and apply only the form locks
    /// (`ProcessDef::praat_pauses_unreachable`).
    pub locks_only: bool,
    /// Folders picked in this app's own dialog, standing in for the `chooseDirectory$` modals the
    /// script would otherwise open, as (variable including its `$`, absolute path). See
    /// `rewrite::rewrite_directory_choosers`.
    pub directories: Vec<(String, String)>,
    /// The button number to report as pressed, overriding each `endPause`'s own declared default.
    ///
    /// An `endPause` declares which button is default and the rewrite honours it, because that is
    /// the author's statement of the ordinary path — `Polyphonic_Improviser` declares button 1
    /// and would `exitScript` on any other. But a **wizard** inverts that: `Universal Convolution
    /// Generator` (upstream, 2026-08-30) has no `form` at all, nine settings pages each ending
    /// `endPause: "< Back", "Apply", "OK", 2`, and an outer `while sessionActive = 1`. Its own
    /// comment says "Apply keeps the session alive and returns to the same page. OK applies once
    /// and closes the session" — so honouring the declared 2 is an infinite loop, and the run
    /// hangs until the runner's timeout rather than failing.
    ///
    /// Per script and opt-in, so the general rule above is untouched: a default is right until a
    /// specific script is shown to loop on it. `None` means "use each block's declared default".
    pub button_override: Option<u32>,
    /// For a drawing script (`ProcessDef::praat_drawing`): the lines that replace its marked
    /// Demo-window input loop — the drawn points, then the drawing's `lines_after`. See
    /// `rewrite::rewrite_input_loop`.
    pub input_loop: Option<Vec<String>>,
    /// Where that loop is when the script has no markers (`PraatDrawing::anchors`).
    pub input_anchors: Option<(String, String)>,
}

/// The assignment standing in for one hoisted param, or `None` for a param that travels as an
/// ordinary `runScript:` argument.
///
/// Mirrors `argument_for`'s typing rules, with one addition that `argument_for` never needs: an
/// `optionmenu` sets a numeric variable *and* a `$` one, because the scripts read both.
fn assignment_for(param: &ParamDef, value: &ParamValue) -> Result<Assignment, PraatPlanError> {
    let label = param.name.clone();
    match (&param.kind, value) {
        (ParamKind::Number { .. }, ParamValue::Number(v)) => {
            Ok(Assignment::Number { label, value: *v })
        }
        // Spliced into the script verbatim, so it is checked here rather than trusted: the
        // built-in catalog only ever carries an identifier, but a user catalog could carry
        // anything.
        (ParamKind::Number { .. }, ParamValue::Auto) => match &param.praat_auto_seed {
            Some(seed) if is_praat_identifier(seed) => {
                Ok(Assignment::Seed { label, seed: seed.clone() })
            }
            _ => Err(PraatPlanError::ParamTypeMismatch { param: param.name.clone() }),
        },
        (ParamKind::Toggle { .. }, ParamValue::Toggle(on)) => {
            Ok(Assignment::Number { label, value: if *on { 1.0 } else { 0.0 } })
        }
        (ParamKind::Choice { options, .. }, ParamValue::Choice(i)) => options
            .get(*i)
            .map(|text| Assignment::Choice {
                label,
                index: param.praat_option_values.as_ref().and_then(|v| v.get(*i)).map_or(*i + 1, |&n| n as usize),
                text: text.clone(),
            })
            .ok_or_else(|| PraatPlanError::ChoiceOutOfRange {
                param: param.name.clone(),
                index: *i,
                options: options.len(),
            }),
        (ParamKind::Text { .. }, ParamValue::Text(text))
        | (ParamKind::FolderPath, ParamValue::Text(text))
        | (ParamKind::FolderList { .. }, ParamValue::Text(text)) => {
            Ok(Assignment::Text { label, value: text.clone() })
        }
        // A folder field's empty default can arrive as a file path (2026-12-11).
        (ParamKind::FilePath { .. } | ParamKind::FolderPath, ParamValue::FilePath(path)) => {
            Ok(Assignment::Text { label, value: path.clone() })
        }
        (ParamKind::NumberList { separator, .. }, ParamValue::List(values)) => {
            let joined: Vec<String> = values.iter().map(|v| format!("{v}")).collect();
            Ok(Assignment::Text { label, value: joined.join(separator) })
        }
        (ParamKind::Number { .. }, _)
        | (ParamKind::Toggle { .. }, _)
        | (ParamKind::Choice { .. }, _) => {
            Err(PraatPlanError::ParamTypeMismatch { param: param.name.clone() })
        }
        _ => Err(PraatPlanError::UnsupportedParamKind { param: param.name.clone() }),
    }
}

/// A Praat variable name as the converter admits it for an auto seed: a letter, then letters,
/// digits and underscores. Procedure-local (`.x`), string (`x$`) and indexed names are left out
/// on purpose — a seed is a numeric field's pre-fill, and nothing needing more has been seen.
fn is_praat_identifier(name: &str) -> bool {
    let mut chars = name.chars();
    chars.next().is_some_and(|c| c.is_ascii_alphabetic())
        && chars.all(|c| c.is_ascii_alphanumeric() || c == '_')
}

/// Why a Praat job could not be planned.
#[derive(Debug, Clone, PartialEq)]
pub enum PraatPlanError {
    /// The definition is a CDP process; it belongs in `pipeline::plan_job`.
    NotAPraatProcess,
    /// `values` did not line up with `def.params`. Praat matches a script's `form` fields to
    /// arguments strictly by position and count — a mismatch is not a warning there, it is
    /// `Found N arguments but expected more.` and exit 255 — so it is caught here instead.
    ParamCountMismatch { expected: usize, got: usize },
    /// A `ParamValue` whose variant does not match its `ParamKind`.
    ParamTypeMismatch { param: String },
    /// A `ParamKind` with no Praat argument spelling. Praat forms only ever declare scalar
    /// fields, so the datafile-shaped kinds CDP needs (`Table`, `MarkerTimeList`, `HiliteBand`,
    /// `CrystalVdat`, …) can never appear on a converted entry; this exists so a hand-written
    /// user catalog entry gets a clear message rather than a silently wrong argv.
    UnsupportedParamKind { param: String },
    /// A `Choice` index outside the option list.
    ChoiceOutOfRange { param: String, index: usize, options: usize },
    /// A value with no Praat spelling (see `DriverError`).
    Driver(DriverError),
    /// A file param's file could not be read (a Scala scale that was moved or deleted).
    StagedFile { param: String, message: String },
}

impl std::fmt::Display for PraatPlanError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            PraatPlanError::NotAPraatProcess => write!(f, "not a Praat process"),
            PraatPlanError::ParamCountMismatch { expected, got } => {
                write!(f, "process takes {expected} parameter(s) but {got} were supplied")
            }
            PraatPlanError::ParamTypeMismatch { param } => {
                write!(f, "parameter “{param}” was given a value of the wrong type")
            }
            PraatPlanError::UnsupportedParamKind { param } => {
                write!(f, "parameter “{param}” has no Praat equivalent")
            }
            PraatPlanError::ChoiceOutOfRange { param, index, options } => write!(
                f,
                "parameter “{param}” selected option {index} but only {options} exist"
            ),
            PraatPlanError::Driver(err) => write!(f, "{err}"),
            PraatPlanError::StagedFile { param, message } => write!(f, "“{param}”: {message}"),
        }
    }
}

/// Map one parameter's value onto the argument Praat's `form` expects for it.
///
/// The `ParamKind` decides the *spelling*, not the `ParamValue`: a `Toggle` becomes the numeric
/// `0`/`1` a Praat `boolean` field reads, and a `Choice` becomes its option **label**, because
/// Praat matches an `optionmenu` by label text and rejects a bare index.
fn argument_for(def: &ProcessDef, index: usize, value: &ParamValue) -> Result<DriverArg, PraatPlanError> {
    let param = &def.params[index];
    let name = || param.name.clone();
    match (&param.kind, value) {
        (ParamKind::Number { .. }, ParamValue::Number(v)) => Ok(DriverArg::Number(*v)),
        (ParamKind::Toggle { .. }, ParamValue::Toggle(on)) => {
            Ok(DriverArg::Number(if *on { 1.0 } else { 0.0 }))
        }
        (ParamKind::Choice { options, .. }, ParamValue::Choice(i)) => options
            .get(*i)
            .map(|label| DriverArg::Text(label.clone()))
            .ok_or_else(|| PraatPlanError::ChoiceOutOfRange {
                param: name(),
                index: *i,
                options: options.len(),
            }),
        // Joined with the script's *own* delimiter, never a normalised one: the receiving
        // script splits on exactly this and nothing else, and across the eleven scripts of
        // this shape it is variously a space, a comma, an underscore, or nothing at all
        // (`BPM_Panning`'s accent grid is one digit per sixteenth, `1010100110101001`).
        //
        // Entries are formatted the same way a `Number` argument is, so `2` reaches the script
        // as `2` and not `2.0000000000000004` — the field's own `integer` flag has already
        // rounded where it applies, and this only has to avoid re-introducing float noise.
        // Free text and a picked folder are both just strings to Praat — a `sentence`/`word`/
        // `text` field takes one, and a folder path is a `sentence` field the app fills with a
        // browser instead of the keyboard.
        (ParamKind::Text { .. }, ParamValue::Text(text))
        | (ParamKind::FolderPath, ParamValue::Text(text))
        | (ParamKind::FolderList { .. }, ParamValue::Text(text)) => Ok(DriverArg::Text(text.clone())),
        // A picked file is a path like any other string. Missed on the first pass, which left
        // `SPEAR_Par-Text-Frame_Format_Parser` unable to plan at all ("has no Praat
        // equivalent") — caught by the real-binary sweep, not by any unit test, because
        // nothing else in the catalog pairs a `FilePath` param with the Praat backend.
        (ParamKind::FilePath { .. } | ParamKind::FolderPath, ParamValue::FilePath(path)) => Ok(DriverArg::Text(path.clone())),
        (ParamKind::NumberList { separator, .. }, ParamValue::List(values)) => {
            // `{v}` on an f64 is what `driver::praat_number_literal` uses for a numeric
            // argument, and prints 2.0 as `2` — the list editor clamps every entry into the
            // param's own bounds, so nothing non-finite can reach here.
            let joined: Vec<String> = values.iter().map(|v| format!("{v}")).collect();
            Ok(DriverArg::Text(joined.join(separator)))
        }
        (ParamKind::Number { .. }, _)
        | (ParamKind::Toggle { .. }, _)
        | (ParamKind::Choice { .. }, _) => Err(PraatPlanError::ParamTypeMismatch { param: name() }),
        _ => Err(PraatPlanError::UnsupportedParamKind { param: name() }),
    }
}

/// Plan one Praat job.
///
/// `audiotools_dir` is the root of the praatAudioTools checkout; `def.bin` is a path relative to
/// it (e.g. `Distortion/Wavefolder__Foldback_.praat`), so the two join to the script to run.
/// Test-only now that every production caller supplies an interpreter. Kept because the ~25
/// tests below are about parameters, drivers and pause hoisting, none of which involve Python,
/// and threading a `None` through all of them would say nothing.
#[cfg(test)]
pub fn plan_praat_job(
    def: &ProcessDef,
    values: &[ParamValue],
    audiotools_dir: &Path,
) -> Result<PraatPlannedJob, PraatPlanError> {
    // One Sound: the selection. A variadic process planned through this entry point has not
    // been through a picker, which is right for every caller that has no UI behind it.
    plan_praat_job_with(def, values, audiotools_dir, None, 1)
}

/// [`plan_praat_job`] with an explicit Python interpreter for the `py` group.
///
/// A separate entry point rather than a fourth parameter on the original because the
/// interpreter is irrelevant to all but 34 of the 435 catalogued processes, and every existing
/// caller and test that has nothing to do with Python should not have to say so. `None` leaves
/// each script's own discovery in place, which is right when no app-owned venv exists: someone
/// with the packages on their system interpreter should keep working.
pub fn plan_praat_job_with(
    def: &ProcessDef,
    values: &[ParamValue],
    audiotools_dir: &Path,
    python_interpreter: Option<&Path>,
    picked_inputs: usize,
) -> Result<PraatPlannedJob, PraatPlanError> {
    if def.backend() != Backend::Praat {
        return Err(PraatPlanError::NotAPraatProcess);
    }
    if values.len() != def.params.len() {
        return Err(PraatPlanError::ParamCountMismatch {
            expected: def.params.len(),
            got: values.len(),
        });
    }

    // A hoisted param has no slot in the script's `form` -- the whole reason it lives in a
    // pause dialog is that Praat allows only one form -- so it is assigned inside the rewritten
    // copy instead of being passed positionally. Splitting here keeps the argument list exactly
    // what the script's own form declares, which is what Praat matches by position and count.
    let mut args = Vec::new();
    let mut blocks: BTreeMap<usize, Vec<Assignment>> = BTreeMap::new();
    // Same split, for the folder a script would otherwise ask for with `chooseDirectory$`: the
    // form has no slot for it either, so it is assigned in the copy rather than passed.
    let mut directories: Vec<(String, String)> = Vec::new();
    let mut staged: Vec<(String, Vec<u8>)> = Vec::new();
    // A side file's save dialog answered with a name in the run's folder (relative: the
    // rewritten copy runs from there).
    if let Some((variable, name)) = &def.praat_side_file {
        directories.push((variable.clone(), name.clone()));
    }
    let mut drawn: Vec<String> = Vec::new();
    // Numbers split out of one `key=value` field rejoin into a single argument at the position
    // of the first — see `ParamDef::key_value_group`. They are emitted consecutively by the
    // converter, so tracking just the run in progress is enough.
    let mut open_group: Option<(String, usize)> = None;
    for (i, value) in values.iter().enumerate() {
        let param = &def.params[i];
        // A row of the app's own: no form slot; `{row:Name}` in the source edits reads it.
        if param.praat_app_row {
            continue;
        }
        if let (Some(group), Some(key)) = (&param.key_value_group, &param.key_value_key) {
            let ParamValue::Number(number) = value else {
                return Err(PraatPlanError::ParamTypeMismatch { param: param.name.clone() });
            };
            let pair = format!("{key}={number}");
            match &open_group {
                // Same field as the previous param: append to the argument already placed.
                Some((open, at)) if open == group => {
                    if let Some(DriverArg::Text(text)) = args.get_mut(*at) {
                        text.push(' ');
                        text.push_str(&pair);
                    }
                }
                _ => {
                    open_group = Some((group.clone(), args.len()));
                    args.push(DriverArg::Text(pair));
                }
            }
            continue;
        }
        open_group = None;
        // A drawn curve has no form slot: its points are assigned where the script's drawing
        // loop would have filled them.
        if let Some(curve) = &param.praat_drawn_curve {
            let ParamValue::Breakpoints(points) = value else {
                return Err(PraatPlanError::ParamTypeMismatch { param: param.name.clone() });
            };
            drawn.push(format!("{} = {}", curve.count, points.len()));
            for (k, (t, v)) in points.iter().enumerate() {
                let at = curve.base + k + 1;
                let slot = |array: &str| {
                    if array.contains("{i}") { array.replace("{i}", &(k + 1).to_string()) } else { format!("{array}[{at}]") }
                };
                drawn.push(format!("{} = {}", slot(&curve.times), praat_number(*t)));
                drawn.push(format!("{} = {}", slot(&curve.values), praat_number(*v)));
            }
            continue;
        }
        // A hidden choice set in the drawing editor: assigned where the loop would have set it.
        if let Some(template) = &param.praat_assign {
            let v = match value {
                ParamValue::Choice(c) => (c + 1).to_string(),
                ParamValue::Number(n) => praat_number(*n),
                ParamValue::Toggle(t) => u8::from(*t).to_string(),
                _ => return Err(PraatPlanError::ParamTypeMismatch { param: param.name.clone() }),
            };
            drawn.push(template.replace("{v}", &v));
            continue;
        }
        // A form field the drawing decides (UPIC's Number_of_arcs): the highest arc with a pitch
        // point, at least 1.
        if def.praat_drawing.as_ref().and_then(|d| d.count_param.as_deref()) == Some(param.name.as_str()) {
            let highest = def
                .params
                .iter()
                .zip(values)
                .filter_map(|(p, v)| {
                    let c = p.praat_drawn_curve.as_ref()?;
                    let has_points = matches!(v, ParamValue::Breakpoints(b) if !b.is_empty());
                    (c.role.as_deref() == Some("pitch") && has_points).then_some(c.arc?)
                })
                .max()
                .unwrap_or(1);
            args.push(argument_for(def, i, &ParamValue::Number(highest as f64))?);
            continue;
        }
        // A file copied into the run's folder (a Scala scale), its chooser answered with the
        // copy's relative path ("./": the script derives its folder from the last slash).
        if let Some(name) = &param.praat_stage_as {
            let ParamValue::Text(v) = value else {
                return Err(PraatPlanError::ParamTypeMismatch { param: param.name.clone() });
            };
            let bytes = crate::model::scala::read_scale(v)
                .map_err(|message| PraatPlanError::StagedFile { param: param.name.clone(), message })?;
            staged.push((name.clone(), bytes));
            if let Some(variable) = &param.praat_directory_var {
                directories.push((variable.clone(), format!("./{name}")));
            }
            continue;
        }
        if let Some(variable) = &param.praat_directory_var {
            // A folder row gives Text; a file row answering a read-file dialog gives FilePath
            // (MatterGestureBridge's Matter, 2026-12-13).
            let (ParamValue::Text(path) | ParamValue::FilePath(path)) = value else {
                return Err(PraatPlanError::ParamTypeMismatch { param: param.name.clone() });
            };
            directories.push((variable.clone(), path.clone()));
            continue;
        }
        match param.praat_pause_block {
            Some(block) => blocks.entry(block).or_default().push(assignment_for(param, value)?),
            None => args.push(argument_for(def, i, value)?),
        }
    }

    let script_path = audiotools_dir.join(&def.bin);
    let form_locks: Vec<(String, FormLockValue)> = def.praat_form_locks.clone();
    // A script with no dialog to rewrite still needs a copy when it carries the branch-scoped
    // variable defect — see `rewrite::repair_branch_scoped_variables`. Detected by reading the
    // script here rather than recorded in the catalog, so it is re-derived every run and an
    // upstream fix takes effect immediately, with nothing here to go stale. Best-effort: an
    // unreadable script is not this function's failure to report, and the runner reads it again
    // and reports properly.
    let script_text = std::fs::read_to_string(&script_path).ok();
    let needs_branch_repair = script_text.as_deref().is_some_and(|source| {
        crate::model::praat::rewrite::repair_branch_scoped_variables(source) != source
    });
    // Read the same way, for the same reason: see `PraatPlannedJob::pin_temporary_directory`.
    let pin_temporary_directory = script_text.as_deref().is_some_and(|source| {
        crate::model::praat::python::rewrite_temporary_directory(source, "").1 > 0
    });
    let kept: BTreeMap<usize, Vec<String>> = def
        .praat_pause_keep
        .iter()
        .map(|keep| (keep.block, keep.lines.clone()))
        .collect();
    let input_loop = def.praat_drawing.as_ref().map(|drawing| {
        let mut lines = drawn;
        lines.extend(drawing.lines_after.iter().cloned());
        lines
    });
    let pause_rewrite = (!blocks.is_empty()
        || input_loop.is_some()
        || !kept.is_empty()
        || !form_locks.is_empty()
        || !directories.is_empty()
        || needs_branch_repair)
        .then(|| PauseRewrite {
            script_name: REWRITTEN_SCRIPT.to_string(),
            blocks,
            kept,
            form_locks,
            locks_only: def.praat_pauses_unreachable,
            directories,
            button_override: def.praat_pause_button,
            input_loop,
            input_anchors: def.praat_drawing.as_ref().and_then(|d| d.anchors.clone()),
        });
    let input_count = praat_input_count(def, picked_inputs);
    let save_picture = def.praat_always_picture || draws_picture(def, values);
    // A built-in ships with the app rather than living in the submodule, so there is nothing at
    // `script_path` to run — the runner writes the embedded text beside the driver instead. Same
    // shape as the pause rewrite below it, and mutually exclusive with it: a built-in has no
    // pause dialog to rewrite, being written here.
    let builtin_source = def
        .praat_builtin
        .then(|| super::builtin::source_for(&def.key))
        .flatten()
        .map(|source| BuiltinScript {
            script_name: super::builtin::BUILTIN_SCRIPT.to_string(),
            source: source.to_string(),
        });
    // A `py`-group script resolves its own interpreter, and on macOS resolves it to an absolute
    // path that `PATH` cannot influence — so the venv the app installed is bypassed and every
    // import fails. Repointing happens in a copy, like the pause rewrite, and under the same
    // filename: the runner applies whichever passes are asked for to **one** copy, in sequence.
    // That composition is not hypothetical — `Semantic_timbre_retrieval` is a `py`-group script
    // whose corpus folder is hoisted out of a `chooseDirectory$` call, so it needs both.
    let python_rewrite = def
        .praat_python_rewrite
        .then_some(python_interpreter)
        .flatten()
        .map(|interpreter| PythonRewrite {
            script_name: REWRITTEN_SCRIPT.to_string(),
            interpreter: interpreter.to_string_lossy().into_owned(),
        });
    // Both a rewritten copy and a built-in are siblings of the driver, so a bare filename
    // resolves — see `PauseRewrite::script_name`.
    let argument_fixes = def.praat_argument_fixes.clone();
    let cdp_dir = praat_uses_cdp_engine(def).then(String::new);
    let rewritten = pause_rewrite.is_some()
        || python_rewrite.is_some()
        || !argument_fixes.is_empty()
        || cdp_dir.is_some()
        || pin_temporary_directory;
    let called_script = match &builtin_source {
        Some(builtin) => builtin.script_name.clone(),
        None if rewritten => REWRITTEN_SCRIPT.to_string(),
        None => script_path.to_string_lossy().into_owned(),
    };
    let photo_input = praat_needs_photo(def);
    let gui_driver = if def.praat_open_in_praat {
        let path = script_path.to_string_lossy().into_owned();
        Some((
            crate::model::praat::driver::gui_driver_script(&path, &args, false).map_err(PraatPlanError::Driver)?,
            crate::model::praat::driver::gui_driver_script(&path, &args, true).map_err(PraatPlanError::Driver)?,
        ))
    } else {
        None
    };
    // Extra Sounds read back only while their toggle is on (or their choice is past its first
    // option, "Off": CorpusMosaic's Stereo_comparison).
    let extra_sounds = def.praat_extra_sounds.as_ref().and_then(|(toggle, filter)| {
        // No toggle: always (Rhythmic Imprinting's Compare and kept rhythm).
        if toggle.is_empty() {
            return Some(filter.clone());
        }
        let k = def.params.iter().position(|p| &p.name == toggle)?;
        matches!(values.get(k), Some(ParamValue::Toggle(true) | ParamValue::Choice(1..))).then(|| filter.clone())
    });
    let driver_source = driver_script(
        &called_script,
        &args,
        DriverOptions { input_count, save_picture, photo_input, save_textgrid: !def.praat_textgrid_tiers.is_empty(), extra_sounds: extra_sounds.clone(), marks_input: def.praat_marker_input, name_inputs: def.praat_name_inputs },
    )
    .map_err(PraatPlanError::Driver)?;

    Ok(PraatPlannedJob {
        driver_name: DRIVER_SCRIPT.to_string(),
        driver_source,
        input_names: (1..=input_count).map(input_wav_name).collect(),
        output_name: OUTPUT_WAV.to_string(),
        picture_name: save_picture.then(|| PICTURE_PNG.to_string()),
        collect_pages: def.praat_pages,
        textgrid_tiers: def.praat_textgrid_tiers.clone(),
        keep_report: def.praat_report || def.praat_run_only.is_some(),
        side_file: def.praat_side_file.as_ref().map(|(_, n)| n.clone()).or_else(|| def.praat_kept_file.as_ref().map(|(n, _)| n.clone())),
        staged,
        extra_sounds,
        // `{row:Name}`: that row's value (a toggle 1/0, a choice's 1-based option, a number, or
        // a text or path as a Praat string literal: Cellular Ensemble's Stems folder).
        source_edits: def
            .praat_source_edits
            .iter()
            .map(|(old, new)| {
                let mut new = new.clone();
                for (p, v) in def.params.iter().zip(values) {
                    let slot = format!("{{row:{}}}", p.name);
                    if new.contains(&slot) {
                        let text = match v {
                            ParamValue::Toggle(t) => u8::from(*t).to_string(),
                            ParamValue::Choice(c) => (c + 1).to_string(),
                            ParamValue::Number(n) => praat_number(*n),
                            ParamValue::Text(s) | ParamValue::FilePath(s) => super::driver::praat_string_literal(s),
                            _ => String::new(),
                        };
                        new = new.replace(&slot, &text);
                    }
                }
                (old.clone(), new)
            })
            .collect(),
        gui_driver,
        photo_input,
        script_path,
        label: def.title.clone(),
        pause_rewrite,
        builtin_source,
        python_rewrite,
        argument_fixes,
        cdp_dir,
        pin_temporary_directory,
    })
}

/// A number as Praat reads it: plain decimal, enough digits to round-trip.
fn praat_number(x: f64) -> String {
    if x.is_finite() { format!("{x}") } else { "0".into() }
}

/// Whether this Praat script hands its audio to CDP, and so needs `cdp_dir` set up as well as
/// Praat. Every script in upstream's `CDP/` folder does, and no other.
pub fn praat_uses_cdp_engine(def: &ProcessDef) -> bool {
    def.backend() == Backend::Praat && def.bin.starts_with("CDP/")
}

/// Whether this run will paint something into Praat's Picture window — i.e. whether the driver
/// should save it and the app should offer to show it.
///
/// True when any **toggle** whose name reads as a drawing switch is on. The names come from the
/// plugin's own `form` blocks and are wildly inconsistent (`Draw_visualization` on 267 entries,
/// `Show_visualization` on 14, then `Draw_response`, `Draw_spectrogram`, `Visualize`, …), so a
/// prefix match is the only thing that covers them without a 300-line table that the next
/// submodule bump would invalidate.
///
/// The prefixes are `scripts/convert_praat_audiotools.py`'s `SILENCE_RE` **minus**
/// `play|demo|open_|export`, and the exclusions are the interesting part: `play` costs the
/// selection's duration in real time and draws nothing; `demo` is Praat's Demo window, which
/// cannot be saved and which only two scripts touch anyway; `open_` never matched a real toggle
/// (only `Open_phase`, a glottal-source *number*, which cannot match here since the kind is
/// checked); and `export` writes its own files. Keep the two lists in step — if `SILENCE_RE`
/// grows a prefix, decide here whether it draws.
///
/// **Deliberately over-inclusive**, with no exclusion list for Info-window-only toggles like
/// `Show_info`. A false positive costs one wasted `Save as PNG` whose all-white result is
/// discarded by the blank check in `praat::picture`; a false negative silently loses a picture
/// the user asked for and gives them nothing to look at. Those are not comparable costs.
///
/// Checking `ParamKind::Toggle` and not just the name is what keeps `Visualization_delay` and
/// `Show_every_n_frames` — numbers, not switches — from matching.
pub fn draws_picture(def: &ProcessDef, values: &[ParamValue]) -> bool {
    def.params.iter().zip(values).any(|(param, value)| {
        matches!(param.kind, ParamKind::Toggle { .. })
            && matches!(value, ParamValue::Toggle(true))
            && is_picture_toggle_name(&param.name)
            && !param.praat_page_toggle
    })
}

/// Whether a parameter *name* reads as a drawing switch. Public because the UI greys these out
/// when the terminal cannot show a picture, and must agree exactly with what the planner will
/// actually act on.
pub fn is_picture_toggle_name(name: &str) -> bool {
    let name = name.to_ascii_lowercase();
    ["draw", "show", "visuali"].iter().any(|prefix| name.starts_with(prefix))
}

/// How many Sound objects this process expects selected.
///
/// `picked` is how many buffers the run actually supplies — the selection plus whatever the
/// variadic picker collected. It is ignored by every fixed-arity kind, which read their count
/// off `input` alone, and is the answer for `VariadicWav`/`GroupedWav`, whose count is a
/// property of the **run** rather than of the definition. That is the whole reason this takes an
/// argument at all: a variadic process has no count until someone has picked, so a function of
/// `def` alone could only ever have guessed, and guessed 1 — which is what silently handed
/// `Stereo_Mixer` a single Sound and left seven of its eight gain pairs unable to do anything.
///
/// Clamped to at least 1 for a variadic kind: `selectObject:` with no arguments is a syntax
/// error, and the driver omits the line entirely only for the genuinely zero-input kinds below.
///
/// `IoKind::DualWav` is CDP's existing "two input files" kind and carries over unchanged: the
/// meaning ("this process needs a second buffer, and the UI must offer a picker for it") is the
/// same on both backends even though the mechanism differs entirely.
pub fn praat_input_count(def: &ProcessDef, picked: usize) -> usize {
    // Reads the selection only in one mode (Kotoński): what the run was given.
    // Rhythmic Imprinting also reads the Second input in one mode: up to two.
    if def.praat_input_when.is_some() || !def.praat_input_any.is_empty() {
        return picked.min(if def.praat_second_input_any.is_empty() { 1 } else { 2 });
    }
    match def.input {
        IoKind::DualWav => 2,
        IoKind::VariadicWav | IoKind::GroupedWav => picked.max(1),
        // A process that creates its Sound rather than transforming one — Record, today. The
        // driver emits no `infile` field and no `selectObject:` for this, and the runner writes
        // no temp WAV, so such a process runs with no document open at all. That is the point of
        // it: needing something already loaded before you could record would defeat the feature.
        //
        // `Photo` counts zero for the same reason: the image sonifiers *generate* a Sound from a
        // picture. The picture is still selected before `runScript:`, but it is not a Sound and
        // so takes no slot here — the driver's `photo_input` handles it separately.
        IoKind::None | IoKind::Photo => 0,
        _ => 1,
    }
}

/// Whether this process wants a Praat `Photo` object selected — the four image-sonification
/// scripts, which `exitScript` immediately without one ("Please select a Photo object first.").
///
/// Read off `def.input` rather than sniffed from the params, so a hand-written user catalog
/// entry opts in the same way the generated ones do.
pub fn praat_needs_photo(def: &ProcessDef) -> bool {
    def.input == IoKind::Photo
}

/// Temp filename for the nth input (1-based), matching the driver's `Input_file_N` form field.
pub fn input_wav_name(index: usize) -> String {
    format!("in_{index}.wav")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::cdp::def::{Category, NumberScale, ParamDef};


    fn number(name: &str, default: f64) -> ParamDef {
        ParamDef {
            name: name.into(),
            description: String::new(),
            flag: None,
            automatable: false,
            required_envelope: false,
            curve_axis: Default::default(),
            required_list: false,
            list_is_time_sequence: false,
            before_outfile: false,
            praat_pause_block: None, praat_drawn_curve: None, praat_assign: None,
            praat_directory_var: None,
            praat_stage_as: None,
            shown_when: None,
            required_when: None,
            required_if: Vec::new(),
            pick_dir: None,
            audio_devices: None,
            random_when_zero: false,
            praat_page_toggle: false,
            praat_app_row: false,
            shown_any: Vec::new(),
            label: None,
            praat_option_values: None,
            option_labels: None,
            praat_auto_seed: None,
            key_value_group: None,
            key_value_key: None,
            range_scales_with_input_duration: false,
            default_from_dc_offset: false,
            rows_match_input_count: false,
            kind: ParamKind::Number {
                min: 0.0,
                max: 10.0,
                step: 0.1,
                default,
                exponential: false,
                scale: NumberScale::Plain,
                integer: false,
            },
        }
    }

    fn with_kind(name: &str, kind: ParamKind) -> ParamDef {
        ParamDef { kind, ..number(name, 0.0) }
    }

    fn praat_def(params: Vec<ParamDef>) -> ProcessDef {
        ProcessDef {
            key: "praat_distortion_wavefolder".into(),
            bin: "Distortion/Wavefolder__Foldback_.praat".into(),
            subprog: None,
            mode: None,
            title: "Wavefolder (Foldback)".into(),
            category: Category::Praat,
            subcategory: String::new(),
            short_description: String::new(),
            description: String::new(),
            input: IoKind::Wav,
            output: IoKind::Wav,
            stereo_native: true,
            output_is_stereo: false,
            input_channels: None,
            output_channels: None,
            output_new_buffer: false,
            interactive: false,
            praat_form_locks: Vec::new(),
            praat_pages: false,
            praat_pauses_unreachable: false,
            praat_textgrid_tiers: Vec::new(),
            praat_report: false,
            praat_apply_label: None,
            praat_open_in_praat: false,
            praat_side_file: None,
            praat_extra_sounds: None,
            praat_apply_label_extra: None,
            praat_linked_rows: None,
            praat_marker_input: false,
            native_panel: None,
            praat_apply_when: None,
            praat_page_reset: None,
            praat_page_resets: Vec::new(),
            praat_extra_label: None,
            praat_extra_split_channels: false,
            praat_input_any: Vec::new(),
            praat_second_input_any: Vec::new(),
            praat_live_log: None,
            praat_always_picture: false,
            praat_name_inputs: false,
            praat_extra_names_verbatim: false,
            praat_apply_only_rows: Vec::new(),
            praat_mono_when: None,
            praat_run_only: None,
            praat_uncached: false,
            praat_sound_line: false,
            praat_pages_as_rows: false,
            praat_extra_number_from_name: false,
            praat_kept_file: None,
            praat_input_when: None,
            praat_source_edits: Vec::new(),
            praat_preset_menus: Vec::new(),
            praat_conflicts: None,
            praat_builtin: false,
            praat_python_rewrite: false, praat_argument_fixes: Vec::new(), praat_pause_button: None, praat_pause_keep: Vec::new(), praat_pause_titles: Vec::new(), praat_drawing: None,
            requires_simple_wav_input: false,
            sidecar_extension: None,
            min_inputs: None,
            needs_head_tail_marks: false,
            head_tail_marks_unpaired: false,
            flags_before_infile: false,
            channel_split: None,
            spec_grab_prepass: false,
            preset_param: None,
            preset_custom_option: 0,
            script_presets: Vec::new(),
            params,
            param_notes: Vec::new(),
            cdp_layout: None,
        }
    }

    #[test]
    fn the_script_path_is_the_checkout_joined_with_the_relative_bin() {
        let def = praat_def(vec![]);
        let job = plan_praat_job(&def, &[], Path::new("/opt/audiotools")).unwrap();
        assert_eq!(
            job.script_path,
            PathBuf::from("/opt/audiotools/Distortion/Wavefolder__Foldback_.praat")
        );
        assert!(job.driver_source.contains("/opt/audiotools/Distortion/Wavefolder__Foldback_.praat"));
    }

    #[test]
    fn a_number_param_becomes_a_bare_numeric_argument() {
        let def = praat_def(vec![number("Threshold", 0.5)]);
        let job = plan_praat_job(&def, &[ParamValue::Number(0.25)], Path::new("/p")).unwrap();
        assert!(job.driver_source.contains(".praat\", 0.25\n"));
    }

    /// A Praat `boolean` field reads `0`/`1`, not `no`/`yes` — confirmed empirically against
    /// the real binary during the feasibility probe.
    #[test]
    fn a_toggle_becomes_zero_or_one() {
        let def = praat_def(vec![with_kind("Play_result", ParamKind::Toggle { default: false })]);
        let off = plan_praat_job(&def, &[ParamValue::Toggle(false)], Path::new("/p")).unwrap();
        assert!(off.driver_source.contains(".praat\", 0\n"));
        let on = plan_praat_job(&def, &[ParamValue::Toggle(true)], Path::new("/p")).unwrap();
        assert!(on.driver_source.contains(".praat\", 1\n"));
    }

    /// The whole reason `ParamKind::Choice` fits Praat: it already stores labels, and Praat
    /// matches an `optionmenu` by label rather than by index.
    #[test]
    fn a_choice_becomes_its_option_label_not_its_index() {
        let def = praat_def(vec![with_kind(
            "Preset",
            ParamKind::Choice {
                options: vec!["Custom (use settings below)".into(), "Hard Fold".into()],
                default: 0,
            },
        )]);
        let job = plan_praat_job(&def, &[ParamValue::Choice(1)], Path::new("/p")).unwrap();
        assert!(job.driver_source.contains(".praat\", \"Hard Fold\"\n"));
        assert!(!job.driver_source.contains(".praat\", 1\n"));
    }

    #[test]
    fn params_are_emitted_in_declaration_order() {
        let def = praat_def(vec![
            with_kind(
                "Preset",
                ParamKind::Choice { options: vec!["Custom".into()], default: 0 },
            ),
            number("Threshold", 0.5),
            with_kind("Bipolar", ParamKind::Toggle { default: true }),
        ]);
        let job = plan_praat_job(
            &def,
            &[ParamValue::Choice(0), ParamValue::Number(0.5), ParamValue::Toggle(true)],
            Path::new("/p"),
        )
        .unwrap();
        assert!(job.driver_source.contains(".praat\", \"Custom\", 0.5, 1\n"));
    }

    /// Praat fills a form strictly by position and count, so a mismatch has to be caught before
    /// it becomes an opaque `Found N arguments but expected more.` at exit 255.
    #[test]
    fn too_few_values_is_refused_before_running() {
        let def = praat_def(vec![number("a", 1.0), number("b", 2.0)]);
        assert_eq!(
            plan_praat_job(&def, &[ParamValue::Number(1.0)], Path::new("/p")),
            Err(PraatPlanError::ParamCountMismatch { expected: 2, got: 1 })
        );
    }

    #[test]
    fn a_choice_index_past_the_options_is_refused() {
        let def = praat_def(vec![with_kind(
            "Preset",
            ParamKind::Choice { options: vec!["Only".into()], default: 0 },
        )]);
        assert_eq!(
            plan_praat_job(&def, &[ParamValue::Choice(3)], Path::new("/p")),
            Err(PraatPlanError::ChoiceOutOfRange {
                param: "Preset".into(),
                index: 3,
                options: 1,
            })
        );
    }

    #[test]
    fn a_value_of_the_wrong_type_is_refused() {
        let def = praat_def(vec![number("Threshold", 0.5)]);
        assert_eq!(
            plan_praat_job(&def, &[ParamValue::Toggle(true)], Path::new("/p")),
            Err(PraatPlanError::ParamTypeMismatch { param: "Threshold".into() })
        );
    }

    /// A datafile-shaped kind cannot be spelled as a Praat form argument. Converted entries
    /// never produce one, but a hand-written user entry could.
    #[test]
    fn a_datafile_shaped_param_is_refused_with_its_name() {
        let def = praat_def(vec![with_kind(
            "Taps",
            ParamKind::Table { columns: vec![], time_column: None, transposed: false, default_rows: vec![], group_rows: false, fill_with_zero_level: false, join_previous_file: false },
        )]);
        assert_eq!(
            plan_praat_job(&def, &[ParamValue::Table(vec![])], Path::new("/p")),
            Err(PraatPlanError::UnsupportedParamKind { param: "Taps".into() })
        );
    }

    /// The app's CDP folder reaches only the scripts that run CDP, and such a script always
    /// runs as a copy, because the original looks for programs in its own folder.
    #[test]
    fn only_a_script_in_the_cdp_folder_runs_as_a_copy_with_the_cdp_dir() {
        let mut def = praat_def(vec![]);
        def.bin = "CDP/CDP_Chain_1.praat".into();
        let mut job = plan_praat_job(&def, &[], Path::new("/p")).unwrap();
        job.set_cdp_dir("/home/u/cdp");
        assert_eq!(job.cdp_dir.as_deref(), Some("/home/u/cdp"));
        assert_eq!(job.rewritten_script_name(), Some(REWRITTEN_SCRIPT));

        def.bin = "Spectral/Whatever.praat".into();
        let mut job = plan_praat_job(&def, &[], Path::new("/p")).unwrap();
        job.set_cdp_dir("/home/u/cdp");
        assert_eq!(job.cdp_dir, None);
        assert_eq!(job.rewritten_script_name(), None);
    }

    /// A variadic process's input count is a property of the **run**, not of the definition, so
    /// the planner has to be told. This is the assertion that would have failed before the
    /// count was plumbed through: `praat_input_count` answered 1 for `VariadicWav` however many
    /// buffers the picker had collected, so the driver emitted a one-`infile` form and Praat
    /// saw a single Sound selected — `Stereo_Mixer` then mixed one Sound and reported success.
    #[test]
    fn a_variadic_process_plans_one_input_file_per_picked_buffer() {
        let mut def = praat_def(vec![]);
        def.input = IoKind::VariadicWav;
        for picked in [1usize, 2, 5, 8] {
            let job = plan_praat_job_with(&def, &[], Path::new("/p"), None, picked).unwrap();
            assert_eq!(job.input_names.len(), picked, "{picked} buffers -> {picked} temp WAVs");
            let expected: Vec<String> =
                (1..=picked).map(|i| format!("snd{i}")).collect();
            assert!(
                job.driver_source.contains(&format!("selectObject: {}\n", expected.join(", "))),
                "all {picked} Sounds must be selected together:\n{}",
                job.driver_source
            );
            for i in 1..=picked {
                assert!(job.driver_source.contains(&format!("    infile Input_file_{i}\n")));
            }
        }
    }

    /// Zero would emit `selectObject:` with no arguments, which is a syntax error rather than a
    /// no-op — the driver omits that line only for the genuinely zero-input kinds, and a
    /// variadic process is not one of them.
    #[test]
    fn a_variadic_process_never_plans_zero_inputs() {
        let mut def = praat_def(vec![]);
        def.input = IoKind::VariadicWav;
        let job = plan_praat_job_with(&def, &[], Path::new("/p"), None, 0).unwrap();
        assert_eq!(job.input_names.len(), 1);
        assert!(!job.driver_source.contains("selectObject: \n"));
    }

    /// `IoKind::DualWav` carries over from CDP unchanged: it means "needs a second buffer" on
    /// both backends, even though CDP passes a second filename on argv while Praat selects a
    /// second Sound object.
    #[test]
    fn a_dual_wav_process_plans_two_input_files() {
        let mut def = praat_def(vec![]);
        def.input = IoKind::DualWav;
        let job = plan_praat_job(&def, &[], Path::new("/p")).unwrap();
        assert_eq!(job.input_names, vec!["in_1.wav", "in_2.wav"]);
        assert!(job.driver_source.contains("selectObject: snd1, snd2"));
    }

    #[test]
    fn an_ordinary_process_plans_exactly_one_input_file() {
        let job = plan_praat_job(&praat_def(vec![]), &[], Path::new("/p")).unwrap();
        assert_eq!(job.input_names, vec!["in_1.wav"]);
    }

    fn toggle(name: &str) -> ParamDef {
        with_kind(name, ParamKind::Toggle { default: false })
    }

    /// The whole point: the toggle that 267 catalog entries carry now reaches the driver as a
    /// request for a picture rather than as a switch with no observable effect.
    #[test]
    fn a_draw_visualization_toggle_that_is_on_plans_a_picture() {
        let def = praat_def(vec![toggle("Draw_visualization")]);
        let job = plan_praat_job(&def, &[ParamValue::Toggle(true)], Path::new("/p")).unwrap();
        assert_eq!(job.picture_name.as_deref(), Some(PICTURE_PNG));
        assert!(job.driver_source.contains("Save as 300-dpi PNG file:"));
    }

    #[test]
    fn the_same_toggle_turned_off_plans_no_picture() {
        let def = praat_def(vec![toggle("Draw_visualization")]);
        let job = plan_praat_job(&def, &[ParamValue::Toggle(false)], Path::new("/p")).unwrap();
        assert_eq!(job.picture_name, None);
        assert!(!job.driver_source.contains("PNG"));
    }

    /// The plugin spells this switch a dozen different ways, so the prefix match has to cover
    /// all of them — a table of exact names would rot at the next submodule bump.
    #[test]
    fn every_spelling_of_the_drawing_switch_counts() {
        for name in [
            "Draw_visualization",
            "Show_visualization",
            "Draw_response",
            "Draw_spectrogram",
            "Visualize",
            "show_ANALYSIS", // matched case-insensitively
        ] {
            let def = praat_def(vec![toggle(name)]);
            let job = plan_praat_job(&def, &[ParamValue::Toggle(true)], Path::new("/p")).unwrap();
            assert!(job.picture_name.is_some(), "{name} was not treated as a drawing toggle");
        }
    }

    /// `Play_result` is on 257 entries and is the one switch that must *not* count: it draws
    /// nothing and costs the selection's duration in real time.
    #[test]
    fn a_play_toggle_alone_plans_no_picture() {
        let def = praat_def(vec![toggle("Play_result")]);
        let job = plan_praat_job(&def, &[ParamValue::Toggle(true)], Path::new("/p")).unwrap();
        assert_eq!(job.picture_name, None);
    }

    /// Checking the *kind* and not just the name is what keeps a number like
    /// `Visualization_delay` from being read as a request to draw.
    #[test]
    fn a_number_whose_name_starts_like_a_drawing_switch_is_not_one() {
        let def = praat_def(vec![number("Visualization_delay", 0.25)]);
        let job = plan_praat_job(&def, &[ParamValue::Number(0.25)], Path::new("/p")).unwrap();
        assert_eq!(job.picture_name, None);
    }

    /// A real entry carries several toggles at once; one drawing switch anywhere in the list is
    /// enough, whatever its position.
    #[test]
    fn one_drawing_toggle_among_many_params_is_enough() {
        let def = praat_def(vec![
            number("Threshold", 0.5),
            toggle("Play_result"),
            toggle("Draw_visualization"),
        ]);
        let job = plan_praat_job(
            &def,
            &[ParamValue::Number(0.5), ParamValue::Toggle(false), ParamValue::Toggle(true)],
            Path::new("/p"),
        )
        .unwrap();
        assert!(job.picture_name.is_some());
    }

    /// The two backends must not accept each other's definitions.
    #[test]
    fn a_cdp_process_is_refused() {
        let mut def = praat_def(vec![]);
        def.category = Category::Time;
        def.bin = "blur".into();
        assert_eq!(
            plan_praat_job(&def, &[], Path::new("/p")),
            Err(PraatPlanError::NotAPraatProcess)
        );
    }

    /// A hoisted field whose pre-fill the script computes at run time (Reich Generator's random
    /// loop regions). Left on auto, the field's variable must be assigned from that seed where
    /// the pause stood — *not* left unassigned: the seed and the field are often different
    /// variables, and an unassigned one is "Unknown variable" further down. A typed number
    /// overrides the seed like any other hoisted value.
    #[test]
    fn an_auto_field_is_assigned_from_its_seed_and_a_typed_one_from_its_value() {
        let source = "form Test\n    real Gain 1\nendform\n\
                      sugStart = 0.25\n\
                      beginPause: \"Regions\"\n    real: \"Region_start\", fixed$(sugStart, 3)\n\
                      clicked = endPause: \"Cancel\", \"Render\", 2, 1\n\
                      appendInfoLine: region_start\n";
        let auto = ParamDef {
            praat_pause_block: Some(0), praat_drawn_curve: None, praat_assign: None,
            praat_auto_seed: Some("sugStart".into()),
            ..number("Region_start", 0.0)
        };
        let def = praat_def(vec![number("Gain", 1.0), auto]);
        let script = |value: ParamValue| {
            let job = plan_praat_job(&def, &[ParamValue::Number(1.0), value], Path::new("/plugin"))
                .expect("plans");
            let rewrite = job.pause_rewrite.expect("a hoisted param rewrites");
            crate::model::praat::rewrite::rewrite_pause_blocks(source, &rewrite.blocks, &[], None)
                .expect("rewrites")
        };

        let left_on_auto = script(ParamValue::Auto);
        assert!(left_on_auto.contains("region_start = sugStart"), "{left_on_auto}");
        assert!(!left_on_auto.contains("beginPause"), "the pause must be gone: {left_on_auto}");

        let typed = script(ParamValue::Number(1.5));
        assert!(typed.contains("region_start = 1.5"), "{typed}");
        assert!(!typed.contains("sugStart\n"), "a typed value replaces the seed: {typed}");
    }

    /// Auto has no spelling as a positional `runScript:` argument — Praat cannot skip one — and
    /// a seed is spliced into the script, so anything but a bare identifier is refused.
    #[test]
    fn auto_is_refused_on_a_form_field_and_with_a_seed_that_is_not_a_name() {
        let on_form = praat_def(vec![ParamDef {
            praat_auto_seed: Some("x".into()),
            ..number("Gain", 1.0)
        }]);
        assert!(matches!(
            plan_praat_job(&on_form, &[ParamValue::Auto], Path::new("/plugin")),
            Err(PraatPlanError::ParamTypeMismatch { .. })
        ));

        for seed in ["a + b", "x$", ".local", "1x", "", "x\nexitScript ()"] {
            let def = praat_def(vec![ParamDef {
                praat_pause_block: Some(0), praat_drawn_curve: None, praat_assign: None,
                praat_auto_seed: Some(seed.into()),
                ..number("Region_start", 0.0)
            }]);
            assert!(
                matches!(
                    plan_praat_job(&def, &[ParamValue::Auto], Path::new("/plugin")),
                    Err(PraatPlanError::ParamTypeMismatch { .. })
                ),
                "seed {seed:?} must be refused"
            );
        }
    }
}

#[cfg(test)]
mod pause_hoist_tests {
    use super::*;
    use crate::model::cdp::CdpCatalog;

    fn checkout() -> PathBuf {
        Path::new(crate::REPO_ROOT).join("third_party/praat-audiotools")
    }

    /// The whole point, end to end but without Praat: take a real catalog entry, plan it with
    /// real values, apply the rewrite to the real script, and check the values are *in* the
    /// script that would run. A rewrite that dropped them would still exit 0 and still produce
    /// audio — just the default sound every time — so the smoke test cannot catch this.
    #[test]
    fn a_hoisted_value_reaches_the_script_that_will_run() {
        let Ok(source) =
            std::fs::read_to_string(checkout().join("Distortion/Sidechain_Feedback_VCA.praat"))
        else {
            return; // submodule not initialised
        };
        let (catalog, _) = CdpCatalog::load(None);
        let def = catalog.find("praat_distortion_sidechain_feedback_vca").expect("entry exists");

        // Defaults everywhere, except the two hoisted fields set to something distinctive.
        let mut values: Vec<ParamValue> =
            def.params.iter().map(|p| p.kind.default_value()).collect();
        let gain = def.params.iter().position(|p| p.name == "Output_Gain").expect("Output_Gain");
        let mode = def.params.iter().position(|p| p.name == "Spatial_Mode").expect("Spatial_Mode");
        values[gain] = ParamValue::Number(0.375);
        values[mode] = ParamValue::Choice(3); // "Pseudo-Binaural (Delay/Filter)", the 4th option

        assert!(
            def.params[gain].praat_pause_block.is_some(),
            "Output_Gain must be a hoisted param, or this test proves nothing"
        );

        let job = plan_praat_job(def, &values, &checkout()).expect("plans");
        let rewrite = job.pause_rewrite.as_ref().expect("this entry rewrites");
        let script = crate::model::praat::rewrite::rewrite_pause_blocks(&source, &rewrite.blocks, &[], None)
            .expect("rewrites");

        // The exact variable names the script reads further down — note `output_Gain` keeps its
        // capital G, and the optionmenu sets both forms.
        assert!(script.contains("output_Gain = 0.375"), "the typed gain must reach the script");
        assert!(script.contains("spatial_Mode = 4"));
        assert!(script.contains("spatial_Mode$ = \"Pseudo-Binaural (Delay/Filter)\""));

        // A hoisted param must NOT also be passed as a runScript: argument — the script's form
        // has no slot for it, and Praat matches arguments by position and count.
        let form_params = def.params.iter().filter(|p| p.praat_pause_block.is_none()).count();
        assert_eq!(
            job.driver_source.matches(", ").count() >= form_params,
            true,
            "driver should carry the form's params only"
        );
        assert!(
            !job.driver_source.contains("0.375"),
            "a hoisted value must travel in the script, not on the argument list"
        );
    }

    /// Every argument fix the catalog carries must still match a call in the pinned chain. One
    /// that does not means the catalog and the scripts were generated apart — the runner would
    /// refuse that chain — or upstream fixed the chain and the converter was not re-run.
    #[test]
    fn every_chain_argument_fix_still_applies_to_its_chain() {
        let (catalog, _) = CdpCatalog::load(None);
        for def in catalog.processes.iter().filter(|d| !d.praat_argument_fixes.is_empty()) {
            let Ok(source) = std::fs::read_to_string(checkout().join(&def.bin)) else {
                return; // submodule not initialised
            };
            let (_, unmatched) = crate::model::praat::rewrite::fix_chain_arguments(
                &source,
                &def.praat_argument_fixes,
                "/plugin/Vector Chain",
            );
            assert!(unmatched.is_empty(), "{}: {unmatched:?} match no call", def.key);
        }
    }

    /// What an auto param must be for the rest of the app to treat it right: a number (the only
    /// kind the dialog shows "auto" for), hoisted (a positional argument cannot be left out),
    /// seeded from a bare name (it is spliced into the script), and without a closed range —
    /// the dialog gives it no slider, because the value is not known until the run, and a
    /// range would make every other part of the dialog expect one.
    #[test]
    fn every_auto_param_is_a_hoisted_open_ended_number_with_a_named_seed() {
        let (catalog, _) = CdpCatalog::load(None);
        for def in &catalog.processes {
            for param in def.params.iter().filter(|p| p.praat_auto_seed.is_some()) {
                let what = format!("{} / {}", def.key, param.name);
                let ParamKind::Number { min, max, .. } = &param.kind else {
                    panic!("{what}: auto on a non-number");
                };
                assert!(param.praat_pause_block.is_some(), "{what}: auto on a form field");
                assert!(
                    super::is_praat_identifier(param.praat_auto_seed.as_deref().unwrap()),
                    "{what}: seed is not a bare name"
                );
                // `param_slider::applies`, restated: `model` does not reach into `ui`.
                assert!(
                    !(min.is_finite() && max.is_finite() && max > min),
                    "{what}: an auto field must not have a closed range"
                );
            }
        }
    }

    /// The same end-to-end check for a hoisted *folder*, and it needs to be its own test for the
    /// same reason: a rewrite that dropped the path would still exit 0. It would just run
    /// against whatever `pairRoot$` happened to be — the empty string, so
    /// `Create Strings as file list: … "/good/*.wav"` would find nothing and the run would fail
    /// somewhere far from the cause.
    #[test]
    fn a_hoisted_folder_reaches_the_script_that_will_run() {
        let Ok(source) = std::fs::read_to_string(
            checkout().join("Analysis/OT_Grammar_Learning_from_Audio.praat"),
        ) else {
            return; // submodule not initialised
        };
        let (catalog, _) = CdpCatalog::load(None);
        let def = catalog
            .find("praat_analysis_ot_grammar_learning_from_audio")
            .expect("entry exists");

        let folder = def
            .params
            .iter()
            .position(|p| p.praat_directory_var.as_deref() == Some("pairRoot$"))
            .expect("the folder must be a hoisted param, or this test proves nothing");
        let mut values: Vec<ParamValue> =
            def.params.iter().map(|p| p.kind.default_value()).collect();
        values[folder] = ParamValue::Text("/corpora/ot pairs".into());

        let job = plan_praat_job(def, &values, &checkout()).expect("plans");
        let rewrite = job.pause_rewrite.as_ref().expect("this entry rewrites");
        let script =
            crate::model::praat::rewrite::rewrite_directory_choosers(&source, &rewrite.directories)
                .expect("rewrites");

        assert!(script.contains("pairRoot$ = \"/corpora/ot pairs\""), "the folder must be assigned");
        // And, like a hoisted pause param, must not *also* travel as a runScript: argument —
        // the script's form has no slot for it, and Praat matches arguments by position.
        assert!(
            !job.driver_source.contains("/corpora/ot pairs"),
            "a hoisted folder must travel in the script, not on the argument list"
        );
    }

    /// Every param kind the Praat catalog actually uses must have an argument spelling.
    ///
    /// This is the test that was missing when `ParamKind::FilePath` reached the Praat catalog
    /// for the first time: nothing else pairs that kind with this backend, so the gap only
    /// surfaced in the real-binary sweep, as `SPEAR_Par-Text-Frame_Format_Parser` failing to
    /// plan at all with "has no Praat equivalent". Planning every entry at its defaults costs a
    /// fraction of a second and closes the whole class.
    #[test]
    fn every_praat_entry_plans_at_its_defaults() {
        use crate::model::cdp::def::Backend;
        let (catalog, _) = CdpCatalog::load(None);
        let mut failures = Vec::new();
        for def in catalog.processes.iter().filter(|p| p.backend() == Backend::Praat) {
            // An auto row opens on `Auto`, as in the dialog, not on its placeholder number, and a
            // drawn curve on its flat line.
            let values: Vec<ParamValue> = def
                .params
                .iter()
                .map(|p| {
                    if p.praat_auto_seed.is_some() || p.praat_drawn_curve.is_some() {
                        p.default_value()
                    } else {
                        p.kind.default_value()
                    }
                })
                .collect();
            if let Err(err) = plan_praat_job(def, &values, &checkout()) {
                failures.push(format!("{}: {err}", def.key));
            }
        }
        assert!(failures.is_empty(), "entries that cannot be planned:\n  {}", failures.join("\n  "));
    }

    /// Numbers split out of a `key=value` field must rebuild exactly one argument holding every
    /// key, and must not each become an argument of their own — Praat matches a script's form by
    /// position and count, so a stray extra argument shifts everything after it.
    #[test]
    fn key_value_numbers_rejoin_into_one_argument() {
        let (catalog, _) = CdpCatalog::load(None);
        let def = catalog
            .find("praat_spatial_surround_physics_based_stereo_dynamics")
            .expect("entry exists");
        let mut values: Vec<ParamValue> =
            def.params.iter().map(|p| p.kind.default_value()).collect();
        // Change one key, so the test proves the typed value travels rather than the default.
        let grav = def.params.iter().position(|p| p.name == "Physics_grav").expect("Physics_grav");
        values[grav] = ParamValue::Number(1.62); // lunar gravity
        let job = plan_praat_job(def, &values, &checkout()).expect("plans");

        assert!(
            job.driver_source.contains("\"h0=1.2 v0=6 grav=1.62 rest=0.75 bounces=8\""),
            "the five Physics keys must arrive as one argument:\n{}",
            job.driver_source
        );
        // Three separate fields, three separate arguments — not one merged blob.
        assert!(job.driver_source.contains("\"start=-0.9 end=0.9 cycles=2\""), "Pan_path");
        assert!(job.driver_source.contains("\"width=3 listener=4 ref=1\""), "Geometry");
        // And the argument count still matches the script's own form, which is what Praat
        // checks: one argument per *field*, not per key.
        let groups: std::collections::BTreeSet<_> =
            def.params.iter().filter_map(|p| p.key_value_group.clone()).collect();
        let split_params = def.params.iter().filter(|p| p.key_value_group.is_some()).count();
        assert_eq!(groups.len(), 3);
        assert_eq!(split_params, 11, "eleven numbers collapsing into three arguments");
    }

    /// The nine split entries differ in exactly the way they should: each pins `algorithm$` to
    /// its own algorithm, which is what every one of the script's `if algorithm$ = "…"` guards
    /// tests.
    #[test]
    fn each_convolver_variant_pins_its_own_algorithm() {
        let Ok(source) =
            std::fs::read_to_string(checkout().join("Reverb/Universal_Convolution_Generator.praat"))
        else {
            return;
        };
        let (catalog, _) = CdpCatalog::load(None);
        let variants: Vec<_> = catalog
            .processes
            .iter()
            .filter(|p| p.key.starts_with("praat_reverb_universal_convolution_generator"))
            .collect();
        assert_eq!(variants.len(), 9, "one entry per algorithm");

        for def in variants {
            let values: Vec<ParamValue> =
                def.params.iter().map(|p| p.kind.default_value()).collect();
            let job = plan_praat_job(def, &values, &checkout()).expect("plans");
            let rewrite = job.pause_rewrite.as_ref().expect("rewrites");
            let script =
                crate::model::praat::rewrite::rewrite_pause_blocks(&source, &rewrite.blocks, &[], None)
                    .expect("rewrites");
            // Read from the entry's own locked Algorithm choice, not parsed out of the title:
            // one of the algorithms is literally "Fibonacci (Mono)", so splitting the title on
            // its parentheses picks up "Mono".
            let algorithm = def
                .params
                .iter()
                .find(|p| p.name == "Algorithm")
                .expect("every variant keeps its Algorithm param");
            let ParamKind::Choice { options, .. } = &algorithm.kind else {
                panic!("{}: Algorithm must stay a choice", def.key)
            };
            assert_eq!(options.len(), 1, "{}: locked to exactly one algorithm", def.key);
            let label = &options[0];
            assert!(
                script.contains(&format!("algorithm$ = \"{label}\"")),
                "{}: must pin algorithm$ to {label:?}",
                def.key
            );
            // This script declares no `form`, so nothing travels on the argument list at all.
            assert!(
                job.driver_source.contains(&format!("runScript: \"{REWRITTEN_SCRIPT}\"\n")),
                "{}: must call the rewritten copy with no arguments",
                def.key
            );
        }
    }
}

#[cfg(test)]
mod interactive_tests {
    use super::*;
    use crate::model::cdp::CdpCatalog;

    /// A process that opens its own window is marked, and it is the Python-GUI kind rather than
    /// the Praat-`beginPause` kind — those two look alike and behave nothing alike. The marker
    /// is what stops the runner killing a run mid-edit, which is how "broken pipe" on Apply
    /// happened.
    #[test]
    fn a_python_gui_process_is_marked_interactive() {
        let (catalog, _) = CdpCatalog::load(None);
        let interactive: Vec<_> = catalog.processes.iter().filter(|p| p.interactive).collect();
        assert!(!interactive.is_empty(), "the py group ships at least one Tk editor");
        for def in &interactive {
            assert!(
                def.bin.starts_with("py/"),
                "{}: only the Python-helper group can open a window that works — Praat's own \
                 beginPause segfaults under --run and must stay excluded, not marked",
                def.key
            );
            // It still has to be a plannable process, not a special case that skips the pipeline.
            let values: Vec<ParamValue> =
                def.params.iter().map(|p| p.kind.default_value()).collect();
            plan_praat_job(def, &values, Path::new("/plugins"))
                .unwrap_or_else(|e| panic!("{}: {e}", def.key));
        }
    }

    /// The four image sonifiers, as the catalog actually ships them.
    ///
    /// Each assertion is a thing that would fail *silently* if wrong: a Sound input would make
    /// the runner write a temp WAV the script never reads (and, with no document open, refuse
    /// to run at all); a missing `photo_input` would give the driver no `Photo_file` field
    /// while the runner still put a path on argv, which Praat answers with a bare exit 255.
    #[test]
    fn the_image_sonifiers_ask_for_a_photo_and_no_sound() {
        let (catalog, _) = CdpCatalog::load(None);
        let photo: Vec<_> =
            catalog.processes.iter().filter(|p| p.input == IoKind::Photo).collect();
        assert_eq!(photo.len(), 4, "the four image sonifiers, no more and no fewer");
        for def in &photo {
            assert_eq!(praat_input_count(def, 1), 0, "{}: reads a picture, not a buffer", def.key);
            assert!(praat_needs_photo(def), "{}", def.key);
            let values: Vec<ParamValue> =
                def.params.iter().map(|p| p.kind.default_value()).collect();
            let planned = plan_praat_job(def, &values, Path::new("/plugins"))
                .unwrap_or_else(|e| panic!("{}: {e}", def.key));
            assert!(planned.photo_input, "{}: the driver was not told to read one", def.key);
            assert!(planned.input_names.is_empty(), "{}: no temp WAV to write", def.key);
            assert!(
                planned.driver_source.contains("infile Photo_file"),
                "{}: driver has no photo field",
                def.key
            );
        }
    }

    /// The inverse, across the whole catalog: no other process may claim a photo. `photo_input`
    /// drives an extra argv slot, so a stray one would break that process's runs entirely.
    #[test]
    fn no_other_process_asks_for_a_photo() {
        let (catalog, _) = CdpCatalog::load(None);
        for def in catalog.processes.iter().filter(|p| p.input != IoKind::Photo) {
            assert!(!praat_needs_photo(def), "{}", def.key);
        }
    }
}
