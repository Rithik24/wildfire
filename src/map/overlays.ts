// Grid-aligned overlays painted into canvases that MapLibre drapes on the terrain:
// the spread forecast (isochrones or verification against the observed fire) and land cover.

import type { ForecastResult } from "../model/client";

// forecast ramp by hours after issue: pale ice -> sky -> indigo
const FC_STOPS: [number, number, number, number][] = [
  [0, 214, 242, 255],
  [0.35, 116, 192, 252],
  [0.7, 76, 110, 245],
  [1, 95, 61, 196],
];

function rampAt(stops: [number, number, number, number][], f: number): [number, number, number] {
  let k = 0;
  while (k < stops.length - 2 && f > stops[k + 1][0]) k++;
  const a = stops[k];
  const b = stops[k + 1];
  const u = Math.max(0, Math.min(1, (f - a[0]) / (b[0] - a[0] || 1)));
  return [a[1] + (b[1] - a[1]) * u, a[2] + (b[2] - a[2]) * u, a[3] + (b[3] - a[3]) * u];
}

export const FORECAST_RAMP = FC_STOPS;
export const VERIFY_COLORS = { hit: [64, 192, 87], miss: [250, 82, 82], falseAlarm: [51, 154, 240] } as const;

/** Isochrone spacing in hours for a horizon. */
export function isochroneStep(horizonH: number): number {
  return horizonH <= 6 ? 1 : horizonH <= 12 ? 3 : 6;
}

export class GridCanvas {
  readonly canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private img: ImageData;
  constructor(
    readonly width: number,
    readonly height: number,
  ) {
    this.canvas = document.createElement("canvas");
    this.canvas.width = width;
    this.canvas.height = height;
    this.ctx = this.canvas.getContext("2d")!;
    this.img = this.ctx.createImageData(width, height);
  }

  clear() {
    this.img.data.fill(0);
    this.ctx.putImageData(this.img, 0, 0);
  }

  /**
   * Forecast view: cells the model expects to burn, shaded by hours after issue, with isochrones;
   * cells the real fire has reached by `time` are left clear so the observed fire shows through.
   * Verify view: hits, misses and false alarms against the observed fire at issue + horizon.
   */
  paintForecast(f: ForecastResult, arrival: Float64Array, view: "forecast" | "verify", time: number) {
    const W = this.width;
    const H = this.height;
    const px = this.img.data;
    const tau = f.tau;
    const hor = f.horizonH;
    const step = isochroneStep(hor);
    const issue = f.issue;
    const end = issue + hor * 3600;
    const band = (v: number) => (v <= hor ? Math.floor(v / step) : -1);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const i = y * W + x;
        const j = i * 4;
        const a = arrival[i];
        const v = tau[i];
        const pred = v <= hor && a > issue;
        if (view === "verify") {
          const obs = a > issue && a <= end;
          const c = pred && obs ? VERIFY_COLORS.hit : pred ? VERIFY_COLORS.falseAlarm : obs ? VERIFY_COLORS.miss : null;
          if (!c) {
            px[j + 3] = 0;
            continue;
          }
          px[j] = c[0];
          px[j + 1] = c[1];
          px[j + 2] = c[2];
          px[j + 3] = 190;
          continue;
        }
        if (!pred || (time > issue && a <= time)) {
          px[j + 3] = 0;
          continue;
        }
        const b = band(v);
        // edge of an isochrone band (or of the forecast) against a 4-neighbour
        let edge = false;
        if (x > 0 && band(tau[i - 1]) !== b && !(arrival[i - 1] <= issue)) edge = true;
        else if (x < W - 1 && band(tau[i + 1]) !== b && !(arrival[i + 1] <= issue)) edge = true;
        else if (y > 0 && band(tau[i - W]) !== b && !(arrival[i - W] <= issue)) edge = true;
        else if (y < H - 1 && band(tau[i + W]) !== b && !(arrival[i + W] <= issue)) edge = true;
        const c = rampAt(FC_STOPS, v / hor);
        if (edge) {
          px[j] = c[0] * 0.45;
          px[j + 1] = c[1] * 0.45;
          px[j + 2] = c[2] * 0.55;
          px[j + 3] = 235;
        } else {
          px[j] = c[0];
          px[j + 1] = c[1];
          px[j + 2] = c[2];
          px[j + 3] = 120;
        }
      }
    }
    this.ctx.putImageData(this.img, 0, 0);
  }

  paintClasses(codes: Uint8Array, colors: Map<number, [number, number, number]>) {
    const px = this.img.data;
    for (let i = 0; i < codes.length; i++) {
      const c = colors.get(codes[i]);
      const j = i * 4;
      if (!c) {
        px[j + 3] = 0;
        continue;
      }
      px[j] = c[0];
      px[j + 1] = c[1];
      px[j + 2] = c[2];
      px[j + 3] = 255;
    }
    this.ctx.putImageData(this.img, 0, 0);
  }
}

export function hexRgb(h: string): [number, number, number] {
  const n = parseInt(h.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

// front speed classes, m/h
export const ROS_STOPS: [number, string][] = [
  [0, "#ffe066"],
  [100, "#ffa94d"],
  [300, "#ff6b6b"],
  [1000, "#e64980"],
  [3000, "#ae3ec9"],
];
