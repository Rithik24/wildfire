// The fire on the ground, shaded per screen pixel. The ground position comes from MapLibre's
// terrain depth, the state of the fire from the arrival-time grid, so the front stays sharp at
// every zoom and moves continuously with the timeline.
//
// Measured: when each cell burned, how fast the front crossed it, how severely it burned and how
// much power the satellites saw there. Drawn: the noise that breaks 40-150 m cells into flame
// fingers and ember beds.

import * as THREE from "three";
import type { CustomLayerInterface, CustomRenderMethodInput, Map as MlMap } from "maplibre-gl";
import type { IncidentBundle } from "../../data/types";
import { ADD, OVER, mesh, pass, quad, type FxContext } from "./context";
import { COMMON, FULLSCREEN_VS, HEAT } from "./glsl";
import { fireFieldOf, type FireField } from "./fireField";
import { PROGRESSION_STOPS } from "../fireCanvas";

const GROUND_FS = /* glsl */ `
${COMMON}
${HEAT}
in vec2 vUv;
in vec3 vRay;
out vec4 outColor;
uniform sampler2D uField, uAttrib, uHeat, uShade;
uniform vec3 uGrid;     // local x of the west edge, y of the north edge, cell size
uniform vec2 uSize;     // cells
uniform float uT;       // hours since t0
uniform float uSpan;    // hours of the incident window
uniform vec4 uOp;       // burned, front, progression, severity
uniform vec4 uRamp[6];
uniform vec4 uShadeRect;
uniform vec3 uShadeOff; // offset towards the sun, strength
uniform float uJitter;  // metres of edge break-up
uniform float uDetail;  // 1 on the higher quality levels

vec4 bs(float f) {
  float g = 1.0 - f;
  float f2 = f * f, f3 = f2 * f;
  return vec4(g * g * g, 3.0 * f3 - 6.0 * f2 + 4.0, -3.0 * f3 + 3.0 * f2 + 3.0 * f + 1.0, f3) / 6.0;
}
vec4 bd(float f) {
  float g = 1.0 - f;
  float f2 = f * f;
  return vec4(-g * g, 3.0 * f2 - 4.0 * f, -3.0 * f2 + 2.0 * f + 1.0, f2) * 0.5;
}

// cubic B-spline of arrival (clamped to a day around now, so a stalled edge interpolates evenly),
// the raw arrival, and the burned mask, with gradients per cell
void field(vec2 g, out float a, out vec2 ga, out float raw, out float m, out vec2 gm) {
  vec2 p = g - 0.5;
  ivec2 i = ivec2(floor(p));
  vec2 f = p - vec2(i);
  vec4 wx = bs(f.x), wy = bs(f.y), dx = bd(f.x), dy = bd(f.y);
  ivec2 hi = ivec2(uSize) - 1;
  a = 0.0; m = 0.0; raw = 0.0; ga = vec2(0.0); gm = vec2(0.0);
  float rw = 0.0;
  for (int j = 0; j < 4; j++) {
    int y = clamp(i.y + j - 1, 0, hi.y);
    vec2 r = vec2(0.0), d = vec2(0.0);
    for (int k = 0; k < 4; k++) {
      vec2 v = texelFetch(uField, ivec2(clamp(i.x + k - 1, 0, hi.x), y), 0).rg;
      float ww = wx[k] * wy[j];
      if (v.r < 9.0e4) { raw += v.r * ww; rw += ww; }
      v.r = clamp(v.r, uT - 24.0, uT + 24.0);
      r += v * wx[k];
      d += v * dx[k];
    }
    a += r.x * wy[j]; m += r.y * wy[j];
    ga += vec2(d.x * wy[j], r.x * dy[j]);
    gm += vec2(d.y * wy[j], r.y * dy[j]);
  }
  raw /= max(rw, 1.0e-4);
}

vec3 ramp(float x) {
  vec3 c = uRamp[0].rgb;
  for (int i = 1; i < 6; i++) c = mix(c, uRamp[i].rgb, clamp((x - uRamp[i - 1].a) / (uRamp[i].a - uRamp[i - 1].a), 0.0, 1.0));
  return c;
}

vec3 sevColor(float s) {
  vec3 c = vec3(0.275, 0.227, 0.188);
  c = mix(c, vec3(1.0, 0.839, 0.4), smoothstep(0.09, 0.11, s));
  c = mix(c, vec3(0.988, 0.553, 0.235), smoothstep(0.26, 0.28, s));
  c = mix(c, vec3(0.843, 0.188, 0.122), smoothstep(0.43, 0.45, s));
  return mix(c, vec3(0.431, 0.059, 0.157), smoothstep(0.65, 0.67, s));
}

void main() {
  float w = groundW(vUv, vRay);
  if (w > 1.0e8) discard;
  vec3 P = uCam + vRay * w;
  float px = uPx * w;
  float day = 1.0 - uNight;

  // the smoke column's shadow, cast along the sun
  float sh = 0.0;
  if (uShadeOff.z > 0.0) {
    vec2 q = (P.xy + uShadeOff.xy - uShadeRect.xy) / uShadeRect.zw;
    vec2 in2 = smoothstep(vec2(0.0), vec2(0.06), q) * smoothstep(vec2(0.0), vec2(0.06), 1.0 - q);
    sh = (1.0 - exp(-texture(uShade, q).r * 1.5)) * in2.x * in2.y * uShadeOff.z;
  }

  vec4 col = vec4(0.0);
  float E = 0.0;
  vec2 g = vec2(P.x - uGrid.x, uGrid.y - P.y) / uGrid.z;
  vec2 gu = g / uSize;
  if (all(greaterThan(gu, vec2(-0.25))) && all(lessThan(gu, vec2(1.25)))) {
    vec4 n1 = texture(uNoise, P.xy / 6200.0);
    vec4 n2 = texture(uNoise, P.yx / 980.0 + 0.37);
    vec2 jit = (n1.rg - 0.5) * 1.5 + (n2.rg - 0.5) * 0.55 * uDetail;
    g += jit * uJitter / uGrid.z;

    float cellW = uGrid.z;
#ifndef EMISSIVE
    // firelight on the surrounding ground
    if (uOp.y > 0.0) {
      float gl = textureLod(uHeat, gu, 1.0).r * 0.55 + textureLod(uHeat, gu, 2.5).r * 0.7 + textureLod(uHeat, gu, 4.0).r * 0.8;
      vec2 inb = smoothstep(vec2(-0.02), vec2(0.03), gu) * smoothstep(vec2(-0.02), vec2(0.03), 1.0 - gu);
      float flick = 0.86 + 0.14 * sin(uTime * 5.1 + n1.r * 21.0) * sin(uTime * 3.3 + n1.g * 13.0);
      vec3 light = tone(heat(gl * (0.10 + 0.95 * uNight) * flick * 0.75) * vec3(1.0, 0.8, 0.7)) * inb.x * inb.y * uOp.y;
      col = vec4(light, max(light.r, light.g) * 0.25 * day);
    }
#endif
    if (all(greaterThan(g, vec2(0.0))) && all(lessThan(g, uSize))) {
      float a, m, raw;
      vec2 ga, gm;
      field(g, a, ga, raw, m, gm);
      float slow = max(length(ga), 0.006);        // hours per cell
      float speed = cellW / slow;                 // m/h
      float age = uT - a;                         // hours since the front passed
      float dist = age / slow * cellW;            // metres behind the edge
      float aa = max(px * 1.1, 1.0);
      float cov = clamp(dist / aa + 0.5, 0.0, 1.0);
      float md = (m - 0.5) / max(length(gm), 0.02) * cellW; // metres inside the final perimeter
      cov *= clamp(md / aa + 0.5, 0.0, 1.0);
      age = max(age, 0.0);
      dist = max(dist, 0.0);
      vec4 at = texture(uAttrib, g / uSize);
      float energy = at.b;
      float fr = uOp.y;

      // --- light given off
      float act = smoothstep(8.0, 90.0, speed);
      float lineW = max(70.0, 2.3 * px);
      vec4 n3 = texture(uNoise, P.xy / 420.0 + vec2(uTime * 0.012, -uTime * 0.017));
      float lick = 0.55 + 0.9 * smoothstep(0.25, 0.8, mix(0.55, n3.r, clamp(140.0 / max(px, 1.0) - 0.4, 0.0, 1.0)));
      float line = exp(-dist / lineW) * act + (0.55 + 0.25 * uNight) * exp(-max(md, 0.0) / lineW) * exp(-age / (2.2 + 4.0 * uNight)) * step(0.0, md);
      float patchy = smoothstep(0.34, 0.72, n1.b * 0.55 + n2.r * 0.45);
      float hot = exp(-age / 0.8) * act * (0.25 + 0.75 * patchy);
      // ember beds: sparse points that wink out over half a day; far away they average to a dull glow
      float life = clamp(1.0 - age / 12.0, 0.0, 1.0);
      float nearK = clamp(26.0 / max(px, 0.5) - 0.35, 0.0, 1.0);
      vec4 n4 = texture(uNoise, P.xy / 1500.0 + 0.71);
      float pts = smoothstep(0.62 + 0.24 * (1.0 - life), 0.9, n4.b * 0.65 + n2.b * 0.45);
      pts *= 0.65 + 0.35 * sin(uTime * (1.5 + 3.0 * n2.a) + n4.a * 40.0);
      float em = life * life * (0.35 + 0.65 * energy) * mix(0.20 * (0.5 + n4.b), pts * 1.35, nearK);
      E = (line * lick * (1.35 + 1.1 * energy) + hot * (0.55 + 0.7 * energy) + em * (0.75 + 0.55 * uNight)) * cov * fr;

#ifndef EMISSIVE
      // --- the burned ground
      float sev = at.r * 1.27;
      float s = smoothstep(0.08, 0.7, sev);
      vec3 ch = mix(vec3(0.205, 0.160, 0.128), vec3(0.070, 0.058, 0.052), s);
      ch *= 0.72 + 0.56 * mix(0.5, n2.g, 0.8);
      float ash = smoothstep(0.60, 0.82, n2.b * 0.6 + n4.g * 0.4) * s * smoothstep(3.0, 30.0, age);
      ch = mix(ch, vec3(0.44, 0.415, 0.39), ash * 0.34);
      float warm = exp(-age / 4.5) * fr;
      ch = mix(ch, vec3(0.42, 0.115, 0.035), warm * (0.42 + 0.3 * patchy));
      ch *= mix(1.0, 0.30, uNight);
      float ca = max(uOp.x * (0.80 + 0.17 * s), 0.8 * warm) * cov;
      if (uOp.z > 0.0) {
        float hrs = clamp(raw, 0.0, uSpan);
        vec3 pc = ramp(hrs / uSpan);
        float dh = max(fwidth(hrs), 1.0e-4);
        float iso = 1.0 - smoothstep(0.6, 1.6, abs(fract(hrs / 24.0 + 0.5) - 0.5) * 24.0 / dh);
        iso *= 1.0 - smoothstep(2.0, 8.0, dh);
        pc = mix(pc, vec3(0.05, 0.02, 0.04), iso * 0.55);
        ch = mix(ch, pc * mix(1.0, 0.72, uNight), step(0.001, uOp.z));
        ca = uOp.z * cov;
        E *= 0.5;
      } else if (uOp.w > 0.0) {
        ch = sevColor(at.g > 0.5 ? sev : 0.0) * mix(1.0, 0.72, uNight);
        ca = uOp.w * cov;
      }
      col = vec4(ch * ca, ca) + col * (1.0 - ca);
#endif
    }
  }
#ifdef EMISSIVE
  if (E <= 0.002) discard;
  outColor = vec4(heat(E) * (0.30 + 0.45 * uNight), 1.0);
#else
  col = vec4(col.rgb * (1.0 - sh), 1.0 - (1.0 - col.a) * (1.0 - sh));
  if (E > 0.0) {
    vec3 e = tone(heat(E) * 1.15);
    float k = max(e.r, max(e.g, e.b));
    col.rgb = col.rgb * (1.0 - 0.8 * k) + e;
    col.a = 1.0 - (1.0 - col.a) * (1.0 - 0.85 * k);
  }
  if (col.a + col.r < 0.004) discard;
  outColor = col;
#endif
}
`;

/** Heat of the ground in grid space; its mip chain is the blurred firelight. */
const HEAT_FS = /* glsl */ `
precision highp float;
precision highp sampler2D;
in vec2 vUv;
out vec4 outColor;
uniform sampler2D uField, uAttrib;
uniform vec2 uSize;
uniform float uT;
void main() {
  vec2 g = vUv * uSize;
  float e = 0.0;
  for (int j = 0; j < 2; j++) for (int i = 0; i < 2; i++) {
    ivec2 c = clamp(ivec2(g + (vec2(i, j) - 0.5) * 1.6), ivec2(0), ivec2(uSize) - 1);
    vec2 f = texelFetch(uField, c, 0).rg;
    float age = uT - f.r;
    if (f.g > 0.5 && age >= 0.0) {
      vec4 at = texelFetch(uAttrib, c, 0);
      float act = smoothstep(0.24, 0.5, at.a);
      e += act * exp(-age / 0.8) * (0.8 + 0.9 * at.b) + 0.10 * exp(-age / 5.0) * at.b;
    }
  }
  outColor = vec4(e * 0.25, 0.0, 0.0, 1.0);
}
`;

export interface GroundState {
  time: number;
  burned: number;
  front: number;
  progression: number;
  severity: number;
}

export class FireGround implements CustomLayerInterface {
  id = "fire";
  type = "custom" as const;
  renderingMode = "2d" as const;
  readonly field: FireField;
  state: GroundState = { time: 0, burned: 0, front: 0, progression: 0, severity: 0 };
  detail = 1;
  /** smoke density seen from above, written by the smoke pass */
  readonly shade = { tex: { value: null as THREE.Texture | null }, rect: { value: new THREE.Vector4(0, 0, 1, 1) }, off: { value: new THREE.Vector3() } };
  /** eased layer opacities, so switching a layer on or off fades */
  private op = new THREE.Vector4();
  private opReady = false;
  private last = 0;
  private uT = { value: 0 };
  private heat: THREE.WebGLRenderTarget;
  private heatScene = new THREE.Scene();
  private scene = new THREE.Scene();
  private emissive = new THREE.Scene();
  private camera = new THREE.Camera();
  private heatT = NaN;
  private uDetail = { value: 1 };
  private span: number;

  constructor(
    private ctx: FxContext,
    b: IncidentBundle,
  ) {
    this.field = fireFieldOf(b);
    const F = this.field;
    const g = b.meta.grid as typeof b.meta.grid & { x0: number; y1: number; res_mercator: number };
    const [x0, y1] = ctx.fromMercator(g.x0, g.y1);
    const [x1] = ctx.fromMercator(g.x0 + g.res_mercator * F.width, g.y1);
    const cell = (x1 - x0) / F.width;
    this.span = Math.max(1, (Date.parse(b.meta.end) / 1000 - b.meta.t0_epoch) / 3600);
    const hw = 256;
    this.heat = new THREE.WebGLRenderTarget(hw, Math.max(32, Math.round((hw * F.height) / F.width)), {
      type: THREE.HalfFloatType,
      depthBuffer: false,
      generateMipmaps: true,
      minFilter: THREE.LinearMipmapLinearFilter,
      magFilter: THREE.LinearFilter,
    });
    const shared = { uField: { value: F.field }, uAttrib: { value: F.attrib }, uSize: { value: new THREE.Vector2(F.width, F.height) }, uT: this.uT };
    const u = {
      ...ctx.u,
      ...shared,
      uRes: { value: new THREE.Vector2(1, 1) },
      uHeat: { value: this.heat.texture },
      uShade: this.shade.tex,
      uShadeRect: this.shade.rect,
      uShadeOff: this.shade.off,
      uGrid: { value: new THREE.Vector3(x0, y1, cell) },
      uSpan: { value: this.span },
      uOp: { value: this.op },
      uRamp: { value: PROGRESSION_STOPS.map(([f, r, gg, bb]) => new THREE.Vector4(r / 255, gg / 255, bb / 255, f)) },
      uJitter: { value: Math.min(85, cell * 1.05) },
      uDetail: this.uDetail,
    };
    this.scene.add(mesh(quad, pass(GROUND_FS, FULLSCREEN_VS, u, OVER)));
    this.emissive.add(mesh(quad, pass(GROUND_FS, FULLSCREEN_VS, u, ADD, { EMISSIVE: 1 })));
    this.heatScene.add(mesh(quad, pass(HEAT_FS, HEAT_VS, shared, { depthTest: false, depthWrite: false, blending: THREE.NoBlending })));
    this.shade.tex.value = blank();
  }

  onAdd(map: MlMap, gl: WebGLRenderingContext | WebGL2RenderingContext) {
    this.ctx.attach(map, gl);
  }

  onRemove() {
    this.heat.dispose();
    this.field.dispose();
    this.ctx.detach();
  }

  /** True while a layer fade is still running. */
  get fading(): boolean {
    const s = this.state;
    return Math.abs(this.op.x - s.burned) + Math.abs(this.op.y - s.front) + Math.abs(this.op.z - s.progression) + Math.abs(this.op.w - s.severity) > 0.004;
  }

  private ease() {
    const now = performance.now();
    const dt = Math.min(0.1, (now - this.last) / 1000);
    this.last = now;
    const s = this.state;
    const k = this.opReady ? 1 - Math.exp(-dt * 9) : 1;
    this.opReady = true;
    const step = (v: number, to: number) => (Math.abs(to - v) < 0.004 ? to : v + (to - v) * k);
    this.op.set(step(this.op.x, s.burned), step(this.op.y, s.front), step(this.op.z, s.progression), step(this.op.w, s.severity));
  }

  prerender(_gl: WebGLRenderingContext | WebGL2RenderingContext, args: CustomRenderMethodInput) {
    this.ease();
    this.ctx.begin(args);
    this.uT.value = (this.state.time - this.field.t0) / 3600;
    this.uDetail.value = this.detail;
    if (Math.abs(this.uT.value - this.heatT) > 0.02 || this.heatT !== this.heatT) {
      this.heatT = this.uT.value;
      const r = this.ctx.renderer;
      r.setRenderTarget(this.heat);
      r.render(this.heatScene, this.camera);
      r.setRenderTarget(null);
    }
  }

  render(_gl: WebGLRenderingContext | WebGL2RenderingContext, args: CustomRenderMethodInput) {
    this.ctx.begin(args);
    this.ctx.renderer.render(this.scene, this.camera);
  }

  /** The glowing parts only, into the caller's current render target. */
  renderEmissive() {
    this.ctx.renderer.render(this.emissive, this.camera);
  }
}

const HEAT_VS = /* glsl */ `
precision highp float;
in vec3 position;
out vec2 vUv;
void main() {
  vUv = position.xy * 0.5 + 0.5;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

let blankTex: THREE.DataTexture | null = null;
export function blank(): THREE.DataTexture {
  if (!blankTex) {
    blankTex = new THREE.DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1);
    blankTex.needsUpdate = true;
  }
  return blankTex;
}
