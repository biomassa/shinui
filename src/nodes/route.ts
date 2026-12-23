/** Cable routing in the node window (decided 2026-12-21, redone 2026-12-23). Cables go around the
 *  nodes, never behind them. Each leaves its outlet to the right and enters its inlet from the left.
 *
 *  Two ways, which share nothing but the ends:
 *  - curves (Orthogonal cables off): the shortest way past the corners of the nodes between the
 *    ends, drawn as one free curve; with nothing in the way, straight from port to port.
 *  - right angles (Orthogonal cables on): a shortest path on a grid of lines around and halfway
 *    between the nodes, with a cost for bends and crossings; cables next to each other run LANE
 *    apart, ordered to cross least, and cables of different outlets never share a line. */

export type Pt = [number, number];
export type Rect = { l: number; t: number; r: number; b: number };
/** a: the outlet; s: the first point right of the source node; t: the last point left of the
 *  target node, or the free end of a cable being dragged; b: the inlet (null for a free end);
 *  net: the same for cables of one outlet. */
export type Req = { a: Pt; s: Pt; t: Pt; b: Pt | null; net: string };
/** The SVG path, and points along it for hit tests. */
export type Route = { pts: Pt[]; d: string };

export const MARGIN = 16;
export const RADIUS = 8;
export const LANE = 8;

/** `keep`: routes to leave as they are while a node is dragged, unless a node is now in the way
 *  (curves only). */
export function routeAll(rects: Rect[], reqs: Req[], ortho: boolean, keep?: (Route | null)[]): Route[] {
  if (!reqs.length) return [];
  return ortho ? rightAngles(rects, reqs).map((pts) => ({ pts, d: cornerPath(pts, RADIUS) })) : curves(rects, reqs, keep ?? []);
}

const grow = (r: Rect, m: number): Rect => ({ l: r.l - m, t: r.t - m, r: r.r + m, b: r.b + m });
const sub = (a: Pt, b: Pt): Pt => [a[0] - b[0], a[1] - b[1]];
const len = (a: Pt) => Math.hypot(a[0], a[1]);
const unit = (a: Pt): Pt => {
  const l = len(a) || 1;
  return [a[0] / l, a[1] / l];
};
/** The angle between two directions, in radians. */
const angle = (u: Pt, w: Pt) => Math.acos(Math.max(-1, Math.min(1, u[0] * w[0] + u[1] * w[1])));

// ---- right angles -------------------------------------------------------------------------------

const BEND = 70;
const CROSS = 60;
const HASTE = 1.15; // above 1 the search heads for the target sooner, for routes at most this much worse
const DI = [1, 0, -1, 0];
const DJ = [0, 1, 0, -1];

/** A min-heap of (priority, value). */
class Heap {
  private p: number[] = [];
  private v: number[] = [];
  get size() {
    return this.v.length;
  }
  push(pr: number, val: number) {
    const { p, v } = this;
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
    const { p, v } = this;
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

// What a stretch of the grid runs over; 0 is free ground.
const INSIDE = 1; // runs through a node's margin
const EDGE = 2; // runs along the edge of one
type Grid = { xs: number[]; ys: number[]; W: number; H: number; pt: Uint8Array; h: Uint8Array; v: Uint8Array };

const uniq = (a: number[]) => a.sort((p, q) => p - q).filter((x, i) => !i || x !== a[i - 1]);
function withMiddles(a: number[]): number[] {
  const out = [...a];
  for (let i = 1; i < a.length; i++) if (a[i] - a[i - 1] > 20) out.push((a[i] + a[i - 1]) / 2);
  return uniq(out);
}
/** The index of `x`, which is one of the sorted `a`. */
function indexOf(a: number[], x: number): number {
  let lo = 0;
  let hi = a.length - 1;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (a[m] < x) lo = m + 1;
    else hi = m;
  }
  return lo;
}

function buildGrid(rects: Rect[], reqs: Req[], margin: number): Grid {
  const ex = rects.map((r) => grow(r, margin));
  const xs = withMiddles(uniq([...ex.flatMap((r) => [r.l, r.r]), ...reqs.flatMap((q) => [q.s[0], q.t[0]])]));
  const ys = withMiddles(uniq([...ex.flatMap((r) => [r.t, r.b]), ...reqs.flatMap((q) => [q.s[1], q.t[1]])]));
  const W = xs.length;
  const H = ys.length;
  const g: Grid = { xs, ys, W, H, pt: new Uint8Array(W * H), h: new Uint8Array(W * H), v: new Uint8Array(W * H) };
  for (const r of ex) {
    const [i0, i1, j0, j1] = [indexOf(xs, r.l), indexOf(xs, r.r), indexOf(ys, r.t), indexOf(ys, r.b)];
    for (let j = j0; j <= j1; j++)
      for (let i = i0; i <= i1; i++) {
        const k = j * W + i;
        const inX = i > i0 && i < i1;
        const inY = j > j0 && j < j1;
        if (inX && inY) g.pt[k] = 1;
        if (i < i1) g.h[k] = inY ? INSIDE : g.h[k] || EDGE;
        if (j < j1) g.v[k] = inX ? INSIDE : g.v[k] || EDGE;
      }
  }
  return g;
}

/** What the other cables take up: segments by their first cell, and cells passed through. */
type Taken = { h: Uint8Array; v: Uint8Array; passH: Uint8Array; passV: Uint8Array };
/** Work space for searches on one grid, reused: clearing it each time would cost more than the
 *  search. `dist` counts only where `stamp` is the current `run`. */
type Work = { dist: Float64Array; prev: Int32Array; stamp: Int32Array; run: number; taken: Taken };
function workFor(g: Grid): Work {
  const n = g.W * g.H;
  const u = () => new Uint8Array(n);
  return { dist: new Float64Array(n * 4), prev: new Int32Array(n * 4), stamp: new Int32Array(n * 4), run: 0, taken: { h: u(), v: u(), passH: u(), passV: u() } };
}
const SHARED = 1;
const PORT_RUN = 2; // another outlet's cable to or from its port: it can't be moved aside

/** Marks what the cables other than `me` take up. */
function markTaken(t: Taken, cells: (number[] | null)[], reqs: Req[], me: number) {
  cells.forEach((c, r) => {
    if (!c || r === me) return;
    const horiz = (i: number) => Math.abs(c[i] - c[i + 1]) === 1;
    let first = 0;
    while (first + 1 < c.length && horiz(first)) first++;
    let last = c.length - 1;
    while (last > 0 && horiz(last - 1)) last--;
    const other = reqs[r].net !== reqs[me].net;
    for (let i = 0; i + 1 < c.length; i++) {
      const a = Math.min(c[i], c[i + 1]);
      const hor = horiz(i);
      const seg = hor ? t.h : t.v;
      seg[a] = Math.max(seg[a], other && (i < first || i >= last) ? PORT_RUN : SHARED);
      const pass = hor ? t.passH : t.passV;
      pass[c[i]] = pass[c[i + 1]] = 1;
    }
  });
}
function clearTaken(t: Taken, cells: (number[] | null)[]) {
  for (const c of cells) if (c) for (const k of c) t.h[k] = t.v[k] = t.passH[k] = t.passV[k] = 0;
}

/** The fewest bends left when heading `d` with the target (dx, dy) away, to arrive heading right. */
function bendsLeft(d: number, dx: number, dy: number): number {
  if (d === 0) return dx < 0 ? 4 : dy ? 2 : 0;
  if (d === 2) return 2;
  const ahead = d === 1 ? dy >= 0 : dy <= 0;
  return ahead && dx >= 0 ? 1 : 3;
}

/** Grid cells from s to t and the cost beyond the least possible, or null when the nodes leave
 *  no way through. */
function search(g: Grid, q: Req, work: Work): { cells: number[]; extra: number } | null {
  const { xs, ys, W, H } = g;
  const { dist, prev, stamp, taken } = work;
  const run = ++work.run;
  const start = indexOf(ys, q.s[1]) * W + indexOf(xs, q.s[0]);
  const target = indexOf(ys, q.t[1]) * W + indexOf(xs, q.t[0]);
  if (g.pt[start]) return null;
  const heap = new Heap();
  // What is left at the least: the distance and the bends. At the target, the bends into the inlet.
  const est = (i: number, j: number, d: number) => {
    const dx = q.t[0] - xs[i];
    const dy = q.t[1] - ys[j];
    return HASTE * (Math.abs(dx) + Math.abs(dy) + BEND * (q.b ? bendsLeft(d, dx, dy) : dx && dy ? 1 : 0));
  };
  dist[start * 4] = 0; // heading right, out of the outlet
  prev[start * 4] = -1;
  stamp[start * 4] = run;
  heap.push(0, start * 4);
  let end = -1;
  while (heap.size) {
    const pr = heap.topPriority();
    const st = heap.pop();
    const d = st & 3;
    const cell = st >> 2;
    const i = cell % W;
    const j = (cell - i) / W;
    if (pr > dist[st] + est(i, j, d) + 0.01) continue; // a better way here was found since
    if (cell === target) {
      end = st;
      break;
    }
    for (let nd = 0; nd < 4; nd++) {
      if (nd === (d + 2) % 4) continue;
      const ni = i + DI[nd];
      const nj = j + DJ[nd];
      if (ni < 0 || nj < 0 || ni >= W || nj >= H) continue;
      const ncell = nj * W + ni;
      const seg = Math.min(cell, ncell);
      const hor = nd % 2 === 0;
      const ground = hor ? g.h[seg] : g.v[seg];
      if (ground === INSIDE || (g.pt[ncell] && ncell !== target)) continue;
      const use = hor ? taken.h[seg] : taken.v[seg];
      let c = Math.abs(xs[ni] - xs[i]) + Math.abs(ys[nj] - ys[j]);
      c *= (ground === EDGE ? 1.15 : 1) * (use === PORT_RUN ? 4 : use === SHARED ? 1.03 : 1);
      if (nd !== d) c += BEND;
      else if (hor ? taken.passV[cell] : taken.passH[cell]) c += CROSS;
      const ns = ncell * 4 + nd;
      const nc = dist[st] + c;
      if (stamp[ns] !== run || nc < dist[ns]) {
        stamp[ns] = run;
        dist[ns] = nc;
        prev[ns] = st;
        heap.push(nc + est(ni, nj, nd), ns);
      }
    }
  }
  if (end < 0) return null;
  const out: number[] = [];
  for (let st = end; st >= 0; st = prev[st]) out.push(st >> 2);
  const [cost, least] = [dist[end] + est(target % W, Math.floor(target / W), end & 3) / HASTE, est(start % W, Math.floor(start / W), 0) / HASTE];
  return { cells: out.reverse(), extra: cost - least };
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

function rightAngles(rects: Rect[], reqs: Req[]): Pt[][] {
  const g = buildGrid(rects, reqs, MARGIN);
  const work = workFor(g);
  const cells: (number[] | null)[] = reqs.map(() => null);
  // Cables that can go straight ahead first: they keep their line and the others go round them.
  // Then each again, now that the rest are known.
  const rank = (q: Req) => (q.t[0] < q.s[0] ? 1e5 : 0) + Math.abs(q.s[1] - q.t[1]) * 10 + Math.abs(q.s[0] - q.t[0]);
  const order = reqs.map((_, i) => i).sort((a, b) => rank(reqs[a]) - rank(reqs[b]));
  const settled = reqs.map(() => false);
  for (let pass = 0; pass < 2; pass++)
    for (const i of order) {
      if (settled[i]) continue;
      markTaken(work.taken, cells, reqs, i);
      const found = search(g, reqs[i], work);
      clearTaken(work.taken, cells);
      cells[i] = found?.cells ?? null;
      settled[i] = !!found && found.extra < 1; // nothing in the way: no better route to find
    }
  const raw = reqs.map((q, i) => {
    const c = cells[i];
    const mid = c ? c.map((k): Pt => [g.xs[k % g.W], g.ys[Math.floor(k / g.W)]]) : (squeeze(rects, q) ?? fallback(q));
    return simplify([q.a, ...mid, ...(q.b ? [q.b] : [])]);
  });
  return spread(raw, reqs, rects);
}

/** Nodes standing closer than two margins: the same search with less room around them. */
function squeeze(rects: Rect[], q: Req): Pt[] | null {
  for (const m of [7, 3]) {
    const near: Req = { ...q, s: [q.s[0] - MARGIN + m, q.s[1]], t: q.b ? [q.t[0] + MARGIN - m, q.t[1]] : q.t };
    const g = buildGrid(rects, [near], m);
    const c = search(g, near, workFor(g));
    if (c) return c.cells.map((k): Pt => [g.xs[k % g.W], g.ys[Math.floor(k / g.W)]]);
  }
  return null;
}

type Seg = { r: number; at: number; pos: number; lo: number; hi: number; hor: boolean; fixed: boolean; min: number; max: number };

/** Moves cables running along each other LANE apart (closer where the nodes leave less room),
 *  each pair on the sides where they cross least. Runs that end at a port stay where they are. */
function spread(raw: Pt[][], reqs: Req[], rects: Rect[]): Pt[][] {
  const by = raw.map((p, r) =>
    p.slice(1).map((b, k): Seg => {
      const a = p[k];
      const hor = a[1] === b[1];
      const ax = hor ? 0 : 1;
      const at = a[1 - ax];
      const s: Seg = { r, at, pos: at, lo: Math.min(a[ax], b[ax]), hi: Math.max(a[ax], b[ax]), hor, fixed: k === 0 || k === p.length - 2, min: -Infinity, max: Infinity };
      for (const n of rects) {
        const [n0, n1, m0, m1] = hor ? [n.l, n.r, n.t, n.b] : [n.t, n.b, n.l, n.r];
        if (s.lo - LANE >= n1 || s.hi + LANE <= n0) continue;
        if (m1 <= at) s.min = Math.max(s.min, m1);
        if (m0 >= at) s.max = Math.min(s.max, m0);
      }
      return s;
    }),
  );
  const drawn = (r: number): Pt[] =>
    raw[r].map((x, m, p): Pt => {
      if (m === 0 || m === p.length - 1) return x;
      const q: Pt = [x[0], x[1]];
      for (const s of [by[r][m - 1], by[r][m]]) q[s.hor ? 1 : 0] = s.pos;
      return q;
    });

  // Pairs of runs that may get in each other's way: `side` 1 puts a after b, -1 before it.
  type Pair = { a: Seg; b: Seg; side: number };
  const pairs: Pair[] = [];
  for (let i = 0; i < by.length; i++)
    for (let j = i + 1; j < by.length; j++) {
      const close: Pair[] = [];
      for (const a of by[i])
        for (const b of by[j]) {
          if (a.hor !== b.hor || a.lo >= b.hi + 4 || b.lo >= a.hi + 4 || Math.abs(a.at - b.at) > 6 * LANE || (a.fixed && b.fixed)) continue;
          const p: Pair = { a, b, side: a.at < b.at ? -1 : 1 };
          pairs.push(p);
          if (Math.abs(a.at - b.at) < LANE) close.push(p);
        }
      if (!close.length) continue;
      // Two cables along each other on a few stretches: try every way round, keep the best.
      const n = Math.min(close.length, 5);
      let best = Infinity;
      let pick = 0;
      for (let bits = 0; bits < 1 << n; bits++) {
        close.slice(0, n).forEach((p, k) => {
          const side = bits & (1 << k) ? 1 : -1;
          if (p.a.fixed) p.b.pos = p.a.at - 3 * side;
          else if (p.b.fixed) p.a.pos = p.b.at + 3 * side;
          else {
            const mid = (p.a.at + p.b.at) / 2;
            p.a.pos = mid + 2 * side;
            p.b.pos = mid - 2 * side;
          }
        });
        const c = clashes(drawn(i), drawn(j), reqs[i].net === reqs[j].net);
        if (c < best) {
          best = c;
          pick = bits;
        }
      }
      close.slice(0, n).forEach((p, k) => (p.side = pick & (1 << k) ? 1 : -1));
      for (const s of [...by[i], ...by[j]]) s.pos = s.at;
    }

  /** `v`, at least `off` from the nodes on either side, or halfway where that isn't possible. */
  const held = (s: Seg, v: number, off: number) => {
    const [lo, hi] = [Math.min(s.at, s.min + off), Math.max(s.at, s.max - off)];
    return Math.max(lo, Math.min(hi, v));
  };
  // Push each pair apart until all have room. Where that isn't possible, less room will do, and
  // the order they are in by then: crossing once more is better than running on one line.
  // First clear of the port circles beside the nodes, then closer to the nodes if need be.
  for (const [gap, off] of [[LANE, MARGIN], [LANE, 10], [LANE, 5], [5, 5], [3, 5]]) {
    let worst = 0;
    for (let round = 0; round < 40; round++) {
      worst = 0;
      for (const p of pairs) {
        const { a, b } = p;
        if (gap < LANE && Math.abs(a.pos - b.pos) > 0.2) p.side = a.pos < b.pos ? -1 : 1;
        const short = gap - p.side * (a.pos - b.pos);
        if (short <= 0.1) continue;
        worst = Math.max(worst, short);
        const share = a.fixed || b.fixed ? short : short / 2;
        if (!a.fixed) a.pos = held(a, a.pos + p.side * share, off);
        if (!b.fixed) b.pos = held(b, b.pos - p.side * share, off);
      }
      if (worst < 0.5) break;
    }
    if (worst < 0.5) break;
  }
  return raw.map((_, r) => drawn(r));
}

/** Crossings between two cables; running on one line counts as several. Cables of one outlet
 *  share their first run. */
function clashes(A: Pt[], B: Pt[], sameNet: boolean): number {
  let n = 0;
  for (let i = 0; i + 1 < A.length; i++)
    for (let j = 0; j + 1 < B.length; j++) {
      const [a, b, c, d] = [A[i], A[i + 1], B[j], B[j + 1]];
      const hor = a[1] === b[1];
      if (hor === (c[1] === d[1])) {
        if (sameNet && !i && !j) continue;
        const ax = hor ? 0 : 1;
        const over = Math.min(Math.max(a[ax], b[ax]), Math.max(c[ax], d[ax])) - Math.max(Math.min(a[ax], b[ax]), Math.min(c[ax], d[ax]));
        if (over > 1 && Math.abs(a[1 - ax] - c[1 - ax]) < 2) n += 4;
        continue;
      }
      const [h1, h2, v1, v2] = hor ? [a, b, c, d] : [c, d, a, b];
      if (v1[0] > Math.min(h1[0], h2[0]) && v1[0] < Math.max(h1[0], h2[0]) && h1[1] > Math.min(v1[1], v2[1]) && h1[1] < Math.max(v1[1], v2[1])) n++;
    }
  return n;
}

/** An SVG path through `p` with its corners rounded. */
function cornerPath(p: Pt[], radius: number): string {
  let d = `M${p[0]}`;
  for (let i = 1; i < p.length - 1; i++) {
    const [u, v] = [sub(p[i], p[i - 1]), sub(p[i + 1], p[i])];
    const r = Math.min(radius, len(u) / (i === 1 ? 1 : 2), len(v) / (i === p.length - 2 ? 1 : 2));
    const [x, y] = [unit(u), unit(v)];
    d += ` L${p[i][0] - x[0] * r},${p[i][1] - x[1] * r} Q${p[i]} ${p[i][0] + y[0] * r},${p[i][1] + y[1] * r}`;
  }
  return p.length > 1 ? `${d} L${p[p.length - 1]}` : d;
}

// ---- curves -------------------------------------------------------------------------------------

const TURN = 45; // pixels of detour a turn of one radian is worth
type Cubic = [Pt, Pt, Pt, Pt];

const STEPS = 24;
function sample([a, b, c, d]: Cubic): Pt[] {
  const out: Pt[] = [];
  for (let i = 0; i <= STEPS; i++) {
    const t = i / STEPS;
    const u = 1 - t;
    const [p, q, r, s] = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
    out.push([p * a[0] + q * b[0] + r * c[0] + s * d[0], p * a[1] + q * b[1] + r * c[1] + s * d[1]]);
  }
  return out;
}

/** Whether the line from a to b runs through the inside of r. */
function hits(a: Pt, b: Pt, r: Rect): boolean {
  const [l, t, rr, bb] = [r.l + 0.01, r.t + 0.01, r.r - 0.01, r.b - 0.01];
  if ((a[0] <= l && b[0] <= l) || (a[0] >= rr && b[0] >= rr) || (a[1] <= t && b[1] <= t) || (a[1] >= bb && b[1] >= bb)) return false;
  let t0 = 0;
  let t1 = 1;
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  if (dx) {
    const u = (l - a[0]) / dx;
    const w = (rr - a[0]) / dx;
    t0 = Math.max(t0, Math.min(u, w));
    t1 = Math.min(t1, Math.max(u, w));
  }
  if (dy) {
    const u = (t - a[1]) / dy;
    const w = (bb - a[1]) / dy;
    t0 = Math.max(t0, Math.min(u, w));
    t1 = Math.min(t1, Math.max(u, w));
  }
  return t0 < t1;
}

/** The nodes' corners, `m` out, that aren't inside another node's margin; `ids` are 4 × node +
 *  corner (clockwise from the top left). `sees` remembers which corners see each other. */
type Field = { m: number; g: Rect[]; pts: Pt[]; ids: number[]; sees: Int8Array };
function fieldFor(rects: Rect[], m: number): Field {
  const g = rects.map((r) => grow(r, m));
  const inside = (p: Pt) => g.some((r) => p[0] > r.l + 0.01 && p[0] < r.r - 0.01 && p[1] > r.t + 0.01 && p[1] < r.b - 0.01);
  const pts: Pt[] = [];
  const ids: number[] = [];
  g.forEach((r, i) => {
    const four: Pt[] = [[r.l, r.t], [r.r, r.t], [r.r, r.b], [r.l, r.b]];
    four.forEach((p, k) => {
      if (inside(p)) return;
      pts.push(p);
      ids.push(i * 4 + k);
    });
  });
  return { m, g, pts, ids, sees: new Int8Array(pts.length * pts.length) };
}

/** The corners the shortest way from s to t passes, in order; null when there is no way. */
function corners(f: Field, q: Req): { way: Pt[]; ids: number[] } | null {
  const n = f.pts.length;
  const S = n;
  const T = n + 1;
  const pts: Pt[] = [...f.pts, [q.s[0] - MARGIN + f.m, q.s[1]], q.b ? [q.t[0] + MARGIN - f.m, q.t[1]] : q.t];
  const sees = (u: number, w: number) => {
    if (u >= n || w >= n) return !f.g.some((r) => hits(pts[u], pts[w], r));
    const k = Math.min(u, w) * n + Math.max(u, w);
    if (!f.sees[k]) f.sees[k] = f.g.some((r) => hits(pts[u], pts[w], r)) ? -1 : 1;
    return f.sees[k] > 0;
  };
  const dist = new Float64Array(n + 2).fill(Infinity);
  const prev = new Int32Array(n + 2).fill(-1);
  const done = new Uint8Array(n + 2);
  dist[S] = 0;
  for (;;) {
    let u = -1;
    for (let i = 0; i < n + 2; i++) if (!done[i] && dist[i] < Infinity && (u < 0 || dist[i] < dist[u])) u = i;
    if (u < 0) return null;
    if (u === T) break;
    done[u] = 1;
    const heading: Pt = prev[u] < 0 ? [1, 0] : unit(sub(pts[u], pts[prev[u]]));
    for (let w = 0; w < n + 2; w++) {
      if (done[w] || w === S) continue;
      const v = sub(pts[w], pts[u]);
      const L = len(v);
      if (!L || dist[u] + L >= dist[w] || dist[u] + L >= dist[T]) continue;
      const dir = unit(v);
      const c = dist[u] + L + TURN * (angle(heading, dir) + (w === T && q.b ? angle(dir, [1, 0]) : 0));
      if (c >= dist[w] || !sees(u, w)) continue;
      dist[w] = c;
      prev[w] = u;
    }
  }
  const way: Pt[] = [];
  const ids: number[] = [];
  for (let x = prev[T]; x !== S; x = prev[x]) {
    way.unshift(pts[x]);
    ids.unshift(f.ids[x]);
  }
  return { way, ids };
}

/** One curve from a through `way` to b, level at the ports. `k` is how far it swings out; 0 gives
 *  each stretch the swing of a round arc. `handle` is a fixed swing. */
function spline(q: Req, way: Pt[], k: number, handle = 0): Cubic[] {
  const p = [q.a, ...way, q.b ?? q.t];
  const last = p.length - 1;
  const dir = p.map((x, i): Pt => {
    if (i === 0 || (i === last && q.b)) return [1, 0];
    const u = unit(sub(x, p[i - 1]));
    if (i === last) return u;
    const v = unit(sub(p[i + 1], x));
    return unit([u[0] + v[0], u[1] + v[1]]);
  });
  return p.slice(1).map((y, i): Cubic => {
    const x = p[i];
    const v = sub(y, x);
    const L = len(v);
    const swing = (d: Pt, port: boolean) => {
      if (handle) return handle;
      if (!k) {
        // The handle of a circular arc leaving the chord at this angle.
        const half = Math.max(0.05, Math.min(2, angle(d, unit(v))));
        return Math.min((L * (2 / 3) * Math.tan(half / 2)) / Math.sin(half), 180);
      }
      if (!port) return Math.min(L * k, 140);
      return Math.max(Math.min(24, L / 2), Math.min(L * k, 180, (Math.abs(v[0]) * k) / 0.9 + Math.min(50, Math.abs(v[1]) * 0.2)));
    };
    const h0 = swing(dir[i], i === 0);
    const h1 = swing(dir[i + 1], i + 1 === last && q.b !== null);
    return [x, [x[0] + dir[i][0] * h0, x[1] + dir[i][1] * h0], [y[0] - dir[i + 1][0] * h1, y[1] - dir[i + 1][1] * h1], y];
  });
}

const forward = (q: Req) => (q.b ?? q.t)[0] >= q.a[0] + 20;

// How a cable's way is chosen (2026-12-23): the shortest with few turns that crosses other cables
// least. Even bends and room between cables come after that, from `relax`.
const STEP = 4; // distance between the points looked at
const BEND_SPAN = 3; // a bend is the turn over this many steps
const ROUND = 14; // the tightest radius
const CLOSE = 6; // nearer than this at less than 0.45 radians, cables touch
const COS_SLANT = Math.cos(0.45);
const FAN = 50; // cables of one outlet may touch this near to it
const WIGGLE = 40; // pixels of detour a radian of turning is worth
const SWAY = 15; // each change from bending one way to the other
const MEET = 5; // each place where it touches another cable
const TOUCH = 0.5; // and each STEP along that one
const OVER = 90; // each crossing

/** Points of a cable STEP apart, each with its direction: x, y, dx, dy. */
type Dots = Float64Array;

/** The cables placed so far, by cell of twice CLOSE: a hash table of linked lists. */
class Placed {
  private heads = new Int32Array(1 << 14).fill(-1);
  private next: number[] = [];
  private key: number[] = [];
  private cable: number[] = [];
  private at: number[] = [];
  private live: (Dots | null)[] = [];
  private cell(x: number, y: number) {
    return Math.floor(x / (2 * CLOSE)) * 65536 + Math.floor(y / (2 * CLOSE));
  }
  private slot(key: number) {
    return (Math.imul(key | 0, 0x9e3779b1) >>> 18) & 16383;
  }
  /** Puts cable `r` at `dots`, in place of where it was. */
  put(r: number, dots: Dots) {
    // What it left behind is passed over, not removed.
    const id = this.live.length;
    this.live.push(dots);
    if (this.ids[r] !== undefined) this.live[this.ids[r]] = null;
    this.ids[r] = id;
    this.owner[id] = r;
    for (let i = 0; i < dots.length; i += 4) {
      const key = this.cell(dots[i], dots[i + 1]);
      const s = this.slot(key);
      this.key.push(key);
      this.cable.push(id);
      this.at.push(i);
      this.next.push(this.heads[s]);
      this.heads[s] = this.next.length - 1;
    }
  }
  /** After `meets` gave 2: the other cable, and which side of it the point is on. */
  who = -1;
  side = 0;
  private ids: number[] = [];
  private owner: number[] = [];
  /** 2 where another cable than `r` runs along this point, 1 where one crosses it, else 0; with
   *  `net`, cables of that outlet don't count. */
  meets(r: number, x: number, y: number, dx: number, dy: number, reqs: Req[], net: string | null): number {
    const k = this.cell(x - CLOSE, y - CLOSE);
    let found = 0;
    for (let c = 0; c < 4; c++) {
      const key = k + (c & 1) + (c >> 1) * 65536;
      for (let e = this.heads[this.slot(key)]; e >= 0; e = this.next[e]) {
        if (this.key[e] !== key) continue;
        const d = this.live[this.cable[e]];
        if (!d) continue;
        const i = this.at[e];
        const u = d[i] - x;
        const v = d[i + 1] - y;
        if (u >= CLOSE || u <= -CLOSE || v >= CLOSE || v <= -CLOSE) continue;
        const o = this.owner[this.cable[e]];
        if (o === r || (net !== null && reqs[o].net === net)) continue;
        if (Math.abs(d[i + 2] * dx + d[i + 3] * dy) > COS_SLANT) {
          this.who = o;
          this.side = Math.sign(dx * v - dy * u);
          return 2;
        }
        if (u * u + v * v < CLOSE * CLOSE) found = 1;
      }
    }
    return found;
  }
}

function dotsOf(pts: Pt[]): Dots {
  let total = 0;
  for (let i = 1; i < pts.length; i++) total += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  const out = new Float64Array((Math.ceil(total / STEP) + 1) * 4);
  let n = 0;
  let need = 0;
  for (let i = 1; i < pts.length; i++) {
    const dx = pts[i][0] - pts[i - 1][0];
    const dy = pts[i][1] - pts[i - 1][1];
    const L = Math.sqrt(dx * dx + dy * dy);
    if (!L) continue;
    let at = need;
    for (; at < L; at += STEP) {
      out[n++] = pts[i - 1][0] + (dx * at) / L;
      out[n++] = pts[i - 1][1] + (dy * at) / L;
      out[n++] = dx / L;
      out[n++] = dy / L;
    }
    need = at - L;
  }
  return out.subarray(0, n);
}

/** What is wrong with a curve, in pixels of detour worth taking to avoid it: `bad` for tight bends
 *  and touching, `over` for crossings. */
type Faults = { bad: number; over: number };
/** A curve a cable could take: `base` is its length and turning, `tight` its bends below ROUND. */
type Shape = Route & { dots: Dots; base: number; tight: number };
/** The same before it is checked against the nodes. */
type Draft = { cs: Cubic[]; parts: Pt[][]; base: number; full?: Shape | null };
type Choice = Shape & { cost: number } & Faults;
type Way = { way: Pt[]; m: number };

function curves(rects: Rect[], reqs: Req[], keep: (Route | null)[]): Route[] {
  const fields = new Map<number, Field>();
  const passing = (q: Req, margins: number[]): Way | null => {
    for (const m of margins) {
      const f = fields.get(m) ?? fields.set(m, fieldFor(rects, m)).get(m)!;
      const c = corners(f, q);
      if (c) return { way: c.way, m };
    }
    return null;
  };
  const placed = new Placed();
  const shapes = reqs.map(() => [] as Draft[]);
  const chosen: Choice[] = [];
  const ways: (() => (Way | null)[])[] = reqs.map((q) => {
    let w: (Way | null)[] | null = null;
    return () => {
      if (!w) {
        const tight = passing(q, [14, 7, 3]);
        w = tight ? [tight, ...(tight.m > 7 ? [passing(q, [7]), passing(q, [26])] : [])] : [];
      }
      return w;
    };
  });
  const span = (q: Req) => len(sub(q.b ?? q.t, q.a)) + (forward(q) ? 0 : 1e5);
  const kept = new Set<number>();
  keep.forEach((k, r) => {
    if (!k || rects.some((n) => blocks(n, reqs[r], k.pts))) return;
    kept.add(r);
    const dots = dotsOf(k.pts);
    chosen[r] = { ...k, dots, base: 0, tight: 0, cost: 0, bad: 0, over: 0 };
    placed.put(r, dots);
  });
  const order = reqs.map((_, i) => i).filter((r) => !kept.has(r)).sort((a, b) => span(reqs[a]) - span(reqs[b]));
  // The short ones first: the long ones have more ways to go. Then those that touch another once
  // more, now that every cable has its place.
  for (let pass = 0; pass < PASSES; pass++) {
    let changed = false;
    for (const r of order) {
      if (pass) {
        const f = faultsOf(chosen[r], placed, reqs, r);
        if (f.bad < SLIGHT && (pass > 1 || f.over < 1)) continue;
        // Unless a new curve is better, the old one stays.
        const c = chosen[r];
        const now = { ...c, ...f, cost: c.base + f.bad + f.over };
        chosen[r] = choose(rects, reqs, r, placed, ways[r], shapes[r], Number.isFinite(now.cost) ? now : null);
        if (chosen[r].d === c.d) continue;
        changed = true;
      } else chosen[r] = choose(rects, reqs, r, placed, ways[r], shapes[r], null);
      placed.put(r, chosen[r].dots);
    }
    if (pass && !changed) break;
  }
  return relax(rects, reqs, chosen, kept);
}
const PASSES = 1;
const holds = (n: Rect, p: Pt) => p[0] >= n.l - 1 && p[0] <= n.r + 1 && p[1] >= n.t && p[1] <= n.b;
/** Whether node `n` is in the way of a cable already drawn. */
function blocks(n: Rect, q: Req, pts: Pt[], margin = 0): boolean {
  const own = holds(n, q.a) || (q.b !== null && holds(n, q.b));
  const g = grow(n, own ? -1 : margin);
  for (let i = own ? 3 : 1; i < pts.length - (own ? 2 : 0); i++) if (hits(pts[i - 1], pts[i], g)) return true;
  return false;
}
const SLIGHT = 15; // faults not worth looking for a better curve

const COS_ROUND = Math.cos((STEP * BEND_SPAN) / ROUND);
function tightness(d: Dots): number {
  let bad = 0;
  for (let i = 0; i + BEND_SPAN * 4 < d.length; i += 4) {
    const c = d[i + 2] * d[i + 2 + BEND_SPAN * 4] + d[i + 3] * d[i + 3 + BEND_SPAN * 4];
    if (c < COS_ROUND) bad += (COS_ROUND - c) * 40;
  }
  return bad;
}
/** Stops counting once past `limit`. */
function faultsOf({ dots: d, tight }: Shape, placed: Placed, reqs: Req[], r: number, limit = Infinity): Faults {
  let bad = tight;
  let over = 0;
  const { a, net } = reqs[r];
  let was = 0;
  let who = -1;
  let side = 0;
  let free = 9; // dots since the last crossing: one crossing shows on several
  // Every second point is enough to see another cable.
  for (let i = 0; i < d.length && bad + over <= limit; i += 8) {
    const near = Math.abs(d[i] - a[0]) + Math.abs(d[i + 1] - a[1]) < FAN;
    const now = placed.meets(r, d[i], d[i + 1], d[i + 2], d[i + 3], reqs, near ? net : null);
    if (now === 2) {
      if (was !== 2 || placed.who !== who) {
        bad += MEET;
        who = placed.who;
        side = placed.side;
      } else if (placed.side && placed.side !== side) {
        // They run along each other and change sides: a crossing too.
        if (side) over += OVER;
        side = placed.side;
      }
      bad += TOUCH;
    }
    else if (now === 1 && free > 1 && was !== 2) over += OVER;
    free = now ? 0 : free + 1;
    was = now;
  }
  return { bad, over };
}

/** The best curve for cable `r`, or `best` if none is better: a plain S first, then along
 *  the corners of the nodes between the ends, until one has no faults. `shapes` keeps what
 *  was worked out for this cable before. */
function choose(rects: Rect[], reqs: Req[], r: number, placed: Placed, waysOf: () => (Way | null)[], shapes: Draft[], best: Choice | null): Choice {
  const q = reqs[r];
  const end = q.b ?? q.t;
  const nodes = rects.map((n) => {
    const own = holds(n, q.a) || (q.b !== null && holds(n, end));
    return { own, r: grow(n, own ? -1 : 5) };
  });
  let turn = 0; // which shape this is: every stage numbers its own from a fixed start
  const draft = (way: Pt[], k: number, handle = 0): Draft => {
    const cs = spline(q, way, k, handle);
    const parts = cs.map(sample);
    let base = 0;
    let turned = 0;
    let sways = 0;
    let side = 0;
    let lean = 0;
    let ux = 1;
    let uy = 0;
    for (const s of parts)
      for (let i = 1; i < s.length; i++) {
        const dx = s[i][0] - s[i - 1][0];
        const dy = s[i][1] - s[i - 1][1];
        const L = Math.sqrt(dx * dx + dy * dy);
        if (!L) continue;
        const bend = Math.atan2(ux * dy - uy * dx, ux * dx + uy * dy);
        turned += Math.abs(bend);
        // A side counts once it has turned a few degrees.
        lean = Math.sign(bend) === Math.sign(lean) ? lean + bend : bend;
        if (Math.abs(lean) > 0.1 && Math.sign(lean) !== side) {
          if (side) sways++;
          side = Math.sign(lean);
        }
        ux = dx / L;
        uy = dy / L;
        base += L;
      }
    return { cs, parts, base: base + turned * WIGGLE + sways * SWAY };
  };
  /** The curve, or null where a node is in its way. */
  const shape = ({ cs, parts, base }: Draft): Shape | null => {
    for (let ci = 0; ci < cs.length; ci++) {
      const c = cs[ci];
      const s = parts[ci];
      const [x0, x1] = [Math.min(c[0][0], c[1][0], c[2][0], c[3][0]), Math.max(c[0][0], c[1][0], c[2][0], c[3][0])];
      const [y0, y1] = [Math.min(c[0][1], c[1][1], c[2][1], c[3][1]), Math.max(c[0][1], c[1][1], c[2][1], c[3][1])];
      // Next to its own ports a cable may touch the node it belongs to.
      const atPort = (i: number) => (ci === 0 && i < 3) || (q.b !== null && ci === cs.length - 1 && i > STEPS - 2);
      for (const n of nodes) {
        if (n.r.l > x1 || n.r.r < x0 || n.r.t > y1 || n.r.b < y0) continue;
        for (let i = 1; i < s.length; i++) if (!(n.own && atPort(i)) && hits(s[i - 1], s[i], n.r)) return null;
      }
    }
    const pts = parts.length > 1 ? parts.flatMap((s, i) => (i ? s.slice(1) : s)) : parts[0];
    const dots = dotsOf(pts);
    const d = `M${cs[0][0]}${cs.map((c) => ` C${c[1]} ${c[2]} ${c[3]}`).join("")}`;
    return { pts, d, dots, base, tight: tightness(dots) };
  };
  const offer = (way: Pt[], k: number, handle = 0) => {
    const key = turn++;
    let first = shapes[key];
    if (!first) shapes[key] = first = draft(way, k, handle);
    if (best && first.base >= best.cost) return;
    if (first.full === undefined) first.full = shape(first);
    const c = first.full;
    if (!c || (best && c.base + c.tight >= best.cost)) return;
    const f = faultsOf(c, placed, reqs, r, best ? best.cost - c.base : Infinity);
    const cost = c.base + f.bad + f.over;
    if (!best || cost < best.cost) best = { ...c, ...f, cost };
  };
  /** Good enough to stop: a crossing is worth only a short search, most can't be avoided. */
  const done = (last: boolean) => best !== null && best.bad < SLIGHT && (last || best.over < 1);
  const ends = (way: Pt[], m: number): Pt[][] => {
    const s: Pt = [q.s[0] - MARGIN + m, q.s[1]];
    const t: Pt = [q.t[0] + MARGIN - m, q.t[1]];
    return [way, [s, ...way], ...(q.b ? [[...way, t], [s, ...way, t]] : [])];
  };
  /** The way with a round loop of radius `R` where it turns back at a port, or null if it doesn't;
   *  `over`: held level above the port, else free to head on at once. */
  const looped = (way: Pt[], R: number, over: boolean): Pt[] | null => {
    if (!way.length) return null;
    const [first, last] = [way[0], way[way.length - 1]];
    const out = len(sub(first, q.a)) < 60 && (way[1] ?? end)[0] < q.a[0];
    const into = q.b !== null && len(sub(last, end)) < 60 && (way[way.length - 2] ?? q.a)[0] > end[0];
    if (!out && !into) return null;
    const mid = way.slice(out ? 1 : 0, into ? -1 : undefined);
    const [f, l] = [Math.sign(first[1] - q.a[1]) * R, Math.sign(last[1] - end[1]) * R];
    return [...(out ? [[q.a[0] + R, q.a[1] + f], ...(over ? [[q.a[0], q.a[1] + 2 * f]] : [])] as Pt[] : []), ...mid, ...(into ? [...(over ? [[end[0], end[1] + 2 * l]] : []), [end[0] - R, end[1] + l]] as Pt[] : [])];
  };

  const v = sub(end, q.a);
  const far = !forward(q) && Math.abs(v[0]) > Math.abs(v[1]); // back past its own node: never one S
  if (!far) {
    for (const k of [0.45, 0.3, 0]) offer([], k);
    // Ports nearly above each other: an S as wide as the drop allows.
    const drop = Math.abs(v[1]);
    for (const f of [0.2, 0.28, 0.36, 0.45]) if (drop * f > 16) offer([], 0.45, Math.min(drop * f, 180));
    if (done(false)) return best!;
    if (done(true)) return best!;
  }
  for (const [wi, c] of waysOf().entries()) {
    if (!c) continue;
    turn = 100 + 1000 * wi;
    const less = c.way.length > 1 ? c.way.map((_, i) => c.way.filter((_, j) => j !== i)) : [];
    const ways = [...ends(c.way, c.m).filter((w) => w.length), ...less];
    for (const w of ways) for (const k of [0.45, 0.3, 0]) offer(w, k);
    for (const over of [false, true]) {
      const w = looped(c.way, 18, over);
      if (w) for (const k of [0, 0.45]) offer(w, k);
    }
    if (done(true)) return best!;
  }
  if (best) return best;
  // No curve fits between the nodes: tight around their corners.
  const { way, m } = waysOf()[0] ?? { way: [], m: MARGIN };
  const pts = simplify([q.a, ...ends(way, m)[q.b ? 3 : 1], end]);
  return { pts, d: cornerPath(pts, 14), dots: dotsOf(pts), base: Infinity, tight: 0, cost: Infinity, bad: Infinity, over: 0 };
}

// ---- springy cables -----------------------------------------------------------------------------

// The chosen curves say which way each cable goes. Then all are let go like springy wires: each
// evens out its bends and pulls itself short, while nodes and cables beside it push it away.
const PIECE = 14; // pixels between the points of a wire
const STIFF = 110; // how far a bend spreads, in pixels
const APART = 13; // cables beside each other push up to this distance
const CLEAR = 22; // and nodes up to this
const ROUNDS = 24;
const REACH = 24; // how far around a point others are looked for
const EASE = 0.3; // the smaller, the larger the step of a round
const TIGHT = 10; // the distance to a node kept even in a narrow gap
const PUSH = 10; // how hard cables push
const WALL = 30; // and nodes

/** x, y: its points; kx, ky: how hard each is pushed along each axis; fx, fy: that times where to. */
type Wire = { x: Float64Array; y: Float64Array; kx: Float64Array; ky: Float64Array; fx: Float64Array; fy: Float64Array; n: number; r: number; still: boolean };

/** `n` points evenly along the polyline. */
function evenly(pts: Pt[], n: number): [Float64Array, Float64Array] {
  const at = [0];
  for (let i = 1; i < pts.length; i++) at.push(at[i - 1] + len(sub(pts[i], pts[i - 1])));
  const total = at[at.length - 1];
  const x = new Float64Array(n);
  const y = new Float64Array(n);
  let j = 1;
  for (let i = 0; i < n; i++) {
    const w = (total * i) / (n - 1);
    while (j < pts.length - 1 && at[j] < w) j++;
    const u = at[j] > at[j - 1] ? (w - at[j - 1]) / (at[j] - at[j - 1]) : 0;
    x[i] = pts[j - 1][0] + (pts[j][0] - pts[j - 1][0]) * u;
    y[i] = pts[j - 1][1] + (pts[j][1] - pts[j - 1][1]) * u;
  }
  return [x, y];
}

const D = new Float64Array(4096);
const L1 = new Float64Array(4096);
const L2 = new Float64Array(4096);
const Z = new Float64Array(4096);
/** Moves one coordinate of a wire to where tension, stiffness and the pushes balance, its ends
 *  held; EASE holds it back. Solves a system of five diagonals (LDL'). `before` and `after` lie one
 *  piece beyond the ends and set the directions there. */
function settle(v: Float64Array, k: Float64Array, f: Float64Array, before: number, after: number | null) {
  const n = v.length;
  const m = n - 2;
  const b = (STIFF / PIECE) ** 2;
  const [d0, d1, d2] = [2 + 6 * b + EASE, -1 - 4 * b, b];
  for (let i = 0; i < m; i++) {
    const [p, q] = [i > 0 ? L1[i - 1] : 0, i > 1 ? L2[i - 2] : 0];
    D[i] = d0 + k[i + 1] - (i > 0 ? p * p * D[i - 1] : 0) - (i > 1 ? q * q * D[i - 2] : 0);
    L1[i] = i + 1 < m ? (d1 - (i > 0 ? p * L2[i - 1] * D[i - 1] : 0)) / D[i] : 0;
    L2[i] = i + 2 < m ? d2 / D[i] : 0;
    let w = EASE * v[i + 1] + f[i + 1];
    if (i === 0) w -= d1 * v[0] + d2 * before;
    if (i === 1) w -= d2 * v[0];
    if (i === m - 1) w -= d1 * v[n - 1] + d2 * (after ?? 2 * v[n - 1] - v[n - 2]);
    if (i === m - 2) w -= d2 * v[n - 1];
    Z[i] = w - (i > 0 ? p * Z[i - 1] : 0) - (i > 1 ? q * Z[i - 2] : 0);
  }
  for (let i = m - 1; i >= 0; i--) Z[i] = Z[i] / D[i] - (i + 1 < m ? L1[i] * Z[i + 1] : 0) - (i + 2 < m ? L2[i] * Z[i + 2] : 0);
  for (let i = 0; i < m; i++) v[i + 1] = Z[i];
}

/** Where segment a-b crosses c-d, or null. */
function meeting(a: Pt, b: Pt, c: Pt, d: Pt): Pt | null {
  const [ux, uy, vx, vy] = [b[0] - a[0], b[1] - a[1], d[0] - c[0], d[1] - c[1]];
  const k = ux * vy - uy * vx;
  if (!k) return null;
  const t = ((c[0] - a[0]) * vy - (c[1] - a[1]) * vx) / k;
  const u = ((c[0] - a[0]) * uy - (c[1] - a[1]) * ux) / k;
  return t >= 0 && t < 1 && u >= 0 && u < 1 ? [a[0] + ux * t, a[1] + uy * t] : null;
}

/** Two cables that cross twice change places between the crossings: then they don't cross. */
function untangle(lines: Pt[][], kept: Set<number>) {
  const box = (p: Pt[]) => p.reduce((b, x) => ({ l: Math.min(b.l, x[0]), t: Math.min(b.t, x[1]), r: Math.max(b.r, x[0]), b: Math.max(b.b, x[1]) }), { l: Infinity, t: Infinity, r: -Infinity, b: -Infinity });
  const boxes = lines.map(box);
  for (let round = 0; round < 3; round++) {
    let changed = false;
    for (let i = 0; i < lines.length; i++)
      for (let j = i + 1; j < lines.length; j++) {
        const [A, B, a, b] = [lines[i], lines[j], boxes[i], boxes[j]];
        if (kept.has(i) || kept.has(j) || a.l > b.r || b.l > a.r || a.t > b.b || b.t > a.b) continue;
        const found: { p: number; q: number; at: Pt }[] = [];
        for (let p = 1; p < A.length; p++) {
          const [x0, x1] = A[p][0] < A[p - 1][0] ? [A[p][0], A[p - 1][0]] : [A[p - 1][0], A[p][0]];
          const [y0, y1] = A[p][1] < A[p - 1][1] ? [A[p][1], A[p - 1][1]] : [A[p - 1][1], A[p][1]];
          if (x0 > b.r || x1 < b.l || y0 > b.b || y1 < b.t) continue;
          for (let q = 1; q < B.length; q++) {
            const [c, d] = [B[q - 1], B[q]];
            if ((c[0] < x0 && d[0] < x0) || (c[0] > x1 && d[0] > x1) || (c[1] < y0 && d[1] < y0) || (c[1] > y1 && d[1] > y1)) continue;
            const at = meeting(A[p - 1], A[p], c, d);
            if (at) found.push({ p, q, at });
          }
        }
        for (let k = 0; k + 1 < found.length; k += 2) {
          const [f, g] = [found[k], found[k + 1]];
          if (f.p >= g.p || f.q === g.q) continue;
          const back = f.q > g.q; // they run in opposite directions
          const [q0, q1] = back ? [g, f] : [f, g];
          const mineA = A.slice(f.p, g.p);
          const mineB = B.slice(q0.q, q1.q);
          lines[i] = [...A.slice(0, f.p), f.at, ...(back ? [...mineB].reverse() : mineB), g.at, ...A.slice(g.p)];
          lines[j] = [...B.slice(0, q0.q), q0.at, ...(back ? [...mineA].reverse() : mineA), q1.at, ...B.slice(q1.q)];
          boxes[i] = box(lines[i]);
          boxes[j] = box(lines[j]);
          changed = true;
          break;
        }
      }
    if (!changed) break;
  }
}

function relax(rects: Rect[], reqs: Req[], from: Choice[], kept: Set<number>): Route[] {
  const lines = from.map((c) => c.pts);
  untangle(lines, kept);
  const wires = from.map((_, r): Wire => {
    let L = 0;
    const line = lines[r];
    for (let i = 1; i < line.length; i++) L += len(sub(line[i], line[i - 1]));
    const n = Math.min(4000, Math.max(6, Math.round(L / PIECE) + 1));
    const [x, y] = evenly(line, n);
    const zero = () => new Float64Array(n);
    return { x, y, kx: zero(), ky: zero(), fx: zero(), fy: zero(), n, r, still: kept.has(r) };
  });
  if (wires.every((w) => w.still)) return from.map(({ pts, d }) => ({ pts, d }));
  const cell = (x: number, y: number) => Math.floor(x / REACH) * 65536 + Math.floor(y / REACH);
  // For every point of every wire: the points of others near it, and the nodes near the wire.
  let beside: number[][][] = [];
  let walls: Rect[][] = [];
  const look = () => {
    const cells = new Map<number, number[]>();
    wires.forEach((w, k) => {
      for (let i = 1; i < w.n - 1; i++) {
        const c = cell(w.x[i], w.y[i]);
        const at = cells.get(c);
        if (at) at.push(k, i);
        else cells.set(c, [k, i]);
      }
    });
    beside = wires.map((w, k) => {
      const out: number[][] = [];
      if (w.still) return out;
      const { a, net } = reqs[w.r];
      for (let i = 1; i < w.n - 1; i++) {
        const mine: number[] = [];
        const near = Math.abs(w.x[i] - a[0]) + Math.abs(w.y[i] - a[1]) < FAN;
        const c = cell(w.x[i], w.y[i]);
        for (let g = 0; g < 9; g++) {
          const at = cells.get(c + (((g / 3) | 0) - 1) * 65536 + (g % 3) - 1);
          if (at) for (let e = 0; e < at.length; e += 2) if (at[e] !== k && !(near && reqs[at[e]].net === net)) mine.push(at[e], at[e + 1]);
        }
        out[i] = mine;
      }
      return out;
    });
    walls = wires.map((w) => {
      let [l, t, r, b] = [Infinity, Infinity, -Infinity, -Infinity];
      for (let i = 0; i < w.n; i++) {
        l = Math.min(l, w.x[i]);
        r = Math.max(r, w.x[i]);
        t = Math.min(t, w.y[i]);
        b = Math.max(b, w.y[i]);
      }
      const m = CLEAR + REACH;
      return rects.filter((n) => n.l < r + m && n.r > l - m && n.t < b + m && n.b > t - m);
    });
  };
  for (let round = 0; round < ROUNDS; round++) {
    if (round % 6 === 0) look();
    for (const w of wires) for (const v of [w.kx, w.ky, w.fx, w.fy]) v.fill(0);
    for (const w of wires) {
      if (w.still) continue;
      const q = reqs[w.r];
      for (let i = 1; i < w.n - 1; i++) {
        const [x, y] = [w.x[i], w.y[i]];
        let [ux, uy] = [w.x[i + 1] - w.x[i - 1], w.y[i + 1] - w.y[i - 1]];
        const ul = Math.hypot(ux, uy) || 1;
        ux /= ul;
        uy /= ul;
        // The nearest cable on each side pushes.
        let [left, right] = [0, 0];
        const near = beside[w.r][i];
        for (let e = 0; e < near.length; e += 2) {
          const o = wires[near[e]];
          const j = near[e + 1];
          const dx = x - o.x[j];
          const dy = y - o.y[j];
          const along = dx * ux + dy * uy;
          const off = dy * ux - dx * uy;
          if (along > PIECE || along < -PIECE || off > APART || off < -APART) continue;
          const vx = o.x[j + 1] - o.x[j - 1];
          const vy = o.y[j + 1] - o.y[j - 1];
          const cos = Math.abs(ux * vx + uy * vy) / (Math.sqrt(vx * vx + vy * vy) || 1);
          if (cos < 0.6) continue; // crossing
          const p = (APART - Math.abs(off)) * cos;
          if (off > 0 || (off === 0 && w.r > o.r)) left = Math.max(left, p);
          else right = Math.max(right, p);
        }
        /** Wants the point `by` further along (nx, ny), a unit vector. */
        const push = (nx: number, ny: number, by: number, k: number) => {
          w.kx[i] += k * nx * nx;
          w.ky[i] += k * ny * ny;
          w.fx[i] += k * nx * (nx * x + by);
          w.fy[i] += k * ny * (ny * y + by);
        };
        // Each of the two gives way by half.
        if (left || right) push(-uy, ux, (left - right) / 2, PUSH);
        for (const n of walls[w.r]) {
          if (x < n.l - CLEAR || x > n.r + CLEAR || y < n.t - CLEAR || y > n.b + CLEAR) continue;
          const nx = Math.max(n.l, Math.min(n.r, x));
          const ny = Math.max(n.t, Math.min(n.b, y));
          let [dx, dy] = [x - nx, y - ny];
          let deep = 0;
          if (!dx && !dy) {
            const sides = [x - n.l, n.r - x, y - n.t, n.b - y];
            deep = Math.min(...sides);
            const k = sides.indexOf(deep);
            [dx, dy] = [[-1, 0], [1, 0], [0, -1], [0, 1]][k];
          }
          const d = deep ? 1 : Math.hypot(dx, dy);
          // At its own ports a cable starts right at the node.
          const own = Math.min(i, q.b ? w.n - 1 - i : Infinity) * 5 + 2;
          const by = Math.min(CLEAR, own) - (deep ? -deep : d);
          // Close to the node it is hard, farther off soft: in a narrow gap cables need the room.
          if (by > 0) push(dx / d, dy / d, by, 3);
          if (by > CLEAR - TIGHT) push(dx / d, dy / d, by - CLEAR + TIGHT, WALL);
        }
      }
    }
    for (const w of wires) {
      if (w.still) continue;
      const { a, b } = reqs[w.r];
      settle(w.x, w.kx, w.fx, a[0] - PIECE, b ? b[0] + PIECE : null);
      settle(w.y, w.ky, w.fy, a[1], b ? b[1] : null);
    }
  }
  return wires.map((w, r) => {
    const { pts, d } = from[r];
    if (w.still) return { pts, d };
    const { a, b } = reqs[r];
    const P = (i: number): Pt => (i < 0 ? [2 * a[0] - w.x[1], a[1]] : i < w.n ? [w.x[i], w.y[i]] : b ? [2 * b[0] - w.x[w.n - 2], b[1]] : [2 * w.x[w.n - 1] - w.x[w.n - 2], 2 * w.y[w.n - 1] - w.y[w.n - 2]]);
    const out: Pt[] = [P(0)];
    let path = `M${P(0)}`;
    const f = (v: number) => Math.round(v * 100) / 100;
    for (let i = 0; i + 1 < w.n; i++) {
      const [p, s, e, z] = [P(i - 1), P(i), P(i + 1), P(i + 2)];
      const c: Cubic = [s, [s[0] + (e[0] - p[0]) / 6, s[1] + (e[1] - p[1]) / 6], [e[0] - (z[0] - s[0]) / 6, e[1] - (z[1] - s[1]) / 6], e];
      path += ` C${f(c[1][0])},${f(c[1][1])} ${f(c[2][0])},${f(c[2][1])} ${f(e[0])},${f(e[1])}`;
      out.push([(s[0] + e[0]) / 2 + (c[1][0] + c[2][0] - s[0] - e[0]) * 0.375, (s[1] + e[1]) / 2 + (c[1][1] + c[2][1] - s[1] - e[1]) * 0.375], e);
    }
    // A wire pressed into a node goes back to the curve it came from.
    return rects.some((n) => blocks(n, reqs[r], out, 1)) ? { pts, d } : { pts: out, d: path };
  });
}

// ---- along a cable ------------------------------------------------------------------------------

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
  const lens = p.slice(1).map((b, i) => len(sub(b, p[i])));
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
