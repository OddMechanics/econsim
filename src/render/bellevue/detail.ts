// Close-up detail for the Bellevue view. From afar the city is the lean
// merged layer (boxes, ribbons); near the camera the made-up world's own
// renderers take over, fed with the real map:
//
// - Buildings: the classic BuildingRenderer draws the buildings within a few
//   hundred metres of the camera with real facades, roofs, shop signs and
//   lit windows. The sim's buildings come as they are (their firm's name on
//   the sign, their tenants lighting the windows), with the height the lean
//   layer gives them; real buildings the sim doesn't run get a stand-in of
//   the fitting kind (a house, a block of flats, an office), facing their
//   street. A box is hidden only once its detailed building is shown, and
//   shown again in the same frame its detailed one goes: no gaps, no
//   overlap.
// - Streets: the classic RoadRenderer draws the streets and arterials of the
//   250 m chunks near the camera (lanes, sidewalks and curbs, crosswalks,
//   lamps, street trees and furniture) on the drawn ground; their ribbons
//   and joints are hidden meanwhile. Freeways, ramps and bridges stay lean.
// - Trees: parks and woods, house lots and the odd tree elsewhere, from the
//   map's land use, clear of buildings, streets and water (instanced, with
//   the made-up world's level of detail).
// - Ads: the sim's ad spaces, drawn by the classic AdRenderer.

import { type PickingInfo, Scene, Vector3 } from '@babylonjs/core';
import type { BellevueMap, RealBuilding } from '../../sim/bellevue/map';
import { landUseAt } from '../../sim/bellevue/map';
import type { SimView } from '../simView';
import type { Building, BuildingKind, Lot, RoadEdge, RoadNode, Roads } from '../../sim/types';
import { AdRenderer } from '../ads';
import { BuildingRenderer, type BuildingLook } from '../buildings';
import { TreeLod } from '../countryNature';
import { setGroundHeight } from '../groundHeight';
import { Buf, pushYaw } from '../natureKit';
import { ROAD_SURFACE, RoadRenderer } from '../roads';
import { heightOf, TOWER_TOP, type BellevueBuildings } from './buildings';
import type { BellevueGround } from './ground';
import type { BellevueRoads } from './roads';

/** Buildings drawn in detail within this distance of the camera (m, minus half their size; in / out). */
const NEAR = { in: 330, out: 380 };
/** Houses (many, small): closer. */
const NEAR_HOUSE = { in: 230, out: 270 };
/** At most this many detailed buildings (nearest first). */
const MAX_BUILDINGS = 260;
const BCELL = 100;
/** Street chunks (the classic renderer's 250 m) in detail within this distance of the camera (in / out). */
const ROAD_CHUNK = 250;
const ROADS_NEAR = { in: 420, out: 520 };
/** Tree cells (m), generated around the camera's target as far as the view reaches (at most this far). */
const TREE_CELL = 250;
const TREES_R = 5200;
/** New tree cells: at most this long a frame (ms). */
const TREE_BUDGET = 2.5;
/** Farther from the camera's target than these (m), cells keep every second tree, then every fourth (bigger). */
const TREE_LEVELS = [1500, 2800];
const treeLevel = (d: number): number => (d < TREE_LEVELS[0] ? 0 : d < TREE_LEVELS[1] ? 1 : 2);

function hash(i: number, s: number): number {
  let h = (i * 374761393 + s * 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** Kinds that stand empty as "for lease" (dark shop windows, a realtor's board for a sign). */
const LEASABLE = new Set<BuildingKind>(['store', 'restaurant', 'bank', 'dealer', 'clinic', 'office', 'officetower']);

/** What a real building the sim doesn't run is drawn as up close (null: it stays a box). */
function decorKind(rb: RealBuilding, floors: number): BuildingKind | null {
  if (Math.max(rb.w, rb.d) > 90 || Math.min(rb.w, rb.d) < 4) return null;
  switch (rb.type) {
    case 'house': return 'house';
    case 'flats': return floors >= 12 ? 'tower' : 'apartments';
    case 'hotel': return floors >= 10 ? 'tower' : 'apartments';
    case 'office': return floors >= 8 ? 'officetower' : 'office';
    case 'retail': return 'store';
    case 'hospital': return 'hospital';
    case 'civic': case 'school': return 'office';
    case 'other': return floors >= 2 ? 'office' : null;
    default: return null;
  }
}

export class BellevueDetail {
  private readonly bld: BuildingRenderer;
  private readonly roadR: RoadRenderer;
  private readonly ads: AdRenderer;
  private readonly trees: TreeLod;
  private sim!: SimView;
  /** Map overlay on: the detailed buildings make way for the boxes, which wear its colours. */
  private overlayOn = false;
  /** Real building index -> sim building id (the tower, not its units). */
  private realToB = new Map<number, number>();
  /** Real buildings by 100 m cell. */
  private readonly bgrid = new Map<number, number[]>();
  private readonly bgw: number;
  /** Floors (as drawn) of each real building. */
  private readonly floors: Int16Array;
  /** Stand-ins for the sim's buildings (their drawn height) and for the real buildings it doesn't run. */
  private readonly proxies = new Map<number, Building>();
  private readonly decor = new Map<number, Building | null>();
  /** Real buildings drawn in detail now (wanted), and which of them hide their box. */
  private near = new Set<number>();
  private readonly hiddenB = new Set<number>();
  private pickClock = 99;
  private list: Building[] = [];

  // streets
  private readonly mapEdgeOf = new Map<number, number>();
  private readonly mapNodeOf = new Map<number, number>();
  /** Sim edges (streets and arterials, not bridges) by classic chunk (of their middle). */
  private readonly chunkEdges = new Map<number, RoadEdge[]>();
  private roadChunks = new Set<number>();
  private roadNet: Roads = { nodes: [], edges: [], lots: [], plan: [], ver: 1 };
  private roadNodes = new Set<number>();
  private roadEdges = new Set<number>();
  private roadClock = 99;

  // trees
  /** Tree cells made, by key: their level (0 every tree, 1 every second, 2 every fourth). */
  private readonly treeCells = new Map<number, number>();
  /** Map roads by tree cell (for keeping trees off them). */
  private readonly roadsByCell = new Map<number, number[]>();
  private treeCam = '';
  private treesDirty = false;
  private treeFrames = 0;

  constructor(private readonly scene: Scene, private readonly m: BellevueMap, private readonly ground: BellevueGround,
    private readonly lean: { buildings: BellevueBuildings; roads: BellevueRoads }, sim: SimView,
    /** Each real building's state from the city model this month (kept by the view). */
    private readonly looks: { readonly occupied: Float32Array; readonly condition: Float32Array; readonly empty: Uint8Array }) {
    this.bld = new BuildingRenderer(scene, null);
    this.bld.useFar = false;
    this.bld.budgetMs = 2; // (the lean boxes stand in meanwhile: no hurry)
    this.roadR = new RoadRenderer(scene, null);
    this.ads = new AdRenderer(scene, null);
    this.ads.groundOf = (id) => { const b = this.sim.ctx.bById.get(id); return b ? this.ground.groundY(b.x, b.y) : undefined; };
    this.ads.ownerInfo = (id) => {
      const f = this.sim.ctx.fById.get(id);
      if (f) return { name: f.name, hue: f.hue, adco: f.kind === 'adco' };
      const p = this.sim.ctx.byId.get(id);
      return p ? { name: p.name } : null;
    };
    this.trees = new TreeLod(scene, null, 'bvTrees', 7000, [-2000, m.size + 2000, -50, 900]);
    this.bgw = Math.ceil(m.size / BCELL) + 1;
    this.floors = new Int16Array(m.buildings.length);
    for (const rb of m.buildings) {
      this.floors[rb.i] = heightOf(rb).floors;
      if (rb.w < 1 || rb.d < 1) continue;
      const k = Math.floor(rb.y / BCELL) * this.bgw + Math.floor(rb.x / BCELL);
      let l = this.bgrid.get(k);
      if (!l) this.bgrid.set(k, (l = []));
      l.push(rb.i);
    }
    // map roads by tree cell
    const tw = Math.ceil(m.size / TREE_CELL) + 1;
    m.roads.forEach((r, i) => {
      const ax = m.nodes[2 * r.a], ay = m.nodes[2 * r.a + 1], bx = m.nodes[2 * r.b], by = m.nodes[2 * r.b + 1];
      const pad = 16;
      for (let j = Math.floor((Math.min(ay, by) - pad) / TREE_CELL); j <= Math.floor((Math.max(ay, by) + pad) / TREE_CELL); j++) {
        for (let q = Math.floor((Math.min(ax, bx) - pad) / TREE_CELL); q <= Math.floor((Math.max(ax, bx) + pad) / TREE_CELL); q++) {
          const k = j * tw + q;
          let l = this.roadsByCell.get(k);
          if (!l) this.roadsByCell.set(k, (l = []));
          l.push(i);
        }
      }
    });
    this.lean.roads.detailSurface = (x, y, heading) => this.roadsShown() ? (Number.isNaN(heading) ? this.roadR.surfaceAt(x, y) : ROAD_SURFACE.asphalt) : 0.03;
    this.setSim(sim);
  }

  private roadsShown(): boolean { return this.roadChunks.size > 0; }

  /** A map overlay is shown: no detailed buildings meanwhile (the boxes carry its colours). */
  set overlay(on: boolean) {
    if (on === this.overlayOn) return;
    this.overlayOn = on;
    this.pickClock = 99;
  }

  setSim(sim: SimView): void {
    this.sim = sim;
    setGroundHeight(sim.state.world, (x, y) => this.ground.groundY(x, y));
    this.realToB.clear();
    this.proxies.clear();
    for (const b of sim.state.buildings) if (b.real !== undefined && b.host === undefined) this.realToB.set(b.real, b.id);
    // sim streets <-> map roads (by their end points: the sim lays the map's roads as they are)
    const m = this.m;
    this.mapEdgeOf.clear();
    this.mapNodeOf.clear();
    this.chunkEdges.clear();
    const nodeKey = (x: number, y: number) => `${x},${y}`;
    const mapNode = new Map<string, number>();
    for (let i = 0; i < m.nodes.length / 2; i++) mapNode.set(nodeKey(m.nodes[2 * i], m.nodes[2 * i + 1]), i);
    const mapRoad = new Map<string, number>();
    m.roads.forEach((r, i) => mapRoad.set(`${r.a}|${r.b}`, i));
    const ctx = sim.ctx;
    for (const nd of sim.state.roads.nodes) {
      const i = mapNode.get(nodeKey(nd.x, nd.y));
      if (i !== undefined) this.mapNodeOf.set(nd.id, i);
    }
    for (const e of sim.state.roads.edges) {
      if (e.kind === 'freeway' || e.bridge) continue;
      const a = this.mapNodeOf.get(e.a), b = this.mapNodeOf.get(e.b);
      if (a === undefined || b === undefined) continue;
      const ri = mapRoad.get(`${a}|${b}`) ?? mapRoad.get(`${b}|${a}`);
      if (ri === undefined || m.roads[ri].tunnel || this.lean.roads.isBridge(ri)) continue;
      this.mapEdgeOf.set(e.id, ri);
      const A = ctx.nodeById.get(e.a)!, B = ctx.nodeById.get(e.b)!;
      const key = Math.floor((A.x + B.x) / 2 / ROAD_CHUNK) * 1000 + Math.floor((A.y + B.y) / 2 / ROAD_CHUNK);
      let l = this.chunkEdges.get(key);
      if (!l) this.chunkEdges.set(key, (l = []));
      l.push(e);
    }
    // start over (nothing detailed until the next frame picks it)
    for (const r of this.hiddenB) this.lean.buildings.hidden.set(r, false);
    this.hiddenB.clear();
    this.near.clear();
    this.roadChunks.clear();
    this.applyRoads();
    this.pickClock = this.roadClock = 99;
  }

  // ------------------------------------------------------------ per frame

  update(dt: number, night: number, hour: number, target: Vector3, radius: number): void {
    const cam = this.scene.activeCamera;
    if (!cam) return;
    const cp = cam.globalPosition;
    const prof = this.prof;
    let t = performance.now();
    const lap = (k: string) => { const n = performance.now(), ms = n - t; t = n; const p = prof[k] ?? (prof[k] = [0, 0]); if (ms > p[0]) p[0] = ms; if (ms > 4) p[1]++; return ms; };
    // one big job a frame: a new street chunk, a new tree cell, or detailed buildings (within their budget)
    let busy = false;
    if ((this.roadClock += dt) > 0.25) {
      this.roadClock = 0;
      busy = this.pickRoads(cp);
    }
    lap('roads');
    // (a frame that built a street chunk leaves the buildings as they are: picking and syncing go together,
    // so a box and its detailed building are never both drawn, nor neither)
    if ((this.pickClock += dt) > 0.2 && !busy) {
      this.pickClock = 0;
      this.pickBuildings(cp);
    }
    lap('pick');
    this.bld.setNight(night);
    this.bld.setHour(hour);
    if (!busy) this.bld.sync(this.list, (b) => this.lookOf(b));
    // a box hides once its detailed building is drawn; it's back as soon as that one isn't
    const hm = this.lean.buildings.hidden;
    for (const r of this.hiddenB) {
      if (this.near.has(r)) continue;
      hm.set(r, false);
      this.hiddenB.delete(r);
    }
    for (const r of this.near) {
      const id = this.idOfReal(r);
      const shown = id !== undefined && this.bld.isShown(id);
      hm.set(r, shown);
      if (shown) this.hiddenB.add(r); else this.hiddenB.delete(r);
    }
    if (lap('buildings') > 2.5) busy = true;
    this.roadR.setNight(night);
    this.ads.setNight(night);
    this.ads.sync(this.sim.state.ads, this.sim.state.world, cp.x, cp.z);
    lap('ads');
    this.updateTrees(cp, target, radius, busy);
    lap('trees');
  }

  /** Slowest frame (ms) and frames over 4 ms per part, since the start (debugging). */
  readonly prof: Record<string, [number, number]> = {};

  private idOfReal(r: number): number | undefined {
    const id = this.realToB.get(r);
    if (id !== undefined) return id;
    const d = this.decor.get(r);
    return d ? d.id : undefined;
  }

  // ------------------------------------------------------------ buildings

  /** The real buildings to draw in detail: nearest first, within reach (hysteresis), up to the most. */
  private pickBuildings(cp: Vector3): void {
    const m = this.m, bs = m.buildings;
    const cand: [number, number][] = [];
    const R = NEAR.out;
    const reachY = cp.y - this.ground.groundY(cp.x, cp.z);
    if (reachY < R + 60 && !this.overlayOn) {
      const i0 = Math.floor((cp.x - R - 50) / BCELL), i1 = Math.floor((cp.x + R + 50) / BCELL);
      const j0 = Math.floor((cp.z - R - 50) / BCELL), j1 = Math.floor((cp.z + R + 50) / BCELL);
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
        const list = this.bgrid.get(j * this.bgw + i);
        if (!list) continue;
        for (const r of list) {
          const rb = bs[r];
          const sim = this.realToB.has(r);
          if (sim ? Math.max(rb.w, rb.d) > 120 : !this.decorOf(rb)) continue; // (a shopping centre stays a box: drawn as one store it would be a vast dark roof)
          const house = rb.type === 'house';
          const lim = house ? NEAR_HOUSE : NEAR;
          const gy = this.ground.groundY(rb.x, rb.y);
          const d = Math.hypot(rb.x - cp.x, rb.y - cp.z, gy + Math.min(this.floors[r] * 1.6, 16) - cp.y) - Math.max(rb.w, rb.d) * 0.5;
          if (d < (this.near.has(r) ? lim.out : lim.in)) cand.push([r, d]);
        }
      }
    }
    cand.sort((a, b) => a[1] - b[1]);
    if (cand.length > MAX_BUILDINGS) cand.length = MAX_BUILDINGS;
    this.near = new Set(cand.map((c) => c[0]));
    const ctx = this.sim.ctx;
    const list: Building[] = [];
    for (const [r] of cand) {
      const id = this.realToB.get(r);
      if (id === undefined) {
        const d = this.decor.get(r)!;
        d.condition = this.looks.condition[r];
        list.push(d);
        continue;
      }
      const b = ctx.bById.get(id);
      if (!b) continue;
      const p = this.proxyOf(b, r);
      p.condition = this.looks.condition[r];
      list.push(p);
      for (const u of b.hosted ?? []) { const ub = ctx.bById.get(u); if (ub) list.push(ub); }
    }
    this.list = list;
  }

  /** The sim's building with the height the lean layer gives it (so nothing jumps when it switches). */
  private proxyOf(b: Building, r: number): Building {
    let p = this.proxies.get(b.id);
    if (!p || Object.getPrototypeOf(p) !== b) {
      p = Object.create(b) as Building;
      const rb = this.m.buildings[r];
      p.floors = Math.max(1, this.floors[r]);
      const top = heightOf(rb);
      if (top.podium !== undefined && Math.max(rb.w, rb.d) > 50) {
        // a tower on a wide podium: the tower in detail, the podium stays the lean layer's box
        const tw = Math.min(rb.w, TOWER_TOP.w), td = Math.min(rb.d, TOWER_TOP.d);
        const along = Math.abs(Math.cos(b.angle - rb.angle)) > 0.7;
        p.d = along ? tw : td;
        p.w = along ? td : tw;
      }
      // homes as tall as towers are towers (a mid-rise block that tall would be a huge model)
      if (b.kind === 'apartments' && p.floors >= 12) p.kind = 'tower';
      // shops the sim runs in a low retail building (units of a "tower" to the sim): a store front
      if (rb.type === 'retail' && b.kind === 'officetower' && p.floors <= 3) p.kind = 'store';
      this.proxies.set(b.id, p);
    }
    return p;
  }

  /** A stand-in for a real building the sim doesn't run (null: it stays a box). */
  private decorOf(rb: RealBuilding): Building | null {
    const hit = this.decor.get(rb.i);
    if (hit !== undefined) return hit;
    const floors = this.floors[rb.i];
    const kind = decorKind(rb, floors);
    if (!kind) { this.decor.set(rb.i, null); return null; }
    // it faces its street: the footprint's side nearest the street is the front
    const st = this.lean.roads.nearestStreet(rb.x, rb.y, 120);
    const face = st ? Math.atan2(st[1] - rb.y, st[0] - rb.x) : rb.angle;
    const axes = [rb.angle, rb.angle + Math.PI / 2, rb.angle + Math.PI, rb.angle - Math.PI / 2];
    let best = 0, bd = Infinity;
    for (let k = 0; k < 4; k++) {
      let d = Math.abs(axes[k] - face) % (2 * Math.PI);
      if (d > Math.PI) d = 2 * Math.PI - d;
      if (d < bd) { bd = d; best = k; }
    }
    const w = best % 2 === 0 ? rb.d : rb.w, d = best % 2 === 0 ? rb.w : rb.d;
    const home = kind === 'house' || kind === 'apartments' || kind === 'tower';
    const b = {
      id: -(rb.i + 10), kind, lot: -1, x: rb.x, y: rb.y, angle: axes[best], w, d, floors: Math.max(1, floors),
      owner: -1, firm: -1, built: true, workDone: 0, workNeeded: 0, needed: {}, builder: -1, due: 0, billedWork: 0,
      condition: 0.85 + 0.15 * hash(rb.i, 11), ruined: false, store: {}, cash: 0,
      units: home ? Array.from({ length: kind === 'house' ? 1 : 4 }, (_, k) => ({ tenant: hash(rb.i, 20 + k) < 0.85 ? 1 : -1, rent: 0, since: 0, arrears: 0 })) : [],
      seed: Math.floor(hash(rb.i, 5) * 1e9), created: 0, lastProgress: 0, ver: 0, real: rb.i,
    } as unknown as Building;
    this.decor.set(rb.i, b);
    return b;
  }

  /** The real building a detailed building stands for (its own, its host's, or a stand-in's), or -1. */
  private realOf(b: Building): number {
    if (b.real !== undefined) return b.real;
    if (b.id <= -10) return -b.id - 10;
    const host = b.host !== undefined && b.host >= 0 ? this.sim.ctx.bById.get(b.host) : undefined;
    return host?.real ?? -1;
  }

  private lookOf(b: Building): BuildingLook {
    const ctx = this.sim.ctx;
    const lot = b.lot >= 0 ? ctx.lotById.get(b.lot) : undefined;
    const firm = b.firm >= 0 ? ctx.fById.get(b.firm) : undefined;
    const gov = b.owner >= 0 ? ctx.govOfFirm.get(b.owner) : undefined;
    let name = b.kind === 'cityhall' && gov ? gov.name : firm?.channel ? firm.channel.name : firm?.site ? firm.site.name : firm?.name;
    let hue = gov ? gov.hue : firm?.site ? firm.site.color : firm?.hue;
    if (!name && b.kind === 'store' && b.hosted) {
      // a store front for the sim's shop units: the sign of the first one open
      for (const u of b.hosted) {
        const f = ctx.fById.get(ctx.bById.get(u)?.firm ?? -1);
        if (f) { name = f.site ? f.site.name : f.name; hue = f.site ? f.site.color : f.hue; break; }
      }
    }
    const host = b.host !== undefined && b.host >= 0 ? ctx.bById.get(b.host) : undefined;
    const at = host ?? b;
    // the city model's state: how much of it is in use; a shop or offices standing empty (or a business closed) to let
    const r = this.realOf(b);
    const occupancy = r >= 0 ? this.looks.occupied[r] : undefined;
    const lease = (!!firm?.closed || (r >= 0 && this.looks.empty[r] === 1)) && LEASABLE.has(b.kind);
    if (lease) { name = 'FOR LEASE'; hue = 0; }
    return {
      lotW: (lot && !host ? Math.min(lot.w, b.w + 4) : b.w + 2),
      lotD: (lot && !host ? Math.min(lot.d, b.d + 4) : b.d + 2),
      lotZ: 0,
      draped: true,
      settle: true,
      terrain: (x, y) => this.ground.groundY(x, y),
      ground: this.ground.groundY(at.x, at.y),
      firmName: name,
      firmHue: hue,
      ownerColor: null,
      live: !lease && !!firm?.channel && firm.channel.onAir >= 0,
      occupancy: lease ? 0 : occupancy,
      lease,
    };
  }

  /** The sim building a pick on a detailed building hit (-1: none, or a building the sim doesn't run). */
  pickedId(pick: PickingInfo): number {
    const id = this.bld.pickedId(pick);
    return id >= 0 ? id : -1;
  }

  /** The real building a pick on a detailed building hit, or -1. */
  pickedReal(pick: PickingInfo): number {
    const id = this.bld.pickedId(pick);
    if (id <= -10) return -id - 10;
    const b = id >= 0 ? this.sim.ctx.bById.get(id) : undefined;
    return b ? this.realOf(b) : -1;
  }

  // ------------------------------------------------------------ streets

  /** The street chunks near the camera: one new chunk at a time (each is built at once), nearest first. */
  private pickRoads(cp: Vector3): boolean {
    const want: [number, number][] = [];
    const R = ROADS_NEAR.out;
    const i0 = Math.floor((cp.x - R) / ROAD_CHUNK), i1 = Math.floor((cp.x + R) / ROAD_CHUNK);
    const j0 = Math.floor((cp.z - R) / ROAD_CHUNK), j1 = Math.floor((cp.z + R) / ROAD_CHUNK);
    const gy = this.ground.groundY(cp.x, cp.z);
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) {
      const key = i * 1000 + j;
      if (!this.chunkEdges.has(key)) continue;
      const x0 = i * ROAD_CHUNK, y0 = j * ROAD_CHUNK;
      const dx = Math.max(x0 - cp.x, 0, cp.x - (x0 + ROAD_CHUNK)), dz = Math.max(y0 - cp.z, 0, cp.z - (y0 + ROAD_CHUNK));
      const d = Math.hypot(dx, dz, Math.max(0, cp.y - gy));
      if (d < (this.roadChunks.has(key) ? ROADS_NEAR.out : ROADS_NEAR.in)) want.push([key, d]);
    }
    want.sort((a, b) => a[1] - b[1]);
    const next = new Set<number>();
    let added = 0;
    for (const [key] of want) {
      if (this.roadChunks.has(key)) next.add(key);
      else if (added++ < 1) next.add(key);
    }
    // chunks left behind go with the next new one (each change rebuilds the junctions), or once well out of reach
    let far = false;
    for (const k of this.roadChunks) {
      if (next.has(k)) continue;
      const x0 = Math.floor(k / 1000) * ROAD_CHUNK, y0 = (k % 1000) * ROAD_CHUNK;
      const dx = Math.max(x0 - cp.x, 0, cp.x - (x0 + ROAD_CHUNK)), dz = Math.max(y0 - cp.z, 0, cp.z - (y0 + ROAD_CHUNK));
      if (Math.hypot(dx, dz, Math.max(0, cp.y - gy)) > ROADS_NEAR.out + 250 || added > 0) far = true;
      else next.add(k);
    }
    let same = !far && next.size === this.roadChunks.size;
    if (same) for (const k of next) if (!this.roadChunks.has(k)) { same = false; break; }
    if (same) { this.roadR.sync(this.roadNet, this.sim.ctx.nodeById, this.sim.ctx.edgeById, this.sim.state.world); return false; }
    this.roadChunks = next;
    this.applyRoads();
    return true;
  }

  /** Hand the chosen chunks' streets to the classic renderer, and hide their ribbons and joints. */
  private applyRoads(): void {
    const ctx = this.sim.ctx;
    const edges: RoadEdge[] = [];
    const nodes = new Set<number>();
    for (const key of this.roadChunks) {
      for (const e of this.chunkEdges.get(key) ?? []) { edges.push(e); nodes.add(e.a); nodes.add(e.b); }
    }
    const eset = new Set(edges.map((e) => e.id));
    const lots: Lot[] = this.sim.state.roads.lots.filter((l) => eset.has(l.edge));
    const nodeList: RoadNode[] = [];
    for (const id of nodes) { const n = ctx.nodeById.get(id); if (n) nodeList.push(n); }
    this.roadNet = { nodes: nodeList, edges, lots, plan: [], ver: this.roadNet.ver + 1 };
    this.roadR.sync(this.roadNet, ctx.nodeById, ctx.edgeById, this.sim.state.world);
    // (the classic renderer builds new chunks right away: hide their lean ribbons in the same frame)
    const hm = this.lean.roads.hidden, E = this.lean.roads.edgeCount;
    for (const id of this.roadEdges) if (!eset.has(id)) hm.set(this.mapEdgeOf.get(id)!, false);
    for (const id of this.roadNodes) if (!nodes.has(id)) { const n = this.mapNodeOf.get(id); if (n !== undefined) hm.set(E + n, false); }
    for (const id of eset) hm.set(this.mapEdgeOf.get(id)!, true);
    for (const id of nodes) { const n = this.mapNodeOf.get(id); if (n !== undefined) hm.set(E + n, true); }
    this.roadEdges = eset;
    this.roadNodes = nodes;
  }

  // ------------------------------------------------------------ trees

  private updateTrees(cp: Vector3, target: Vector3, radius: number, busy: boolean): void {
    const want = new Map<number, number>();
    {
      const R = Math.min(TREES_R, Math.max(700, radius * 1.6));
      const tw = Math.ceil(this.m.size / TREE_CELL) + 1;
      for (let j = Math.floor((target.z - R) / TREE_CELL); j <= Math.floor((target.z + R) / TREE_CELL); j++) {
        for (let i = Math.floor((target.x - R) / TREE_CELL); i <= Math.floor((target.x + R) / TREE_CELL); i++) {
          if (i < 0 || j < 0 || i >= tw || j >= tw) continue;
          const cx = (i + 0.5) * TREE_CELL, cy = (j + 0.5) * TREE_CELL;
          const d = Math.hypot(cx - target.x, cy - target.z);
          if (d < R + (this.treeCells.has(j * tw + i) ? 400 : 0)) want.set(j * tw + i, d);
        }
      }
    }
    let changed = false;
    for (const k of this.treeCells.keys()) if (!want.has(k)) { this.trees.remove(k); this.treeCells.delete(k); changed = true; }
    // new cells (and ones whose level changed, well past the line) nearest first, within the frame's budget
    let more = false;
    if (!busy) {
      const todo: [number, number, number][] = [];
      for (const [k, d] of want) {
        const has = this.treeCells.get(k), lv = treeLevel(d);
        if (has === undefined) todo.push([k, d, lv]);
        else if (has !== lv && treeLevel(has < lv ? d - 200 : d + 200) === lv) todo.push([k, d + 400, lv]);
      }
      todo.sort((a, b) => a[1] - b[1]);
      const t0 = performance.now();
      for (const [k, , lv] of todo) {
        this.makeTreeCell(k, lv);
        this.treeCells.set(k, lv);
        changed = true;
        if (performance.now() - t0 > TREE_BUDGET) { more = true; break; }
      }
    }
    // (uploading every tree again costs a few ms: while cells are still coming, every few frames)
    if (changed) this.treesDirty = true;
    changed = this.treesDirty && (!more || ++this.treeFrames >= 4);
    if (changed) { this.trees.commit(); this.treesDirty = false; this.treeFrames = 0; }
    const key = `${Math.round(cp.x / 10)},${Math.round(cp.y / 10)},${Math.round(cp.z / 10)}`;
    if (changed || key !== this.treeCam) {
      this.treeCam = key;
      this.trees.update(cp, target, 0, changed);
    }
  }

  /** A cell's trees from the land use: clear of buildings, streets and water. */
  private makeTreeCell(key: number, level: number): void {
    const m = this.m, tw = Math.ceil(m.size / TREE_CELL) + 1;
    const ci = key % tw, cj = Math.floor(key / tw);
    const x0 = ci * TREE_CELL, y0 = cj * TREE_CELL;
    // what's taken, on a 2 m raster
    const RES = 2, N = TREE_CELL / RES;
    const taken = new Uint8Array(N * N);
    const mark = (px: number, py: number) => {
      const i = Math.floor((px - x0) / RES), j = Math.floor((py - y0) / RES);
      if (i >= 0 && j >= 0 && i < N && j < N) taken[j * N + i] = 1;
    };
    const fillRect = (cx: number, cy: number, ang: number, hw: number, hd: number) => {
      const ca = Math.cos(ang), sa = Math.sin(ang);
      for (let u = -hw; u <= hw; u += RES * 0.7) for (let v = -hd; v <= hd; v += RES * 0.7) mark(cx + u * ca - v * sa, cy + u * sa + v * ca);
    };
    for (let j = Math.floor((y0 - 60) / BCELL); j <= Math.floor((y0 + TREE_CELL + 60) / BCELL); j++) {
      for (let i = Math.floor((x0 - 60) / BCELL); i <= Math.floor((x0 + TREE_CELL + 60) / BCELL); i++) {
        for (const r of this.bgrid.get(j * this.bgw + i) ?? []) {
          const rb = m.buildings[r];
          fillRect(rb.x, rb.y, rb.angle, rb.w / 2 + 3, rb.d / 2 + 3);
        }
      }
    }
    for (const e of this.roadsByCell.get(key) ?? []) {
      const r = m.roads[e];
      const ax = m.nodes[2 * r.a], ay = m.nodes[2 * r.a + 1], bx = m.nodes[2 * r.b], by = m.nodes[2 * r.b + 1];
      const len = Math.hypot(bx - ax, by - ay);
      if (len < 0.1) continue;
      const hw = (r.cls <= 1 ? 9 : r.cls <= 3 ? 9 : 6.5) + 2;
      fillRect((ax + bx) / 2, (ay + by) / 2, Math.atan2(by - ay, bx - ax), len / 2 + hw, hw);
    }
    const bufs = [new Buf(), new Buf(), new Buf()];
    const LAT = 6;
    for (let gy = 0; gy < TREE_CELL; gy += LAT) {
      for (let gx = 0; gx < TREE_CELL; gx += LAT) {
        const s = (Math.floor((y0 + gy) / LAT) * 7919 + Math.floor((x0 + gx) / LAT)) | 0;
        const x = x0 + gx + hash(s, 1) * LAT, y = y0 + gy + hash(s, 2) * LAT;
        if (x < 0 || y < 0 || x >= m.size || y >= m.size) continue;
        // (far away: fewer, bigger trees; the same ones stay as it comes closer)
        if (level && hash(s, 9) >= 1 / (1 << level)) continue;
        const lu = landUseAt(m, x, y);
        const core = Math.hypot(x - 2900, y - 9450) < 900; // downtown: open ground is mostly parking and plazas
        let p: number;
        switch (lu) {
          case 'forest': p = 0.8; break;
          case 'park': p = 0.2; break;
          case 'cemetery': p = 0.12; break;
          case 'golf': p = 0.07; break;
          case 'house': p = 0.2; break;
          case 'flats': p = 0.1; break;
          case 'civic': p = 0.08; break;
          case 'none': p = core ? 0.03 : 0.14; break;
          case 'office': case 'retail': p = 0.035; break;
          case 'industry': p = 0.02; break;
          default: p = 0;
        }
        if (hash(s, 3) >= p) continue;
        const ti = Math.floor((x - x0) / RES), tj = Math.floor((y - y0) / RES);
        if (taken[tj * N + ti]) continue;
        if (!Number.isNaN(this.ground.waterAt(x, y))) continue;
        // Douglas firs and cedars mostly, maples and alders among them
        const h4 = hash(s, 4);
        const sp = h4 < (lu === 'forest' ? 0.68 : 0.5) ? 0 : h4 < 0.84 ? 1 : 2;
        const wild = lu === 'forest' || lu === 'park' || lu === 'none';
        const size = (sp === 0 ? (wild ? 1.25 : 1.0) : 0.95) * (0.75 + 0.6 * hash(s, 5)) * (1 + 0.22 * level);
        const tint = 0.86 + 0.26 * hash(s, 6);
        pushYaw(bufs[sp], x, this.ground.groundY(x, y) - 0.15, y, size, size * (0.9 + 0.25 * hash(s, 7)), hash(s, 8) * 6.283, tint, tint, tint);
      }
    }
    this.trees.put(key, x0, y0, bufs);
  }

  // ------------------------------------------------------------ misc

  get stats(): Record<string, number> {
    const s = this.bld.stats();
    return { buildings: this.near.size, shown: this.hiddenB.size, normal: s.normal, near: s.near, backlog: s.backlog, roadChunks: this.roadChunks.size, roadEdges: this.roadEdges.size, trees: this.trees.trees, nearTrees: this.trees.nearTrees };
  }

  dispose(): void {
    setGroundHeight(null, null);
    this.lean.roads.detailSurface = null;
    this.bld.dispose();
    this.roadR.dispose();
    this.ads.dispose();
    this.trees.dispose();
  }
}

