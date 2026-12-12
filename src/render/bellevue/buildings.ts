// All ~60,000 real buildings of the Bellevue map, merged into one mesh per
// map chunk, looking like the made-up world's far buildings (buildingFar.ts):
// facades by type (timber and brick houses under dark pitched roofs, blocks
// of flats with punched windows or balconies, glass curtain-wall offices and
// towers with a lit crown, shop fronts under a sign band, halls, parking
// decks), grey flat roofs with parapets and rooftop units. The shader
// (shaders.ts) draws the facades procedurally at the classic scale (one
// cell = one bay x one floor) and, at night, lit windows: how many depends
// on each building's light value (a vertex colour's alpha), which for the
// simulated buildings comes from the sim (occupied homes and offices lit,
// empty ones dark) and is refreshed every few seconds.
//
// Heights: the map's levels where known, a few well-known downtown towers by
// name (OpenStreetMap often tags only their podium), otherwise a default by
// type; floors are the classic 3.2 m, so a building drawn in detail near the
// camera (detail.ts) is as tall as its box.

import { Mesh, type PickingInfo, Scene, ShaderMaterial, VertexData, type Color3 } from '@babylonjs/core';
import type { BellevueMap, RealBuilding, RealType } from '../../sim/bellevue/map';
import { FLOOR_H } from '../../sim/layout';
import { P, hx } from '../buildingGeo';
import { aptLook, officeLook } from '../midrise';
import type { BellevueGround } from './ground';
import { BuildingStates, buildingMaterial, HideMask, setLight, type SceneLight } from './shaders';

const FLOOR = FLOOR_H;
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
const rgb = (h: string): RGB => { const c = hx(h); return [c.r, c.g, c.b]; };
const c3 = (c: Color3): RGB => [c.r, c.g, c.b];
const pal = (...s: string[]): RGB[] => s.map(rgb);

/** Facade styles and ground-floor looks (see the building shader). */
const ST = { PLAIN: 0, RES: 1, OFF: 2, IND: 3, GLASS: 4, GLASSV: 5, BALC: 6, GARAGE: 7, CROWN: 16 } as const;
const LOW = { SAME: 0, DARK: 1, LOBBY: 2, SHOP: 3, STONE: 4 } as const;

const SIDING = pal('#f2f0ea', '#e8e4dc', '#cfd6d8', '#3a3d42', '#d9cfbd', '#8e9aa0', '#c9d4c0', '#e6ded4', '#b9b4aa', '#f1e7d3');
const RENDERS = pal('#f2f0ea', '#e8e2d4', '#dfe4e2', '#efe6d2', '#e6ded4', '#d9dcdc');
const HOUSE_ROOFS = pal('#3a3d42', '#5d6770', '#47535c', '#6e5a48', '#4a4f55', '#2a2c30', '#5d4c3e', '#6f767c');
const BRICKS = P.bricks.map(c3);
const STORE_WALLS = pal('#e8e4dc', '#3a3d42', '#d9dcdc', '#c8c1b4', '#f2f0ea', '#5d6670');
const CIVIC_WALLS = pal('#e6dfcf', '#d9cfbb', '#ece6da', '#c8c1b4');
const TOWER_SLABS = pal('#f2f0ea', '#e8e4dc', '#ecebe6', '#d9dcdc', '#cfcac0');
const IND_WALLS = P.indWalls.map(c3);
const IND_ROOFS = P.indRoofs.map(c3);
const STRUCT = P.struct.map(c3);
const UNIT_COLS = pal('#9a9c9e', '#8d8f92', '#a9abad', '#b8babb', '#7d7f82');
const FLAT_ROOFS = pal('#8d8f92', '#9a9c9e', '#7d7f82', '#a3a5a6', '#b5b6b4');
/** Share of windows lit at night (before the hour's factor), for buildings the sim doesn't run. */
const LIT: Partial<Record<RealType, number>> = { house: 0.5, flats: 0.5, office: 0.4, hotel: 0.6, hospital: 0.75, retail: 0.35, civic: 0.25, school: 0.12, garage: 0.6, other: 0.25, industry: 0.2 };
const STATION_COL: RGB = rgb('#8fb3b8');

function hash(i: number, s: number): number {
  let h = (i * 374761393 + s * 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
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
  if (f === 1 && (rb.type === 'retail' || rb.type === 'other')) h = 5;
  else if (f === 1 && rb.type === 'industry') h = 8;
  else if (f === 1 && rb.type === 'church') h = 10;
  else if (f === 1 && rb.type === 'shed') h = 3;
  return { floors: f, h };
}

type RoofKind = 'flat' | 'gable' | 'hip';
interface Look {
  wall: RGB; roof: RGB; style: number; low: number; bay: number;
  /** Floor height (m) and how many rows of windows; a plain parapet above them. */
  fh: number; rows: number; parapet: number;
  roofKind: RoofKind; units: boolean; pent: boolean;
}

/** How a real building looks from afar (the made-up world's far look for its kind). */
function lookOf(rb: RealBuilding, floors: number, h: number): Look {
  const r = (k: number) => hash(rb.i, 40 + k);
  const pick = <T>(a: T[], k: number): T => a[Math.floor(r(k) * a.length) % a.length];
  const seed = Math.floor(hash(rb.i, 5) * 1e9);
  const base: Look = { wall: [0.85, 0.83, 0.8], roof: pick(FLAT_ROOFS, 9), style: ST.RES, low: LOW.SAME, bay: 3, fh: FLOOR, rows: floors, parapet: 0.8, roofKind: 'flat', units: true, pent: false };
  switch (rb.type) {
    case 'house': {
      if (r(0) < 0.18) return { ...base, wall: pick(RENDERS, 1), roof: rgb('#3a3d42'), bay: 2.9, parapet: 0.25, units: false };
      const roofKind: RoofKind = r(2) < 0.5 ? 'hip' : 'gable';
      return { ...base, wall: r(3) < 0.22 ? pick(BRICKS, 1) : pick(SIDING, 1), roof: pick(HOUSE_ROOFS, 4), bay: 2.9, parapet: 0, roofKind, units: false };
    }
    case 'flats': case 'hotel': {
      if (floors >= 12) {
        return { ...base, wall: pick(TOWER_SLABS, 1), style: ST.BALC | (r(3) < 0.7 ? ST.CROWN : 0), low: LOW.STONE, bay: 1.6, parapet: 1.2, pent: true };
      }
      const a = aptLook(seed);
      const balc = a.style === 'balcony';
      return { ...base, wall: balc ? rgb('#f2f0ea') : c3(a.wall), style: balc ? ST.BALC : ST.RES, low: LOW.DARK, bay: balc ? 1.6 : 1.7 };
    }
    case 'office': {
      const o = officeLook(seed);
      const tall = floors >= 8;
      return { ...base, wall: c3(o.tint), style: ST.GLASS | (tall && r(3) < 0.6 ? ST.CROWN : 0), low: LOW.LOBBY, bay: 1.5, roof: rgb('#7d7f82'), parapet: tall ? 1.2 : 1.0, pent: tall };
    }
    case 'retail': {
      const fh = floors === 1 ? Math.max(3.6, h - 1.0) : FLOOR;
      return { ...base, wall: r(1) < 0.33 ? pick(BRICKS, 2) : pick(STORE_WALLS, 2), style: floors > 1 ? ST.OFF : ST.RES, low: LOW.SHOP, bay: 3.0, fh, parapet: floors === 1 ? Math.max(0.5, h - fh) : 0.8 };
    }
    case 'industry': {
      const fh = floors === 1 ? Math.max(4, h - 0.6) : 4.2;
      return { ...base, wall: pick(IND_WALLS, 1), roof: pick(IND_ROOFS, 2), style: ST.IND, bay: 2.6, fh, parapet: 0.6 };
    }
    case 'garage': return { ...base, wall: rgb('#b9b6ae'), roof: rgb('#a6a39c'), style: ST.GARAGE, bay: 7.5, fh: 3.0, parapet: 1.1, units: false };
    case 'civic': case 'school':
      return { ...base, wall: r(1) < 0.4 ? pick(BRICKS, 2) : pick(CIVIC_WALLS, 2), roof: rgb('#8c8a85'), bay: 2.6, fh: 3.6, parapet: 0.9 };
    case 'church':
      return { ...base, wall: r(1) < 0.4 ? pick(BRICKS, 2) : pick(pal('#f2f0ea', '#e6dfcf'), 2), roof: pick(pal('#3a3d42', '#5d6770', '#47535c'), 3), bay: 3.4, fh: Math.max(3.2, h - 0.5), rows: 1, parapet: 0, roofKind: 'gable', units: false };
    case 'hospital': return { ...base, wall: rgb('#eef0f0'), style: ST.OFF, low: LOW.LOBBY, bay: 1.6, parapet: 0.9, pent: floors >= 6 };
    case 'other': {
      if (floors >= 3) return { ...base, wall: pick(STRUCT, 1), style: ST.OFF, low: LOW.LOBBY, bay: 2.2 };
      const fh = floors === 1 ? Math.max(3.6, h - 0.8) : FLOOR;
      return { ...base, wall: pick(P.plaster.map(c3), 1), style: ST.RES, bay: 3.0, fh, parapet: floors === 1 ? Math.max(0.4, h - fh) : 0.8 };
    }
    case 'shed':
      return { ...base, wall: pick(pal('#8a6440', '#b9bec2', '#9aa3a8', '#c4b79c', '#6f767c'), 1), roof: pick(IND_ROOFS, 2), style: ST.PLAIN, fh: h, rows: 1, parapet: 0, roofKind: r(2) < 0.5 ? 'gable' : 'flat', units: false };
    default: return { ...base, wall: pick(IND_WALLS, 1), style: ST.IND, bay: 3, fh: Math.max(3.2, h - 0.6), rows: 1, parapet: 0.6 };
  }
}

class GBuf {
  pos = new Float32Array(3 * 4096);
  col = new Float32Array(4 * 4096);
  info = new Float32Array(4 * 4096);
  look = new Float32Array(4 * 4096);
  rid = new Float32Array(4096);
  idx = new Uint32Array(3 * 8192);
  nv = 0;
  ni = 0;
  /** Per building: real index, first vertex, end vertex, first triangle. */
  recs: number[] = [];
  // the building being added: its real index (vertices' `rid`; -1 = never hidden), night light, where its
  // floors count from, its centre, bay, floor height, window top, ground-floor look
  cur = -1; lit = 0; base = 0; cx = 0; cz = 0; bay = 3; fh = FLOOR; top = 0; low = 0;

  v(x: number, y: number, z: number, c: RGB, style: number): number {
    if (this.nv * 3 + 3 > this.pos.length) {
      const grow = (a: Float32Array) => { const b = new Float32Array(a.length * 2); b.set(a); return b; };
      this.pos = grow(this.pos); this.col = grow(this.col); this.info = grow(this.info); this.look = grow(this.look); this.rid = grow(this.rid);
    }
    const k = this.nv++;
    this.pos[k * 3] = x; this.pos[k * 3 + 1] = y; this.pos[k * 3 + 2] = z;
    this.col[k * 4] = c[0]; this.col[k * 4 + 1] = c[1]; this.col[k * 4 + 2] = c[2]; this.col[k * 4 + 3] = this.lit;
    this.rid[k] = this.cur;
    this.info[k * 4] = this.base; this.info[k * 4 + 1] = style; this.info[k * 4 + 2] = this.cx; this.info[k * 4 + 3] = this.cz;
    this.look[k * 4] = this.bay; this.look[k * 4 + 1] = this.fh; this.look[k * 4 + 2] = this.top; this.look[k * 4 + 3] = this.low;
    return k;
  }

  t(a: number, b: number, c: number): void {
    if (this.ni + 3 > this.idx.length) { const n = new Uint32Array(this.idx.length * 2); n.set(this.idx); this.idx = n; }
    this.idx[this.ni++] = a; this.idx[this.ni++] = b; this.idx[this.ni++] = c;
  }

  q(a: number, b: number, c: number, d: number): void { this.t(a, b, c); this.t(a, c, d); }
}

interface Chunk { mesh: Mesh; col: Float32Array; recs: Int32Array; dirty: boolean }

/** An oriented footprint: its corners (sim x, y) and the ground under them. */
interface Foot { px: number[]; py: number[]; lo: number; hi: number }

export class BellevueBuildings {
  readonly mat: ShaderMaterial;
  private readonly chunks: Chunk[] = [];
  /** Real building index -> [chunk, first vertex, end vertex]. */
  private readonly where = new Map<number, [number, number, number]>();
  private readonly lit = new Map<number, number>();
  /** Vertices in all (debugging). */
  verts = 0;

  /** Real buildings drawn in detail by the classic renderer right now (their boxes collapse). */
  readonly hidden: HideMask;
  /** Each real building's state this month (lit windows, upkeep, empty) and the map overlay's colours. */
  readonly states: BuildingStates;

  constructor(private readonly scene: Scene, private readonly m: BellevueMap, private readonly ground: BellevueGround) {
    this.mat = buildingMaterial(scene);
    this.hidden = new HideMask(scene, m.buildings.length);
    this.hidden.bind(this.mat);
    this.states = new BuildingStates(scene, m.buildings.length);
    this.states.bind(this.mat);
    this.build();
  }

  private build(): void {
    const m = this.m, S = m.size, csz = S / CHUNKS;
    const bufs: GBuf[] = Array.from({ length: CHUNKS * CHUNKS }, () => new GBuf());
    const chunkOf = (x: number, y: number) => Math.min(CHUNKS - 1, Math.max(0, Math.floor(y / csz))) * CHUNKS + Math.min(CHUNKS - 1, Math.max(0, Math.floor(x / csz)));
    for (const rb of m.buildings) {
      if (rb.w < 1 || rb.d < 1) continue;
      const b = bufs[chunkOf(rb.x, rb.y)];
      const { floors, h, podium } = heightOf(rb);
      const L = lookOf(rb, floors, h);
      const v0 = b.nv;
      b.lit = LIT[rb.type] ?? 0.15;
      b.cx = rb.x; b.cz = rb.y;
      b.recs.push(rb.i, v0, 0, b.ni / 3);
      // (a few centimetres apart, so neighbours whose footprints overlap never share a roof plane: no flicker)
      const jit = hash(rb.i, 7) * 0.35;
      if (podium !== undefined && Math.max(rb.w, rb.d) > 50) {
        // a tower on a wide podium (the podium stays when the tower is drawn in detail: see detail.ts)
        b.cur = -(rb.i + 2); // (never hidden, but its state is the building's)
        const pod: Look = { ...L, style: ST.OFF, low: LOW.STONE, wall: rgb('#c8c1b4'), bay: 2.4, rows: podium, parapet: 0.6, pent: false };
        this.building(b, rb.i, rb.x, rb.y, rb.angle, rb.w, rb.d, pod, jit);
        b.cur = rb.i;
        this.building(b, rb.i, rb.x, rb.y, rb.angle, Math.min(rb.w, TOWER_TOP.w), Math.min(rb.d, TOWER_TOP.d), L, jit + 0.2);
      } else {
        b.cur = rb.i;
        this.building(b, rb.i, rb.x, rb.y, rb.angle, rb.w, rb.d, L, jit);
      }
      b.recs[b.recs.length - 2] = b.nv;
      this.where.set(rb.i, [chunkOf(rb.x, rb.y), v0, b.nv]);
    }
    // light rail stations: a platform with a canopy
    for (const st of m.stations) {
      if (!st.light) continue;
      const a = this.railAngle(st.x, st.y);
      const b = bufs[chunkOf(st.x, st.y)];
      b.cur = -1;
      b.lit = 0.6;
      b.cx = st.x; b.cz = st.y;
      b.recs.push(-1, b.nv, 0, b.ni / 3);
      const f = this.foot(st.x, st.y, a, 70, 9);
      b.base = f.lo; b.top = f.hi + 3.5;
      this.walls(b, f, f.lo - 0.6, f.hi + 3.5, STATION_COL, ST.PLAIN);
      this.cap(b, f, f.hi + 3.5, STATION_COL);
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
      mesh.setVerticesData('look', b.look.slice(0, b.nv * 4), false, 4);
      mesh.setVerticesData('rid', b.rid.slice(0, b.nv), false, 1);
      mesh.material = this.mat;
      mesh.isPickable = true;
      mesh.metadata = { kind: 'bvBuildings', chunk: this.chunks.length };
      mesh.freezeWorldMatrix();
      this.verts += b.nv;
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

  /** Corners 0 (+w,+d), 1 (-w,+d), 2 (-w,-d), 3 (+w,-d) of an oriented w x d footprint, and the ground under them. */
  private foot(x: number, y: number, angle: number, w: number, d: number): Foot {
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
    return { px, py, lo, hi };
  }

  private walls(b: GBuf, f: Foot, y0: number, y1: number, c: RGB, style: number): void {
    const bot: number[] = [], up: number[] = [];
    for (let k = 0; k < 4; k++) {
      bot.push(b.v(f.px[k], y0, f.py[k], c, style));
      up.push(b.v(f.px[k], y1, f.py[k], c, style));
    }
    for (let k = 0; k < 4; k++) b.q(bot[k], bot[(k + 1) % 4], up[(k + 1) % 4], up[k]);
  }

  private cap(b: GBuf, f: Foot, y: number, c: RGB): void {
    const v = [0, 1, 2, 3].map((k) => b.v(f.px[k], y, f.py[k], c, ST.PLAIN));
    b.q(v[0], v[1], v[2], v[3]);
  }

  /** One building: windowed walls, a parapet, its roof and rooftop units. */
  private building(b: GBuf, i: number, x: number, y: number, angle: number, w: number, d: number, L: Look, jit: number): void {
    const f = this.foot(x, y, angle, w, d);
    b.base = f.lo; b.bay = L.bay; b.fh = L.fh; b.low = L.low;
    b.top = f.hi + L.rows * L.fh;
    const top = b.top + L.parapet + jit;
    this.walls(b, f, f.lo - 0.6, top, L.wall, L.style);
    if (L.roofKind === 'flat') {
      this.cap(b, f, top, L.roof);
      if (L.units && w * d > 180) this.units(b, i, x, y, angle, w, d, top, L);
      return;
    }
    // pitched: a ridge along the longer side; hipped, or with gable ends in the wall's colour
    const ca = Math.cos(angle), sa = Math.sin(angle);
    const rh = Math.max(1.4, Math.min(L.roofKind === 'gable' ? 4.2 : 3.4, Math.min(w, d) * (L.roofKind === 'gable' ? 0.36 : 0.28)));
    const alongW = w >= d;
    const half = L.roofKind === 'hip' ? Math.max(0, Math.abs(w - d) / 2) : Math.max(w, d) / 2;
    const rx = alongW ? ca : -sa, ry = alongW ? sa : ca;
    const up = [0, 1, 2, 3].map((k) => b.v(f.px[k], top, f.py[k], L.roof, ST.PLAIN));
    const r0 = b.v(x + rx * half, top + rh, y + ry * half, L.roof, ST.PLAIN);
    const r1 = b.v(x - rx * half, top + rh, y - ry * half, L.roof, ST.PLAIN);
    if (alongW) {
      b.q(up[0], up[1], r1, r0); // +d side
      b.q(up[2], up[3], r0, r1); // -d side
    } else {
      b.q(up[3], up[0], r0, r1); // +w side
      b.q(up[1], up[2], r1, r0); // -w side
    }
    // the ends: hipped (roof) or gables (wall)
    const endC = L.roofKind === 'hip' ? L.roof : L.wall;
    const e = (k: number) => b.v(f.px[k], top, f.py[k], endC, ST.PLAIN);
    const rr0 = L.roofKind === 'hip' ? r0 : b.v(x + rx * half, top + rh, y + ry * half, endC, ST.PLAIN);
    const rr1 = L.roofKind === 'hip' ? r1 : b.v(x - rx * half, top + rh, y - ry * half, endC, ST.PLAIN);
    if (alongW) {
      b.t(e(3), e(0), rr0); // +w end
      b.t(e(1), e(2), rr1); // -w end
    } else {
      b.t(e(0), e(1), rr0); // +d end
      b.t(e(2), e(3), rr1); // -d end
    }
  }

  /** Rooftop plant: a few boxes on a flat roof (a mechanical penthouse on a tower). */
  private units(b: GBuf, i: number, x: number, y: number, angle: number, w: number, d: number, roofY: number, L: Look): void {
    const ca = Math.cos(angle), sa = Math.sin(angle);
    const r = (k: number) => hash(i, 200 + k);
    const put = (lx: number, lz: number, uw: number, ud: number, uh: number, c: RGB) => {
      const f = this.foot(x + lx * ca - lz * sa, y + lx * sa + lz * ca, angle, uw, ud);
      this.walls(b, f, roofY - 0.05, roofY + uh, c, ST.PLAIN);
      this.cap(b, f, roofY + uh, c);
    };
    if (L.pent) {
      const pc: RGB = [L.wall[0] * 0.2 + 0.5, L.wall[1] * 0.2 + 0.5, L.wall[2] * 0.2 + 0.5];
      put((r(0) - 0.5) * w * 0.12, (r(1) - 0.5) * d * 0.12, w * 0.45, d * 0.42, 3.4 + r(2) * 1.2, pc);
      return;
    }
    const n = Math.min(5, 1 + Math.floor((w * d) / 900));
    for (let k = 0; k < n; k++) {
      const uw = Math.max(1.6, Math.min(9, w * (0.1 + 0.14 * r(3 + k * 5)))), ud = Math.max(1.6, Math.min(9, d * (0.1 + 0.14 * r(4 + k * 5))));
      const fx = w - uw - 3, fz = d - ud - 3;
      if (fx <= 0 || fz <= 0) continue;
      put((r(5 + k * 5) - 0.5) * fx, (r(6 + k * 5) - 0.5) * fz, uw, ud, 1.3 + 1.4 * r(7 + k * 5), UNIT_COLS[Math.floor(r(8 + k * 5) * UNIT_COLS.length) % UNIT_COLS.length]);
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
    this.states.flush();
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
    this.states.dispose();
  }
}
