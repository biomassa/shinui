import { render } from "solid-js/web";
import { getCurrentWindow } from "@tauri-apps/api/window";
import App from "./App";
import NodeWindow from "./nodes/NodeWindow";
import "./styles.css";

// One bundle, two windows: the editor ("main") and the node window ("nodes").
const root = document.getElementById("root")!;
if (getCurrentWindow().label === "nodes") render(() => <NodeWindow />, root);
else render(() => <App />, root);
