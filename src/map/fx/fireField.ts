// The burn as GPU textures. Built once per incident from the arrival grid:
//   field  (RG32F)  R = hours from t0 to arrival, extended outwards past the final perimeter;
//                   G = 1 where the cell burned
//   attrib (RGBA8)  R = burn severity (dNBR / 1.27), G = 1 where severity is known,
//                   B = radiative energy of the VIIRS pixels that fell here (log scale),
//                   A = front speed (log scale)
// plus, on the CPU, how fast the front was moving through each cell.

import * as THREE from "three";
import type { IncidentBundle } from "../../data/types";
import { lngLatToGrid } from "../../data/analytics";

const EXTEND = 10; // cells of extrapolation past the final perimeter

export class FireField {
  readonly width: number;
  readonly height: number;
  /** hours since t0; large where never burned */
  readonly hours: Float32Array;
  /** front speed through the cell, m/h (0 where unknown) */
  readonly speed: Float32Array;
  readonly energy: Float32Array;
  /** burned cells ordered by arrival */
  readonly order: Uint32Array;
  readonly orderHours: Float32Array;
  readonly field: THREE.DataTexture;
  readonly attrib: THREE.DataTexture;
  readonly t0: number;
  readonly cellM: number;

  constructor(b: IncidentBundle) {
    const { width: W, height: H, t, severity } = b.arrival;
    this.width = W;
    this.height = H;
    this.t0 = b.meta.t0_epoch;
    this.cellM = b.meta.grid.res_m;
    const n = W * H;
    const hours = new Float32Array(n);
    const px = new Float32Array(n * 2);
    let frontier: number[] = [];
    const seen = new Uint8Array(n);
    let burned = 0;
    for (let i = 0; i < n; i++) {
      if (t[i] !== Infinity) {
        hours[i] = (t[i] - this.t0) / 3600;
        seen[i] = 1;
        burned++;
      } else hours[i] = 1e5;
    }
    // extend arrival outwards so the interpolated field stays smooth across the final edge
    for (let i = 0; i < n; i++) {
      if (!seen[i]) continue;
      const x = i % W;
      if ((x > 0 && !seen[i - 1]) || (x < W - 1 && !seen[i + 1]) || (i >= W && !seen[i - W]) || (i < n - W && !seen[i + W])) frontier.push(i);
    }
    const ext = Float32Array.from(hours);
    for (let d = 0; d < EXTEND && frontier.length; d++) {
      const next: number[] = [];
      const sum = new Map<number, [number, number]>();
      for (const i of frontier) {
        const x = i % W;
        const y = (i / W) | 0;
        for (let j = -1; j <= 1; j++) {
          for (let k = -1; k <= 1; k++) {
            const xx = x + k;
            const yy = y + j;
            if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue;
            const q = yy * W + xx;
            if (seen[q]) continue;
            const s = sum.get(q);
            if (s) {
              s[0] += ext[i];
              s[1]++;
            } else sum.set(q, [ext[i], 1]);
          }
        }
      }
      for (const [q, [s, c]] of sum) {
        ext[q] = s / c;
        seen[q] = 1;
        next.push(q);
      }
      frontier = next;
    }
    for (let i = 0; i < n; i++) {
      px[i * 2] = ext[i];
      px[i * 2 + 1] = t[i] !== Infinity ? 1 : 0;
    }

    // front speed from the arrival gradient
    const speed = new Float32Array(n);
    for (let y = 1; y < H - 1; y++) {
      for (let x = 1; x < W - 1; x++) {
        const i = y * W + x;
        if (hours[i] >= 1e5) continue;
        const gx = (ext[i + 1] - ext[i - 1]) / 2;
        const gy = (ext[i + W] - ext[i - W]) / 2;
        const g = Math.hypot(gx, gy);
        speed[i] = this.cellM / Math.max(g, 0.004);
      }
    }

    // where the satellites saw heat, and how much
    const energy = new Float32Array(n);
    const d = b.detections;
    for (let k = 0; k < d.lon.length; k++) {
      const [gx, gy] = lngLatToGrid(b, d.lon[k], d.lat[k]);
      const r = Math.max(1, Math.round(230 / this.cellM));
      const v = Math.log1p(d.frp[k]);
      for (let y = Math.max(0, (gy | 0) - r); y <= Math.min(H - 1, (gy | 0) + r); y++) {
        for (let x = Math.max(0, (gx | 0) - r); x <= Math.min(W - 1, (gx | 0) + r); x++) {
          const i = y * W + x;
          if (v > energy[i]) energy[i] = v;
        }
      }
    }
    const at = new Uint8Array(n * 4);
    for (let i = 0; i < n; i++) {
      energy[i] = Math.min(1, energy[i] / 5.5); // 1 at ~245 MW per pixel
      const s = severity[i];
      at[i * 4] = s === s ? Math.min(255, Math.max(0, (s / 1.27) * 255)) : 110;
      at[i * 4 + 1] = s === s ? 255 : 0;
      at[i * 4 + 2] = energy[i] * 255;
      at[i * 4 + 3] = Math.min(255, (Math.log2(1 + speed[i]) / 13) * 255);
    }

    const order = new Uint32Array(burned);
    let k = 0;
    for (let i = 0; i < n; i++) if (hours[i] < 1e5) order[k++] = i;
    order.sort((a, z) => hours[a] - hours[z]);
    const oh = new Float32Array(burned);
    for (let i = 0; i < burned; i++) oh[i] = hours[order[i]];

    this.hours = hours;
    this.speed = speed;
    this.energy = energy;
    this.order = order;
    this.orderHours = oh;
    this.field = new THREE.DataTexture(px, W, H, THREE.RGFormat, THREE.FloatType);
    this.field.internalFormat = "RG32F";
    this.field.minFilter = this.field.magFilter = THREE.NearestFilter;
    this.field.unpackAlignment = 4;
    this.field.needsUpdate = true;
    this.attrib = new THREE.DataTexture(at, W, H, THREE.RGBAFormat, THREE.UnsignedByteType);
    this.attrib.minFilter = this.attrib.magFilter = THREE.LinearFilter;
    this.attrib.needsUpdate = true;
  }

  /** Index of the first burned cell (in arrival order) later than `h` hours. */
  upper(h: number): number {
    let lo = 0;
    let hi = this.orderHours.length;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (this.orderHours[m] <= h) lo = m + 1;
      else hi = m;
    }
    return lo;
  }

  dispose() {
    this.field.dispose();
    this.attrib.dispose();
  }
}

const cache = new WeakMap<IncidentBundle, FireField>();
/** The fire's textures, shared by the map and the drone camera. */
export function fireFieldOf(b: IncidentBundle): FireField {
  let f = cache.get(b);
  if (!f) cache.set(b, (f = new FireField(b)));
  return f;
}
