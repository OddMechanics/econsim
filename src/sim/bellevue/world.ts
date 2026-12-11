import { useBellevueNames } from './names';
// The Bellevue world's ground and streets, from the real map (map.ts).
// The ground isn't saved with the city: it's rebuilt from the map file on load.

import { MAP, MAP_GENERATED } from '../config';
import { refreshTerritoryCols } from '../government';
import type { RoadEdge, RoadKind, RoadNode, SimState, TileKind, World } from '../types';
import { bellevueMap, type BellevueMap, type RealRoad } from './map';
import { TODAY, type BellevuePolicy } from './policy';

/** Point the map-wide constants at this world's map (a generated world or a real place). */
export function applyWorldMode(s: SimState): void {
  if (s.world.mode === 'bellevue') {
    MAP.min = 0;
    MAP.max = s.world.size * s.world.tile;
  } else {
    MAP.min = MAP_GENERATED.min;
    MAP.max = MAP_GENERATED.max;
  }
  if (s.bv) {
    // a city saved before a rule existed gets today's value for it (and its old "0 = no rent cap" means no cap)
    const old = s.bv.policy as Partial<BellevuePolicy>;
    if (old.payCap === undefined && old.rentCapPct === 0) old.rentCapPct = 30;
    s.bv.policy = { ...TODAY, ...old };
  }
  useBellevueNames(s.world.mode === 'bellevue' ? s : null);
  refreshTerritoryCols();
}

/** The ground: real heights, the lakes, woods and parks. */
export function buildBellevueWorld(m: BellevueMap = bellevueMap(), seed = 1): World {
  const n = m.n, N = n * n;
  const zeros = () => new Float32Array(N) as unknown as number[];
  const height = new Float32Array(N);
  const kind = new Array<TileKind>(N);
  for (let i = 0; i < N; i++) {
    const w = m.water[i];
    height[i] = w === 1 ? -1.5 : m.height[i] / 10;
    const lu = m.landuse[i];
    kind[i] = w === 1 ? 'water' : w === 2 || lu === 7 ? 'forest' : 'grass';
  }
  return {
    size: n, tile: m.tile, height: height as unknown as number[], kind,
    fertility: zeros(), wood: zeros(), stone: zeros(), clay: zeros(), ore: zeros(), forage: zeros(), fish: zeros(),
    forageCap: zeros(), fishCap: zeros(), oreCap: zeros(), clayCap: zeros(), used: zeros(), ver: 0, seed, mode: 'bellevue',
  };
}

/** How a real road becomes a street in the sim: its kind and asphalt width (m). */
export function roadKindOf(r: RealRoad): { kind: RoadKind; width: number } {
  const lanes = r.lanes || 0;
  switch (r.cls) {
    case 0: return { kind: 'freeway', width: Math.max(3, lanes || 3) * 3.6 + 2 }; // one carriageway
    case 1: return { kind: 'freeway', width: Math.max(1, lanes || 1) * 3.6 + 1.5 }; // a ramp
    case 2: return { kind: 'avenue', width: Math.max(4, lanes || 4) * 3.3 };
    case 3: return { kind: 'avenue', width: Math.max(2, lanes || 3) * 3.3 + 1 };
    case 4: return { kind: 'street', width: 8 };
    default: return { kind: 'street', width: 6.5 };
  }
}

/** Lay the real street network into the city (ids from `nextId`). Returns the node ids by map index. */
export function layRealRoads(s: SimState, m: BellevueMap = bellevueMap()): Map<number, RoadNode> {
  const made = new Map<number, RoadNode>();
  const node = (i: number): RoadNode => {
    let n = made.get(i);
    if (!n) {
      n = { id: s.nextId++, x: m.nodes[2 * i], y: m.nodes[2 * i + 1], edges: [] };
      made.set(i, n);
      s.roads.nodes.push(n);
    }
    return n;
  };
  for (const r of m.roads) {
    const len = Math.hypot(m.nodes[2 * r.b] - m.nodes[2 * r.a], m.nodes[2 * r.b + 1] - m.nodes[2 * r.a + 1]);
    if (len < 0.5) continue;
    const A = node(r.a), B = node(r.b);
    const { kind, width } = roadKindOf(r);
    const e: RoadEdge = { id: s.nextId++, a: A.id, b: B.id, kind, width, len, name: r.name || undefined, ...(r.bridge ? { bridge: true } : {}) };
    A.edges.push(e.id);
    B.edges.push(e.id);
    s.roads.edges.push(e);
  }
  s.roads.ver++;
  return made;
}
