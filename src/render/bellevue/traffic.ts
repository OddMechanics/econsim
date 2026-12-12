// Traffic on Bellevue's real streets: anonymous cars, as many as the city
// model says are on the roads at the hour (trafficDensity: cars per km per
// lane, by road class). There are no trips and no drivers. Roads are joined
// into long stretches (chains) that run straight on through intersections;
// each lane of a chain carries evenly spaced slots moving at the lane's speed,
// and a slot holds a car or not by a fixed draw against the density. That
// draw is made again only where the car enters a block (an intersection, as if
// it turned in) or starts over at the chain's end, so cars never pop up or
// vanish in the middle of a block, and a quiet hour empties the streets one
// intersection at a time.
//
// Far cars are one mesh: its vertex shader places every car from data
// textures (the chains' sample points, each lane's progress, the density's
// recent history), so the CPU does next to nothing per car, and cars out of
// view or past the far distance collapse to nothing. Within a few hundred
// metres of the camera the same cars are drawn by the VehicleRenderer
// instead (wheels, headlight cones); a hide mask keeps the two from both
// drawing one car. Cars are never smaller than about a pixel (they'd
// twinkle); at night, far away, they're points of light: white coming
// towards the camera, red going away.

import { Constants, Effect, Mesh, RawTexture, Scene, ShaderMaterial, Texture, Vector2, Vector4, VertexData } from '@babylonjs/core';
import type { Vector3 } from '@babylonjs/core';
import { trafficDensity } from '../../sim/bellevue/city/look';
import type { BellevueMap } from '../../sim/bellevue/map';
import type { SimState } from '../../sim/types';
import { carInto } from '../palette';
import type { VehicleVisual } from '../vehicles';
import type { BellevueGround } from './ground';
import type { BellevueRoads } from './roads';
import { HideMask, LIGHT_GLSL, LIGHT_UNIFORMS, setLight, type SceneLight } from './shaders';

/** Sample spacing along a chain (m): a power of two, so the shader divides exactly as the CPU does. */
const STEP = 8;
/** Density history bins per class (about a second of driving each). */
const HIST = 1024;
/** Texels per row of the data textures. */
const TW = 2048, LW = 1024;
/** Classes: freeway, freeway ramp, arterial, street. */
const classOf = (cls: number): number => (cls === 0 ? 0 : cls === 1 ? 1 : cls <= 3 ? 2 : 3);
/** The most cars per km per lane (slots); the density says how many of them hold a car. */
const SLOTS_PER_KM = [60, 30, 28, 3.2];
/** Top speeds (m/s): 60 mph, 38 mph, 30 mph, 20 mph. */
const VMAX = [27, 17, 13.4, 9];
/** Shoulders (m) each side of a freeway or ramp, outside its lanes. */
const SHOULDER = [1, 0.75, 0, 0];
/** Vehicles: van and truck shares by class. */
const VANS = [0.06, 0.05, 0.06, 0.04], TRUCKS = [0.08, 0.05, 0.025, 0];
/** Cars this close are drawn by the VehicleRenderer (m, in / out). */
const NEAR = { in: 240, out: 280 };
/** Far cars are drawn out to (m). */
const FAR = 14000;
const NEAR_CELL = 128;

function hash(i: number, s: number): number {
  let h = (i * 374761393 + s * 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** The slot/lap draw, exactly as the shader makes it (32-bit integer math, rounded to a float). */
function drawOf(slot: number, lap: number): number {
  let h = (Math.imul(slot, 374761393) + Math.imul(lap, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return Math.fround((h >>> 0) / 4294967296);
}

const fmod = (x: number, p: number): number => x - p * Math.floor(x / p);

Effect.ShadersStore['bvTrafficVertexShader'] = /* glsl */ `
precision highp float;
precision highp int;
attribute vec3 position;
attribute vec3 normal;
attribute float part;
attribute vec4 iLane; // first sample, chain length, across (share of the half width), direction
attribute vec4 iSlot; // lane, phase, slot, class + 4 kind
attribute vec4 iCol;  // body colour, lane speed factor
uniform mat4 viewProjection;
uniform vec3 uCam;
uniform float uPix;
uniform float uFar;
uniform sampler2D uSamp;
uniform vec2 uSampSize;
uniform sampler2D uLane;
uniform vec2 uLaneSize;
uniform sampler2D uHist;
uniform sampler2D uHide;
uniform vec2 uHideSize;
uniform vec4 uOdo;
uniform vec4 uBin;
varying vec3 vPos;
varying vec3 vNor;
varying vec3 vLoc;
varying vec3 vMN;
varying vec4 vCol;
varying vec2 vLook;
const float STEP = ${STEP}.0;
const float HIST = ${HIST}.0;
vec4 fetch(sampler2D t, vec2 size, float i) {
  return texture2D(t, vec2((mod(i, size.x) + 0.5) / size.x, (floor(i / size.x) + 0.5) / size.y));
}
float draw(float a, float b) {
  uint h = uint(a) * 374761393u + uint(b) * 668265263u;
  h = (h ^ (h >> 13u)) * 1274126177u;
  h = h ^ (h >> 16u);
  return float(h) / 4294967296.0;
}
void hide() { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); vPos = vec3(0.0); vNor = vec3(0.0, 1.0, 0.0); vLoc = vec3(0.0); vMN = vec3(0.0); vCol = vec4(0.0); vLook = vec2(0.0); }
void main() {
  // where the slot is along its lane, and which lap it's on
  vec4 ln = fetch(uLane, uLaneSize, iSlot.x);
  float L = iLane.y;
  float u = iSlot.y + ln.x;
  float lap = ln.y;
  if (u >= L) { u -= L; lap += 1.0; }
  float dir = iLane.w;
  float s = dir > 0.0 ? u : L - u;
  float i = min(floor(s / STEP), ceil(L / STEP) - 1.0);
  float base = iLane.x;
  vec4 a0 = fetch(uSamp, uSampSize, (base + i) * 2.0);
  // out of reach or out of view (by the sample point, with room for the lane and the car)
  vec3 rough = vec3(a0.x, a0.z, a0.y);
  vec4 cp = viewProjection * vec4(rough, 1.0);
  float m = 0.06 * abs(cp.w) + 60.0;
  if (length(rough - uCam) > uFar || cp.w < -60.0 || abs(cp.x) > cp.w + m || abs(cp.y) > cp.w + m) { hide(); return; }
  // a car in it this time round: the draw against the density when it entered this block
  float pk = a0.w;
  float dp = mod(pk, 4096.0), dn = floor(pk / 4096.0);
  float since = dir > 0.0 ? s - (i - dp) * STEP : min((i + dn) * STEP, L) - s;
  float cls = mod(iSlot.w, 4.0);
  float odo = cls < 0.5 ? uOdo.x : cls < 1.5 ? uOdo.y : cls < 2.5 ? uOdo.z : uOdo.w;
  float bin = cls < 0.5 ? uBin.x : cls < 1.5 ? uBin.y : cls < 2.5 ? uBin.z : uBin.w;
  float k = min(floor(mod(odo - since / iCol.w, HIST * bin) / bin), HIST - 1.0);
  float share = texture2D(uHist, vec2((k + 0.5) / HIST, (cls + 0.5) / 4.0)).r;
  if (draw(iSlot.z, lap) >= share) { hide(); return; }
  // drawn in detail near the camera
  vec2 huv = vec2((mod(iSlot.z, uHideSize.x) + 0.5) / uHideSize.x, (floor(iSlot.z / uHideSize.x) + 0.5) / uHideSize.y);
  if (texture2D(uHide, huv).r > 0.5) { hide(); return; }
  // on the lane: between two samples, across by the lane's share of the half width
  vec4 a1 = fetch(uSamp, uSampSize, (base + i) * 2.0 + 1.0);
  vec4 b0 = fetch(uSamp, uSampSize, (base + i + 1.0) * 2.0);
  vec4 b1 = fetch(uSamp, uSampSize, (base + i + 1.0) * 2.0 + 1.0);
  float s0 = i * STEP, s1 = min(s0 + STEP, L);
  float t = clamp((s - s0) / max(s1 - s0, 0.001), 0.0, 1.0);
  float la = iLane.z * a1.z, lb = iLane.z * b1.z;
  vec2 c = mix(a0.xy + a1.xy * la, b0.xy + b1.xy * lb, t);
  float h = mix(a0.z + a1.w * la, b0.z + b1.w * lb, t);
  vec2 nn = normalize(mix(a1.xy, b1.xy, t));
  vec2 fwd = vec2(nn.y, -nn.x) * dir;
  vec3 f3 = vec3(fwd.x, 0.0, fwd.y);
  vec3 r3 = vec3(fwd.y, 0.0, -fwd.x);
  vec3 ctr = vec3(c.x, h, c.y);
  // never thinner than about a pixel; grown in and out at the ends of its road
  float kind = floor(iSlot.w / 4.0);
  vec3 dim = kind < 0.5 ? vec3(1.0) : kind < 1.5 ? vec3(1.11, 1.7, 1.4) : vec3(1.36, 2.3, 1.77);
  float d = length(ctr - uCam);
  float foot = d * uPix / 0.75; // metres a pixel spans there
  float sc = clamp(foot * 0.72, 1.0, 4.0);
  float ends = smoothstep(0.0, 6.0, u) * smoothstep(0.0, 6.0, L - u);
  vec3 lp = position * dim * sc * ends;
  vec3 wp = ctr + r3 * lp.x + vec3(0.0, lp.y, 0.0) + f3 * lp.z;
  // the roads are drawn pulled towards the camera (a polygon offset, so they never flicker against the
  // ground): pull the car further, along its own line of sight (it stays where it is on screen)
  float sinA = clamp((uCam.y - ctr.y) / max(d, 1.0), 0.02, 1.0);
  float tanA = sinA / sqrt(max(1e-4, 1.0 - sinA * sinA));
  float bias = min(3.0 * foot / tanA + 1.3 * 1.5 * dim.y * sc / sinA + 1.0, 0.04 * d + 6.0);
  gl_Position = viewProjection * vec4(wp + normalize(uCam - wp) * bias, 1.0);
  vPos = wp;
  vNor = r3 * normal.x + vec3(0.0, normal.y, 0.0) + f3 * normal.z;
  vLoc = position;
  vMN = normal;
  vCol = vec4(iCol.rgb, part);
  vLook = vec2(smoothstep(0.3, 1.1, foot), dot(f3, normalize(uCam - ctr)));
}
`;

Effect.ShadersStore['bvTrafficFragmentShader'] = /* glsl */ `
precision highp float;
varying vec3 vPos;
varying vec3 vNor;
varying vec3 vLoc;
varying vec3 vMN;
varying vec4 vCol;
varying vec2 vLook;
${LIGHT_GLSL}
void main() {
  vec3 n = normalize(vNor);
  vec3 light = uSunCol * max(dot(n, -uSunDir), 0.0) + mix(uGround, uSky, 0.64 + 0.36 * dot(n, uHemiDir));
  vec3 col = vCol.rgb;
  vec3 em = vec3(0.0);
  if (vCol.a > 0.5 && abs(vMN.y) < 0.5) col = vec3(0.09, 0.1, 0.12) + 0.18 * uSky; // windows
  float ax = abs(vLoc.x);
  float lamp = (1.0 - step(0.5, vCol.a)) * step(0.5, ax) * step(ax, 0.84) * step(0.46, vLoc.y) * step(vLoc.y, 0.72);
  if (vMN.z > 0.5 && lamp > 0.5) { col = vec3(0.9, 0.9, 0.86); em = vec3(1.5, 1.42, 1.2) * uNight; }
  if (vMN.z < -0.5 && lamp > 0.5) { col = vec3(0.5, 0.05, 0.04); em = vec3(1.2, 0.07, 0.04) * uNight; }
  vec3 c = col * light + em;
  // far away at night: a point of light, white coming towards the camera, red going away
  vec3 dot_ = mix(vec3(0.95, 0.1, 0.05), vec3(1.2, 1.1, 0.85), smoothstep(-0.15, 0.15, vLook.y));
  c = mix(c, dot_, vLook.x * uNight * 0.85);
  gl_FragColor = vec4(fogged(c, vPos), 1.0);
}
`;

/** The far cars' model: a body and a cabin (x right, y up, z forward; m), and which part each vertex is (0 body, 1 cabin). */
function carMesh(scene: Scene): Mesh {
  const pos: number[] = [], nor: number[] = [], part: number[] = [], idx: number[] = [];
  const box = (x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, p: number) => {
    // five faces (no bottom)
    const faces: [number[], number[]][] = [
      [[x0, y1, z0, x1, y1, z0, x1, y1, z1, x0, y1, z1], [0, 1, 0]],
      [[x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1, z1], [0, 0, 1]],
      [[x1, y0, z0, x0, y0, z0, x0, y1, z0, x1, y1, z0], [0, 0, -1]],
      [[x1, y0, z1, x1, y0, z0, x1, y1, z0, x1, y1, z1], [1, 0, 0]],
      [[x0, y0, z0, x0, y0, z1, x0, y1, z1, x0, y1, z0], [-1, 0, 0]],
    ];
    for (const [v, n] of faces) {
      const b = pos.length / 3;
      pos.push(...v);
      for (let k = 0; k < 4; k++) { nor.push(...n); part.push(p); }
      idx.push(b, b + 1, b + 2, b, b + 2, b + 3);
    }
  };
  box(-0.9, 0.9, 0.2, 0.86, -2.15, 2.15, 0);
  box(-0.8, 0.8, 0.86, 1.46, -1.3, 0.85, 1);
  const m = new Mesh('bvTraffic', scene);
  const vd = new VertexData();
  vd.positions = pos; vd.normals = nor; vd.indices = idx;
  vd.applyToMesh(m, false);
  m.setVerticesData('part', part, false, 1);
  return m;
}

interface NearCar { v: VehicleVisual; seen: number }

export class BellevueTraffic {
  readonly mesh: Mesh;
  private readonly mat: ShaderMaterial;
  // chains
  private readonly chainBase: Int32Array;
  private readonly chainLen: Float32Array;
  // samples: two texels each (x, y, h, block packing), (normal x, y, lane half width, cross slope)
  private readonly samp: Float32Array;
  // lanes
  private readonly laneChain: Int32Array;
  private readonly laneAcross: Float32Array;
  private readonly laneDir: Int8Array;
  private readonly laneF: Float32Array;
  private readonly laneCls: Uint8Array;
  private readonly laneSlot0: Int32Array;
  private readonly laneSlots: Int32Array;
  private readonly laneData: Float32Array;
  private readonly laneTex: RawTexture;
  private readonly sampTex: RawTexture;
  private readonly chainLanes: number[][];
  // slots
  private readonly slotPhase: Float32Array;
  private readonly slotKind: Uint8Array;
  private readonly slotHue: Float32Array;
  readonly slots: number;
  private readonly hide: HideMask;
  // density
  private readonly hist: Float32Array;
  private readonly histTex: RawTexture;
  private readonly odo = [0, 0, 0, 0];
  private readonly bins = [0, 0, 0, 0];
  private readonly binLen = VMAX.map((v) => v * 1);
  private readonly share = [0, 0, 0, 0];
  /** The odometers as the shader gets them (mod the history's length). */
  private readonly odoW = [0, 0, 0, 0];
  private histDirty = true;
  private readonly speed = [...VMAX];
  private started = false;
  // near the camera
  private readonly cells = new Map<number, number[]>();
  private readonly gw: number;
  private readonly near = new Map<number, NearCar>();
  private frame = 0;
  /** The cars near the camera this frame, for the VehicleRenderer. */
  readonly nearCars: VehicleVisual[] = [];
  private readonly odoU = new Vector4();
  private readonly binU = new Vector4();

  constructor(private readonly scene: Scene, m: BellevueMap, private readonly roads: BellevueRoads, private readonly ground: BellevueGround) {
    const R = m.roads, N = m.nodes, E = R.length, nN = N.length / 2;
    // the roads at each node (no tunnels: they're not drawn)
    const adj: number[][] = Array.from({ length: nN }, () => []);
    const lenOf = new Float64Array(E);
    for (let e = 0; e < E; e++) {
      const r = R[e];
      lenOf[e] = Math.hypot(N[2 * r.b] - N[2 * r.a], N[2 * r.b + 1] - N[2 * r.a + 1]);
      if (r.tunnel || lenOf[e] < 0.01) continue;
      adj[r.a].push(e);
      if (r.b !== r.a) adj[r.b].push(e);
    }
    /** Unit direction leaving node n along road e. */
    const away = (e: number, n: number): [number, number] => {
      const r = R[e], o = r.a === n ? r.b : r.a;
      return [(N[2 * o] - N[2 * n]) / lenOf[e], (N[2 * o + 1] - N[2 * n + 1]) / lenOf[e]];
    };
    // chains: from the longest roads of each class, on through nodes to the road straightest ahead
    const order = [...Array(E).keys()].filter((e) => !R[e].tunnel && lenOf[e] >= 0.01)
      .sort((a, b) => classOf(R[a].cls) - classOf(R[b].cls) || lenOf[b] - lenOf[a]);
    const used = new Uint8Array(E);
    const chains: { nodes: number[]; edges: number[]; cls: number; oneway: boolean; lanes: number }[] = [];
    for (const e0 of order) {
      if (used[e0]) continue;
      used[e0] = 1;
      const r0 = R[e0], k = classOf(r0.cls), one = r0.oneway;
      const grow = (from: number, dx: number, dy: number, forward: boolean): [number[], number[]] => {
        const ns: number[] = [], es: number[] = [];
        let n = from;
        for (;;) {
          let best = -1, bc = -2;
          const lim = adj[n].length === 2 ? Math.cos(1.4) : Math.cos(0.75);
          for (const e2 of adj[n]) {
            if (used[e2]) continue;
            const r2 = R[e2];
            if (classOf(r2.cls) !== k || r2.oneway !== one) continue;
            if (one && (forward ? r2.a !== n : r2.b !== n)) continue;
            const [ux, uy] = away(e2, n);
            const c = ux * dx + uy * dy;
            if (c > bc && c >= lim) { bc = c; best = e2; }
          }
          if (best < 0) break;
          used[best] = 1;
          const [ux, uy] = away(best, n);
          dx = ux; dy = uy;
          n = R[best].a === n ? R[best].b : R[best].a;
          es.push(best); ns.push(n);
        }
        return [ns, es];
      };
      const ux = (N[2 * r0.b] - N[2 * r0.a]) / lenOf[e0], uy = (N[2 * r0.b + 1] - N[2 * r0.a + 1]) / lenOf[e0];
      const [fn, fe] = grow(r0.b, ux, uy, true);
      const [bn, be] = grow(r0.a, -ux, -uy, false);
      const nodes = [...bn.reverse(), r0.a, r0.b, ...fn];
      const edges = [...be.reverse(), e0, ...fe];
      // lanes: the longest road's count, else the class's usual
      let lanes = 0, bestLen = 0;
      for (const e of edges) if (R[e].lanes > 0 && lenOf[e] > bestLen) { bestLen = lenOf[e]; lanes = R[e].lanes; }
      chains.push({ nodes, edges, cls: k, oneway: one, lanes });
    }

    // samples, lanes, slots
    const samp: number[] = [];
    const chainBase: number[] = [], chainLen: number[] = [];
    const laneChain: number[] = [], laneAcross: number[] = [], laneDir: number[] = [], laneF: number[] = [], laneCls: number[] = [], laneSlot0: number[] = [], laneSlots: number[] = [];
    const slotPhase: number[] = [], slotKind: number[] = [], slotHue: number[] = [];
    const chainLanes: number[][] = [];
    const gy = (x: number, y: number) => ground.groundY(x, y);
    for (const ch of chains) {
      const { nodes, edges, cls: k } = ch;
      // cumulative lengths
      const cum = [0];
      for (let j = 0; j < edges.length; j++) cum.push(cum[j] + lenOf[edges[j]]);
      const L = Math.fround(cum[cum.length - 1]);
      if (L < 30) continue;
      const ci = chainBase.length;
      const base = samp.length / 8;
      chainBase.push(base);
      chainLen.push(L);
      const count = Math.ceil(L / STEP) + 1;
      const posAt = (s: number): [number, number, number, number] => {
        // point at s along the chain, and the road and t along it there
        let j = 0, lo = 0, hi = edges.length - 1;
        while (lo <= hi) { const mid = (lo + hi) >> 1; if (cum[mid] <= s) { j = mid; lo = mid + 1; } else hi = mid - 1; }
        if (j >= edges.length) j = edges.length - 1;
        const a = nodes[j], b = nodes[j + 1];
        const f = Math.max(0, Math.min(1, (s - cum[j]) / Math.max(1e-6, cum[j + 1] - cum[j])));
        const x = N[2 * a] + (N[2 * b] - N[2 * a]) * f, y = N[2 * a + 1] + (N[2 * b + 1] - N[2 * a + 1]) * f;
        const e = edges[j];
        return [x, y, e, R[e].a === a ? f : 1 - f];
      };
      // block boundaries: the chain's ends and its intersections (snapped to samples)
      const bounds = new Set<number>([0, count - 1]);
      for (let j = 1; j < nodes.length - 1; j++) {
        if (adj[nodes[j]].length >= 3) bounds.add(Math.max(1, Math.min(count - 2, Math.round(cum[j] / STEP))));
      }
      for (let b = 4000; b < count - 1; b += 4000) bounds.add(b);
      const bl = [...bounds].sort((a, b) => a - b);
      let bi = 0;
      for (let i = 0; i < count; i++) {
        const s = Math.min(i * STEP, L);
        const [x, y, e, t] = posAt(s);
        const [x0, y0] = posAt(Math.max(0, s - 3)), [x1, y1] = posAt(Math.min(L, s + 3));
        let tx = x1 - x0, ty = y1 - y0;
        const tl = Math.hypot(tx, ty) || 1;
        tx /= tl; ty /= tl;
        const nx = -ty, ny = tx;
        const hw = roads.halfWidth(e);
        const hwLanes = Math.max(1.2, hw - SHOULDER[k]);
        let h: number, slope: number;
        if (roads.isBridge(e)) { h = roads.heightOn(e, t, x, y); slope = 0; } else {
          const lift = roads.heightOn(e, t, x, y) - gy(x, y);
          const hl = gy(x + nx * hw, y + ny * hw), hr = gy(x - nx * hw, y - ny * hw), hc = gy(x, y);
          const mid = (hl + hr) / 2;
          h = (hc > mid ? hc : mid) + lift + 0.02;
          slope = (hl - hr) / (2 * hw);
        }
        while (bi + 1 < bl.length && bl[bi + 1] <= i) bi++;
        const p = bl[bi], q = bl[Math.min(bl.length - 1, bi + 1)] > i ? bl[Math.min(bl.length - 1, bi + 1)] : count - 1;
        const pk = (i - p) + 4096 * Math.max(1, q - i);
        samp.push(x, y, h, pk, nx, ny, hwLanes, slope);
      }
      // lanes: one-way chains run the way their traffic goes; two-way ones carry both directions, keeping right
      const list: number[] = [];
      const dirs = ch.oneway ? [1] : [1, -1];
      const per = ch.oneway ? Math.max(1, Math.min(6, ch.lanes || [3, 1, 2, 1][k]))
        : Math.max(1, Math.min(4, Math.floor((ch.lanes || [4, 2, k === 2 && R[edges[0]].cls === 2 ? 4 : 2, 2][k]) / 2)));
      for (const dir of dirs) {
        for (let q = 0; q < per; q++) {
          const li = laneChain.length;
          const across = ch.oneway ? -1 + ((q + 0.5) * 2) / per : -dir * (q + 0.5) / per;
          // (q = 0: a one-way road's right lane, a two-way road's inside lane)
          const f = Math.fround((ch.oneway ? 0.94 + (per > 1 ? 0.12 * q / (per - 1) : 0.06) : 1.03 - (per > 1 ? 0.06 * q / (per - 1) : 0)) * (0.97 + 0.06 * hash(li, 3)));
          laneChain.push(ci); laneAcross.push(across); laneDir.push(dir); laneF.push(f); laneCls.push(k);
          const n = Math.floor((L * SLOTS_PER_KM[k]) / 1000 + hash(li, 9));
          laneSlot0.push(slotPhase.length); laneSlots.push(n);
          for (let j = 0; j < n; j++) {
            const si = slotPhase.length;
            slotPhase.push(Math.min(Math.fround(L) * 0.9999, Math.fround(((j + 0.5 + (hash(si, 5) - 0.5) * 0.5) * L) / n)));
            const r = hash(si, 7);
            slotKind.push(r < TRUCKS[k] ? 2 : r < TRUCKS[k] + VANS[k] ? 1 : 0);
            slotHue.push(hash(si, 13));
          }
          list.push(li);
        }
      }
      chainLanes.push(list);
    }
    this.chainBase = Int32Array.from(chainBase);
    this.chainLen = Float32Array.from(chainLen);
    this.chainLanes = chainLanes;
    this.laneChain = Int32Array.from(laneChain);
    this.laneAcross = Float32Array.from(laneAcross);
    this.laneDir = Int8Array.from(laneDir);
    this.laneF = Float32Array.from(laneF);
    this.laneCls = Uint8Array.from(laneCls);
    this.laneSlot0 = Int32Array.from(laneSlot0);
    this.laneSlots = Int32Array.from(laneSlots);
    this.slotPhase = Float32Array.from(slotPhase);
    this.slotKind = Uint8Array.from(slotKind);
    this.slotHue = Float32Array.from(slotHue);
    const S = this.slotPhase.length;
    this.slots = S;

    // textures
    const nS = samp.length / 8;
    const sh = Math.max(1, Math.ceil((nS * 2) / TW));
    this.samp = new Float32Array(TW * sh * 4);
    this.samp.set(samp);
    const sampTex = this.floatTex(this.samp, TW, sh);
    this.sampTex = sampTex;
    const nL = this.laneChain.length;
    const lh = Math.max(1, Math.ceil(nL / LW));
    this.laneData = new Float32Array(LW * lh * 4);
    this.laneTex = this.floatTex(this.laneData, LW, lh);
    this.hist = new Float32Array(HIST * 4 * 4);
    this.histTex = this.floatTex(this.hist, HIST, 4);
    this.hide = new HideMask(scene, Math.max(1, S));

    // the far cars: one instance per slot
    this.mesh = carMesh(scene);
    const mat = new ShaderMaterial('bvTrafficMat', scene, { vertex: 'bvTraffic', fragment: 'bvTraffic' }, {
      attributes: ['position', 'normal', 'part', 'iLane', 'iSlot', 'iCol'],
      uniforms: ['viewProjection', 'uPix', 'uFar', 'uSampSize', 'uLaneSize', 'uHideSize', 'uOdo', 'uBin', ...LIGHT_UNIFORMS],
      samplers: ['uSamp', 'uLane', 'uHist', 'uHide'],
    });
    mat.backFaceCulling = false;
    mat.setTexture('uSamp', sampTex);
    mat.setVector2('uSampSize', new Vector2(TW, sh));
    mat.setTexture('uLane', this.laneTex);
    mat.setVector2('uLaneSize', new Vector2(LW, lh));
    mat.setTexture('uHist', this.histTex);
    mat.setFloat('uFar', FAR);
    mat.setFloat('uPix', 0);
    this.hide.bind(mat);
    this.mat = mat;
    this.mesh.material = mat;
    const iLane = new Float32Array(S * 4), iSlot = new Float32Array(S * 4), iCol = new Float32Array(S * 4), mx = new Float32Array(S * 16);
    const col = [0, 0, 0];
    for (let li = 0; li < nL; li++) {
      const c = this.laneChain[li];
      for (let j = 0; j < this.laneSlots[li]; j++) {
        const si = this.laneSlot0[li] + j;
        iLane.set([this.chainBase[c], this.chainLen[c], this.laneAcross[li], this.laneDir[li]], si * 4);
        iSlot.set([li, this.slotPhase[si], si, this.laneCls[li] + 4 * this.slotKind[si]], si * 4);
        if (this.slotKind[si] === 0) carInto(this.slotHue[si], col, 0);
        else { const g = 0.82 + 0.1 * hash(si, 17); col[0] = g; col[1] = g; col[2] = g * 0.98; }
        iCol.set([col[0], col[1], col[2], this.laneF[li]], si * 4);
        mx[si * 16] = mx[si * 16 + 5] = mx[si * 16 + 10] = mx[si * 16 + 15] = 1;
      }
    }
    if (S > 0) {
      this.mesh.thinInstanceSetBuffer('matrix', mx, 16, true);
      this.mesh.thinInstanceSetBuffer('iLane', iLane, 4, true);
      this.mesh.thinInstanceSetBuffer('iSlot', iSlot, 4, true);
      this.mesh.thinInstanceSetBuffer('iCol', iCol, 4, true);
    } else this.mesh.setEnabled(false);
    this.mesh.alwaysSelectAsActiveMesh = true;
    this.mesh.isPickable = false;
    this.mesh.doNotSyncBoundingInfo = true;

    // the lookup grid for the cars near the camera: chain sample ranges by cell
    this.gw = Math.ceil(m.size / NEAR_CELL) + 8;
    for (let c = 0; c < this.chainBase.length; c++) {
      const b = this.chainBase[c], count = Math.ceil(this.chainLen[c] / STEP) + 1;
      let key = -1, i0 = 0;
      for (let i = 0; i < count; i++) {
        const k = this.cellOf(this.samp[(b + i) * 8], this.samp[(b + i) * 8 + 1]);
        if (k !== key) {
          if (key >= 0) this.addRange(key, c, i0, i);
          key = k; i0 = Math.max(0, i - 1);
        }
      }
      if (key >= 0) this.addRange(key, c, i0, count - 1);
    }
  }

  private floatTex(data: Float32Array, w: number, h: number): RawTexture {
    const t = new RawTexture(data, w, h, Constants.TEXTUREFORMAT_RGBA, this.scene, false, false, Texture.NEAREST_SAMPLINGMODE, Constants.TEXTURETYPE_FLOAT);
    t.wrapU = Texture.CLAMP_ADDRESSMODE;
    t.wrapV = Texture.CLAMP_ADDRESSMODE;
    return t;
  }

  private cellOf(x: number, y: number): number {
    return (Math.floor(y / NEAR_CELL) + 4) * this.gw + Math.floor(x / NEAR_CELL) + 4;
  }

  private addRange(key: number, c: number, i0: number, i1: number): void {
    let l = this.cells.get(key);
    if (!l) this.cells.set(key, (l = []));
    l.push(c, i0, i1);
  }

  /** How many slots, lanes, chains and samples (debugging). */
  stats() {
    let active = 0;
    for (let li = 0; li < this.laneChain.length; li++) active += this.laneSlots[li] * Math.min(1, this.share[this.laneCls[li]]);
    return { chains: this.chainBase.length, lanes: this.laneChain.length, slots: this.slots, samples: this.samp.length / 8, cars: Math.round(active), near: this.nearCars.length, share: this.share.map((v) => +v.toFixed(3)), speed: this.speed.map((v) => +v.toFixed(1)) };
  }

  /**
   * Once a frame: how full the roads are at the hour (from the city model), the lanes moved on (when the
   * game runs; real time), the cars near the camera picked out for the VehicleRenderer (`nearCars`).
   */
  update(dt: number, s: SimState, hour: number, l: SceneLight, pix: number, moving: boolean): void {
    const d = trafficDensity(s, hour);
    const dens = [d.freeway, d.freeway * 0.45, d.arterial, d.street];
    for (let k = 0; k < 4; k++) {
      this.share[k] = Math.fround(Math.max(0, Math.min(1, dens[k] / SLOTS_PER_KM[k])));
      // jams slow the freeways and arterials
      const jam = k === 0 ? smooth(18, 48, dens[k]) * 0.5 : k === 2 ? smooth(8, 24, dens[k]) * 0.35 : 0;
      this.speed[k] = VMAX[k] * (1 - jam);
    }
    const step = moving ? Math.min(0.25, Math.max(0, dt)) : 0;
    for (let k = 0; k < 4; k++) {
      this.odo[k] += this.speed[k] * step;
      const bin = Math.floor(this.odo[k] / this.binLen[k]);
      if (!this.started) {
        for (let j = 0; j < HIST; j++) this.hist[(k * HIST + j) * 4] = this.share[k];
        this.bins[k] = bin;
        this.histDirty = true;
      } else if (bin > this.bins[k]) {
        for (let j = Math.max(this.bins[k] + 1, bin - HIST + 1); j <= bin; j++) this.hist[(k * HIST + fmod(j, HIST)) * 4] = this.share[k];
        this.bins[k] = bin;
        this.histDirty = true;
      }
    }
    this.started = true;
    if (this.histDirty) { this.histDirty = false; this.histTex.update(this.hist); }
    // each lane's progress: how far its slots have come round (mod its chain), and the lap
    const LD = this.laneData;
    for (let li = 0; li < this.laneChain.length; li++) {
      const L = this.chainLen[this.laneChain[li]];
      const D = this.laneF[li] * this.odo[this.laneCls[li]];
      const lap = Math.floor(D / L);
      LD[li * 4] = Math.min(D - lap * L, L * 0.99999);
      LD[li * 4 + 1] = lap;
    }
    this.laneTex.update(LD);
    for (let k = 0; k < 4; k++) this.odoW[k] = Math.fround(fmod(this.odo[k], HIST * this.binLen[k]));
    this.odoU.set(this.odoW[0], this.odoW[1], this.odoW[2], this.odoW[3]);
    this.binU.set(this.binLen[0], this.binLen[1], this.binLen[2], this.binLen[3]);
    this.mat.setVector4('uOdo', this.odoU);
    this.mat.setVector4('uBin', this.binU);
    this.mat.setFloat('uPix', pix);
    setLight(this.mat, l);
    this.pickNear(l.cam, moving);
    this.hide.flush();
  }

  /** Where slot `si` of lane `li` is now: false when it holds no car. */
  private place(li: number, si: number, out: { x: number; y: number; h: number; fx: number; fy: number }): boolean {
    const c = this.laneChain[li], L = this.chainLen[c], LD = this.laneData;
    let u = Math.fround(this.slotPhase[si] + LD[li * 4]);
    let lap = LD[li * 4 + 1];
    if (u >= L) { u = Math.fround(u - L); lap += 1; }
    const dir = this.laneDir[li];
    const s = dir > 0 ? u : Math.fround(L - u);
    const last = Math.ceil(L / STEP);
    const i = Math.min(Math.floor(s / STEP), last - 1);
    const S = this.samp, a = (this.chainBase[c] + i) * 8, b = a + 8;
    const pk = S[a + 3], dp = pk % 4096, dn = Math.floor(pk / 4096);
    const since = dir > 0 ? s - (i - dp) * STEP : Math.min((i + dn) * STEP, L) - s;
    const k = this.laneCls[li];
    const P = HIST * this.binLen[k];
    const bin = Math.min(Math.floor(fmod(this.odoW[k] - since / this.laneF[li], P) / this.binLen[k]), HIST - 1);
    if (drawOf(si, lap) >= this.hist[(k * HIST + bin) * 4]) return false;
    const s0 = i * STEP, s1 = Math.min(s0 + STEP, L);
    const t = Math.max(0, Math.min(1, (s - s0) / Math.max(s1 - s0, 0.001)));
    const la = this.laneAcross[li] * S[a + 6], lb = this.laneAcross[li] * S[b + 6];
    const ax = S[a] + S[a + 4] * la, ay = S[a + 1] + S[a + 5] * la, bx = S[b] + S[b + 4] * lb, by = S[b + 1] + S[b + 5] * lb;
    out.x = ax + (bx - ax) * t;
    out.y = ay + (by - ay) * t;
    out.h = S[a + 2] + S[a + 7] * la + (S[b + 2] + S[b + 7] * lb - S[a + 2] - S[a + 7] * la) * t;
    let nx = S[a + 4] + (S[b + 4] - S[a + 4]) * t, ny = S[a + 5] + (S[b + 5] - S[a + 5]) * t;
    const nl = Math.hypot(nx, ny) || 1;
    nx /= nl; ny /= nl;
    out.fx = ny * dir; out.fy = -nx * dir;
    return true;
  }

  private readonly at = { x: 0, y: 0, h: 0, fx: 0, fy: 1 };

  /** The cars within reach of the camera: drawn by the VehicleRenderer (and hidden from the far mesh). */
  private pickNear(cam: Vector3, moving: boolean): void {
    const frame = ++this.frame;
    const out = this.nearCars;
    out.length = 0;
    const R = NEAR.out;
    const above = cam.y - this.ground.groundY(cam.x, cam.z);
    if (above < R) {
      const r = Math.ceil(R / NEAR_CELL);
      const cx = Math.floor(cam.x / NEAR_CELL) + 4, cy = Math.floor(cam.z / NEAR_CELL) + 4;
      const at = this.at;
      for (let j = cy - r; j <= cy + r; j++) for (let i = cx - r; i <= cx + r; i++) {
        const list = this.cells.get(j * this.gw + i);
        if (!list) continue;
        for (let q = 0; q < list.length; q += 3) {
          const c = list[q], s0 = list[q + 1] * STEP, s1 = Math.min((list[q + 2] + 1) * STEP, this.chainLen[c]);
          const L = this.chainLen[c];
          for (const li of this.chainLanes[c]) {
            const n = this.laneSlots[li];
            if (!n) continue;
            const dir = this.laneDir[li];
            const ua = dir > 0 ? s0 : L - s1, ub = dir > 0 ? s1 : L - s0;
            // the slots whose phase puts them in [ua, ub] now (spaced L / n, give or take a quarter)
            const o = this.laneData[li * 4], sp = L / n;
            const pa = ua - o - 0.3 * sp, pb = ub - o + 0.3 * sp;
            for (const shift of [0, L, -L]) {
              const j0 = Math.max(0, Math.floor((pa + shift) / sp - 0.5)), j1 = Math.min(n - 1, Math.ceil((pb + shift) / sp - 0.5));
              for (let jj = j0; jj <= j1; jj++) {
                const si = this.laneSlot0[li] + jj;
                const prev = this.near.get(si);
                if (prev && prev.seen === frame) continue;
                if (!this.place(li, si, at)) continue;
                const d = Math.hypot(at.x - cam.x, at.h - cam.y, at.y - cam.z);
                if (d > (prev ? NEAR.out : NEAR.in)) continue;
                const heading = Math.atan2(at.fy, at.fx);
                const v: VehicleVisual = prev?.v ?? { id: 50_000_000 + si, kind: 'car', x: 0, y: 0, z: 0, heading: 0, hue: this.slotHue[si], speed: 0, hasDriver: false };
                v.kind = this.slotKind[si] === 2 ? 'truck' : this.slotKind[si] === 1 ? 'van' : 'car';
                v.x = at.x; v.y = at.y; v.heading = heading;
                v.z = this.roads.surfaceAt(at.x, at.y, Math.atan2(at.fx, at.fy));
                // (a crawl when paused: the VehicleRenderer lights only moving cars)
                v.speed = moving ? this.speed[this.laneCls[li]] * this.laneF[li] : 0.06;
                if (prev) prev.seen = frame; else this.near.set(si, { v, seen: frame });
                this.hide.set(si, true);
                out.push(v);
              }
            }
          }
        }
      }
    }
    for (const [si, nc] of this.near) {
      if (nc.seen === frame) continue;
      this.near.delete(si);
      this.hide.set(si, false);
    }
  }

  dispose(): void {
    this.mesh.dispose();
    this.mat.dispose();
    this.laneTex.dispose();
    this.sampTex.dispose();
    this.histTex.dispose();
    this.hide.dispose();
  }
}

function smooth(a: number, b: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}
