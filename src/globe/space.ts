// The Earth view's light: stars, the Milky Way and the atmosphere's halo behind the planet; city
// lights, fire glow and the sunlit limb on top of it. Two MapLibre custom layers in the globe's
// own unit-sphere space.

import type { CustomLayerInterface, CustomRenderMethodInput, Map as MlMap } from "maplibre-gl";
import * as THREE from "three";
import { program } from "../lib/gl";
import { subsolarPoint } from "../lib/sun";
import type { GlobeData } from "./data";

const RAD = Math.PI / 180;

/** lon/lat on MapLibre's unit sphere */
function sphere(lon: number, lat: number): [number, number, number] {
  const c = Math.cos(lat * RAD);
  return [c * Math.sin(lon * RAD), Math.sin(lat * RAD), c * Math.cos(lon * RAD)];
}

export interface SpaceState {
  /** epoch of the shown instant (sun, night side) */
  t: number;
  /** eased frame position */
  frame: number;
  trail: number;
  clock: number;
  cities: number;
}

const FULL_VS = `precision highp float;
in vec2 aP; uniform mat4 uInv; out vec3 vA; out vec3 vB;
void main() {
  vec4 a = uInv * vec4(aP, -1.0, 1.0), b = uInv * vec4(aP, 1.0, 1.0);
  vA = a.xyz / a.w; vB = b.xyz / b.w;
  gl_Position = vec4(aP, 0.0, 1.0);
}`;

const SKY_FS = `precision highp float;
in vec3 vA, vB; out vec4 o; uniform vec3 uEye, uSun; uniform float uFade;
float h(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float n3(vec3 x) {
  vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(h(i), h(i + vec3(1,0,0)), f.x), mix(h(i + vec3(0,1,0)), h(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(h(i + vec3(0,0,1)), h(i + vec3(1,0,1)), f.x), mix(h(i + vec3(0,1,1)), h(i + vec3(1,1,1)), f.x), f.y), f.z);
}
float fbm(vec3 p) { float s = 0.0, a = 0.5; for (int i = 0; i < 4; i++) { s += a * n3(p); p *= 2.1; a *= 0.5; } return s; }
void main() {
  vec3 d = normalize(vB - vA);
  float b = -dot(uEye, d);
  float q = length(uEye + d * max(b, 0.0));
  // the planet's opaque layers are already drawn: leave its disc alone
  if (b > 0.0 && q < 0.998) discard;
  // the Milky Way: a soft band around a tilted great circle, broken by dust
  vec3 pole = normalize(vec3(0.45, 0.58, 0.68));
  float lat = dot(d, pole);
  float band = exp(-lat * lat * 26.0);
  float core = 0.55 + 0.45 * dot(d, normalize(vec3(-0.80, -0.02, 0.55)));
  float dust = fbm(d * 7.0);
  float mw = band * (0.35 + 0.65 * core) * smoothstep(0.20, 0.75, fbm(d * 4.0 + 3.0) + 0.2) * (1.0 - 0.8 * smoothstep(0.48, 0.66, dust) * exp(-lat * lat * 120.0));
  vec3 c = vec3(0.012, 0.018, 0.036) + mix(vec3(0.105, 0.115, 0.165), vec3(0.190, 0.155, 0.135), core) * mw * 1.5;
  // air glow outside the limb: thin and blue on the day side, faint at night
  if (b > 0.0) {
    vec3 at = normalize(uEye + d * b);
    float s = smoothstep(-0.25, 0.45, dot(at, uSun));
    float e = max(q - 1.0, 0.0);
    c += vec3(0.30, 0.58, 1.0) * (exp(-e * 34.0) * 0.36 + exp(-e * 9.0) * 0.13) * (0.08 + 0.92 * s);
    float dusk = exp(-pow((dot(at, uSun) + 0.05) * 5.0, 2.0));
    c += vec3(1.0, 0.45, 0.16) * exp(-e * 60.0) * dusk * 0.35;
  }
  o = vec4(c * uFade, uFade);
}`;

const STAR_VS = `precision highp float;
in vec3 aD; in vec4 aC; uniform mat4 uM; uniform vec3 uEye; uniform float uPx, uClock; out vec4 vC;
void main() {
  float b = -dot(uEye, aD);
  if (b > 0.0 && length(uEye + aD * b) < 1.004) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  vec4 p = uM * vec4(aD * 1.0e4, 1.0);
  gl_Position = vec4(p.xy, 0.0, p.w);
  float tw = 0.82 + 0.18 * sin(uClock * (1.5 + 3.0 * fract(aD.x * 91.0)) + aD.y * 300.0);
  vC = vec4(aC.rgb, 1.0) * aC.a * tw;
  gl_PointSize = (1.7 + 2.5 * aC.a * aC.a) * uPx;
}`;
const STAR_FS = `precision highp float; in vec4 vC; out vec4 o; uniform float uFade;
void main() { float r = length(gl_PointCoord - 0.5) * 2.0; o = vec4(vC.rgb * (1.0 - smoothstep(0.35, 1.0, r)) * uFade, 0.0); }`;

const LIMB_FS = `precision highp float;
in vec3 vA, vB; out vec4 o; uniform vec3 uEye, uSun; uniform float uFade;
void main() {
  vec3 d = normalize(vB - vA);
  float b = dot(uEye, d), c = dot(uEye, uEye) - 1.0, D = b * b - c;
  if (D < 0.0) discard;
  vec3 N = uEye + d * (-b - sqrt(D));
  float s = dot(N, uSun);
  float rim = pow(1.0 - clamp(dot(N, -d), 0.0, 1.0), 2.8);
  float day = smoothstep(-0.12, 0.35, s);
  vec3 col = vec3(0.34, 0.62, 1.0) * rim * (0.05 + 0.50 * day);
  col += vec3(1.0, 0.42, 0.14) * exp(-pow((s + 0.03) * 9.0, 2.0)) * (0.05 + 0.30 * rim);
  o = vec4(col * uFade, 0.0);
}`;

const POINT_HEAD = `precision highp float;
uniform mat4 uM; uniform vec3 uEye, uSun; uniform float uPx, uZoom, uClock, uFade;
vec3 place(vec2 ll) { float c = cos(ll.y); return vec3(c * sin(ll.x), sin(ll.y), c * cos(ll.x)); }
`;
const CITY_VS = `${POINT_HEAD}
in vec2 aLL; in float aL; out vec3 vC;
void main() {
  vec3 P = place(aLL * 0.000193925472); // 1/90 degree
  float up = dot(P, uEye) - 1.0;
  float night = 1.0 - smoothstep(-0.20, 0.02, dot(P, uSun));
  if (up < 0.0 || night < 0.01) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  gl_Position = uM * vec4(P, 1.0);
  float face = smoothstep(0.0, 0.35, up / length(uEye - P));
  gl_PointSize = (1.0 + 4.6 * aL * aL) * uPx * clamp(exp2(uZoom - 1.3), 0.75, 3.0);
  float tint = fract(aLL.x * 0.137 + aLL.y * 0.731);
  vC = mix(vec3(1.0, 0.66, 0.30), vec3(1.0, 0.86, 0.62), tint) * night * (0.16 + 0.62 * aL) * (0.4 + 0.6 * face) * uFade;
}`;
const CITY_FS = `precision highp float; in vec3 vC; out vec4 o;
void main() { float r = length(gl_PointCoord - 0.5) * 2.0; float f = max(0.0, 1.0 - r); o = vec4(vC * (f * f * 0.75 + smoothstep(0.42, 0.1, r) * 0.6), 0.0); }`;

const FIRE_VS = `${POINT_HEAD}
in vec2 aLL; in vec4 aF; out vec4 vC; uniform float uFrame, uTrail;
void main() {
  // the scan is binned to 0.25 degrees: scatter inside the bin so no lattice shows
  vec2 j = fract(sin(vec2(dot(aLL, vec2(917.1, 311.7)), dot(aLL, vec2(269.5, 783.3))) + aF.x) * 4375.85) - 0.5;
  vec3 P = place(aLL + j * 0.0036);
  float up = dot(P, uEye) - 1.0;
  float age = uFrame - aF.x;               // in 3 h frames; negative: still to come
  float on = smoothstep(-1.0, 0.0, age);
  if (up < 0.0 || on <= 0.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  gl_Position = uM * vec4(P, 1.0);
  float fresh = exp(-max(age, 0.0) / 3.2);
  float win = 1.0 - smoothstep(6.5, 8.5, age);
  float flash = exp(-abs(age) * 1.4);
  // crowded regions share their light out, or whole savannas would burn to flat white
  float crowd = mix(aF.w, 1.0, clamp((uZoom - 2.5) / 3.0, 0.0, 1.0));
  float k = win * (0.25 + 0.75 * fresh) * crowd;
  float old = (1.0 - win) * uTrail * exp(-(age - 8.0) / 60.0);
  if (k + old < 0.01) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  float s = sqrt(min(aF.y, 400.0)) / 20.0;
  float flick = 0.85 + 0.15 * sin(uClock * (3.0 + 4.0 * fract(aLL.x * 57.0)) + aLL.y * 99.0);
  float grow = clamp(exp2((uZoom - 1.3) * 0.85), 0.7, 14.0);
  gl_PointSize = min((2.6 + 13.0 * s) * (0.75 + 0.45 * flash) * grow * mix(0.45, 1.0, win), 180.0) * uPx;
  float heat = clamp(log(1.0 + aF.z) / 8.5, 0.0, 1.0);
  vec3 c = mix(vec3(1.0, 0.50, 0.12), vec3(1.0, 0.20, 0.07), heat);
  c = mix(c, vec3(1.0, 0.78, 0.42), flash * 0.45);
  vC = vec4(c * (k * (0.24 + 0.42 * s + 0.26 * heat) * flick + old * 0.055) * uFade, k * (0.5 + 0.5 * heat));
}`;
const FIRE_FS = `precision highp float; in vec4 vC; out vec4 o;
void main() { float r = length(gl_PointCoord - 0.5) * 2.0; if (r > 1.0) discard; float f = 1.0 - r;
  float core = smoothstep(0.30, 0.04, r);
  o = vec4(vC.rgb * f * f * 0.85 + vec3(1.0, 0.78, 0.44) * core * vC.a * 0.6, 0.0); }`;

class Program {
  readonly p: WebGLProgram;
  private loc = new Map<string, WebGLUniformLocation | null>();
  readonly vao: WebGLVertexArrayObject;
  count = 0;
  constructor(
    private gl: WebGL2RenderingContext,
    vs: string,
    fs: string,
  ) {
    this.p = program(gl, vs, fs);
    this.vao = gl.createVertexArray()!;
  }
  attr(name: string, data: ArrayBufferView, size: number, type: number, normalized = false) {
    const gl = this.gl;
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    const l = gl.getAttribLocation(this.p, name);
    if (l >= 0) {
      gl.enableVertexAttribArray(l);
      gl.vertexAttribPointer(l, size, type, normalized, 0, 0);
    }
    gl.bindVertexArray(null);
  }
  use(u: Record<string, number | number[] | Float32Array>) {
    const gl = this.gl;
    gl.useProgram(this.p);
    for (const [k, v] of Object.entries(u)) {
      let l = this.loc.get(k);
      if (l === undefined) this.loc.set(k, (l = gl.getUniformLocation(this.p, k)));
      if (!l) continue;
      if (typeof v === "number") gl.uniform1f(l, v);
      else if (v.length === 16) gl.uniformMatrix4fv(l, false, v);
      else if (v.length === 3) gl.uniform3fv(l, v);
    }
    gl.bindVertexArray(this.vao);
  }
}

const QUAD = new Float32Array([-1, -1, 3, -1, -1, 3]);

export class Space {
  state: SpaceState = { t: Date.now() / 1000, frame: 0, trail: 1, clock: 0, cities: 1 };
  private map!: MlMap;
  private gl!: WebGL2RenderingContext;
  private sky!: Program;
  private stars!: Program;
  private limb!: Program;
  private city!: Program;
  private fire!: Program;

  /** Behind the planet: add below every other layer. */
  readonly back: CustomLayerInterface = {
    id: "space",
    type: "custom",
    renderingMode: "2d",
    onAdd: (map, gl) => this.init(map, gl as WebGL2RenderingContext),
    render: (_gl, args) => this.drawBack(args),
  };
  /** On the planet: add above the imagery and the night side. */
  readonly front: CustomLayerInterface = {
    id: "lights",
    type: "custom",
    renderingMode: "2d",
    render: (_gl, args) => this.drawFront(args),
  };

  private init(map: MlMap, gl: WebGL2RenderingContext) {
    this.map = map;
    this.gl = gl;
    this.sky = new Program(gl, FULL_VS, SKY_FS);
    this.stars = new Program(gl, STAR_VS, STAR_FS);
    this.limb = new Program(gl, FULL_VS, LIMB_FS);
    this.city = new Program(gl, CITY_VS, CITY_FS);
    this.fire = new Program(gl, FIRE_VS, FIRE_FS);
    for (const p of [this.sky, this.limb]) p.attr("aP", QUAD, 2, gl.FLOAT);
    const N = 15000;
    const dir = new Float32Array(N * 3);
    const col = new Float32Array(N * 4);
    let s = 12345;
    const r = () => {
      s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff;
      return s / 0x7fffffff;
    };
    const pole = [0.45, 0.58, 0.68];
    const pl = Math.hypot(...pole);
    for (let i = 0; i < N; ) {
      const z = r() * 2 - 1;
      const a = r() * Math.PI * 2;
      const q = Math.sqrt(1 - z * z);
      const d = [q * Math.cos(a), q * Math.sin(a), z];
      // more faint stars along the Milky Way
      const lat = (d[0] * pole[0] + d[1] * pole[1] + d[2] * pole[2]) / pl;
      if (r() > 0.35 + 0.65 * Math.exp(-lat * lat * 14)) continue;
      dir.set(d, i * 3);
      const mag = r() ** 7; // a few bright, most faint
      const warm = r();
      const c = warm < 0.2 ? [1, 0.84, 0.68] : warm > 0.72 ? [0.74, 0.84, 1] : [1, 0.98, 0.95];
      col.set([...c, 0.36 + 0.64 * mag], i * 4);
      i++;
    }
    this.stars.attr("aD", dir, 3, gl.FLOAT);
    this.stars.attr("aC", col, 4, gl.FLOAT);
    this.stars.count = N;
  }

  setCities(buf: ArrayBuffer) {
    if (!this.gl) return;
    const n = Math.floor(buf.byteLength / 5);
    const ll = new Float32Array(n * 2);
    const lon = new Int16Array(buf, 0, n);
    const lat = new Int16Array(buf, n * 2, n);
    for (let i = 0; i < n; i++) {
      ll[i * 2] = lon[i];
      ll[i * 2 + 1] = lat[i];
    }
    this.city.attr("aLL", ll, 2, this.gl.FLOAT);
    this.city.attr("aL", new Uint8Array(buf, n * 4, n), 1, this.gl.UNSIGNED_BYTE, true);
    this.city.count = n;
    this.map.triggerRepaint();
  }

  setFires(fc: GlobeData["fc"]) {
    const n = fc.features.length;
    const ll = new Float32Array(n * 2);
    const f = new Float32Array(n * 4);
    // how many fires burn within about a degree in the same half day
    const cells = new Map<number, number>();
    const cell = (x: GlobeData["fc"]["features"][number]) => (Math.floor(x.geometry.coordinates[0] / 1.5) + 200) * 1e6 + (Math.floor(x.geometry.coordinates[1] / 1.5) + 100) * 1e3 + Math.floor(x.properties.f / 4);
    for (const x of fc.features) cells.set(cell(x), (cells.get(cell(x)) ?? 0) + 1);
    fc.features.forEach((x, i) => {
      ll[i * 2] = x.geometry.coordinates[0] * RAD;
      ll[i * 2 + 1] = x.geometry.coordinates[1] * RAD;
      f.set([x.properties.f, x.properties.n, x.properties.p, Math.pow(1 + cells.get(cell(x))! / 3, -0.62)], i * 4);
    });
    this.fire.attr("aLL", ll, 2, this.gl.FLOAT);
    this.fire.attr("aF", f, 4, this.gl.FLOAT);
    this.fire.count = n;
  }

  private camera(args: CustomRenderMethodInput) {
    const m = new THREE.Matrix4().fromArray(args.defaultProjectionData.mainMatrix as unknown as number[]);
    const inv = m.clone().invert();
    const e = new THREE.Vector4(0, 0, 1, 0).applyMatrix4(inv);
    const s = this.state;
    const cv = this.map.getCanvas();
    const px = cv.width / Math.max(1, cv.clientWidth);
    return {
      uM: new Float32Array(m.elements),
      uInv: new Float32Array(inv.elements),
      uEye: [e.x / e.w, e.y / e.w, e.z / e.w],
      uSun: sphere(...subsolarPoint(s.t)),
      uPx: px,
      uZoom: this.map.getZoom(),
      uClock: s.clock,
      uFrame: s.frame,
      uTrail: s.trail,
      uFade: 1,
    };
  }

  private drawBack(args: CustomRenderMethodInput) {
    const gl = this.gl;
    const u = this.camera(args);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.STENCIL_TEST);
    gl.disable(gl.CULL_FACE);
    gl.disable(gl.BLEND);
    this.sky.use(u);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    this.stars.use(u);
    gl.drawArrays(gl.POINTS, 0, this.stars.count);
    gl.bindVertexArray(null);
  }

  private drawFront(args: CustomRenderMethodInput) {
    const gl = this.gl;
    const u = this.camera(args);
    const z = u.uZoom;
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.STENCIL_TEST);
    gl.disable(gl.CULL_FACE);
    gl.enable(gl.BLEND);
    // light adds up; the canvas stays opaque
    gl.blendFuncSeparate(gl.ONE, gl.ONE, gl.ZERO, gl.ONE);
    u.uFade = 1 - Math.min(1, Math.max(0, (z - 4) / 2.5));
    if (u.uFade > 0) {
      this.limb.use(u);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      if (this.city.count && this.state.cities > 0) {
        this.city.use({ ...u, uFade: u.uFade * this.state.cities });
        gl.drawArrays(gl.POINTS, 0, this.city.count);
      }
    }
    u.uFade = 1 - 0.75 * Math.min(1, Math.max(0, (z - 3.5) / 3));
    if (this.fire.count) {
      this.fire.use(u);
      gl.drawArrays(gl.POINTS, 0, this.fire.count);
    }
    gl.bindVertexArray(null);
  }
}
