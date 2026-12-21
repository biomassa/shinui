// Help ▸ Check for updates and the daily check at start (user, 2026-12-21). The Rust side
// (src-tauri/src/update.rs) asks GitHub and opens the terminal; this keeps the note for the
// editor's status line and the "Check for updates at start" setting.
import { createSignal } from "solid-js";
import { invoke } from "@tauri-apps/api/core";

const KEY_ON = "shinui.checkUpdates";
const KEY_LAST = "shinui.updateLast";
const DAY = 24 * 60 * 60 * 1000;

type Check = { latest: string; newer: boolean };
type Last = Check & { at: number; current: string };

/** False when there is nothing to check against (neither a release build nor a checkout). */
export const [updatesAvailable, setUpdatesAvailable] = createSignal(false);
/** The newer version, while one exists: the status line shows it with Update. */
export const [newVersion, setNewVersion] = createSignal<string | null>(null);
/** A passing result of Help ▸ Check for updates. */
export const [updateMessage, setUpdateMessage] = createSignal<string | null>(null);

let current = "";
let timer: ReturnType<typeof setTimeout> | undefined;

function flash(text: string) {
  setUpdateMessage(text);
  clearTimeout(timer);
  timer = setTimeout(() => setUpdateMessage(null), 5000);
}

export const checkAtStart = () => localStorage.getItem(KEY_ON) !== "0";
export const setCheckAtStart = (on: boolean) => localStorage.setItem(KEY_ON, on ? "1" : "0");

function remember(r: Check) {
  const last: Last = { ...r, at: Date.now(), current };
  localStorage.setItem(KEY_LAST, JSON.stringify(last));
  setNewVersion(r.newer ? r.latest : null);
}

/** At start: at most one request a day; errors stay silent. */
export async function startUpdates() {
  const info = await invoke<{ available: boolean; current: string }>("update_info");
  current = info.current;
  setUpdatesAvailable(info.available);
  if (!info.available || !checkAtStart()) return;
  try {
    const last = JSON.parse(localStorage.getItem(KEY_LAST) ?? "null") as Last | null;
    if (last && last.current === current && Date.now() - last.at < DAY) {
      setNewVersion(last.newer ? last.latest : null);
      return;
    }
  } catch {
    // A damaged entry: check again.
  }
  try {
    remember(await invoke<Check>("update_check"));
  } catch {
    // Silent at start.
  }
}

export async function checkNow() {
  try {
    const r = await invoke<Check>("update_check");
    remember(r);
    if (!r.newer) flash(`shinui ${r.latest} is the latest version`);
  } catch (e) {
    flash(`Could not check for updates: ${e}`);
  }
}

export async function runUpdate() {
  try {
    await invoke("update_run");
  } catch (e) {
    flash(String(e));
  }
}
