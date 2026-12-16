// The dialog plugin's functions, with a test-only override (decided 2026-12-15): when the app
// was started with SHINUI_TEST_DIALOGS=1, no dialog shows. Each call is recorded in
// window.__shinuiDialogs.log and takes the next answer from window.__shinuiDialogs.answers
// (the automated tests in e2e/ set both). With no answer queued it returns what Cancel would.
import { invoke } from "@tauri-apps/api/core";
import * as real from "@tauri-apps/plugin-dialog";

interface TestDialogs {
  answers: unknown[];
  log: { kind: string; message?: string; options?: unknown }[];
}

let testMode: Promise<boolean> | null = null;
function scripted(): Promise<boolean> {
  testMode ??= invoke<boolean>("test_dialogs").catch(() => false);
  return testMode;
}

function take(kind: string, fallback: unknown, message?: string, options?: unknown): unknown {
  const w = window as unknown as { __shinuiDialogs?: TestDialogs };
  w.__shinuiDialogs ??= { answers: [], log: [] };
  const d = w.__shinuiDialogs;
  d.log.push({ kind, message, options: options === undefined ? undefined : JSON.parse(JSON.stringify(options)) });
  return d.answers.length > 0 ? d.answers.shift() : fallback;
}

export const open: typeof real.open = (async (options?: real.OpenDialogOptions) => {
  if (await scripted()) return take("open", null, undefined, options);
  return real.open(options);
}) as typeof real.open;

export const save: typeof real.save = async (options) => {
  if (await scripted()) return take("save", null, undefined, options) as string | null;
  return real.save(options);
};

export const ask: typeof real.ask = async (message, options) => {
  if (await scripted()) return take("ask", false, message, options) as boolean;
  return real.ask(message, options);
};

export const confirm: typeof real.confirm = async (message, options) => {
  if (await scripted()) return take("confirm", false, message, options) as boolean;
  return real.confirm(message, options);
};

export const message: typeof real.message = (async (msg: string, options?: unknown) => {
  if (await scripted()) {
    const cancel = (options as { buttons?: { cancel?: string } } | undefined)?.buttons?.cancel;
    return take("message", cancel ?? "Ok", msg, options);
  }
  return real.message(msg, options as real.MessageDialogOptions);
}) as typeof real.message;
