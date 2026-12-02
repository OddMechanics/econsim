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

/** Groups: 0 streets, 1 arterials, 2 freeways and ramps, 3 light rail. */
const GROUPS = 4;
const COL: RGB[] = [hex('#959490'), hex('#8a8985'), hex('#696c70'), hex('#776f69')];
const SIDE_COL: RGB = hex('#9c9a94');
const PIER_COL: RGB = hex('#8f8d88');
const GLOW = [0.018, 0.045, 0.06, 0];
/** Height above the ground (m). */
const LIFT = [0.2, 0.24, 0.28, 0.32];
/** Depth offsets per group: [factor, units]. */
const ZOFF: [number, number][] = [[-1, -2], [-1.5, -4], [-2, -6], [-2.5, -8]];
const RAIL_HALF = 1.6;
/** Road chunks per side. */
const CHUNKS = 4;
/** Sample spacing along a road (m). */
const STEP = 6;
/** Bridge humps: rise per metre from where a bridge meets the ground, and the most. */
const HUMP_K = 0.2, HUMP_MAX = 6.5;
const DECK = 1.1; // deck thickness
const PIER_EVERY = 45;
const CELL = 40; // surface lookup grid (m)

const groupOf = (cls: number): number => (cls <= 1 ? 2 : cls <= 3 ? 1 : 0);

class Buf {
  pos: number[] = [];
  col: number[] = [];
  side: number[] = [];
  rid: number[] = [];
  idx: number[] = [];
  /** What the next vertices belong to (an edge, or E + a node for joints; -1 = never hidden). */
  cur = -1;
  v(x: number, y: number, z: number, c: RGB, glow: number, sx = 0, sz = 0, hw = 0): number {
    this.pos.push(x, y, z);
    this.col.push(c[0], c[1], c[2], glow);
    this.side.push(sx, sz, hw);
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

    // ribbons
    for (let e = 0; e < E; e++) {
      const r = roads[e];
      const len = this.lens[e];
      if (r.tunnel || len < 0.5) continue;
      const o = e * 7;
      const ax = this.edges[o], ay = this.edges[o + 1], bx = this.edges[o + 2], by = this.edges[o + 3];
      const hw = this.edges[o + 4], g = this.edges[o + 5], bridge = this.edges[o + 6] >= 0;
      const b = buf((ax + bx) / 2, (ay + by) / 2, g);
      b.cur = e;
      const dx = (bx - ax) / len, dy = (by - ay) / len;
      const nx = -dy, ny = dx;
      const steps = Math.max(1, Math.ceil(len / (bridge ? 4 : STEP)));
      const col = COL[g], glow = GLOW[g], lift = LIFT[g];
      let prevL = -1, prevR = -1, prevSL = -1, prevSR = -1;
      let pierAt = PIER_EVERY / 2;
      for (let s = 0; s <= steps; s++) {
        const t = s / steps;
        const cx = ax + (bx - ax) * t, cy = ay + (by - ay) * t;
        const lx = cx + nx * hw, ly = cy + ny * hw, rx = cx - nx * hw, ry = cy - ny * hw;
        let hl: number, hr: number;
        if (bridge) hl = hr = this.deck(e, t, cx, cy);
        else {
          hl = gy(lx, ly); hr = gy(rx, ry);
          const hc = gy(cx, cy), mid = (hl + hr) / 2;
          if (hc > mid) { hl += hc - mid; hr += hc - mid; }
          hl += lift; hr += lift;
        }
        const L = b.v(lx, hl, ly, col, glow, nx, ny, hw);
        const R = b.v(rx, hr, ry, col, glow, -nx, -ny, hw);
        if (s > 0) b.quad(prevL, L, R, prevR);
        prevL = L; prevR = R;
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
          const along = t * len;
          if (along >= pierAt) {
            pierAt += PIER_EVERY;
            const ground = Math.min(gy(cx, cy), Number.isNaN(this.ground.waterAt(cx, cy)) ? Infinity : this.ground.waterAt(cx, cy));
            if (hl - DECK - ground > 1.5) this.pier(b, cx, cy, dx, dy, Math.max(1.2, hw * 0.5), ground - 1, hl - DECK);
          }
        }
      }
    }

    // joints at junctions, bends and dead ends
    const at = new Map<number, number[]>();
    for (let e = 0; e < E; e++) {
      const r = roads[e];
      if (r.tunnel || this.lens[e] < 0.5) continue;
      for (const n of [r.a, r.b]) { let l = at.get(n); if (!l) at.set(n, (l = [])); l.push(e); }
    }
    for (const [n, list] of at) {
      const x = m.nodes[2 * n], y = m.nodes[2 * n + 1];
      for (let g = 0; g < 3; g++) {
        let hw = 0, cnt = 0, onBridge = false;
        const dirs: [number, number][] = [];
        for (const e of list) {
          if (this.edges[e * 7 + 5] !== g) continue;
          cnt++;
          if (this.edges[e * 7 + 6] >= 0) { onBridge = true; continue; }
          hw = Math.max(hw, this.edges[e * 7 + 4]);
          const o = e * 7, fromA = roads[e].a === n;
          const ox = fromA ? this.edges[o + 2] - this.edges[o] : this.edges[o] - this.edges[o + 2];
          const oy = fromA ? this.edges[o + 3] - this.edges[o + 1] : this.edges[o + 1] - this.edges[o + 3];
          const l = Math.hypot(ox, oy) || 1;
          dirs.push([ox / l, oy / l]);
        }
        if (!hw || onBridge) continue;
        // a straight run through needs no joint
        if (cnt === 2 && dirs.length === 2 && dirs[0][0] * dirs[1][0] + dirs[0][1] * dirs[1][1] < -0.985) continue;
        const jb = buf(x, y, g);
        jb.cur = g < 2 ? E + n : -1;
        this.joint(jb, x, y, hw, g);
        this.joints.push(x, y, hw, LIFT[g], g < 2 ? n : -1);
      }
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
