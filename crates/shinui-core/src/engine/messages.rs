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
    // A program that says why it failed: its own message is the reason (decided 2026-12-07),
    // "<step>: <message>"; the exit code stays in the details.
    let own = match e {
        NodeError::Cdp(CdpError::NonZeroExit { step, output, .. }) => cdp_message(output).map(|m| format!("{step}: {m}")),
        NodeError::Praat(PraatError::NonZeroExit { output, .. }) => praat_message(output).map(|m| format!("Praat: {m}")),
        _ => None,
    };
    let reason = own.or_else(|| lines.first().cloned()).unwrap_or_default();
    (reason, lines)
}

/// CDP's own error text: what follows its last `ERROR:` on the first line that has one, without
/// its boilerplate ("INCORRECT USE", "CANNOT ACHIEVE TASK:"). Progress counters are separated by
/// `\r`, so lines are split on both.
fn cdp_message(output: &str) -> Option<String> {
    const BOILERPLATE: [&str; 4] = ["INCORRECT USE", "CANNOT ACHIEVE TASK", "DATA ERROR", "PROGRAM ERROR"];
    output
        .split(['\r', '\n'])
        .filter(|l| l.contains("ERROR:"))
        .flat_map(|l| l.split("ERROR:").skip(1).map(str::trim).collect::<Vec<_>>())
        .map(|piece| piece.trim_end_matches(':').trim())
        .find(|piece| !piece.is_empty() && !BOILERPLATE.iter().any(|b| piece.eq_ignore_ascii_case(b)))
        .map(str::to_string)
}

/// Praat's own error text: the line after `Error: `, joined with the next one when it ends in a
/// colon ("Unknown variable:" / "« 1 / undefinedVar").
fn praat_message(output: &str) -> Option<String> {
    let mut lines = output.lines().map(str::trim);
    let first = lines.find_map(|l| l.strip_prefix("Error:"))?.trim().to_string();
    if first.ends_with(':') {
        if let Some(next) = lines.next().filter(|l| !l.is_empty()) {
            return Some(format!("{first} {}", next.trim_start_matches('«').trim()));
        }
    }
    (!first.is_empty()).then_some(first)
}

fn lines(e: &NodeError) -> Vec<String> {
    match e {
        NodeError::Cancelled => vec!["Cancelled.".into()],
        NodeError::Cdp(err) => cdp_lines(err),
        // Wording decided 2026-12-28.
        NodeError::OldCdp(err) => std::iter::once("This process needs a newer CDP. Update shinui to get it.".to_string()).chain(cdp_lines(err)).collect(),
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
        NodeError::Channels(reason) | NodeError::TooManyChannels(reason) => vec![reason.clone()],
        NodeError::MissingPhoto => vec!["No image picked.".into()],
        // Wording decided 2026-12-07 and 2026-12-10.
        NodeError::NoPitch => vec!["No pitch was found in the selection.".into()],
        NodeError::CurveNeedsTemplate => vec!["Transforms need a curve extracted from audio.".into()],
        NodeError::Required(note) => vec![note.clone()],
        // Wording decided 2026-12-17.
        NodeError::FormantFftMismatch(sizes) => vec![format!(
            "This node feeds Put nodes analysed at different FFT sizes ({}). Set their Analyse nodes to the same size, or use one formant node per size.",
            and_list(sizes)
        )],
    }
}

/// "512 and 1024", "512, 1024 and 2048".
fn and_list(sizes: &[u32]) -> String {
    let words: Vec<String> = sizes.iter().map(u32::to_string).collect();
    match words.split_last() {
        Some((last, rest)) if !rest.is_empty() => format!("{} and {last}", rest.join(", ")),
        _ => words.join(""),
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
        PlanError::InvalidPattern { message } => message.clone(),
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
    fn a_process_an_older_cdp_cannot_run_says_so() {
        let e = NodeError::OldCdp(CdpError::NonZeroExit { step: "envcut envcut".into(), code: Some(1), output: "ERROR: bad".into() });
        assert_eq!(describe(&e).0, "This process needs a newer CDP. Update shinui to get it.");
    }

    #[test]
    fn the_reason_is_the_programs_own_message_and_the_details_keep_everything() {
        let e = NodeError::Cdp(CdpError::NonZeroExit { step: "blur avrg".into(), code: Some(1), output: "ERROR: bad\nmore".into() });
        let (reason, details) = describe(&e);
        assert_eq!(reason, "blur avrg: bad");
        assert_eq!(details, vec!["'blur avrg' exited with 1", "ERROR: bad", "more"]);
    }

    #[test]
    fn cdp_messages_lose_progress_and_boilerplate() {
        // Real outputs (focus freeze, repitch pchtotext).
        let freeze = "\r0 min  1.57 sec\r0 min  2.03 sec  ERROR: INCORRECT USE ERROR: Impossible time sequence in freeze file.  \n";
        assert_eq!(cdp_message(freeze).as_deref(), Some("Impossible time sequence in freeze file."));
        let pitch = "\r0 min  0.00 secERROR: CANNOT ACHIEVE TASK:\nERROR: No valid pitch found.\n\n\n";
        assert_eq!(cdp_message(pitch).as_deref(), Some("No valid pitch found."));
        assert_eq!(cdp_message("0 min 1.0 sec\n"), None);
        let e = NodeError::Cdp(CdpError::NonZeroExit { step: "focus freeze".into(), code: Some(255), output: freeze.into() });
        assert_eq!(describe(&e).0, "focus freeze: Impossible time sequence in freeze file.");
        // Nothing to quote: the exit line stays the reason.
        let quiet = NodeError::Cdp(CdpError::NonZeroExit { step: "x".into(), code: Some(3), output: String::new() });
        assert_eq!(describe(&quiet).0, "'x' exited with 3");
    }

    #[test]
    fn praat_messages_come_from_its_error_line() {
        // Real outputs (praat --run).
        let open = "Error: Cannot open file “/nonexistent.wav”.\nHint: one of the folders or files in this file path does not exist.\nScript line 1 not performed or completed:\n";
        assert_eq!(praat_message(open).as_deref(), Some("Cannot open file “/nonexistent.wav”."));
        let var = "Error: Unknown variable:\n« 1 / undefinedVar\nScript line 1 not performed or completed:\n";
        assert_eq!(praat_message(var).as_deref(), Some("Unknown variable: 1 / undefinedVar"));
        let e = NodeError::Praat(PraatError::NonZeroExit { code: Some(1), output: "Error: Custom stop reason\nScript exited.\n".into() });
        assert_eq!(describe(&e).0, "Praat: Custom stop reason");
    }
    #[test]
    fn an_fft_mismatch_names_the_sizes() {
        let two = lines(&NodeError::FormantFftMismatch(vec![512, 1024]));
        assert_eq!(two, vec!["This node feeds Put nodes analysed at different FFT sizes (512 and 1024). Set their Analyse nodes to the same size, or use one formant node per size.".to_string()]);
        let three = lines(&NodeError::FormantFftMismatch(vec![512, 1024, 2048]));
        assert!(three[0].contains("(512, 1024 and 2048)"), "{three:?}");
    }
}

