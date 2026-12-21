// Colour themes (decided 2026-12-21), after Godoist's: preset themes, and theme files in
// ~/.config/shinui/themes/NAME.toml that a desktop tool (Noctalia, a wallpaper tool) can write.
// shinui watches that folder and also reads it again on SIGUSR2. The theme in use is `theme`
// in config.toml, and both windows show it.
//
// The colours keep their Catppuccin role names inside shinui (`C.base`, the `--base` CSS
// variable); theme files use plain role names (FILE_KEYS maps them). The heatmap waveform keeps
// its own colours in every theme.
import { createSignal } from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import { invoke } from "@tauri-apps/api/core";
import { emit, listen } from "@tauri-apps/api/event";
import type { DynamicItem } from "./commands";

export type Palette = {
  crust: string;
  mantle: string;
  base: string;
  surface0: string;
  surface1: string;
  surface2: string;
  overlay0: string;
  overlay1: string;
  subtext0: string;
  subtext1: string;
  text: string;
  sky: string;
  peach: string;
  yellow: string;
  green: string;
  red: string;
  mauve: string;
  blue: string;
  teal: string;
  pink: string;
  lavender: string;
  /** Head and tail marks. */
  orange: string;
  /** The playhead: white on dark themes, black on light ones. */
  strong: string;
};

/** The default theme: shinui's own colours (Catppuccin Mocha). */
const SHINUI: Palette = {
  crust: "#11111b", mantle: "#181825", base: "#1e1e2e", surface0: "#313244", surface1: "#45475a", surface2: "#585b70",
  overlay0: "#6c7086", overlay1: "#7f849c", subtext0: "#a6adc8", subtext1: "#bac2de", text: "#cdd6f4",
  sky: "#89dceb", peach: "#fab387", yellow: "#f9e2af", green: "#a6e3a1", red: "#f38ba8", mauve: "#cba6f7",
  blue: "#89b4fa", teal: "#94e2d5", pink: "#f5c2e7", lavender: "#b4befe", orange: "#fe8019", strong: "#ffffff",
};
export const DEFAULT_THEME = "shinui";

// ---- colour arithmetic -----------------------------------------------------------------------

const parse = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const hex = (c: number[]) => "#" + c.map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, "0")).join("");
/** `a` moved toward `b` by t (0 = a, 1 = b). */
export const mix = (a: string, b: string, t: number) => hex(parse(a).map((v, i) => v + (parse(b)[i] - v) * t));
const relLum = (h: string) => {
  const [r, g, b] = parse(h).map((v) => {
    v /= 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: string, b: string) => {
  const [x, y] = [relLum(a), relLum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};
const isDark = (bg: string) => relLum(bg) < 0.2;
/** h moved toward white or black (away from bg) until it reaches contrast `min`, as in Godoist. */
export function readable(h: string, bg: string, min = 3): string {
  const to = isDark(bg) ? "#ffffff" : "#000000";
  let out = h;
  for (let t = 0.1; contrast(out, bg) < min && t <= 1.0001; t += 0.1) out = mix(h, to, t);
  return out;
}
export const isHex = (h: unknown): h is string => typeof h === "string" && /^#[0-9a-fA-F]{6}$/.test(h);

// ---- preset themes ---------------------------------------------------------------------------

type Full = Omit<Palette, "orange" | "strong">;
/** A palette with every Catppuccin role: only the head/tail orange and the playhead are made. */
const full = (p: Full): Palette => ({ ...p, orange: readable(mix(p.red, p.yellow, 0.45), p.base), strong: isDark(p.base) ? "#ffffff" : "#000000" });
const cat = (v: string) => {
  const [crust, mantle, base, surface0, surface1, surface2, overlay0, overlay1, subtext0, subtext1, text, sky, peach, yellow, green, red, mauve, blue, teal, pink, lavender] = v.split(" ").map((x) => "#" + x);
  return full({ crust, mantle, base, surface0, surface1, surface2, overlay0, overlay1, subtext0, subtext1, text, sky, peach, yellow, green, red, mauve, blue, teal, pink, lavender });
};

/** A palette from Godoist's eight colours (tideui): the shades between background and text, and
 *  the hues it has no colour for, are mixed from the eight. */
function fromEight(bg: string, fg: string, border: string, focus: string, _selected: string, good: string, dimmed: string, err: string): Palette {
  const dark = isDark(bg);
  const r = (h: string) => readable(h, bg, 3);
  const red = r(err);
  const yellow = r(mix("#ffc000", fg, 0.25));
  return {
    crust: mix(bg, "#000000", dark ? 0.4 : 0.1),
    mantle: mix(bg, "#000000", dark ? 0.2 : 0.05),
    base: bg,
    surface0: mix(bg, fg, 0.12),
    surface1: mix(bg, fg, 0.2),
    surface2: mix(bg, fg, 0.3),
    overlay0: readable(border, bg, 2),
    overlay1: readable(mix(dimmed, fg, 0.2), bg, 2.5),
    subtext0: readable(mix(fg, bg, 0.25), bg, 4.5),
    subtext1: readable(mix(fg, bg, 0.12), bg, 4.5),
    text: fg,
    sky: r(focus),
    peach: r(mix(err, "#ffc000", 0.55)),
    yellow,
    green: r(good),
    red,
    mauve: r(mix(err, focus, 0.6)),
    blue: r(mix(focus, "#5078ff", 0.35)),
    teal: r(mix(focus, good, 0.5)),
    pink: r(mix(err, fg, 0.35)),
    lavender: r(mix(focus, fg, 0.35)),
    orange: r(mix(red, yellow, 0.45)),
    strong: dark ? "#ffffff" : "#000000",
  };
}

/** The preset themes, in menu order. The Catppuccin palettes are complete (catppuccin.com, MIT);
 *  the others come from tideui by Allie Bayless (MIT), as in Godoist. */
export const PRESETS: [string, Palette][] = [
  [DEFAULT_THEME, SHINUI],
  ["catppuccin-mocha", cat("11111b 181825 1e1e2e 313244 45475a 585b70 6c7086 7f849c a6adc8 bac2de cdd6f4 89dceb fab387 f9e2af a6e3a1 f38ba8 cba6f7 89b4fa 94e2d5 f5c2e7 b4befe")],
  ["catppuccin-latte", cat("dce0e8 e6e9ef eff1f5 ccd0da bcc0cc acb0be 9ca0b0 8c8fa1 6c6f85 5c5f77 4c4f69 04a5e5 fe640b df8e1d 40a02b d20f39 8839ef 1e66f5 179299 ea76cb 7287fd")],
  ["catppuccin-frappe", cat("232634 292c3c 303446 414559 51576d 626880 737994 838ba7 a5adce b5bfe2 c6d0f5 99d1db ef9f76 e5c890 a6d189 e78284 ca9ee6 8caaee 81c8be f4b8e4 babbf1")],
  ["catppuccin-macchiato", cat("181926 1e2030 24273a 363a4f 494d64 5b6078 6e738d 8087a2 a5adcb b8c0e0 cad3f5 91d7e3 f5a97f eed49f a6da95 ed8796 c6a0f6 8aadf4 8bd5ca f5bde6 b7bdf8")],
  ["nord", fromEight("#2e3440", "#eceff4", "#4c566a", "#88c0d0", "#88c0d0", "#a3be8c", "#4c566a", "#bf616a")],
  ["dracula", fromEight("#282a36", "#f8f8f2", "#6272a4", "#bd93f9", "#bd93f9", "#50fa7b", "#6272a4", "#ff5555")],
  ["gruvbox-dark", fromEight("#282828", "#ebdbb2", "#504945", "#83a598", "#83a598", "#b8bb26", "#504945", "#fb4934")],
  ["gruvbox-light", fromEight("#fbf1c7", "#3c3836", "#bdae93", "#076678", "#076678", "#79740e", "#bdae93", "#cc241d")],
  ["tokyo-night", fromEight("#1a1b26", "#c0caf5", "#414868", "#7aa2f7", "#7aa2f7", "#9ece6a", "#414868", "#f7768e")],
  ["tokyo-night-day", fromEight("#e1e2e7", "#3760bf", "#a8aecb", "#2e7de9", "#2e7de9", "#587539", "#a8aecb", "#f52a65")],
  ["rose-pine", fromEight("#191724", "#e0def4", "#403d52", "#c4a7e7", "#c4a7e7", "#9ccfd8", "#403d52", "#eb6f92")],
  ["rose-pine-moon", fromEight("#232136", "#e0def4", "#44415a", "#c4a7e7", "#c4a7e7", "#9ccfd8", "#44415a", "#eb6f92")],
  ["rose-pine-dawn", fromEight("#faf4ed", "#575279", "#d7d2be", "#907aa9", "#907aa9", "#286983", "#d7d2be", "#b4637a")],
  ["one-dark", fromEight("#282c34", "#abb2bf", "#3e4451", "#61afef", "#61afef", "#98c379", "#3e4451", "#e06c75")],
  ["magenta-geode", fromEight("#47003c", "#f3b0dc", "#aa4d84", "#c83fa9", "#c83fa9", "#f3b0dc", "#77176e", "#ff7062")],
  ["coral-sunset", fromEight("#444154", "#fec9c1", "#fc8b79", "#ff7062", "#ff7062", "#fec9c1", "#7a637f", "#ff7062")],
  ["lavender-fields-forever", fromEight("#382d72", "#e5ccf4", "#b7c2c6", "#a080e1", "#a080e1", "#e5ccf4", "#5c509c", "#ff7062")],
  ["vt100", fromEight("#000000", "#33ff33", "#145214", "#00ff00", "#00ff00", "#66ff66", "#3dcc3d", "#ff6b6b")],
  ["vt52", fromEight("#000000", "#ffcc66", "#6b4e14", "#ffb020", "#ffb020", "#ffe6a8", "#a67c2e", "#ff6666")],
];

// ---- theme files -----------------------------------------------------------------------------

/** Theme file keys and the colour each one sets. The first eleven are required. */
export const FILE_KEYS: [string, keyof Palette, boolean][] = [
  ["background", "base", true],
  ["panel", "mantle", true],
  ["sunken", "crust", true],
  ["surface", "surface0", true],
  ["hover", "surface1", true],
  ["raised", "surface2", true],
  ["border", "overlay0", true],
  ["dimmed", "overlay1", true],
  ["secondary", "subtext0", true],
  ["foreground", "text", true],
  ["accent", "sky", true],
  ["highlight", "peach", false],
  ["warning", "yellow", false],
  ["success", "green", false],
  ["error", "red", false],
  ["special", "mauve", false],
  ["blue", "blue", false],
  ["teal", "teal", false],
  ["pink", "pink", false],
  ["lavender", "lavender", false],
];

/** A theme file as the backend read it: its keys, or why it couldn't be read. */
type RawFile = { name: string; path: string; values: Record<string, unknown> | null; error: string | null };

/** A theme file's palette, or an error naming the file. Left-out hues are shinui's, made readable. */
export function paletteFromFile(f: RawFile): Palette | string {
  if (PRESETS.some(([n]) => n === f.name)) return `theme file ${f.path}: “${f.name}” is the name of a preset theme`;
  if (!f.values) return `theme file ${f.path}: ${f.error}`;
  const known = new Set(FILE_KEYS.map((k) => k[0]));
  const unknown = Object.keys(f.values).find((k) => !known.has(k));
  if (unknown) return `theme file ${f.path}: unknown key “${unknown}”`;
  const p = { ...SHINUI };
  for (const [key, role, required] of FILE_KEYS) {
    const v = f.values[key];
    if (v === undefined) {
      if (required) return `theme file ${f.path}: ${key} is missing`;
      continue;
    }
    if (!isHex(v)) return `theme file ${f.path}: “${String(v)}” is not a #RRGGBB colour`;
    p[role] = v.toLowerCase();
  }
  for (const [key, role, required] of FILE_KEYS) if (!required && f.values[key] === undefined) p[role] = readable(SHINUI[role], p.base);
  p.subtext1 = mix(p.subtext0, p.text, 0.5);
  p.orange = readable(mix(p.red, p.yellow, 0.45), p.base);
  p.strong = isDark(p.base) ? "#ffffff" : "#000000";
  return p;
}

// ---- the theme in use ------------------------------------------------------------------------

/** The colours in use, for code that draws (canvas, SVG attributes). Reading it in an effect or
 *  in JSX follows theme changes. */
export const [C, setC] = createStore<Palette>({ ...SHINUI });
/** Goes up at each theme change: canvas drawing that reads colours after an await reads this first. */
export const [themeVersion, setThemeVersion] = createSignal(0);
/** Colour roles of the waveform view. */
export const ROLE = {
  get waveform() { return C.sky; },
  get cursor() { return C.yellow; },
  get playhead() { return C.strong; },
  get zeroLine() { return C.surface2; },
  get dbScale() { return C.subtext0; },
  get timeRuler() { return C.subtext0; },
  get laneDivider() { return C.surface0; },
  get selection() { return alpha(C.sky, 0.22); },
  get selectionEdge() { return alpha(C.sky, 0.7); },
  get overviewWindow() { return alpha(C.text, 0.14); },
};
/** `h` as rgba with opacity `a`. */
export const alpha = (h: string, a: number) => `rgba(${parse(h).join(", ")}, ${a})`;

/** File themes, by name, sorted. */
const [fileThemes, setFileThemes] = createSignal<[string, Palette][]>([]);
/** The theme shown now (a preview while the menu is open), and the one kept. */
const [shown, setShown] = createSignal(DEFAULT_THEME);
const [kept, setKept] = createSignal(DEFAULT_THEME);
/** Theme file errors, one line, for the editor's status line. */
export const [themeError, setThemeError] = createSignal<string | null>(null);
export const themeKept = kept;

export const themeNames = () => [...PRESETS.map(([n]) => n), ...fileThemes().map(([n]) => n)];
export const isFileTheme = (n: string) => fileThemes().some(([m]) => m === n);
const paletteOf = (n: string) => PRESETS.find(([m]) => m === n)?.[1] ?? fileThemes().find(([m]) => m === n)?.[1];

function show(name: string) {
  const p = paletteOf(name) ?? SHINUI;
  setShown(paletteOf(name) ? name : DEFAULT_THEME);
  setC(reconcile({ ...p }));
  const root = document.documentElement.style;
  for (const [k, v] of Object.entries(p)) root.setProperty(`--${k}`, v);
  root.setProperty("color-scheme", isDark(p.base) ? "dark" : "light");
  setThemeVersion((v) => v + 1);
}

/** Shows `name` in this window and the other one, without keeping it (the menu's hover). */
export function previewTheme(name: string) {
  show(name);
  void emit("theme-show", name);
}
/** Back to the kept theme (the menu closed without a choice). */
export function cancelPreview() {
  if (shown() !== kept()) previewTheme(kept());
}
/** Keeps `name`: both windows show it, and config.toml remembers it. */
export async function keepTheme(name: string) {
  setKept(name);
  previewTheme(name);
  void emit("theme-kept", name);
  await invoke("theme_save", { name });
}

/** Reads the theme files again; a broken file keeps the colours it had (a tool may be writing it). */
async function loadFiles() {
  const raw = await invoke<RawFile[]>("theme_files");
  const errors: string[] = [];
  const old = new Map(fileThemes());
  const next: [string, Palette][] = [];
  for (const f of raw) {
    const p = paletteFromFile(f);
    if (typeof p === "string") {
      errors.push(p);
      const was = old.get(f.name);
      if (was && !PRESETS.some(([n]) => n === f.name)) next.push([f.name, was]);
    } else next.push([f.name, p]);
  }
  setFileThemes(next);
  setThemeError(errors.length ? errors[0] + (errors.length > 1 ? ` (and ${errors.length - 1} more)` : "") : null);
}

let started = false;
/** Loads the saved theme and the theme files, and follows changes from the other window, the
 *  theme folder and SIGUSR2. Call once per window. */
export async function startTheme() {
  if (started) return;
  started = true;
  await loadFiles().catch((e) => setThemeError(String(e)));
  const want = await invoke<string>("theme_saved").catch(() => DEFAULT_THEME);
  setKept(paletteOf(want) ? want : DEFAULT_THEME);
  if (!paletteOf(want) && want !== DEFAULT_THEME) setThemeError((e) => e ?? `theme ${want} not found, the theme is ${DEFAULT_THEME}`);
  show(kept());
  // The saved name stays wanted: a file theme missing at the start comes back when its file does.
  const wanted = want;
  void listen<string>("theme-show", (e) => show(e.payload));
  void listen<string>("theme-kept", (e) => setKept(e.payload));
  void listen("themes-changed", async () => {
    await loadFiles().catch((e) => setThemeError(String(e)));
    if (kept() === DEFAULT_THEME && wanted !== DEFAULT_THEME && paletteOf(wanted)) setKept(wanted);
    show(paletteOf(shown()) ? shown() : kept());
  });
}

/** View ▸ Theme in both windows: hovering an entry shows it, clicking keeps it, closing the menu
 *  goes back. File themes say "(file)", as in Godoist. */
export const themeMenu = (): DynamicItem[] => [
  {
    label: "Theme",
    sub: themeNames().map((n) => ({
      label: isFileTheme(n) ? `${n} (file)` : n,
      checked: n === kept(),
      run: () => void keepTheme(n),
      preview: () => previewTheme(n),
    })),
    subCancel: cancelPreview,
  },
];
