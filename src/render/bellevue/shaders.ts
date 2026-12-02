// Shaders for the Bellevue view: the real buildings (flat-shaded boxes with
// window bands and lit windows at night) and the roads (flat ribbons that
// widen with distance so they never shrink below about a pixel, which would
// shimmer). Both light themselves like the scene's StandardMaterials (sun +
// hemisphere) and fog like the scene (EXP2), from uniforms the view sets each
// frame (see BellevueView.update).

import { Color3, Constants, Effect, RawTexture, Scene, ShaderMaterial, Texture, Vector2, Vector3 } from '@babylonjs/core';

const COMMON = /* glsl */ `
uniform vec3 uCam;
uniform vec3 uSunDir;
uniform vec3 uSunCol;
uniform vec3 uSky;
uniform vec3 uGround;
uniform vec3 uHemiDir;
uniform vec3 uFogColor;
uniform float uFogDensity;
uniform float uNight;
vec3 fogged(vec3 col, vec3 p) {
  float d = length(uCam - p) * uFogDensity;
  return mix(uFogColor, col, clamp(exp(-d * d), 0.0, 1.0));
}
`;

Effect.ShadersStore['bvBuildingVertexShader'] = /* glsl */ `
precision highp float;
attribute vec3 position;
attribute vec4 color;
attribute vec4 info;
attribute float rid;
uniform mat4 viewProjection;
uniform vec3 uCam;
uniform sampler2D uHide;
uniform vec2 uHideSize;
bool hidden(float id) {
  if (id < 0.0) return false;
  vec2 uv = vec2((mod(id, uHideSize.x) + 0.5) / uHideSize.x, (floor(id / uHideSize.x) + 0.5) / uHideSize.y);
  return texture2D(uHide, uv).r > 0.5;
}
varying vec3 vPos;
varying vec3 vRel;
varying vec4 vCol;
varying vec4 vInfo;
void main() {
  vPos = position;
  vRel = position - uCam; // small near the camera: precise screen-space derivatives
  vCol = color;
  vInfo = info;
  // drawn in detail by the classic renderer right now: collapsed (no triangles)
  gl_Position = hidden(rid) ? vec4(2.0, 2.0, 2.0, 1.0) : viewProjection * vec4(position, 1.0);
}
`;

// info: x = the building's base height, y = style (0 plain, 1 office windows,
// 2 flats windows, 3 house with a pitched roof), zw = the building's centre
// (window columns are measured from it, so they stay put at any distance).
// color.a = how many of its windows are lit at night (0..1).
Effect.ShadersStore['bvBuildingFragmentShader'] = /* glsl */ `
#extension GL_OES_standard_derivatives : enable
precision highp float;
varying vec3 vPos;
varying vec3 vRel;
varying vec4 vCol;
varying vec4 vInfo;
uniform float uResLit;
uniform float uOffLit;
${COMMON}
float hash(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
void main() {
  vec3 n = normalize(cross(dFdx(vRel), dFdy(vRel)));
  if (dot(n, vRel) > 0.0) n = -n;
  float style = vInfo.y;
  float seed = fract(sin(dot(vInfo.zw, vec2(12.9898, 78.233))) * 43758.5453) * 100.0;
  vec3 base = vCol.rgb;
  bool roof = n.y > 0.45;
  if (roof) {
    if (style > 2.5) base = vec3(0.43, 0.41, 0.40) * (0.82 + 0.36 * fract(seed * 7.13));
    else base = mix(base, vec3(0.76, 0.76, 0.74), 0.55) * 0.93;
  }
  // (a little more sky on the walls than the plain hemisphere gives: shaded sides stay readable)
  vec3 light = uSunCol * max(dot(n, -uSunDir), 0.0) + mix(uGround, uSky, 0.64 + 0.36 * dot(n, uHemiDir));
  vec3 col = base * light;
  if (!roof && style > 0.5) {
    float h = vPos.y - vInfo.x;
    vec2 t = normalize(vec2(-n.z, n.x) + vec2(1e-5, 0.0));
    float u = dot(vPos.xz - vInfo.zw, t);
    float house = step(2.5, style);
    float fh = mix(3.5, 3.0, house);
    float cw = style > 1.5 ? mix(3.6, 4.2, house) : 2.6;
    vec2 g = vec2(u / cw, (h - 0.6) / fh);
    vec2 cell = floor(g);
    vec2 f = fract(g);
    float wx = style > 1.5 ? mix(0.5, 0.32, house) : 0.78;
    float wy = style > 1.5 ? 0.5 : 0.58;
    float win = step(abs(f.x - 0.5), wx * 0.5) * step(abs(f.y - 0.55), wy * 0.5);
    vec2 fw = fwidth(g);
    float aa = clamp(1.6 - 2.4 * max(fw.x, fw.y), 0.0, 1.0);
    float w = mix(wx * wy, win, aa) * step(0.0, g.y);
    vec3 glass = vec3(0.36, 0.43, 0.50) * (uSky * 0.85 + uSunCol * 0.3);
    col = mix(col, glass, w * (style > 1.5 ? 0.5 : 0.6) * (1.0 - 0.6 * uNight));
    float litK = vCol.a * (style > 1.5 ? uResLit : uOffLit);
    float lit = step(hash(cell + vec2(seed * 13.7, seed * 7.3)), litK);
    // (far away, where single windows are too small to draw, a softer average: a dim wash, not a glowing block)
    col += vec3(1.0, 0.79, 0.50) * w * mix(litK * 0.45, lit, aa) * uNight;
  }
  gl_FragColor = vec4(fogged(col, vPos), 1.0);
}
`;

Effect.ShadersStore['bvRoadVertexShader'] = /* glsl */ `
precision highp float;
attribute vec3 position;
attribute vec4 color;
attribute vec3 side;
attribute float rid;
uniform mat4 viewProjection;
uniform vec3 uCam;
uniform float uPix;
uniform sampler2D uHide;
uniform vec2 uHideSize;
bool hidden(float id) {
  if (id < 0.0) return false;
  vec2 uv = vec2((mod(id, uHideSize.x) + 0.5) / uHideSize.x, (floor(id / uHideSize.x) + 0.5) / uHideSize.y);
  return texture2D(uHide, uv).r > 0.5;
}

varying vec3 vPos;
varying vec4 vCol;
void main() {
  vec3 p = position;
  if (side.z > 0.0) {
    float extra = max(0.0, length(uCam - p) * uPix - side.z);
    p.xz += side.xy * extra;
  }
  vPos = p;
  vCol = color;
  gl_Position = hidden(rid) ? vec4(2.0, 2.0, 2.0, 1.0) : viewProjection * vec4(p, 1.0);
}
`;

// color.a = glow at night (street lights along arterials and freeways)
Effect.ShadersStore['bvRoadFragmentShader'] = /* glsl */ `
precision highp float;
varying vec3 vPos;
varying vec4 vCol;
${COMMON}
void main() {
  vec3 light = uSunCol * max(-uSunDir.y, 0.0) + mix(uGround, uSky, 0.5 + 0.5 * uHemiDir.y);
  vec3 col = vCol.rgb * light + vec3(1.0, 0.78, 0.5) * vCol.a * uNight;
  gl_FragColor = vec4(fogged(col, vPos), 1.0);
}
`;

const LIGHT_UNIFORMS = ['uCam', 'uSunDir', 'uSunCol', 'uSky', 'uGround', 'uHemiDir', 'uFogColor', 'uFogDensity', 'uNight'];

export function buildingMaterial(scene: Scene): ShaderMaterial {
  const m = new ShaderMaterial('bvBuildingMat', scene, { vertex: 'bvBuilding', fragment: 'bvBuilding' }, {
    attributes: ['position', 'color', 'info', 'rid'],
    uniforms: ['viewProjection', 'uResLit', 'uOffLit', 'uHideSize', ...LIGHT_UNIFORMS],
    samplers: ['uHide'],
  });
  m.backFaceCulling = false; // normals come from the screen-space derivatives, facing the camera
  m.setFloat('uResLit', 1);
  m.setFloat('uOffLit', 1);
  return m;
}

export function roadMaterial(scene: Scene, name: string, zOffset: number, zOffsetUnits: number): ShaderMaterial {
  const m = new ShaderMaterial(name, scene, { vertex: 'bvRoad', fragment: 'bvRoad' }, {
    attributes: ['position', 'color', 'side', 'rid'],
    uniforms: ['viewProjection', 'uPix', 'uHideSize', ...LIGHT_UNIFORMS],
    samplers: ['uHide'],
  });
  m.backFaceCulling = false;
  // drawn just in front of the ground (and of lower road classes) at any distance: no flicker
  m.zOffset = zOffset;
  m.zOffsetUnits = zOffsetUnits;
  m.setFloat('uPix', 0);
  return m;
}

export interface SceneLight {
  cam: Vector3;
  sunDir: Vector3;
  sunCol: Color3;
  sky: Color3;
  ground: Color3;
  hemiDir: Vector3;
  fogColor: Color3;
  fogDensity: number;
  night: number;
}

export function setLight(m: ShaderMaterial, l: SceneLight): void {
  m.setVector3('uCam', l.cam);
  m.setVector3('uSunDir', l.sunDir);
  m.setColor3('uSunCol', l.sunCol);
  m.setColor3('uSky', l.sky);
  m.setColor3('uGround', l.ground);
  m.setVector3('uHemiDir', l.hemiDir);
  m.setColor3('uFogColor', l.fogColor);
  m.setFloat('uFogDensity', l.fogDensity);
  m.setFloat('uNight', l.night);
}

/**
 * Per-item "hidden" flags for the merged meshes (by the vertex attribute
 * `rid`: a real building's index, a road edge or joint): the items the
 * classic renderers draw in detail near the camera right now. A one-byte
 * texture the vertex shaders read; hidden items collapse to nothing.
 */
export class HideMask {
  private readonly W = 1024;
  private readonly H: number;
  private readonly data: Uint8Array;
  private readonly tex: RawTexture;
  private dirty = false;

  constructor(scene: Scene, n: number) {
    this.H = Math.max(1, Math.ceil(n / this.W));
    this.data = new Uint8Array(this.W * this.H);
    this.tex = new RawTexture(this.data, this.W, this.H, Constants.TEXTUREFORMAT_R, scene, false, false, Texture.NEAREST_SAMPLINGMODE, Constants.TEXTURETYPE_UNSIGNED_BYTE);
    this.tex.wrapU = Texture.CLAMP_ADDRESSMODE;
    this.tex.wrapV = Texture.CLAMP_ADDRESSMODE;
  }

  set(i: number, hide: boolean): void {
    if (i < 0 || i >= this.data.length) return;
    const v = hide ? 255 : 0;
    if (this.data[i] === v) return;
    this.data[i] = v;
    this.dirty = true;
  }

  get(i: number): boolean { return i >= 0 && i < this.data.length && this.data[i] > 0; }

  /** Upload the changes (once a frame, before drawing). */
  flush(): void {
    if (!this.dirty) return;
    this.dirty = false;
    this.tex.update(this.data);
  }

  bind(m: ShaderMaterial): void {
    m.setTexture('uHide', this.tex);
    m.setVector2('uHideSize', new Vector2(this.W, this.H));
  }

  dispose(): void { this.tex.dispose(); }
}
