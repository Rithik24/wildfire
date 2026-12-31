// Smoke. Puffs are born over the hottest parts of the fire, rise to the modelled plume top and
// drift with the observed wind; all motion happens in the vertex shader. They are drawn at reduced
// resolution into their own target with soft terrain intersections, then laid over the map. A
// second, tiny pass renders the same puffs from above: that density map casts the smoke's shadow.

import * as THREE from "three";
import { mesh, pass, type FxContext } from "./context";
import { COMMON } from "./glsl";

const MAX = 1600;
const LIFE = 17; // s of animation from birth to dissolving
const SHADE = 192;

export interface SmokeSource {
  x: number;
  y: number;
  z: number; // local metres
  strength: number; // 0..1
}

const PATH = /* glsl */ `
in vec3 position;
in vec4 iA;  // origin, birth
in vec4 iB;  // drift (local m over a lifetime), strength, seed
uniform float uTop;
uniform float uWide;   // metres the plume is scaled by across: grows slower than its height
uniform float uCalm;   // 1 = still air, the top spreads into an umbrella
uniform float uLife;
float h1(float n) { return fract(sin(n * 127.1 + 3.1) * 43758.5453); }
// where a puff sits in the plume's cross-section: a disc, slightly flattened
vec3 place(float seed) {
  float a = h1(seed * 13.0) * 6.2832;
  return vec3(vec2(cos(a), sin(a)) * sqrt(h1(seed * 29.0)), (h1(seed * 23.0) - 0.5) * 1.2);
}
// position and radius of a puff at age 0..1
vec4 puff(float age, float seed) {
  float s = iB.z;
  float top = uTop * (0.50 + 0.38 * s + 0.20 * h1(seed * 17.0));
  float climb = (1.0 - exp(-3.4 * age)) / (1.0 - exp(-3.4));
  vec3 P = iA.xyz;
  P.z += 40.0 + top * climb;
  // wind shear: the column leans over as it climbs
  P.xy += iB.xy * pow(age, 1.25) * (0.78 + 0.44 * h1(seed * 5.0));
  // a tight column that opens as it climbs; in still air the top spreads flat
  float open = smoothstep(0.0, 1.0, age);
  vec3 off = place(seed) * uWide * mix(0.03, 0.30 + 0.24 * uCalm, open) * (0.6 + 0.4 * s);
  off.z *= mix(1.0, 0.75 - 0.35 * uCalm, open);
  P += off;
  float r = mix(0.05, 0.33, pow(age, 0.8)) * uWide * (0.62 + 0.45 * s + 0.25 * h1(seed * 9.0));
  // slow large-scale meander
  float m = uTime * 0.16;
  P.x += sin(m + seed * 30.0 + age * 4.0) * r * 0.42;
  P.y += cos(m * 1.2 + seed * 47.0 + age * 3.4) * r * 0.42;
  P.z += sin(m * 0.9 + seed * 71.0) * r * 0.16;
  return vec4(P, r);
}
`;

const VS = /* glsl */ `
${COMMON}
${PATH}
uniform mat4 uFull;
uniform vec2 uCss;
out vec2 vP;
out vec4 vS;   // age, seed, strength, radius
out vec2 vR;   // rotation
out float vW;
out float vH;  // height above source / plume top
out float vLit; // which side of the plume this puff is on: 1 = facing the sun
uniform vec3 uSun;
void main() {
  float seed = iB.w;
  float age = (uTime - iA.w) / (uLife * (0.82 + 0.36 * h1(seed * 3.0)));
  if (age < 0.0 || age >= 1.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  vec4 q = puff(age, seed);
  vec4 c = uFull * vec4(q.xyz, 1.0);
  if (c.w < 1.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  float rp = q.w / (uPx * c.w);
  vP = position.xy;
  float rot = seed * 40.0 + (h1(seed) - 0.5) * age * 2.4;
  vR = vec2(cos(rot), sin(rot));
  vS = vec4(age, seed, iB.z, q.w);
  vW = c.w;
  vH = (q.z - iA.z) / max(uTop, 1.0);
  vLit = dot(normalize(place(seed) + vec3(0.0, 0.0, 0.25)), uSun) * 0.5 + 0.5;
  gl_Position = vec4(c.xy + position.xy * rp * 2.0 / uCss * c.w, c.z, c.w);
}
`;

const FS = /* glsl */ `
${COMMON}
in vec2 vP;
in vec4 vS;
in vec2 vR;
in float vW;
in float vH;
in float vLit;
out vec4 outColor;
uniform vec3 uSunV, uSunCol;
uniform float uOpacity;
void main() {
  float r2 = dot(vP, vP);
  if (r2 >= 1.0) discard;
  vec2 uv = gl_FragCoord.xy / uRes;
  float gw = groundW(uv, rayAt(uv * 2.0 - 1.0));
  float vis = clamp((gw - vW) * uMpw / (0.55 * vS.w) + 0.6, 0.0, 1.0); // soft where it meets the ground
  if (vis <= 0.0) discard;
  float age = vS.x;
  vec2 q = vec2(vP.x * vR.x - vP.y * vR.y, vP.x * vR.y + vP.y * vR.x);
  vec2 o = vec2(vS.y * 13.7, vS.y * 7.3);
  // billowing: cellular lobes when young, fraying into wisps with age
  vec2 roll = vec2(0.0, -age * 0.10);
  vec4 a = texture(uNoise, q * 0.17 + o + roll);
  vec4 b = texture(uNoise, q * 0.43 + o * 1.7 + roll * 2.0);
  // close to the camera a puff covers hundreds of pixels: give it finer billows
  float big = smoothstep(90.0, 420.0, vS.w / (uPx * vW));
  if (big > 0.0) b = mix(b, 0.55 * b + 0.45 * texture(uNoise, q * 1.15 + o * 2.3 + roll * 3.0), big);
  float n = mix(a.b * 0.62 + b.b * 0.38, a.r * 0.6 + b.g * 0.4, smoothstep(0.15, 0.8, age));
  float fall = 1.0 - r2;
  float thr = 0.18 + 0.42 * age;
  float dens = smoothstep(thr - 0.22 + 0.10 * big, thr + 0.38 - 0.08 * big, n * 1.02 + fall * 0.52 - 0.40) * smoothstep(0.0, 0.85, fall);
  if (dens <= 0.003) discard;
  // a bumpy sphere for light
  float e = 0.03;
  float nx = texture(uNoise, q * 0.17 + o + roll + vec2(e, 0.0)).b - a.b;
  float ny = texture(uNoise, q * 0.17 + o + roll + vec2(0.0, e)).b - a.b;
  if (big > 0.0) {
    vec2 q2 = q * 0.43 + o * 1.7 + roll * 2.0;
    float b0 = texture(uNoise, q2).b;
    nx += (texture(uNoise, q2 + vec2(e, 0.0)).b - b0) * 0.8 * big;
    ny += (texture(uNoise, q2 + vec2(0.0, e)).b - b0) * 0.8 * big;
  }
  vec2 bump = vec2(nx * vR.x + ny * vR.y, -nx * vR.y + ny * vR.x);
  vec3 N = normalize(vec3(vP * 0.85 - bump * 5.0, sqrt(max(0.05, 1.0 - r2 * 0.8))));
  float L = clamp(dot(N, uSunV) * 0.5 + 0.5, 0.0, 1.0);
  L = mix(L, vLit, 0.42);
  L = mix(L, 1.0, 0.10 * age);
  float ao = mix(0.55, 1.0, smoothstep(0.0, 0.55, vH)) * (0.70 + 0.42 * n) * mix(0.74, 1.10, vLit);
  // brown-grey near the fire, ashy white aloft
  vec3 alb = mix(vec3(0.36, 0.31, 0.28), vec3(0.80, 0.775, 0.75), smoothstep(0.05, 0.75, vH + age * 0.25));
  float day = 1.0 - uNight;
  vec3 amb = mix(vec3(0.105, 0.112, 0.160), vec3(0.40, 0.43, 0.49), day);
  vec3 col = alb * (amb + uSunCol * (0.16 + 0.80 * L * L)) * ao;
  // looking towards a low sun, thin smoke lights up
  float hg = pow(clamp(-uSunV.z, 0.0, 1.0), 3.0);
  col += uSunCol * hg * 0.35 * (1.0 - dens) * day;
  // the fire lights the underside of the column
  float under = exp(-vH * mix(7.0, 4.2, uNight)) * (0.35 + 0.65 * clamp(-vP.y * 0.8 + 0.5, 0.0, 1.0)) * vS.z;
  float flick = 0.85 + 0.15 * sin(uTime * 5.0 + vS.y * 30.0);
  col += vec3(1.0, 0.36, 0.08) * under * (0.28 + 1.5 * uNight) * flick;
  float fade = smoothstep(0.0, 0.07, age) * (1.0 - smoothstep(0.40, 1.0, age));
  float nearCam = smoothstep(0.3, 1.8, vW * uMpw / vS.w);
  float alpha = dens * fade * vis * nearCam * (0.42 + 0.58 * smoothstep(0.02, 0.40, vH)) * uOpacity * (0.28 + 0.46 * vS.z);
  alpha = clamp(alpha, 0.0, 0.92);
  outColor = vec4(col * alpha, alpha);
}
`;

const SHADE_VS = /* glsl */ `
${COMMON}
${PATH}
uniform vec4 uRect;
out vec2 vP;
out float vA;
void main() {
  float seed = iB.w;
  float age = (uTime - iA.w) / (uLife * (0.82 + 0.36 * h1(seed * 3.0)));
  if (age < 0.0 || age >= 1.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  vec4 q = puff(age, seed);
  vP = position.xy;
  vA = smoothstep(0.0, 0.07, age) * (1.0 - smoothstep(0.45, 1.0, age)) * (0.34 + 0.52 * iB.z);
  gl_Position = vec4(((q.xy + position.xy * q.w - uRect.xy) / uRect.zw) * 2.0 - 1.0, 0.0, 1.0);
}
`;

const SHADE_FS = /* glsl */ `
precision highp float;
in vec2 vP;
in float vA;
out vec4 outColor;
uniform float uOpacity;
void main() {
  float f = max(0.0, 1.0 - dot(vP, vP));
  outColor = vec4(f * vA * uOpacity * 0.55, 0.0, 0.0, 1.0);
}
`;

export class Smoke {
  readonly scene = new THREE.Scene();
  private shadeScene = new THREE.Scene();
  readonly shade: THREE.WebGLRenderTarget;
  readonly rect = new THREE.Vector4(0, 0, 1, 1);
  readonly uRes = { value: new THREE.Vector2(1, 1) };
  max = MAX;
  private geo = new THREE.InstancedBufferGeometry();
  private a = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 4).fill(-1e6), 4);
  private b = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 4), 4);
  private head = 0;
  private carry = 0;
  private lastClock = NaN;
  private lastTime = NaN;
  private lastMax = 0;
  private seq = 0;
  private uTop = { value: 1500 };
  private uWide = { value: 1500 };
  private uCalm = { value: 0 };
  private uOpacity = { value: 0 };
  private camera = new THREE.Camera();
  private lastBirth = -1e9;
  private wasOn = false;

  constructor(private ctx: FxContext) {
    const g = this.geo;
    g.setAttribute("position", new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3));
    g.setIndex([0, 1, 2, 0, 2, 3]);
    this.a.setUsage(THREE.DynamicDrawUsage);
    this.b.setUsage(THREE.DynamicDrawUsage);
    g.setAttribute("iA", this.a);
    g.setAttribute("iB", this.b);
    g.instanceCount = 0;
    this.shade = new THREE.WebGLRenderTarget(SHADE, SHADE, { type: THREE.HalfFloatType, depthBuffer: false });
    const own = { uTop: this.uTop, uWide: this.uWide, uCalm: this.uCalm, uLife: { value: LIFE }, uOpacity: this.uOpacity };
    const base = { transparent: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide, blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendSrcAlpha: THREE.OneFactor };
    this.scene.add(mesh(g, pass(FS, VS, { ...ctx.u, ...own, uRes: this.uRes }, { ...base, blendDst: THREE.OneMinusSrcAlphaFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor })));
    this.shadeScene.add(mesh(g, pass(SHADE_FS, SHADE_VS, { ...ctx.u, ...own, uRes: this.uRes, uRect: { value: this.rect } }, { ...base, blendDst: THREE.OneFactor, blendDstAlpha: THREE.OneFactor })));
  }

  /** Anything still in the air? */
  get active(): boolean {
    return this.uOpacity.value > 0 && this.ctx.u.uTime.value - this.lastBirth < LIFE * 1.2;
  }

  private rand(): number {
    this.seq = (this.seq + 0x6d2b79f5) | 0;
    let t = Math.imul(this.seq ^ (this.seq >>> 15), 1 | this.seq);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  private emit(src: SmokeSource[], total: number, birth: number, dx: number, dy: number, thin: number) {
    let r = this.rand() * total;
    let s = src[0];
    for (const q of src) {
      r -= q.strength;
      if (r <= 0) {
        s = q;
        break;
      }
    }
    const j = this.head * 4;
    this.head = (this.head + 1) % this.max;
    const A = this.a.array as Float32Array;
    const B = this.b.array as Float32Array;
    const jr = 320 * Math.sqrt(this.rand());
    const ja = this.rand() * Math.PI * 2;
    A[j] = s.x + Math.cos(ja) * jr;
    A[j + 1] = s.y + Math.sin(ja) * jr;
    A[j + 2] = s.z;
    A[j + 3] = birth;
    B[j] = dx;
    B[j + 1] = dy;
    B[j + 2] = Math.min(1, s.strength) * thin;
    B[j + 3] = this.rand();
    this.lastBirth = Math.max(this.lastBirth, birth);
  }

  /**
   * @param clock   animation time (s); constant when effects are frozen
   * @param time    timeline (epoch s)
   * @param power   total fire power (MW): small fires make thin smoke
   */
  update(clock: number, time: number, src: SmokeSource[], opacity: number, top: number, windToward: number, windKmh: number, power: number, playing: boolean) {
    this.uOpacity.value = opacity;
    const exag = Math.min(1.7, Math.max(1, this.ctx.exaggeration || 1));
    const H = Math.max(700, top) * exag;
    // ease the column height so it does not jump at an overpass
    this.uTop.value = Number.isNaN(this.lastClock) || !playing ? H : this.uTop.value + (H - this.uTop.value) * 0.05;
    this.uWide.value = Math.min(this.uTop.value, 2200 + 0.36 * this.uTop.value);
    this.uCalm.value = Math.max(0, 1 - windKmh / 18);
    if (this.max !== this.lastMax) {
      (this.a.array as Float32Array).fill(-1e6);
      this.head = 0;
      this.lastTime = NaN;
      this.lastMax = this.max;
      this.geo.instanceCount = this.max;
    }
    const total = src.reduce((s, q) => s + q.strength, 0);
    const on = opacity > 0 && total > 0;
    const wa = (windToward * Math.PI) / 180;
    const len = Math.max(700, top) * (1.3 + windKmh * 0.14);
    const dx = Math.sin(wa) * len;
    const dy = Math.cos(wa) * len;
    const thin = Math.min(1, 0.25 + Math.log10(1 + power) / 5.2);
    const jump = Number.isNaN(this.lastTime) || (!playing && Math.abs(time - this.lastTime) > 60) || (playing && Math.abs(time - this.lastTime) > 12 * 3600) || on !== this.wasOn;
    if (jump) {
      // a new instant: fill the sky as if the plume had been running all along
      (this.a.array as Float32Array).fill(-1e6);
      this.head = 0;
      this.seq = 1234567;
      this.lastBirth = -1e9;
      if (on) for (let i = 0; i < this.max; i++) this.emit(src, total, clock - LIFE * (1 - i / this.max), dx, dy, thin);
      this.carry = 0;
    } else if (on) {
      this.carry += Math.max(0, Math.min(0.25, clock - this.lastClock)) * (this.max / LIFE);
      const n = Math.min(this.max, Math.floor(this.carry));
      this.carry -= n;
      for (let i = 0; i < n; i++) this.emit(src, total, clock - (i / Math.max(1, n)) * 0.02, dx, dy, thin);
      if (n === 0 && !jump) {
        this.wasOn = on;
        this.lastClock = clock;
        this.lastTime = time;
        this.frame(src, dx, dy);
        return;
      }
    }
    this.wasOn = on;
    this.lastClock = clock;
    this.lastTime = time;
    this.a.needsUpdate = true;
    this.b.needsUpdate = true;
    this.frame(src, dx, dy);
  }

  /** The ground rectangle the shadow map covers: every source and its plume. */
  private frame(src: SmokeSource[], dx: number, dy: number) {
    if (!src.length) return;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const s of src) {
      x0 = Math.min(x0, s.x, s.x + dx);
      x1 = Math.max(x1, s.x, s.x + dx);
      y0 = Math.min(y0, s.y, s.y + dy);
      y1 = Math.max(y1, s.y, s.y + dy);
    }
    const m = this.uTop.value * 0.8;
    this.rect.set(x0 - m, y0 - m, x1 - x0 + 2 * m, y1 - y0 + 2 * m);
  }

  renderShade() {
    const r = this.ctx.renderer;
    r.setRenderTarget(this.shade);
    r.setClearColor(0x000000, 0);
    r.clear(true, false, false);
    r.render(this.shadeScene, this.camera);
    r.setRenderTarget(null);
  }

  /** Offset (local m) from the ground to the smoke along the sun, and how dark the shadow is. */
  shadowOffset(out: THREE.Vector3) {
    const s = this.ctx.u.uSun.value;
    const h = this.uTop.value * 0.6;
    const k = h / Math.max(s.z, 0.28);
    out.set(s.x * k, s.y * k, this.active ? 0.52 * (1 - this.ctx.u.uNight.value) : 0);
  }

  dispose() {
    this.geo.dispose();
    this.shade.dispose();
  }
}
