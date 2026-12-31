import { useEffect, useMemo, useRef, useState } from "react";
import maplibregl, { type ExpressionSpecification, type GeoJSONSource, type StyleSpecification } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { useStore } from "../store";
import { useT, locale, type Lang, type TKey } from "../i18n";
import { makeFmt, type Fmt } from "../lib/format";
import { loadCities, loadLand } from "../data/load";
import type { IncidentIndexItem, WorldComplex } from "../data/types";
import { Icon } from "../ui/icons";
import { TourButton } from "../ui/TopBar";
import { selectIncident } from "../app-actions";
import { foldAttribution } from "../lib/attribution";
import { softwareGl } from "../lib/gl";
import { Space } from "./space";
import { loadGlobe, MERC_LAT, paintNight, REGIONS, type GlobeData } from "./data";

const IMAGERY = "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}";
const PLACES = "https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}";
const TRAIL = 8; // frames in the bright trailing window (8 × 3 h = 24 h)
const NIGHT_W = 512;

/** FRP per cell (MW, summed over the cell's detections in one frame) → colour */
const FRP_COLOR: ExpressionSpecification = ["interpolate", ["linear"], ["ln", ["+", 1, ["get", "p"]]], 0, "#ffe066", 2.5, "#ffa94d", 4.5, "#ff6b3d", 6.5, "#f03e3e", 8.5, "#d6336c"];
const FRP_LEGEND = ["#ffe066", "#ffa94d", "#ff6b3d", "#f03e3e", "#d6336c"];

function sz(k: number): ExpressionSpecification {
  // s ∈ [0.05, 1]: how full the 0.25° cell is
  const s: ExpressionSpecification = ["/", ["sqrt", ["min", 400, ["get", "n"]]], 20];
  return ["interpolate", ["exponential", 2], ["zoom"], 0, ["*", k, ["+", 0.9, ["*", 1.7, s]]], 3, ["*", k, ["+", 1.6, ["*", 3, s]]], 7, ["*", k, ["+", 9, ["*", 26, s]]]];
}

function style(): StyleSpecification {
  return {
    version: 8,
    projection: { type: "globe" },
    state: { frame: { default: 0 }, trail: { default: true } },
    sources: {
      imagery: { type: "raster", tiles: [IMAGERY], tileSize: 256, maxzoom: 18, attribution: "Imagery © Esri, Maxar, Earthstar Geographics · Cities: GeoNames" },
    },
    layers: [
      { id: "bg", type: "background", paint: { "background-color": "#0c2136" } },
      { id: "imagery", type: "raster", source: "imagery", paint: { "raster-fade-duration": 200, "raster-saturation": -0.15, "raster-brightness-max": 0.92 } },
    ],
    sky: { "atmosphere-blend": 0 }, // space.ts lights the limb from the real sun
  };
}

type Sel = { kind: "incident"; id: string } | { kind: "complex"; i: number } | { kind: "cell"; lon: number; lat: number; n: number; p: number; f: number };

/** Room for the globe beside the panel, and the zoom that makes it fill ~80% of that room. */
function frameGlobe() {
  const W = innerWidth;
  const H = innerHeight;
  const wide = W > 900;
  const padding = wide ? { left: 360, top: 56, bottom: 96, right: 0 } : { left: 0, top: 56, bottom: Math.round(H * 0.46), right: 0 };
  const room = Math.min(W - padding.left - padding.right - 30, H - padding.top - padding.bottom);
  const zoom = Math.max(0.3, Math.log2((Math.max(180, room) * 0.98 * Math.PI) / 512));
  return { padding, zoom };
}

function rel(lang: Lang, secAgo: number) {
  const rtf = new Intl.RelativeTimeFormat(locale(lang), { numeric: "auto" });
  const h = secAgo / 3600;
  if (h < 1) return rtf.format(-Math.max(1, Math.round(secAgo / 60)), "minute");
  if (h < 48) return rtf.format(-Math.round(h), "hour");
  return rtf.format(-Math.round(h / 24), "day");
}

function complexName(c: WorldComplex) {
  return c.place ? c.place.name : `${c.center[1].toFixed(2)}°, ${c.center[0].toFixed(2)}°`;
}

/** The live incident built from this complex, if any (its centre falls in the complex's box). */
function replayFor(c: WorldComplex, index: IncidentIndexItem[]) {
  const [w, s, e, n] = c.bbox;
  return index.find((i) => i.live && i.center[0] >= w - 0.1 && i.center[0] <= e + 0.1 && i.center[1] >= s - 0.1 && i.center[1] <= n + 0.1) ?? null;
}

export function GlobeView() {
  const open = useStore((s) => s.globe);
  return open ? <Globe /> : null;
}

function Globe() {
  const el = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const nightRef = useRef<HTMLCanvasElement | null>(null);
  const spaceRef = useRef<Space | null>(null);
  const worldPath = useStore((s) => s.worldPath);
  const index = useStore((s) => s.index);
  const lang = useStore((s) => s.lang);
  const units = useStore((s) => s.units);
  const hasBundle = useStore((s) => !!s.bundle);
  const loading = useStore((s) => s.loading);
  const t = useT();
  const fmt = useMemo(() => makeFmt(lang, "utc", "UTC", units), [lang, units]);
  const [data, setData] = useState<GlobeData | null>(null);
  const [failed, setFailed] = useState(false);
  const [frame, setFrame] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [trail, setTrail] = useState(true);
  const [labels, setLabels] = useState(true);
  const [spin, setSpin] = useState(() => !useStore.getState().bundle && !matchMedia("(prefers-reduced-motion: reduce)").matches);
  const [sel, setSel] = useState<Sel | null>(null);
  const [opening, setOpening] = useState<string | null>(null);
  const [fading, setFading] = useState(false);
  const [ready, setReady] = useState(false);
  const [panelOpen, setPanelOpen] = useState(true);
  const shown = useRef({ frame: 0, trail: true, t: Date.now() / 1000 });
  shown.current = { frame, trail, t: data?.frames[frame]?.t1 ?? Date.now() / 1000 };
  const spinRef = useRef(spin);
  spinRef.current = spin;

  // data
  useEffect(() => {
    if (!worldPath) {
      setFailed(true);
      return;
    }
    loadGlobe(worldPath)
      .then((d) => {
        setData(d);
        setFrame(d.frames.length - 1);
      })
      .catch(() => setFailed(true));
  }, [worldPath]);

  // map
  useEffect(() => {
    if (!el.current) return;
    const b = useStore.getState().bundle;
    const fit = frameGlobe();
    const map = new maplibregl.Map({
      container: el.current,
      style: style(),
      center: b ? b.meta.center : [20, 12],
      zoom: b ? 5.2 : fit.zoom,
      minZoom: 0.4,
      maxZoom: 10,
      attributionControl: { compact: true },
      canvasContextAttributes: { antialias: true },
    });
    map.setPadding(fit.padding);
    if (innerWidth <= 900) foldAttribution(map);
    mapRef.current = map;
    (window as unknown as { __globe: maplibregl.Map }).__globe = map;
    const stopSpin = () => setSpin(false);
    map.on("mousedown", stopSpin);
    map.on("touchstart", stopSpin);
    map.on("wheel", stopSpin);

    const onStyle = () => {
      try {
        setup();
      } catch (err) {
        console.error("Emberline globe: layer setup failed", err);
      }
    };
    const setup = () => {
      map.addSource("places", { type: "raster", tiles: [PLACES], tileSize: 256, maxzoom: 18 });
      const cv = document.createElement("canvas");
      cv.width = NIGHT_W;
      cv.height = NIGHT_W;
      nightRef.current = cv;
      paintNight(cv, Date.now() / 1000);
      map.addSource("night", {
        type: "canvas",
        canvas: cv,
        animate: false,
        coordinates: [
          [-180, MERC_LAT],
          [180, MERC_LAT],
          [180, -MERC_LAT],
          [-180, -MERC_LAT],
        ],
      });
      map.addLayer({ id: "night", type: "raster", source: "night", paint: { "raster-fade-duration": 0, "raster-resampling": "linear" } });
      map.addLayer({ id: "places", type: "raster", source: "places", paint: { "raster-opacity": ["interpolate", ["linear"], ["zoom"], 1.5, 0.25, 4, 0.65], "raster-fade-duration": 200 } });
      const space = new Space();
      try {
        map.addLayer(space.back, "bg");
        map.addLayer(space.front);
        spaceRef.current = space;
        loadCities().then((c) => c && map.getStyle() && space.setCities(c));
      } catch (err) {
        console.warn("Emberline globe: drawing without sky and lights", err);
      }
      map.addSource("fires", { type: "geojson", data: { type: "FeatureCollection", features: [] }, buffer: 8, tolerance: 0 });
      const f: ExpressionSpecification = ["get", "f"];
      const F: ExpressionSpecification = ["global-state", "frame"];
      const age: ExpressionSpecification = ["-", F, f];
      const inWindow: ExpressionSpecification = ["all", ["<=", f, F], [">", f, ["-", F, TRAIL]]];
      map.addLayer({
        id: "fire-trail",
        type: "circle",
        source: "fires",
        filter: ["all", ["global-state", "trail"], ["<=", f, ["-", F, TRAIL]]],
        paint: { "circle-radius": sz(0.55), "circle-color": "#8a2a12", "circle-opacity": ["interpolate", ["linear"], ["zoom"], 3, 0, 6, 0.5], "circle-pitch-alignment": "map", "circle-blur": 0.3 },
      });
      map.addLayer({
        id: "fire-glow",
        type: "circle",
        source: "fires",
        filter: inWindow,
        layout: { "circle-sort-key": f },
        paint: {
          "circle-radius": sz(1.9),
          "circle-color": FRP_COLOR,
          "circle-blur": 1,
          "circle-opacity": ["interpolate", ["linear"], ["zoom"], 4.5, 0, 6, ["interpolate", ["linear"], age, 0, 0.55, TRAIL - 1, 0.18]],
          "circle-pitch-alignment": "map",
        },
      });
      map.addLayer({
        id: "fire-core",
        type: "circle",
        source: "fires",
        filter: inWindow,
        layout: { "circle-sort-key": f },
        paint: {
          "circle-radius": sz(0.75),
          "circle-color": FRP_COLOR,
          "circle-opacity": ["interpolate", ["linear"], ["zoom"], 3, 0, 5.5, ["interpolate", ["linear"], age, 0, 1, TRAIL - 1, 0.45]],
          "circle-stroke-color": "rgba(255,240,200,0.9)",
          "circle-stroke-width": ["interpolate", ["linear"], ["zoom"], 2, 0, 5, ["case", ["==", age, 0], 0.8, 0]],
          "circle-pitch-alignment": "map",
        },
      });
      loadLand()
        .then((land) => {
          if (!map.getStyle()) return;
          map.addSource("land", {
            type: "geojson",
            data: { type: "FeatureCollection", features: land.rings.map((r) => ({ type: "Feature", properties: {}, geometry: { type: "Polygon", coordinates: [r] } })) },
          });
          map.addLayer({ id: "land", type: "fill", source: "land", paint: { "fill-color": "#2c3f33" } }, "imagery");
        })
        .catch(() => {});
      setReady(true);
    };
    map.on("error", (e) => {
      if (!/AJAXError|Failed to fetch/.test(String(e.error?.message ?? e.error))) console.error("Emberline globe:", e.error?.message ?? e.error);
    });
    if (map.isStyleLoaded()) setTimeout(onStyle, 0);
    else map.once("style.load", onStyle);

    map.on("mousemove", (e) => {
      if (!map.getLayer("fire-core")) return;
      const hit = map.queryRenderedFeatures([
        [e.point.x - 4, e.point.y - 4],
        [e.point.x + 4, e.point.y + 4],
      ], { layers: ["fire-core", "fire-glow"] });
      map.getCanvas().style.cursor = hit.length ? "pointer" : "";
    });

    // fly out from the incident the user came from
    if (b) setTimeout(() => map.flyTo({ center: [b.meta.center[0], Math.max(-30, Math.min(40, b.meta.center[1]))], zoom: fit.zoom, duration: 2600, essential: true }), 350);

    let raf = 0;
    let last = performance.now();
    let lastPaint = 0;
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches || softwareGl((map.painter as unknown as { context: { gl: WebGL2RenderingContext } }).context.gl);
    const tick = (now: number) => {
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      const sp = spaceRef.current;
      if (sp) {
        // glide between 3 h frames so fires kindle and fade instead of stepping
        const { frame, trail, t } = shown.current;
        const st = sp.state;
        const k = still || Math.abs(frame - st.frame) > 6 ? 1 : 1 - Math.exp(-dt * 7);
        const moving = Math.abs(frame - st.frame) > 0.01 || Math.abs((trail ? 1 : 0) - st.trail) > 0.01 || st.t !== t;
        st.frame += (frame - st.frame) * k;
        st.trail += ((trail ? 1 : 0) - st.trail) * k;
        st.t = t;
        if (!still) st.clock += dt;
        if (moving || (!still && now - lastPaint > 32)) {
          lastPaint = now;
          map.triggerRepaint();
        }
      }
      if (spinRef.current && !map.isMoving() && map.getZoom() < 3.5) {
        const c = map.getCenter();
        map.setCenter([c.lng + dt * 4, c.lat]);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    const ro = new ResizeObserver(() => {
      map.resize();
      map.setPadding(frameGlobe().padding);
    });
    ro.observe(el.current);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      map.remove();
      mapRef.current = null;
    };
  }, []);

  // clicks need the latest data and index
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    const onClick = (e: maplibregl.MapMouseEvent) => {
      const hit = map.queryRenderedFeatures([
        [e.point.x - 5, e.point.y - 5],
        [e.point.x + 5, e.point.y + 5],
      ], { layers: ["fire-core", "fire-glow"] });
      if (!hit.length) {
        setSel(null);
        return;
      }
      const ft = hit.sort((a, b) => (b.properties.f as number) - (a.properties.f as number))[0];
      const [lon, lat] = (ft.geometry as GeoJSON.Point).coordinates;
      const cs = data?.complexes ?? [];
      let best = -1;
      for (let i = 0; i < cs.length; i++) {
        const [w, s, ee, n] = cs[i].bbox;
        if (lon >= w - 0.2 && lon <= ee + 0.2 && lat >= s - 0.2 && lat <= n + 0.2 && (best < 0 || cs[i].area_km2_est > cs[best].area_km2_est)) best = i;
      }
      setSpin(false);
      setSel(best >= 0 ? { kind: "complex", i: best } : { kind: "cell", lon, lat, n: ft.properties.n as number, p: ft.properties.p as number, f: ft.properties.f as number });
    };
    map.on("click", onClick);
    return () => {
      map.off("click", onClick);
    };
  }, [ready, data]);

  // fire data into the map
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready || !data) return;
    (map.getSource("fires") as GeoJSONSource).setData(data.fc);
    spaceRef.current?.setFires(data.fc);
    if (!useStore.getState().bundle) map.jumpTo({ center: [data.focusLon, 8] });
  }, [ready, data]);

  // the instant: frame filter + night side
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready || !data) return;
    map.setGlobalStateProperty("frame", frame);
    const cv = nightRef.current;
    const fr = data.frames[frame];
    if (cv && fr) {
      paintNight(cv, fr.t1);
      (map.getSource("night") as maplibregl.CanvasSource | undefined)?.play();
      (map.getSource("night") as maplibregl.CanvasSource | undefined)?.pause();
    }
  }, [frame, ready, data]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    map.setGlobalStateProperty("trail", trail);
  }, [trail, ready]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready || !map.getLayer("places")) return;
    map.setLayoutProperty("places", "visibility", labels ? "visible" : "none");
  }, [labels, ready]);

  // playback: one 3 h step every 0.22 s (a week in ~14 s)
  useEffect(() => {
    if (!playing || !data) return;
    const id = setInterval(() => {
      setFrame((f) => {
        if (f >= data.frames.length - 1) {
          setPlaying(false);
          return f;
        }
        return f + 1;
      });
    }, 220);
    return () => clearInterval(id);
  }, [playing, data]);

  // the newcomer tour plays the week for you
  useEffect(() => {
    const on = () => {
      setFrame(TRAIL - 1);
      setPlaying(true);
    };
    window.addEventListener("emberline:globe-play", on);
    return () => window.removeEventListener("emberline:globe-play", on);
  }, []);

  // incident pins
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const markers = index.map((i) => {
      const node = document.createElement("button");
      node.className = `gm-pin ${i.live ? "live" : "arch"}`;
      node.setAttribute("aria-label", `${i.name}, ${i.region}`);
      node.title = `${i.name} · ${i.region}`;
      node.innerHTML = i.live ? "<i></i><b></b>" : "<b></b>";
      node.addEventListener("click", (e) => {
        e.stopPropagation();
        setSpin(false);
        setSel({ kind: "incident", id: i.id });
        map.flyTo({ center: i.center, zoom: Math.max(map.getZoom(), 4.2), duration: 1600, essential: true });
      });
      return new maplibregl.Marker({ element: node, opacityWhenCovered: "0" }).setLngLat(i.center).addTo(map);
    });
    return () => markers.forEach((m) => m.remove());
  }, [index]);

  // selection ring
  const selPos = useMemo((): [number, number] | null => {
    if (!sel) return null;
    if (sel.kind === "incident") return index.find((i) => i.id === sel.id)?.center ?? null;
    if (sel.kind === "complex") return data?.complexes[sel.i]?.center ?? null;
    return [sel.lon, sel.lat];
  }, [sel, index, data]);
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !selPos || sel?.kind === "incident") return;
    const node = document.createElement("div");
    node.className = "gm-sel";
    const m = new maplibregl.Marker({ element: node, opacityWhenCovered: "0" }).setLngLat(selPos).addTo(map);
    return () => {
      m.remove();
    };
  }, [selPos, sel]);

  // keys: space plays, arrows step, Escape closes back to the replay
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA") return;
      if (useStore.getState().panel || useStore.getState().welcome) return; // a dialog is open over the globe
      if (e.key === " ") {
        e.preventDefault();
        setPlaying((p) => {
          if (!p && data && frame >= data.frames.length - 1) setFrame(TRAIL - 1);
          return !p;
        });
      } else if (e.key === "ArrowRight" && data) setFrame((f) => Math.min(data.frames.length - 1, f + (e.shiftKey ? TRAIL : 1)));
      else if (e.key === "ArrowLeft" && data) setFrame((f) => Math.max(0, f - (e.shiftKey ? TRAIL : 1)));
      else if (e.key === "Escape") {
        if (sel) setSel(null);
        else if (useStore.getState().bundle) close();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  function close() {
    setFading(true);
    setTimeout(() => useStore.getState().set({ globe: false }), 450);
  }

  async function openIncident(id: string) {
    const item = index.find((i) => i.id === id);
    const map = mapRef.current;
    if (!item || !map || opening) return;
    setSpin(false);
    setPlaying(false);
    setOpening(id);
    const st = useStore.getState();
    const load = st.incidentId === id && st.bundle ? Promise.resolve() : selectIncident(id);
    const fly = new Promise<void>((res) => {
      const done = () => res();
      map.once("moveend", done);
      map.flyTo({ center: item.center, zoom: 9.2, pitch: 45, bearing: -12, duration: 4200, curve: 1.5, essential: true });
      setTimeout(done, 6000);
    });
    await Promise.all([load, fly]);
    if (useStore.getState().error) {
      setOpening(null);
      return;
    }
    close();
  }

  function explore() {
    if (useStore.getState().bundle) close();
    else openIncident(index.find((i) => i.id === "park-2024")?.id ?? index[0]?.id);
  }

  // stats of the 24 h window ending at the frame
  const win = useMemo(() => {
    if (!data) return null;
    const sum = (a: number, b: number) => {
      const r = { pixels: 0, frp: 0, night: 0, regions: new Array(REGIONS.length).fill(0) as number[] };
      for (let k = Math.max(0, a); k <= b; k++) {
        const fr = data.frames[k];
        r.pixels += fr.pixels;
        r.frp += fr.frp;
        r.night += fr.night;
        fr.regions.forEach((v, i) => (r.regions[i] += v));
      }
      return r;
    };
    const cur = sum(frame - TRAIL + 1, frame);
    const prev = frame - TRAIL >= TRAIL - 1 ? sum(frame - 2 * TRAIL + 1, frame - TRAIL) : null;
    return { cur, prev };
  }, [data, frame]);

  const series = useMemo(() => {
    if (!data) return null;
    const v: number[] = [];
    let run = 0;
    data.frames.forEach((fr, k) => {
      run += fr.pixels;
      if (k >= TRAIL) run -= data.frames[k - TRAIL].pixels;
      v.push(k >= TRAIL - 1 ? run : NaN);
    });
    return v;
  }, [data]);

  const live = index.filter((i) => i.live).sort((a, b) => (a.live!.rank ?? 0) - (b.live!.rank ?? 0));
  const archive = index.filter((i) => !i.live);
  const largest = (data?.complexes ?? []).slice(0, 8);
  const fr = data?.frames[frame];
  const days = data ? Math.round((data.frames[data.frames.length - 1].t1 - data.frames[0].t0) / 86400) : 8;

  return (
    <div className={`globe ${fading ? "fading" : ""}`} role="dialog" aria-modal="true" aria-label={t("g_title")}>
      <div className="globe-map" ref={el} />
      <div className="globe-top">
        <div className="brand">
          <svg width="22" height="22" viewBox="0 0 32 32" aria-hidden="true">
            <path d="M3 26 L12 10 L17 18 L21 13 L29 26 Z" fill="#ff922b" />
            <path d="M3 26 L12 10 L15 15 L10 26 Z" fill="#9c2a07" opacity=".55" />
          </svg>
          <span className="name">Emberline</span>
          <span className="tag">{t("g_earth")}</span>
        </div>
        <span className="sp" />
        <TourButton className="g-btn" />
        <button className="g-btn primary" onClick={explore} data-action="globe-close">
          {hasBundle ? <Icon name="x" size={14} /> : <Icon name="flame" size={14} />}
          <span>{hasBundle ? t("g_back") : t("g_explore")}</span>
        </button>
      </div>

      <aside className={`globe-panel ${panelOpen ? "" : "collapsed"}`} aria-label={t("g_title")}>
        <button className="gp-handle" onClick={() => setPanelOpen((o) => !o)} aria-expanded={panelOpen} aria-label={t("g_title")} />
        <h2>{t("g_title")}</h2>
        <p className="gp-sub">{t("g_sub").replace("{d}", String(days))}</p>
        {failed && <p className="gp-note">{t("g_no_data")}</p>}
        {data && win && fr && (
          <>
            <div className="gp-kpis">
              <Kpi label={t("g_pixels24")} value={fmt.num(win.cur.pixels)} delta={win.prev ? win.cur.pixels / Math.max(1, win.prev.pixels) - 1 : null} t={t} />
              <Kpi label={t("g_power24")} value={`${fmt.num(win.cur.frp / 1000, 1)} GW`} delta={win.prev ? win.cur.frp / Math.max(1, win.prev.frp) - 1 : null} t={t} />
              <Kpi label={t("g_night_share")} value={`${Math.round((100 * win.cur.night) / Math.max(1, win.cur.pixels))}%`} hint={t("g_of_pixels")} t={t} />
            </div>
            <p className="gp-count">
              <b>{data.complexesTotal != null ? fmt.num(data.complexesTotal) : `${fmt.num(data.complexes.length)}+`}</b> {t("g_complexes")}
            </p>
            <Series data={data} series={series!} frame={frame} setFrame={(f) => (setPlaying(false), setFrame(f))} fmt={fmt} t={t} />
            <div className="gp-sec">{t("g_by_region")}</div>
            <div className="gp-regions">
              {REGIONS.map((r, i) => ({ r, i, v: win.cur.regions[i] }))
                .sort((a, b) => b.v - a.v)
                .map(({ r, v }) => (
                  <div key={r} className="gp-reg" data-region={r}>
                    <span className="nm">{t(("g_" + r) as TKey)}</span>
                    <span className="bar">
                      <i style={{ width: `${(100 * v) / Math.max(1, Math.max(...win.cur.regions))}%` }} />
                    </span>
                    <span className="v">{Math.round((100 * v) / Math.max(1, win.cur.pixels))}%</span>
                  </div>
                ))}
            </div>
          </>
        )}
        {live.length > 0 && (
          <>
            <div className="gp-sec">{t("g_burning")}</div>
            <div className="gp-list">
              {live.map((i) => (
                <button key={i.id} className={`gp-item ${sel?.kind === "incident" && sel.id === i.id ? "on" : ""}`} onClick={() => pickIncident(i)}>
                  <span className="dot live" />
                  <span className="nm">
                    {i.name}
                    <small>{i.region}</small>
                  </span>
                  <span className="v">{fmt.num(i.live!.active_24h)}</span>
                </button>
              ))}
            </div>
          </>
        )}
        {largest.length > 0 && (
          <>
            <div className="gp-sec">{t("g_largest")}</div>
            <div className="gp-list">
              {largest.map((c, k) => (
                <button key={k} className={`gp-item ${sel?.kind === "complex" && sel.i === k ? "on" : ""}`} onClick={() => pickComplex(k)} data-complex={k}>
                  <span className="rank">{k + 1}</span>
                  <span className="nm">
                    {complexName(c)}
                    <small>{c.place ? c.place.country : ""}</small>
                  </span>
                  <span className="v">{fmt.num(c.area_km2_est)} km²</span>
                </button>
              ))}
            </div>
          </>
        )}
        <div className="gp-sec">{t("g_archive")}</div>
        <div className="gp-chips">
          {archive.map((i) => (
            <button key={i.id} className={`gp-chip ${sel?.kind === "incident" && sel.id === i.id ? "on" : ""}`} onClick={() => pickIncident(i)}>
              {i.name.replace(/ Fire$| Wildfire$/, "")} <small>{i.start.slice(0, 4)}</small>
            </button>
          ))}
        </div>
        <button className="g-btn wide" onClick={() => useStore.getState().set({ panel: "fires" })} data-action="globe-compare">
          <Icon name="trend" size={13} /> {t("g_compare")}
        </button>
        <p className="gp-foot">{t("g_footnote")}</p>
      </aside>

      {sel && <SelCard sel={sel} data={data} index={index} fmt={fmt} lang={lang} t={t} onOpen={openIncident} onClose={() => setSel(null)} onZoom={zoomTo} opening={opening} />}

      {data && fr && (
        <div className="globe-player">
          <button
            className="g-round"
            onClick={() => {
              if (!playing && frame >= data.frames.length - 1) setFrame(TRAIL - 1);
              setPlaying((p) => !p);
            }}
            aria-label={playing ? t("pause") : t("play")}
            data-action="globe-play"
          >
            <Icon name={playing ? "pause" : "play"} size={15} />
          </button>
          <div className="gpl-mid">
            <div className="gpl-when">
              {t("g_window")} <b>{fmt.dateTime(fr.t1)} UTC</b>
            </div>
            <input type="range" min={0} max={data.frames.length - 1} value={frame} onChange={(e) => (setPlaying(false), setFrame(Number(e.target.value)))} aria-label={t("g_window")} />
          </div>
          <div className="gpl-tog">
            <label>
              <input type="checkbox" checked={trail} onChange={(e) => setTrail(e.target.checked)} /> {t("g_trail")}
            </label>
            <label>
              <input type="checkbox" checked={labels} onChange={(e) => setLabels(e.target.checked)} /> {t("g_labels")}
            </label>
            <label>
              <input type="checkbox" checked={spin} onChange={(e) => setSpin(e.target.checked)} /> {t("g_spin")}
            </label>
          </div>
          <div className="gpl-legend" aria-hidden="true">
            <span>{t("g_legend_frp")}</span>
            <span className="ramp" style={{ background: `linear-gradient(90deg, ${FRP_LEGEND.join(",")})` }} />
            <span className="old" /> {t("g_legend_old")}
            <span className="city" /> {t("g_legend_city")}
          </div>
        </div>
      )}

      {opening && (
        <div className="globe-opening" aria-live="polite">
          {t("g_opening")} {index.find((i) => i.id === opening)?.name}… {loading != null ? `${Math.round(loading * 100)}%` : ""}
        </div>
      )}
      <div className="globe-credit">VIIRS 375 m active fire · NOAA EFIRE (S-NPP, NOAA-20, NOAA-21){data ? ` · ${t("g_updated")} ${fmt.dateTime(data.updated)} UTC` : ""}</div>
    </div>
  );

  function pickIncident(i: IncidentIndexItem) {
    setSpin(false);
    setSel({ kind: "incident", id: i.id });
    mapRef.current?.flyTo({ center: i.center, zoom: 4.6, pitch: 0, duration: 1800, essential: true });
  }

  function pickComplex(k: number) {
    setSpin(false);
    setSel({ kind: "complex", i: k });
    const c = data?.complexes[k];
    if (c) zoomTo(c.bbox, 5.2);
  }

  function zoomTo(bbox: [number, number, number, number], maxZoom = 8) {
    mapRef.current?.fitBounds(
      [
        [bbox[0], bbox[1]],
        [bbox[2], bbox[3]],
      ],
      { padding: { top: 40, bottom: 40, left: 30, right: innerWidth > 900 ? 340 : 30 }, maxZoom, duration: 1800, essential: true },
    );
  }
}

function Kpi({ label, value, delta, hint, t }: { label: string; value: string; delta?: number | null; hint?: string; t: (k: TKey) => string }) {
  return (
    <div className="gp-kpi">
      <div className="lbl">{label}</div>
      <div className="val">{value}</div>
      <div className="hint">
        {delta != null && Number.isFinite(delta) && (
          <span className={Math.abs(delta) < 0.005 ? "" : delta > 0 ? "up" : "down"} title={t("g_vs_prev")}>
            {Math.abs(delta) < 0.005 ? "±" : delta > 0 ? "▲ " : "▼ "}{Math.abs(Math.round(delta * 100))}%
          </span>
        )}{" "}
        {hint}
      </div>
    </div>
  );
}

function Series({ data, series, frame, setFrame, fmt, t }: { data: GlobeData; series: number[]; frame: number; setFrame: (f: number) => void; fmt: Fmt; t: (k: TKey) => string }) {
  const W = 300;
  const H = 64;
  const n = series.length;
  const max = Math.max(1, ...series.filter(Number.isFinite));
  const x = (k: number) => (k / Math.max(1, n - 1)) * W;
  const y = (v: number) => H - 4 - (v / max) * (H - 12);
  let d = "";
  series.forEach((v, k) => {
    if (!Number.isFinite(v)) return;
    d += `${d ? "L" : "M"}${x(k).toFixed(1)},${y(v).toFixed(1)}`;
  });
  const first = series.findIndex(Number.isFinite);
  const area = d ? `${d}L${x(n - 1)},${H}L${x(first)},${H}Z` : "";
  const ticks: number[] = [];
  data.frames.forEach((fr, k) => {
    if (k > 0 && Math.floor(fr.t1 / 86400) !== Math.floor(data.frames[k - 1].t1 / 86400)) ticks.push(k);
  });
  const onPick = (e: React.MouseEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const k = Math.round(((e.clientX - r.left) / r.width) * (n - 1));
    setFrame(Math.max(first, Math.min(n - 1, k)));
  };
  return (
    <div className="gp-series">
      <div className="gp-sec">
        {t("g_series")} <span className="max">{fmt.num(max)}</span>
      </div>
      <svg viewBox={`0 0 ${W} ${H + 12}`} preserveAspectRatio="none" onClick={onPick} role="img" aria-label={t("g_series")}>
        {ticks.map((k) => (
          <g key={k}>
            <line x1={x(k)} x2={x(k)} y1={0} y2={H} className="tick" />
            {x(k) < W - 34 && (
              <text x={x(k) + 2} y={H + 10} className="tl">
                {fmt.dayShort(data.frames[k].t1)}
              </text>
            )}
          </g>
        ))}
        <path d={area} className="area" />
        <path d={d} className="line" />
        {Number.isFinite(series[frame]) && <circle cx={x(frame)} cy={y(series[frame])} r={3.2} className="cur" />}
        <line x1={x(frame)} x2={x(frame)} y1={0} y2={H} className="cursor" />
      </svg>
    </div>
  );
}

function SelCard({
  sel,
  data,
  index,
  fmt,
  lang,
  t,
  onOpen,
  onClose,
  onZoom,
  opening,
}: {
  sel: Sel;
  data: GlobeData | null;
  index: IncidentIndexItem[];
  fmt: Fmt;
  lang: Lang;
  t: (k: TKey) => string;
  onOpen: (id: string) => void;
  onClose: () => void;
  onZoom: (bbox: [number, number, number, number], maxZoom?: number) => void;
  opening: string | null;
}) {
  const now = Date.now() / 1000;
  let body: React.ReactNode = null;
  if (sel.kind === "incident") {
    const i = index.find((x) => x.id === sel.id);
    if (!i) return null;
    const t0 = Date.parse(i.start) / 1000;
    const t1 = Date.parse(i.end) / 1000;
    body = (
      <>
        {i.thumb && <img className="gs-thumb" src={`data/${i.thumb}`} alt="" />}
        <div className="gs-h">
          {i.live && <span className="live-tag">{t("g_live_tag")}</span>}
          <b>{i.name}</b>
        </div>
        <div className="gs-sub">{i.region}</div>
        <div className="gs-stats">
          <div>
            <span>{t("g_footprint")}</span>
            <b>{fmt.area(i.area_ha)}</b>
          </div>
          <div>
            <span>VIIRS</span>
            <b>
              {fmt.num(i.detections)} {t("g_detections")}
            </b>
          </div>
          <div>
            <span>{t("g_first")}</span>
            <b>{fmt.date(t0)}</b>
          </div>
          <div>
            <span>{i.live ? t("g_last") : "→"}</span>
            <b>{i.live ? rel(lang, now - t1) : fmt.date(t1)}</b>
          </div>
        </div>
        <button className="g-btn primary wide" onClick={() => onOpen(i.id)} disabled={!!opening} data-action="globe-open">
          <Icon name="play" size={13} /> {t("g_open")}
        </button>
      </>
    );
  } else if (sel.kind === "complex") {
    const c = data?.complexes[sel.i];
    if (!c) return null;
    const replay = replayFor(c, index);
    body = (
      <>
        <div className="gs-h">
          <b>
            {t("g_complex_near")} {complexName(c)}
          </b>
        </div>
        <div className="gs-sub">
          {c.place ? `${[c.place.adm1, c.place.country].filter(Boolean).join(", ")} · ${fmt.num(c.place.km)} km ${t("g_from")} ${c.place.name}` : ""}
        </div>
        <div className="gs-stats">
          <div>
            <span>{t("g_footprint")}</span>
            <b>≈ {fmt.num(c.area_km2_est)} km²</b>
          </div>
          <div>
            <span>{t("g_pixels_week")}</span>
            <b>{fmt.num(c.pixels)}</b>
          </div>
          <div>
            <span>{t("g_last24")}</span>
            <b>
              {fmt.num(c.recent_24h)} {t("g_pixels")}
            </b>
          </div>
          <div>
            <span>{t("g_peak_frp")}</span>
            <b>{fmt.num(c.frp_max)} MW</b>
          </div>
          <div>
            <span>{t("g_first")}</span>
            <b>{fmt.dateTime(c.first)}</b>
          </div>
          <div>
            <span>{t("g_last")}</span>
            <b>{rel(lang, now - c.last)}</b>
          </div>
        </div>
        <div className="gs-actions">
          {replay ? (
            <button className="g-btn primary" onClick={() => onOpen(replay.id)} disabled={!!opening} data-action="globe-open">
              <Icon name="play" size={13} /> {t("g_open")}
            </button>
          ) : null}
          <button className="g-btn" onClick={() => onZoom(c.bbox, 6.5)}>
            <Icon name="target" size={13} /> {t("g_zoom")}
          </button>
          <a className="g-btn" href={`https://firms.modaps.eosdis.nasa.gov/map/#d:24hrs;@${c.center[0].toFixed(3)},${c.center[1].toFixed(3)},9.0z`} target="_blank" rel="noreferrer">
            NASA FIRMS ↗
          </a>
        </div>
        {!replay && <p className="gs-note">{t("g_no_replay")}</p>}
      </>
    );
  } else {
    const fr = data?.frames[sel.f];
    body = (
      <>
        <div className="gs-h">
          <b>
            {t("g_cell")} · {sel.lat.toFixed(2)}°, {sel.lon.toFixed(2)}°
          </b>
        </div>
        <div className="gs-stats">
          <div>
            <span>VIIRS</span>
            <b>
              {fmt.num(sel.n)} {t("g_pixels")}
            </b>
          </div>
          <div>
            <span>FRP</span>
            <b>{fmt.num(sel.p)} MW</b>
          </div>
          {fr && (
            <div style={{ gridColumn: "span 2" }}>
              <span>UTC</span>
              <b>
                {fmt.dateTime(fr.t0)} – {fmt.time(fr.t1)}
              </b>
            </div>
          )}
        </div>
        <div className="gs-actions">
          <button className="g-btn" onClick={() => onZoom([sel.lon - 0.6, sel.lat - 0.6, sel.lon + 0.6, sel.lat + 0.6], 7.5)}>
            <Icon name="target" size={13} /> {t("g_zoom")}
          </button>
          <a className="g-btn" href={`https://firms.modaps.eosdis.nasa.gov/map/#d:24hrs;@${sel.lon.toFixed(3)},${sel.lat.toFixed(3)},9.0z`} target="_blank" rel="noreferrer">
            NASA FIRMS ↗
          </a>
        </div>
      </>
    );
  }
  return (
    <div className="globe-sel" data-sel={sel.kind}>
      <button className="gs-x" onClick={onClose} aria-label="Close">
        <Icon name="x" size={14} />
      </button>
      {body}
    </div>
  );
}
