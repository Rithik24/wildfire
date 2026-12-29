// What a drone's gimbal camera sees, ray-marched over the real terrain: elevation, Sentinel-2
// colour, and the arrival-time grid for what is burning, smouldering or cold. Infrared looks
// straight through smoke; the daylight camera does not, which is why crews fly both. The scene is
// computed from measured data; flame shapes, canopy and ember texture are drawn.

import * as THREE from "three";
import type { IncidentBundle } from "../../data/types";
import { softwareGl } from "../../lib/gl";
import { mesh, pass, quad } from "./context";
import { HEAT } from "./glsl";
import { fireFieldOf } from "./fireField";
import { noiseTexture } from "./noise";

export type Palette = "ironbow" | "whitehot" | "blackhot" | "eo";

const VS = /* glsl */ `
precision highp float;
in vec3 position;
out vec2 vN;
void main() { vN = position.xy; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;

const FS = /* glsl */ `
precision highp float;
precision highp sampler2D;
${HEAT}
in vec2 vN;
out vec4 outColor;
uniform sampler2D uA;     // elevation (coarse + fine), arrival hours (coarse + fine)
uniform sampler2D uB;     // severity, burned mask, energy, front speed
uniform sampler2D uPre, uPost, uNoise, uLut;
uniform vec2 uSpan;       // grid size in metres
uniform vec3 uCam, uFwd, uRight, uUp;
uniform vec2 uFov;        // tan of the half angles
uniform float uT, uTime, uDay, uIR, uRow, uHasImg, uPostK, uZMax, uFrame;
uniform vec3 uSun, uWind; // wind: unit vector, m/s
uniform vec4 uImg;        // image rectangle in grid uv
uniform int uSteps;

vec2 uvOf(vec2 p) { return vec2(p.x, -p.y) / uSpan; }
float ign(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }

float canopy(vec2 p) {
  vec4 n = textureLod(uNoise, p / 420.0, 1.0);
  vec4 m = textureLod(uNoise, p / 130.0, 0.0);
  return n.b * 7.0 + m.b * 6.0;
}

// terrain height, hours since the front passed (negative: not yet), and metres behind it
float ground(vec2 p, out float age, out float dist, out vec4 b) {
  vec2 uv = uvOf(p);
  vec4 a = textureLod(uA, uv, 0.0);
  b = textureLod(uB, uv, 0.0);
  vec4 n = textureLod(uNoise, p / 700.0, 0.0);
  age = uT - (a.b + a.a) + (n.r - 0.5) * 0.12;
  float speed = exp2(b.a * 13.0) - 1.0;
  dist = age * max(speed, 6.0);
  return a.r + a.g;
}

// strength of open flame at a ground point
float flame(float age, float dist, vec4 b) {
  if (age < 0.0 || b.g < 0.35) return 0.0;
  float act = smoothstep(0.24, 0.52, b.a);
  return act * exp(-dist / 70.0) * (0.65 + 0.6 * b.b) + 0.16 * b.b * exp(-age / 0.6);
}

vec3 sky(vec3 d) {
  float h = clamp(d.z, 0.0, 1.0);
  vec3 day = mix(vec3(0.80, 0.78, 0.74), vec3(0.36, 0.52, 0.74), pow(h, 0.45));
  vec3 night = mix(vec3(0.085, 0.070, 0.085), vec3(0.018, 0.024, 0.050), pow(h, 0.4));
  return mix(night, day, uDay);
}

void main() {
  vec3 rd = normalize(uFwd + uRight * vN.x * uFov.x + uUp * vN.y * uFov.y);
  float jit = ign(gl_FragCoord.xy + uFrame * 5.588);
  float t = 4.0, tHit = -1.0, prev = 4.0;
  float age, dist; vec4 b;
  float glow = 0.0;     // light gathered from flames along the ray
  float cover = 0.0;
  float far = 26000.0;
  if (rd.z > 0.0) far = min(far, (uZMax + 60.0 - uCam.z) / rd.z);
  for (int i = 0; i < uSteps; i++) {
    vec3 p = uCam + rd * t;
    float h = ground(p.xy, age, dist, b);
    float burned = step(0.0, age) * step(0.35, b.g);
    float cz = t < 5000.0 ? canopy(p.xy) * mix(1.0, 0.35, burned) * (1.0 - t / 5000.0) : 0.0;
    float dz = p.z - h - cz;
    if (dz < 0.0) { tHit = t; break; }
    // inside the flame layer: gather light
    float top = 20.0 + 55.0 * b.b;
    float stepL = clamp(dz * 0.42, 3.0 + t * 0.006, 420.0);
    if (dz < top * 1.6) {
      float L = flame(age, dist, b);
      if (L > 0.02) {
        float y = dz / top;
        vec2 q = vec2(dot(p.xy, uRight.xy), 0.0);
        float n1 = textureLod(uNoise, vec2(q.x / 150.0, (p.z / 170.0) - uTime * 0.33) + p.xy / 2100.0, 0.0).r;
        float n2 = textureLod(uNoise, vec2(q.x / 52.0, (p.z / 74.0) - uTime * 0.62) + p.yx / 900.0, 0.0).g;
        float f = smoothstep(0.28 + 0.55 * y, 0.62 + 0.45 * y, n1 * 0.62 + n2 * 0.5) * smoothstep(1.5, 0.2, y);
        glow += f * L * min(stepL, 30.0) * 0.17;
        cover += f * L * min(stepL, 30.0) * 0.08;
      }
      stepL = min(stepL, 5.0 + t * 0.008);
    }
    prev = t;
    t += stepL * (0.85 + 0.3 * jit);
    if (t > far) break;
    if (i == uSteps - 1) tHit = t; // out of steps while skimming a ridge: that is ground
  }

  vec3 col;
  float temp;
  if (tHit > 0.0) {
    // refine the hit
    float a0 = prev, a1 = tHit;
    for (int i = 0; i < 5; i++) {
      float m = 0.5 * (a0 + a1);
      vec3 p = uCam + rd * m;
      float h = ground(p.xy, age, dist, b);
      float cz = m < 5000.0 ? canopy(p.xy) * mix(1.0, 0.35, step(0.0, age) * step(0.35, b.g)) * (1.0 - m / 5000.0) : 0.0;
      if (p.z - h - cz < 0.0) a1 = m; else a0 = m;
    }
    tHit = a1;
    vec3 p = uCam + rd * tHit;
    float h0 = ground(p.xy, age, dist, b);
    float e = max(26.0, tHit * 0.004);
    float x1, x2; vec4 bb;
    float hx = ground(p.xy + vec2(e, 0.0), x1, x2, bb) + canopy(p.xy + vec2(e, 0.0)) * 0.9;
    float hy = ground(p.xy + vec2(0.0, e), x1, x2, bb) + canopy(p.xy + vec2(0.0, e)) * 0.9;
    float hc = h0 + canopy(p.xy) * 0.9;
    vec3 N = normalize(vec3(hc - hx, hc - hy, e));
    vec4 n1 = texture(uNoise, p.xy / 210.0);
    vec4 n2 = texture(uNoise, p.yx / 60.0);
    float fine = 1.0 - smoothstep(900.0, 5000.0, tHit);
    vec2 iuv = (uvOf(p.xy) - uImg.xy) / uImg.zw;
    vec3 alb = vec3(0.30, 0.31, 0.22);
    if (uHasImg > 0.5 && all(greaterThan(iuv, vec2(0.0))) && all(lessThan(iuv, vec2(1.0)))) {
      alb = mix(texture(uPre, iuv).rgb, texture(uPost, iuv).rgb, uPostK);
      alb = pow(alb, vec3(1.25)) * 1.15;
    }
    vec4 n3 = texture(uNoise, p.xy / 23.0);
    alb *= mix(1.0, 0.30 + 1.45 * (n1.b * 0.3 + n2.b * 0.4 + n3.b * 0.3), 0.85 * fine + 0.1);
    float in1 = b.g > 0.35 && age >= 0.0 ? 1.0 : 0.0;
    float sev = b.r * 1.27;
    float s = smoothstep(0.08, 0.6, sev);
    float lum = dot(alb, vec3(0.33));
    float dif = max(dot(N, uSun), 0.0);
    float L = flame(age, dist, b);
    // embers and smouldering logs
    float pts = smoothstep(0.66, 0.92, n2.b * 0.6 + n1.b * 0.42);
    float smo = in1 * exp(-age / 9.0) * (0.35 + 0.65 * b.b);
    float mop = in1 * exp(-age / 70.0) * smoothstep(0.80, 0.90, n1.a * 0.4 + n2.b * 0.72) * s;

    // firelight on whatever is nearby
    float near = 0.0;
    for (int k = 0; k < 6; k++) {
      float an = float(k) * 1.047 + jit * 1.047, rr = 45.0 + 60.0 * float(k % 3);
      float ag, ds; vec4 bk;
      ground(p.xy + vec2(cos(an), sin(an)) * rr, ag, ds, bk);
      near += flame(ag, ds, bk) / (1.0 + rr / 70.0);
    }
    near /= 3.0;

    if (uIR > 0.5) {
      temp = mix(0.10, 0.20, uDay) + (0.13 * dif + 0.05 * (1.0 - lum)) * uDay + 0.035 * (n1.b - 0.5) + 0.03 * (lum - 0.3);
      if (in1 > 0.5) {
        float cool = exp(-age / 6.0), slow = exp(-age / 40.0);
        vec4 n0 = texture(uNoise, p.xy / 900.0 + 0.3);
        float mott = smoothstep(0.25, 0.85, n0.r * 0.45 + n1.b * 0.35 + n2.r * 0.25);
        temp += 0.04 * uDay * s + slow * (0.03 + 0.10 * s) * (0.4 + 1.1 * n1.r) + cool * (0.04 + 0.30 * mott * mott) * (0.55 + 0.45 * b.b) + smo * pts * 0.45 + mop * 0.36;
      }
      temp += near * 0.07 + L * (0.22 + 0.42 * n2.r);
    } else {
      vec3 ch = mix(vec3(0.17, 0.135, 0.11), vec3(0.055, 0.050, 0.048), s) * (0.7 + 0.7 * n1.g);
      ch = mix(ch, vec3(0.40, 0.385, 0.37), smoothstep(0.6, 0.8, n1.b * 0.6 + n2.g * 0.4) * s * 0.4);
      alb = mix(alb, ch, in1 * (1.0 - 0.9 * uPostK));
      vec3 sunC = mix(vec3(1.0, 0.70, 0.42), vec3(1.0, 0.96, 0.88), smoothstep(0.08, 0.45, uSun.z)) * uDay;
      vec3 amb = mix(vec3(0.115, 0.135, 0.20) * (0.55 + 0.9 * max(N.z * 0.6 + N.x * 0.5, 0.0)), vec3(0.34, 0.39, 0.46), uDay);
      col = alb * (amb + sunC * dif * 1.25);
      col += alb * vec3(1.0, 0.42, 0.12) * near * mix(1.6, 0.7, uDay);
      float em = L * (0.7 + 1.3 * n2.r) + smo * pts * 0.9 + mop * 0.4;
      col += tone(heat(em * 1.2)) * (0.6 + 0.4 * (1.0 - uDay));
      float fog = 1.0 - exp(-tHit / 15000.0);
      col = mix(col, sky(vec3(0.0)), fog);
    }
  } else {
    temp = 0.03 + 0.05 * clamp(0.3 - rd.z, 0.0, 0.3);
    col = sky(rd);
  }

  if (uIR > 0.5) {
    temp += glow * 0.8;                       // smoke is clear in the long-wave infrared
    temp = temp < 0.75 ? temp : 0.75 + 0.25 * (1.0 - exp(-(temp - 0.75) * 2.2)); // sensor saturates softly
    float grain = fract(sin(dot(gl_FragCoord.xy + uFrame * 17.0, vec2(12.9898, 78.233))) * 43758.5453) - 0.5;
    temp += grain * 0.022;
    outColor = vec4(texture(uLut, vec2(clamp(temp, 0.004, 0.996), uRow)).rgb, 1.0);
    return;
  }

  // smoke in the visible: rises off the front and leans with the wind
  float tEnd = tHit > 0.0 ? tHit : min(far, 9000.0);
  vec3 smokeC = vec3(0.0);
  float Tr = 1.0;
  float tt = 40.0;
  for (int i = 0; i < 26; i++) {
    float dt = max(26.0, tt * 0.13);
    vec3 p = uCam + rd * (tt + dt * jit);
    if (tt > tEnd || Tr < 0.03) break;
    vec4 a = textureLod(uA, uvOf(p.xy), 0.0);
    float z = p.z - a.r - a.g;
    if (z > 4.0 && z < 750.0) {
      vec2 up = p.xy - uWind.xy * (z * (0.35 + uWind.z * 0.16));   // where this smoke left the ground
      float ag, ds; vec4 bk;
      ground(up, ag, ds, bk);
      float src = flame(ag, ds, bk) * 1.3 + 0.16 * step(0.0, ag) * step(0.35, bk.g) * exp(-ag / 4.0) * bk.b;
      float spread = 90.0 + z * 0.55;
      ground(up + vec2(spread, 0.0) * (jit - 0.5) * 2.0, ag, ds, bk);
      src = max(src, flame(ag, ds, bk));
      vec4 n = textureLod(uNoise, p.xy / 1100.0 + vec2(0.0, z / 900.0 - uTime * 0.035), 0.0);
      vec4 m = textureLod(uNoise, p.yx / 360.0 + vec2(z / 420.0 - uTime * 0.07, 0.0), 0.0);
      float d = src * smoothstep(0.34, 0.86, n.b * 0.65 + m.b * 0.45) * smoothstep(4.0, 60.0, z) * exp(-z / 420.0) * 0.0065;
      float al = 1.0 - exp(-d * dt);
      vec3 c = mix(vec3(0.030, 0.030, 0.042), vec3(0.86, 0.82, 0.78), uDay) * (0.62 + 0.6 * n.r) + vec3(1.0, 0.34, 0.08) * exp(-z / 90.0) * mix(0.55, 0.22, uDay);
      smokeC += Tr * al * c;
      Tr *= 1.0 - al;
    }
    tt += dt;
  }
  vec3 fl = min(tone(heat(glow * 1.15)) * vec3(1.12, 1.0, 0.86), 1.0);
  col = mix(col, fl, clamp(cover, 0.0, 1.0)) + fl * 0.45;
  col = col * mix(Tr, 1.0, 0.25 * clamp(cover, 0.0, 1.0)) + smokeC;
  float v = 1.0 - 0.32 * dot(vN, vN) * 0.5;
  col = pow(clamp(col * v, 0.0, 1.0), vec3(0.88));
  col += (fract(sin(dot(gl_FragCoord.xy + uFrame * 11.0, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) * mix(0.07, 0.018, uDay);
  outColor = vec4(col, 1.0);
}
`;

function lut(): THREE.DataTexture {
  const P: Record<string, [number, number, number, number][]> = {
    ironbow: [
      [0, 2, 2, 14],
      [0.16, 30, 4, 82],
      [0.34, 118, 8, 138],
      [0.5, 196, 36, 98],
      [0.64, 236, 92, 26],
      [0.8, 255, 172, 14],
      [0.92, 255, 232, 104],
      [1, 255, 255, 244],
    ],
    whitehot: [
      [0, 6, 7, 8],
      [0.5, 118, 120, 122],
      [1, 255, 255, 255],
    ],
    blackhot: [
      [0, 246, 246, 244],
      [0.5, 138, 138, 138],
      [1, 6, 6, 6],
    ],
  };
  const d = new Uint8Array(256 * 3 * 4);
  Object.values(P).forEach((stops, row) => {
    for (let i = 0; i < 256; i++) {
      const f = i / 255;
      let k = 0;
      while (k < stops.length - 2 && f > stops[k + 1][0]) k++;
      const u = (f - stops[k][0]) / (stops[k + 1][0] - stops[k][0]);
      for (let c = 0; c < 3; c++) d[(row * 256 + i) * 4 + c] = stops[k][c + 1] + (stops[k + 1][c + 1] - stops[k][c + 1]) * u;
      d[(row * 256 + i) * 4 + 3] = 255;
    }
  });
  const t = new THREE.DataTexture(d, 256, 3);
  t.minFilter = t.magFilter = THREE.LinearFilter;
  t.needsUpdate = true;
  return t;
}

export interface CamPose {
  /** grid position of the drone, metres above ground */
  gx: number;
  gy: number;
  agl: number;
  /** grid position the gimbal points at */
  tx: number;
  ty: number;
}

export class DroneView {
  private r: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.Camera();
  private W: number;
  private H: number;
  private cell: number;
  private a: THREE.DataTexture;
  private data: Uint16Array;
  private dem: Float32Array | null = null;
  private u;
  private owned: THREE.Texture[] = [];
  private frame = 0;
  readonly software: boolean;
  /** camera basis of the last frame, for the HUD */
  readonly pos = new THREE.Vector3();
  readonly fwd = new THREE.Vector3();
  readonly right = new THREE.Vector3();
  readonly up = new THREE.Vector3();
  private lift = 0;

  constructor(canvas: HTMLCanvasElement, b: IncidentBundle) {
    this.r = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: false, powerPreference: "high-performance" });
    this.software = softwareGl(this.r.getContext());
    const F = fireFieldOf(b);
    this.W = F.width;
    this.H = F.height;
    this.cell = F.cellM;
    const n = this.W * this.H;
    // a value split in a coarse and a fine half-float keeps full precision through hardware filtering
    this.data = new Uint16Array(n * 4);
    const px = F.field.image.data as Float32Array;
    const half = THREE.DataUtils.toHalfFloat;
    for (let i = 0; i < n; i++) {
      const h = Math.min(6000, Math.max(-20, px[i * 2]));
      const hi = Math.floor(h / 16) * 16;
      this.data[i * 4 + 2] = half(hi);
      this.data[i * 4 + 3] = half(h - hi);
    }
    this.a = new THREE.DataTexture(this.data, this.W, this.H, THREE.RGBAFormat, THREE.HalfFloatType);
    this.a.minFilter = this.a.magFilter = THREE.LinearFilter;
    this.a.needsUpdate = true;
    const src = F.attrib.image.data as Uint8Array;
    const at = new Uint8Array(src);
    for (let i = 0; i < n; i++) at[i * 4 + 1] = px[i * 2 + 1] > 0.5 ? 255 : 0;
    const bt = new THREE.DataTexture(at, this.W, this.H);
    bt.minFilter = bt.magFilter = THREE.LinearFilter;
    bt.needsUpdate = true;
    const l = lut();
    this.owned.push(this.a, bt, l);
    const empty = new THREE.DataTexture(new Uint8Array([90, 92, 70, 255]), 1, 1);
    empty.needsUpdate = true;
    this.u = {
      uA: { value: this.a },
      uB: { value: bt },
      uPre: { value: empty as THREE.Texture },
      uPost: { value: empty as THREE.Texture },
      uNoise: { value: noiseTexture() as THREE.Texture },
      uLut: { value: l },
      uSpan: { value: new THREE.Vector2(this.W * this.cell, this.H * this.cell) },
      uCam: { value: this.pos },
      uFwd: { value: this.fwd },
      uRight: { value: this.right },
      uUp: { value: this.up },
      uFov: { value: new THREE.Vector2(1, 1) },
      uT: { value: 0 },
      uTime: { value: 0 },
      uDay: { value: 1 },
      uIR: { value: 1 },
      uRow: { value: 0.5 / 3 },
      uHasImg: { value: 0 },
      uPostK: { value: 0 },
      uZMax: { value: 0 },
      uFrame: { value: 0 },
      uSun: { value: new THREE.Vector3(0, 0, 1) },
      uWind: { value: new THREE.Vector3() },
      uImg: { value: new THREE.Vector4(0, 0, 1, 1) },
      uSteps: { value: this.software ? 90 : 160 },
    };
    this.scene.add(mesh(quad, pass(FS, VS, this.u, { depthTest: false, depthWrite: false, blending: THREE.NoBlending })));
  }

  setDem(dem: Float32Array) {
    this.dem = dem;
    const half = THREE.DataUtils.toHalfFloat;
    let mx = 0;
    for (let i = 0; i < dem.length; i++) {
      const hi = Math.floor(dem[i] / 16) * 16;
      this.data[i * 4] = half(hi);
      this.data[i * 4 + 1] = half(dem[i] - hi);
      if (dem[i] > mx) mx = dem[i];
    }
    this.u.uZMax.value = mx;
    this.a.needsUpdate = true;
  }

  /** Sentinel-2 images; `rect` is their place on the grid in 0..1. */
  setImagery(pre: HTMLImageElement | null, post: HTMLImageElement | null, rect: [number, number, number, number]) {
    const tex = (im: HTMLImageElement) => {
      const t = new THREE.Texture(im);
      t.flipY = false;
      t.minFilter = THREE.LinearMipmapLinearFilter;
      t.anisotropy = 4;
      t.needsUpdate = true;
      this.owned.push(t);
      return t;
    };
    const p = pre ? tex(pre) : post ? tex(post) : null;
    if (!p) return;
    this.u.uPre.value = p;
    this.u.uPost.value = post ? tex(post) : p;
    this.u.uImg.value.set(...rect);
    this.u.uHasImg.value = 1;
  }

  private z(gx: number, gy: number): number {
    if (!this.dem) return 0;
    const x = Math.min(this.W - 1.001, Math.max(0, gx - 0.5));
    const y = Math.min(this.H - 1.001, Math.max(0, gy - 0.5));
    const i = Math.floor(x);
    const j = Math.floor(y);
    const u = x - i;
    const v = y - j;
    const k = j * this.W + i;
    const d = this.dem;
    return (d[k] * (1 - u) + d[k + 1] * u) * (1 - v) + (d[k + this.W] * (1 - u) + d[k + this.W + 1] * u) * v;
  }

  /** Point the camera. Returns the slant range to the aim point, m. */
  aim(p: CamPose, zoom: number, aspect: number, clock: number): number {
    const c = this.cell;
    const zt = this.z(p.tx, p.ty) + 12;
    const z0 = this.z(p.gx, p.gy) + p.agl;
    // climb until nothing stands between the drone and what it is watching
    let need = 0;
    for (let k = 1; k < 24; k++) {
      const f = k / 24;
      const h = this.z(p.gx + (p.tx - p.gx) * f, p.gy + (p.ty - p.gy) * f) + 28;
      const line = z0 + (zt - z0) * f;
      if (h > line) need = Math.max(need, (h - line) / (1 - f));
    }
    this.lift += (Math.min(need, 900) - this.lift) * (this.frame ? 0.15 : 1);
    this.pos.set(p.gx * c, -p.gy * c, z0 + this.lift);
    const to = new THREE.Vector3(p.tx * c, -p.ty * c, zt);
    const range = to.distanceTo(this.pos);
    // gimbal sway
    const sw = range * 0.006;
    to.x += Math.sin(clock * 0.7) * sw;
    to.y += Math.cos(clock * 0.53) * sw;
    to.z += Math.sin(clock * 0.9 + 1) * sw * 0.6;
    this.fwd.copy(to).sub(this.pos).normalize();
    this.right.crossVectors(this.fwd, new THREE.Vector3(0, 0, 1)).normalize();
    this.up.crossVectors(this.right, this.fwd);
    const tx = Math.tan((74 * Math.PI) / 360) / zoom;
    this.u.uFov.value.set(tx, tx / aspect);
    return range;
  }

  /** Where a grid point falls in the picture, 0..1 (null when behind the camera). */
  project(gx: number, gy: number): [number, number] | null {
    const v = new THREE.Vector3(gx * this.cell, -gy * this.cell, this.z(gx, gy) + 10).sub(this.pos);
    const d = v.dot(this.fwd);
    if (d < 1) return null;
    const f = this.u.uFov.value;
    return [0.5 + v.dot(this.right) / d / f.x / 2, 0.5 - v.dot(this.up) / d / f.y / 2];
  }

  render(o: { time: number; clock: number; day: number; sun: [number, number, number]; wind: [number, number, number]; palette: Palette; postK: number; t0: number; w: number; h: number }) {
    const u = this.u;
    u.uT.value = (o.time - o.t0) / 3600;
    u.uTime.value = o.clock;
    u.uDay.value = o.day;
    u.uSun.value.set(...o.sun);
    u.uWind.value.set(...o.wind);
    u.uIR.value = o.palette === "eo" ? 0 : 1;
    u.uRow.value = ((o.palette === "blackhot" ? 2 : o.palette === "whitehot" ? 1 : 0) + 0.5) / 3;
    u.uPostK.value = o.postK;
    u.uFrame.value = this.frame++ % 64;
    this.r.setSize(o.w, o.h, false);
    this.r.render(this.scene, this.camera);
  }

  dispose() {
    this.owned.forEach((t) => t.dispose());
    this.r.dispose();
    this.r.forceContextLoss();
  }
}
