// Flames and embers along the moving front. Flames stand on cells the front is crossing now and on
// the newest VIIRS fire pixels; their size follows the measured power. Everything is billboarded on
// the GPU and hidden behind hills with the terrain depth.

import * as THREE from "three";
import type { IncidentBundle } from "../../data/types";
import { detectionRange, lngLatToGrid } from "../../data/analytics";
import { mesh, pass, type FxContext } from "./context";
import { COMMON, HEAT } from "./glsl";
import type { FireField } from "./fireField";

const MAX = 1400;

const FLAME_VS = /* glsl */ `
${COMMON}
in vec3 position;          // unit quad: x -1..1, y 0..1
in vec4 iA;                // base (local m), seed
in vec4 iB;                // size 0..1, heat 0..1, -, -
uniform mat4 uFull;
uniform vec2 uCss;
uniform vec2 uLean;        // wind push on the tip, screen-right / up per metre of height
uniform float uScale;
out vec2 vP;
out vec4 vS;
out float vW;
out float vLight;
out float vWall;
void main() {
  vec4 c = uFull * vec4(iA.xyz, 1.0);
  float w = c.w;
  float mpp = uPx * w;                                   // metres per CSS px here
  float hm = (45.0 + 150.0 * iB.x * iB.x + 40.0 * iB.y) * uScale;
  float flick = 0.86 + 0.14 * sin(uTime * (6.0 + 5.0 * iA.w) + iA.w * 50.0);
  float hp = clamp(hm / mpp, 4.5 + 6.5 * iB.x, 80.0) * flick; // CSS px
  // seen from far away flames are drawn larger than life; the light they give is not
  vLight = min(1.0, pow(1.9 * hm / mpp / hp, 1.5));
  // near the camera a flame is a stretch of burning edge with several tongues, not one teardrop
  vWall = smoothstep(11.0, 30.0, hp);
  float wp = hp * mix(0.46 + 0.16 * iA.w, 1.25 + 0.35 * iA.w, vWall);
  float tip = position.y * position.y;
  vec2 lean = uLean * hp * tip;
  vec2 off = vec2(position.x * wp + lean.x, (position.y * 1.12 - 0.10) * hp + lean.y);
  vP = vec2(position.x, position.y);
  vS = vec4(iA.w, iB.x, iB.y, hp);
  vW = w;
  gl_Position = vec4(c.xy + off * 2.0 / uCss * w, c.z, w);
  if (w < 1.0) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
}
`;

const FLAME_FS = /* glsl */ `
${COMMON}
${HEAT}
in vec2 vP;
in vec4 vS;
in float vW;
in float vLight;
in float vWall;
out vec4 outColor;
uniform float uGain;
void main() {
  vec2 uv = gl_FragCoord.xy / uRes;
  float gw = groundW(uv, rayAt(uv * 2.0 - 1.0));
  // flames sunk a little into a coarser terrain mesh still show; ones behind a ridge do not
  float vis = clamp((gw - vW) * uMpw / (90.0 + vW * uMpw * 0.008) + 1.8, 0.0, 1.0);
  if (vis <= 0.0) discard;
  float seed = vS.x;
  float t = uTime * (0.55 + 0.35 * seed);
  float y = vP.y;
  // tongues: two octaves of rising noise bend and erode a teardrop
  float n1 = texture(uNoise, vec2(vP.x * 0.13 + seed * 7.0, y * 0.17 - t * 0.42 + seed * 3.0)).r;
  float n2 = texture(uNoise, vec2(vP.x * 0.30 + seed * 11.0, y * 0.34 - t * 0.80)).g;
  float x = vP.x + (n1 - 0.5) * 1.15 * y + (n2 - 0.5) * 0.35 * y;
  float body = 1.0 - smoothstep(0.0, 1.0, abs(x) / (0.62 * pow(max(1.0 - y, 0.0), 0.62) * smoothstep(-0.06, 0.16, y) + 0.05));
  float erode = smoothstep(0.10 + 0.62 * y, 0.62 + 0.42 * y, n1 * 0.6 + n2 * 0.55 + body * 0.35);
  float d = body * erode * smoothstep(1.0, 0.72, y);
  if (vWall > 0.0) {
    float xw = vP.x + (n2 - 0.5) * 0.30 * y;
    float w1 = texture(uNoise, vec2(xw * 0.21 + seed * 7.0, seed * 3.0 - t * 0.22)).r;
    float w2 = texture(uNoise, vec2(xw * 0.62 + seed * 5.0, y * 0.20 - t * 0.55)).g;
    float w3 = texture(uNoise, vec2(xw * 1.30 + seed * 9.0, y * 0.55 - t * 1.05)).r;
    float top = pow(max(0.0, 1.0 - vP.x * vP.x), 0.7) * (0.10 + 1.15 * smoothstep(0.28, 0.74, w1 * 0.45 + w2 * 0.55));
    float lick = smoothstep(0.0, 0.26, top - y) * smoothstep(0.16 + 0.55 * y, 0.52 + 0.55 * y, w2 * 0.5 + w3 * 0.6 + 0.22);
    d = mix(d, lick * smoothstep(-0.02, 0.10, y), vWall);
  }
  float h = d * (2.7 - 1.7 * y) * (0.65 + 0.55 * vS.z);
  h *= vis * smoothstep(2.0, 16.0, vS.w);
#ifdef EMISSIVE
  outColor = vec4(heat(h) * uGain * 0.55 * vLight, 1.0);
#else
  vec3 e = tone(heat(h) * 1.35);
  float a = clamp(d * 1.5, 0.0, 1.0) * vis;
  outColor = vec4(e * uGain, a * 0.62 * uGain);
#endif
}
`;

const EMBER_VS = /* glsl */ `
${COMMON}
in vec3 position;
in vec4 iA;
in vec4 iB;
uniform mat4 uFull;
uniform vec2 uCss;
uniform vec3 uWind;        // unit vector and speed, m/s-ish
uniform float uScale;
out vec2 vP;
out float vL;
out float vW;
float h1(float n) { return fract(sin(n * 127.1) * 43758.5453); }
void main() {
  float id = float(gl_InstanceID);
  float s1 = h1(iA.w * 91.0 + id), s2 = h1(iA.w * 37.0 + id * 1.7), s3 = h1(id * 3.3 + iA.w);
  float life = 2.6 + 2.6 * s1;
  float age = fract(uTime / life + s2);
  float rise = (180.0 + 700.0 * s3 * (0.4 + iB.x)) * uScale;
  vec3 P = iA.xyz;
  P.z += rise * pow(age, 0.8);
  float drift = (120.0 + 26.0 * uWind.z) * uScale * age * (0.5 + s1);
  P.xy += uWind.xy * drift;
  float sw = age * 9.0 + s1 * 40.0;
  P.xy += vec2(sin(sw * 1.3 + s2 * 9.0), cos(sw + s3 * 7.0)) * 45.0 * age * uScale;
  P.xy += (vec2(s1, s3) - 0.5) * 120.0 * uScale;
  vec4 c = uFull * vec4(P, 1.0);
  float mpp = uPx * c.w;
  float r = clamp((9.0 + 8.0 * s2) / mpp, 0.75, 2.4) * (1.0 - 0.5 * age);
  vL = smoothstep(0.0, 0.08, age) * pow(1.0 - age, 1.4) * (0.5 + 0.5 * sin(uTime * (9.0 + 8.0 * s1) + s3 * 30.0)) * (0.45 + 0.55 * iB.y);
  vL *= clamp(75.0 / mpp, 0.12, 1.0); // from far away the sparks of many flames fall on the same pixel
  vP = position.xy;
  vW = c.w;
  gl_Position = vec4(c.xy + vec2(position.x, position.y * 2.0 - 1.0) * r * 2.0 / uCss * c.w, c.z, c.w);
  if (c.w < 1.0) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
}
`;

const EMBER_FS = /* glsl */ `
${COMMON}
in vec2 vP;
in float vL;
in float vW;
out vec4 outColor;
uniform float uGain;
void main() {
  vec2 uv = gl_FragCoord.xy / uRes;
  float gw = groundW(uv, rayAt(uv * 2.0 - 1.0));
  if (gw < vW * 0.985) discard;
  vec2 q = vec2(vP.x, vP.y * 2.0 - 1.0);
  float d = max(0.0, 1.0 - dot(q, q));
  outColor = vec4(vec3(1.0, 0.52, 0.16) * d * vL * uGain * (0.7 + 1.3 * uNight), 1.0);
}
`;

/** A deterministic 0..1 value per cell. */
function cellHash(i: number): number {
  let h = Math.imul(i ^ 0x9e3779b9, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

export class Flames {
  /** flames, and embers, into the current target */
  readonly scene = new THREE.Scene();
  readonly emissive = new THREE.Scene();
  readonly embers = new THREE.Scene();
  max = MAX;
  count = 0;
  private a = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 4), 4);
  private b = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 4), 4);
  private geo = new THREE.InstancedBufferGeometry();
  readonly uRes = { value: new THREE.Vector2(1, 1) };
  private uGain = { value: 1 };
  private uLean = { value: new THREE.Vector2() };
  private uWind = { value: new THREE.Vector3() };
  private uScale = { value: 1 };
  private key = "";
  private dets: { x: number; y: number; h: number; e: number; seed: number }[] = [];

  constructor(
    private ctx: FxContext,
    private bundle: IncidentBundle,
    private field: FireField,
    private cellXY: (gx: number, gy: number) => [number, number],
    private ground: (gx: number, gy: number) => number,
  ) {
    const g = this.geo;
    g.setAttribute("position", new THREE.BufferAttribute(new Float32Array([-1, 0, 0, 1, 0, 0, 1, 1, 0, -1, 1, 0]), 3));
    g.setIndex([0, 1, 2, 0, 2, 3]);
    this.a.setUsage(THREE.DynamicDrawUsage);
    this.b.setUsage(THREE.DynamicDrawUsage);
    g.setAttribute("iA", this.a);
    g.setAttribute("iB", this.b);
    g.instanceCount = 0;
    const u = { ...ctx.u, uRes: this.uRes, uGain: this.uGain, uLean: this.uLean, uWind: this.uWind, uScale: this.uScale };
    const over = {
      transparent: true,
      depthTest: false,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.CustomBlending,
      blendEquation: THREE.AddEquation,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneMinusSrcAlphaFactor,
      blendSrcAlpha: THREE.OneFactor,
      blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
    };
    const add = { ...over, blendDst: THREE.OneFactor, blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor };
    this.scene.add(mesh(g, pass(FLAME_FS, FLAME_VS, u, over)));
    this.emissive.add(mesh(g, pass(FLAME_FS, FLAME_VS, u, add, { EMISSIVE: 1 })));
    this.embers.add(mesh(g, pass(EMBER_FS, EMBER_VS, u, add)));
  }

  /** Pick the cells that are burning at `time` (epoch s). */
  update(time: number, gain: number, windToward: number, windKmh: number) {
    this.uGain.value = gain;
    const F = this.field;
    const ctx = this.ctx;
    const wa = (windToward * Math.PI) / 180;
    const wx = Math.sin(wa);
    const wy = Math.cos(wa);
    this.uWind.value.set(wx, wy, windKmh / 3.6);
    const k = Math.min(0.62, 0.12 + windKmh * 0.011);
    this.uLean.value.set((wx * ctx.right.x + wy * ctx.right.y) * k, (wx * ctx.up.x + wy * ctx.up.y) * k * 0.6);
    this.uScale.value = Math.max(1, ctx.exaggeration || 1);
    const key = `${Math.floor(time / 60)}|${this.max}|${gain > 0}|${ctx.exaggeration}|${this.groundRev}`;
    if (key === this.key) return;
    this.key = key;
    let n = 0;
    const A = this.a.array as Float32Array;
    const B = this.b.array as Float32Array;
    if (gain > 0) {
      const T = (time - F.t0) / 3600;
      const push = (gx: number, gy: number, seed: number, size: number, heat: number) => {
        const [x, y] = this.cellXY(gx, gy);
        const j = n * 4;
        A[j] = x;
        A[j + 1] = y;
        A[j + 2] = this.ground(gx, gy);
        A[j + 3] = seed;
        B[j] = size;
        B[j + 1] = heat;
        n++;
      };
      // the running edge: cells within a cell or two behind the front, where it is really moving
      const hi = F.upper(T);
      const lo = F.upper(T - 3);
      const cand: number[] = [];
      for (let q = hi - 1; q >= lo; q--) {
        const i = F.order[q];
        const v = F.speed[i];
        if (v < 14) continue;
        const behind = (T - F.hours[i]) * v;
        if (behind < Math.max(F.cellM * 1.3, 110)) cand.push(i);
      }
      const room = Math.floor(this.max * 0.78);
      const p = Math.min(1, room / Math.max(1, cand.length));
      for (const i of cand) {
        if (n >= room) break;
        const h = cellHash(i);
        if (h > p) continue;
        const v = Math.min(1, Math.log2(1 + F.speed[i] / 40) / 6);
        const j1 = cellHash(i + 7919);
        push((i % F.width) + 0.1 + 0.8 * j1, ((i / F.width) | 0) + 0.1 + 0.8 * cellHash(i + 104729), j1, Math.min(1, 0.25 + 0.5 * F.energy[i] + 0.35 * v), 0.4 + 0.6 * F.energy[i]);
      }
      // the newest satellite fire pixels, brightest first
      const [i0, i1] = detectionRange(this.bundle, time, 3.5 * 3600);
      const d = this.bundle.detections;
      this.dets.length = 0;
      for (let q = i0; q < i1; q++) {
        const age = (time - (F.t0 + d.t[q] * 60)) / 3600;
        const [gx, gy] = lngLatToGrid(this.bundle, d.lon[q], d.lat[q]);
        if (gx < 0 || gy < 0 || gx >= F.width || gy >= F.height) continue;
        const e = Math.min(1, Math.log1p(d.frp[q]) / 5.5) * (1 - age / 3.5);
        this.dets.push({ x: gx, y: gy, h: age, e, seed: cellHash(q * 31 + 5) });
      }
      this.dets.sort((a, z) => z.e * (0.5 + z.seed) - a.e * (0.5 + a.seed));
      for (const q of this.dets) {
        if (n >= this.max) break;
        if (q.e < 0.16) break;
        const jx = (q.seed - 0.5) * (430 / F.cellM); // anywhere inside the 375 m pixel
        const jy = (cellHash(Math.floor(q.seed * 1e6)) - 0.5) * (430 / F.cellM);
        push(q.x + jx, q.y + jy, q.seed, q.e * (0.35 + 0.5 * q.seed), 0.3 + 0.6 * q.e);
      }
    }
    this.count = n;
    this.geo.instanceCount = n;
    if (n) {
      this.a.clearUpdateRanges();
      this.b.clearUpdateRanges();
      this.a.addUpdateRange(0, n * 4);
      this.b.addUpdateRange(0, n * 4);
      this.a.needsUpdate = true;
      this.b.needsUpdate = true;
    }
  }

  /** bump when the ground heights change (terrain loaded, exaggeration) */
  groundRev = 0;

  dispose() {
    this.geo.dispose();
  }
}
