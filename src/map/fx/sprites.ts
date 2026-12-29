// Small marks drawn in one instanced call: glow dots, light shafts and ground rings over hot
// spots, aircraft shadows, drop mist. Plus trails (screen-width ribbons) and drone sensor cones.

import * as THREE from "three";
import { mesh, pass, type FxContext } from "./context";
import { COMMON } from "./glsl";

export const DOT = 0;
export const SHAFT = 1;
export const RING = 2;
export const SHADOW = 3;
export const MIST = 4;

const blend = {
  transparent: true,
  depthTest: false,
  depthWrite: false,
  side: THREE.DoubleSide,
  blending: THREE.CustomBlending,
  blendEquation: THREE.AddEquation,
  blendSrc: THREE.OneFactor,
  blendDst: THREE.OneMinusSrcAlphaFactor,
  blendSrcAlpha: THREE.ZeroFactor,
  blendDstAlpha: THREE.OneFactor,
};

const VS = /* glsl */ `
${COMMON}
in vec3 position;  // -1..1
in vec4 iA;        // position, size (px for DOT/SHAFT, m otherwise)
in vec4 iB;        // colour, intensity
in vec4 iC;        // kind, p1, p2, p3
uniform mat4 uFull;
uniform vec2 uCss;
out vec2 vP;
flat out vec4 vB;
flat out vec4 vC;
out float vW;
void main() {
  int k = int(iC.x + 0.5);
  vec3 P = iA.xyz;
  vP = position.xy;
  vB = iB;
  vC = iC;
  if (k == ${RING} || k == ${SHADOW}) {
    // lies on the ground, turned to its heading
    float c = cos(iC.y), s = sin(iC.y);
    vec2 q = position.xy * iA.w;
    P.xy += vec2(q.x * c + q.y * s, -q.x * s + q.y * c);
  }
  vec4 c4 = uFull * vec4(P, 1.0);
  vec2 off = vec2(0.0);
  if (k == ${DOT}) off = position.xy * iA.w;
  if (k == ${SHAFT}) off = vec2(position.x * iC.y, (position.y * 0.5 + 0.5) * iA.w);
  if (k == ${MIST}) off = position.xy * iA.w / (uPx * c4.w);
  vW = c4.w;
  gl_Position = vec4(c4.xy + off * 2.0 / uCss * c4.w, c4.z, c4.w);
  if (c4.w < 1.0) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
}
`;

const FS = /* glsl */ `
${COMMON}
in vec2 vP;
flat in vec4 vB;
flat in vec4 vC;
in float vW;
out vec4 outColor;
float seg(vec2 p, vec2 a, vec2 b, float r0, float r1) {
  vec2 d = b - a;
  float t = clamp(dot(p - a, d) / dot(d, d), 0.0, 1.0);
  return length(p - a - d * t) - mix(r0, r1, t);
}
void main() {
  int k = int(vC.x + 0.5);
  vec2 uv = gl_FragCoord.xy / uRes;
  float gw = groundW(uv, rayAt(uv * 2.0 - 1.0));
  float slack = k == ${RING} || k == ${SHADOW} ? 60.0 : 20.0;
  float vis = clamp((gw - vW) * uMpw / (slack + vW * uMpw * 0.006) + 1.6, 0.0, 1.0);
  if (vis <= 0.0) discard;
  float r = length(vP);
  float I = vB.a * vis;
  vec3 c = vB.rgb;
  if (k == ${DOT}) {
    if (r > 1.0) discard;
    float g = (1.0 - r);
    float core = smoothstep(0.34, 0.16, r);
    outColor = vec4(mix(c, vec3(1.0), core * 0.75) * (g * g * g * 0.8 + core) * I, core * 0.7 * I);
  } else if (k == ${SHAFT}) {
    float y = vP.y * 0.5 + 0.5;
    float x = abs(vP.x);
    float core = exp(-x * x * 26.0) * (1.0 - y);
    float halo = (1.0 - x) * (1.0 - x) * (1.0 - y) * (1.0 - y) * 0.45;
    float pulse = 0.8 + 0.35 * smoothstep(0.12, 0.0, abs(fract(uTime * 0.45 + vC.w) - y));
    outColor = vec4(mix(c, vec3(1.0, 0.95, 0.85), core * 0.6) * (core + halo) * I * pulse, core * 0.25 * I);
  } else if (k == ${RING}) {
    if (r > 1.0) discard;
    float w = max(fwidth(r) * 1.3, 0.012);
    float base = smoothstep(w * 1.6, w * 0.4, abs(r - 0.52));
    // tick marks at the quarters
    float a = atan(vP.y, vP.x);
    float tick = smoothstep(0.10, 0.06, abs(fract(a / 1.5708 + 0.5) - 0.5)) * step(0.52, r) * step(r, 0.68);
    float ph = fract(uTime * 0.38 + vC.w);
    float wave = smoothstep(0.10, 0.0, abs(r - mix(0.2, 0.98, ph))) * (1.0 - ph) * (1.0 - ph);
    float fill = smoothstep(0.52, 0.0, r) * 0.16;
    float s = (max(base, tick) + wave * 0.9 + fill) * I;
    outColor = vec4(c * s, s * 0.35);
  } else if (k == ${SHADOW}) {
    // plan view of an aircraft; vC.z: 0 fixed wing, 1 multirotor, 2 helicopter
    float d;
    vec2 p = vP;
    if (vC.z < 0.5) {
      d = seg(p, vec2(0.0, 0.62), vec2(0.0, -0.62), 0.07, 0.04);
      d = min(d, seg(vec2(abs(p.x), p.y), vec2(0.0, 0.12), vec2(0.72, 0.02), 0.09, 0.045));
      d = min(d, seg(vec2(abs(p.x), p.y), vec2(0.0, -0.55), vec2(0.26, -0.60), 0.05, 0.03));
    } else if (vC.z < 1.5) {
      vec2 q = abs(p);
      d = min(length(q - 0.42) - 0.2, seg(q, vec2(0.0), vec2(0.42), 0.10, 0.05));
    } else {
      d = min(length(p * vec2(1.25, 0.8)) - 0.24, seg(p, vec2(0.0, -0.1), vec2(0.0, -0.72), 0.06, 0.03));
      d = min(d, (abs(length(p) - 0.6) - 0.02) + 0.04);
    }
    float a = smoothstep(0.10, -0.06, d) * I;
    outColor = vec4(vec3(0.0), a);
  } else {
    if (r > 1.0) discard;
    vec4 n = texture(uNoise, vP * 0.16 + vC.zw);
    vec4 m = texture(uNoise, vP * 0.42 + vC.wz);
    float f = 1.0 - r * r;
    float d = smoothstep(0.30, 0.95, f * 0.62 + n.b * 0.45 + m.b * 0.30 - 0.12) * smoothstep(0.0, 0.5, f);
    float a = d * I;
    // lit from above, darker and redder underneath
    float lit = clamp(0.62 + 0.30 * vP.y + 0.45 * (n.r - 0.5) + 0.35 * (m.b - 0.5), 0.0, 1.2);
    outColor = vec4(mix(c * 0.45, mix(c, vec3(1.0), 0.28), lit) * mix(1.0, 0.34, uNight) * a, a);
  }
}
`;

const MAX = 420;

export class Sprites {
  readonly scene = new THREE.Scene();
  readonly uRes = { value: new THREE.Vector2(1, 1) };
  private geo = new THREE.InstancedBufferGeometry();
  private a = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 4), 4);
  private b = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 4), 4);
  private c = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 4), 4);
  private n = 0;

  constructor(ctx: FxContext) {
    const g = this.geo;
    g.setAttribute("position", new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3));
    g.setIndex([0, 1, 2, 0, 2, 3]);
    for (const [k, v] of [["iA", this.a], ["iB", this.b], ["iC", this.c]] as const) {
      v.setUsage(THREE.DynamicDrawUsage);
      g.setAttribute(k, v);
    }
    this.scene.add(mesh(g, pass(FS, VS, { ...ctx.u, uRes: this.uRes }, blend)));
  }

  reset() {
    this.n = 0;
  }

  add(kind: number, x: number, y: number, z: number, size: number, rgb: readonly [number, number, number], intensity: number, p1 = 0, p2 = 0, p3 = 0) {
    if (this.n >= MAX) return;
    const j = this.n++ * 4;
    (this.a.array as Float32Array).set([x, y, z, size], j);
    (this.b.array as Float32Array).set([rgb[0], rgb[1], rgb[2], intensity], j);
    (this.c.array as Float32Array).set([kind, p1, p2, p3], j);
  }

  commit() {
    this.geo.instanceCount = this.n;
    for (const v of [this.a, this.b, this.c]) {
      v.clearUpdateRanges();
      v.addUpdateRange(0, this.n * 4);
      if (this.n) v.needsUpdate = true;
    }
  }

  dispose() {
    this.geo.dispose();
  }
}

/* ---------- trails ---------- */

const TRAIL_VS = /* glsl */ `
${COMMON}
in vec3 position;   // x along 0..1, y -1..1
in vec4 iA;         // start, alpha
in vec4 iB;         // end, alpha
in vec4 iC;         // colour, width px
uniform mat4 uFull;
uniform vec2 uCss;
out vec4 vC;
out float vY;
out float vW;
void main() {
  vec4 a = uFull * vec4(iA.xyz, 1.0);
  vec4 b = uFull * vec4(iB.xyz, 1.0);
  if (a.w < 1.0 || b.w < 1.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  vec2 d = (b.xy / b.w - a.xy / a.w) * uCss;
  vec2 n = length(d) > 1.0e-4 ? normalize(vec2(-d.y, d.x)) : vec2(0.0, 1.0);
  vec4 c = position.x < 0.5 ? a : b;
  float al = position.x < 0.5 ? iA.w : iB.w;
  vC = vec4(iC.rgb, al);
  vY = position.y;
  vW = c.w;
  gl_Position = vec4(c.xy + n * position.y * iC.w * (0.35 + 0.65 * al) * 2.0 / uCss * c.w, c.z, c.w);
}
`;
const TRAIL_FS = /* glsl */ `
${COMMON}
in vec4 vC;
in float vY;
in float vW;
out vec4 outColor;
void main() {
  vec2 uv = gl_FragCoord.xy / uRes;
  float gw = groundW(uv, rayAt(uv * 2.0 - 1.0));
  if (gw < vW * 0.99) discard;
  float a = vC.a * (1.0 - vY * vY);
  outColor = vec4(vC.rgb * a, a * 0.6);
}
`;
const MAX_SEG = 700;

export class Trails {
  readonly scene = new THREE.Scene();
  readonly uRes = { value: new THREE.Vector2(1, 1) };
  private geo = new THREE.InstancedBufferGeometry();
  private v = [0, 1, 2].map(() => new THREE.InstancedBufferAttribute(new Float32Array(MAX_SEG * 4), 4));
  private n = 0;
  constructor(ctx: FxContext) {
    const g = this.geo;
    g.setAttribute("position", new THREE.BufferAttribute(new Float32Array([0, -1, 0, 1, -1, 0, 1, 1, 0, 0, 1, 0]), 3));
    g.setIndex([0, 1, 2, 0, 2, 3]);
    ["iA", "iB", "iC"].forEach((k, i) => {
      this.v[i].setUsage(THREE.DynamicDrawUsage);
      g.setAttribute(k, this.v[i]);
    });
    this.scene.add(mesh(g, pass(TRAIL_FS, TRAIL_VS, { ...ctx.u, uRes: this.uRes }, blend)));
  }
  reset() {
    this.n = 0;
  }
  /** points run from newest to oldest */
  add(pts: THREE.Vector3[], rgb: readonly [number, number, number], width: number, alpha: number) {
    const m = pts.length - 1;
    for (let i = 0; i < m && this.n < MAX_SEG; i++) {
      const j = this.n++ * 4;
      const a0 = alpha * (1 - i / m) ** 1.6;
      const a1 = alpha * (1 - (i + 1) / m) ** 1.6;
      (this.v[0].array as Float32Array).set([pts[i].x, pts[i].y, pts[i].z, a0], j);
      (this.v[1].array as Float32Array).set([pts[i + 1].x, pts[i + 1].y, pts[i + 1].z, a1], j);
      (this.v[2].array as Float32Array).set([rgb[0], rgb[1], rgb[2], width], j);
    }
  }
  commit() {
    this.geo.instanceCount = this.n;
    for (const v of this.v) {
      v.clearUpdateRanges();
      v.addUpdateRange(0, this.n * 4);
      if (this.n) v.needsUpdate = true;
    }
  }
  dispose() {
    this.geo.dispose();
  }
}

/* ---------- drone sensor cones ---------- */

const CONE_VS = /* glsl */ `
${COMMON}
in vec3 position;  // angle, 0 apex..1 ground
in vec4 iA;        // apex, intensity
in vec4 iB;        // ground centre, radius
in vec4 iC;        // colour
uniform mat4 uFull;
out vec4 vC;
out vec2 vT;
out float vW;
void main() {
  float a = position.x;
  vec3 g = iB.xyz + vec3(cos(a), sin(a), 0.0) * iB.w;
  vec3 P = mix(iA.xyz, g, position.y);
  vec4 c = uFull * vec4(P, 1.0);
  vC = vec4(iC.rgb, iA.w);
  vT = vec2(a, position.y);
  vW = c.w;
  gl_Position = c.w < 1.0 ? vec4(2.0, 2.0, 2.0, 1.0) : c;
}
`;
const CONE_FS = /* glsl */ `
${COMMON}
in vec4 vC;
in vec2 vT;
in float vW;
out vec4 outColor;
void main() {
  vec2 uv = gl_FragCoord.xy / uRes;
  float gw = groundW(uv, rayAt(uv * 2.0 - 1.0));
  float vis = clamp((gw - vW) * uMpw / 120.0 + 1.0, 0.0, 1.0);
  float scan = smoothstep(0.05, 0.0, abs(fract(uTime * 0.5) - vT.y));
  float rim = smoothstep(0.985, 1.0, vT.y);
  float a = (0.05 + 0.10 * (1.0 - vT.y) + 0.10 * scan + 0.5 * rim) * vC.a * vis;
  outColor = vec4(vC.rgb * a, a * 0.3);
}
`;

export class Cones {
  readonly scene = new THREE.Scene();
  readonly uRes = { value: new THREE.Vector2(1, 1) };
  private geo = new THREE.InstancedBufferGeometry();
  private v = [0, 1, 2].map(() => new THREE.InstancedBufferAttribute(new Float32Array(8 * 4), 4));
  private n = 0;
  constructor(ctx: FxContext) {
    const N = 40;
    const pos = new Float32Array((N + 1) * 2 * 3);
    const idx: number[] = [];
    for (let i = 0; i <= N; i++) {
      pos.set([(i / N) * Math.PI * 2, 0, 0, (i / N) * Math.PI * 2, 1, 0], i * 6);
      if (i < N) idx.push(i * 2, i * 2 + 1, i * 2 + 3);
    }
    this.geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    this.geo.setIndex(idx);
    ["iA", "iB", "iC"].forEach((k, i) => {
      this.v[i].setUsage(THREE.DynamicDrawUsage);
      this.geo.setAttribute(k, this.v[i]);
    });
    this.scene.add(mesh(this.geo, pass(CONE_FS, CONE_VS, { ...ctx.u, uRes: this.uRes }, blend)));
  }
  reset() {
    this.n = 0;
  }
  add(apex: THREE.Vector3, ground: THREE.Vector3, radius: number, rgb: readonly [number, number, number], k: number) {
    if (this.n >= 8) return;
    const j = this.n++ * 4;
    (this.v[0].array as Float32Array).set([apex.x, apex.y, apex.z, k], j);
    (this.v[1].array as Float32Array).set([ground.x, ground.y, ground.z, radius], j);
    (this.v[2].array as Float32Array).set([rgb[0], rgb[1], rgb[2], 1], j);
  }
  commit() {
    this.geo.instanceCount = this.n;
    for (const v of this.v) if (this.n) v.needsUpdate = true;
  }
  dispose() {
    this.geo.dispose();
  }
}
