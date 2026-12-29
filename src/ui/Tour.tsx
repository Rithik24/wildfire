import { useEffect, useMemo } from "react";
import { useStore, DEFAULT_LAYERS, type Mode, type LayerId } from "../store";
import { useT, type Lang } from "../i18n";
import { STORY, type ChapterId } from "./story-text";
import { tellDetail } from "./events";
import { useFmt, type Fmt } from "../lib/format";
import type { IncidentBundle } from "../data/types";
import { frontGeometry } from "../data/analytics";
import type { LngLat } from "../lib/geo";

interface Chapter {
  id: ChapterId;
  title: string;
  body: string;
  t: number;
  mode: Mode;
  layers?: Partial<Record<LayerId, boolean>>;
  cam?: { center?: LngLat; zoom?: number; pitch?: number; bearing?: number; bounds?: [number, number, number, number] };
  drone?: string;
  camera?: boolean;
  unit?: string;
  compare?: number | null;
  play?: boolean;
}

function chapters(b: IncidentBundle, fmt: Fmt, lang: Lang): Chapter[] {
  const m = b.meta;
  const words = STORY[lang];
  const first = Date.parse(m.stats.first_detection) / 1000;
  const ev = (k: string) => m.events.find((e) => e.kind === k);
  const growth = m.events.find((e) => e.kind === "growth" && e.title.startsWith("Largest")) ?? ev("growth");
  const peak = ev("frp");
  const night = ev("night");
  const end = Date.parse(m.end) / 1000;
  const head = (t: number) => frontGeometry(b, t).head ?? m.center;
  const firstAt: LngLat = [b.detections.lon[0], b.detections.lat[0]];
  const zoomFor = Math.max(9.5, 12.6 - Math.log2(Math.max(1, m.stats.area_ha / 2000)) / 2);
  const out: Chapter[] = [];
  const add = (id: ChapterId, c: Omit<Chapter, "id" | "title" | "body">, vars: Record<string, string> = {}) => {
    const fill = (x: string) => x.replace(/\{(\w+)\}/g, (_m, k: string) => vars[k] ?? "");
    out.push({ id, title: fill(words[id][0]), body: fill(words[id][1]), ...c });
  };
  const reported = m.reported.final_acres
    ? words.reported.replace("{r}", fmt.num(m.reported.final_acres)).replace("{a}", fmt.num(m.stats.area_ha / 0.404686))
    : "";

  add("open", { t: first - 3600, mode: "incident", cam: { bounds: m.bbox, pitch: 50, bearing: -12 } }, { name: m.name, region: m.region, pixels: fmt.num(m.stats.detections), passes: String(m.stats.overpasses_with_fire), reported });
  add(
    "first",
    { t: first + 1200, mode: "incident", cam: { center: firstAt, zoom: zoomFor + 1.6, pitch: 58, bearing: 10 } },
    { sat: b.detections.sat[0] === 1 ? "NOAA-20" : b.detections.sat[0] === 2 ? "NOAA-21" : "S-NPP", when: fmt.dateTime(first) },
  );
  if (growth) add("run", { t: growth.t - 6 * 3600, mode: "incident", cam: { center: head(growth.t), zoom: zoomFor + 0.4, pitch: 55, bearing: -25 }, play: true }, { detail: tellDetail(growth.detail, lang) });
  if (peak)
    add(
      "peak",
      { t: peak.t + 300, mode: "incident", layers: { smoke: true, detections: true }, cam: { center: head(peak.t), zoom: zoomFor + 0.8, pitch: 62, bearing: 30 } },
      { detail: tellDetail(peak.detail, lang), station: b.weather?.station.name.split(",")[0] ?? words.nearest },
    );
  if (night) add("night", { t: night.t, mode: "incident", cam: { center: head(night.t), zoom: zoomFor + 0.6, pitch: 60, bearing: -40 } }, { detail: tellDetail(night.detail, lang) });
  const droneT = (peak?.t ?? first + 86400) + 4 * 3600;
  add("drones", { t: droneT, mode: "drones", drone: "UAV-02", camera: true, cam: { center: head(droneT), zoom: zoomFor + 1.2, pitch: 60, bearing: 0 } });
  // midday after the peak, when aircraft can fly
  const off = m.utc_offset_h * 3600;
  const air = Math.floor(((peak?.t ?? first) + 86400 + off) / 86400) * 86400 - off + 13 * 3600;
  add("response", { t: Math.min(air, end - 3600), mode: "resources", unit: m.fleet === "br" ? "AT-01" : "T-131", cam: { center: head(air), zoom: zoomFor, pitch: 55, bearing: -20 } });
  if (m.method.b_channel === "dnbr") add("severity", { t: end - 600, mode: "incident", layers: { severity: true, detections: false, smoke: false }, cam: { bounds: m.bbox, pitch: 45, bearing: -12 } });
  if (m.imagery)
    add("after", {
      t: end - 600,
      mode: "incident",
      layers: { burned: false, front: false, severity: false, detections: false, smoke: false, s2post: true },
      compare: 0.5,
      cam: { bounds: m.bbox, pitch: 30, bearing: 0 },
    });
  add("end", { t: peak?.t ?? first + 86400, mode: "incident", cam: { bounds: m.bbox, pitch: 52, bearing: -12 } });
  return out;
}

export function Tour() {
  const idx = useStore((s) => s.tour);
  const b = useStore((s) => s.bundle);
  const t = useT();
  const fmt = useFmt();
  const lang = useStore((s) => s.lang);
  const units = useStore((s) => s.units);
  const list = useMemo(() => (b ? chapters(b, fmt, lang) : []), [b, fmt.tzLabel, lang, units]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (idx == null || !b) return;
    const c = list[idx];
    if (!c) return;
    const st = useStore.getState();
    const layers = structuredClone(DEFAULT_LAYERS);
    for (const [k, v] of Object.entries(c.layers ?? {})) layers[k as LayerId].on = v as boolean;
    st.set({
      mode: c.mode,
      layers,
      compare: c.compare ?? null,
      selectedDrone: c.drone ?? st.selectedDrone,
      cameraOpen: !!c.camera,
      selectedUnit: c.unit ?? null,
      follow: null,
      playing: !!c.play,
      speed: c.play ? 1 : st.speed,
    });
    st.setTime(c.t);
    if (c.cam) st.flyTo({ ...c.cam, duration: 2200 });
  }, [idx, b, list.length]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (idx == null) return;
    const k = (e: KeyboardEvent) => {
      if (e.key === "Escape") useStore.getState().set({ tour: null, playing: false });
      if (e.key === "ArrowRight" && e.altKey) next();
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  });

  if (idx == null || !list[idx]) return null;
  const c = list[idx];
  const next = () => useStore.getState().set({ tour: idx + 1 < list.length ? idx + 1 : null });
  return (
    <div className="card tour-card" role="dialog" aria-label={t("story")}>
      <h4>{c.title}</h4>
      <div style={{ color: "var(--text-2)" }}>{c.body}</div>
      <div className="ctr">
        <span className="n">
          {idx + 1} / {list.length} · {fmt.dateTime(c.t)}
        </span>
        <button className="btn sm" onClick={() => useStore.getState().set({ tour: null, playing: false })}>
          {t("exit")}
        </button>
        {idx > 0 && (
          <button className="btn sm" onClick={() => useStore.getState().set({ tour: idx - 1 })}>
            {t("back")}
          </button>
        )}
        <button className="btn sm primary" onClick={next}>
          {idx + 1 < list.length ? t("next") : t("close")}
        </button>
      </div>
    </div>
  );
}
