// The 3D view of the Bellevue world (state.world.mode === 'bellevue'): the
// real terrain and lakes, the real street network and light rail, and all
// real buildings, built once from the map (they never change), plus the
// sim's state on them (lit windows by occupancy), a few labels and the map's
// attribution. People and vehicles are drawn by the usual renderers; the
// WorldRenderer asks this view where they stand (surfaceAt).

import { type PickingInfo, Scene, Vector3 } from '@babylonjs/core';
import { bellevueMap } from '../../sim/bellevue/map';
import type { Simulation } from '../../sim/sim';
import type { Building, World } from '../../sim/types';
import { BellevueBuildings } from './buildings';
import { BellevueDetail } from './detail';
import { BellevueGround } from './ground';
import { BellevueRoads } from './roads';
import type { SceneLight } from './shaders';

/** Where the camera starts: over downtown Bellevue. */
export const BV_START = { x: 2850, y: 9500, radius: 1500 };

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
  private sim!: Simulation;
  /** Real building index -> the sim building standing for it (the tower, not its units). */
  private realToB = new Map<number, number>();
  private clock = 99;
  private readonly labelBox: HTMLDivElement;
  private readonly labels: Label[] = [];
  private readonly credit: HTMLDivElement;

  constructor(scene: Scene, world: World, sim: Simulation) {
    const m = bellevueMap();
    const t0 = performance.now();
    this.ground = new BellevueGround(scene, world, m);
    const t1 = performance.now();
    this.roads = new BellevueRoads(scene, m, this.ground);
    const t2 = performance.now();
    this.buildings = new BellevueBuildings(scene, m, this.ground);
    const t3 = performance.now();
    this.detail = new BellevueDetail(scene, m, this.ground, { buildings: this.buildings, roads: this.roads }, sim);
    this.buildMs = { ground: t1 - t0, roads: t2 - t1, buildings: t3 - t2, detail: performance.now() - t3 };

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

  setSim(sim: Simulation): void {
    this.sim = sim;
    this.realToB.clear();
    for (const b of sim.state.buildings) if (b.real !== undefined && b.host === undefined) this.realToB.set(b.real, b.id);
    this.clock = 99;
    this.detail?.setSim(sim);
  }

  /** Night lights from the sim: occupied homes and offices lit, empty ones dark. */
  private syncLights(): void {
    const ctx = this.sim.ctx;
    for (const b of this.sim.state.buildings) {
      if (b.real === undefined || b.host !== undefined) continue;
      if (!this.realToB.has(b.real)) this.realToB.set(b.real, b.id);
      this.buildings.setLit(b.real, lightOf(b, ctx.bById));
    }
    this.buildings.flush();
  }

  update(dt: number, l: SceneLight, hour: number, pix: number, radius: number, target: Vector3, project: (v: Vector3) => [number, number] | null): void {
    if ((this.clock += dt) > 3) {
      this.clock = 0;
      this.syncLights();
    }
    this.buildings.update(l, byHour(RES_HOURS, hour), byHour(OFF_HOURS, hour));
    this.detail.update(dt, l.night, hour, target, radius);
    this.buildings.hidden.flush();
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
    const d = this.detail.pickedId(pick);
    if (d >= 0) return d;
    const r = this.buildings.pickedReal(pick);
    if (r < 0) return -1;
    return this.realToB.get(r) ?? -1;
  }

  /** Meshes the glow layer skips (it would draw them all again at night just to hide the odd headlight behind them). */
  get flatMeshes() { return [...this.ground.meshes, ...this.roads.meshes, ...this.buildings.meshes]; }

  dispose(): void {
    this.detail.dispose();
    this.ground.dispose();
    this.roads.dispose();
    this.buildings.dispose();
    this.labelBox.remove();
    this.credit.remove();
  }
}

function lightOf(b: Building, byId: Map<number, Building>): number {
  switch (b.kind) {
    case 'house': case 'apartments': case 'tower': {
      if (!b.units.length) return 0.3;
      const full = b.units.filter((u) => u.tenant >= 0).length / b.units.length;
      return full > 0 ? 0.2 + 0.8 * full : 0.03;
    }
    case 'officetower': {
      const units = (b.hosted ?? []).map((id) => byId.get(id)).filter((u): u is Building => !!u);
      if (!units.length) return b.firm >= 0 ? 0.7 : 0.03;
      const used = units.filter((u) => u.firm >= 0).length / units.length;
      return used > 0 ? 0.2 + 0.8 * used : 0.02;
    }
    case 'hospital': case 'cityhall': return 0.8;
    default: return b.firm >= 0 ? 0.5 : 0.05;
  }
}
