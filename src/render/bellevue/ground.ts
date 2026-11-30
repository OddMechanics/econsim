// The Bellevue world's ground: the real terrain over the whole 15 km map,
// one vertex per 20 m tile (at the tile centres, where `heightAt` takes the
// tile's own height), cut into chunks for culling. Colours come from the
// map's land use. Each lake or pond is water at its own level (the sim
// flattens all water to -1.5; here a pond up on the plateau gets a surface
// just under its shore), and land next to water is kept clear of the water
// surface so the two never fight in the depth buffer. Past the map's edge the
// land and Lake Washington carry on to the horizon.

import { Color3, Mesh, Scene, StandardMaterial, VertexData } from '@babylonjs/core';
import type { BellevueMap } from '../../sim/bellevue/map';
import type { World } from '../../sim/types';

/** Lake Washington's surface (and the water beyond the map). */
export const LW_LEVEL = -0.4;
/** Land is kept at least this far above (or below) a water surface next to it. */
const SHORE = 0.5;
/** Ground chunks per side. */
const CHUNKS = 8;
/** How far the land carries on past the map's edge (m). */
const HORIZON = 45000;

type RGB = [number, number, number];
const hex = (s: string): RGB => { const c = Color3.FromHexString(s); return [c.r, c.g, c.b]; };

// land use codes (see map.ts LANDUSE): none house flats office retail industry park forest golf civic cemetery rail
const LANDUSE_COL: RGB[] = [
  hex('#9ba487'), hex('#a2a68f'), hex('#a8a898'), hex('#b0aea4'), hex('#b1aea3'), hex('#a9a69c'),
  hex('#87a068'), hex('#667f4c'), hex('#94b06c'), hex('#a9a895'), hex('#8fa274'), hex('#a39f94'),
];
const MARSH: RGB = hex('#748b63');
const BED: RGB = hex('#4a6462');

function hash(i: number, j: number): number {
  let h = (i * 374761393 + j * 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

export class BellevueGround {
  /** Vertices per side (the map's edge, every tile centre, the far edge). */
  readonly N: number;
  /** Coordinate of vertex k along either axis. */
  readonly xs: Float32Array;
  /** Drawn height per vertex. */
  readonly h: Float32Array;
  /** Water surface per tile (NaN = land). */
  readonly level: Float32Array;
  readonly meshes: Mesh[] = [];
  private readonly groundMat: StandardMaterial;
  private readonly waterMat: StandardMaterial;
  private readonly n: number;
  private readonly tile: number;

  constructor(private readonly scene: Scene, world: World, m: BellevueMap) {
    const n = world.size, T = world.tile;
    this.n = n;
    this.tile = T;
    const N = n + 2;
    this.N = N;
    const S = n * T;
    this.xs = new Float32Array(N);
    for (let k = 0; k < N; k++) this.xs[k] = k === 0 ? 0 : k === N - 1 ? S : (k - 0.5) * T;

    this.level = this.waterLevels(world, m);
    this.h = this.heights(world);

    this.groundMat = new StandardMaterial('bvGroundMat', scene);
    this.groundMat.specularColor = new Color3(0.02, 0.02, 0.02);
    this.waterMat = new StandardMaterial('bvWaterMat', scene);
    this.waterMat.diffuseColor = Color3.FromHexString('#33698c');
    this.waterMat.emissiveColor = Color3.FromHexString('#0a1d2b');
    this.waterMat.specularColor = new Color3(0.32, 0.32, 0.3);
    this.waterMat.specularPower = 70;

    const col = this.colors(world, m);
    this.buildChunks(col);
    this.buildWater();
    this.buildBeyond(col);
  }

  /** Each water body's surface: just under the lowest tenth of its shore. */
  private waterLevels(world: World, m: BellevueMap): Float32Array {
    const n = this.n, N = n * n;
    const level = new Float32Array(N).fill(NaN);
    const comp = new Int32Array(N).fill(-1);
    const stack: number[] = [];
    const shore: number[] = [];
    let c = 0;
    for (let s = 0; s < N; s++) {
      if (m.water[s] !== 1 || comp[s] >= 0) continue;
      const cells: number[] = [];
      shore.length = 0;
      stack.push(s);
      comp[s] = c;
      while (stack.length) {
        const i = stack.pop()!;
        cells.push(i);
        const x = i % n, y = (i / n) | 0;
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const X = x + dx, Y = y + dy;
          if (X < 0 || Y < 0 || X >= n || Y >= n) continue;
          const j = Y * n + X;
          if (m.water[j] === 1) {
            if (comp[j] < 0) { comp[j] = c; stack.push(j); }
          } else shore.push(world.height[j]);
        }
      }
      shore.sort((a, b) => a - b);
      let L = shore.length ? shore[Math.floor(shore.length * 0.1)] - 0.3 : LW_LEVEL;
      if (L < 0.6) L = LW_LEVEL; // at Lake Washington's level
      for (const i of cells) level[i] = L;
      c++;
    }
    return level;
  }

  private heights(world: World): Float32Array {
    const n = this.n, N = this.N, level = this.level;
    const h = new Float32Array(N * N);
    const cell = (k: number) => Math.min(n - 1, Math.max(0, k - 1));
    for (let l = 0; l < N; l++) {
      const cy = cell(l);
      for (let k = 0; k < N; k++) {
        const cx = cell(k), i = cy * n + cx;
        const L = level[i];
        if (!Number.isNaN(L)) { h[l * N + k] = L - 3; continue; }
        let v = Math.max(world.height[i], LW_LEVEL + SHORE);
        // clear of any water surface next to it
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          const X = cx + dx, Y = cy + dy;
          if (X < 0 || Y < 0 || X >= n || Y >= n) continue;
          const W = level[Y * n + X];
          if (!Number.isNaN(W) && v < W + SHORE) v = W + SHORE;
        }
        h[l * N + k] = v;
      }
    }
    return h;
  }

  /** Per-vertex colours: land use blurred over the neighbouring tiles, with a little variation. */
  private colors(world: World, m: BellevueMap): Float32Array {
    const n = this.n, N = this.N;
    const tileCol = new Float32Array(n * n * 3);
    for (let i = 0; i < n * n; i++) {
      const c = m.water[i] === 1 ? BED : m.water[i] === 2 ? MARSH : LANDUSE_COL[m.landuse[i]] ?? LANDUSE_COL[0];
      tileCol[i * 3] = c[0]; tileCol[i * 3 + 1] = c[1]; tileCol[i * 3 + 2] = c[2];
    }
    void world;
    const col = new Float32Array(N * N * 4);
    for (let l = 0; l < N; l++) {
      const cy = Math.min(n - 1, Math.max(0, l - 1));
      for (let k = 0; k < N; k++) {
        const cx = Math.min(n - 1, Math.max(0, k - 1));
        let r = 0, g = 0, b = 0, wsum = 0;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          const X = cx + dx, Y = cy + dy;
          if (X < 0 || Y < 0 || X >= n || Y >= n) continue;
          const w = dx === 0 && dy === 0 ? 4 : dx === 0 || dy === 0 ? 2 : 1;
          const t = (Y * n + X) * 3;
          r += tileCol[t] * w; g += tileCol[t + 1] * w; b += tileCol[t + 2] * w; wsum += w;
        }
        const v = 0.95 + 0.07 * (hash(k >> 2, l >> 2) - 0.5) + 0.05 * (hash(k, l) - 0.5);
        const o = (l * N + k) * 4;
        col[o] = (r / wsum) * v; col[o + 1] = (g / wsum) * v; col[o + 2] = (b / wsum) * v; col[o + 3] = 1;
      }
    }
    return col;
  }

  private normal(k: number, l: number, out: Float32Array, o: number): void {
    const N = this.N, h = this.h, xs = this.xs;
    const k0 = Math.max(0, k - 1), k1 = Math.min(N - 1, k + 1), l0 = Math.max(0, l - 1), l1 = Math.min(N - 1, l + 1);
    const gx = (h[l * N + k1] - h[l * N + k0]) / (xs[k1] - xs[k0]);
    const gz = (h[l1 * N + k] - h[l0 * N + k]) / (xs[l1] - xs[l0]);
    const len = Math.hypot(gx, 1, gz);
    out[o] = -gx / len; out[o + 1] = 1 / len; out[o + 2] = -gz / len;
  }

  private buildChunks(col: Float32Array): void {
    const N = this.N, Q = N - 1, h = this.h, xs = this.xs;
    const step = Math.ceil(Q / CHUNKS);
    for (let cj = 0; cj < CHUNKS; cj++) for (let ci = 0; ci < CHUNKS; ci++) {
      const k0 = ci * step, k1 = Math.min(Q, k0 + step), l0 = cj * step, l1 = Math.min(Q, l0 + step);
      if (k0 >= k1 || l0 >= l1) continue;
      const W = k1 - k0 + 1, H = l1 - l0 + 1;
      const pos = new Float32Array(W * H * 3), nrm = new Float32Array(W * H * 3), cc = new Float32Array(W * H * 4);
      for (let l = l0; l <= l1; l++) for (let k = k0; k <= k1; k++) {
        const v = (l - l0) * W + (k - k0), g = l * N + k;
        pos[v * 3] = xs[k]; pos[v * 3 + 1] = h[g]; pos[v * 3 + 2] = xs[l];
        this.normal(k, l, nrm, v * 3);
        cc.set(col.subarray(g * 4, g * 4 + 4), v * 4);
      }
      const idx = new Uint32Array((W - 1) * (H - 1) * 6);
      let t = 0;
      for (let l = l0; l < l1; l++) for (let k = k0; k < k1; k++) {
        const a = (l - l0) * W + (k - k0), b = a + 1, c = a + W + 1, d = a + W;
        const ga = l * N + k;
        // the same diagonal groundY uses; front faces up (see terrain.ts)
        if (Math.abs(h[ga] - h[ga + N + 1]) <= Math.abs(h[ga + 1] - h[ga + N])) {
          idx[t++] = a; idx[t++] = b; idx[t++] = c;
          idx[t++] = a; idx[t++] = c; idx[t++] = d;
        } else {
          idx[t++] = a; idx[t++] = b; idx[t++] = d;
          idx[t++] = b; idx[t++] = c; idx[t++] = d;
        }
      }
      fixWinding(pos, idx);
      const vd = new VertexData();
      vd.positions = pos; vd.normals = nrm; vd.colors = cc; vd.indices = idx;
      const mesh = new Mesh(`bvGround${ci}_${cj}`, this.scene);
      vd.applyToMesh(mesh, false);
      mesh.material = this.groundMat;
      mesh.isPickable = false;
      mesh.freezeWorldMatrix();
      this.meshes.push(mesh);
    }
  }

  /** Water quads over every ground quad with a water corner, at that water body's level (runs of open water merged). */
  private buildWater(): void {
    const N = this.N, Q = N - 1, n = this.n, xs = this.xs, level = this.level;
    const lv = (k: number, l: number) => level[Math.min(n - 1, Math.max(0, l - 1)) * n + Math.min(n - 1, Math.max(0, k - 1))];
    const step = Math.ceil(Q / CHUNKS);
    for (let cj = 0; cj < CHUNKS; cj++) for (let ci = 0; ci < CHUNKS; ci++) {
      const k0 = ci * step, k1 = Math.min(Q, k0 + step), l0 = cj * step, l1 = Math.min(Q, l0 + step);
      const pos: number[] = [], idx: number[] = [];
      const quad = (xa: number, xb: number, ya: number, yb: number, L: number) => {
        const v = pos.length / 3;
        pos.push(xa, L, ya, xb, L, ya, xb, L, yb, xa, L, yb);
        idx.push(v, v + 1, v + 2, v, v + 2, v + 3);
      };
      for (let l = l0; l < l1; l++) {
        let k = k0;
        while (k < k1) {
          const c = [lv(k, l), lv(k + 1, l), lv(k + 1, l + 1), lv(k, l + 1)];
          let L = NaN, all = true;
          for (const x of c) { if (Number.isNaN(x)) all = false; else if (Number.isNaN(L) || x > L) L = x; }
          if (Number.isNaN(L)) { k++; continue; }
          let e = k + 1;
          if (all && c.every((x) => x === L)) {
            while (e < k1 && lv(e + 1, l) === L && lv(e + 1, l + 1) === L) e++;
          }
          quad(xs[k], xs[e], xs[l], xs[l + 1], L);
          k = e;
        }
      }
      if (!idx.length) continue;
      const vd = new VertexData();
      vd.positions = pos; vd.indices = idx;
      const nrm: number[] = [];
      for (let i = 0; i < pos.length / 3; i++) nrm.push(0, 1, 0);
      vd.normals = nrm;
      const mesh = new Mesh(`bvWater${ci}_${cj}`, this.scene);
      vd.applyToMesh(mesh, false);
      mesh.material = this.waterMat;
      mesh.isPickable = false;
      mesh.freezeWorldMatrix();
      this.meshes.push(mesh);
    }
  }

  /**
   * Past the map's edge: Lake Washington's water as a big frame around the
   * map, and the land carrying on (from the edge's heights and colours, out
   * to the horizon) on top of it.
   */
  private buildBeyond(col: Float32Array): void {
    const N = this.N, S = this.xs[N - 1], h = this.h;
    // the water frame
    {
      const F = HORIZON, L = LW_LEVEL;
      const pos: number[] = [], idx: number[] = [], nrm: number[] = [];
      const quad = (xa: number, ya: number, xb: number, yb: number) => {
        const v = pos.length / 3;
        pos.push(xa, L, ya, xb, L, ya, xb, L, yb, xa, L, yb);
        nrm.push(0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0);
        idx.push(v, v + 1, v + 2, v, v + 2, v + 3);
      };
      quad(-F, -F, S + F, 0);
      quad(-F, S, S + F, S + F);
      quad(-F, 0, 0, S);
      quad(S, 0, S + F, S);
      const vd = new VertexData();
      vd.positions = pos; vd.indices = idx; vd.normals = nrm;
      const mesh = new Mesh('bvWaterBeyond', this.scene);
      vd.applyToMesh(mesh, false);
      mesh.material = this.waterMat;
      mesh.isPickable = false;
      mesh.freezeWorldMatrix();
      this.meshes.push(mesh);
    }
    // the land: the map's edge loop, a ring just outside, a ring at the horizon
    const loop: number[] = [];
    for (let k = 0; k < N - 1; k++) loop.push(k); // south edge, west to east
    for (let l = 0; l < N - 1; l++) loop.push(l * N + N - 1); // east edge
    for (let k = N - 1; k > 0; k--) loop.push((N - 1) * N + k); // north edge
    for (let l = N - 1; l > 0; l--) loop.push(l * N); // west edge
    const M = loop.length;
    // rings: the edge itself, then ever smoother copies of it farther out (the land's colour and height averaged along the edge)
    const RINGS: [number, number][] = [[0, 0], [300, 6], [2000, 40], [HORIZON, 300]];
    const R = RINGS.length;
    const pos = new Float32Array(M * R * 3), cc = new Float32Array(M * R * 4), nrm = new Float32Array(M * R * 3);
    // prefix sums of land colour and height along the loop (water vertices don't count)
    const ps = new Float64Array((3 * M + 1) * 5);
    for (let t = 0; t < 3 * M; t++) {
      const g = loop[t % M], land = h[g] >= LW_LEVEL ? 1 : 0;
      for (let q = 0; q < 5; q++) ps[(t + 1) * 5 + q] = ps[t * 5 + q];
      ps[(t + 1) * 5] += land;
      ps[(t + 1) * 5 + 1] += land * h[g];
      for (let q = 0; q < 3; q++) ps[(t + 1) * 5 + 2 + q] += land * col[g * 4 + q];
    }
    /** Mean of quantity q over the land vertices within wdt of loop vertex i (NaN: all water). */
    const avg = (i: number, wdt: number, q: number): number => {
      const a = i + M - wdt, b = i + M + wdt + 1;
      const cnt = ps[b * 5] - ps[a * 5];
      return cnt > 0 ? (ps[b * 5 + q] - ps[a * 5 + q]) / cnt : NaN;
    };
    // where the edge is Lake Washington (a majority over a few vertices, so no thin slivers)
    const wetEdge = new Uint8Array(M);
    for (let i = 0; i < M; i++) {
      let wetN = 0;
      for (let k = -3; k <= 3; k++) if (h[loop[(i + k + M) % M]] < LW_LEVEL) wetN++;
      wetEdge[i] = wetN >= 4 ? 1 : 0;
    }
    for (let r = 0; r < R; r++) {
      const [d, wdt] = RINGS[r];
      for (let i = 0; i < M; i++) {
        const g = loop[i], k = g % N, l = (g / N) | 0;
        const x = this.xs[k], y = this.xs[l];
        // outward: perpendicular to the edge (diagonal at the corners)
        let ox = x <= 0 ? -1 : x >= S ? 1 : 0, oy = y <= 0 ? -1 : y >= S ? 1 : 0;
        const ol = Math.hypot(ox, oy) || 1;
        ox /= ol; oy /= ol;
        // Lake Washington carries on straight out from where it meets the edge (as it really does, west, north and south)
        // (narrowing to nothing at the horizon)
        const wet = wetEdge[i] === 1 && r < R - 1;
        let hy = h[g], c0 = col[g * 4], c1 = col[g * 4 + 1], c2 = col[g * 4 + 2];
        if (r > 0) {
          const hh = avg(i, wdt, 1);
          if (wet) hy = LW_LEVEL - 3;
          else hy = Number.isNaN(hh) ? LW_LEVEL - 3 : Math.max(LW_LEVEL + SHORE + 0.5, hh * (r === R - 1 ? 0.5 : 1));
          const a = avg(i, wdt, 2);
          if (!Number.isNaN(a)) { c0 = a; c1 = avg(i, wdt, 3); c2 = avg(i, wdt, 4); }
        }
        const v = r * M + i;
        pos[v * 3] = x + ox * d; pos[v * 3 + 1] = hy; pos[v * 3 + 2] = y + oy * d;
        nrm[v * 3 + 1] = 1;
        const shade = 1 - 0.03 * r;
        cc[v * 4] = c0 * shade; cc[v * 4 + 1] = c1 * shade; cc[v * 4 + 2] = c2 * shade; cc[v * 4 + 3] = 1;
      }
    }
    const idx: number[] = [];
    for (let r = 0; r < R - 1; r++) for (let i = 0; i < M; i++) {
      const a = r * M + i, b = r * M + ((i + 1) % M), c = (r + 1) * M + ((i + 1) % M), d = (r + 1) * M + i;
      idx.push(a, b, c, a, c, d);
    }
    const ia = Uint32Array.from(idx);
    fixWinding(pos, ia);
    const vd = new VertexData();
    vd.positions = pos; vd.colors = cc; vd.indices = ia; vd.normals = nrm;
    const mesh = new Mesh('bvGroundBeyond', this.scene);
    vd.applyToMesh(mesh, false);
    mesh.material = this.groundMat;
    mesh.isPickable = false;
    mesh.freezeWorldMatrix();
    this.meshes.push(mesh);
  }

  /** Height of the drawn ground at (x, y) (the exact triangle of the mesh; the edge's height beyond it). */
  groundY(x: number, y: number): number {
    const N = this.N, xs = this.xs, h = this.h, T = this.tile;
    const seg = (v: number): [number, number] => {
      let k = Math.floor((v + T / 2) / T);
      if (k < 0) k = 0; else if (k > N - 2) k = N - 2;
      const u = (v - xs[k]) / (xs[k + 1] - xs[k]);
      return [k, u < 0 ? 0 : u > 1 ? 1 : u];
    };
    const [i, u] = seg(x), [j, v] = seg(y);
    const a = h[j * N + i], b = h[j * N + i + 1], c = h[(j + 1) * N + i + 1], d = h[(j + 1) * N + i];
    if (Math.abs(a - c) <= Math.abs(b - d)) return u >= v ? a + (b - a) * u + (c - b) * v : a + (c - d) * u + (d - a) * v;
    return u + v <= 1 ? a + (b - a) * u + (d - a) * v : c + (d - c) * (1 - u) + (b - c) * (1 - v);
  }

  /** The water surface at (x, y) if it's on a water tile, else NaN. */
  waterAt(x: number, y: number): number {
    const n = this.n, i = Math.floor(x / this.tile), j = Math.floor(y / this.tile);
    if (i < 0 || j < 0 || i >= n || j >= n) return NaN;
    return this.level[j * n + i];
  }

  /** Ground and water meshes (for the glow layer's exclusions). */
  get all(): Mesh[] { return this.meshes; }

  dispose(): void {
    for (const m of this.meshes) m.dispose();
    this.meshes.length = 0;
    this.groundMat.dispose();
    this.waterMat.dispose();
  }
}

/** Front faces point up (Babylon's convention; see terrain.ts). */
function fixWinding(pos: Float32Array, idx: Uint32Array): void {
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t], b = idx[t + 1], c = idx[t + 2];
    const area = (pos[b * 3] - pos[a * 3]) * (pos[c * 3 + 2] - pos[a * 3 + 2]) - (pos[b * 3 + 2] - pos[a * 3 + 2]) * (pos[c * 3] - pos[a * 3]);
    if (area < 0) { idx[t + 1] = c; idx[t + 2] = b; }
  }
}
