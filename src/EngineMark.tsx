// An engine's name in its colour (decided 2026-12-28): the same colours as the node window's
// nodes, from the theme (`.engine-…` in styles.css).
import { BACKEND_LABEL } from "./processes";

export default function EngineMark(props: { backend: string | undefined }) {
  return <span class={`engine-mark engine-${props.backend ?? ""}`}>{BACKEND_LABEL[props.backend ?? ""] ?? ""}</span>;
}
