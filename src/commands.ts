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
  /** The shortcuts list's name, where it differs from the menu label. */
  listLabel?: string;
}

export type MenuItem =
  | { command: string }
  | { separator: true }
  /** Items built when the menu opens (e.g. the open files in Window). */
  | { dynamic: () => DynamicItem[] };
/** A generated entry: a command, a submenu (`sub`), or a group heading (`heading`). */
/** A submenu entry. `preview` runs while it has the focus (a theme shows on hover). */
export interface SubItem {
  label: string;
  run: () => void;
  checked?: boolean;
  preview?: () => void;
  /** Dim text after the label (a file's folder). */
  detail?: string;
  /** The tooltip. */
  title?: string;
}
export interface DynamicItem {
  label: string;
  run?: () => void;
  checked?: boolean;
  sub?: SubItem[];
  /** Called when the submenu closes without a choice, after an entry's `preview`. */
  subCancel?: () => void;
  heading?: boolean;
  disabled?: boolean;
  /** A dim line of text (an empty group's note). */
  note?: boolean;
  /** A separator line (`label` unused). */
  separator?: boolean;
}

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
  left: "arrowleft",
  right: "arrowright",
  up: "arrowup",
  down: "arrowdown",
  pageup: "pageup",
  pagedown: "pagedown",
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
