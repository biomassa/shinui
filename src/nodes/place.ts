/** Finding room for nodes shinui places itself (decided 2026-12-23): the free spot nearest to the
 *  wanted one, with GAP to every node. Nothing else moves. */
import type { Rect } from "./route";

export const GAP = 40;

/** The top left corner nearest to (x, y) where a w × h block clears `nodes`. `dir` 1 looks no
 *  further left than x (a node after an outlet), -1 no further right (before an inlet), 0 anywhere. */
export function nearestFree(nodes: Rect[], x: number, y: number, w: number, h: number, dir: -1 | 0 | 1 = 0, gap = GAP): [number, number] {
  const free = (px: number, py: number) => nodes.every((r) => px >= r.r + gap || px + w <= r.l - gap || py >= r.b + gap || py + h <= r.t - gap);
  if (free(x, y)) return [x, y];
  // The nearest free spot touches the wanted row or column, or the gap around some node.
  const xs = [x, ...nodes.flatMap((r) => [r.l - gap - w, r.r + gap])].filter((v) => (dir > 0 ? v >= x : dir < 0 ? v <= x : true));
  const ys = [y, ...nodes.map((r) => r.b + gap), ...nodes.map((r) => r.t - gap - h)]; // below before above when equally near
  const spots = xs.flatMap((px) => ys.map((py): [number, number, number] => [Math.hypot(px - x, py - y), px, py]));
  spots.sort((a, b) => a[0] - b[0]);
  const hit = spots.find(([, px, py]) => free(px, py));
  return hit ? [hit[1], hit[2]] : [x, y];
}
