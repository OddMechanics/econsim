// Shaders for the Bellevue view: the real buildings (flat-shaded boxes with
// window bands and lit windows at night) and the roads (flat ribbons that
// widen with distance so they never shrink below about a pixel, which would
// shimmer). Both light themselves like the scene's StandardMaterials (sun +
// hemisphere) and fog like the scene (EXP2), from uniforms the view sets each
// frame (see BellevueView.update).

import { Color3, Constants, Effect, RawTexture, Scene, ShaderMaterial, Texture, Vector2, Vector3 } from '@babylonjs/core';

export const LIGHT_GLSL = /* glsl */ `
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
attribute vec4 look;
attribute float rid;
uniform mat4 viewProjection;
uniform vec3 uCam;
uniform sampler2D uHide;
uniform vec2 uHideSize;
uniform sampler2D uState;
uniform vec2 uStateSize;
bool hidden(float id) {
  if (id < 0.0) return false;
  vec2 uv = vec2((mod(id, uHideSize.x) + 0.5) / uHideSize.x, (floor(id / uHideSize.x) + 0.5) / uHideSize.y);
  return texture2D(uHide, uv).r > 0.5;
}
vec4 stateTexel(float k) {
  vec2 uv = vec2((mod(k, uStateSize.x) + 0.5) / uStateSize.x, (floor(k / uStateSize.x) + 0.5) / uStateSize.y);
  return texture2D(uState, uv);
}
varying vec3 vPos;
varying vec3 vRel;
varying vec4 vCol;
varying vec4 vInfo;
varying vec4 vLook;
varying vec4 vState;
varying vec4 vOver;
void main() {
  vPos = position;
  vRel = position - uCam; // small near the camera: precise screen-space derivatives
  vCol = color;
  vInfo = info;
  vLook = look;
  // this month's state of the building (rid: its real index; -(index + 2): a part never hidden; -1: none)
  float bi = rid >= 0.0 ? rid : rid < -1.5 ? -rid - 2.0 : -1.0;
  vState = vec4(0.0);
  vOver = vec4(0.0);
  if (bi >= 0.0) { vState = stateTexel(bi * 2.0); vOver = stateTexel(bi * 2.0 + 1.0); }
  // drawn in detail by the classic renderer right now: collapsed (no triangles)
  gl_Position = hidden(rid) ? vec4(2.0, 2.0, 2.0, 1.0) : viewProjection * vec4(position, 1.0);
}
`;

// The made-up world's far facades (buildingFar.ts), drawn procedurally: one cell = one bay x one floor.
// color.rgb = the wall's (or roof's) colour, color.a = how many of its windows are lit at night (0..1).
// info: x = where the floors are counted from (height), y = facade style (+16: a crown light at the top),
//       zw = the building's centre (bays are measured from it, so they stay put at any distance).
// look: x = bay width (m), y = floor height (m), z = top of the windows (height; a plain parapet above),
//       w = the ground floor's look (0 as above, 1 darker, 2 a lighter lobby, 3 shop fronts, 4 a stone base).
// Styles: 0 plain (roofs, rooftop units), 1 punched windows, 2 office windows, 3 industrial,
//         4 curtain wall, 5 curtain wall (vacant), 6 balconies, 7 parking decks.
Effect.ShadersStore['bvBuildingFragmentShader'] = /* glsl */ `
#extension GL_OES_standard_derivatives : enable
precision highp float;
varying vec3 vPos;
varying vec3 vRel;
varying vec4 vCol;
varying vec4 vInfo;
varying vec4 vLook;
varying vec4 vState;
varying vec4 vOver;
uniform float uResLit;
uniform float uOffLit;
${LIGHT_GLSL}
// a map overlay: the building in the overlay's colour (lit like the rest, a little glow at night)
vec3 overlaid(vec3 col, vec3 light) {
  if (vOver.a < 0.5) return col;
  return mix(col, vOver.rgb * (light * 0.8 + 0.22) + vOver.rgb * 0.35 * uNight, 0.78);
}
float hash(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
float inBox(vec2 f, vec4 r) { return step(r.x, f.x) * step(f.x, r.z) * step(r.y, f.y) * step(f.y, r.w); }
vec3 hsl(float h, float s, float l) {
  vec3 k = clamp(abs(mod(h * 6.0 + vec3(0.0, 4.0, 2.0), 6.0) - 3.0) - 1.0, 0.0, 1.0);
  return l + s * (k - 0.5) * (1.0 - abs(2.0 * l - 1.0));
}
const vec3 WARM = vec3(1.0, 0.77, 0.43);
const vec3 COOL = vec3(0.80, 0.88, 0.98);
void main() {
  vec3 n = normalize(cross(dFdx(vRel), dFdy(vRel)));
  if (dot(n, vRel) > 0.0) n = -n;
  vec3 V = normalize(-vRel);
  float code = vInfo.y;
  float crown = step(15.5, code);
  float style = code - 16.0 * crown;
  float seed = fract(sin(dot(vInfo.zw, vec2(12.9898, 78.233))) * 43758.5453);
  vec3 wall = vCol.rgb;
  vec3 light = uSunCol * max(dot(n, -uSunDir), 0.0) + mix(uGround, uSky, 0.64 + 0.36 * dot(n, uHemiDir));
  bool isWall = abs(n.y) < 0.4;
  // this month's state: lit windows (else the type's default), upkeep, standing empty
  float has = step(0.5, vState.a);
  float worn = has * (1.0 - vState.y);
  float empty = has * step(0.5, vState.z);
  float litShare = has > 0.5 ? vState.x : vCol.a;
  // run down: duller, greyer, dirtier
  wall = mix(wall, vec3(dot(wall, vec3(0.3, 0.59, 0.11))) * vec3(0.95, 0.9, 0.8), worn * 0.6) * (1.0 - 0.2 * worn);
  float y = vPos.y;
  float bay = vLook.x, fh = vLook.y, top = vLook.z;
  vec3 col;
  if (!isWall || style < 0.5 || y > top) {
    // roofs, rooftop units, parapets
    vec3 c = wall;
    if (isWall && y > top && style > 0.5) {
      c = (style > 3.5 && style < 5.5) ? mix(wall, vec3(0.78, 0.79, 0.8), 0.6) : wall * 0.92;
      if (crown > 0.5 && y > top + 0.25 && y < top + 0.75) {
        // a light strip around the top: a pale band by day, glowing at night
        vec3 lc = seed < 0.55 ? vec3(0.95, 0.97, 1.0) : seed < 0.8 ? vec3(1.0, 0.85, 0.6) : hsl(fract(seed * 7.3), 0.7, 0.62);
        col = mix(c, lc, 0.5) * light + lc * uNight * 1.3 * (1.0 - empty);
        gl_FragColor = vec4(fogged(overlaid(col, light), vPos), 1.0);
        return;
      }
    }
    col = c * light;
    gl_FragColor = vec4(fogged(overlaid(col, light), vPos), 1.0);
    return;
  }
  // which floor, which bay
  float row = (y - vInfo.x) / fh;
  float low = vLook.w;
  if (row < 1.0 && low > 0.5) {
    if (low < 1.5) { wall = mix(wall, vec3(0.29, 0.3, 0.31), 0.5); }
    else if (low < 2.5) { style = 2.0; wall = mix(wall, vec3(1.0), 0.3); bay = 2.6; }
    else if (low < 3.5) { style = 9.0; bay = 3.0; }
    else { style = 2.0; wall = mix(vec3(0.7, 0.69, 0.66), vec3(0.54, 0.59, 0.63), 0.4); bay = 2.0; }
  }
  vec2 t = normalize(vec2(-n.z, n.x) + vec2(1e-5, 0.0));
  float u = dot(vPos.xz - vInfo.zw, t) / bay;
  vec2 g = vec2(u, row);
  vec2 cell = floor(g), f = fract(g);
  vec2 fw = fwidth(g);
  // how well bays (x) and floors (y) are resolved: windows up close, floor bands further out, an average far away
  float ax = clamp(1.6 - 2.4 * fw.x, 0.0, 1.0), ay = clamp(1.6 - 2.4 * fw.y, 0.0, 1.0);
  // per style: the texel (it multiplies the wall colour), its average across the bay (texRow) and over the
  // whole cell (avg); the window (win), its share of the row (winRow) and of the cell (area)
  vec3 tex = vec3(1.0), texRow = vec3(1.0), avg = vec3(1.0);
  float win = 0.0, winRow = 0.0, area = 0.0, p = 0.0, glassy = 0.0;
  vec3 lc = WARM;
  float hourK = uResLit;
  bool absCol = false; // shop fronts: glass and the sign band are their own colours, not tinted by the wall
  if (style < 1.5) {
    // punched windows with light frames
    vec3 gl = vec3(0.227, 0.251, 0.282), fc = vec3(0.847);
    float frY = step(0.12, f.y) * step(f.y, 0.72), wY = step(0.17, f.y) * step(f.y, 0.66);
    float fr = frY * step(0.19, f.x) * step(f.x, 0.81);
    win = wY * step(0.24, f.x) * step(f.x, 0.76);
    tex = mix(mix(vec3(1.0), fc, fr), gl, win);
    texRow = mix(mix(vec3(1.0), vec3(0.38) + fc * 0.62, frY), vec3(0.38) + fc * 0.1 + gl * 0.52, wY);
    winRow = wY * 0.52;
    avg = vec3(0.615) + fc * 0.13 + gl * 0.255;
    area = 0.255; p = 0.42;
  } else if (style < 2.5) {
    // office windows: almost the whole bay, a transom
    vec3 gl = vec3(0.5, 0.557, 0.612), tc = vec3(0.79, 0.82, 0.85);
    float wY = step(f.y, 0.86), tr = step(abs(f.y - 0.43), 0.02);
    win = wY * step(0.04, f.x) * step(f.x, 0.96);
    tex = mix(vec3(1.0), mix(gl, tc, tr), win);
    texRow = mix(vec3(1.0), vec3(0.08) + mix(gl, tc, tr) * 0.92, wY);
    winRow = wY * 0.92;
    avg = vec3(0.21) + gl * 0.79;
    area = 0.79; p = 0.36; lc = COOL; hourK = uOffLit; glassy = 1.0;
  } else if (style < 3.5) {
    // a hall: a band of high windows
    vec3 gl = vec3(0.227, 0.251, 0.282);
    float wY = step(0.64, f.y) * step(f.y, 0.92);
    win = wY * step(0.12, f.x) * step(f.x, 0.88);
    tex = mix(vec3(1.0), gl, win);
    texRow = mix(vec3(1.0), vec3(0.24) + gl * 0.76, wY);
    winRow = wY * 0.76;
    avg = vec3(0.787) + gl * 0.213;
    area = 0.213; p = 0.22; hourK = uOffLit;
  } else if (style < 5.5) {
    // curtain wall: glass above a spandrel, thin mullions; whole floors lit
    vec3 gl = vec3(0.718, 0.749, 0.776), sp = vec3(0.427, 0.459, 0.486), mc = vec3(0.894, 0.91, 0.925);
    float mul = step(f.x, 0.04), wY = step(0.28, f.y);
    win = wY * (1.0 - mul);
    tex = mix(mix(sp, gl, wY), mc, mul);
    texRow = mix(sp, gl, wY) * 0.96 + mc * 0.04;
    winRow = wY * 0.96;
    avg = sp * 0.28 + gl * 0.68 + mc * 0.04;
    area = 0.68; lc = vec3(0.84, 0.91, 1.0); hourK = uOffLit; glassy = 1.0;
    p = style < 4.5 ? 0.12 + 0.85 * hash(vec2(cell.y, seed * 91.0)) : 0.04;
  } else if (style < 6.5) {
    // flats behind balconies: a light slab edge, dark glass, warm rooms
    vec3 gl = vec3(0.29, 0.333, 0.376), sl = vec3(0.949, 0.941, 0.918), rl = vec3(0.478, 0.522, 0.565), mc = vec3(0.604, 0.651, 0.682);
    float slab = step(f.y, 0.16), rail = step(0.55, f.y) * step(f.y, 0.61), mul = step(f.x, 0.04);
    tex = mix(mix(mix(gl, rl, rail), mc, mul), sl, slab);
    texRow = mix(mix(gl, rl, rail) * 0.96 + mc * 0.04, sl, slab);
    win = (1.0 - slab) * (1.0 - mul);
    winRow = (1.0 - slab) * 0.96;
    avg = sl * 0.16 + gl * 0.8 + mc * 0.04;
    area = 0.8; p = 0.38; glassy = 0.6;
  } else if (style < 7.5) {
    // a parking deck: open bands between the slabs
    vec3 dk = vec3(0.2) / max(wall, vec3(0.2));
    float oY = step(0.3, f.y) * step(f.y, 0.85);
    win = oY * step(0.1, f.x);
    tex = mix(vec3(1.0), dk, win);
    texRow = mix(vec3(1.0), vec3(0.1) + dk * 0.9, oY);
    winRow = oY * 0.9;
    avg = vec3(0.5) + 0.5 * dk;
    area = 0.5; p = 1.0; lc = vec3(0.9, 0.95, 1.0) * 0.35; hourK = 1.0;
  } else {
    // shop fronts: a glazed ground floor under a sign band in the brand's colour
    vec3 brand = hsl(fract(seed * 13.17), 0.62, 0.48), gc = vec3(0.79, 0.82, 0.85);
    if (empty > 0.5) { brand = mix(vec3(0.86, 0.85, 0.82), vec3(0.78, 0.16, 0.17), 0.22); gc = vec3(0.76, 0.71, 0.6); }
    float gY = step(0.08, f.y) * step(f.y, 0.72), band = step(0.76, f.y) * step(f.y, 0.95);
    win = gY * step(0.06, f.x) * step(f.x, 0.94);
    tex = mix(mix(wall, gc, win), brand, band);
    texRow = mix(mix(wall, wall * 0.12 + gc * 0.88, gY), brand, band);
    winRow = gY * 0.88;
    avg = wall * 0.53 + gc * 0.28 + brand * 0.19;
    area = 0.28; p = 0.75 * (1.0 - empty); glassy = 1.0 - 0.8 * empty; absCol = true;
  }
  vec3 pat = mix(avg, mix(texRow, tex, ax), ay);
  if (worn > 0.05) {
    // grime down from the sills (per bay, faded to an average with distance), and at the worst boarded-up windows
    float streak = 0.1 + 0.32 * hash(vec2(cell.x, seed * 53.0)) * (1.0 - f.y);
    pat *= 1.0 - worn * mix(0.12, streak, ax * ay);
    float board = step(hash(cell + vec2(seed * 19.0, 7.0)), (worn - 0.5) * 0.9) * win * ax * ay;
    pat = mix(pat, vec3(0.62, 0.5, 0.36) / max(wall, vec3(0.2)), board * (absCol ? 0.0 : 1.0));
    win *= 1.0 - board;
  }
  vec3 base = absCol ? pat : wall * pat;
  col = base * light;
  float w = mix(area, mix(winRow, win, ax), ay);
  if (glassy > 0.0) {
    // glass catches the sky (more at a grazing angle) and the sun
    float ndv = abs(dot(n, V));
    float fres = mix(0.12, 0.8, pow(1.0 - ndv, 1.6));
    vec3 r = reflect(-V, n);
    vec3 sky = mix(uFogColor, vec3(0.42, 0.58, 0.82) * (1.0 - 0.85 * uNight), clamp(r.y * 1.6 + 0.15, 0.0, 1.0));
    col += sky * fres * glassy * mix(0.35, 1.0, w) * (1.0 - 0.6 * uNight);
    vec3 hv = normalize(V - uSunDir);
    col += uSunCol * pow(max(dot(n, hv), 0.0), 32.0) * 0.3 * glassy * w * (1.0 - uNight);
  }
  // lit windows at night: how many by the occupancy (color.a) and the hour; a floor's worth or a soft wash from afar
  // (from afar a dimmer wash than the windows' true average: sparse lit windows read as points of light, not paint)
  float share = clamp(litShare * hourK * 1.5, 0.0, 1.0);
  float prob = clamp(p * share * 1.3 * (0.65 + 0.7 * fract(seed * 7.77)), 0.0, 0.92);
  float on = step(hash(cell + vec2(seed * 137.0, seed * 71.0)), prob) * (0.65 + 0.35 * hash(cell + 3.1));
  float lit = mix(prob * area * 0.42, mix(prob * winRow * 0.6, on * win * 0.85, ax), ay);
  col += lc * lit * uNight * 1.15;
  gl_FragColor = vec4(fogged(overlaid(col, light), vPos), 1.0);
}
`;

Effect.ShadersStore['bvRoadVertexShader'] = /* glsl */ `
precision highp float;
attribute vec3 position;
attribute vec4 color;
attribute vec3 side;
attribute vec4 mark;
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
varying vec4 vMark;
varying float vHalf;
void main() {
  vec3 p = position;
  if (side.z > 0.0) {
    float extra = max(0.0, length(uCam - p) * uPix - side.z);
    p.xz += side.xy * extra;
  }
  vPos = p;
  vCol = color;
  vMark = mark;
  vHalf = side.z;
  gl_Position = hidden(rid) ? vec4(2.0, 2.0, 2.0, 1.0) : viewProjection * vec4(p, 1.0);
}
`;

// color.a = base glow at night; mark = across (m), along past the start's clearance, before the end's, kind
// (1 street, 2 + 10 n arterial, 3 + 10 n freeway; negative: that street's sidewalk). Markings and lamp pools
// are filtered over the pixel, so they fade into the asphalt with distance instead of shimmering.
Effect.ShadersStore['bvRoadFragmentShader'] = /* glsl */ `
precision highp float;
varying vec3 vPos;
varying vec4 vCol;
varying vec4 vMark;
varying float vHalf;
${LIGHT_GLSL}
// share of the pixel's footprint [x - fw/2, x + fw/2] on the line [c - w, c + w]
float line(float x, float c, float w, float fw) {
  return clamp((min(x + 0.5 * fw, c + w) - max(x - 0.5 * fw, c - w)) / fw, 0.0, 1.0);
}
// dashes D long every P: how much of [t - fw/2, t + fw/2] they cover
float dashCum(float t, float P, float D) { return floor(t / P) * D + min(mod(t, P), D); }
float dashes(float t, float fw, float P, float D) {
  return clamp((dashCum(t + 0.5 * fw, P, D) - dashCum(t - 0.5 * fw, P, D)) / fw, 0.0, 1.0);
}
void main() {
  vec3 light = uSunCol * max(-uSunDir.y, 0.0) + mix(uGround, uSky, 0.5 + 0.5 * uHemiDir.y);
  vec3 col = vCol.rgb;
  float glow = vCol.a;
  float kind = vMark.w, x = vMark.x, a = vMark.y, b = vMark.z;
  if (abs(kind) > 0.5 && a > 0.0 && b > 0.0) {
    float fx = max(fwidth(x), 1e-3), fa = max(fwidth(a), 1e-3);
    float t = mod(abs(kind), 10.0), n = floor(abs(kind) / 10.0);
    float hw = kind > 0.0 ? vHalf : vHalf - 2.6;
    if (kind > 0.0) {
      vec3 W = vec3(0.9, 0.9, 0.86), Y = vec3(0.88, 0.72, 0.28);
      if (t < 1.5) {
        col = mix(col, W, line(x, 0.0, 0.07, fx) * dashes(a, fa, 8.0, 3.0));
      } else if (t < 2.5) {
        col = mix(col, Y, min(1.0, line(x, -0.235, 0.065, fx) + line(x, 0.235, 0.065, fx)));
        float lw = hw / n, m = 0.0;
        for (int k = 1; k < 4; k++) { if (float(k) >= n) break; m += line(abs(x), float(k) * lw, 0.06, fx); }
        col = mix(col, W, min(m, 1.0) * dashes(a + 2.0, fa, 9.0, 3.0));
      } else {
        float e = hw - 0.9;
        col = mix(col, W, line(abs(x), e, 0.08, fx));
        float lw = 2.0 * e / n, m = 0.0;
        for (int k = 1; k < 6; k++) { if (float(k) >= n) break; m += line(x, -e + float(k) * lw, 0.07, fx); }
        col = mix(col, W, min(m, 1.0) * dashes(a, fa, 12.0, 3.0));
      }
    }
    // street lights: pools along both curbs (staggered), a steady glow from afar
    if (uNight > 0.01) {
      float P = t < 1.5 ? 38.0 : t < 2.5 ? 30.0 : 50.0, R = 6.5;
      float curb = t < 2.5 ? hw + 0.6 : hw + 0.4;
      float d1 = x - curb, d2 = x + curb;
      float l1 = mod(a, P) - 0.5 * P, l2 = mod(a + 0.5 * P, P) - 0.5 * P;
      float near = exp(-(l1 * l1 + d1 * d1) / (R * R)) + (t < 2.5 ? exp(-(l2 * l2 + d2 * d2) / (R * R)) : 0.0);
      float far = 1.77 * R / P * (exp(-d1 * d1 / (R * R)) + (t < 2.5 ? exp(-d2 * d2 / (R * R)) : 0.0));
      float pool = mix(near, far, clamp((fa - 1.5) / 3.0, 0.0, 1.0));
      glow += pool * 0.5 * smoothstep(0.0, 3.0, a) * smoothstep(0.0, 3.0, b);
    }
  }
  col = col * light + vec3(1.0, 0.78, 0.5) * glow * uNight;
  gl_FragColor = vec4(fogged(col, vPos), 1.0);
}
`;

export const LIGHT_UNIFORMS = ['uCam', 'uSunDir', 'uSunCol', 'uSky', 'uGround', 'uHemiDir', 'uFogColor', 'uFogDensity', 'uNight'];

export function buildingMaterial(scene: Scene): ShaderMaterial {
  const m = new ShaderMaterial('bvBuildingMat', scene, { vertex: 'bvBuilding', fragment: 'bvBuilding' }, {
    attributes: ['position', 'color', 'info', 'look', 'rid'],
    uniforms: ['viewProjection', 'uResLit', 'uOffLit', 'uHideSize', 'uStateSize', ...LIGHT_UNIFORMS],
    samplers: ['uHide', 'uState'],
  });
  m.backFaceCulling = false; // normals come from the screen-space derivatives, facing the camera
  m.setFloat('uResLit', 1);
  m.setFloat('uOffLit', 1);
  return m;
}

export function roadMaterial(scene: Scene, name: string, zOffset: number, zOffsetUnits: number): ShaderMaterial {
  const m = new ShaderMaterial(name, scene, { vertex: 'bvRoad', fragment: 'bvRoad' }, {
    attributes: ['position', 'color', 'side', 'mark', 'rid'],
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

/**
 * Each real building's state this month, for the building shader (by the vertex attribute `rid`): two RGBA
 * texels per building. The first: lit windows at night (0..1), upkeep (1 well kept), standing empty, and
 * whether it's set at all (else the type's defaults); the second: a map overlay's colour, alpha = shown.
 */
export class BuildingStates {
  private readonly W = 1024;
  private readonly H: number;
  private readonly data: Uint8Array;
  private readonly tex: RawTexture;
  private dirty = false;

  constructor(scene: Scene, n: number) {
    this.H = Math.max(1, Math.ceil((n * 2) / this.W));
    this.data = new Uint8Array(this.W * this.H * 4);
    this.tex = new RawTexture(this.data, this.W, this.H, Constants.TEXTUREFORMAT_RGBA, scene, false, false, Texture.NEAREST_SAMPLINGMODE, Constants.TEXTURETYPE_UNSIGNED_BYTE);
    this.tex.wrapU = Texture.CLAMP_ADDRESSMODE;
    this.tex.wrapV = Texture.CLAMP_ADDRESSMODE;
  }

  set(i: number, lit: number, condition: number, empty: boolean): void {
    const o = i * 8;
    if (o < 0 || o + 8 > this.data.length) return;
    const d = this.data;
    const a = Math.round(Math.max(0, Math.min(1, lit)) * 255), b = Math.round(Math.max(0, Math.min(1, condition)) * 255), c = empty ? 255 : 0;
    if (d[o] === a && d[o + 1] === b && d[o + 2] === c && d[o + 3] === 255) return;
    d[o] = a; d[o + 1] = b; d[o + 2] = c; d[o + 3] = 255;
    this.dirty = true;
  }

  overlay(i: number, rgb: readonly [number, number, number] | null): void {
    const o = i * 8 + 4;
    if (o < 0 || o + 4 > this.data.length) return;
    const d = this.data;
    const r = rgb ? Math.round(rgb[0] * 255) : 0, g = rgb ? Math.round(rgb[1] * 255) : 0, b = rgb ? Math.round(rgb[2] * 255) : 0, a = rgb ? 255 : 0;
    if (d[o] === r && d[o + 1] === g && d[o + 2] === b && d[o + 3] === a) return;
    d[o] = r; d[o + 1] = g; d[o + 2] = b; d[o + 3] = a;
    this.dirty = true;
  }

  /** Upload the changes (once a frame, before drawing). */
  flush(): void {
    if (!this.dirty) return;
    this.dirty = false;
    this.tex.update(this.data);
  }

  bind(m: ShaderMaterial): void {
    m.setTexture('uState', this.tex);
    m.setVector2('uStateSize', new Vector2(this.W, this.H));
  }

  dispose(): void { this.tex.dispose(); }
}
