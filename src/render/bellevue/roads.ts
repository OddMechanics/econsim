// The real street network of Bellevue, drawn lean: every edge of the map is
// a flat ribbon draped on the ground (sampled every few metres, both edges on
// the ground), merged per chunk and per class group (streets, arterials,
// freeways), with simple round joints at junctions and bends. Each group has
// its own depth offset, so higher classes always win where they overlap and
// nothing fights the ground. Bridges are decks interpolated between where
// they meet the ground, humped over whatever they cross and kept above the
// water, with sides and piers. The light rail is a narrower, darker ribbon.
//
// `surfaceAt` answers what height a person or car at a point stands on (the
// deck of a bridge they're driving along, the street, or the ground).

import { Color3, Mesh, Scene, ShaderMaterial, VertexData } from '@babylonjs/core';
import type { BellevueMap } from '../../sim/bellevue/map';
import { roadKindOf } from '../../sim/bellevue/world';
import type { BellevueGround } from './ground';
import { HideMask, roadMaterial, setLight, type SceneLight } from './shaders';

type RGB = [number, number, number];
const hex = (s: string): RGB => { const c = Color3.FromHexString(s); return [c.r, c.g, c.b]; };

/** Groups: 0 streets, 1 arterials, 2 freeways and ramps, 3 light rail, 4 sidewalks (under every street). */
const GROUPS = 5;
// asphalt as the classic streets (freeways: pale concrete), sidewalks as theirs
const COL: RGB[] = [[0.3, 0.305, 0.315], [0.27, 0.275, 0.29], [0.4, 0.4, 0.405], hex('#776f69'), [0.7, 0.68, 0.64]];
const SIDE_COL: RGB = hex('#9c9a94');
const PIER_COL: RGB = hex('#8f8d88');
/** Glow at night (the street lights' pools come on top, in the shader). */
const GLOW = [0.012, 0.02, 0.05, 0, 0.012];
/** Height above the ground (m). */
const LIFT = [0.2, 0.24, 0.28, 0.32, 0.17];
/** Depth offsets per group: [factor, units]. Sidewalks under streets under arterials under freeways under the rail. */
const ZOFF: [number, number][] = [[-1.5, -4], [-2, -6], [-2.5, -8], [-3, -10], [-1, -2]];
/** Sidewalks beside streets and arterials (m), as the classic streets'. */
const WALK = 2.6;
const RAIL_HALF = 1.6;
/** Road chunks per side. */
const CHUNKS = 3;
/** Sample spacing along a road (m). */
const STEP = 6;
/** Bridge humps: rise per metre from where a bridge meets the ground, and the most. */
const HUMP_K = 0.2, HUMP_MAX = 6.5;
const DECK = 1.1; // deck thickness
const PIER_EVERY = 45;
const CELL = 40; // surface lookup grid (m)

const groupOf = (cls: number): number => (cls <= 1 ? 2 : cls <= 3 ? 1 : 0);
const NO_MARK = [0, -1, -1, 0] as const;
/**
 * The markings (decoded in the road shader): 1 a street's dashed centre line; 2 + 10 n an arterial's double
 * yellow and dashed lanes (n a side); 3 + 10 n a freeway's edge lines and n lanes. Sidewalks: minus the kind.
 */
function markKind(cls: number, hw: number): number {
  if (cls <= 1) return 3 + 10 * Math.max(1, Math.round((2 * hw - 1.8) / 3.6));
  if (cls <= 3) return 2 + 10 * Math.max(1, Math.round(hw / 3.3));
  return 1;
}

/** The arc (x, y pairs) of a bend's outer wedge at (x, y): from one ribbon's end edge round to the other's. */
function wedgeArc(x: number, y: number, r: number, dirs: [number, number][]): number[] {
  const [d1, d2] = dirs;
  let ox = -(d1[0] + d2[0]), oy = -(d1[1] + d2[1]);
  const ol = Math.hypot(ox, oy) || 1;
  ox /= ol; oy /= ol;
  // each ribbon's end edge on the outer side
  const side = (d: [number, number]): [number, number] => (-d[1] * ox + d[0] * oy >= 0 ? [-d[1], d[0]] : [d[1], -d[0]]);
  const o1 = side(d1), o2 = side(d2);
  const t1 = Math.atan2(o1[1], o1[0]);
  let span = Math.atan2(o2[1], o2[0]) - t1;
  while (span > Math.PI) span -= 2 * Math.PI;
  while (span < -Math.PI) span += 2 * Math.PI;
  const segs = Math.max(2, Math.ceil(Math.abs(span) / (Math.PI / 6)));
  const out: number[] = [];
  for (let k = 0; k <= segs; k++) { const a = t1 + (span * k) / segs; out.push(x + Math.cos(a) * r, y + Math.sin(a) * r); }
  return out;
}

/** Do two convex polygons (x, y pairs) overlap by more than a sliver? (Separating axes.) */
function convexOverlap(P: number[], Q: number[]): boolean {
  for (const [A, B] of [[P, Q], [Q, P]]) {
    const n = A.length / 2;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      let ax = -(A[2 * j + 1] - A[2 * i + 1]), ay = A[2 * j] - A[2 * i];
      const l = Math.hypot(ax, ay);
      if (l < 1e-6) continue;
      ax /= l; ay /= l;
      let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity;
      for (let k = 0; k < A.length; k += 2) { const v = A[k] * ax + A[k + 1] * ay; a0 = Math.min(a0, v); a1 = Math.max(a1, v); }
      for (let k = 0; k < B.length; k += 2) { const v = B[k] * ax + B[k + 1] * ay; b0 = Math.min(b0, v); b1 = Math.max(b1, v); }
      if (Math.min(a1, b1) - Math.max(a0, b0) < 0.05) return false;
    }
  }
  return true;
}

class Buf {
  pos: number[] = [];
  col: number[] = [];
  side: number[] = [];
  mark: number[] = [];
  rid: number[] = [];
  idx: number[] = [];
  /** What the next vertices belong to (an edge, or E + a node for joints; -1 = never hidden). */
  cur = -1;
  /**
   * `sx, sz, hw`: the outward direction and half width (for the least width on screen); `mark`: across (m from
   * the middle), along past the start's clearance, before the end's clearance, and the markings' kind.
   */
  v(x: number, y: number, z: number, c: RGB, glow: number, sx = 0, sz = 0, hw = 0, mark: readonly number[] = NO_MARK): number {
    this.pos.push(x, y, z);
    this.col.push(c[0], c[1], c[2], glow);
    this.side.push(sx, sz, hw);
    this.mark.push(mark[0], mark[1], mark[2], mark[3]);
    this.rid.push(this.cur);
    return this.pos.length / 3 - 1;
  }
  quad(a: number, b: number, c: number, d: number): void { this.idx.push(a, b, c, a, c, d); }
}

interface Bridge { baseA: number; baseB: number; dA: number; dB: number }

export class BellevueRoads {
  readonly meshes: Mesh[] = [];
  private readonly mats: ShaderMaterial[] = [];
  // per edge: ax, ay, bx, by, half width, group, bridge index (-1 none)
  private readonly edges: Float32Array;
  private readonly bridges: Bridge[] = [];
  private readonly lens: Float32Array;
  private readonly grid = new Map<number, number[]>();
  private readonly nodeGrid = new Map<number, number[]>();
  /** Joints: x, y, radius, lift, map node (-1: never drawn in detail). */
  private readonly joints: number[] = [];
  private readonly gw: number;
  /**
   * Edges (map road index) and junctions (E + map node index) the classic road renderer draws in detail
   * right now: their ribbons and joints collapse.
   */
  readonly hidden: HideMask;
  /** Height above the ground of the detailed streets' surface at a point (set by the detail layer). */
  detailSurface: ((x: number, y: number, heading: number) => number) | null = null;

  constructor(private readonly scene: Scene, private readonly m: BellevueMap, private readonly ground: BellevueGround) {
    for (let g = 0; g < GROUPS; g++) this.mats.push(roadMaterial(scene, `bvRoadMat${g}`, ZOFF[g][0], ZOFF[g][1]));
    const roads = m.roads, nodes = m.nodes;
    const E = roads.length;
    this.hidden = new HideMask(scene, E + nodes.length / 2);
    for (const mat of this.mats) this.hidden.bind(mat);
    this.edges = new Float32Array(E * 7).fill(-1);
    this.lens = new Float32Array(E);
    this.gw = Math.ceil(m.size / CELL);
    for (let i = 0; i < E; i++) {
      const r = roads[i];
      const o = i * 7;
      this.edges[o] = nodes[2 * r.a]; this.edges[o + 1] = nodes[2 * r.a + 1];
      this.edges[o + 2] = nodes[2 * r.b]; this.edges[o + 3] = nodes[2 * r.b + 1];
      this.edges[o + 4] = roadKindOf(r).width / 2;
      this.edges[o + 5] = groupOf(r.cls);
      this.edges[o + 6] = -1;
      this.lens[i] = Math.hypot(this.edges[o + 2] - this.edges[o], this.edges[o + 3] - this.edges[o + 1]);
    }
    this.findBridges();
    this.build();
  }

  // ------------------------------------------------------------- bridges

  /**
   * Bridge decks: each connected run of bridge edges meets the ground at its
   * anchors (nodes with ordinary roads too). The deck's base height at a node
   * is the anchors' heights weighted by closeness along the bridge; on top
   * of that it rises from each anchor (the hump) up to HUMP_MAX.
   */
  private findBridges(): void {
    const m = this.m, roads = m.roads;
    const byNode = new Map<number, number[]>();
    const ordinary = new Set<number>();
    for (let i = 0; i < roads.length; i++) {
      const r = roads[i];
      if (r.tunnel || this.lens[i] < 0.5) continue;
      if (r.bridge) {
        for (const n of [r.a, r.b]) { let l = byNode.get(n); if (!l) byNode.set(n, (l = [])); l.push(i); }
      } else { ordinary.add(r.a); ordinary.add(r.b); }
    }
    const seen = new Set<number>();
    for (const start of byNode.keys()) {
      if (seen.has(start)) continue;
      // the component
      const comp: number[] = [];
      const stack = [start];
      seen.add(start);
      while (stack.length) {
        const n = stack.pop()!;
        comp.push(n);
        for (const e of byNode.get(n)!) {
          const o = roads[e].a === n ? roads[e].b : roads[e].a;
          if (!seen.has(o)) { seen.add(o); stack.push(o); }
        }
      }
      let anchors = comp.filter((n) => ordinary.has(n) || byNode.get(n)!.length === 1);
      if (!anchors.length) anchors = [comp[0]];
      const idxOf = new Map<number, number>();
      comp.forEach((n, k) => idxOf.set(n, k));
      const C = comp.length;
      const wsum = new Float64Array(C), hsum = new Float64Array(C), dmin = new Float64Array(C).fill(Infinity);
      const dist = new Float64Array(C);
      for (const a of anchors) {
        const ah = this.ground.groundY(m.nodes[2 * a], m.nodes[2 * a + 1]);
        dist.fill(Infinity);
        dist[idxOf.get(a)!] = 0;
        // Dijkstra (small components: a simple scan for the next node is fine)
        const done = new Uint8Array(C);
        for (;;) {
          let u = -1, best = Infinity;
          for (let k = 0; k < C; k++) if (!done[k] && dist[k] < best) { best = dist[k]; u = k; }
          if (u < 0) break;
          done[u] = 1;
          const n = comp[u];
          for (const e of byNode.get(n)!) {
            const o = roads[e].a === n ? roads[e].b : roads[e].a;
            const k = idxOf.get(o)!;
            const d = best + this.lens[e];
            if (d < dist[k]) dist[k] = d;
          }
        }
        for (let k = 0; k < C; k++) {
          if (!Number.isFinite(dist[k])) continue;
          const w = 1 / ((dist[k] + 1) * (dist[k] + 1));
          wsum[k] += w; hsum[k] += w * ah;
          if (dist[k] < dmin[k]) dmin[k] = dist[k];
        }
      }
      const base = (n: number) => { const k = idxOf.get(n)!; return wsum[k] > 0 ? hsum[k] / wsum[k] : this.ground.groundY(m.nodes[2 * n], m.nodes[2 * n + 1]); };
      const dm = (n: number) => { const k = idxOf.get(n)!; return Number.isFinite(dmin[k]) ? dmin[k] : 0; };
      const edges = new Set<number>();
      for (const n of comp) for (const e of byNode.get(n)!) edges.add(e);
      for (const e of edges) {
        const r = roads[e];
        this.edges[e * 7 + 6] = this.bridges.length;
        this.bridges.push({ baseA: base(r.a), baseB: base(r.b), dA: dm(r.a), dB: dm(r.b) });
      }
    }
  }

  /** Height of bridge edge e's deck at t (0 at a, 1 at b), over the point (x, y). */
  private deck(e: number, t: number, x: number, y: number): number {
    const b = this.bridges[this.edges[e * 7 + 6]];
    const len = this.lens[e];
    const s = Math.min(b.dA + t * len, b.dB + (1 - t) * len);
    const lift = LIFT[this.edges[e * 7 + 5]];
    let v = b.baseA + (b.baseB - b.baseA) * t + lift + Math.min(HUMP_MAX, HUMP_K * s);
    const w = this.ground.waterAt(x, y);
    const floor = Number.isNaN(w) ? this.ground.groundY(x, y) + lift : w + 1.6;
    if (v < floor) v = floor;
    return v;
  }

  // ------------------------------------------------------------- geometry

  private build(): void {
    const m = this.m, roads = m.roads, E = roads.length, S = m.size;
    const csz = S / CHUNKS;
    const bufs = new Map<number, Buf>();
    const buf = (x: number, y: number, g: number): Buf => {
      const ci = Math.min(CHUNKS - 1, Math.max(0, Math.floor(x / csz))), cj = Math.min(CHUNKS - 1, Math.max(0, Math.floor(y / csz)));
      const key = (g * CHUNKS + cj) * CHUNKS + ci;
      let b = bufs.get(key);
      if (!b) bufs.set(key, (b = new Buf()));
      return b;
    };
    const gy = (x: number, y: number) => this.ground.groundY(x, y);

    // what meets at each node
    const at = new Map<number, number[]>();
    for (let e = 0; e < E; e++) {
      const r = roads[e];
      if (r.tunnel || this.lens[e] < 0.5) continue;
      for (const n of [r.a, r.b]) { let l = at.get(n); if (!l) at.set(n, (l = [])); l.push(e); }
    }
    // half width with the sidewalks
    const halfOf = (e: number): number => this.edges[e * 7 + 4] + (this.edges[e * 7 + 5] < 2 && this.edges[e * 7 + 6] < 0 ? WALK : 0);
    // the direction of edge e leaving node n
    const dirFrom = (e: number, n: number): [number, number] => {
      const o = e * 7, fromA = roads[e].a === n, l = this.lens[e];
      return fromA ? [(this.edges[o + 2] - this.edges[o]) / l, (this.edges[o + 3] - this.edges[o + 1]) / l]
        : [(this.edges[o] - this.edges[o + 2]) / l, (this.edges[o + 1] - this.edges[o + 3]) / l];
    };
    // A node where exactly two edges of one class meet gets no joint (straight on) or a wedge filling the
    // outside of the bend, neither overlapping the ribbons; anywhere else a disc.
    const simple = (n: number): boolean => {
      const l = at.get(n)!;
      return l.length === 2 && this.edges[l[0] * 7 + 5] === this.edges[l[1] * 7 + 5] && this.edges[l[0] * 7 + 6] < 0 && this.edges[l[1] * 7 + 6] < 0;
    };
    // How far from node n along edge e the ribbon is clear of every other ribbon and disc there: markings and
    // lamp pools stay out of where surfaces overlap, so what overlaps is always the same plain colour (no flicker).
    const clearance = (e: number, n: number): number => {
      const l = at.get(n)!;
      const [dx, dy] = dirFrom(e, n), He = halfOf(e);
      let m = 0;
      if (!simple(n)) for (const f of l) m = Math.max(m, halfOf(f));
      for (const f of l) {
        if (f === e) continue;
        const [fx, fy] = dirFrom(f, n), Hf = halfOf(f);
        const c = dx * fx + dy * fy, sn = Math.abs(dx * fy - dy * fx);
        let s: number;
        if (sn < 0.02) s = c > 0 ? this.lens[e] : 0;
        else if (c >= 0) s = (Hf + He * c) / sn;
        else s = Math.min((Hf + He * -c) / sn, (He * sn) / -c);
        m = Math.max(m, s);
      }
      return Math.min(this.lens[e], m + 0.5);
    };

    // the joints: per node and class a wedge (a bend), a disc (a junction, a dead end) or nothing (straight on)
    const plans: { n: number; g: number; hw: number; dirs: [number, number][] | null }[] = [];
    for (const [n, list] of at) {
      for (let g = 0; g < 3; g++) {
        let hw = 0, onBridge = false;
        const dirs: [number, number][] = [];
        for (const e of list) {
          if (this.edges[e * 7 + 5] !== g) continue;
          if (this.edges[e * 7 + 6] >= 0) { onBridge = true; continue; }
          hw = Math.max(hw, this.edges[e * 7 + 4]);
          dirs.push(dirFrom(e, n));
        }
        if (!hw || onBridge) continue;
        if (simple(n) && dirs.length === 2) {
          if (dirs[0][0] * dirs[1][0] + dirs[0][1] * dirs[1][1] < -0.985) continue;
          plans.push({ n, g, hw, dirs });
        } else plans.push({ n, g, hw, dirs: null });
      }
    }
    const [m0s, m1s] = this.patternRanges(plans, halfOf, clearance);

    // ribbons, with sidewalks under streets and arterials
    for (let e = 0; e < E; e++) {
      const r = roads[e];
      const len = this.lens[e];
      if (r.tunnel || len < 0.5) continue;
      const o = e * 7;
      const ax = this.edges[o], ay = this.edges[o + 1], bx = this.edges[o + 2], by = this.edges[o + 3];
      const hw = this.edges[o + 4], g = this.edges[o + 5], bridge = this.edges[o + 6] >= 0;
      const b = buf((ax + bx) / 2, (ay + by) / 2, g);
      b.cur = e;
      const wb = g < 2 && !bridge ? buf((ax + bx) / 2, (ay + by) / 2, 4) : null;
      if (wb) wb.cur = e;
      const dx = (bx - ax) / len, dy = (by - ay) / len;
      const nx = -dy, ny = dx;
      const steps = Math.max(1, Math.ceil(len / (bridge ? 4 : STEP)));
      const col = COL[g], glow = GLOW[g], lift = LIFT[g];
      const m0 = m0s[e], m1 = m1s[e];
      const kind = markKind(r.cls, hw);
      const ww = hw + WALK;
      let prevL = -1, prevR = -1, prevSL = -1, prevSR = -1, prevWL = -1, prevWR = -1;
      let pierAt = PIER_EVERY / 2;
      for (let s = 0; s <= steps; s++) {
        const t = s / steps;
        const along = t * len, ma = along - m0, mb = m1 - along;
        const cx = ax + (bx - ax) * t, cy = ay + (by - ay) * t;
        const lx = cx + nx * hw, ly = cy + ny * hw, rx = cx - nx * hw, ry = cy - ny * hw;
        let hl: number, hr: number;
        const hc = bridge ? 0 : gy(cx, cy);
        if (bridge) hl = hr = this.deck(e, t, cx, cy);
        else {
          hl = gy(lx, ly); hr = gy(rx, ry);
          const mid = (hl + hr) / 2;
          if (hc > mid) { hl += hc - mid; hr += hc - mid; }
          hl += lift; hr += lift;
        }
        const L = b.v(lx, hl, ly, col, glow, nx, ny, hw, [hw, ma, mb, kind]);
        const R = b.v(rx, hr, ry, col, glow, -nx, -ny, hw, [-hw, ma, mb, kind]);
        if (s > 0) b.quad(prevL, L, R, prevR);
        prevL = L; prevR = R;
        if (wb) {
          const wlx = cx + nx * ww, wly = cy + ny * ww, wrx = cx - nx * ww, wry = cy - ny * ww;
          let wl = gy(wlx, wly), wr = gy(wrx, wry);
          const mid = (wl + wr) / 2;
          if (hc > mid) { wl += hc - mid; wr += hc - mid; }
          const WL = wb.v(wlx, wl + LIFT[4], wly, COL[4], GLOW[4], nx, ny, ww, [ww, ma, mb, -kind]);
          const WR = wb.v(wrx, wr + LIFT[4], wry, COL[4], GLOW[4], -nx, -ny, ww, [-ww, ma, mb, -kind]);
          if (s > 0) wb.quad(prevWL, WL, WR, prevWR);
          prevWL = WL; prevWR = WR;
        }
        if (bridge) {
          // the deck's sides
          const SL = b.v(lx, hl - DECK, ly, SIDE_COL, 0), SR = b.v(rx, hr - DECK, ry, SIDE_COL, 0);
          const TL = b.v(lx, hl, ly, SIDE_COL, 0), TR = b.v(rx, hr, ry, SIDE_COL, 0);
          if (s > 0) {
            b.quad(prevSL + 2, TL, SL, prevSL); // (each sample's TL is its SL + 2)
            b.quad(prevSR + 2, TR, SR, prevSR);
          }
          prevSL = SL; prevSR = SR;
          // piers where it's high enough to see under
          if (along >= pierAt) {
            pierAt += PIER_EVERY;
            const ground = Math.min(gy(cx, cy), Number.isNaN(this.ground.waterAt(cx, cy)) ? Infinity : this.ground.waterAt(cx, cy));
            if (hl - DECK - ground > 1.5) this.pier(b, cx, cy, dx, dy, Math.max(1.2, hw * 0.5), ground - 1, hl - DECK);
          }
        }
      }
    }

    // joints at junctions, bends and dead ends (and their sidewalks)
    for (const { n, g, hw, dirs } of plans) {
      const x = m.nodes[2 * n], y = m.nodes[2 * n + 1];
      const jb = buf(x, y, g);
      jb.cur = g < 2 ? E + n : -1;
      const wb = g < 2 ? buf(x, y, 4) : null;
      if (wb) wb.cur = E + n;
      if (dirs) {
        this.wedge(jb, x, y, hw, dirs, g);
        if (wb) this.wedge(wb, x, y, hw + WALK, dirs, 4);
      } else {
        this.joint(jb, x, y, hw, g);
        if (wb) this.joint(wb, x, y, hw + WALK, 4);
      }
      this.joints.push(x, y, hw, LIFT[g], g < 2 ? n : -1);
    }

    // the light rail
    for (const line of m.rail) {
      for (let i = 0; i + 3 < line.length; i += 2) {
        const ax = line[i], ay = line[i + 1], bx = line[i + 2], by = line[i + 3];
        const len = Math.hypot(bx - ax, by - ay);
        if (len < 0.3) continue;
        const b = buf((ax + bx) / 2, (ay + by) / 2, 3);
        b.cur = -1;
        const nx = -(by - ay) / len, ny = (bx - ax) / len;
        const steps = Math.max(1, Math.ceil(len / STEP));
        let pl = -1, pr = -1;
        for (let s = 0; s <= steps; s++) {
          const t = s / steps;
          // a little past each end, so consecutive pieces overlap at bends
          const ext = (s === 0 ? -RAIL_HALF : s === steps ? RAIL_HALF : 0) / len;
          const cx = ax + (bx - ax) * (t + ext), cy = ay + (by - ay) * (t + ext);
          const lx = cx + nx * RAIL_HALF, ly = cy + ny * RAIL_HALF, rx = cx - nx * RAIL_HALF, ry = cy - ny * RAIL_HALF;
          const h = Math.max(gy(lx, ly), gy(rx, ry), gy(cx, cy)) + LIFT[3];
          const L = b.v(lx, h, ly, COL[3], 0, nx, ny, RAIL_HALF), R = b.v(rx, h, ry, COL[3], 0, -nx, -ny, RAIL_HALF);
          if (s > 0) b.quad(pl, L, R, pr);
          pl = L; pr = R;
        }
      }
    }

    for (const [key, b] of bufs) {
      if (!b.idx.length) continue;
      const g = Math.floor(key / (CHUNKS * CHUNKS));
      const mesh = new Mesh(`bvRoads${key}`, this.scene);
      const vd = new VertexData();
      vd.positions = b.pos;
      vd.colors = b.col;
      vd.indices = b.idx.length > 65535 * 3 ? Uint32Array.from(b.idx) : b.idx;
      vd.applyToMesh(mesh, false);
      mesh.setVerticesData('side', new Float32Array(b.side), false, 3);
      mesh.setVerticesData('mark', new Float32Array(b.mark), false, 4);
      mesh.setVerticesData('rid', new Float32Array(b.rid), false, 1);
      mesh.material = this.mats[g];
      mesh.isPickable = false;
      mesh.freezeWorldMatrix();
      this.meshes.push(mesh);
    }

    // the lookup grid for surfaceAt
    for (let e = 0; e < E; e++) {
      if (roads[e].tunnel || this.lens[e] < 0.5) continue;
      const o = e * 7, hw = this.edges[o + 4] + 0.5;
      const x0 = Math.min(this.edges[o], this.edges[o + 2]) - hw, x1 = Math.max(this.edges[o], this.edges[o + 2]) + hw;
      const y0 = Math.min(this.edges[o + 1], this.edges[o + 3]) - hw, y1 = Math.max(this.edges[o + 1], this.edges[o + 3]) + hw;
      this.insert(this.grid, x0, y0, x1, y1, e);
    }
    for (let j = 0; j < this.joints.length; j += 5) {
      const x = this.joints[j], y = this.joints[j + 1], r = this.joints[j + 2];
      this.insert(this.nodeGrid, x - r, y - r, x + r, y + r, j);
    }
  }

  private insert(grid: Map<number, number[]>, x0: number, y0: number, x1: number, y1: number, v: number): void {
    const i0 = Math.floor(x0 / CELL), i1 = Math.floor(x1 / CELL), j0 = Math.floor(y0 / CELL), j1 = Math.floor(y1 / CELL);
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const k = j * this.gw + i;
      let l = grid.get(k);
      if (!l) grid.set(k, (l = []));
      l.push(v);
    }
  }

  private joint(b: Buf, x: number, y: number, r: number, g: number): void {
    const SEG = 10;
    const col = COL[g], glow = GLOW[g], lift = LIFT[g];
    const c = b.v(x, this.ground.groundY(x, y) + lift, y, col, glow);
    const first = b.pos.length / 3;
    for (let k = 0; k < SEG; k++) {
      const a = (k / SEG) * Math.PI * 2, ux = Math.cos(a), uy = Math.sin(a);
      const px = x + ux * r, py = y + uy * r;
      b.v(px, this.ground.groundY(px, py) + lift, py, col, glow, ux, uy, r);
    }
    for (let k = 0; k < SEG; k++) b.idx.push(c, first + k, first + ((k + 1) % SEG));
  }

  /** The outside of a bend: a fan from the node between the two ribbons' ends (it overlaps neither). */
  private wedge(b: Buf, x: number, y: number, r: number, dirs: [number, number][], g: number): void {
    const col = COL[g], glow = GLOW[g], lift = LIFT[g];
    const arc = wedgeArc(x, y, r, dirs);
    const c = b.v(x, this.ground.groundY(x, y) + lift, y, col, glow);
    const first = b.pos.length / 3;
    for (let k = 0; k < arc.length; k += 2) {
      const px = arc[k], py = arc[k + 1];
      b.v(px, this.ground.groundY(px, py) + lift, py, col, glow, (px - x) / r, (py - y) / r, r);
    }
    for (let k = 0; k + 1 < arc.length / 2; k++) b.idx.push(c, first + k, first + k + 1);
  }

  /**
   * Where each ribbon's markings and lamp pools may go ([from, to] along it): clear of every other surface of
   * its layer it overlaps — at its ends (`clearance`) and anywhere else (close parallel roads, tight curves, a
   * joint nearby). Overlapping surfaces then always share one plain colour, so their depth fight never shows.
   */
  private patternRanges(plans: { n: number; g: number; hw: number; dirs: [number, number][] | null }[],
    halfOf: (e: number) => number, clearance: (e: number, n: number) => number): [Float32Array, Float32Array] {
    const roads = this.m.roads, nodes = this.m.nodes, E = roads.length, D = this.edges;
    const m0s = new Float32Array(E), m1s = new Float32Array(E);
    // the surfaces, by layer (0-2 the classes' asphalt, 4 sidewalks)
    const pts: number[][] = [], layer: number[] = [], edge: number[] = [], node: number[] = [], bridge: boolean[] = [];
    const add = (p: number[], l: number, e: number, n: number, br: boolean) => { pts.push(p); layer.push(l); edge.push(e); node.push(n); bridge.push(br); };
    const rect = (e: number, H: number): number[] => {
      const o = e * 7, len = this.lens[e];
      const nx = -(D[o + 3] - D[o + 1]) / len * H, ny = (D[o + 2] - D[o]) / len * H;
      return [D[o] + nx, D[o + 1] + ny, D[o + 2] + nx, D[o + 3] + ny, D[o + 2] - nx, D[o + 3] - ny, D[o] - nx, D[o + 1] - ny];
    };
    for (let e = 0; e < E; e++) {
      if (roads[e].tunnel || this.lens[e] < 0.5) continue;
      m0s[e] = clearance(e, roads[e].a);
      m1s[e] = this.lens[e] - clearance(e, roads[e].b);
      const g = D[e * 7 + 5], br = D[e * 7 + 6] >= 0;
      add(rect(e, D[e * 7 + 4]), g, e, -1, br);
      if (g < 2 && !br) add(rect(e, halfOf(e)), 4, e, -1, false);
    }
    for (const { n, g, hw, dirs } of plans) {
      const x = nodes[2 * n], y = nodes[2 * n + 1];
      const shape = (r: number): number[] => {
        if (dirs) return [x, y, ...wedgeArc(x, y, r, dirs)];
        const p: number[] = [];
        for (let k = 0; k < 10; k++) { const a = (k / 10) * Math.PI * 2; p.push(x + Math.cos(a) * r, y + Math.sin(a) * r); }
        return p;
      };
      add(shape(hw), g, -1, n, false);
      if (g < 2) add(shape(hw + WALK), 4, -1, n, false);
    }
    // a grid of their bounding boxes
    const G = 40, grid = new Map<number, number[]>();
    const box = (p: number[]): [number, number, number, number] => {
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (let k = 0; k < p.length; k += 2) { x0 = Math.min(x0, p[k]); x1 = Math.max(x1, p[k]); y0 = Math.min(y0, p[k + 1]); y1 = Math.max(y1, p[k + 1]); }
      return [Math.floor(x0 / G), Math.floor(y0 / G), Math.floor(x1 / G), Math.floor(y1 / G)];
    };
    const W = 100000;
    for (let i = 0; i < pts.length; i++) {
      const [i0, j0, i1, j1] = box(pts[i]);
      for (let j = j0; j <= j1; j++) for (let k = i0; k <= i1; k++) { const key = j * W + k; let l = grid.get(key); if (!l) grid.set(key, (l = [])); l.push(i); }
    }
    const seen = new Int32Array(pts.length).fill(-1);
    for (let i = 0; i < pts.length; i++) {
      const e = edge[i];
      if (e < 0) continue;
      const ra = roads[e].a, rb = roads[e].b, len = this.lens[e];
      const [i0, j0, i1, j1] = box(pts[i]);
      for (let j = j0; j <= j1; j++) for (let k = i0; k <= i1; k++) {
        for (const t of grid.get(j * W + k) ?? []) {
          if (seen[t] === i) continue;
          seen[t] = i;
          if (t === i || layer[t] !== layer[i] || bridge[t] !== bridge[i] || edge[t] === e) continue;
          const f = edge[t];
          if (f >= 0 && (roads[f].a === ra || roads[f].a === rb || roads[f].b === ra || roads[f].b === rb)) continue;
          if (node[t] === ra || node[t] === rb) continue;
          if (!convexOverlap(pts[i], pts[t])) continue;
          // the stretch of e it spans
          const o = e * 7, ux = (D[o + 2] - D[o]) / len, uy = (D[o + 3] - D[o + 1]) / len;
          let s0 = Infinity, s1 = -Infinity;
          const q = pts[t];
          for (let p = 0; p < q.length; p += 2) { const sp = (q[p] - D[o]) * ux + (q[p + 1] - D[o + 1]) * uy; s0 = Math.min(s0, sp); s1 = Math.max(s1, sp); }
          if (s1 < len / 2) m0s[e] = Math.max(m0s[e], s1 + 0.5);
          else if (s0 > len / 2) m1s[e] = Math.min(m1s[e], s0 - 0.5);
          else { m0s[e] = len; m1s[e] = 0; }
        }
      }
    }
    return [m0s, m1s];
  }

  private pier(b: Buf, x: number, y: number, dx: number, dy: number, half: number, y0: number, y1: number): void {
    const nx = -dy, ny = dx, a = 0.8;
    const corners: [number, number][] = [
      [x + dx * a + nx * half, y + dy * a + ny * half], [x - dx * a + nx * half, y - dy * a + ny * half],
      [x - dx * a - nx * half, y - dy * a - ny * half], [x + dx * a - nx * half, y + dy * a - ny * half],
    ];
    const lo: number[] = [], hi: number[] = [];
    corners.forEach(([px, py], k) => {
      const shade = k % 2 ? 0.85 : 1;
      const c: RGB = [PIER_COL[0] * shade, PIER_COL[1] * shade, PIER_COL[2] * shade];
      lo.push(b.v(px, y0, py, c, 0)); hi.push(b.v(px, y1, py, c, 0));
    });
    for (let k = 0; k < 4; k++) b.quad(lo[k], lo[(k + 1) % 4], hi[(k + 1) % 4], hi[k]);
  }

  // ------------------------------------------------------------- queries

  /**
   * What someone at (x, y) stands on: a bridge deck or street (the one best
   * lined up with `heading`, sim radians with 0 = north, when given), else the
   * ground.
   */
  surfaceAt(x: number, y: number, heading = NaN): number {
    const k = Math.floor(y / CELL) * this.gw + Math.floor(x / CELL);
    const list = this.grid.get(k);
    let best = NaN, score = -Infinity, bestE = -1;
    if (list) {
      const E = this.edges;
      for (const e of list) {
        const o = e * 7;
        const ax = E[o], ay = E[o + 1], bx = E[o + 2], by = E[o + 3], hw = E[o + 4];
        const dx = bx - ax, dy = by - ay, len = this.lens[e];
        let t = ((x - ax) * dx + (y - ay) * dy) / (len * len);
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const qx = ax + dx * t, qy = ay + dy * t;
        const d = Math.hypot(x - qx, y - qy);
        if (d > hw + 0.4) continue;
        const bridge = E[o + 6] >= 0;
        const h = bridge ? this.deck(e, t, qx, qy) : this.ground.groundY(x, y) + LIFT[E[o + 5]];
        // lined up with the heading (cars on a freeway under an overpass stay on the freeway)
        const sc = Number.isNaN(heading) ? -h : Math.abs(Math.cos(heading - Math.atan2(dx, dy))) * 10 - (bridge ? 0.5 : 0);
        if (sc > score) { score = sc; best = h; bestE = e; }
      }
    }
    // (on a street drawn in detail: its asphalt, or its sidewalk)
    if (bestE >= 0 && this.detailSurface && this.hidden.get(bestE)) return this.ground.groundY(x, y) + this.detailSurface(x, y, heading);
    if (!Number.isNaN(best)) return best;
    const nl = this.nodeGrid.get(k);
    if (nl) {
      for (const j of nl) {
        const J = this.joints;
        if (Math.hypot(x - J[j], y - J[j + 1]) <= J[j + 2]) {
          if (this.detailSurface && J[j + 4] >= 0 && this.hidden.get(this.edges.length / 7 + J[j + 4])) return this.ground.groundY(x, y) + this.detailSurface(x, y, heading);
          return this.ground.groundY(x, y) + J[j + 3];
        }
      }
    }
    if (this.detailSurface) {
      // near a detailed street (its sidewalk, past the ribbon): what the detail layer says
      const d = this.detailSurface(x, y, NaN);
      if (d > 0.031) return this.ground.groundY(x, y) + d;
    }
    return this.ground.groundY(x, y) + 0.03;
  }

  update(l: SceneLight, pix: number): void {
    for (const m of this.mats) { setLight(m, l); m.setFloat('uPix', pix); }
    this.hidden.flush();
  }

  /** Number of map roads (joints hide by edgeCount + map node index). */
  get edgeCount(): number { return this.edges.length / 7; }

  /** Is map road e drawn on a bridge (or a tunnel / too short to draw)? */
  isBridge(e: number): boolean { return this.edges[e * 7 + 6] >= 0; }

  /** Half the drawn width of map road e (m). */
  halfWidth(e: number): number { return this.edges[e * 7 + 4]; }

  /** Height of map road e's surface (as drawn) at t along it (0 at a, 1 at b), over (x, y): its bridge deck, or the ground plus its lift. */
  heightOn(e: number, t: number, x: number, y: number): number {
    return this.edges[e * 7 + 6] >= 0 ? this.deck(e, t, x, y) : this.ground.groundY(x, y) + LIFT[this.edges[e * 7 + 5]];
  }

  /** The nearest point on a street or arterial (not a freeway) within `maxR` of (x, y), or null. */
  nearestStreet(x: number, y: number, maxR: number): [number, number] | null {
    const E = this.edges, r = Math.ceil(maxR / CELL);
    const ci = Math.floor(x / CELL), cj = Math.floor(y / CELL);
    let best = maxR, bx = 0, by = 0, found = false;
    const seen = new Set<number>();
    for (let j = cj - r; j <= cj + r; j++) for (let i = ci - r; i <= ci + r; i++) {
      const list = this.grid.get(j * this.gw + i);
      if (!list) continue;
      for (const e of list) {
        if (seen.has(e)) continue;
        seen.add(e);
        const o = e * 7;
        if (E[o + 5] >= 2) continue;
        const ax = E[o], ay = E[o + 1], dx = E[o + 2] - ax, dy = E[o + 3] - ay, L2 = dx * dx + dy * dy;
        if (L2 < 0.01) continue;
        const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / L2));
        const qx = ax + dx * t, qy = ay + dy * t, d = Math.hypot(x - qx, y - qy);
        if (d < best) { best = d; bx = qx; by = qy; found = true; }
      }
    }
    return found ? [bx, by] : null;
  }

  dispose(): void {
    for (const m of this.meshes) m.dispose();
    this.meshes.length = 0;
    for (const m of this.mats) m.dispose();
    this.hidden.dispose();
  }
}
