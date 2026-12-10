// The globe's data: every VIIRS fire pixel on Earth over the scan window, binned per 24 h,
// plus the fire complexes of the scan and the incidents Emberline has replays for.

import { loadWeek, loadWorld } from "../data/load";
import type { WorldComplex, WorldFires, WorldWeek } from "../data/types";
import { subsolarPoint } from "../lib/sun";

export const REGIONS = ["na", "sa", "eu", "af", "as", "oc"] as const;
export type Region = (typeof REGIONS)[number];

/** Coarse continent of a point (boxes and the Red Sea line; good to a few percent of pixels). */
export function regionOf(lon: number, lat: number): number {
  if (lon < -25) return lat > 13 || (lat > 7 && lon < -77) ? 0 : 1;
  if (lon < 60) {
    if (lat >= 35) return lon < 45 ? 2 : 4;
    if (lat > 12 && lon > 43.4 - (lat - 12) * 0.62) return 4;
    return 3;
  }
  if ((lon > 110 && lat < -10) || (lon > 140 && lat < 0)) return 5;
  return 4;
}

export interface GlobeFrame {
  t0: number;
  t1: number;
  pixels: number;
  frp: number;
  night: number;
  regions: number[];
  bins: number;
}

export interface GlobeData {
  updated: number;
  deg: number;
  frames: GlobeFrame[];
  /** one point per bin and frame: f frame index, n pixels, p FRP (MW) */
  fc: GeoJSON.FeatureCollection<GeoJSON.Point, { f: number; n: number; p: number }>;
  complexes: WorldComplex[];
  pixels48: number;
  complexesTotal: number | null;
  /** FRP-weighted mean longitude of the latest frame (where the planet burns most) */
  focusLon: number;
}

function fromWeek(w: WorldWeek): Omit<GlobeData, "complexes" | "pixels48" | "complexesTotal"> {
  const deg = w.bin_deg;
  const feats: GlobeData["fc"]["features"] = [];
  const frames: GlobeFrame[] = [];
  let sx = 0;
  let sy = 0;
  w.frames.forEach((fr, f) => {
    const reg = new Array(REGIONS.length).fill(0);
    const b = fr.bins;
    const last = f === w.frames.length - 1;
    for (let k = 0; k + 3 < b.length; k += 4) {
      const lon = (b[k] + 0.5) * deg - 180;
      const lat = (b[k + 1] + 0.5) * deg - 90;
      const n = b[k + 2];
      const p = b[k + 3];
      reg[regionOf(lon, lat)] += n;
      if (last) {
        sx += Math.cos((lon * Math.PI) / 180) * p;
        sy += Math.sin((lon * Math.PI) / 180) * p;
      }
      feats.push({ type: "Feature", geometry: { type: "Point", coordinates: [lon, lat] }, properties: { f, n, p } });
    }
    frames.push({ t0: fr.t0, t1: fr.t1, pixels: fr.pixels, frp: fr.frp, night: fr.night, regions: reg, bins: b.length / 4 });
  });
  return {
    updated: Date.parse(w.updated.replace(/Z$/, ":00Z")) / 1000,
    deg,
    frames,
    fc: { type: "FeatureCollection", features: feats },
    focusLon: sx || sy ? (Math.atan2(sy, sx) * 180) / Math.PI : 20,
  };
}

/** Older deploys only have the 48 h layer: one frame. */
function fromWorld(w: WorldFires): WorldWeek {
  const deg = w.bin_deg;
  const t1 = Date.parse(w.updated.replace(/Z$/, ":00Z")) / 1000;
  const bins: number[] = [];
  let px = 0;
  let frp = 0;
  for (const [lon, lat, n, p] of w.bins) {
    bins.push(Math.floor((lon + 180) / deg), Math.floor((lat + 90) / deg), n, Math.round(p));
    px += n;
    frp += p;
  }
  return { updated: w.updated, bin_deg: deg, frames: [{ t0: t1 - w.window_h * 3600, t1, pixels: px, frp: Math.round(frp), night: 0, bins }] };
}

let cache: { path: string; p: Promise<GlobeData> } | null = null;

export function loadGlobe(worldPath: string): Promise<GlobeData> {
  if (cache?.path === worldPath) return cache.p;
  const p = loadWorld(worldPath).then(async (world) => {
    const week = await loadWeek(worldPath).catch(() => fromWorld(world));
    return { ...fromWeek(week.frames.length ? week : fromWorld(world)), complexes: world.complexes, pixels48: world.pixels_48h, complexesTotal: world.complexes_total ?? null };
  });
  cache = { path: worldPath, p };
  p.catch(() => (cache = null));
  return p;
}

/**
 * Night side of the Earth at epoch t as an RGBA image in Web Mercator rows (the projection
 * MapLibre maps image sources in), darkening through civil and nautical twilight.
 */
export function paintNight(cv: HTMLCanvasElement, t: number, alpha = 0.62) {
  const W = cv.width;
  const H = cv.height;
  const ctx = cv.getContext("2d")!;
  const img = ctx.createImageData(W, H);
  const [slon, slat] = subsolarPoint(t);
  const d = (slat * Math.PI) / 180;
  const sd = Math.sin(d);
  const cd = Math.cos(d);
  const cosH = new Float32Array(W);
  for (let x = 0; x < W; x++) {
    const lon = ((x + 0.5) / W) * 360 - 180;
    cosH[x] = Math.cos(((lon - slon) * Math.PI) / 180);
  }
  for (let y = 0; y < H; y++) {
    const my = Math.PI * (1 - (2 * (y + 0.5)) / H);
    const phi = Math.atan(Math.sinh(my));
    const sp = Math.sin(phi) * sd;
    const cp = Math.cos(phi) * cd;
    for (let x = 0; x < W; x++) {
      const alt = (Math.asin(Math.max(-1, Math.min(1, sp + cp * cosH[x]))) * 180) / Math.PI;
      // 0 in daylight, 1 below -12° (nautical night); smoothstep between
      const u = Math.max(0, Math.min(1, (0.8 - alt) / 12.8));
      const a = u * u * (3 - 2 * u) * alpha;
      const i = (y * W + x) * 4;
      img.data[i] = 4;
      img.data[i + 1] = 8;
      img.data[i + 2] = 22;
      img.data[i + 3] = Math.round(a * 255);
    }
  }
  ctx.putImageData(img, 0, 0);
}

export const MERC_LAT = 85.0511;
