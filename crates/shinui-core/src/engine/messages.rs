//! What a failed node run says to the user: a one-line reason and the full details.
//!
//! The wording for CDP, Praat and plan errors is tui-wave's (`cdp_error_lines`,
//! `praat_error_lines`, `cdp_plan_error_message`), copied as behaviour. Lines for errors that are
//! new in shinui are marked; the user reviews the wording when the failure card is built (M2).

use crate::cdp::runner::CdpError;
use crate::engine::exec::NodeError;
use crate::model::cdp::pipeline::{PlanError, MIN_HEAD_TAIL_PAIRS};
use crate::praat::PraatError;

/// `(reason, details)`: the reason is one line; the details are every line, the program's own
/// output included.
pub fn describe(e: &NodeError) -> (String, Vec<String>) {
    let lines = lines(e);
    let reason = lines.first().cloned().unwrap_or_default();
    (reason, lines)
}

fn lines(e: &NodeError) -> Vec<String> {
    match e {
        NodeError::Cancelled => vec!["Cancelled.".into()],
        NodeError::Cdp(err) => cdp_lines(err),
        NodeError::Praat(err) => praat_lines(err),
        NodeError::Plan(err) => vec![plan_message(err)],
        NodeError::Airwindows(err) => vec![err.to_string()],
        // New in shinui:
        NodeError::CdpSetup(msg) => vec![format!("CDP isn't set up: {msg}")],
        NodeError::PraatSetup(msg) => vec![format!("Praat isn't set up: {msg}")],
        NodeError::Envelope(err) => vec![format!("{err:?}")],
        NodeError::Input(msg) => vec![format!("Couldn't read the input file: {msg}")],
        NodeError::NoAudio => vec![
            "The process finished without an error but produced no audio.".into(),
            "A waveset or grain process does this when its input has too little to work with — try a longer selection, or a gentler setting.".into(),
        ],
        NodeError::Unsupported(what) => vec![format!("Not supported yet: {what}")],
        NodeError::Panicked(message) => internal(message),
        NodeError::Channels(reason) => vec![reason.clone()],
        NodeError::MissingPhoto => vec!["No image picked.".into()],
    }
}

fn internal(message: &str) -> Vec<String> {
    vec![
        "Internal error: this is a bug in shinui, not in the process.".into(),
        message.to_string(),
        String::new(),
        "Save your work before trying again.".into(),
    ]
}

fn cdp_lines(err: &CdpError) -> Vec<String> {
    match err {
        CdpError::Spawn { step, message } => vec![format!("Failed to start '{step}': {message}")],
        CdpError::NonZeroExit { step, code, output } => {
            let mut lines = vec![format!(
                "'{step}' exited with {}",
                code.map(|c| c.to_string()).unwrap_or_else(|| "no exit code (killed?)".into())
            )];
            lines.extend(output.lines().map(str::to_string));
            lines
        }
        CdpError::NoOutput { step } => vec![format!("'{step}' produced no output file")],
        CdpError::OutputRead { path, message } => vec![format!("Failed to read '{path}': {message}")],
        CdpError::Cancelled => vec!["Cancelled.".into()],
        CdpError::Panicked { message } => internal(message),
    }
}

fn praat_lines(err: &PraatError) -> Vec<String> {
    match err {
        PraatError::Spawn { bin, message } => vec![
            format!("Could not start Praat ({bin}): {message}"),
            String::new(),
            "Install Praat, or set praat_bin in the config to its full path.".into(),
        ],
        PraatError::NonZeroExit { code, output } => {
            let mut lines = vec![format!(
                "Praat exited with {}",
                code.map(|c| c.to_string()).unwrap_or_else(|| "no exit code (killed?)".into())
            )];
            lines.extend(output.lines().map(str::to_string));
            lines
        }
        PraatError::NoOutput => vec![
            "The script finished without producing a Sound.".into(),
            String::new(),
            "Some scripts only analyse or draw, and write nothing back.".into(),
        ],
        PraatError::OutputRead { path, message } => vec![format!("Failed to read '{path}': {message}")],
        PraatError::Cancelled => vec!["Cancelled.".into()],
        PraatError::TimedOut { seconds } => vec![format!("The script did not finish within {seconds}s and was stopped.")],
        PraatError::Panicked { message } => internal(message),
    }
}

fn plan_message(err: &PlanError) -> String {
    match err {
        PlanError::UnsupportedInV1 { reason } => format!("not supported yet: {reason}"),
        PlanError::MissingInput => "no audio to process".into(),
        PlanError::ParamCountMismatch { expected, actual } => format!("internal error: expected {expected} params, got {actual}"),
        PlanError::InputCountMismatch { expected, actual } => format!("internal error: expected {expected} inputs, got {actual}"),
        PlanError::UnresolvedEnvelopeRef { param, name } => format!("internal error: envelope \"{name}\" for \"{param}\" was never resolved"),
        PlanError::VariadicInputCount { reason, actual } => format!("{actual} input buffer(s): {reason}"),
        PlanError::MissingHeadTailMarks { pairs } => format!(
            "found {pairs} Head/Tail pair(s) inside the selection, needs {MIN_HEAD_TAIL_PAIRS}. Marks outside the selection don't count."
        ),
        PlanError::MissingCutTimes { .. } => "no cut times inside the selection".into(),
        PlanError::SampleRateMismatch { first, second } => {
            format!("an extra input is {second} Hz, selection is {first} Hz — resample one first")
        }
        PlanError::InvalidParamData { param, reason } => format!("{param}: {reason}"),
        PlanError::InputChannelCount { reason } => reason.clone(),
    }
}

/// Why an apply couldn't start (also for a queued apply refused when its turn came).
pub fn describe_apply(e: &crate::engine::apply::ApplyError, title: &str) -> String {
    use crate::engine::apply::ApplyError as A;
    match e {
        A::UnknownProcess(key) => format!("Unknown process {key}"),
        // tui-wave's wording:
        A::NoBuffer => "no buffer open — this process reads audio, so open or record a file first".into(),
        A::EmptyBuffer => "no audio to process".into(),
        A::Channels(reason) => reason.clone(),
        // New in shinui:
        A::MissingPhoto => "No image picked.".into(),
        A::NeedsGraph => format!("{title} combines several inputs, so it works in the node window."),
        A::InputCount { min, max, got } => match max {
            Some(m) if m == min => format!("{title} needs {min} input(s); {got} given."),
            Some(m) => format!("{title} needs {min} to {m} inputs; {got} given."),
            None => format!("{title} needs at least {min} inputs; {got} given."),
        },
        A::Graph(err) => format!("internal error: {err:?}"),
        A::Render(err) => format!("internal error: {err:?}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_reason_is_the_first_line_and_the_details_keep_the_program_output() {
        let e = NodeError::Cdp(CdpError::NonZeroExit { step: "blur avrg".into(), code: Some(1), output: "ERROR: bad\nmore".into() });
        let (reason, details) = describe(&e);
        assert_eq!(reason, "'blur avrg' exited with 1");
        assert_eq!(details, vec!["'blur avrg' exited with 1", "ERROR: bad", "more"]);
    }
}
