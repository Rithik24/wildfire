// Everything the app shows can leave it: the burned area at the cursor as a polygon, the daily
// perimeters, the spread forecast as isochrones, the satellite detections, a picture of the map
// and a timelapse video of the whole fire.

import { contours } from "d3-contour";
import type maplibregl from "maplibre-gl";
import type { IncidentBundle } from "../data/types";
import type { ForecastResult } from "../model/core";
import { gridToLngLat } from "../data/analytics";
import { useStore } from "../store";
import type { Fmt } from "./format";

const SAT_NAMES = ["S-NPP", "NOAA-20", "NOAA-21"];

export function download(name: string, data: Blob | string, type = "application/json") {
  const blob = typeof data === "string" ? new Blob([data], { type }) : data;
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

function iso(t: number) {
  return new Date(t * 1000).toISOString().replace(/\.\d+Z$/, "Z");
}

/** Ramer–Douglas–Peucker on a closed ring (grid units). */
function simplify(ring: number[][], tol: number): number[][] {
  if (ring.length < 8) return ring;
  const keep = new Uint8Array(ring.length);
  keep[0] = keep[ring.length - 1] = 1;
  const stack: [number, number][] = [[0, ring.length - 1]];
  const t2 = tol * tol;
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const [ax, ay] = ring[a];
    const [bx, by] = ring[b];
    const dx = bx - ax;
    const dy = by - ay;
    const L = dx * dx + dy * dy;
    let best = -1;
    let bd = t2;
    for (let i = a + 1; i < b; i++) {
      const [px, py] = ring[i];
      let d: number;
      if (L === 0) d = (px - ax) ** 2 + (py - ay) ** 2;
      else {
        const u = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / L));
        d = (ax + u * dx - px) ** 2 + (ay + u * dy - py) ** 2;
      }
      if (d > bd) {
        bd = d;
        best = i;
      }
    }
    if (best > 0) {
      keep[best] = 1;
      stack.push([a, best], [best, b]);
    }
  }
  const out = ring.filter((_, i) => keep[i]);
  return out.length >= 4 ? out : ring;
}

/** Marching squares over a 0/1 mask → MultiPolygon in lon/lat (holes kept). */
function maskToMultiPolygon(b: IncidentBundle, mask: Float64Array): number[][][][] {
  const { width: W, height: H } = b.arrival;
  const [mp] = contours().size([W, H]).thresholds([0.5])(mask as unknown as number[]);
  const r6 = (v: number) => Math.round(v * 1e6) / 1e6;
  return mp.coordinates.map((poly) =>
    poly.map((ring) =>
      simplify(ring, 0.35).map(([x, y]) => {
        const [lon, lat] = gridToLngLat(b, x, y);
        return [r6(lon), r6(lat)];
      }),
    ),
  );
}

function burnedMask(b: IncidentBundle, t: number) {
  const a = b.arrival.t;
  const m = new Float64Array(a.length);
  let n = 0;
  for (let i = 0; i < a.length; i++)
    if (a[i] <= t) {
      m[i] = 1;
      n++;
    }
  return { m, n };
}

/** The burned extent at instant t as a GeoJSON Feature. */
export function burnedAreaGeoJSON(b: IncidentBundle, t: number) {
  const { m, n } = burnedMask(b, t);
  return {
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        properties: {
          incident: b.meta.name,
          time_utc: iso(t),
          area_ha: Math.round(n * b.arrival.cellHa),
          method: "VIIRS 375 m active-fire detections interpolated to an arrival-time grid (Emberline); burned extent as of time_utc",
          source: "NOAA VIIRS EFIRE (S-NPP, NOAA-20, NOAA-21)",
        },
        geometry: { type: "MultiPolygon", coordinates: maskToMultiPolygon(b, m) },
      },
    ],
  };
}

/** The forecast as nested isochrones every stepH hours (cells burning by issue + h). */
export function forecastGeoJSON(b: IncidentBundle, f: ForecastResult, stepH: number) {
  const a = b.arrival.t;
  const features = [];
  for (let h = stepH; h <= f.horizonH + 1e-6; h += stepH) {
    const m = new Float64Array(a.length);
    let n = 0;
    for (let i = 0; i < a.length; i++)
      if (a[i] <= f.issue || f.tau[i] <= h) {
        m[i] = 1;
        n++;
      }
    features.push({
      type: "Feature",
      properties: { hours_after_issue: h, time_utc: iso(f.issue + h * 3600), area_ha: Math.round(n * b.arrival.cellHa), kind: "forecast" },
      geometry: { type: "MultiPolygon", coordinates: maskToMultiPolygon(b, m) },
    });
  }
  return {
    type: "FeatureCollection",
    properties: {
      incident: b.meta.name,
      issued_utc: iso(f.issue),
      horizon_h: f.horizonH,
      model: "Emberline minimum-travel-time spread model (Rothermel wind and slope factors, Fosberg moisture, ESA WorldCover fuels), calibrated on the 12 h before issue",
      skill_sorensen: f.skill?.sorensen ?? null,
      skill_sorensen_reference: f.skillRef?.sorensen ?? null,
    },
    features: features.reverse(),
  };
}

export function perimetersGeoJSON(b: IncidentBundle) {
  return { ...b.perimeters, properties: { incident: b.meta.name, method: "daily burned extent from VIIRS detections (Emberline)" } };
}

export function detectionsCSV(b: IncidentBundle, t: number) {
  const d = b.detections;
  const t0 = b.meta.t0_epoch;
  const rows = ["time_utc,latitude,longitude,frp_mw,confidence,satellite,daynight"];
  for (let i = 0; i < d.t.length; i++) {
    const tt = t0 + d.t[i] * 60;
    if (tt > t) break;
    rows.push(`${iso(tt)},${d.lat[i].toFixed(5)},${d.lon[i].toFixed(5)},${d.frp[i]},${d.conf[i]},${SAT_NAMES[d.sat[i]] ?? d.sat[i]},${d.day[i] ? "D" : "N"}`);
  }
  return rows.join("\n") + "\n";
}

function drawCaption(ctx: CanvasRenderingContext2D, W: number, H: number, s: number, lines: { title: string; when: string; stat: string; credit: string }, progress?: number) {
  const pad = 14 * s;
  ctx.save();
  ctx.font = `700 ${17 * s}px Inter, system-ui, sans-serif`;
  const w1 = ctx.measureText(lines.title).width;
  ctx.font = `600 ${15 * s}px Inter, system-ui, sans-serif`;
  const w2 = ctx.measureText(`${lines.when} · ${lines.stat}`).width;
  const bw = Math.max(w1, w2) + pad * 2;
  const bh = 58 * s;
  const x = pad;
  const y = H - bh - pad - 16 * s;
  ctx.fillStyle = "rgba(12,14,20,0.72)";
  ctx.beginPath();
  ctx.roundRect(x, y, bw, bh, 10 * s);
  ctx.fill();
  ctx.fillStyle = "#fff";
  ctx.font = `700 ${17 * s}px Inter, system-ui, sans-serif`;
  ctx.fillText(lines.title, x + pad, y + 24 * s);
  ctx.font = `600 ${15 * s}px Inter, system-ui, sans-serif`;
  ctx.fillStyle = "#ffc078";
  ctx.fillText(lines.when, x + pad, y + 46 * s);
  const ww = ctx.measureText(`${lines.when} · `).width;
  ctx.fillStyle = "#e9edf3";
  ctx.fillText(`· ${lines.stat}`, x + pad + ww - ctx.measureText("· ").width, y + 46 * s);
  if (progress != null) {
    ctx.fillStyle = "rgba(255,255,255,0.18)";
    ctx.fillRect(x, y + bh + 5 * s, bw, 3 * s);
    ctx.fillStyle = "#ff7a2e";
    ctx.fillRect(x, y + bh + 5 * s, bw * progress, 3 * s);
  }
  ctx.font = `500 ${11 * s}px Inter, system-ui, sans-serif`;
  ctx.fillStyle = "rgba(255,255,255,0.85)";
  ctx.textAlign = "right";
  ctx.shadowColor = "rgba(0,0,0,0.8)";
  ctx.shadowBlur = 3 * s;
  ctx.fillText(lines.credit, W - pad, H - 8 * s);
  ctx.font = `800 ${15 * s}px Inter, system-ui, sans-serif`;
  ctx.fillText("Emberline", W - pad, 26 * s);
  ctx.restore();
}

function captionFor(b: IncidentBundle, t: number, fmt: Fmt, burned: string) {
  const a = b.arrival.sorted;
  let lo = 0;
  let hi = a.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (a[mid] <= t) lo = mid + 1;
    else hi = mid;
  }
  return {
    title: b.meta.name,
    when: `${fmt.dateTime(t)} ${fmt.tzLabel}`,
    stat: `${fmt.area(lo * b.arrival.cellHa)} ${burned}`,
    credit: "VIIRS active fire: NOAA · Sentinel-2: Copernicus/ESA · Imagery: Esri · Terrain: AWS",
  };
}

/** The map as it is drawn now, with a caption, as a PNG. */
export function snapshotPNG(map: maplibregl.Map, b: IncidentBundle, t: number, fmt: Fmt, burned: string): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const grab = () => {
      try {
        const src = map.getCanvas();
        const c = document.createElement("canvas");
        c.width = src.width;
        c.height = src.height;
        const ctx = c.getContext("2d")!;
        ctx.drawImage(src, 0, 0);
        drawCaption(ctx, c.width, c.height, c.width / src.clientWidth, captionFor(b, t, fmt, burned));
        c.toBlob((bl) => (bl ? resolve(bl) : reject(new Error("canvas is empty"))), "image/png");
      } catch (e) {
        reject(e as Error);
      }
    };
    // a WebGL canvas without preserveDrawingBuffer can only be read right after it renders
    map.once("render", grab);
    map.triggerRepaint();
  });
}

export function videoMime(): string | null {
  if (typeof MediaRecorder === "undefined") return null;
  for (const m of ["video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm", "video/mp4;codecs=avc1", "video/mp4"]) if (MediaRecorder.isTypeSupported(m)) return m;
  return null;
}

export interface Recording {
  done: Promise<Blob>;
  cancel: () => void;
}

/**
 * Play the fire from `from` to `to` in `seconds` of video and record the map with a caption.
 * Time follows the wall clock, so the video lasts `seconds` even if the device renders slowly.
 */
export function recordTimelapse(map: maplibregl.Map, b: IncidentBundle, from: number, to: number, seconds: number, fmt: Fmt, burned: string, onProgress: (p: number) => void): Recording {
  const mime = videoMime();
  if (!mime) throw new Error("This browser cannot record video");
  const src = map.getCanvas();
  const scale = Math.min(1, 1920 / src.width);
  const W = Math.round((src.width * scale) / 2) * 2;
  const H = Math.round((src.height * scale) / 2) * 2;
  const c = document.createElement("canvas");
  c.width = W;
  c.height = H;
  const ctx = c.getContext("2d")!;
  const s = W / src.clientWidth;
  const stream = c.captureStream(30);
  const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 10_000_000 });
  const chunks: Blob[] = [];
  rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  const st = useStore.getState();
  st.set({ playing: false, follow: null });
  let t = from;
  let cancelled = false;
  const onRender = () => {
    ctx.drawImage(src, 0, 0, W, H);
    drawCaption(ctx, W, H, s, captionFor(b, t, fmt, burned), (t - from) / Math.max(1, to - from));
  };
  map.on("render", onRender);
  const done = new Promise<Blob>((resolve, reject) => {
    rec.onstop = () => {
      map.off("render", onRender);
      if (cancelled) reject(new Error("cancelled"));
      else resolve(new Blob(chunks, { type: mime.split(";")[0] }));
    };
  });
  useStore.getState().setTime(from);
  let start = 0;
  const tick = (now: number) => {
    if (cancelled) return;
    if (!start) start = now;
    const p = Math.min(1, (now - start) / (seconds * 1000));
    t = from + (to - from) * p;
    useStore.getState().setTime(t);
    map.triggerRepaint();
    onProgress(p);
    if (p < 1) requestAnimationFrame(tick);
    else setTimeout(() => rec.state !== "inactive" && rec.stop(), 300); // hold the last frame briefly
  };
  // first frame drawn before the recorder starts, so the video never opens on a blank canvas
  map.once("render", () => {
    rec.start(250);
    requestAnimationFrame(tick);
  });
  map.triggerRepaint();
  return {
    done,
    cancel: () => {
      cancelled = true;
      if (rec.state !== "inactive") rec.stop();
    },
  };
}
