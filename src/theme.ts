// Catppuccin Mocha, with the same color roles as tui-wave's ui/theme.rs.
export const C = {
  crust: "#11111b",
  mantle: "#181825",
  base: "#1e1e2e",
  surface0: "#313244",
  surface1: "#45475a",
  surface2: "#585b70",
  overlay0: "#6c7086",
  subtext0: "#a6adc8",
  text: "#cdd6f4",
  sky: "#89dceb",
  yellow: "#f9e2af",
  peach: "#fab387",
  white: "#ffffff",
};

export const ROLE = {
  waveform: C.sky,
  cursor: C.yellow,
  playhead: C.white,
  zeroLine: C.surface2,
  dbScale: C.subtext0,
  timeRuler: C.subtext0,
  laneDivider: C.surface0,
  selection: "rgba(137, 220, 235, 0.22)",
  selectionEdge: "rgba(137, 220, 235, 0.7)",
  overviewWindow: "rgba(205, 214, 244, 0.14)",
  overviewWindowEdge: C.subtext0,
};
