/// <reference lib="webworker" />
// Spread-model worker: owns a copy of the incident's grids and answers forecast, front-speed and
// hindcast requests without blocking the map.

import {
  DEFAULT_OPTIONS,
  WeatherClock,
  forecast,
  frontSpeed,
  fuelFromLandcover,
  slopeFromDem,
  type ForecastResult,
  type FrontSpeed,
  type Hour,
  type ModelGrid,
} from "./core";

export interface InitMsg {
  type: "init";
  width: number;
  height: number;
  res: number; // ground metres per cell
  x0: number; // EPSG:3857 top-left corner and cell size, for terrain tiles
  y1: number;
  resMerc: number;
  arrival: Float64Array;
  landcover: Uint8Array | null;
  hours: Hour[];
  tStart: number;
  tEnd: number;
  /** last time the satellites observed the fire (forecasts ending later cannot be verified) */
  observedUntil: number;
  demUrl: string | null; // terrarium tile template {z}/{x}/{y}
}

export type Request =
  | { type: "forecast"; req: number; issue: number; horizonH: number }
  | { type: "front"; req: number; t: number; windowH: number }
  | { type: "frontSeries"; req: number; stepH: number; windowH: number }
  | { type: "hindcast"; req: number; horizonH: number; stepH: number };

export interface HindcastPoint {
  issue: number;
  sorensen: number;
  sorensenRef: number;
  predicted: number;
  observed: number;
}

export type Reply =
  | { type: "ready"; dem: boolean; fuel: boolean }
  | { type: "dem"; dem: Float32Array }
  | { type: "forecast"; req: number; result: ForecastResult }
  | { type: "front"; req: number; result: FrontSpeed }
  | { type: "frontSeries"; req: number; t: number[]; p90: number[]; max: number[] }
  | { type: "hindcast-progress"; req: number; done: number; total: number; point: HindcastPoint | null }
  | { type: "hindcast"; req: number; points: HindcastPoint[] }
  | { type: "error"; req: number; message: string };

const ctx = self as unknown as DedicatedWorkerGlobalScope;
let grid: ModelGrid | null = null;
let wx: WeatherClock | null = null;
let init: InitMsg | null = null;
let demReady: Promise<void> = Promise.resolve();
let cancelHindcast = 0;

const HALF = 20037508.342789244;

/** One elevation tile; a dropped connection gets two more tries. */
async function loadTile(url: string): Promise<Float32Array | null> {
  for (const wait of [0, 700, 2100]) {
    if (wait) await new Promise((r) => setTimeout(r, wait));
    const t = await decodeTile(url);
    if (t) return t;
  }
  return null;
}

async function decodeTile(url: string): Promise<Float32Array | null> {
  try {
    const r = await fetch(url);
    if (!r.ok) return null;
    const bmp = await createImageBitmap(await r.blob(), { premultiplyAlpha: "none", colorSpaceConversion: "none" });
    const c = new OffscreenCanvas(bmp.width, bmp.height);
    const g = c.getContext("2d", { willReadFrequently: true })!;
    g.drawImage(bmp, 0, 0);
    const px = g.getImageData(0, 0, bmp.width, bmp.height).data;
    const out = new Float32Array(bmp.width * bmp.height);
    for (let i = 0; i < out.length; i++) out[i] = px[i * 4] * 256 + px[i * 4 + 1] + px[i * 4 + 2] / 256 - 32768;
    return out;
  } catch {
    return null;
  }
}

/** Elevation for every grid cell from Terrarium tiles at about the grid's resolution. */
async function loadDem(m: InitMsg): Promise<Float32Array | null> {
  if (!m.demUrl) return null;
  const W = m.width;
  const H = m.height;
  let z = Math.min(13, Math.ceil(Math.log2((2 * HALF) / (256 * m.resMerc))));
  let tx0 = 0, tx1 = 0, ty0 = 0, ty1 = 0, tm = 0;
  for (;;) {
    tm = (2 * HALF) / 2 ** z;
    tx0 = Math.floor((m.x0 + HALF) / tm);
    tx1 = Math.floor((m.x0 + W * m.resMerc + HALF) / tm);
    ty0 = Math.floor((HALF - m.y1) / tm);
    ty1 = Math.floor((HALF - (m.y1 - H * m.resMerc)) / tm);
    if ((tx1 - tx0 + 1) * (ty1 - ty0 + 1) <= 64 || z <= 8) break;
    z--;
  }
  const nx = tx1 - tx0 + 1;
  const ny = ty1 - ty0 + 1;
  const jobs: Promise<Float32Array | null>[] = [];
  for (let ty = ty0; ty <= ty1; ty++) for (let tx = tx0; tx <= tx1; tx++) jobs.push(loadTile(m.demUrl.replace("{z}", String(z)).replace("{x}", String(tx)).replace("{y}", String(ty))));
  const tiles = await Promise.all(jobs);
  // a hole would read as sea level and put cliffs around it: better no slope at all
  if (tiles.some((t) => !t)) return null;
  const dem = new Float32Array(W * H);
  const sample = (px: number, py: number): number => {
    const tx = Math.min(nx - 1, Math.max(0, Math.floor(px / 256)));
    const ty = Math.min(ny - 1, Math.max(0, Math.floor(py / 256)));
    const t = tiles[ty * nx + tx]!;
    const u = Math.min(255, Math.max(0, Math.round(px - tx * 256 - 0.5)));
    const v = Math.min(255, Math.max(0, Math.round(py - ty * 256 - 0.5)));
    return t[v * 256 + u];
  };
  for (let y = 0; y < H; y++) {
    const Y = m.y1 - (y + 0.5) * m.resMerc;
    const py = ((HALF - Y) / tm) * 256 - ty0 * 256;
    for (let x = 0; x < W; x++) {
      const X = m.x0 + (x + 0.5) * m.resMerc;
      const px = ((X + HALF) / tm) * 256 - tx0 * 256;
      dem[y * W + x] = Math.max(0, sample(px, py)); // bathymetry is not terrain
    }
  }
  return dem;
}

function reply(r: Reply, transfer: Transferable[] = []) {
  ctx.postMessage(r, transfer);
}

const tick = () => new Promise((r) => setTimeout(r, 0));

async function handle(m: InitMsg | Request) {
  if (m.type === "init") {
    init = m;
    grid = { width: m.width, height: m.height, res: m.res, arrival: m.arrival, fuel: m.landcover ? fuelFromLandcover(m.landcover) : null, slopeX: null, slopeY: null };
    wx = new WeatherClock(m.hours, m.tStart - 86400, m.tEnd + 2 * 86400);
    demReady = loadDem(m).then((dem) => {
      if (dem && grid) {
        const s = slopeFromDem(dem, m.width, m.height, m.res);
        grid.slopeX = s.x;
        grid.slopeY = s.y;
      }
      reply({ type: "ready", dem: !!dem, fuel: !!grid?.fuel });
      if (dem) reply({ type: "dem", dem }, [dem.buffer]); // the map and the drone camera use it too
    });
    return;
  }
  if (!grid || !wx || !init) return reply({ type: "error", req: m.req, message: "model not initialised" });
  try {
    if (m.type === "forecast") {
      // wait for terrain a little: a forecast without slope is still useful, and is run again
      // when the terrain arrives (runForecast)
      await Promise.race([demReady, new Promise((r) => setTimeout(r, 8000))]);
      const result = forecast(grid, wx, m.issue, m.horizonH, init.observedUntil, DEFAULT_OPTIONS, true);
      result.terrain = !!grid.slopeX;
      reply({ type: "forecast", req: m.req, result }, [result.tau.buffer]);
    } else if (m.type === "front") {
      reply({ type: "front", req: m.req, result: frontSpeed(grid.arrival, grid.width, grid.height, grid.res, m.t, m.windowH) });
    } else if (m.type === "frontSeries") {
      const t: number[] = [];
      const p90: number[] = [];
      const max: number[] = [];
      const t0 = Math.ceil(init.tStart / 3600) * 3600;
      for (let x = t0; x <= init.tEnd; x += m.stepH * 3600) {
        const f = frontSpeed(grid.arrival, grid.width, grid.height, grid.res, x, m.windowH);
        t.push(x);
        p90.push(f.p90);
        max.push(f.max);
        if (t.length % 8 === 0) await tick();
      }
      reply({ type: "frontSeries", req: m.req, t, p90, max });
    } else if (m.type === "hindcast") {
      const id = ++cancelHindcast;
      await Promise.race([demReady, new Promise((r) => setTimeout(r, 30000))]);
      // first issue time: 12 h after the first burned cell, so there is spread to calibrate on
      let first = Infinity;
      for (let i = 0; i < grid.arrival.length; i++) if (grid.arrival[i] < first) first = grid.arrival[i];
      const issues: number[] = [];
      for (let T = Math.ceil((first + 12 * 3600) / 3600) * 3600; T + m.horizonH * 3600 <= init.observedUntil; T += m.stepH * 3600) issues.push(T);
      const points: HindcastPoint[] = [];
      for (let i = 0; i < issues.length; i++) {
        if (id !== cancelHindcast) return;
        const r = forecast(grid, wx, issues[i], m.horizonH, init.observedUntil, DEFAULT_OPTIONS, true);
        let point: HindcastPoint | null = null;
        // a window with almost no observed growth has nothing to score
        if (r.skill && r.skillRef && r.observedCells != null && r.observedCells >= 30) {
          point = { issue: issues[i], sorensen: r.skill.sorensen, sorensenRef: r.skillRef.sorensen, predicted: r.predictedCells, observed: r.observedCells };
          points.push(point);
        }
        reply({ type: "hindcast-progress", req: m.req, done: i + 1, total: issues.length, point });
        await tick();
      }
      reply({ type: "hindcast", req: m.req, points });
    }
  } catch (e) {
    reply({ type: "error", req: m.req, message: e instanceof Error ? e.message : String(e) });
  }
}

ctx.onmessage = (e: MessageEvent<InitMsg | Request | { type: "cancel" }>) => {
  if (e.data.type === "cancel") {
    cancelHindcast++;
    return;
  }
  void handle(e.data);
};
