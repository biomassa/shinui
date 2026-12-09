import { render } from "solid-js/web";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { invoke } from "@tauri-apps/api/core";
import App from "./App";
import NodeWindow from "./nodes/NodeWindow";
import "./styles.css";

// No browser page menu on right-click (decided 2026-12-09): shinui gives places their own menus.
// Text fields keep theirs (Cut / Copy / Paste).
document.addEventListener("contextmenu", (e) => {
  const t = e.target as HTMLElement | null;
  if (t?.closest("input, textarea, [contenteditable='true']")) return;
  e.preventDefault();
});
// Development builds: Ctrl+Shift+I opens the web inspector (the right-click "Inspect Element" is gone).
if (import.meta.env.DEV) {
  window.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "i") {
      e.preventDefault();
      void invoke("open_devtools");
    }
  });
}

// One bundle, two windows: the editor ("main") and the node window ("nodes").
const root = document.getElementById("root")!;
if (getCurrentWindow().label === "nodes") render(() => <NodeWindow />, root);
else render(() => <App />, root);
