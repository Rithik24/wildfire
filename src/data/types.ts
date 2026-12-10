// Shapes of the incident package written by pipeline/build_incident.py.

export type Prov = "real" | "derived" | "reported" | "external" | "sim" | "model";

export interface Pass {
  t: number;
  sat: string;
  n: number;
  frp: number;
  frp_max?: number;
  day: number | null;
  area_ha: number;
}

export interface DayStat {
  date: string;
  t_end: number;
  area_ha: number;
  growth_ha: number;
  advance_km: number;
  bearing: number | null;
  detections: number;
  frp_sum: number;
}

export interface IncidentEvent {
  t: number;
  kind: "detection" | "frp" | "growth" | "night" | "milestone" | "slowing" | "reported" | string;
  title: string;
  detail: string;
  prov: Prov;
  value?: number;
  acres?: number;
  containment?: number;
}

export interface ReportedFact {
  t: string;
  text: string;
  source: string;
  acres?: number;
  containment?: number;
}

export interface IncidentMeta {
  id: string;
  name: string;
  region: string;
  country: string;
  timezone: string;
  utc_offset_h: number;
  bbox: [number, number, number, number];
  center: [number, number];
  origin: [number, number] | null;
  t0: string;
  t0_epoch: number;
  start: string;
  end: string;
  grid: {
    width: number;
    height: number;
    res_m: number;
    corners: [number, number][];
    /** EPSG:3857 top-left corner and cell size */
    x0?: number;
    y1?: number;
    res_mercator?: number;
  };
  arrival_step_min: number;
  method: {
    res_m: number;
    scar: string;
    dnbr_min: number;
    nbr_post_max: number | null;
    viirs_only_area_ha: number;
    b_channel: "dnbr" | "frp";
  };
  stats: {
    detections: number;
    overpasses: number;
    overpasses_with_fire: number;
    area_ha: number;
    peak_frp_mw: number;
    first_detection: string;
    last_detection: string;
    hotspots: number;
    satellites: Record<string, number>;
  };
  hourly: { t: number[]; area_ha: number[] };
  passes: Pass[];
  days: DayStat[];
  events: IncidentEvent[];
  reported: {
    final_acres?: number;
    structures_destroyed?: number;
    fatalities?: number;
    contained?: string;
    cause?: string;
    facts?: ReportedFact[];
    sources?: { label: string; url: string }[];
  };
  base: { name: string; lonlat: [number, number] };
  icp: { name: string; lonlat: [number, number] };
  fleet: "us" | "br" | "intl";
  live?: LiveInfo;
  landcover?: {
    source: string;
    year: number;
    classes: { code: number; label: string; color: string; ha: number; burned_ha: number }[];
  };
  imagery?: {
    corners: [number, number][];
    res_m: number;
    pre: { window: string[]; scenes: { id: string; date: string; cloud: number }[]; clear_pct: number };
    post: { window: string[]; scenes: { id: string; date: string; cloud: number }[]; clear_pct: number };
    severity_classes: { min_dnbr: number; label: string; color: number[] }[];
  };
}

export interface Detections {
  t: number[]; // minutes since t0
  lon: number[];
  lat: number[];
  frp: number[];
  conf: number[];
  sat: number[];
  day: number[];
}

export interface HotspotObs {
  t: number;
  lon: number;
  lat: number;
  n: number;
  frp: number;
  frp_max: number;
  bt4_max: number;
  sat: string;
}

export interface HotspotTrack {
  id: string;
  obs: HotspotObs[];
  frp_total: number;
  n_total: number;
  t_first: number;
  t_last: number;
}

export interface WeatherHour {
  t: number;
  wspd: number | null;
  wdir: number | null;
  gust: number | null;
  temp: number | null;
  rh: number | null;
}

export interface Weather {
  station: { id: string; name: string; lat: number; lon: number; elev_m: number };
  source: string;
  prov?: Prov;
  hourly: WeatherHour[];
  notes: { t: number; kind: string; metar: string }[];
  /** hours from this time on are model forecast (live fires) */
  forecast_from?: number;
}

export interface Arrival {
  width: number;
  height: number;
  /** arrival time in epoch seconds per cell, Infinity where never burned */
  t: Float64Array;
  /** dNBR (0..1.27) or NaN */
  severity: Float32Array;
  /** sorted arrival times of burned cells (for fast area-at-time lookups) */
  sorted: Float64Array;
  cellHa: number;
}

export interface Perimeters {
  type: "FeatureCollection";
  features: {
    type: "Feature";
    geometry: { type: "Polygon" | "MultiPolygon"; coordinates: number[][][] | number[][][][] };
    properties: { date: string; t: number; area_ha: number; growth_ha: number };
  }[];
}

export interface IncidentIndexItem {
  id: string;
  name: string;
  region: string;
  country: string;
  start: string;
  end: string;
  center: [number, number];
  area_ha: number;
  detections: number;
  reported_acres?: number;
  thumb: string | null;
  live?: LiveInfo;
  /** growth summary for comparing fires (pipeline/make_index.py) */
  first_detection?: string;
  curve_step_h?: number;
  /** burned area (ha) every curve_step_h hours from the first detection */
  curve?: number[];
  t50_h?: number | null;
  t90_h?: number | null;
  peak_frp_mw?: number | null;
  peak_day_ha?: number | null;
  peak_day?: string | null;
  max_advance_km?: number | null;
  hotspots?: number | null;
  fuels?: { label: string; color: string; pct: number }[];
}

export interface LiveInfo {
  updated: string;
  rank: number;
  active_24h: number;
}

export interface IncidentIndex {
  incidents: IncidentIndexItem[];
  world: string | null;
  updated: string | null;
}

export interface WorldFires {
  updated: string;
  window_h: number;
  bin_deg: number;
  pixels_48h: number;
  /** [lon, lat, pixels, frp MW] per bin */
  bins: [number, number, number, number][];
  /** every complex of ≥ 40 pixels in the scan (complexes lists the top 300) */
  complexes_total?: number;
  complexes: WorldComplex[];
}

export interface WorldComplex {
  center: [number, number];
  bbox: [number, number, number, number];
  pixels: number;
  area_km2_est: number;
  frp_max: number;
  frp_sum?: number;
  recent_24h: number;
  first: number;
  last: number;
  /** nearest notable place (Natural Earth gazetteer) */
  place?: { name: string; adm1: string; country: string; km: number };
}

/** One 0.25° layer per 24 h of the global scan, oldest first. */
export interface WorldWeek {
  updated: string;
  bin_deg: number;
  frames: { t0: number; t1: number; pixels: number; frp: number; night: number; bins: number[] }[];
}

export interface IncidentBundle {
  meta: IncidentMeta;
  detections: Detections;
  tracks: HotspotTrack[];
  weather: Weather | null;
  arrival: Arrival;
  perimeters: Perimeters;
  /** ESA WorldCover class per grid cell, or null */
  landcover: Uint8Array | null;
  base: string; // URL prefix of the package
  version: string; // query string appended to package files ("" for archived incidents)
}
