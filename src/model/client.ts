// Main-thread handle on the spread-model worker: one worker per incident, promise-based requests.

import type { IncidentBundle } from "../data/types";
import type { ForecastResult, FrontSpeed } from "./core";
import type { HindcastPoint, InitMsg, Reply, Request } from "./worker";

export type { ForecastResult, FrontSpeed } from "./core";
export type { HindcastPoint } from "./worker";

const DEM = "https://elevation-tiles-prod.s3.amazonaws.com/terrarium/{z}/{x}/{y}.png";

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void; progress?: (r: Reply) => void };

type Req = Request extends infer R ? (R extends { req: number } ? Omit<R, "req"> : never) : never;

/** Last time a satellite looked at the fire: forecasts ending later cannot be scored yet. */
export function observedUntil(b: IncidentBundle): number {
  const end = Date.parse(b.meta.end) / 1000;
  const last = b.meta.passes.length ? b.meta.passes[b.meta.passes.length - 1].t : end;
  return Math.min(end, last);
}

export class SpreadClient {
  readonly ready: Promise<{ dem: boolean; fuel: boolean }>;
  /** elevation (m) per grid cell; stays pending if the terrain tiles cannot be loaded */
  readonly dem: Promise<Float32Array>;
  private worker: Worker;
  private seq = 0;
  private pending = new Map<number, Pending>();

  constructor(b: IncidentBundle) {
    this.worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
    let onReady!: (v: { dem: boolean; fuel: boolean }) => void;
    this.ready = new Promise((r) => (onReady = r));
    let onDem!: (v: Float32Array) => void;
    this.dem = new Promise((r) => (onDem = r));
    this.worker.onmessage = (e: MessageEvent<Reply>) => {
      const r = e.data;
      if (r.type === "ready") return onReady({ dem: r.dem, fuel: r.fuel });
      if (r.type === "dem") return onDem(r.dem);
      const p = this.pending.get(r.req);
      if (!p) return;
      if (r.type === "hindcast-progress") return p.progress?.(r);
      this.pending.delete(r.req);
      if (r.type === "error") p.reject(new Error(r.message));
      else if (r.type === "forecast" || r.type === "front") p.resolve(r.result);
      else if (r.type === "frontSeries") p.resolve({ t: r.t, p90: r.p90, max: r.max });
      else if (r.type === "hindcast") p.resolve(r.points);
    };
    const g = b.meta.grid as typeof b.meta.grid & { x0?: number; y1?: number; res_mercator?: number };
    const init: InitMsg = {
      type: "init",
      width: b.arrival.width,
      height: b.arrival.height,
      res: g.res_m,
      x0: g.x0 ?? 0,
      y1: g.y1 ?? 0,
      resMerc: g.res_mercator ?? g.res_m,
      arrival: b.arrival.t, // copied by structured clone; the map keeps its own
      landcover: b.landcover,
      hours: b.weather?.hourly ?? [],
      tStart: b.meta.t0_epoch,
      tEnd: Date.parse(b.meta.end) / 1000,
      observedUntil: observedUntil(b),
      demUrl: g.x0 != null ? DEM : null,
    };
    this.worker.postMessage(init);
  }

  private call<T>(r: Req, progress?: (r: Reply) => void): Promise<T> {
    const req = ++this.seq;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(req, { resolve: resolve as (v: unknown) => void, reject, progress });
      this.worker.postMessage({ ...r, req });
    });
  }

  forecast(issue: number, horizonH: number): Promise<ForecastResult> {
    return this.call({ type: "forecast", issue, horizonH });
  }

  front(t: number, windowH = 12): Promise<FrontSpeed> {
    return this.call({ type: "front", t, windowH });
  }

  frontSeries(stepH = 3, windowH = 12): Promise<{ t: number[]; p90: number[]; max: number[] }> {
    return this.call({ type: "frontSeries", stepH, windowH });
  }

  private hindReq = 0;

  hindcast(horizonH: number, stepH: number, onProgress: (done: number, total: number, p: HindcastPoint | null) => void): Promise<HindcastPoint[]> {
    this.cancelHindcast();
    const p = this.call<HindcastPoint[]>({ type: "hindcast", horizonH, stepH }, (r) => {
      if (r.type === "hindcast-progress") onProgress(r.done, r.total, r.point);
    });
    this.hindReq = this.seq;
    return p;
  }

  /** Stops a running hindcast; its promise rejects with "cancelled". */
  cancelHindcast() {
    const p = this.pending.get(this.hindReq);
    if (!p) return;
    this.worker.postMessage({ type: "cancel" });
    this.pending.delete(this.hindReq);
    p.reject(new Error("cancelled"));
  }

  dispose() {
    this.worker.terminate();
    for (const p of this.pending.values()) p.reject(new Error("disposed"));
    this.pending.clear();
  }
}

let current: { b: IncidentBundle; c: SpreadClient } | null = null;

/** The model for this incident (the previous incident's worker is shut down). */
export function spreadModel(b: IncidentBundle): SpreadClient {
  if (current?.b === b) return current.c;
  current?.c.dispose();
  current = { b, c: new SpreadClient(b) };
  return current.c;
}
