// The 3D view of the Bellevue world (state.world.mode === 'bellevue'): the
// real terrain and lakes, the real street network and light rail, and all
// real buildings, built once from the map (they never change), plus the
// city model's state on them (lit windows by occupancy, empty shops and
// offices, upkeep, map overlays), traffic on the streets, a few labels and the
// map's attribution. There are no people to draw: the city model has none.

import { type PickingInfo, Scene, Vector3 } from '@babylonjs/core';
import { lookOf, lookVersion, overlayColor, type Overlay } from '../../sim/bellevue/city/look';
import { bellevueMap, type BellevueMap } from '../../sim/bellevue/map';
import type { SimView } from '../simView';
import type { Building, World } from '../../sim/types';
import { BellevueTraffic } from './traffic';
import { BellevueBuildings } from './buildings';
import { BellevueDetail } from './detail';
import { BellevueGround } from './ground';
import { BellevueRoads } from './roads';
import type { SceneLight } from './shaders';

/** Where the camera starts: over downtown Bellevue. */
export const BV_START = { x: 2850, y: 9500, radius: 1500 };

/** Buildings whose state is refreshed a frame (the whole city takes a few frames). */
const LOOKS_PER_FRAME = 12000;

/** How many of a building's windows are lit by the hour: homes, offices (0..24, linear between). */
const RES_HOURS = [0.3, 0.22, 0.18, 0.16, 0.2, 0.35, 0.6, 0.7, 0.5, 0.4, 0.4, 0.4, 0.4, 0.4, 0.4, 0.45, 0.55, 0.8, 0.95, 1, 1, 0.95, 0.75, 0.5];
const OFF_HOURS = [0.1, 0.08, 0.08, 0.08, 0.1, 0.2, 0.5, 0.85, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0.95, 0.75, 0.5, 0.35, 0.25, 0.16, 0.12];
const byHour = (t: number[], h: number) => { const i = Math.floor(h) % 24, f = h - Math.floor(h); return t[i] + (t[(i + 1) % 24] - t[i]) * f; };

interface Label { el: HTMLDivElement; p: Vector3; min: number; max: number }

export class BellevueView {
  readonly ground: BellevueGround;
  readonly roads: BellevueRoads;
  readonly buildings: BellevueBuildings;
  /** The made-up world's detailed renderers, near the camera. */
  readonly detail: BellevueDetail;
  /** Anonymous cars on the streets, as many as the city model says at the hour. */
  readonly traffic: BellevueTraffic;
  private readonly m: BellevueMap;
  private sim!: SimView;
  /** The map overlay shown on the buildings. */
  private overlay: Overlay = 'none';
  /** The month (lookVersion) and overlay the building states were last refreshed for, and the next building to refresh (-1 done). */
  private looksFor = '';
  private lookAt = -1;
  /** Each real building's state this month (for the detailed buildings near the camera too). */
  readonly occupied: Float32Array;
  readonly condition: Float32Array;
  readonly empty: Uint8Array;
  /** Real building index -> the sim building standing for it (the tower, not its units). */
  private realToB = new Map<number, number>();
  private readonly labelBox: HTMLDivElement;
  private readonly labels: Label[] = [];
  private readonly credit: HTMLDivElement;

  constructor(scene: Scene, world: World, sim: SimView) {
    const m = bellevueMap();
    this.m = m;
    this.occupied = new Float32Array(m.buildings.length).fill(0.6);
    this.condition = new Float32Array(m.buildings.length).fill(1);
    this.empty = new Uint8Array(m.buildings.length);
    const t0 = performance.now();
    this.ground = new BellevueGround(scene, world, m);
    const t1 = performance.now();
    this.roads = new BellevueRoads(scene, m, this.ground);
    const t2 = performance.now();
    this.buildings = new BellevueBuildings(scene, m, this.ground);
    const t3 = performance.now();
    this.detail = new BellevueDetail(scene, m, this.ground, { buildings: this.buildings, roads: this.roads }, sim, this);
    const t4 = performance.now();
    this.traffic = new BellevueTraffic(scene, m, this.roads, this.ground);
    this.buildMs = { ground: t1 - t0, roads: t2 - t1, buildings: t3 - t2, detail: t4 - t3, traffic: performance.now() - t4 };

    this.labelBox = document.createElement('div');
    this.labelBox.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;z-index:2;pointer-events:none;';
    document.body.appendChild(this.labelBox);
    const label = (text: string, x: number, y: number, z: number, lake: boolean, min: number, max: number) => {
      const el = document.createElement('div');
      el.textContent = lake ? text : '● ' + text;
      el.style.cssText = 'position:absolute;left:0;top:0;white-space:nowrap;font:11px/1.2 system-ui,sans-serif;letter-spacing:0.02em;'
        + 'text-shadow:0 1px 2px rgba(0,0,0,0.55);display:none;' + (lake ? 'font-style:italic;color:#e4f0fb;font-size:12px;' : 'color:#f4f4f0;');
      this.labelBox.appendChild(el);
      this.labels.push({ el, p: new Vector3(x, z, y), min, max });
    };
    for (const l of m.lakes) label(l.name, l.x, l.y, this.ground.groundY(l.x, l.y) + 2, true, 700, 1e9);
    for (const s of m.stations) if (s.light) label(s.name, s.x, s.y, this.ground.groundY(s.x, s.y) + 10, false, 250, 14000);

    this.credit = document.createElement('div');
    this.credit.style.cssText = 'position:fixed;right:8px;bottom:4px;z-index:5;font:10px/1.4 system-ui,sans-serif;color:rgba(255,255,255,0.88);'
      + 'background:rgba(0,0,0,0.28);padding:1px 6px;border-radius:4px;pointer-events:auto;';
    this.credit.innerHTML = 'Map data © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener" style="color:inherit">OpenStreetMap</a> contributors (ODbL) · Elevation: AWS Terrain Tiles (USGS 3DEP)';
    document.body.appendChild(this.credit);
    this.setSim(sim);
  }

  /** How long building each part took (ms). */
  readonly buildMs: Record<string, number>;

  setSim(sim: SimView): void {
    this.sim = sim;
    this.realToB.clear();
    for (const b of sim.state.buildings) if (b.real !== undefined && b.host === undefined) this.realToB.set(b.real, b.id);
    this.looksFor = '';
    this.detail?.setSim(sim);
  }

  /** Tint the buildings by a map overlay ('none': their own looks). */
  setOverlay(mode: Overlay): void {
    if (mode === this.overlay) return;
    this.overlay = mode;
    this.detail.overlay = mode !== 'none';
  }

  get overlayMode(): Overlay { return this.overlay; }

  /**
   * The buildings' state from the city model (lookOf): refreshed when the month or the overlay changes, a
   * slice of the city a frame. Night lights follow how much of a building is in use; empty shops and offices
   * go dark (a named business that closed too); upkeep shows on the walls.
   */
  private syncLooks(): void {
    const s = this.sim.state;
    const key = `${lookVersion(s)}|${this.overlay}`;
    if (key !== this.looksFor) { this.looksFor = key; this.lookAt = 0; }
    if (this.lookAt < 0) return;
    const ctx = this.sim.ctx, bs = this.m.buildings, st = this.buildings.states, mode = this.overlay;
    const end = Math.min(bs.length, this.lookAt + LOOKS_PER_FRAME);
    for (let i = this.lookAt; i < end; i++) {
      const rb = bs[i];
      const look = lookOf(s, rb);
      const bid = this.realToB.get(rb.i);
      const b = bid !== undefined ? ctx.bById.get(bid) : undefined;
      const closed = !!b && b.firm >= 0 && !!ctx.fById.get(b.firm)?.closed;
      const empty = look.empty || closed;
      const occ = empty ? 0 : look.occupied;
      this.occupied[i] = occ;
      this.condition[i] = look.condition;
      this.empty[i] = empty ? 1 : 0;
      st.set(i, occ <= 0.001 ? 0 : 0.12 + 0.88 * occ, look.condition, empty);
      st.overlay(i, mode === 'none' ? null : overlayColor({ ...look, occupied: occ, empty }, rb, mode));
    }
    this.lookAt = end >= bs.length ? -1 : end;
  }

  /**
   * Once a frame. `dt`: real seconds since the last; `hour`: the hour of the day (0..24); `moving`: whether the
   * game runs (traffic stands still while it's paused).
   */
  update(dt: number, l: SceneLight, hour: number, pix: number, radius: number, target: Vector3, project: (v: Vector3) => [number, number] | null, moving = true): void {
    this.syncLooks();
    this.traffic.update(dt, this.sim.state, hour, l, pix, moving);
    this.buildings.update(l, byHour(RES_HOURS, hour), byHour(OFF_HOURS, hour));
    this.detail.update(dt, l.night, hour, target, radius);
    this.buildings.hidden.flush();
    this.buildings.states.flush();
    this.roads.update(l, pix);
    for (const lb of this.labels) {
      const show = radius >= lb.min && radius <= lb.max;
      const sp = show ? project(lb.p) : null;
      if (!sp) { if (lb.el.style.display !== 'none') lb.el.style.display = 'none'; continue; }
      lb.el.style.display = 'block';
      lb.el.style.transform = `translate(${sp[0].toFixed(1)}px, ${sp[1].toFixed(1)}px) translate(-50%, -100%)`;
    }
  }

  groundY(x: number, y: number): number { return this.ground.groundY(x, y); }

  surfaceAt(x: number, y: number, heading?: number): number { return this.roads.surfaceAt(x, y, heading); }

  /** The sim building a pick hit, or -1. */
  pickedBuilding(pick: PickingInfo): number {
    const hit = this.pickedReal(pick);
    return hit?.building?.id ?? -1;
  }

  /** The real building a pick hit (box or detailed), and the sim's building there if there is one. */
  pickedReal(pick: PickingInfo): { real: number; building: Building | null } | null {
    let r = this.detail.pickedReal(pick);
    if (r < 0) r = this.buildings.pickedReal(pick);
    if (r < 0) return null;
    const id = this.realToB.get(r);
    return { real: r, building: (id !== undefined ? this.sim.ctx.bById.get(id) : undefined) ?? null };
  }

  /** Meshes the glow layer skips (it would draw them all again at night just to hide the odd headlight behind them). */
  get flatMeshes() { return [...this.ground.meshes, ...this.roads.meshes, ...this.buildings.meshes, this.traffic.mesh]; }

  dispose(): void {
    this.traffic.dispose();
    this.detail.dispose();
    this.ground.dispose();
    this.roads.dispose();
    this.buildings.dispose();
    this.labelBox.remove();
    this.credit.remove();
  }
}
