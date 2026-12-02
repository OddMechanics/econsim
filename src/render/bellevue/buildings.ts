// All ~60,000 real buildings of the Bellevue map as extruded boxes on their
// real (oriented) footprints, merged into one mesh per map chunk. Houses get
// a low hipped roof; everything else a flat one. Heights: the map's levels
// where known, a few well-known downtown towers by name (OpenStreetMap often
// tags only their podium), otherwise a default by type. The shader
// (shaders.ts) draws window bands and, at night, lit windows: how many
// depends on each building's light value (a vertex colour's alpha), which for
// the simulated buildings comes from the sim (occupied homes and offices
// lit, empty ones dark) and is refreshed every few seconds.

import { Color3, Mesh, type PickingInfo, Scene, ShaderMaterial, VertexData } from '@babylonjs/core';
import type { BellevueMap, RealBuilding, RealType } from '../../sim/bellevue/map';
import type { BellevueGround } from './ground';
import { buildingMaterial, HideMask, setLight, type SceneLight } from './shaders';

const FLOOR = 3.5;
/** The tower on a wide podium (m along / across the footprint's angle). */
export const TOWER_TOP = { w: 40, d: 34 };
const CHUNKS = 8;
/** Downtown's core (taller defaults for buildings whose height isn't known). */
const CORE = { x: 2900, y: 9450, r: 750 };

/** Downtown towers whose full height OpenStreetMap misses (floors; a podium's floors when the tower stands on a wider base). */
const TOWERS: Record<string, { floors: number; podium?: number }> = {
  'Bellevue Towers': { floors: 43, podium: 5 },
  'Lincoln Square': { floors: 41, podium: 3 },
  'Lincoln Square South': { floors: 42, podium: 3 },
  'Bellevue Place': { floors: 24, podium: 6 },
  'Avalon Towers Bellevue': { floors: 17, podium: 2 },
  'Key Center': { floors: 27 },
  'Washington Square Tower 1': { floors: 26 },
  'Washington Square Tower 2': { floors: 26 },
  'Soma Towers': { floors: 25 },
  'Ashton': { floors: 21 },
  'Bravern 2': { floors: 20 },
  'The Artise': { floors: 18 },
  'Four106': { floors: 18 },
};

type RGB = [number, number, number];
const pal = (...s: string[]): RGB[] => s.map((h) => { const c = Color3.FromHexString(h); return [c.r, c.g, c.b] as RGB; });
const COLORS: Record<RealType, RGB[]> = {
  house: pal('#e6dfd2', '#dbd6ca', '#ebe5d9', '#d3d5d1', '#ded5c6', '#cdc7ba', '#e2d8c9'),
  flats: pal('#ddd7cd', '#d3cec5', '#e2dbcf', '#cac8c3', '#d9d0c2'),
  office: pal('#cbd2d8', '#bfc8d0', '#d5d9dc', '#b3bdc7', '#c6ccd0'),
  retail: pal('#e1d9c9', '#d8d0c1', '#ddd6cb'),
  industry: pal('#c6c4be', '#bbbab5', '#c9c6bd'),
  civic: pal('#dacfbb', '#d1c5b0'),
  school: pal('#d9ccb6', '#cfc2ac'),
  hospital: pal('#e8e8e4'),
  hotel: pal('#d8d2c8', '#cfd3d6'),
  garage: pal('#bfbdb8'),
  other: pal('#d4d0c8', '#cbc8c1', '#d9d3c8'),
  church: pal('#e4ded2'),
  shed: pal('#c4bdab', '#bdb8aa'),
};
/** Share of windows lit at night (before the hour's factor), for buildings the sim doesn't run. */
const LIT: Partial<Record<RealType, number>> = { house: 0.5, flats: 0.5, office: 0.3, hotel: 0.6, hospital: 0.75, retail: 0.25, civic: 0.2, school: 0.1 };
const STATION_COL: RGB = pal('#8fb3b8')[0];

function hash(i: number, s: number): number {
  let h = (i * 374761393 + s * 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** Window style for the shader: 0 none, 1 office bands, 2 flats, 3 house (pitched roof). */
function styleOf(t: RealType, floors: number): number {
  switch (t) {
    case 'house': return 3;
    case 'flats': case 'hotel': return 2;
    case 'office': case 'retail': case 'civic': case 'school': case 'hospital': return 1;
    case 'other': return floors >= 3 ? 1 : 0;
    default: return 0;
  }
}

/** Floors and wall height (m) of a real building. */
export function heightOf(rb: RealBuilding): { floors: number; h: number; podium?: number } {
  const tower = rb.name ? TOWERS[rb.name] : undefined;
  if (tower) return { floors: tower.floors, h: tower.floors * FLOOR, podium: tower.podium };
  const core = Math.hypot(rb.x - CORE.x, rb.y - CORE.y) < CORE.r;
  let f = rb.levels;
  if (!f) {
    switch (rb.type) {
      case 'house': f = hash(rb.i, 3) < 0.3 ? 1 : 2; break;
      case 'flats': f = core ? 8 : 4; break;
      case 'office': f = core ? (rb.area > 1500 ? 12 : 6) : rb.area > 4000 ? 4 : 3; break;
      case 'retail': f = rb.area > 20000 ? 2 : 1; break;
      case 'hospital': f = 6; break;
      case 'hotel': f = core ? 12 : 5; break;
      case 'garage': f = 4; break;
      case 'civic': case 'school': f = 2; break;
      case 'other': f = core ? 5 : 2; break;
      default: f = 1;
    }
  }
  let h = f * FLOOR;
  if (rb.type === 'house') h = f * 3 + 0.4;
  else if (f === 1 && (rb.type === 'retail' || rb.type === 'other')) h = 5;
  else if (f === 1 && rb.type === 'industry') h = 8;
  else if (f === 1 && rb.type === 'church') h = 10;
  else if (f === 1 && rb.type === 'shed') h = 3;
  return { floors: f, h };
}

class GBuf {
  pos = new Float32Array(3 * 4096);
  col = new Float32Array(4 * 4096);
  info = new Float32Array(4 * 4096);
  rid = new Float32Array(4096);
  /** The real building being added (its vertices' `rid`; -1 = never hidden). */
  cur = -1;
  idx = new Uint32Array(3 * 8192);
  nv = 0;
  ni = 0;
  /** Per building: real index, first vertex, end vertex, first triangle. */
  recs: number[] = [];

  v(x: number, y: number, z: number, c: RGB, lit: number, base: number, style: number, cx: number, cy: number): number {
    if (this.nv * 3 + 3 > this.pos.length) {
      const grow = (a: Float32Array) => { const b = new Float32Array(a.length * 2); b.set(a); return b; };
      this.pos = grow(this.pos); this.col = grow(this.col); this.info = grow(this.info); this.rid = grow(this.rid);
    }
    const k = this.nv++;
    this.pos[k * 3] = x; this.pos[k * 3 + 1] = y; this.pos[k * 3 + 2] = z;
    this.col[k * 4] = c[0]; this.col[k * 4 + 1] = c[1]; this.col[k * 4 + 2] = c[2]; this.col[k * 4 + 3] = lit;
    this.rid[k] = this.cur;
    this.info[k * 4] = base; this.info[k * 4 + 1] = style; this.info[k * 4 + 2] = cx; this.info[k * 4 + 3] = cy;
    return k;
  }

  t(a: number, b: number, c: number): void {
    if (this.ni + 3 > this.idx.length) { const n = new Uint32Array(this.idx.length * 2); n.set(this.idx); this.idx = n; }
    this.idx[this.ni++] = a; this.idx[this.ni++] = b; this.idx[this.ni++] = c;
  }

  q(a: number, b: number, c: number, d: number): void { this.t(a, b, c); this.t(a, c, d); }
}

interface Chunk { mesh: Mesh; col: Float32Array; recs: Int32Array; dirty: boolean }

export class BellevueBuildings {
  readonly mat: ShaderMaterial;
  private readonly chunks: Chunk[] = [];
  /** Real building index -> [chunk, first vertex, end vertex]. */
  private readonly where = new Map<number, [number, number, number]>();
  private readonly lit = new Map<number, number>();

  /** Real buildings drawn in detail by the classic renderer right now (their boxes collapse). */
  readonly hidden: HideMask;

  constructor(private readonly scene: Scene, private readonly m: BellevueMap, private readonly ground: BellevueGround) {
    this.mat = buildingMaterial(scene);
    this.hidden = new HideMask(scene, m.buildings.length);
    this.hidden.bind(this.mat);
    this.build();
  }

  private build(): void {
    const m = this.m, S = m.size, csz = S / CHUNKS;
    const bufs: GBuf[] = Array.from({ length: CHUNKS * CHUNKS }, () => new GBuf());
    const chunkOf = (x: number, y: number) => Math.min(CHUNKS - 1, Math.max(0, Math.floor(y / csz))) * CHUNKS + Math.min(CHUNKS - 1, Math.max(0, Math.floor(x / csz)));
    for (const rb of m.buildings) {
      if (rb.w < 1 || rb.d < 1) continue;
      const b = bufs[chunkOf(rb.x, rb.y)];
      const { floors, h: h0, podium } = heightOf(rb);
      // a few centimetres apart, so neighbours whose footprints overlap never share a roof plane (no flicker)
      const h = h0 + hash(rb.i, 7) * 0.35;
      const list = COLORS[rb.type] ?? COLORS.other;
      const c0 = list[Math.floor(hash(rb.i, 1) * list.length)];
      const j = 0.94 + 0.1 * hash(rb.i, 2);
      const c: RGB = [c0[0] * j, c0[1] * j, c0[2] * j];
      const style = styleOf(rb.type, floors);
      const lit = LIT[rb.type] ?? 0.15;
      const v0 = b.nv;
      b.cur = rb.i;
      b.recs.push(rb.i, v0, 0, b.ni / 3);
      if (podium !== undefined && Math.max(rb.w, rb.d) > 50) {
        // (the podium stays when the tower is drawn in detail: see detail.ts)
        b.cur = -1;
        this.box(b, rb.x, rb.y, rb.angle, rb.w, rb.d, podium * FLOOR, c, lit, style, false);
        b.cur = rb.i;
        this.box(b, rb.x, rb.y, rb.angle, Math.min(rb.w, TOWER_TOP.w), Math.min(rb.d, TOWER_TOP.d), h, c, lit, style, false);
      } else this.box(b, rb.x, rb.y, rb.angle, rb.w, rb.d, h, c, lit, style, rb.type === 'house');
      b.recs[b.recs.length - 2] = b.nv;
      this.where.set(rb.i, [chunkOf(rb.x, rb.y), v0, b.nv]);
    }
    // light rail stations: a platform with a canopy
    for (const st of m.stations) {
      if (!st.light) continue;
      const a = this.railAngle(st.x, st.y);
      const b = bufs[chunkOf(st.x, st.y)];
      b.cur = -1;
      b.recs.push(-1, b.nv, 0, b.ni / 3);
      this.box(b, st.x, st.y, a, 70, 9, 3.5, STATION_COL, 0.6, 0, false);
      b.recs[b.recs.length - 2] = b.nv;
    }
    bufs.forEach((b, k) => {
      if (!b.ni) return;
      const mesh = new Mesh(`bvBuildings${k}`, this.scene);
      const vd = new VertexData();
      vd.positions = b.pos.slice(0, b.nv * 3);
      vd.indices = b.idx.slice(0, b.ni);
      vd.applyToMesh(mesh, false);
      const col = b.col.slice(0, b.nv * 4);
      mesh.setVerticesData('color', col, true, 4);
      mesh.setVerticesData('info', b.info.slice(0, b.nv * 4), false, 4);
      mesh.setVerticesData('rid', b.rid.slice(0, b.nv), false, 1);
      mesh.material = this.mat;
      mesh.isPickable = true;
      mesh.metadata = { kind: 'bvBuildings', chunk: this.chunks.length };
      mesh.freezeWorldMatrix();
      const ci = this.chunks.length;
      this.chunks.push({ mesh, col, recs: Int32Array.from(b.recs), dirty: false });
      // where[] was keyed by grid chunk: remap to the list index
      for (let r = 0; r < b.recs.length; r += 4) { const w = this.where.get(b.recs[r]); if (w && w[0] === k) w[0] = ci; }
    });
  }

  private railAngle(x: number, y: number): number {
    let best = Infinity, ang = 0;
    for (const line of this.m.rail) {
      for (let i = 0; i + 3 < line.length; i += 2) {
        const ax = line[i], ay = line[i + 1], bx = line[i + 2], by = line[i + 3];
        const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy;
        if (L2 < 0.01) continue;
        const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / L2));
        const d = Math.hypot(x - ax - dx * t, y - ay - dy * t);
        if (d < best) { best = d; ang = Math.atan2(dy, dx); }
      }
    }
    return ang;
  }

  /** An oriented box (w along `angle`, d across it) standing on the drawn ground; houses get a hipped roof. */
  private box(b: GBuf, x: number, y: number, angle: number, w: number, d: number, h: number, c: RGB, lit: number, style: number, hip: boolean): void {
    const ca = Math.cos(angle), sa = Math.sin(angle);
    const hw = w / 2, hd = d / 2;
    const cx = [hw, -hw, -hw, hw], cy = [hd, hd, -hd, -hd];
    const px: number[] = [], py: number[] = [];
    let lo = Infinity, hi = -Infinity;
    for (let k = 0; k < 4; k++) {
      const X = x + cx[k] * ca - cy[k] * sa, Y = y + cx[k] * sa + cy[k] * ca;
      px.push(X); py.push(Y);
      const g = this.ground.groundY(X, Y);
      if (g < lo) lo = g;
      if (g > hi) hi = g;
    }
    const base = lo - 0.6, top = hi + h;
    const bot: number[] = [], up: number[] = [];
    for (let k = 0; k < 4; k++) {
      bot.push(b.v(px[k], base, py[k], c, lit, base, style, x, y));
      up.push(b.v(px[k], top, py[k], c, lit, base, style, x, y));
    }
    for (let k = 0; k < 4; k++) b.q(bot[k], bot[(k + 1) % 4], up[(k + 1) % 4], up[k]);
    if (!hip) { b.q(up[0], up[1], up[2], up[3]); return; }
    // hipped roof: a ridge along the longer side
    const rh = Math.max(1.2, Math.min(3.5, Math.min(w, d) * 0.28));
    const alongW = w >= d;
    const half = Math.max(0, (Math.abs(w - d)) / 2);
    const rx = alongW ? ca : -sa, ry = alongW ? sa : ca;
    const r0 = b.v(x + rx * half, top + rh, y + ry * half, c, lit, base, style, x, y);
    const r1 = b.v(x - rx * half, top + rh, y - ry * half, c, lit, base, style, x, y);
    // corners 0 (+w,+d), 1 (-w,+d), 2 (-w,-d), 3 (+w,-d); r0 on the +w (or +d) side
    if (alongW) {
      b.q(up[0], up[1], r1, r0); // +d side
      b.q(up[2], up[3], r0, r1); // -d side
      b.t(up[3], up[0], r0); // +w end
      b.t(up[1], up[2], r1); // -w end
    } else {
      // ridge along d: r0 toward +d, r1 toward -d
      b.q(up[3], up[0], r0, r1); // +w side
      b.q(up[1], up[2], r1, r0); // -w side
      b.t(up[0], up[1], r0); // +d end
      b.t(up[2], up[3], r1); // -d end
    }
  }

  /** Set the night-light value (0..1) of real buildings (written to the GPU on `flush`). */
  setLit(real: number, v: number): void {
    if (this.lit.get(real) === v) return;
    this.lit.set(real, v);
    const w = this.where.get(real);
    if (!w) return;
    const ch = this.chunks[w[0]];
    for (let k = w[1]; k < w[2]; k++) ch.col[k * 4 + 3] = v;
    ch.dirty = true;
  }

  flush(): void {
    this.hidden.flush();
    for (const ch of this.chunks) {
      if (!ch.dirty) continue;
      ch.dirty = false;
      ch.mesh.updateVerticesData('color', ch.col);
    }
  }

  /** The real building a pick hit (-1 none). */
  pickedReal(pick: PickingInfo): number {
    const md = pick.pickedMesh?.metadata as { kind?: string; chunk?: number } | null;
    if (!md || md.kind !== 'bvBuildings' || md.chunk === undefined) return -1;
    const recs = this.chunks[md.chunk].recs, f = pick.faceId;
    // records are in triangle order: the last one starting at or before f
    let lo = 0, hi = recs.length / 4 - 1, ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (recs[mid * 4 + 3] <= f) { ans = mid; lo = mid + 1; } else hi = mid - 1;
    }
    return ans < 0 ? -1 : recs[ans * 4];
  }

  update(l: SceneLight, resLit: number, offLit: number): void {
    setLight(this.mat, l);
    this.mat.setFloat('uResLit', resLit);
    this.mat.setFloat('uOffLit', offLit);
  }

  get meshes(): Mesh[] { return this.chunks.map((c) => c.mesh); }

  dispose(): void {
    for (const c of this.chunks) c.mesh.dispose();
    this.chunks.length = 0;
    this.mat.dispose();
    this.hidden.dispose();
  }
}
