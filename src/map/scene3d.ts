// Everything above the ground, rendered in MapLibre's camera: flames and embers, smoke, aircraft
// and drones with their shadows, trails and sensor cones, hot-spot markers and drops. Smoke and
// glow go through offscreen targets (see fx/post.ts); the ground itself is fx/ground.ts.

import * as THREE from "three";
import type { CustomLayerInterface, CustomRenderMethodInput, Map as MlMap } from "maplibre-gl";
import type { IncidentBundle } from "../data/types";
import { gridToLngLat, lngLatToGrid } from "../data/analytics";
import type { Drop3D, TrailPoint } from "../sim/visual";
import type { FxContext, FxLevel } from "./fx/context";
import type { FireGround } from "./fx/ground";
import { blank } from "./fx/ground";
import { Flames } from "./fx/flames";
import { Smoke } from "./fx/smoke";
import { Post } from "./fx/post";
import { Cones, DOT, MIST, RING, SHADOW, SHAFT, Sprites, Trails } from "./fx/sprites";
import { buildModel, spin, type ObjKind } from "./fx/models";

export type { ObjKind } from "./fx/models";

type LL = [number, number];
type RGB = [number, number, number];

export interface SceneObject {
  id: string;
  kind: ObjKind;
  lnglat: LL;
  altAgl: number;
  heading: number;
  roll: number;
  color: string;
  selected: boolean;
  trail: TrailPoint[];
  /** ground point a drone's sensor is on */
  target?: LL | null;
  targetRadius?: number;
}

export interface Beacon {
  id: string;
  lnglat: LL;
  strength: number; // 0..1
  color: string;
  label?: string;
  selected?: boolean;
}

export interface SceneFrame {
  time: number;
  /** animation clock, s; constant when motion is off */
  clock: number;
  playing: boolean;
  objects: SceneObject[];
  beacons: Beacon[];
  drops: Drop3D[];
  smoke: { lnglat: LL; strength: number }[];
  smokeOpacity: number;
  /** modelled smoke column top, m above ground */
  plumeTop: number;
  /** summed fire power, MW */
  power: number;
  front: number;
  windToward: number; // deg
  windKmh: number;
  night: number;
  groundLabels: { id: string; lnglat: LL; label: string; cls: string }[];
}

export interface ScreenLabel {
  id: string;
  x: number;
  y: number;
  visible: boolean;
}

interface Tuning {
  flames: number;
  smoke: number;
  smokeScale: number;
  glow: boolean;
  shade: boolean;
  embers: boolean;
  detail: number;
}

export const TUNING: Record<Exclude<FxLevel, "simple">, Tuning> = {
  high: { flames: 1400, smoke: 1300, smokeScale: 2, glow: true, shade: true, embers: true, detail: 1 },
  medium: { flames: 700, smoke: 620, smokeScale: 2.5, glow: true, shade: true, embers: true, detail: 1 },
  low: { flames: 320, smoke: 260, smokeScale: 4, glow: false, shade: false, embers: false, detail: 0 },
};

const rgb = (hex: string): RGB => {
  const n = parseInt(hex.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
};

function phase(id: string): number {
  let h = 7;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) % 9973;
  return h / 9973;
}

export class Scene3D implements CustomLayerInterface {
  id = "scene3d";
  type = "custom" as const;
  renderingMode = "3d" as const;

  frame: SceneFrame | null = null;
  onLabels: ((labels: ScreenLabel[]) => void) | null = null;
  level: FxLevel = "high";

  private map!: MlMap;
  private scene = new THREE.Scene();
  private camera = new THREE.Camera();
  private models = new Map<string, THREE.Group>();
  private sun = new THREE.DirectionalLight("#fff4e0", 2.4);
  private hemi = new THREE.HemisphereLight("#dfe9f5", "#6b533a", 1.3);
  private flames: Flames;
  private smoke!: Smoke;
  private post!: Post;
  private under!: Sprites;
  private over!: Sprites;
  private spray!: Sprites;
  private trails!: Trails;
  private cones!: Cones;
  private elevCache = new Map<number, number>();
  private dem: Float32Array | null = null;
  private labelBuf: ScreenLabel[] = [];
  private smokeOn = false;
  private W: number;
  private H: number;

  constructor(
    private ctx: FxContext,
    private b: IncidentBundle,
    private groundLayer: FireGround,
  ) {
    this.W = b.arrival.width;
    this.H = b.arrival.height;
    this.flames = new Flames(
      ctx,
      b,
      groundLayer.field,
      (gx, gy) => {
        const p = ctx.local(gridToLngLat(b, gx, gy), 0);
        return [p.x, p.y];
      },
      (gx, gy) => this.gridHeight(gx, gy),
    );
    this.scene.add(this.hemi, this.sun);
  }

  onAdd(map: MlMap, gl: WebGLRenderingContext | WebGL2RenderingContext) {
    this.map = map;
    this.ctx.attach(map, gl);
    this.smoke = new Smoke(this.ctx);
    this.post = new Post(this.ctx);
    this.under = new Sprites(this.ctx);
    this.over = new Sprites(this.ctx);
    this.spray = new Sprites(this.ctx);
    this.trails = new Trails(this.ctx);
    this.cones = new Cones(this.ctx);
  }

  onRemove() {
    for (const x of [this.flames, this.smoke, this.post, this.under, this.over, this.spray, this.trails, this.cones]) x?.dispose();
    this.ctx.detach();
  }

  /** Elevation (m) per grid cell, from the spread model's worker. */
  setDem(dem: Float32Array) {
    this.dem = dem;
    this.invalidateElevation();
  }

  invalidateElevation() {
    this.elevCache.clear();
    this.flames.groundRev++;
  }

  /** Is anything on screen moving by itself (so the map must keep repainting)? */
  get alive(): boolean {
    return this.flames.count > 0 || this.smoke?.active || (this.frame?.objects.length ?? 0) > 0 || (this.frame?.beacons.length ?? 0) > 0;
  }

  /** Ground height in scene metres (exaggerated) at a grid position. */
  private gridHeight(gx: number, gy: number): number {
    const ex = this.map.getTerrain()?.exaggeration;
    if (!ex) return 0;
    if (this.dem) {
      const x = Math.min(this.W - 1.001, Math.max(0, gx - 0.5));
      const y = Math.min(this.H - 1.001, Math.max(0, gy - 0.5));
      const i = Math.floor(x);
      const j = Math.floor(y);
      const u = x - i;
      const v = y - j;
      const k = j * this.W + i;
      const d = this.dem;
      return ex * ((d[k] * (1 - u) + d[k + 1] * u) * (1 - v) + (d[k + this.W] * (1 - u) + d[k + this.W + 1] * u) * v);
    }
    const key = Math.round(gy) * this.W + Math.round(gx);
    let e = this.elevCache.get(key);
    if (e === undefined) {
      e = this.map.queryTerrainElevation(gridToLngLat(this.b, gx, gy)) ?? 0;
      // only cache once tiles are in (a zero might be "not loaded yet")
      if (e !== 0) this.elevCache.set(key, e);
    }
    return e;
  }

  private ground(ll: LL): number {
    if (!this.map.getTerrain()) return 0;
    const [gx, gy] = lngLatToGrid(this.b, ll[0], ll[1]);
    if (gx >= 0 && gy >= 0 && gx < this.W && gy < this.H) return this.gridHeight(gx, gy);
    return this.map.queryTerrainElevation(ll) ?? 0;
  }

  setSun(azimuth: number, altitude: number, night: number) {
    this.ctx.setSun(azimuth, altitude, night);
    const s = this.ctx.u.uSun.value;
    this.sun.position.copy(s);
    const c = this.ctx.u.uSunCol.value;
    this.sun.color.setRGB(Math.max(0.5, c.x), Math.max(0.55, c.y), Math.max(0.6, c.z));
    this.sun.intensity = 0.7 + 2.3 * (1 - night);
    this.hemi.intensity = 0.75 + 0.75 * (1 - night);
  }

  prerender(_gl: WebGLRenderingContext | WebGL2RenderingContext, args: CustomRenderMethodInput) {
    const f = this.frame;
    if (!f) return;
    const ctx = this.ctx;
    ctx.u.uTime.value = f.clock;
    ctx.begin(args);
    const tune = TUNING[this.level === "simple" ? "low" : this.level];
    const fancy = this.level !== "simple";
    this.groundLayer.detail = tune.detail;
    this.flames.max = tune.flames;
    this.smoke.max = tune.smoke;
    this.post.resize(tune.smokeScale);
    this.flames.update(f.time, fancy ? f.front : 0, f.windToward, f.windKmh);
    const src = f.smoke.map((s) => {
      const p = ctx.local(s.lnglat, this.ground(s.lnglat));
      return { x: p.x, y: p.y, z: p.z, strength: s.strength };
    });
    this.smoke.update(f.clock, f.time, src, f.smokeOpacity, f.plumeTop, f.windToward, f.windKmh, f.power, f.playing);
    this.smokeOn = this.smoke.active;
    this.marks(f);

    const r = ctx.renderer;
    r.setClearColor(0x000000, 0);
    const shade = this.groundLayer.shade;
    if (this.smokeOn) {
      const t = this.post.smoke;
      this.smoke.uRes.value.set(t.width, t.height);
      r.setRenderTarget(t);
      r.clear(true, false, false);
      r.render(this.smoke.scene, this.camera);
      if (tune.shade && f.night < 0.95) {
        this.smoke.renderShade();
        shade.tex.value = this.smoke.shade.texture;
        shade.rect.value.copy(this.smoke.rect);
        this.smoke.shadowOffset(shade.off.value);
      } else shade.off.value.z = 0;
    } else {
      shade.off.value.z = 0;
      shade.tex.value = blank();
    }
    if (tune.glow && fancy) {
      const t = this.post.glow;
      r.setRenderTarget(t);
      r.clear(true, false, false);
      if (this.groundLayer.state.front > 0) this.groundLayer.renderEmissive();
      this.flames.uRes.value.set(t.width, t.height);
      this.over.uRes.value.set(t.width, t.height);
      if (this.flames.count) r.render(this.flames.emissive, this.camera);
      r.render(this.over.scene, this.camera);
      this.post.blur();
    }
    r.setRenderTarget(null);
  }

  /** Lay out models, markers, trails and drop mist for this frame. */
  private marks(f: SceneFrame) {
    const { ctx, under, over, trails, cones } = this;
    const mpp = ctx.metresPerPixel;
    const lift = Math.max(1, ctx.exaggeration * 0.85);
    under.reset();
    over.reset();
    this.spray.reset();
    trails.reset();
    cones.reset();
    const sun = ctx.u.uSun.value;
    const day = 1 - f.night;
    const seen = new Set<string>();
    for (const o of f.objects) {
      seen.add(o.id);
      let m = this.models.get(o.id);
      if (!m) {
        m = buildModel(o.kind, o.color);
        m.rotation.order = "ZYX";
        this.models.set(o.id, m);
        this.scene.add(m);
      }
      const rotor = o.kind === "quad" || o.kind === "hexa";
      const drone = rotor || o.kind === "vtol";
      const gz = this.ground(o.lnglat);
      const alt = o.altAgl * lift;
      const p = ctx.local(o.lnglat, gz + alt);
      const near = ctx.mppAt(p);
      // seen from far off the fleet shrinks a little, so it never hides the fire
      const far = Math.min(1, Math.max(0.48, Math.pow(60 / near, 0.4)));
      const size = (o.selected ? 34 : 25) * far * (0.8 * near + 0.2 * Math.min(near, mpp)) * (rotor ? 0.8 : 1);
      m.position.copy(p);
      m.scale.setScalar(size);
      m.rotation.set(0, (o.roll * Math.PI) / 180, (-o.heading * Math.PI) / 180);
      m.visible = true;
      spin(m, f.clock);
      // shadow on the ground, along the sun
      if (o.altAgl > 3 && day > 0.1) {
        const k = Math.min(alt, 1200) / Math.max(sun.z, 0.3);
        under.add(SHADOW, p.x - sun.x * k, p.y - sun.y * k, gz + 6, size * 1.02, [0, 0, 0], 0.36 * day, (o.heading * Math.PI) / 180, rotor ? 1 : o.kind === "heli" ? 2 : 0);
      }
      const col = rgb(o.color);
      if (o.trail.length > 1) {
        const pts = o.trail.map((q) => ctx.local(q.pos, this.ground(q.pos) + q.alt * lift));
        pts[0].copy(p);
        const tc: RGB = drone ? [col[0] * 0.8 + 0.2, col[1] * 0.8 + 0.2, col[2] * 0.8 + 0.2] : [1, 0.97, 0.92];
        trails.add(pts, tc, o.selected ? 5 : drone ? 3 : 3.5, o.selected ? 0.85 : 0.5);
      }
      if (o.altAgl > 3) {
        // position lights: red left, green right, white strobe
        const h = (o.heading * Math.PI) / 180;
        const rx = Math.cos(h) * size * (drone ? 0.8 : 0.98);
        const ry = -Math.sin(h) * size * (drone ? 0.8 : 0.98);
        const k = 0.35 + 0.65 * f.night;
        over.add(DOT, p.x - rx, p.y - ry, p.z, 3.4 + 2 * f.night, [1, 0.12, 0.1], k);
        over.add(DOT, p.x + rx, p.y + ry, p.z, 3.4 + 2 * f.night, [0.15, 1, 0.35], k);
        const st = (f.clock * 0.9 + phase(o.id)) % 1;
        if (st < 0.07) over.add(DOT, p.x, p.y, p.z + size * 0.3, 8 + 6 * f.night, [1, 1, 1], 0.9);
      }
      if (o.target) {
        const g = ctx.local(o.target, this.ground(o.target) + 8);
        const R = Math.max(o.targetRadius ?? 300, 13 * near);
        cones.add(p, g, R, [col[0] * 0.75 + 0.25, col[1] * 0.75 + 0.25, col[2] * 0.75 + 0.25], o.selected ? 1.25 : 0.42);
      } else if (o.selected) under.add(RING, p.x, p.y, gz + 8, 26 * near, col, 0.9, 0, 0, phase(o.id));
      this.pushLabel(o.id, p);
    }
    for (const [id, m] of this.models) if (!seen.has(id)) m.visible = false;

    for (const b of f.beacons) {
      const p = ctx.local(b.lnglat, this.ground(b.lnglat) + 6);
      const c = rgb(b.color);
      const ph = phase(b.id);
      const s = b.selected ? 1.35 : 1;
      const hp = (30 + 74 * b.strength) * s;
      under.add(RING, p.x, p.y, p.z, (15 + 13 * b.strength) * ctx.mppAt(p) * s, c, b.selected ? 1.2 : 0.75, 0, 0, ph);
      over.add(SHAFT, p.x, p.y, p.z, hp, c, b.selected ? 1.1 : 0.72, 9 * s, 0, ph);
      over.add(DOT, p.x, p.y, p.z, 7 * s, c, 0.9);
      if (b.label) {
        const v = this.project(p);
        if (v) this.labelBuf.push({ id: b.id, x: v[0], y: v[1] - hp * 0.8, visible: v[2] });
      }
    }

    for (const d of f.drops) this.mist(d, lift);
    for (const g of f.groundLabels) this.pushLabel(g.id, ctx.local(g.lnglat, this.ground(g.lnglat) + 10));
    under.commit();
    over.commit();
    this.spray.commit();
    trails.commit();
    cones.commit();
  }

  /** A load leaving the aircraft: falls behind it along the drop line, spreads and settles. */
  private mist(d: Drop3D, lift: number) {
    const a = this.ctx.local(d.a, 0);
    const z = this.ctx.local(d.z, 0);
    const len = Math.hypot(z.x - a.x, z.y - a.y);
    const near = this.ctx.mppAt(a);
    const N = 46;
    const col: RGB = d.agent === "retardant" ? [0.80, 0.25, 0.20] : [0.84, 0.90, 0.95];
    const u = Math.min(1, d.since / d.dur);
    const R = Math.max(5 * near, Math.min(20 * near, len * 0.045));
    for (let i = 0; i < N; i++) {
      const q = (i + 0.5) / N;
      if (q > u) break;
      const age = d.since - q * d.dur; // s since this parcel left the tank
      const fall = Math.min(1, (age / 1.3) ** 1.5);
      const h1 = phase(`${i * 37}${d.unit}`);
      const h2 = phase(`${d.unit}${i * 53}`);
      const ll: LL = [d.a[0] + (d.z[0] - d.a[0]) * q, d.a[1] + (d.z[1] - d.a[1]) * q];
      const spread = 0.35 + 1.0 * Math.min(1, age * 0.75);
      const r = R * spread * (0.75 + 0.6 * h1);
      const x = a.x + (z.x - a.x) * q + (h1 - 0.5) * r * 1.1;
      const y = a.y + (z.y - a.y) * q + (h2 - 0.5) * r * 1.1;
      const k = Math.max(0, 1 - Math.max(0, age - 1.5) / 3.0);
      this.spray.add(MIST, x, y, this.ground(ll) + d.alt * lift * (1 - fall) * (0.75 + 0.3 * h2) + r * 0.4, r, col, (0.62 - 0.26 * Math.min(1, age)) * k, 0, h1 * 7, h2 * 5);
    }
  }

  render(_gl: WebGLRenderingContext | WebGL2RenderingContext, args: CustomRenderMethodInput) {
    const f = this.frame;
    if (!f) return;
    const ctx = this.ctx;
    ctx.begin(args);
    const cv = this.map.getCanvas();
    for (const x of [this.under, this.over, this.spray, this.trails, this.cones, this.flames]) x.uRes.value.set(cv.width, cv.height);
    const r = ctx.renderer;
    this.camera.projectionMatrix.copy(ctx.full);
    this.camera.projectionMatrixInverse.copy(ctx.inv);
    const tune = TUNING[this.level === "simple" ? "low" : this.level];
    r.render(this.under.scene, this.camera);
    if (this.flames.count) r.render(this.flames.scene, this.camera);
    if (this.smokeOn) this.post.compositeSmoke();
    if (this.flames.count && tune.embers) r.render(this.flames.embers, this.camera);
    if (f.drops.length) r.render(this.spray.scene, this.camera);
    r.render(this.cones.scene, this.camera);
    r.render(this.trails.scene, this.camera);
    if (f.objects.length) r.render(this.scene, this.camera);
    r.render(this.over.scene, this.camera);
    if (tune.glow && this.level !== "simple") this.post.compositeGlow(0.34 + 0.5 * f.night);
    this.onLabels?.(this.labelBuf);
    this.labelBuf = [];
  }

  private project(p: THREE.Vector3): [number, number, boolean] | null {
    const v = new THREE.Vector4(p.x, p.y, p.z, 1).applyMatrix4(this.ctx.full);
    if (v.w <= 0) return null;
    const cv = this.map.getCanvas();
    const w = cv.clientWidth;
    const h = cv.clientHeight;
    const x = ((v.x / v.w + 1) / 2) * w;
    const y = ((1 - v.y / v.w) / 2) * h;
    return [x, y, x > -50 && x < w + 50 && y > -50 && y < h + 50 && v.z / v.w < 1];
  }

  private pushLabel(id: string, p: THREE.Vector3) {
    const v = this.project(p);
    this.labelBuf.push(v ? { id, x: v[0], y: v[1], visible: v[2] } : { id, x: 0, y: 0, visible: false });
  }
}
