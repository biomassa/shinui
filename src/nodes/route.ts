/** Cable routing in the node window (decided 2026-12-21): cables run in right angles around the
 *  nodes, never behind them, with rounded bends; cables sharing a stretch run side by side.
 *
 *  Each cable leaves its outlet to the right and enters its inlet from the left. The route is a
 *  shortest path on a sparse grid made of the lines just outside every node (MARGIN away) and
 *  the lines through the cable ends, with a cost for each bend. */

export type Pt = [number, number];
export type Rect = { l: number; t: number; r: number; b: number };
/** a: the outlet; s: the first point right of the source node; t: the last point left of the
 *  target node, or the free end of a cable being dragged; b: the inlet (null for a free end). */
export type Req = { a: Pt; s: Pt; t: Pt; b: Pt | null };

export const MARGIN = 16;
export const RADIUS = 10;
export const LANE = 5;
const BEND = 30;

type Grid = {
  xs: number[];
  ys: number[];
  xi: Map<number, number>;
  yi: Map<number, number>;
  pt: Uint8Array; // point strictly inside a node
  h: Uint8Array; // segment (i,j)-(i+1,j) runs inside a node
  v: Uint8Array; // segment (i,j)-(i,j+1) runs inside a node
};

function uniqSorted(a: number[]): number[] {
  a.sort((p, q) => p - q);
  return a.filter((x, i) => i === 0 || x !== a[i - 1]);
}

function buildGrid(rects: Rect[], reqs: Req[]): Grid {
  const ex = rects.map((r) => ({ l: r.l - MARGIN, t: r.t - MARGIN, r: r.r + MARGIN, b: r.b + MARGIN }));
  const xs = uniqSorted([...ex.flatMap((r) => [r.l, r.r]), ...reqs.flatMap((q) => [q.s[0], q.t[0]])]);
  const ys = uniqSorted([...ex.flatMap((r) => [r.t, r.b]), ...reqs.flatMap((q) => [q.s[1], q.t[1]])]);
  const xi = new Map(xs.map((x, i) => [x, i]));
  const yi = new Map(ys.map((y, i) => [y, i]));
  const W = xs.length;
  const pt = new Uint8Array(W * ys.length);
  const h = new Uint8Array(W * ys.length);
  const v = new Uint8Array(W * ys.length);
  for (const r of ex) {
    const i0 = xi.get(r.l)!;
    const i1 = xi.get(r.r)!;
    const j0 = yi.get(r.t)!;
    const j1 = yi.get(r.b)!;
    for (let j = j0; j <= j1; j++)
      for (let i = i0; i <= i1; i++) {
        const k = j * W + i;
        const inX = i > i0 && i < i1;
        const inY = j > j0 && j < j1;
        if (inX && inY) pt[k] = 1;
        if (inY && i < i1) h[k] = 1;
        if (inX && j < j1) v[k] = 1;
      }
  }
  return { xs, ys, xi, yi, pt, h, v };
}

/** A min-heap of (priority, value). */
class Heap {
  private p: number[] = [];
  private v: number[] = [];
  get size() {
    return this.v.length;
  }
  push(pr: number, val: number) {
    const p = this.p;
    const v = this.v;
    let i = v.length;
    p.push(pr);
    v.push(val);
    while (i > 0) {
      const u = (i - 1) >> 1;
      if (p[u] <= pr) break;
      p[i] = p[u];
      v[i] = v[u];
      i = u;
    }
    p[i] = pr;
    v[i] = val;
  }
  topPriority() {
    return this.p[0];
  }
  pop(): number {
    const p = this.p;
    const v = this.v;
    const top = v[0];
    const lp = p.pop()!;
    const lv = v.pop()!;
    const n = v.length;
    if (n) {
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= n) break;
        if (c + 1 < n && p[c + 1] < p[c]) c++;
        if (p[c] >= lp) break;
        p[i] = p[c];
        v[i] = v[c];
        i = c;
      }
      p[i] = lp;
      v[i] = lv;
    }
    return top;
  }
}

const DI = [1, 0, -1, 0];
const DJ = [0, 1, 0, -1];

/** Grid points from s to t, or null when the nodes leave no way through. */
function search(g: Grid, q: Req): Pt[] | null {
  const W = g.xs.length;
  const H = g.ys.length;
  const si = g.xi.get(q.s[0]);
  const sj = g.yi.get(q.s[1]);
  const ti = g.xi.get(q.t[0]);
  const tj = g.yi.get(q.t[1]);
  if (si === undefined || sj === undefined || ti === undefined || tj === undefined) return null;
  const target = tj * W + ti;
  if (g.pt[sj * W + si]) return null;
  const free = q.b === null;
  const endCost = (d: number) => (free || d === 0 ? 0 : d === 2 ? 2 * BEND : BEND);
  const dist = new Float64Array(W * H * 4).fill(Infinity);
  const prev = new Int32Array(W * H * 4).fill(-1);
  const heap = new Heap();
  const est = (i: number, j: number) => Math.abs(g.xs[i] - q.t[0]) + Math.abs(g.ys[j] - q.t[1]);
  const start = (sj * W + si) * 4; // heading east, out of the outlet
  dist[start] = 0;
  heap.push(est(si, sj), start);
  let best = Infinity;
  let bestState = -1;
  while (heap.size) {
    if (heap.topPriority() >= best) break;
    const st = heap.pop();
    const d = st & 3;
    const cell = st >> 2;
    const i = cell % W;
    const j = (cell - i) / W;
    const here = dist[st];
    if (cell === target) {
      const total = here + endCost(d);
      if (total < best) {
        best = total;
        bestState = st;
      }
      continue;
    }
    for (let nd = 0; nd < 4; nd++) {
      if (nd === (d + 2) % 4) continue;
      const ni = i + DI[nd];
      const nj = j + DJ[nd];
      if (ni < 0 || nj < 0 || ni >= W || nj >= H) continue;
      const ncell = nj * W + ni;
      if (nd === 0 && g.h[cell]) continue;
      if (nd === 2 && g.h[ncell]) continue;
      if (nd === 1 && g.v[cell]) continue;
      if (nd === 3 && g.v[ncell]) continue;
      if (g.pt[ncell] && ncell !== target) continue;
      const len = Math.abs(g.xs[ni] - g.xs[i]) + Math.abs(g.ys[nj] - g.ys[j]);
      const nc = here + len + (nd !== d ? BEND : 0);
      const ns = ncell * 4 + nd;
      if (nc < dist[ns]) {
        dist[ns] = nc;
        prev[ns] = st;
        heap.push(nc + est(ni, nj), ns);
      }
    }
  }
  if (bestState < 0) return null;
  const out: Pt[] = [];
  for (let st = bestState; st >= 0; st = prev[st]) {
    const cell = st >> 2;
    const i = cell % W;
    out.push([g.xs[i], g.ys[(cell - i) / W]]);
  }
  return out.reverse();
}

/** Without a way through: out, across in the middle, in. */
function fallback(q: Req): Pt[] {
  if (q.t[0] >= q.s[0]) {
    const mx = (q.s[0] + q.t[0]) / 2;
    return [q.s, [mx, q.s[1]], [mx, q.t[1]], q.t];
  }
  const my = (q.s[1] + q.t[1]) / 2;
  return [q.s, [q.s[0], my], [q.t[0], my], q.t];
}

/** Drops repeated points and points in the middle of a straight run. */
function simplify(p: Pt[]): Pt[] {
  const a = p.filter((x, i) => i === 0 || x[0] !== p[i - 1][0] || x[1] !== p[i - 1][1]);
  return a.filter((x, i) => {
    if (i === 0 || i === a.length - 1) return true;
    const [u, w] = [a[i - 1], a[i + 1]];
    return !((u[0] === x[0] && x[0] === w[0]) || (u[1] === x[1] && x[1] === w[1]));
  });
}

/** Spreads cables sharing a stretch apart, LANE pixels between neighbours. The first and last
 *  runs stay where they are: they end at ports. */
function nudge(routes: Pt[][]) {
  type Seg = { r: number; k: number; lo: number; hi: number; lane: number; n: number };
  const groups = new Map<string, Seg[]>();
  routes.forEach((p, r) => {
    for (let k = 1; k < p.length - 2; k++) {
      const [a, b] = [p[k], p[k + 1]];
      const horiz = a[1] === b[1];
      const key = horiz ? `h${a[1]}` : `v${a[0]}`;
      const lo = horiz ? Math.min(a[0], b[0]) : Math.min(a[1], b[1]);
      const hi = horiz ? Math.max(a[0], b[0]) : Math.max(a[1], b[1]);
      (groups.get(key) ?? groups.set(key, []).get(key)!).push({ r, k, lo, hi, lane: 0, n: 1 });
    }
  });
  const off = routes.map((p) => new Array<number>(Math.max(0, p.length - 1)).fill(0));
  for (const segs of groups.values()) {
    if (segs.length < 2) continue;
    segs.sort((a, b) => a.lo - b.lo || a.r - b.r);
    let cluster: Seg[] = [];
    let reach = -Infinity;
    const close = () => {
      const ends: number[] = [];
      for (const s of cluster) {
        let lane = ends.findIndex((e) => e <= s.lo);
        if (lane < 0) lane = ends.push(0) - 1;
        ends[lane] = s.hi;
        s.lane = lane;
      }
      for (const s of cluster) off[s.r][s.k] = (s.lane - (ends.length - 1) / 2) * LANE;
    };
    for (const s of segs) {
      if (s.lo >= reach && cluster.length) {
        close();
        cluster = [];
      }
      cluster.push(s);
      reach = Math.max(reach, s.hi);
    }
    close();
  }
  return routes.map((p, r) =>
    p.map((x, m): Pt => {
      if (m === 0 || m === p.length - 1) return x;
      let [px, py] = x;
      for (const k of [m - 1, m]) {
        const o = off[r][k];
        if (!o) continue;
        if (p[k][1] === p[k + 1][1]) py = x[1] + o;
        else px = x[0] + o;
      }
      return [px, py];
    }),
  );
}

/** Routes every request around `rects`; one polyline per request, ends included. */
export function routeAll(rects: Rect[], reqs: Req[]): Pt[][] {
  if (!reqs.length) return [];
  const g = buildGrid(rects, reqs);
  const raw = reqs.map((q) => {
    const mid = search(g, q) ?? fallback(q);
    return simplify([q.a, ...mid, ...(q.b ? [q.b] : [])]);
  });
  return nudge(raw);
}

/** An SVG path through `p` with rounded bends. */
export function roundedPath(p: Pt[], r = RADIUS): string {
  if (!p.length) return "";
  let d = `M${p[0][0]},${p[0][1]}`;
  for (let i = 1; i < p.length - 1; i++) {
    const [a, c, b] = [p[i - 1], p[i], p[i + 1]];
    const lin = Math.hypot(c[0] - a[0], c[1] - a[1]);
    const lout = Math.hypot(b[0] - c[0], b[1] - c[1]);
    if (!lin || !lout) continue;
    const rr = Math.min(r, i === 1 ? lin : lin / 2, i === p.length - 2 ? lout : lout / 2);
    const din = [(c[0] - a[0]) / lin, (c[1] - a[1]) / lin];
    const dout = [(b[0] - c[0]) / lout, (b[1] - c[1]) / lout];
    const sweep = din[0] * dout[1] - din[1] * dout[0] > 0 ? 1 : 0;
    d += ` L${c[0] - din[0] * rr},${c[1] - din[1] * rr} A${rr},${rr} 0 0 ${sweep} ${c[0] + dout[0] * rr},${c[1] + dout[1] * rr}`;
  }
  if (p.length > 1) d += ` L${p[p.length - 1][0]},${p[p.length - 1][1]}`;
  return d;
}

/** Distance from (x, y) to the polyline. */
export function distanceTo(p: Pt[], x: number, y: number): number {
  let best = Infinity;
  for (let i = 0; i + 1 < p.length; i++) {
    const [a, b] = [p[i], p[i + 1]];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const L = dx * dx + dy * dy;
    const t = L ? Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / L)) : 0;
    best = Math.min(best, Math.hypot(a[0] + t * dx - x, a[1] + t * dy - y));
  }
  return best;
}

/** The point halfway along the polyline. */
export function midpoint(p: Pt[]): Pt {
  const lens = p.slice(1).map((b, i) => Math.hypot(b[0] - p[i][0], b[1] - p[i][1]));
  let half = lens.reduce((s, l) => s + l, 0) / 2;
  for (let i = 0; i < lens.length; i++) {
    if (half <= lens[i] && lens[i]) {
      const t = half / lens[i];
      return [p[i][0] + t * (p[i + 1][0] - p[i][0]), p[i][1] + t * (p[i + 1][1] - p[i][1])];
    }
    half -= lens[i];
  }
  return p[p.length - 1] ?? [0, 0];
}

/** An SVG path through `p` with wide sweeps instead of corners, for the smooth cable style: each
 *  bend becomes a quadratic curve starting up to `reach` pixels before it. A sweep cuts a corner by
 *  about a third of `reach`, which the MARGIN around nodes leaves room for. */
export function smoothPath(p: Pt[], reach = 60): string {
  if (!p.length) return "";
  let d = `M${p[0][0]},${p[0][1]}`;
  for (let i = 1; i < p.length - 1; i++) {
    const [a, c, b] = [p[i - 1], p[i], p[i + 1]];
    const lin = Math.hypot(c[0] - a[0], c[1] - a[1]);
    const lout = Math.hypot(b[0] - c[0], b[1] - c[1]);
    if (!lin || !lout) continue;
    const rin = Math.min(reach, i === 1 ? lin : lin / 2);
    const rout = Math.min(reach, i === p.length - 2 ? lout : lout / 2);
    d += ` L${c[0] - ((c[0] - a[0]) / lin) * rin},${c[1] - ((c[1] - a[1]) / lin) * rin} Q${c[0]},${c[1]} ${c[0] + ((b[0] - c[0]) / lout) * rout},${c[1] + ((b[1] - c[1]) / lout) * rout}`;
  }
  if (p.length > 1) d += ` L${p[p.length - 1][0]},${p[p.length - 1][1]}`;
  return d;
}
