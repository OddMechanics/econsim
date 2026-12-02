// The real map of Bellevue, Washington: built offline from OpenStreetMap and
// elevation tiles by scripts/bellevue/build_map.py into public/data/bellevue.json.
// The browser fetches it once; Node tests read it from disk. Everything here is
// static (it never changes while the city runs), so saves leave it out and
// rebuild what they need from it.
//
// Coordinates are metres east (x) and north (y) of the map's south-west
// corner. Map data (c) OpenStreetMap contributors (ODbL).

export interface RealBuilding {
  i: number; // index in the file
  x: number; y: number; angle: number; w: number; d: number;
  levels: number; // 0 = unknown
  type: RealType;
  name: string;
  inCity: boolean;
  area: number; // footprint, m²
}

export type RealType = 'house' | 'flats' | 'office' | 'retail' | 'industry' | 'civic' | 'school' | 'hospital' | 'hotel' | 'garage' | 'other' | 'church' | 'shed';
const TYPES: RealType[] = ['house', 'flats', 'office', 'retail', 'industry', 'civic', 'school', 'hospital', 'hotel', 'garage', 'other', 'church', 'shed'];

export type LandUse = 'none' | 'house' | 'flats' | 'office' | 'retail' | 'industry' | 'park' | 'forest' | 'golf' | 'civic' | 'cemetery' | 'rail';
const LANDUSE: LandUse[] = ['none', 'house', 'flats', 'office', 'retail', 'industry', 'park', 'forest', 'golf', 'civic', 'cemetery', 'rail'];

/** Road classes in the file: freeway, freeway ramp, primary, secondary, tertiary, local street. */
export type RoadClass = 0 | 1 | 2 | 3 | 4 | 5;

export interface RealRoad { a: number; b: number; cls: RoadClass; name: string; lanes: number; bridge: boolean; tunnel: boolean; oneway: boolean }

export interface BellevueMap {
  attribution: string;
  origin: { lon: number; lat: number; mx: number; my: number };
  size: number; // square map side (m)
  tile: number; // grid cell (m)
  n: number; // grid cells per side
  height: Int16Array; // decimetres above Lake Washington (water: -15)
  water: Uint8Array; // 1 water, 2 marsh
  landuse: Uint8Array; // LANDUSE index
  city: Uint8Array; // 1 inside the city limits
  boundary: number[][][]; // polygons: [outer ring [x,y,x,y…], holes…]
  waterPolys: number[][][];
  nodes: Float32Array; // x,y pairs
  roads: RealRoad[];
  buildings: RealBuilding[];
  rail: number[][]; // light rail polylines
  stations: { name: string; x: number; y: number; light: boolean }[];
  pois: { name: string; kind: string; x: number; y: number; operator: string }[];
  lakes: { name: string; x: number; y: number }[];
  /** Real businesses from OpenStreetMap: [name, category, x, y] (restaurant, store, dealer, bank, clinic, office, tech). */
  businesses: [string, string, number, number][];
}

let current: BellevueMap | null = null;

export function bellevueMap(): BellevueMap {
  if (!current) throw new Error('The Bellevue map has not been loaded.');
  return current;
}

export function hasBellevueMap(): boolean {
  return !!current;
}

function bytes(b64: string): Uint8Array {
  if (typeof atob === 'function') {
    const s = atob(b64);
    const out = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
    return out;
  }
  // Node
  const B = (globalThis as unknown as { Buffer: { from(s: string, enc: string): Uint8Array } }).Buffer;
  return new Uint8Array(B.from(b64, 'base64'));
}

/** Decode the JSON file's contents (as parsed) into the map. */
export function setBellevueMap(raw: Record<string, unknown>): BellevueMap {
  const r = raw as {
    attribution: string; origin: BellevueMap['origin']; size: number; tile: number; n: number;
    height: string; water: string; landuse: string; city: string; boundary: number[][][]; waterPolys: number[][][];
    roads: { nodes: number[]; edges: number[] }; names: string[];
    buildings: { rows: number[] }; rail: number[][]; stations: BellevueMap['stations']; pois: BellevueMap['pois']; lakes: BellevueMap['lakes']; businesses?: BellevueMap['businesses'];
  };
  const hb = bytes(r.height);
  const roads: RealRoad[] = [];
  const e = r.roads.edges;
  for (let i = 0; i < e.length; i += 7) {
    roads.push({ a: e[i], b: e[i + 1], cls: e[i + 2] as RoadClass, name: r.names[e[i + 3]] ?? '', lanes: e[i + 4], bridge: e[i + 5] === 1, tunnel: e[i + 5] === 2, oneway: e[i + 6] === 1 });
  }
  const buildings: RealBuilding[] = [];
  const b = r.buildings.rows;
  for (let i = 0, k = 0; i < b.length; i += 10, k++) {
    buildings.push({ i: k, x: b[i], y: b[i + 1], angle: b[i + 2], w: b[i + 3], d: b[i + 4], levels: b[i + 5], type: TYPES[b[i + 6]] ?? 'other', name: b[i + 7] ? r.names[b[i + 7]] : '', inCity: b[i + 8] === 1, area: b[i + 9] });
  }
  current = {
    attribution: r.attribution, origin: r.origin, size: r.size, tile: r.tile, n: r.n,
    height: new Int16Array(hb.buffer, hb.byteOffset, hb.byteLength / 2),
    water: bytes(r.water), landuse: bytes(r.landuse), city: bytes(r.city),
    boundary: r.boundary, waterPolys: r.waterPolys,
    nodes: Float32Array.from(r.roads.nodes), roads, buildings,
    rail: r.rail, stations: r.stations, pois: r.pois, lakes: r.lakes, businesses: r.businesses ?? [],
  };
  return current;
}

/** Fetch the map in the browser (once). */
export async function loadBellevueMap(url: string): Promise<BellevueMap> {
  if (current) return current;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Couldn't load the Bellevue map (${res.status}).`);
  return setBellevueMap(await res.json());
}

/** Land use at a point (grid cell). */
export function landUseAt(m: BellevueMap, x: number, y: number): LandUse {
  const i = Math.floor(x / m.tile), j = Math.floor(y / m.tile);
  if (i < 0 || j < 0 || i >= m.n || j >= m.n) return 'none';
  return LANDUSE[m.landuse[j * m.n + i]] ?? 'none';
}

/** Inside Bellevue's city limits? */
export function inCityLimits(m: BellevueMap, x: number, y: number): boolean {
  const i = Math.floor(x / m.tile), j = Math.floor(y / m.tile);
  if (i < 0 || j < 0 || i >= m.n || j >= m.n) return false;
  return m.city[j * m.n + i] === 1;
}

/** Longitude/latitude of a map point (for labels and debugging). */
export function lonLat(m: BellevueMap, x: number, y: number): [number, number] {
  return [m.origin.lon + x / m.origin.mx, m.origin.lat + y / m.origin.my];
}
