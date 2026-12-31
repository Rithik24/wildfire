// Where to stand to see a fire: a camera framed on the ground that has burned by a given time,
// with room above it for the smoke.

import type { IncidentBundle } from "../data/types";
import { clamp } from "../lib/geo";

const HALF = 20037508.342789244;

export interface Shot {
  center: [number, number];
  zoom: number;
  pitch: number;
  bearing: number;
}

/**
 * `w` x `h` is the map in CSS pixels. Without a bearing, turns to the side that shows the fire
 * largest, staying near north-up unless turning pays. Returns null while nothing has burned.
 */
export function frameFire(b: IncidentBundle, time: number, w: number, h: number, pitch = 58, bearing?: number): Shot | null {
  if (bearing != null) return shotFrom(b, time, w, h, pitch, bearing);
  if (pitch === 0) return shotFrom(b, time, w, h, 0, 0);
  let best: Shot | null = null;
  let score = -Infinity;
  for (const turn of [0, -18, 18, -36, 36, -54, 54]) {
    const s = shotFrom(b, time, w, h, pitch, -14 + turn);
    const v = s ? s.zoom - Math.abs(turn) * 0.005 : -Infinity;
    if (v > score) [best, score] = [s, v];
  }
  return best;
}

function shotFrom(b: IncidentBundle, time: number, w: number, h: number, pitch: number, bearing: number): Shot | null {
  const { t, width, height } = b.arrival;
  const g = b.meta.grid as typeof b.meta.grid & { x0: number; y1: number; res_mercator: number };
  const cells: number[] = [];
  for (let i = 0; i < t.length; i++) if (t[i] <= time) cells.push(i);
  if (cells.length < 4 || w < 50 || h < 50) return null;
  const step = Math.max(1, Math.floor(cells.length / 1500));
  const a = (bearing * Math.PI) / 180;
  const cos = Math.cos(a);
  const sin = Math.sin(a);
  // ground axes as the camera sees them: across, and away
  const us: number[] = [];
  const vs: number[] = [];
  for (let k = 0; k < cells.length; k += step) {
    const x = (cells[k] % width) + 0.5;
    const y = height - ((cells[k] / width) | 0) - 0.5;
    us.push(x * cos - y * sin);
    vs.push(x * sin + y * cos);
  }
  const res = g.res_mercator;
  const lo = (a: number[]) => a[Math.floor(a.length * 0.015)];
  const hi = (a: number[]) => a[a.length - 1 - Math.floor(a.length * 0.015)];
  const up = (p: number, q: number) => p - q;
  const mid = (a: number[]) => {
    const o = [...a].sort(up);
    return [(lo(o) + hi(o)) / 2, Math.max(hi(o) - lo(o), 12)];
  };
  // First guess from a flat view, then correct it against the true perspective: the near edge of
  // a fire is drawn much larger than the far one.
  const lean = Math.cos((pitch * Math.PI) / 180);
  const tilt = Math.sin((pitch * Math.PI) / 180);
  const eye = 1.5 * h; // MapLibre's camera distance for its default field of view
  const [boxW, boxH] = [0.68 * w, 0.52 * h];
  const drop = 0.06 * h; // sit below the middle: smoke goes up
  let [u, du] = mid(us);
  let [v, dv] = mid(vs);
  let k = Math.min(boxW / du, boxH / (dv * lean)); // CSS px per cell
  const cap = (512 * 2 ** 13.2 * res) / (2 * HALF);
  for (let n = 0; n < 14; n++) {
    k = Math.min(k, cap);
    const xs: number[] = [];
    const ys: number[] = [];
    for (let c = 0; c < us.length; c++) {
      const f = eye / Math.max(0.25 * eye, eye + (vs[c] - v) * k * tilt);
      xs.push((us[c] - u) * k * f);
      ys.push((vs[c] - v) * k * lean * f);
    }
    // strays far from the fire must not push the camera back
    xs.sort(up);
    ys.sort(up);
    u += (0.7 * (lo(xs) + hi(xs))) / 2 / k;
    v += (0.7 * ((lo(ys) + hi(ys)) / 2 + drop)) / (k * lean);
    k *= Math.min(boxW / Math.max(1, hi(xs) - lo(xs)), boxH / Math.max(1, hi(ys) - lo(ys))) ** 0.7;
  }
  const zoom = clamp(Math.log2((Math.min(k, cap) * 2 * HALF) / (512 * res)), 7, 13.2);
  const mx = g.x0 + (u * cos + v * sin) * res;
  const my = g.y1 - height * res + (-u * sin + v * cos) * res;
  return {
    center: [(mx / HALF) * 180, (Math.atan(Math.sinh((my / HALF) * Math.PI)) * 180) / Math.PI],
    zoom,
    pitch,
    bearing,
  };
}
