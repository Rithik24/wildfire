import { useEffect, useRef, useState } from "react";
import maplibregl, { type GeoJSONSource, type StyleSpecification } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { useStore, type FxLevel, type LayerId } from "../store";
import { FireCanvas } from "./fireCanvas";
import { Scene3D, type ObjKind, type SceneFrame, type ScreenLabel } from "./scene3d";
import { foldAttribution } from "../lib/attribution";
import { softwareGl } from "../lib/gl";
import { frameFire } from "./framing";
import { FxContext } from "./fx/context";
import { FireGround } from "./fx/ground";
import { activeHotspots, areaAt, cellAt, detectionRange, FRONT_WINDOW_S, frontGeometry, gridToLngLat, plumeAt, smokeSources, windToward } from "../data/analytics";
import type { LngLat } from "../lib/geo";
import { phrase } from "../phrases";
import { GridCanvas, hexRgb, ROS_STOPS } from "./overlays";
import { spreadModel, type FrontSpeed } from "../model/client";
import { daylight, sunPosition } from "../lib/sun";
import { opsAt, type OpsFrame } from "../sim/ops";
import { getSims } from "../sim/registry";
import { VisualFleet } from "../sim/visual";
import type { DroneState } from "../sim/drones";
import { MapHud } from "../ui/MapHud";

const IMAGERY = "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}";
const PLACES = "https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}";
const DEM = "https://elevation-tiles-prod.s3.amazonaws.com/terrarium/{z}/{x}/{y}.png";

function baseStyle(): StyleSpecification {
  return {
    version: 8,
    sources: {
      imagery: { type: "raster", tiles: [IMAGERY], tileSize: 256, maxzoom: 18, attribution: "Imagery © Esri, Maxar, Earthstar Geographics" },
      places: { type: "raster", tiles: [PLACES], tileSize: 256, maxzoom: 18 },
      dem: { type: "raster-dem", tiles: [DEM], tileSize: 256, maxzoom: 14, encoding: "terrarium", attribution: "Terrain: AWS Terrain Tiles (Mapzen)" },
      hill: { type: "raster-dem", tiles: [DEM], tileSize: 256, maxzoom: 14, encoding: "terrarium" },
    },
    layers: [
      { id: "bg", type: "background", paint: { "background-color": "#2a2620" } },
      { id: "imagery", type: "raster", source: "imagery", paint: { "raster-fade-duration": 150 } },
    ],
    sky: {
      "sky-color": "#b8d3ea",
      "horizon-color": "#f3e6d3",
      "fog-color": "#efe4d4",
      "sky-horizon-blend": 0.6,
      "horizon-fog-blend": 0.7,
      "fog-ground-blend": 0.25,
      "atmosphere-blend": ["interpolate", ["linear"], ["zoom"], 0, 1, 10, 1, 12, 0],
    },
  };
}

const RASTER_LAYERS: LayerId[] = ["imagery", "s2pre", "s2post"];

/** Three-stop blend: night, golden hour, day. */
function skyColor(nightC: number[], goldC: number[], dayC: number[], day: number, gold: number) {
  const base = nightC.map((v, i) => v + (dayC[i] - v) * day);
  return `rgb(${base.map((v, i) => Math.round(v + (goldC[i] - v) * gold)).join(",")})`;
}

const REDUCED = matchMedia("(prefers-reduced-motion: reduce)");

function emptyFC(): GeoJSON.FeatureCollection {
  return { type: "FeatureCollection", features: [] };
}

/** Draw a satellite scene with soft edges, so it melts into the basemap instead of ending in a hard line. */
function drawFeathered(canvas: HTMLCanvasElement, img: HTMLImageElement) {
  const W = (canvas.width = img.naturalWidth);
  const H = (canvas.height = img.naturalHeight);
  const g = canvas.getContext("2d")!;
  g.drawImage(img, 0, 0);
  const f = Math.min(W, H) * 0.06;
  g.globalCompositeOperation = "destination-in";
  for (const [x1, y1, len] of [
    [W, 0, W],
    [0, H, H],
  ]) {
    const grad = g.createLinearGradient(0, 0, x1, y1);
    for (let k = 0; k <= 6; k++) {
      const u = k / 6;
      const a = `rgba(0,0,0,${u * u * (3 - 2 * u)})`;
      grad.addColorStop((u * f) / len, a);
      grad.addColorStop(1 - (u * f) / len, a);
    }
    g.fillStyle = grad;
    g.fillRect(0, 0, W, H);
  }
}

export function MapView() {
  const el = useRef<HTMLDivElement>(null);
  const labelsEl = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const [map, setMap] = useState<maplibregl.Map | null>(null);
  const bundle = useStore((s) => s.bundle);

  useEffect(() => {
    if (!el.current || !bundle) return;
    const b = bundle;
    const st = useStore.getState();
    const [w, s, e, n] = b.meta.bbox;
    const map = new maplibregl.Map({
      container: el.current,
      style: baseStyle(),
      bounds: [w, s, e, n],
      fitBoundsOptions: { padding: 40 },
      pitch: st.view3d ? 52 : 0,
      bearing: -12,
      maxPitch: 82,
      attributionControl: { compact: true },
      canvasContextAttributes: { antialias: true, preserveDrawingBuffer: false },
    });
    mapRef.current = map;
    setMap(map);
    (window as unknown as { __map: maplibregl.Map }).__map = map;
    map.addControl(new maplibregl.ScaleControl({ unit: st.units === "imperial" ? "imperial" : "metric" }), "bottom-right");

    const fire = new FireCanvas(b.arrival);
    const fcCanvas = new GridCanvas(b.arrival.width, b.arrival.height);
    const lcCanvas = b.landcover ? new GridCanvas(b.arrival.width, b.arrival.height) : null;
    let lastFcKey = "";
    const fx = new FxContext(b.meta.center);
    const ground = new FireGround(fx, b);
    const scene = new Scene3D(fx, b, ground);
    (window as unknown as { __scene: Scene3D }).__scene = scene;
    const { drones, ops } = getSims(b);
    const fleet = new VisualFleet(b, drones, ops);
    let disposed = false;
    spreadModel(b).dem.then((d) => {
      if (disposed) return;
      scene.setDem(d);
      frame(true);
    });
    const labelNodes = new Map<string, HTMLDivElement>();
    let lastPaintKey = "";
    let lastDetKey = -1;
    let lastOpsKey = -1;
    let lastPerimKey = -1;
    let raf = 0;
    let ready = false;
    let readyAt = 0;
    let lastT = NaN;
    let lastGeoWall = 0; // wall-clock throttle for GeoJSON uploads during playback
    let lastNightKey = -1;

    // "style.load" (not "load"): "load" waits for basemap tiles, and must not block the fire
    // layers when a third-party tile server is slow or blocked.
    const onStyle = () => {
      if (ready) return;
      try {
        setupLayers();
      } catch (err) {
        console.error("Emberline: layer setup failed", err);
      }
    };
    if (map.isStyleLoaded()) setTimeout(onStyle, 0);
    else map.once("style.load", onStyle);

    function setupLayers() {
      const im = b.meta.imagery;
      const gridCorners = b.meta.grid.corners as [[number, number], [number, number], [number, number], [number, number]];
      if (im) {
        const c = im.corners as [[number, number], [number, number], [number, number], [number, number]];
        for (const [id, file] of [["s2pre", "s2_pre.jpg"], ["s2post", "s2_post.jpg"]] as const) {
          const canvas = document.createElement("canvas");
          canvas.width = canvas.height = 2;
          map.addSource(id, { type: "canvas", canvas, coordinates: c, animate: false });
          const img = new Image();
          img.onload = () => {
            if (disposed) return;
            drawFeathered(canvas, img);
            const src = map.getSource(id) as maplibregl.CanvasSource | undefined;
            src?.play();
            src?.prepare();
            src?.pause();
            map.triggerRepaint();
          };
          img.src = b.base + file + b.version;
        }
        map.addLayer({ id: "s2pre", type: "raster", source: "s2pre", paint: { "raster-fade-duration": 0 } });
        map.addLayer({ id: "s2post", type: "raster", source: "s2post", paint: { "raster-fade-duration": 0 } });
      }
      map.addLayer({
        id: "hillshade",
        type: "hillshade",
        source: "hill",
        paint: { "hillshade-exaggeration": 0.35, "hillshade-shadow-color": "#2b1d10", "hillshade-highlight-color": "#fff8ec", "hillshade-accent-color": "#5c4630" },
      });
      if (lcCanvas && b.landcover && b.meta.landcover) {
        lcCanvas.paintClasses(b.landcover, new Map(b.meta.landcover.classes.map((c) => [c.code, hexRgb(c.color)])));
        map.addSource("landcover", { type: "canvas", canvas: lcCanvas.canvas, coordinates: gridCorners, animate: false });
        map.addLayer({ id: "landcover", type: "raster", source: "landcover", paint: { "raster-resampling": "nearest", "raster-fade-duration": 0 } });
      }
      // the fire: a shader fitted to the terrain, or a plain draped image with simple graphics
      map.addSource("fire-raster", { type: "canvas", canvas: fire.canvas, coordinates: gridCorners, animate: false });
      map.addLayer({ id: "fire-raster", type: "raster", source: "fire-raster", paint: { "raster-resampling": "linear", "raster-fade-duration": 0 }, layout: { visibility: "none" } });
      map.addLayer(ground);
      map.addSource("forecast", { type: "canvas", canvas: fcCanvas.canvas, coordinates: gridCorners, animate: false });
      map.addLayer({ id: "forecast", type: "raster", source: "forecast", paint: { "raster-resampling": "nearest", "raster-fade-duration": 0 } });

      map.addSource("perimeters", { type: "geojson", data: emptyFC() });
      map.addLayer({
        id: "perimeters",
        type: "line",
        source: "perimeters",
        paint: {
          "line-color": ["interpolate", ["linear"], ["get", "k"], 0, "#ffe066", 0.5, "#f76707", 1, "#c92a2a"],
          "line-width": ["case", ["get", "latest"], 2.4, 1.1],
          "line-opacity": 0.9,
        },
      });
      map.addSource("containment", { type: "geojson", data: emptyFC() });
      map.addLayer({ id: "containment-casing", type: "line", source: "containment", paint: { "line-color": "#ffffff", "line-width": 6, "line-opacity": 0.85 }, layout: { "line-cap": "round", "line-join": "round" } });
      map.addLayer({ id: "containment", type: "line", source: "containment", paint: { "line-color": "#212529", "line-width": 3, "line-dasharray": [2, 1] }, layout: { "line-cap": "round", "line-join": "round" } });
      map.addSource("drops", { type: "geojson", data: emptyFC() });
      map.addLayer({
        id: "drops",
        type: "line",
        source: "drops",
        paint: {
          "line-color": ["case", ["==", ["get", "agent"], "retardant"], "#b3263c", "#a5d8ff"],
          "line-width": ["interpolate", ["exponential", 2], ["zoom"], 8, 1.6, 10, 2.8, 12, 6, 15, 34],
          "line-opacity": ["*", ["case", ["==", ["get", "agent"], "retardant"], 0.78, 0.6], ["get", "fade"]],
          "line-blur": ["interpolate", ["exponential", 2], ["zoom"], 9, 0.6, 12, 2.2, 15, 11],
        },
        layout: { "line-cap": "round" },
      });
      // draped layers stay together, below the circles: every switch costs another terrain pass
      map.addSource("ros", { type: "geojson", data: emptyFC() });
      const rosWidth = (extra: number) => ["interpolate", ["linear"], ["zoom"], 8, 1.6 + extra, 12, 3.2 + extra, 15, 5 + extra] as unknown as number;
      map.addLayer({
        id: "ros-casing",
        type: "line",
        source: "ros",
        paint: { "line-color": "rgba(20,12,8,0.75)", "line-width": rosWidth(2.2) },
        layout: { "line-cap": "round", "line-join": "round" },
      });
      map.addLayer({
        id: "ros",
        type: "line",
        source: "ros",
        paint: {
          "line-color": ["interpolate", ["linear"], ["get", "speed"], ...ROS_STOPS.flat()] as unknown as string,
          "line-width": rosWidth(0),
        },
        layout: { "line-cap": "round", "line-join": "round" },
      });
      map.addLayer({ id: "places", type: "raster", source: "places", paint: { "raster-opacity": 0.9 } });
      map.addSource("detections", { type: "geojson", data: emptyFC() });
      const age: ["get", string] = ["get", "age"];
      // the pixel's true size on the ground, once zoomed in far enough to read it
      map.addLayer({
        id: "detections-foot",
        type: "circle",
        source: "detections",
        minzoom: 13,
        paint: {
          "circle-radius": ["interpolate", ["exponential", 2], ["zoom"], 11, 3.4, 16, 108],
          "circle-color": "#ffb35c",
          "circle-opacity": 0,
          "circle-stroke-color": "#ffd8a8",
          "circle-stroke-width": 1,
          "circle-stroke-opacity": ["interpolate", ["linear"], age, 0, 0.4, 0.5, 0.1, 1, 0.02],
          "circle-pitch-alignment": "map",
        },
      });
      map.addLayer({
        id: "detections",
        type: "circle",
        source: "detections",
        paint: {
          "circle-radius": ["interpolate", ["exponential", 1.5], ["zoom"], 6, 0.7, 9, ["*", 1.25, ["-", 1.15, ["*", 0.5, age]]], 12, ["*", 2.6, ["-", 1.15, ["*", 0.5, age]]], 16, ["*", 9, ["-", 1.15, ["*", 0.5, age]]]],
          "circle-color": ["interpolate", ["linear"], age, 0, "#fffdf2", 0.12, "#ffe28a", 0.35, "#ff9f43", 0.65, "#e0521c", 1, "#8c2f1b"],
          "circle-blur": 0.35,
          "circle-opacity": ["interpolate", ["linear"], age, 0, 1, 0.5, 0.6, 1, 0.12],
          "circle-pitch-alignment": "map",
        },
      });
      map.addLayer(scene);
      scene.onLabels = applyLabels;
      ready = true;
      readyAt = performance.now();
      foldAttribution(map);
      applyView();
      applyLayers();
      arrive();
      setFront(useStore.getState().front);
      frame(true);
    }

    // Greedy label placement: selected first, then labels of the current mode; overlapping ones hide.
    const widths = new Map<string, number>();
    function applyLabels(list: ScreenLabel[]) {
      const host = labelsEl.current;
      if (!host) return;
      const seen = new Set<string>();
      const cand: { l: ScreenLabel; node: HTMLDivElement; prio: number }[] = [];
      for (const l of list) {
        const node = labelNodes.get(l.id);
        if (!node) continue;
        seen.add(l.id);
        const cls = node.className;
        if (!l.visible || cls.includes(" dim")) {
          node.style.display = "none";
          continue;
        }
        const prio = cls.includes(" sel") ? 3 : cls.includes("hot") ? 1 : cls.includes("ground") ? 0.5 : 2;
        cand.push({ l, node, prio });
      }
      cand.sort((a, z) => z.prio - a.prio);
      const placed: [number, number, number, number][] = [];
      for (const { l, node } of cand) {
        let w = widths.get(l.id);
        if (w === undefined) {
          node.style.display = "";
          w = node.offsetWidth || 80;
          widths.set(l.id, w);
        }
        const box: [number, number, number, number] = [l.x - 6, l.y - 26, l.x + w, l.y - 6];
        const hit = placed.some((p) => box[0] < p[2] && box[2] > p[0] && box[1] < p[3] && box[3] > p[1]);
        if (hit) {
          node.style.display = "none";
          continue;
        }
        placed.push(box);
        node.style.display = "";
        node.style.transform = `translate(${l.x.toFixed(1)}px, ${l.y.toFixed(1)}px)`;
      }
      for (const [id, node] of labelNodes) if (!seen.has(id)) node.style.display = "none";
    }

    function ensureLabel(id: string, text: string, sub: string | undefined, cls: string, onClick?: () => void) {
      const host = labelsEl.current;
      if (!host) return;
      let node = labelNodes.get(id);
      if (!node) {
        node = document.createElement("div");
        node.className = "map-label";
        node.innerHTML = `<span class="ml-pin"></span><span class="ml-body"><b></b><i></i></span>`;
        host.appendChild(node);
        labelNodes.set(id, node);
        if (onClick) {
          node.addEventListener("click", (ev) => {
            ev.stopPropagation();
            onClick();
          });
        }
      }
      const full = `map-label ${cls}`;
      if (node.className !== full) node.className = full;
      const bEl = node.querySelector("b")!;
      const iEl = node.querySelector("i")!;
      if (bEl.textContent !== text) bEl.textContent = text;
      const s2 = sub ?? "";
      if (iEl.textContent !== s2) iEl.textContent = s2;
      if (bEl.textContent !== text || node.dataset.sub !== s2) widths.delete(id);
      node.dataset.sub = s2;
    }

    function applyView() {
      if (!ready) return;
      const s2 = useStore.getState();
      if (s2.view3d && s2.layers.terrain.on) {
        map.setTerrain({ source: "dem", exaggeration: s2.exaggeration });
      } else {
        map.setTerrain(null);
      }
      scene.invalidateElevation();
    }

    /** The fire at the time on the clock, filling the map; the whole area before anything has burned. */
    function fireShot(pitch: number, bearing?: number): { center: maplibregl.LngLatLike; zoom: number; pitch: number; bearing: number } {
      const box = map.getContainer();
      const shot = frameFire(b, useStore.getState().time, box.clientWidth, box.clientHeight, pitch, bearing);
      if (shot) return shot;
      const fit = map.cameraForBounds(b.meta.bbox, { padding: 40 });
      return { center: fit?.center ?? b.meta.center, zoom: fit?.zoom ?? 9, pitch, bearing: bearing ?? (pitch ? -14 : 0) };
    }

    /** Settle onto the fire from higher up, then drift around it (a shared link brings its own camera). */
    function arrive() {
      if (new URLSearchParams(location.search).has("cam")) return;
      const rest = fireShot(useStore.getState().view3d ? 58 : 0);
      if (still || rest.pitch === 0) return void map.jumpTo(rest);
      const shot = fireShot(rest.pitch, rest.bearing - 13);
      map.jumpTo({ center: shot.center, zoom: shot.zoom - 1.7, pitch: 20, bearing: shot.bearing - 40 });
      map.easeTo({ ...shot, duration: 4200, easing: (x) => 1 - Math.pow(1 - x, 3) });
      map.once("moveend", () => {
        // only if nobody took the camera on the way in; any drag, scroll or flight ends the drift
        if (Math.abs(map.getZoom() - shot.zoom) > 0.01 || Math.abs(map.getBearing() - shot.bearing) > 0.1 || still) return;
        map.easeTo({ ...fireShot(shot.pitch, shot.bearing + 26), duration: 24000, easing: (x) => 0.5 - 0.5 * Math.cos(Math.PI * x) });
      });
    }

    function applyLayers() {
      if (!ready) return;
      const L = useStore.getState().layers;
      const cmp = useStore.getState().compare;
      const vis = (id: string, on: boolean) => {
        if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", on ? "visible" : "none");
      };
      vis("imagery", L.imagery.on);
      if (map.getLayer("imagery")) map.setPaintProperty("imagery", "raster-opacity", L.imagery.opacity);
      if (cmp != null) {
        vis("s2pre", true);
        vis("s2post", true);
        map.setPaintProperty("s2pre", "raster-opacity", 1);
        map.setPaintProperty("s2post", "raster-opacity", cmp);
      } else {
        for (const id of ["s2pre", "s2post"] as const) {
          vis(id, L[id].on);
          if (map.getLayer(id)) map.setPaintProperty(id, "raster-opacity", L[id].opacity);
        }
      }
      vis("hillshade", L.terrain.on);
      vis("perimeters", L.perimeters.on);
      if (map.getLayer("perimeters")) map.setPaintProperty("perimeters", "line-opacity", L.perimeters.opacity);
      vis("detections", L.detections.on);
      vis("detections-foot", L.detections.on);
      if (map.getLayer("detections")) {
        const k = L.detections.opacity;
        map.setPaintProperty("detections", "circle-opacity", ["interpolate", ["linear"], ["get", "age"], 0, k, 0.5, 0.6 * k, 1, 0.12 * k]);
        map.setPaintProperty("detections-foot", "circle-stroke-opacity", ["interpolate", ["linear"], ["get", "age"], 0, 0.4 * k, 0.5, 0.1 * k, 1, 0.02 * k]);
      }
      const simple = useStore.getState().fxLevel === "simple";
      vis("fire", !simple);
      vis("fire-raster", simple);
      const opsOn = L.ops.on;
      for (const id of ["containment", "containment-casing", "drops"]) vis(id, opsOn);
      vis("places", L.labels.on);
      vis("landcover", L.landcover.on);
      if (map.getLayer("landcover")) map.setPaintProperty("landcover", "raster-opacity", L.landcover.opacity);
      vis("forecast", L.forecast.on);
      if (map.getLayer("forecast")) map.setPaintProperty("forecast", "raster-opacity", L.forecast.opacity);
      vis("ros", L.ros.on);
      vis("ros-casing", L.ros.on);
      if (map.getLayer("ros")) {
        map.setPaintProperty("ros", "line-opacity", L.ros.opacity);
        map.setPaintProperty("ros-casing", "line-opacity", L.ros.opacity);
      }
      lastPaintKey = "";
      lastFcKey = "";
      lastDetKey = -1;
      lastOpsKey = -1;
      lastPerimKey = -1;
      frame(true);
    }

    /* ---- effect level ---- */
    let clock = 0;
    let still = REDUCED.matches; // no motion of its own: repaint only when something changes
    let slowMs = 0;
    let ema = 16;
    let refused = false;
    const gl = (map.painter as unknown as { context: { gl: WebGL2RenderingContext } }).context.gl;
    const software = softwareGl(gl);
    const coarse = matchMedia("(pointer: coarse)").matches;
    function applyFx() {
      const want = useStore.getState().fx;
      const level: FxLevel = refused ? "simple" : want !== "auto" ? want : software ? "low" : coarse ? "medium" : "high";
      still = REDUCED.matches || level === "simple" || (software && want === "auto");
      slowMs = 0;
      if (useStore.getState().fxLevel !== level) useStore.getState().set({ fxLevel: level });
      setLevel(level);
    }
    /** Fewer pixels is the strongest lever on a slow GPU. */
    function setLevel(level: FxLevel) {
      scene.level = level;
      const cap = level === "high" ? 2 : level === "medium" ? 1.5 : 1;
      const pr = Math.min(window.devicePixelRatio || 1, software ? 2 : cap);
      if (Math.abs(map.getPixelRatio() - pr) > 0.01) map.setPixelRatio(pr);
    }
    applyFx();
    fx.onFail = () => {
      if (refused) return;
      refused = true;
      setTimeout(applyFx, 0); // not in the middle of a frame
    };

    /** Step the quality down when frames keep arriving late. */
    function govern(dt: number) {
      if (useStore.getState().fx !== "auto" || dt > 2500 || performance.now() - readyAt < 4000) return; // a pause or the first load, not a slow map
      ema += (Math.min(dt, 400) - ema) * 0.06;
      slowMs = ema > 36 ? slowMs + dt : 0;
      if (slowMs < 2600) return;
      slowMs = 0;
      ema = 16;
      const cur = useStore.getState().fxLevel;
      if (cur === "high" || cur === "medium") {
        const next = cur === "high" ? "medium" : "low";
        setLevel(next);
        useStore.getState().set({ fxLevel: next });
      } else still = true;
    }

    /* ---- everything that depends on the instant ---- */
    interface Base {
      t: number;
      drones: DroneState[];
      ops: OpsFrame;
      beacons: SceneFrame["beacons"];
      smoke: SceneFrame["smoke"];
      groundLabels: SceneFrame["groundLabels"];
      plumeTop: number;
      power: number;
      wind: { toward: number; kmh: number };
      night: number;
    }
    let base: Base | null = null;

    function frame(force = false) {
      if (!ready) return;
      const s2 = useStore.getState();
      const t = s2.time;
      const changed = force || t !== lastT || !base;
      const live = !still && scene.alive;
      if (!changed && !s2.follow && !live && !ground.fading) return;
      if (changed) {
        lastT = t;
        base = compute(s2, t, force);
      }
      compose(s2, base!);
      map.triggerRepaint();
    }

    function compute(s2: ReturnType<typeof useStore.getState>, t: number, force: boolean): Base {
      const L = s2.layers;
      const [lon, lat] = b.meta.center;
      const day = daylight(t, lon, lat);
      const night = 1 - day;
      const sun = sunPosition(t, lon, lat);

      // basemap day/night (only when the light changes noticeably)
      const nk = Math.round(night * 40) * 1000 + Math.round(sun.azimuth / 10);
      if (force || nk !== lastNightKey) {
        lastNightKey = nk;
        const bright = 0.4 + 0.6 * day;
        for (const id of RASTER_LAYERS) {
          if (map.getLayer(id)) {
            map.setPaintProperty(id, "raster-brightness-max", bright);
            map.setPaintProperty(id, "raster-saturation", -0.35 * night);
          }
        }
        if (map.getLayer("drops")) {
          const k = 0.34 + 0.66 * day; // painted ground, not a light: it dims at night
          const c = (r: number, g: number, bl: number) => `rgb(${Math.round(r * k)},${Math.round(g * k)},${Math.round(bl * k)})`;
          map.setPaintProperty("drops", "line-color", ["case", ["==", ["get", "agent"], "retardant"], c(179, 38, 60), c(165, 216, 255)]);
        }
        if (map.getLayer("hillshade")) map.setPaintProperty("hillshade", "hillshade-illumination-direction", Math.round(sun.azimuth) % 360);
        const gold = Math.max(0, 1 - Math.abs(sun.altitude - 3) / 9) * 0.85;
        map.setSky({
          "sky-color": skyColor([10, 14, 32], [122, 128, 168], [122, 174, 222], day, gold * 0.8),
          "horizon-color": skyColor([44, 32, 48], [255, 176, 112], [232, 232, 226], day, gold),
          "fog-color": skyColor([24, 21, 32], [226, 160, 118], [222, 220, 212], day, gold),
        });
      }

      // the fire on the ground
      const front = L.front.on ? L.front.opacity : 0;
      ground.state = {
        time: t,
        burned: L.burned.on ? L.burned.opacity : 0,
        front,
        progression: L.progression.on ? L.progression.opacity : 0,
        severity: L.severity.on ? L.severity.opacity : 0,
      };
      if (s2.fxLevel === "simple") {
        const key = [Math.floor(t / 120), L.burned.on, L.burned.opacity, front, L.progression.on, L.severity.on, Math.round(night * 10)].join("|");
        if (force || key !== lastPaintKey) {
          lastPaintKey = key;
          fire.paint({
            time: t,
            t0: b.meta.t0_epoch,
            t1: Date.parse(b.meta.end) / 1000,
            burned: ground.state.burned,
            front,
            progression: ground.state.progression,
            severity: ground.state.severity,
            night,
            frontWindow: FRONT_WINDOW_S,
          });
          const src = map.getSource("fire-raster") as maplibregl.CanvasSource | undefined;
          if (src) {
            src.play();
            requestAnimationFrame(() => src.pause());
          }
        }
      }

      // spread forecast: repaints when issued, when the view changes and (forecast view) as the
      // real fire eats into the projected area
      const fc = s2.forecast?.status === "done" ? s2.forecast.result ?? null : null;
      const fcKey = fc ? [fc.issue, fc.horizonH, s2.forecastView, s2.forecastView === "forecast" && t > fc.issue ? Math.floor(Math.min(t, fc.issue + fc.horizonH * 3600) / 600) : 0].join("|") : "none";
      if (L.forecast.on && (force || fcKey !== lastFcKey)) {
        lastFcKey = fcKey;
        if (fc) fcCanvas.paintForecast(fc, b.arrival.t, s2.forecastView, t);
        else fcCanvas.clear();
        const src = map.getSource("forecast") as maplibregl.CanvasSource | undefined;
        if (src) {
          src.play();
          requestAnimationFrame(() => src.pause());
        }
      }

      // GeoJSON sources go through a worker: refresh at most ~8 times a second while playing
      const wall = performance.now();
      const geoOk = force || wall - lastGeoWall > 120;

      // satellite detections (last 12 h)
      const dk = Math.floor(t / 300);
      if (L.detections.on && geoOk && (force || dk !== lastDetKey)) {
        lastGeoWall = wall;
        lastDetKey = dk;
        const [i0, i1] = detectionRange(b, t, FRONT_WINDOW_S);
        const d = b.detections;
        const feats: GeoJSON.Feature[] = [];
        for (let i = i0; i < i1; i++) {
          const age = (t - (b.meta.t0_epoch + d.t[i] * 60)) / FRONT_WINDOW_S;
          feats.push({ type: "Feature", geometry: { type: "Point", coordinates: [d.lon[i], d.lat[i]] }, properties: { age, frp: d.frp[i] } });
        }
        (map.getSource("detections") as GeoJSONSource).setData({ type: "FeatureCollection", features: feats });
      }

      // daily perimeters up to t
      const pk = Math.floor(t / 3600);
      if (L.perimeters.on && geoOk && (force || pk !== lastPerimKey)) {
        lastPerimKey = pk;
        const feats = b.perimeters.features.filter((f) => f.properties.t - 86400 <= t);
        const nF = b.perimeters.features.length;
        (map.getSource("perimeters") as GeoJSONSource).setData({
          type: "FeatureCollection",
          features: feats.map((f, i) => ({ ...f, properties: { ...f.properties, k: nF > 1 ? b.perimeters.features.indexOf(f) / (nF - 1) : 0, latest: i === feats.length - 1 } })) as GeoJSON.Feature[],
        });
      }

      // operations
      const opsFrame = opsAt(ops, b, t);
      const ok = Math.floor(t / 60);
      if (L.ops.on && geoOk && (force || ok !== lastOpsKey)) {
        lastGeoWall = wall;
        lastOpsKey = ok;
        (map.getSource("containment") as GeoJSONSource).setData(
          opsFrame.line ? { type: "Feature", geometry: { type: "LineString", coordinates: opsFrame.line }, properties: {} } : emptyFC(),
        );
        // retardant stays on the ground for a day and a half; water is gone in two hours
        const lasts = (agent: string) => (agent === "retardant" ? 36 : 2) * 3600;
        const drops = ops.dropsUntil(t).filter((x) => t - x.t < lasts(x.agent));
        (map.getSource("drops") as GeoJSONSource).setData({
          type: "FeatureCollection",
          features: drops.map((x) => ({
            type: "Feature",
            geometry: { type: "LineString", coordinates: x.line },
            properties: { agent: x.agent, fade: Math.max(0.12, 1 - (t - x.t) / lasts(x.agent)) },
          })),
        });
      }

      const mode = s2.mode;
      const groundLabels: SceneFrame["groundLabels"] = [];
      if (L.ops.on && mode === "resources") {
        for (const u of opsFrame.units) {
          if (u.spec.group === "air") continue;
          const sel = s2.selectedUnit === u.spec.id;
          groundLabels.push({ id: u.spec.id, lnglat: u.pos, label: u.spec.id, cls: u.spec.group });
          ensureLabel(u.spec.id, u.spec.id, phrase(s2.lang, u.status === "staged" ? "staged" : u.spec.name), `ground ${u.spec.group}${sel ? " sel" : ""}`, () =>
            useStore.getState().set({ selectedUnit: u.spec.id }),
          );
        }
      }
      if (mode === "resources" || mode === "drones") {
        groundLabels.push({ id: "icp", lnglat: b.meta.icp.lonlat, label: "ICP", cls: "icp" });
        ensureLabel("icp", mode === "drones" ? phrase(s2.lang, "Drone ops") : "ICP", phrase(s2.lang, b.meta.icp.name), "icp");
        groundLabels.push({ id: "base", lnglat: b.meta.base.lonlat, label: "Air base", cls: "base" });
        ensureLabel("base", phrase(s2.lang, "Air base"), b.meta.base.name, "base");
      }

      const active = activeHotspots(b, t);
      const hs = L.hotspots.on && mode !== "resources" ? active.slice(0, mode === "drones" ? 12 : 8) : [];
      const maxFrp = Math.max(1, ...hs.map((h) => h.frp));
      const beacons = hs.map((h) => {
        const sel = s2.selectedHotspot === h.id;
        const lbl = mode === "drones" || sel;
        if (lbl) ensureLabel(h.id, h.id, `${Math.round(h.frp)} MW`, `hot ${h.status}${sel ? " sel" : ""}`, () => useStore.getState().set({ selectedHotspot: h.id }));
        return {
          id: h.id,
          lnglat: h.pos,
          strength: Math.min(1, h.frp / maxFrp),
          color: h.status === "cooling" ? "#ffa94d" : h.status === "new" ? "#ffe066" : "#ff5a1f",
          label: lbl ? h.id : undefined,
          selected: sel,
        };
      });

      const pl = plumeAt(b, t);
      scene.setSun(sun.azimuth, sun.altitude, night);
      return {
        t,
        drones: mode === "drones" || (L.ops.on && mode !== "resources") ? drones.all(t).filter((d) => d.status !== "standby") : [],
        ops: opsFrame,
        beacons,
        smoke: L.smoke.on ? smokeSources(b, t).map((p) => ({ lnglat: p.pos, strength: p.strength })) : [],
        groundLabels,
        plumeTop: pl?.top ?? 0,
        power: pl?.frp ?? 0,
        wind: windToward(b, t),
        night,
      };
    }

    /** The parts that move between instants: aircraft, drones, drops, camera. */
    function compose(s2: ReturnType<typeof useStore.getState>, bs: Base) {
      const mode = s2.mode;
      const L = s2.layers;
      const objects: SceneFrame["objects"] = [];
      fleet.begin(clock, s2.playing && !still, s2.speed);
      for (const d of bs.drones) {
        const sel = s2.selectedDrone === d.spec.id && mode === "drones";
        const v = fleet.drone(d, bs.t);
        if (!v.visible) continue;
        objects.push({
          id: d.spec.id, kind: d.spec.kind as ObjKind, lnglat: v.pos, altAgl: v.alt, heading: v.heading, roll: v.roll, color: d.spec.color, selected: sel, trail: v.trail,
          target: mode === "drones" && d.targetPos && d.status !== "transit" ? d.targetPos : null,
          targetRadius: d.spec.orbitM * 0.42,
        });
        ensureLabel(d.spec.id, d.spec.id, d.spec.name, `drone${sel ? " sel" : ""}${mode !== "drones" ? " dim" : ""}`, () => {
          useStore.getState().set({ mode: "drones", selectedDrone: d.spec.id, cameraOpen: true });
        });
      }
      const airOn = L.ops.on && mode !== "drones";
      if (airOn) {
        for (const u of bs.ops.units) {
          if (u.spec.group !== "air") continue;
          const v = fleet.aircraft(u, bs.t, clock);
          if (!v.visible) continue;
          const sel = s2.selectedUnit === u.spec.id;
          const kind: ObjKind = u.spec.kind === "heli" ? "heli" : u.spec.kind === "seat" ? "seat" : u.spec.kind === "vlat" ? "vlat" : u.spec.kind === "airattack" ? "airattack" : "tanker";
          const color = u.spec.kind === "seat" ? "#f2c94c" : u.spec.kind === "airattack" ? "#4dabf7" : u.spec.kind === "heli" ? "#d9480f" : "#e8590c";
          objects.push({ id: u.spec.id, kind, lnglat: v.pos, altAgl: v.alt, heading: v.heading, roll: v.roll, color, selected: sel, trail: v.trail });
          ensureLabel(u.spec.id, u.spec.id, phrase(s2.lang, u.spec.name), `air${sel ? " sel" : ""}${mode !== "resources" ? " dim" : ""}`, () =>
            useStore.getState().set({ mode: "resources", selectedUnit: u.spec.id }),
          );
        }
      }
      scene.frame = {
        time: bs.t,
        clock,
        playing: s2.playing || s2.recording != null,
        objects,
        beacons: bs.beacons,
        drops: airOn ? fleet.stillDrops(bs.ops.units, bs.t) : [],
        smoke: bs.smoke,
        smokeOpacity: L.smoke.on ? L.smoke.opacity : 0,
        plumeTop: bs.plumeTop,
        power: bs.power,
        front: ground.state.front,
        windToward: bs.wind.toward,
        windKmh: bs.wind.kmh,
        night: bs.night,
        groundLabels: bs.groundLabels,
      };

      // follow / chase / ride-along camera
      const fol = s2.follow;
      if (fol) {
        const target = objects.find((x) => x.id === fol)?.lnglat ?? bs.ops.units.find((u) => u.spec.id === fol)?.pos;
        if (target) {
          const c = map.getCenter();
          const k = 0.12;
          map.jumpTo({ center: [c.lng + (target[0] - c.lng) * k, c.lat + (target[1] - c.lat) * k] });
        }
      }
    }

    /** Cinema mode: circle the fire slowly, lean toward its head, and pull back as it grows. */
    let aim: { at: LngLat; zoom: number } | null = null;
    let aimAt = 0;
    let handsOn = -1e9; // the viewer took the camera: leave it alone for a while
    function dolly(dt: number, now: number) {
      if (now - handsOn < 5000) return;
      if (!aim || now - aimAt > 500) {
        aimAt = now;
        const t = useStore.getState().time;
        const ha = Math.max(400, areaAt(b, t));
        const head = frontGeometry(b, t).head ?? b.meta.center;
        const c = b.meta.center;
        aim = { at: [c[0] + (head[0] - c[0]) * 0.65, c[1] + (head[1] - c[1]) * 0.65], zoom: Math.min(13.2, 13.1 - Math.log2(Math.max(1, ha / 1500)) / 2) };
      }
      const k = 1 - Math.exp(-dt * 0.5);
      const c = map.getCenter();
      map.jumpTo({
        center: [c.lng + (aim.at[0] - c.lng) * k, c.lat + (aim.at[1] - c.lat) * k],
        zoom: map.getZoom() + (aim.zoom - map.getZoom()) * k,
        pitch: map.getPitch() + (64 - map.getPitch()) * k,
        bearing: map.getBearing() + (REDUCED.matches ? 0 : dt * 1.7),
      });
    }
    for (const ev of ["mousedown", "touchstart", "wheel"] as const) map.on(ev, () => (handsOn = performance.now()));

    let lastWall = performance.now();
    let lastPaint = 0;
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      const dt = now - lastWall;
      lastWall = now;
      const s = useStore.getState();
      if (s.globe || !ready) return; // idle behind the Earth view
      const busy = s.playing || s.recording != null || map.isMoving() || !!s.follow || s.cinema;
      // flames and smoke alone are fine at 30 frames a second, and kinder to batteries
      if (!busy && s.time === lastT && now - lastPaint < 31) return;
      const since = (now - (lastPaint || now)) / 1000;
      const step = Math.min(0.1, since);
      if (!still || s.playing || s.recording != null) clock += step;
      if (!still) govern(busy ? dt : Math.max(16, now - lastPaint - 16));
      lastPaint = now;
      if (s.cinema) dolly(Math.min(0.5, since), now);
      frame();
    };
    raf = requestAnimationFrame(loop);

    // hover readout
    let hoverT = 0;
    map.on("data", (e) => {
      if ((e as { sourceId?: string }).sourceId === "dem" && ready) fx.refreshDepth(); // new elevations: the ground pass must see them
    });
    map.on("mousemove", (ev) => {
      const now = performance.now();
      if (now - hoverT < 40) return;
      hoverT = now;
      const { lng, lat } = ev.lngLat;
      const cell = cellAt(b, lng, lat);
      const exag = map.getTerrain()?.exaggeration ?? 1;
      const elev = map.getTerrain() ? (map.queryTerrainElevation([lng, lat]) ?? 0) / exag : null;
      useStore.getState().set({
        hover: { x: ev.point.x, y: ev.point.y, lon: lng, lat, elev, arrival: cell?.arrival ?? null, severity: cell?.severity ?? null },
      });
    });
    map.on("mouseout", () => useStore.getState().set({ hover: null }));
    map.on("dragstart", () => {
      if (useStore.getState().follow) useStore.getState().set({ follow: null });
    });

    const unsub = useStore.subscribe((s, p) => {
      if (s.layers !== p.layers || s.compare !== p.compare) applyLayers();
      if (s.view3d !== p.view3d || s.exaggeration !== p.exaggeration) {
        applyView();
        map.easeTo({ pitch: s.view3d ? 55 : 0, duration: 700 });
      }
      if (s.mode !== p.mode || s.selectedDrone !== p.selectedDrone || s.selectedUnit !== p.selectedUnit) frame(true);
      if (s.camera && s.camera !== p.camera) {
        const c = s.camera;
        if (c.fire) {
          map.flyTo({ ...fireShot(c.pitch ?? 58, c.bearing), duration: c.duration ?? 1600, essential: true });
        } else if (c.bounds) {
          map.fitBounds(c.bounds, { padding: 60, duration: c.duration ?? 1400, pitch: c.pitch ?? map.getPitch(), bearing: c.bearing ?? map.getBearing() });
        } else {
          map.flyTo({ center: c.center ?? map.getCenter(), zoom: c.zoom ?? map.getZoom(), pitch: c.pitch ?? map.getPitch(), bearing: c.bearing ?? map.getBearing(), duration: c.duration ?? 1600, essential: true });
        }
      }
      if (s.theme !== p.theme || s.lang !== p.lang) frame(true);
      if (s.fx !== p.fx) applyFx();
      if (s.fxLevel !== p.fxLevel) {
        setLevel(s.fxLevel);
        applyLayers();
      }
      if (s.forecast !== p.forecast || s.forecastView !== p.forecastView) {
        lastFcKey = "";
        frame(true);
      }
      if (s.front !== p.front) setFront(s.front);
    });

    // front-speed arrows: tail on the edge of the fire, pointing the way that part advanced
    function setFront(f: FrontSpeed | null) {
      const src = map.getSource("ros") as GeoJSONSource | undefined;
      if (!src) return;
      if (!f || !f.vectors.length) return src.setData(emptyFC());
      const feats: GeoJSON.Feature[] = [];
      const top = Math.max(1, f.max);
      for (const v of f.vectors) {
        const L = f.binCells * (0.45 + 0.75 * Math.sqrt(v.speed / top));
        const x0 = v.x + 0.5;
        const y0 = v.y + 0.5;
        const x1 = x0 + v.dx * L;
        const y1 = y0 + v.dy * L;
        const hl = L * 0.32;
        const ang = Math.atan2(v.dy, v.dx);
        const wing = (a: number): [number, number] => [x1 + Math.cos(ang + a) * hl, y1 + Math.sin(ang + a) * hl];
        const [w1, w2] = [wing(2.6), wing(-2.6)];
        feats.push({
          type: "Feature",
          geometry: {
            type: "MultiLineString",
            coordinates: [
              [gridToLngLat(b, x0, y0), gridToLngLat(b, x1, y1)],
              [gridToLngLat(b, w1[0], w1[1]), gridToLngLat(b, x1, y1), gridToLngLat(b, w2[0], w2[1])],
            ],
          },
          properties: { speed: v.speed },
        });
      }
      src.setData({ type: "FeatureCollection", features: feats });
    }

    const ro = new ResizeObserver(() => map.resize());
    ro.observe(el.current);

    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      unsub();
      ro.disconnect();
      labelNodes.forEach((n) => n.remove());
      map.remove();
      mapRef.current = null;
      setMap(null);
    };
  }, [bundle]);

  return (
    <div className="map-wrap">
      <div ref={el} className="map" />
      <div ref={labelsEl} className="map-labels" />
      <MapHud map={map} />
    </div>
  );
}
