// What every effect needs per frame: one three.js renderer on MapLibre's GL context, the camera
// expressed in local metres around the incident, and MapLibre's terrain depth texture.

import * as THREE from "three";
import maplibregl, { type CustomRenderMethodInput, type Map as MlMap } from "maplibre-gl";
import { noiseTexture } from "./noise";

type TerrainInternals = {
  _fboDepthTexture?: { texture: WebGLTexture };
  _fbo?: { width: number; height: number };
  tileManager?: { _lastTilesetChange?: number };
};
type PainterInternals = { terrainFacilitator?: { depthDirty: boolean } };

export type { FxLevel } from "../../store";

export class FxContext {
  renderer!: THREE.WebGLRenderer;
  map!: MlMap;
  readonly origin: maplibregl.MercatorCoordinate;
  /** mercator units per metre at the incident centre */
  readonly s: number;
  readonly full = new THREE.Matrix4();
  readonly inv = new THREE.Matrix4();
  readonly right = new THREE.Vector3(1, 0, 0);
  readonly up = new THREE.Vector3(0, 0, 1);
  readonly fwd = new THREE.Vector3(0, 1, 0);
  readonly centre = new THREE.Vector3();
  exaggeration = 1;
  dpr = 1;
  private model = new THREE.Matrix4();
  private depth = new THREE.ExternalTexture();
  private refs = 0;
  /** a graphics driver refused one of the shaders */
  onFail: (() => void) | null = null;
  private tileset = -1;

  /** uniforms shared by reference between all materials */
  readonly u = {
    uFull: { value: new THREE.Matrix4() },
    uDepth: { value: this.depth as THREE.Texture },
    uDepthSize: { value: new THREE.Vector2(1, 1) },
    uDepthAB: { value: new THREE.Vector2(1, -1) },
    uTerrain: { value: 0 },
    uCam: { value: new THREE.Vector3() },
    uRay0: { value: new THREE.Vector3() },
    uRayX: { value: new THREE.Vector3() },
    uRayY: { value: new THREE.Vector3() },
    uCss: { value: new THREE.Vector2(1, 1) },
    uPx: { value: 1 },
    uMpw: { value: 1 }, // metres per unit of clip w
    uTime: { value: 0 },
    uNight: { value: 0 },
    uNoise: { value: null as unknown as THREE.Texture },
    uSun: { value: new THREE.Vector3(0, 0, 1) }, // towards the sun, local axes
    uSunV: { value: new THREE.Vector3(0, 0, 1) }, // the same in view axes (right, up, towards the viewer)
    uSunCol: { value: new THREE.Vector3(1, 1, 1) },
  };

  constructor(center: [number, number]) {
    this.origin = maplibregl.MercatorCoordinate.fromLngLat(center, 0);
    this.s = this.origin.meterInMercatorCoordinateUnits();
    this.model.makeTranslation(this.origin.x, this.origin.y, 0).scale(new THREE.Vector3(this.s, -this.s, this.s));
  }

  attach(map: MlMap, gl: WebGLRenderingContext | WebGL2RenderingContext) {
    this.refs++;
    if (this.renderer) return;
    this.map = map;
    this.renderer = new THREE.WebGLRenderer({ canvas: map.getCanvas(), context: gl, antialias: true });
    this.renderer.autoClear = false;
    this.renderer.info.autoReset = false;
    // three.js only logs this, and the effect would silently be missing
    this.renderer.debug.onShaderError = (g, program, vs, fs) => {
      console.warn("Emberline: shader refused, using simple graphics", g.getProgramInfoLog(program), g.getShaderInfoLog(vs), g.getShaderInfoLog(fs));
      this.onFail?.();
    };
    this.u.uNoise.value = noiseTexture();
  }

  detach() {
    if (--this.refs === 0) this.renderer?.dispose();
  }

  /** lon/lat + scene height (metres, already exaggerated) -> local metres */
  local(ll: [number, number], z: number, out = new THREE.Vector3()): THREE.Vector3 {
    const mc = maplibregl.MercatorCoordinate.fromLngLat(ll, 0);
    return out.set((mc.x - this.origin.x) / this.s, -(mc.y - this.origin.y) / this.s, z);
  }

  /** EPSG:3857 metres -> local metres */
  fromMercator(x: number, y: number): [number, number] {
    const HALF = 20037508.342789244;
    return [((x + HALF) / (2 * HALF) - this.origin.x) / this.s, -((HALF - y) / (2 * HALF) - this.origin.y) / this.s];
  }

  setSun(azimuth: number, altitude: number, night: number) {
    const az = (azimuth * Math.PI) / 180;
    const alt = (Math.max(altitude, 4) * Math.PI) / 180;
    this.u.uSun.value.set(Math.sin(az) * Math.cos(alt), Math.cos(az) * Math.cos(alt), Math.sin(alt));
    this.u.uNight.value = night;
    // golden near the horizon, white high up, faint blue moonlight at night
    const low = Math.max(0, Math.min(1, 1 - altitude / 22));
    const day = 1 - night;
    this.u.uSunCol.value.set(day * 1.0 + night * 0.1, day * (1 - 0.3 * low) + night * 0.12, day * (0.96 - 0.55 * low) + night * 0.19);
  }

  /** Read the camera for this frame. Called at the start of each custom-layer pass. */
  begin(args: CustomRenderMethodInput) {
    // mainMatrix maps mercator coordinates (0..1) to clip space
    this.full.fromArray(args.defaultProjectionData.mainMatrix as unknown as number[]).multiply(this.model);
    this.inv.copy(this.full).invert();
    const e = this.full.elements;
    const wAt = (p: THREE.Vector3) => e[3] * p.x + e[7] * p.y + e[11] * p.z + e[15];
    const un = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z).applyMatrix4(this.inv);
    const z1 = 0;
    const z2 = 0.9;
    const ray = (x: number, y: number) => {
      const a = un(x, y, z1);
      const b = un(x, y, z2);
      const wa = wAt(a);
      const wb = wAt(b);
      const d = b.clone().sub(a).divideScalar(wb - wa);
      return { d, cam: a.clone().addScaledVector(d, -wa), wa, wb };
    };
    const c = ray(0, 0);
    const rx = ray(1, 0).d.sub(c.d);
    const ry = ray(0, 1).d.sub(c.d);
    const B = (z1 - z2) / (1 / c.wa - 1 / c.wb);
    const A = z1 - B / c.wa;
    const u = this.u;
    u.uFull.value.copy(this.full);
    u.uCam.value.copy(c.cam);
    u.uRay0.value.copy(c.d);
    u.uRayX.value.copy(rx);
    u.uRayY.value.copy(ry);
    u.uDepthAB.value.set(A, B);
    const cv = this.map.getCanvas();
    this.dpr = cv.width / Math.max(1, cv.clientWidth);
    u.uCss.value.set(cv.clientWidth, cv.clientHeight);
    u.uPx.value = (2 * ry.length()) / cv.clientHeight;
    u.uMpw.value = c.d.length();
    this.fwd.copy(c.d).normalize();
    this.right.copy(rx).normalize();
    this.up.copy(ry).normalize();
    this.centre.copy(c.cam).addScaledVector(c.d, c.d.z < 0 ? -c.cam.z / c.d.z : 1);
    const sun = u.uSun.value;
    u.uSunV.value.set(sun.dot(this.right), sun.dot(this.up), -sun.dot(this.fwd));
    const terr = this.map.terrain as unknown as TerrainInternals | null | undefined;
    const tex = terr?._fboDepthTexture?.texture ?? null;
    this.exaggeration = this.map.getTerrain()?.exaggeration ?? 0;
    this.depth.sourceTexture = tex;
    u.uTerrain.value = terr && tex ? 1 : 0;
    if (terr?._fbo) u.uDepthSize.value.set(Math.floor(terr._fbo.width), Math.floor(terr._fbo.height));
    // MapLibre misses tile-set changes when the camera is still (it compares two different clocks)
    const stamp = terr?.tileManager?._lastTilesetChange ?? -1;
    if (stamp !== this.tileset) {
      this.tileset = stamp;
      this.refreshDepth();
    }
    this.renderer.resetState();
  }

  /** Have MapLibre redraw its terrain depth on the next frame. */
  refreshDepth() {
    const f = (this.map.painter as unknown as PainterInternals).terrainFacilitator;
    if (f) f.depthDirty = true;
    this.map.triggerRepaint();
  }

  /** Metres covered by a CSS pixel at a point: marks sized with this keep their size on screen. */
  mppAt(p: THREE.Vector3): number {
    const e = this.full.elements;
    return this.u.uPx.value * Math.max(1, e[3] * p.x + e[7] * p.y + e[11] * p.z + e[15]);
  }

  /** Metres covered by a CSS pixel at the map centre. */
  get metresPerPixel(): number {
    const lat = this.map.getCenter().lat;
    return (40075016.686 * Math.cos((lat * Math.PI) / 180)) / (512 * 2 ** this.map.getZoom());
  }
}

/** Can this map give us what the ground pass needs? (MapLibre's terrain depth texture is internal API.) */
export function depthAvailable(map: MlMap): boolean {
  const terr = map.terrain as unknown as TerrainInternals | null | undefined;
  return !terr || !!terr._fboDepthTexture;
}

export const quad = new THREE.BufferGeometry();
quad.setAttribute("position", new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));

/** Premultiplied "over": how every pass composites onto the map. */
export const OVER = {
  transparent: true,
  depthTest: false,
  depthWrite: false,
  blending: THREE.CustomBlending,
  blendEquation: THREE.AddEquation,
  blendSrc: THREE.OneFactor,
  blendDst: THREE.OneMinusSrcAlphaFactor,
  blendSrcAlpha: THREE.OneFactor,
  blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
} as const;

/** Light added on top: leaves the destination alpha alone. */
export const ADD = {
  transparent: true,
  depthTest: false,
  depthWrite: false,
  blending: THREE.CustomBlending,
  blendEquation: THREE.AddEquation,
  blendSrc: THREE.OneFactor,
  blendDst: THREE.OneFactor,
  blendSrcAlpha: THREE.ZeroFactor,
  blendDstAlpha: THREE.OneFactor,
} as const;

export function pass(frag: string, vert: string, uniforms: Record<string, THREE.IUniform>, blend: object, defines: Record<string, string | number> = {}) {
  return new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: vert, fragmentShader: frag, uniforms, defines, ...blend });
}

export function mesh(geo: THREE.BufferGeometry, mat: THREE.Material): THREE.Mesh {
  const m = new THREE.Mesh(geo, mat);
  m.frustumCulled = false;
  m.matrixAutoUpdate = false;
  return m;
}
