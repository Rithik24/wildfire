// Store-facing actions for the spread model.

import { useEffect } from "react";
import { useStore } from "../store";
import { spreadModel } from "./client";
import type { IncidentBundle } from "../data/types";

let fcSeq = 0;

/** Issue a forecast at `issue` (default: the cursor) for the chosen horizon. */
export async function runForecast(issue?: number, horizonH?: number) {
  const s = useStore.getState();
  const b = s.bundle;
  if (!b) return;
  const T = Math.round(issue ?? s.time);
  const H = horizonH ?? s.forecastHorizon;
  const seq = ++fcSeq;
  s.set({ forecast: { issue: T, horizonH: H, status: "running" }, forecastHorizon: H });
  if (!s.layers.forecast.on) s.setLayer("forecast", { on: true });
  try {
    const model = spreadModel(b);
    const current = () => seq === fcSeq && useStore.getState().bundle === b;
    const result = await model.forecast(T, H);
    if (!current()) return;
    useStore.getState().set({ forecast: { issue: T, horizonH: H, status: "done", result } });
    if (result.terrain) return;
    // the elevation was still loading: run it again with slopes, so a link always gives the same answer
    if (!(await model.ready).dem || !current()) return;
    const sloped = await model.forecast(T, H);
    if (current()) useStore.getState().set({ forecast: { issue: T, horizonH: H, status: "done", result: sloped } });
  } catch (e) {
    if (seq !== fcSeq) return;
    useStore.getState().set({ forecast: { issue: T, horizonH: H, status: "error", error: (e as Error).message } });
  }
}

export function clearForecast() {
  fcSeq++;
  useStore.getState().set({ forecast: null, forecastView: "forecast" });
}

/** Re-run the forecast every `stepH` hours through the fire and score each one. */
export async function runHindcast(horizonH = 24, stepH = 12) {
  const b = useStore.getState().bundle;
  if (!b) return;
  const set = (p: Partial<NonNullable<ReturnType<typeof useStore.getState>["hindcast"]>>) => {
    const h = useStore.getState().hindcast;
    if (useStore.getState().bundle === b && h) useStore.getState().set({ hindcast: { ...h, ...p } });
  };
  useStore.getState().set({ hindcast: { horizonH, status: "running", done: 0, total: 0, points: [] } });
  try {
    const points = await spreadModel(b).hindcast(horizonH, stepH, (done, total, pt) => {
      const h = useStore.getState().hindcast;
      set({ done, total, points: pt && h ? [...h.points, pt] : h?.points ?? [] });
    });
    set({ status: "done", points });
  } catch (e) {
    if ((e as Error).message === "cancelled") return;
    set({ status: "error" });
  }
}

export function cancelHindcast() {
  const b = useStore.getState().bundle;
  if (b) spreadModel(b).cancelHindcast();
  useStore.getState().set({ hindcast: null });
}

/**
 * Starts the model with each incident and keeps `front` (front speed over the last 12 h) in step
 * with the cursor. One request in flight at a time, so playback never queues work up.
 */
export function useSpreadModel() {
  useEffect(() => {
    let inflight = false;
    let haveKey = "";
    let bundle: IncidentBundle | null = null;
    const pump = () => {
      const s = useStore.getState();
      const b = s.bundle;
      if (!b || inflight) return;
      if (b !== bundle) {
        bundle = b;
        haveKey = "";
        spreadModel(b).ready.then((info) => useStore.getState().bundle === b && useStore.getState().set({ modelInfo: info }));
      }
      const t = Math.floor(s.time / 1800) * 1800;
      const key = `${b.meta.id}|${t}`;
      if (key === haveKey) return;
      inflight = true;
      spreadModel(b)
        .front(t, 12)
        .then((f) => {
          haveKey = key;
          if (useStore.getState().bundle === b) useStore.getState().set({ front: f });
        })
        .catch(() => (haveKey = key))
        .finally(() => {
          inflight = false;
          pump();
        });
    };
    pump();
    return useStore.subscribe((s, p) => {
      if (s.bundle !== p.bundle || Math.floor(s.time / 1800) !== Math.floor(p.time / 1800)) pump();
    });
  }, []);
}
