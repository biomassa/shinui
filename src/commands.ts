// One table of commands drives the menu bar, the keyboard and the shortcuts list, so a menu
// label and its key can never disagree.

export interface Command {
  label: string;
  /** Shortcut specs, e.g. "Ctrl+Shift+Z". The first is the one shown; all of them work. */
  keys?: string[];
  run: () => void;
  enabled?: () => boolean;
  /** For toggles: whether the item shows a check mark. */
  checked?: () => boolean;
}

export type MenuItem =
  | { command: string }
  | { separator: true }
  /** Items built when the menu opens (e.g. the open files in Window). */
  | { dynamic: () => { label: string; run: () => void; checked?: boolean }[] };

export interface MenuDef {
  label: string;
  /** Alt + this letter opens the menu. */
  mnemonic: string;
  items: MenuItem[];
}

const KEY_NAMES: Record<string, string> = {
  space: " ",
  esc: "escape",
  del: "delete",
  home: "home",
  end: "end",
  tab: "tab",
};

/** Whether a keydown event is the shortcut `spec` (Ctrl means Ctrl or Cmd). */
export function matches(spec: string, e: KeyboardEvent): boolean {
  const parts = spec.split("+");
  // "Ctrl++" style specs end in an empty part; this table uses "=" and "-" instead.
  const key = parts[parts.length - 1].toLowerCase();
  const mods = new Set(parts.slice(0, -1).map((m) => m.toLowerCase()));
  const ctrl = e.ctrlKey || e.metaKey;
  if (mods.has("ctrl") !== ctrl || mods.has("alt") !== e.altKey) return false;
  const want = KEY_NAMES[key] ?? key;
  const got = e.key.toLowerCase();
  // Shift is part of the spec except where the key itself needs it on common layouts ("+").
  if (mods.has("shift") !== e.shiftKey && !(want === "=" && got === "+")) return false;
  return got === want || (want === "=" && got === "+");
}

/** How a shortcut is shown in menus and the shortcuts list. */
export const showKey = (spec: string) => spec;
