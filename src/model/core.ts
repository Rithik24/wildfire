// Fire spread model and front-speed analysis on the incident's arrival-time grid.
// Pure functions over typed arrays: runs in a web worker, and in Node for tests.
//
// Model: minimum travel time (Finney 2002) as a time-dependent Dijkstra search on a
// 16-neighbour stencil. Each burning cell spreads as a Huygens ellipse (Anderson 1983) whose
// head points along the vector sum of the Rothermel wind and slope factors. Rate of spread
// = k * fuel(cell) * moisture damping(hour) * (1 + |phi_w + phi_s|). The single free
// constant k is calibrated so the model reproduces the spread the satellites observed in the
// hours before the forecast is issued; nothing in the forecast window is used to fit it.

import { emc, lengthToBreadth, moistureDamping, phiSlope, phiWind } from "./fireWeather";

export interface Hour {
  t: number;
  wspd: number | null;
  wdir: number | null;
  temp: number | null;
  rh: number | null;
}

export interface ModelGrid {
  width: number;
  height: number;
  /** ground metres per cell */
  res: number;
  /** epoch seconds, Infinity = never burned */
  arrival: Float64Array;
  /** relative spread multiplier per cell (0 = cannot burn); null = uniform fuel */
  fuel: Float32Array | null;
  /** phi_s * unit upslope vector per cell (x east, y south); null = flat */
  slopeX: Float32Array | null;
  slopeY: Float32Array | null;
}

/** Relative spread rate by ESA WorldCover class: an assumption, documented in Methods. */
export const FUEL_BY_CLASS: Record<number, number> = {
  10: 0.8, // tree cover: litter and understory; crown runs are carried by the calibration
  20: 1.0, // shrubland
  30: 1.2, // grassland
  40: 0.5, // cropland: stubble burns, irrigated fields do not
  50: 0.25, // built-up: ember-driven, structure to structure
  60: 0.2, // bare / sparse vegetation
  70: 0, // snow and ice
  80: 0, // water
  90: 1.1, // herbaceous wetland (dry season)
  95: 0.3, // mangroves
  100: 0.3, // moss and lichen
};

export function fuelFromLandcover(lc: Uint8Array): Float32Array {
  const f = new Float32Array(lc.length);
  for (let i = 0; i < lc.length; i++) f[i] = FUEL_BY_CLASS[lc[i]] ?? 0.8;
  return f;
}

/** Slope vectors from an elevation grid (metres) with `res` metres per cell. */
export function slopeFromDem(dem: Float32Array, w: number, h: number, res: number): { x: Float32Array; y: Float32Array; tan: Float32Array } {
  const sx = new Float32Array(w * h);
  const sy = new Float32Array(w * h);
  const tn = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - 1);
    const y1 = Math.min(h - 1, y + 1);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - 1);
      const x1 = Math.min(w - 1, x + 1);
      const gx = (dem[y * w + x1] - dem[y * w + x0]) / ((x1 - x0) * res);
      const gy = (dem[y1 * w + x] - dem[y0 * w + x]) / ((y1 - y0) * res);
      const g = Math.hypot(gx, gy);
      const i = y * w + x;
      tn[i] = g;
      if (g > 1e-4 && Number.isFinite(g)) {
        const p = phiSlope(g);
        sx[i] = (p * gx) / g;
        sy[i] = (p * gy) / g;
      }
    }
  }
  return { x: sx, y: sy, tan: tn };
}

/** Hourly weather resampled to a regular clock, with the spread drivers precomputed. */
export class WeatherClock {
  readonly t0: number;
  readonly n: number;
  readonly windX: Float32Array; // phi_w * unit vector the wind blows toward (x east, y south)
  readonly windY: Float32Array;
  readonly eta: Float32Array; // Fosberg moisture damping
  readonly kmh: Float32Array;
  readonly toward: Float32Array;
  readonly moist: Float32Array;

  constructor(hours: Hour[], tStart: number, tEnd: number) {
    this.t0 = Math.floor(tStart / 3600) * 3600;
    this.n = Math.max(1, Math.ceil((tEnd - this.t0) / 3600) + 1);
    this.windX = new Float32Array(this.n);
    this.windY = new Float32Array(this.n);
    this.eta = new Float32Array(this.n);
    this.kmh = new Float32Array(this.n);
    this.toward = new Float32Array(this.n);
    this.moist = new Float32Array(this.n);
    const near = (t: number, key: keyof Hour): number | null => {
      // nearest valid value within 3 h
      let best: number | null = null;
      let bd = 3 * 3600 + 1;
      let lo = 0;
      let hi = hours.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (hours[mid].t < t) lo = mid + 1;
        else hi = mid;
      }
      for (let j = Math.max(0, lo - 4); j < Math.min(hours.length, lo + 4); j++) {
        const v = hours[j][key];
        const d = Math.abs(hours[j].t - t);
        if (v != null && d < bd) {
          bd = d;
          best = v as number;
        }
      }
      return best;
    };
    for (let k = 0; k < this.n; k++) {
      const t = this.t0 + k * 3600;
      const ws = near(t, "wspd") ?? 8;
      const wd = near(t, "wdir");
      const temp = near(t, "temp") ?? 25;
      const rh = near(t, "rh") ?? 35;
      const m = emc(temp, rh);
      this.moist[k] = m;
      this.eta[k] = Math.max(0.03, moistureDamping(m));
      this.kmh[k] = ws;
      if (wd != null) {
        const tow = ((wd + 180) % 360) * (Math.PI / 180);
        const p = phiWind(ws);
        this.windX[k] = p * Math.sin(tow);
        this.windY[k] = -p * Math.cos(tow);
        this.toward[k] = (wd + 180) % 360;
      } else {
        this.toward[k] = NaN;
      }
    }
    // a 1-2-1 filter over neighbouring hours: one gusty or calm report should not steer a run
    const sm = (a: Float32Array) => {
      const c = a.slice();
      for (let k = 1; k < this.n - 1; k++) a[k] = 0.25 * c[k - 1] + 0.5 * c[k] + 0.25 * c[k + 1];
    };
    sm(this.windX);
    sm(this.windY);
  }

  index(t: number): number {
    const k = Math.round((t - this.t0) / 3600);
    return k < 0 ? 0 : k >= this.n ? this.n - 1 : k;
  }
}

// 16-neighbour stencil: rook, bishop and knight moves
const OFF: [number, number][] = [
  [1, 0], [-1, 0], [0, 1], [0, -1],
  [1, 1], [1, -1], [-1, 1], [-1, -1],
  [2, 1], [2, -1], [-2, 1], [-2, -1],
  [1, 2], [1, -2], [-1, 2], [-1, -2],
];
const OFF_LEN = OFF.map(([dx, dy]) => Math.hypot(dx, dy));
const OFF_UX = OFF.map(([dx], i) => dx / OFF_LEN[i]);
const OFF_UY = OFF.map(([, dy], i) => dy / OFF_LEN[i]);

class Heap {
  keys = new Float64Array(1024);
  vals = new Int32Array(1024);
  size = 0;
  push(k: number, v: number) {
    if (this.size === this.keys.length) {
      const nk = new Float64Array(this.size * 2);
      nk.set(this.keys);
      this.keys = nk;
      const nv = new Int32Array(this.size * 2);
      nv.set(this.vals);
      this.vals = nv;
    }
    let i = this.size++;
    const K = this.keys;
    const V = this.vals;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (K[p] <= k) break;
      K[i] = K[p];
      V[i] = V[p];
      i = p;
    }
    K[i] = k;
    V[i] = v;
  }
  /** Pops the minimum; its key is left in `topKey`. */
  topKey = 0;
  pop(): number {
    const K = this.keys;
    const V = this.vals;
    const v0 = V[0];
    this.topKey = K[0];
    const k = K[--this.size];
    const v = V[this.size];
    let i = 0;
    const n = this.size;
    for (;;) {
      let c = 2 * i + 1;
      if (c >= n) break;
      if (c + 1 < n && K[c + 1] < K[c]) c++;
      if (K[c] >= k) break;
      K[i] = K[c];
      V[i] = V[c];
      i = c;
    }
    K[i] = k;
    V[i] = v;
    return v0;
  }
}

export interface RunOptions {
  /** epoch s at which the sources burn (τ = 0) */
  start: number;
  sources: Int32Array;
  /** cells that may burn: arrival > this time */
  burnableAfter: number;
  /** base rate of spread, m/h */
  k: number;
  /** stop when τ exceeds this (h) */
  horizonH: number;
  /** stop after this many non-source cells burned */
  maxCells?: number;
  /** false: isotropic reference model (same calibration, no wind, slope, fuel or moisture) */
  physics: boolean;
  /** per source (aligned with `sources`), inherited along each spread path: relative rate and
   *  the unit direction that part of the front was advancing in */
  mult?: Float32Array;
  dirX?: Float32Array;
  dirY?: Float32Array;
  /** weight of the wind vector (0..1) and of the observed advance direction (phi units) */
  windWeight?: number;
  dirWeight?: number;
  /** τ in hours per cell (Infinity = not reached); overwritten */
  out: Float32Array;
}

export interface RunResult {
  burned: number; // non-source cells reached within the horizon / cap
  lastTau: number;
}

/** One minimum-travel-time spread run. */
export function spread(g: ModelGrid, wx: WeatherClock, o: RunOptions): RunResult {
  const { width: W, height: H, res, arrival, fuel, slopeX, slopeY } = g;
  const tau = o.out;
  tau.fill(Infinity);
  const heap = new Heap();
  const mult = new Float32Array(W * H);
  const pdx = new Float32Array(W * H);
  const pdy = new Float32Array(W * H);
  for (let s = 0; s < o.sources.length; s++) {
    const i = o.sources[s];
    tau[i] = 0;
    mult[i] = o.mult ? o.mult[s] : 1;
    pdx[i] = o.dirX ? o.dirX[s] : 0;
    pdy[i] = o.dirY ? o.dirY[s] : 0;
    heap.push(0, i);
  }
  const ww = o.windWeight ?? 1;
  const wp = o.dirWeight ?? 0;
  const done = new Uint8Array(W * H);
  const maxCells = o.maxCells ?? Infinity;
  const k = o.k;
  let burned = 0;
  let lastTau = 0;
  const isSource = new Uint8Array(W * H);
  for (let s = 0; s < o.sources.length; s++) isSource[o.sources[s]] = 1;
  const after = o.burnableAfter;
  while (heap.size) {
    const c = heap.pop();
    const tc = heap.topKey;
    if (done[c]) continue;
    if (tc > o.horizonH) break;
    done[c] = 1;
    if (!isSource[c]) {
      burned++;
      lastTau = tc;
      if (burned >= maxCells) break;
    }
    const cx = c % W;
    const cy = (c - cx) / W;
    // spread ellipse of this cell at the time it ignites
    let rHead: number;
    let ecc = 0;
    let vx = 0;
    let vy = 0;
    let fc = 1;
    if (o.physics) {
      const h = wx.index(o.start + tc * 3600);
      // rate from the physical drivers; shape and heading also lean on the observed advance
      const px = ww * wx.windX[h] + (slopeX ? slopeX[c] : 0);
      const py = ww * wx.windY[h] + (slopeY ? slopeY[c] : 0);
      rHead = k * mult[c] * wx.eta[h] * (1 + Math.hypot(px, py));
      vx = px + wp * pdx[c];
      vy = py + wp * pdy[c];
      const phiE = Math.hypot(vx, vy);
      if (phiE > 1e-6) {
        vx /= phiE;
        vy /= phiE;
        const lb = lengthToBreadth(phiE);
        ecc = Math.sqrt(1 - 1 / (lb * lb));
      }
      fc = fuel ? fuel[c] : 1;
    } else {
      rHead = k * mult[c];
    }
    for (let d = 0; d < 16; d++) {
      const nx = cx + OFF[d][0];
      const ny = cy + OFF[d][1];
      if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
      const n = ny * W + nx;
      if (done[n] || arrival[n] <= after) continue;
      let r = rHead;
      let fn = 1;
      if (o.physics) {
        fn = fuel ? fuel[n] : 1;
        if (fn <= 0) continue;
        const cos = OFF_UX[d] * vx + OFF_UY[d] * vy;
        r = (rHead * (1 - ecc)) / (1 - ecc * cos);
      }
      const len = OFF_LEN[d] * res;
      // half the step in each cell's fuel
      const f0 = fc > 0 ? fc : fn;
      const dt = (0.5 * len) / (r * f0) + (0.5 * len) / (r * fn);
      const tn = tc + dt;
      if (tn < tau[n]) {
        tau[n] = tn;
        mult[n] = mult[c];
        pdx[n] = pdx[c];
        pdy[n] = pdy[c];
        heap.push(tn, n);
      }
    }
  }
  return { burned, lastTau };
}

/** Cells burned in (t - recentH, t] that touch a cell still unburned at t: where the fire is active. */
export function activeFront(arrival: Float64Array, W: number, H: number, t: number, recentH = 24): Int32Array {
  const out: number[] = [];
  const lo = t - recentH * 3600;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      const a = arrival[i];
      if (!(a <= t && a > lo)) continue;
      let edge = false;
      for (let dy = -1; dy <= 1 && !edge; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          const yy = y + dy;
          if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue;
          if (arrival[yy * W + xx] > t) {
            edge = true;
            break;
          }
        }
      }
      if (edge) out.push(i);
    }
  }
  return Int32Array.from(out);
}

function countBetween(arrival: Float64Array, lo: number, hi: number): number {
  let n = 0;
  for (let i = 0; i < arrival.length; i++) {
    const a = arrival[i];
    if (a > lo && a <= hi) n++;
  }
  return n;
}

export interface Calibration {
  k: number; // m/h
  windowH: number;
  observedCells: number;
  sources: number;
  ok: boolean;
  reason?: string;
}

export interface ModelOptions {
  /** hours of observed spread the rate is fitted to */
  calibH: number;
  /** a front cell is a source if it burned in the last `recentH` hours */
  recentH: number;
  /** exponent on each part of the front's own observed advance (0 = one speed for all) */
  persist: number;
  /** use wind, slope, fuel and moisture (false = uniform reference buffer) */
  physics: boolean;
  /** weight of the station wind in the spread vector (0..1) */
  windWeight: number;
  /** weight of the observed advance direction, in Rothermel phi units */
  dirWeight: number;
}

// Chosen by hindcasting the ten archive fires (scripts/hindcast.mjs): over 158 24-h forecasts the
// mean growth-only Sørensen is 0.26 against 0.22 for a uniform buffer grown at the observed rate.
export const DEFAULT_OPTIONS: ModelOptions = { calibH: 12, recentH: 24, persist: 0.3, physics: true, windWeight: 0.3, dirWeight: 4 };

export interface Activity {
  mult: Float32Array;
  dirX: Float32Array;
  dirY: Float32Array;
}

/**
 * How far each source cell's part of the front advanced over the `windowH` hours before t (cells,
 * raised to `gamma`), and in which direction. A head that just made a run keeps running; a flank
 * that barely moved stays slow, however long the perimeter has grown.
 */
export function sourceActivity(arrival: Float64Array, W: number, H: number, t: number, windowH: number, sources: Int32Array, gamma: number): Activity {
  const n = sources.length;
  const out: Activity = { mult: new Float32Array(n).fill(1), dirX: new Float32Array(n), dirY: new Float32Array(n) };
  if (!n) return out;
  const ts = t - windowH * 3600;
  const old = new Uint8Array(W * H);
  let any = false;
  let first = Infinity;
  let firstI = -1;
  for (let i = 0; i < W * H; i++) {
    const a = arrival[i];
    if (a <= ts) {
      old[i] = 1;
      any = true;
    }
    if (a < first) {
      first = a;
      firstI = i;
    }
  }
  if (!any) {
    if (firstI < 0 || first > t) return out;
    old[firstI] = 1; // younger than the window: measure from where it started
  }
  const D = distanceTransform(old, W, H);
  for (let s = 0; s < n; s++) {
    const i = sources[s];
    const x = i % W;
    const y = (i - x) / W;
    // local max along the front (radius 2) so one ragged cell does not stall a run
    let best = 0;
    for (let dy = -2; dy <= 2; dy++) {
      for (let dx = -2; dx <= 2; dx++) {
        const xx = x + dx;
        const yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue;
        const j = yy * W + xx;
        if (arrival[j] <= t && D[j] > best) best = D[j];
      }
    }
    if (gamma > 0) out.mult[s] = Math.pow(best + 0.5, gamma);
    const x0 = Math.max(0, x - 2);
    const x1 = Math.min(W - 1, x + 2);
    const y0 = Math.max(0, y - 2);
    const y1 = Math.min(H - 1, y + 2);
    const gx = (D[y * W + x1] - D[y * W + x0]) / (x1 - x0 || 1);
    const gy = (D[y1 * W + x] - D[y0 * W + x]) / (y1 - y0 || 1);
    const gl = Math.hypot(gx, gy);
    if (gl > 1e-3) {
      out.dirX[s] = gx / gl;
      out.dirY[s] = gy / gl;
    }
  }
  return out;
}

const K0 = 60; // m/h starting guess

function runWeights(opt: ModelOptions) {
  return { windWeight: opt.windWeight, dirWeight: opt.dirWeight };
}

/**
 * Fit k so the model, started from the active front at (t - calibH), burns as many cells by t
 * as the satellites saw burn. Travel times scale as 1/k, so each run gives the next estimate;
 * the time-varying weather is why a few rounds are needed.
 */
export function calibrate(g: ModelGrid, wx: WeatherClock, t: number, opt: ModelOptions, scratch?: Float32Array): Calibration {
  const { width: W, height: H, arrival } = g;
  const windowH = opt.calibH;
  const ts = t - windowH * 3600;
  const src = activeFront(arrival, W, H, ts, opt.recentH);
  const nObs = countBetween(arrival, ts, t);
  if (!src.length) return { k: 0, windowH, observedCells: nObs, sources: 0, ok: false, reason: "no active front at the start of the calibration window" };
  if (nObs < 3) return { k: 0, windowH, observedCells: nObs, sources: src.length, ok: true, reason: "no growth observed in the calibration window" };
  const act = sourceActivity(arrival, W, H, ts, windowH, src, opt.persist);
  const out = scratch ?? new Float32Array(W * H);
  let k = K0;
  for (let it = 0; it < 5; it++) {
    const r = spread(g, wx, { start: ts, sources: src, ...act, ...runWeights(opt), burnableAfter: ts, k, horizonH: windowH * 400, maxCells: nObs, physics: opt.physics, out });
    if (r.burned === 0) break;
    // fewer cells reachable than observed (spotting, new ignitions): match the time of the last one
    const tn = r.lastTau;
    if (!(tn > 0)) break;
    const kNew = (k * tn) / windowH;
    const conv = Math.abs(kNew - k) / k < 0.03;
    k = kNew;
    if (conv) break;
  }
  return { k, windowH, observedCells: nObs, sources: src.length, ok: true };
}

export interface Skill {
  tp: number;
  fp: number;
  fn: number;
  sorensen: number; // 2TP / (2TP + FP + FN), new growth only
  pod: number; // probability of detection TP / (TP + FN)
  far: number; // false alarm ratio FP / (TP + FP)
}

export function skill(tau: Float32Array, arrival: Float64Array, issue: number, horizonH: number): Skill {
  let tp = 0;
  let fp = 0;
  let fn = 0;
  const hi = issue + horizonH * 3600;
  for (let i = 0; i < tau.length; i++) {
    const a = arrival[i];
    if (a <= issue) continue; // already burned: not part of the forecast
    const p = tau[i] <= horizonH;
    const o = a <= hi;
    if (p && o) tp++;
    else if (p) fp++;
    else if (o) fn++;
  }
  const den = 2 * tp + fp + fn;
  return {
    tp,
    fp,
    fn,
    sorensen: den ? (2 * tp) / den : 1,
    pod: tp + fn ? tp / (tp + fn) : 1,
    far: tp + fp ? fp / (tp + fp) : 0,
  };
}

export interface ForecastResult {
  issue: number;
  horizonH: number;
  tau: Float32Array; // hours after issue, Infinity = not reached
  calib: Calibration;
  calibRef: Calibration;
  predictedCells: number;
  predictedRefCells: number;
  observedCells: number | null; // null when T+H is beyond the observations
  skill: Skill | null;
  skillRef: Skill | null;
  sources: number;
  /** head rate of spread of the calibrated model at issue time, m/h (no slope, average fuel) */
  headRos: number;
  /** hourly weather the model ran with over the horizon */
  wx: { t: number; kmh: number; toward: number; moist: number }[];
  ms: number;
  /** ran with the slope of the terrain (false when the elevation had not loaded) */
  terrain?: boolean;
}

/** Calibrate on the observed past and project the fire `horizonH` hours past `issue`. */
export function forecast(g: ModelGrid, wx: WeatherClock, issue: number, horizonH: number, observedUntil: number, opt: ModelOptions = DEFAULT_OPTIONS, withRef = true): ForecastResult {
  const t0 = performance.now();
  const { width: W, height: H, arrival } = g;
  const scratch = new Float32Array(W * H);
  const calib = calibrate(g, wx, issue, opt, scratch);
  const sources = activeFront(arrival, W, H, issue, opt.recentH);
  const act = sourceActivity(arrival, W, H, issue, opt.calibH, sources, opt.persist);
  const tau = new Float32Array(W * H);
  let predicted = 0;
  if (calib.k > 0 && sources.length) predicted = spread(g, wx, { start: issue, sources, ...act, ...runWeights(opt), burnableAfter: issue, k: calib.k, horizonH, physics: opt.physics, out: tau }).burned;
  else tau.fill(Infinity);
  let calibRef = calib;
  let predictedRef = 0;
  let skillRef: Skill | null = null;
  const verifiable = issue + horizonH * 3600 <= observedUntil;
  if (withRef) {
    // reference: a uniform buffer around the active front, grown at the observed recent rate
    const ref: ModelOptions = { ...opt, persist: 0, physics: false };
    calibRef = calibrate(g, wx, issue, ref, scratch);
    if (calibRef.k > 0 && sources.length) predictedRef = spread(g, wx, { start: issue, sources, burnableAfter: issue, k: calibRef.k, horizonH, physics: false, out: scratch }).burned;
    else scratch.fill(Infinity);
    if (verifiable) skillRef = skill(scratch, arrival, issue, horizonH);
  }
  const h = wx.index(issue);
  let maxMult = 0;
  for (let i = 0; i < act.mult.length; i++) maxMult = Math.max(maxMult, act.mult[i]);
  const headRos = calib.k * (maxMult || 1) * wx.eta[h] * (1 + opt.windWeight * Math.hypot(wx.windX[h], wx.windY[h]));
  const wxOut = [];
  for (let s = 0; s <= horizonH; s++) {
    const j = wx.index(issue + s * 3600);
    wxOut.push({ t: issue + s * 3600, kmh: wx.kmh[j], toward: wx.toward[j], moist: wx.moist[j] });
  }
  return {
    issue,
    horizonH,
    tau,
    calib,
    calibRef,
    predictedCells: predicted,
    predictedRefCells: predictedRef,
    observedCells: verifiable ? countBetween(arrival, issue, issue + horizonH * 3600) : null,
    skill: verifiable ? skill(tau, arrival, issue, horizonH) : null,
    skillRef,
    sources: sources.length,
    headRos,
    wx: wxOut,
    ms: performance.now() - t0,
  };
}

// ---------------------------------------------------------------------------------------------
// Front speed from successive fire extents

/** Exact Euclidean distance (in cells) to the nearest cell where mask = 1 (Felzenszwalb & Huttenlocher). */
export function distanceTransform(mask: Uint8Array, W: number, H: number): Float32Array {
  const INF = 1e20;
  const f = new Float64Array(Math.max(W, H));
  const d = new Float64Array(Math.max(W, H));
  const v = new Int32Array(Math.max(W, H));
  const z = new Float64Array(Math.max(W, H) + 1);
  const g = new Float64Array(W * H);
  for (let i = 0; i < W * H; i++) g[i] = mask[i] ? 0 : INF;
  const pass = (n: number) => {
    let k = 0;
    v[0] = 0;
    z[0] = -INF;
    z[1] = INF;
    for (let q = 1; q < n; q++) {
      let s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      while (s <= z[k]) {
        k--;
        s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      }
      k++;
      v[k] = q;
      z[k] = s;
      z[k + 1] = INF;
    }
    k = 0;
    for (let q = 0; q < n; q++) {
      while (z[k + 1] < q) k++;
      d[q] = (q - v[k]) * (q - v[k]) + f[v[k]];
    }
  };
  for (let x = 0; x < W; x++) {
    for (let y = 0; y < H; y++) f[y] = g[y * W + x];
    pass(H);
    for (let y = 0; y < H; y++) g[y * W + x] = d[y];
  }
  const out = new Float32Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) f[x] = g[y * W + x];
    pass(W);
    for (let x = 0; x < W; x++) out[y * W + x] = Math.sqrt(d[x]);
  }
  return out;
}

export interface FrontVector {
  x: number; // grid cell (centre = x + 0.5)
  y: number;
  dx: number; // unit direction of advance (x east, y south)
  dy: number;
  speed: number; // m/h averaged over the window
}

export interface FrontSpeed {
  t: number;
  windowH: number;
  vectors: FrontVector[];
  max: number; // m/h
  p90: number;
  median: number;
  /** compass bearing the fastest quarter of the front moved toward, null when still */
  bearing: number | null;
  binCells: number;
}

/**
 * How far each part of the front moved in the last `windowH` hours: for cells on today's edge that
 * burned in the window, the distance back to the fire's extent at the start of the window.
 * Head fire runs come out long, flanks short; a stalled front has no vectors.
 */
export function frontSpeed(arrival: Float64Array, W: number, H: number, res: number, t: number, windowH = 12, binCells?: number): FrontSpeed {
  const ts = t - windowH * 3600;
  const old = new Uint8Array(W * H);
  let nOld = 0;
  let nNow = 0;
  let first = Infinity;
  let firstI = -1;
  for (let i = 0; i < W * H; i++) {
    const a = arrival[i];
    if (a <= ts) {
      old[i] = 1;
      nOld++;
    }
    if (a <= t) nNow++;
    if (a < first) {
      first = a;
      firstI = i;
    }
  }
  const empty: FrontSpeed = { t, windowH, vectors: [], max: 0, p90: 0, median: 0, bearing: null, binCells: 0 };
  if (!nNow) return empty;
  if (!nOld) {
    if (firstI < 0 || first > t) return empty;
    old[firstI] = 1; // fire younger than the window: measure from the ignition cell
  }
  const D = distanceTransform(old, W, H);
  const s = binCells ?? Math.max(4, Math.min(48, Math.round(Math.sqrt(nNow) / 11)));
  const bw = Math.ceil(W / s);
  const bh = Math.ceil(H / s);
  const best = new Int32Array(bw * bh).fill(-1);
  const bestD = new Float32Array(bw * bh);
  for (let y = 1; y < H - 1; y++) {
    for (let x = 1; x < W - 1; x++) {
      const i = y * W + x;
      const a = arrival[i];
      if (!(a > ts && a <= t)) continue;
      // on the edge of the fire at t
      if (!(arrival[i - 1] > t || arrival[i + 1] > t || arrival[i - W] > t || arrival[i + W] > t)) continue;
      const b = ((y / s) | 0) * bw + ((x / s) | 0);
      if (D[i] > bestD[b]) {
        bestD[b] = D[i];
        best[b] = i;
      }
    }
  }
  const vectors: FrontVector[] = [];
  const hrs = windowH;
  for (let b = 0; b < best.length; b++) {
    const i = best[b];
    if (i < 0 || bestD[b] < 1.5) continue;
    const x = i % W;
    const y = (i - x) / W;
    const x0 = Math.max(0, x - 2);
    const x1 = Math.min(W - 1, x + 2);
    const y0 = Math.max(0, y - 2);
    const y1 = Math.min(H - 1, y + 2);
    let gx = (D[y * W + x1] - D[y * W + x0]) / (x1 - x0);
    let gy = (D[y1 * W + x] - D[y0 * W + x]) / (y1 - y0);
    const gl = Math.hypot(gx, gy);
    if (gl < 1e-3) continue;
    gx /= gl;
    gy /= gl;
    vectors.push({ x, y, dx: gx, dy: gy, speed: (bestD[b] * res) / hrs });
  }
  if (!vectors.length) return { ...empty, binCells: s };
  const sp = vectors.map((v) => v.speed).sort((a, b) => a - b);
  const q = (p: number) => sp[Math.min(sp.length - 1, Math.floor(p * (sp.length - 1)))];
  const top = vectors.filter((v) => v.speed >= q(0.75));
  let mx = 0;
  let my = 0;
  for (const v of top) {
    mx += v.dx * v.speed;
    my += v.dy * v.speed;
  }
  const bearing = Math.hypot(mx, my) > 1e-6 ? ((Math.atan2(mx, -my) * 180) / Math.PI + 360) % 360 : null;
  return { t, windowH, vectors, max: sp[sp.length - 1], p90: q(0.9), median: q(0.5), bearing, binCells: s };
}
