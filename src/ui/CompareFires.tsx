import { useMemo, useState } from "react";
import { useStore } from "../store";
import { landcoverLabel, useT } from "../i18n";
import { makeFmt } from "../lib/format";
import type { IncidentIndexItem } from "../data/types";
import { useSize } from "./common";
import { Icon } from "./icons";
import { selectIncident } from "../app-actions";

// Categorical slots in fixed order (validated palette: blue, orange, aqua, yellow), light and dark
// steps. A slot belongs to a fire from the moment it is pinned: unpinning one never repaints the rest.
const SLOTS = [
  ["#257de0", "#338ced"],
  ["#f47230", "#e76624"],
  ["#00b894", "#00a888"],
  ["#f2a600", "#d28e05"],
];

type Mode = "log" | "pct";
type SortKey = "name" | "start" | "area" | "t50" | "t90" | "peak" | "adv" | "frp";

/** "Smokehouse Creek Fire" → "Smokehouse Creek", "Pantanal Fires · Corumbá" → "Pantanal" */
function shortName(n: string) {
  return n.replace(/ \(.*\)$/, "").replace(/ · .*$/, "").replace(/ (Fire|Fires|Wildfire|Complex)$/, "");
}

function dur(h: number | null | undefined) {
  if (h == null) return "—";
  if (h < 48) return `${Math.round(h)} h`;
  const d = Math.floor(h / 24);
  const r = Math.round(h - d * 24);
  return r ? `${d} d ${r} h` : `${d} d`;
}

export function CompareFires({ onClose }: { onClose: () => void }) {
  const index = useStore((s) => s.index);
  const cur = useStore((s) => s.incidentId);
  const lang = useStore((s) => s.lang);
  const units = useStore((s) => s.units);
  const dark = useStore((s) => s.theme === "dark");
  const t = useT();
  const fmt = useMemo(() => makeFmt(lang, "utc", "UTC", units), [lang, units]);
  const fires = useMemo(() => index.filter((i) => i.curve && i.curve.length > 1), [index]);
  const [mode, setMode] = useState<Mode>("log");
  const [pins, setPins] = useState<(string | null)[]>(() => {
    const p: (string | null)[] = [null, null, null, null];
    const order = [...fires].sort((a, b) => b.area_ha - a.area_ha).map((f) => f.id);
    const want = [cur, ...order.filter((id) => id !== cur)].filter((id): id is string => !!id && fires.some((f) => f.id === id)).slice(0, 3);
    want.forEach((id, k) => (p[k] = id));
    return p;
  });
  const [hover, setHover] = useState<{ x: number; day: number; id: string | null } | null>(null);
  const [sort, setSort] = useState<{ k: SortKey; dir: 1 | -1 }>({ k: "area", dir: -1 });
  const [ref, { w }] = useSize<HTMLDivElement>();

  const slotOf = (id: string) => pins.indexOf(id);
  const colorOf = (id: string) => {
    const k = slotOf(id);
    return k >= 0 ? SLOTS[k][dark ? 1 : 0] : null;
  };
  const togglePin = (id: string) =>
    setPins((p) => {
      const k = p.indexOf(id);
      if (k >= 0) return p.map((x, i) => (i === k ? null : x));
      const free = p.indexOf(null);
      if (free < 0) return p;
      return p.map((x, i) => (i === free ? id : x));
    });

  // geometry
  const H = 300;
  const PAD = { l: 52, r: 110, t: 12, b: 30 };
  const iw = Math.max(100, w - PAD.l - PAD.r);
  const ih = H - PAD.t - PAD.b;
  const maxDays = Math.min(30, Math.max(3, ...fires.map((f) => ((f.curve!.length - 1) * (f.curve_step_h ?? 6)) / 24)));
  const x = (d: number) => PAD.l + (d / maxDays) * iw;
  const LO = 100;
  const HI = Math.max(1e5, ...fires.map((f) => f.area_ha)) * 1.3;
  const y = (v: number, f: IncidentIndexItem) => {
    if (mode === "pct") return PAD.t + ih - (Math.min(1, v / Math.max(1, f.area_ha)) * ih);
    const lv = Math.log10(Math.max(LO, v));
    return PAD.t + ih - ((lv - Math.log10(LO)) / (Math.log10(HI) - Math.log10(LO))) * ih;
  };
  const yTicks =
    mode === "pct"
      ? [0, 25, 50, 75, 100].map((p) => ({ v: p, y: PAD.t + ih - (p / 100) * ih, label: `${p}%` }))
      : [100, 1e3, 1e4, 1e5, 1e6, 1e7]
          .filter((v) => v <= HI)
          .map((v) => ({ v, y: PAD.t + ih - ((Math.log10(v) - Math.log10(LO)) / (Math.log10(HI) - Math.log10(LO))) * ih, label: units === "imperial" ? `${fmt.num(v / 0.404686 >= 1e6 ? v / 0.404686 / 1e6 : v / 0.404686 >= 1e3 ? v / 0.404686 / 1e3 : v / 0.404686, 0)}${v / 0.404686 >= 1e6 ? "M" : v / 0.404686 >= 1e3 ? "k" : ""} ac` : v >= 1e6 ? `${v / 1e6}M ha` : v >= 1e3 ? `${v / 1e3}k ha` : `${v} ha` }));
  const xTicks: number[] = [];
  const xStep = maxDays > 20 ? 5 : maxDays > 8 ? 2 : 1;
  for (let d = 0; d <= maxDays + 1e-6; d += xStep) xTicks.push(d);

  const path = (f: IncidentIndexItem) => {
    const step = (f.curve_step_h ?? 6) / 24;
    let d = "";
    f.curve!.forEach((v, k) => {
      if (k * step > maxDays) return;
      d += `${d ? "L" : "M"}${x(k * step).toFixed(1)},${y(v, f).toFixed(1)}`;
    });
    return d;
  };
  // past the end of a fire's record its extent stays at the final value
  const valueAt = (f: IncidentIndexItem, day: number) => {
    const k = Math.round((day * 24) / (f.curve_step_h ?? 6));
    return f.curve![Math.min(k, f.curve!.length - 1)];
  };

  const onMove = (e: React.MouseEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - r.left;
    const py = e.clientY - r.top;
    const day = Math.max(0, Math.min(maxDays, ((px - PAD.l) / iw) * maxDays));
    // nearest line under the pointer (within 10 px)
    let best: string | null = null;
    let bd = 10;
    for (const f of fires) {
      const v = valueAt(f, day);
      if (v == null) continue;
      const dd = Math.abs(y(v, f) - py);
      if (dd < bd) {
        bd = dd;
        best = f.id;
      }
    }
    setHover({ x: x(day), day, id: best });
  };

  const pinned = pins.filter((p): p is string => !!p).map((id) => fires.find((f) => f.id === id)!).filter(Boolean);
  // direct end labels for pinned lines, nudged apart
  const ends = pinned
    .map((f) => {
      const step = (f.curve_step_h ?? 6) / 24;
      const k = Math.min(f.curve!.length - 1, Math.floor(maxDays / step));
      return { f, x: x(k * step), y: y(f.curve![k], f) };
    })
    .sort((a, b) => a.y - b.y);
  for (let i = 1; i < ends.length; i++) if (ends[i].y - ends[i - 1].y < 13) ends[i].y = ends[i - 1].y + 13;

  // headline comparisons
  const archive = fires.filter((f) => !f.live);
  const pick = (key: (f: IncidentIndexItem) => number | null | undefined, best: "min" | "max") =>
    archive.filter((f) => key(f) != null).sort((a, b) => (best === "min" ? key(a)! - key(b)! : key(b)! - key(a)!))[0];
  const fastest = pick((f) => f.t90_h, "min");
  const biggest = pick((f) => f.peak_day_ha, "max");
  const hottest = pick((f) => f.peak_frp_mw, "max");

  const rows = [...fires].sort((a, b) => {
    const v = (f: IncidentIndexItem): number | string => {
      switch (sort.k) {
        case "name":
          return f.name;
        case "start":
          return f.first_detection ?? f.start;
        case "area":
          return f.area_ha;
        case "t50":
          return f.t50_h ?? Infinity;
        case "t90":
          return f.t90_h ?? Infinity;
        case "peak":
          return f.peak_day_ha ?? -1;
        case "adv":
          return f.max_advance_km ?? -1;
        case "frp":
          return f.peak_frp_mw ?? -1;
      }
    };
    const A = v(a);
    const B = v(b);
    return (A < B ? -1 : A > B ? 1 : 0) * sort.dir;
  });
  const th = (k: SortKey, label: string, num = true) => (
    <th className={num ? "num" : ""} aria-sort={sort.k === k ? (sort.dir > 0 ? "ascending" : "descending") : "none"}>
      <button onClick={() => setSort((s) => ({ k, dir: s.k === k ? (-s.dir as 1 | -1) : k === "name" || k === "t50" || k === "t90" ? 1 : -1 }))}>
        {label}
        {sort.k === k ? (sort.dir > 0 ? " ▲" : " ▼") : ""}
      </button>
    </th>
  );

  const open = (id: string) => {
    onClose();
    const st = useStore.getState();
    if (st.globe) st.set({ globe: false });
    if (id !== st.incidentId) selectIncident(id);
  };

  const hf = hover?.id ? fires.find((f) => f.id === hover.id) : null;

  return (
    <div className="cf">
      <h2>{t("cf_title")}</h2>
      <p className="muted cf-sub">{t("cf_sub")}</p>
      {archive.length > 0 && (
        <div className="cf-facts">
          {fastest && <Fact label={t("cf_fastest")} name={fastest.name} value={dur(fastest.t90_h)} />}
          {biggest && <Fact label={t("cf_biggest_day")} name={biggest.name} value={`${fmt.area(biggest.peak_day_ha!)} · ${biggest.peak_day ? fmt.dayShort(Date.parse(biggest.peak_day + "T12:00:00Z") / 1000) : ""}`} />}
          {hottest && <Fact label={t("cf_most_power")} name={hottest.name} value={`${fmt.num(hottest.peak_frp_mw!)} MW`} />}
        </div>
      )}
      <div className="cf-bar">
        <span className="seg" role="tablist">
          <button className={mode === "log" ? "on" : ""} onClick={() => setMode("log")} role="tab" aria-selected={mode === "log"}>
            {t("cf_area_log")}
          </button>
          <button className={mode === "pct" ? "on" : ""} onClick={() => setMode("pct")} role="tab" aria-selected={mode === "pct"}>
            {t("cf_pct")}
          </button>
        </span>
        <span className="cf-legend">
          {pinned.map((f) => (
            <button key={f.id} className="cf-pin" onClick={() => togglePin(f.id)} title={t("cf_unpin")}>
              <i style={{ background: colorOf(f.id)! }} />
              {f.name}
              <Icon name="x" size={11} />
            </button>
          ))}
          <span className="cf-other">
            <i /> {t("cf_others")}
          </span>
        </span>
      </div>
      <div className="cf-chart" ref={ref}>
        {w > 0 && (
          <svg width={w} height={H} onMouseMove={onMove} onMouseLeave={() => setHover(null)} onClick={() => hover?.id && togglePin(hover.id)} role="img" aria-label={t("cf_title")}>
            {yTicks.map((tk) => (
              <g key={tk.v}>
                <line x1={PAD.l} x2={PAD.l + iw} y1={tk.y} y2={tk.y} className="grid" />
                <text x={PAD.l - 6} y={tk.y + 3.5} textAnchor="end" className="ax">
                  {tk.label}
                </text>
              </g>
            ))}
            {xTicks.map((d) => (
              <text key={d} x={x(d)} y={H - 12} textAnchor="middle" className="ax">
                {d}
              </text>
            ))}
            <text x={PAD.l + iw / 2} y={H - 1} textAnchor="middle" className="ax ttl">
              {t("cf_days")}
            </text>
            {fires
              .filter((f) => slotOf(f.id) < 0)
              .map((f) => (
                <path key={f.id} d={path(f)} className={`ln other ${hover?.id === f.id ? "hl" : ""}`} />
              ))}
            {pinned.map((f) => (
              <path key={f.id} d={path(f)} className="ln pinned" style={{ stroke: colorOf(f.id)! }} />
            ))}
            {ends.map((e) => (
              <text key={e.f.id} x={Math.min(e.x + 6, PAD.l + iw + 6)} y={e.y + 4} className="endlbl">
                {shortName(e.f.name)}
              </text>
            ))}
            {hover && (
              <g pointerEvents="none">
                <line x1={hover.x} x2={hover.x} y1={PAD.t} y2={PAD.t + ih} className="xh" />
                {pinned.map((f) => {
                  const v = valueAt(f, hover.day);
                  return v == null ? null : <circle key={f.id} cx={hover.x} cy={y(v, f)} r={4} style={{ fill: colorOf(f.id)! }} className="dot" />;
                })}
                {hf && slotOf(hf.id) < 0 && valueAt(hf, hover.day) != null && <circle cx={hover.x} cy={y(valueAt(hf, hover.day)!, hf)} r={4} className="dot other" />}
              </g>
            )}
          </svg>
        )}
        {hover && (
          <div className="cf-tip" style={hover.x > w * 0.55 ? { right: w - hover.x + 12, top: 8 } : { left: hover.x + 12, top: 8 }}>
            <div className="hd">
              {t("cf_day")} {fmt.num(hover.day, 1)}
            </div>
            {[...pinned, ...(hf && slotOf(hf.id) < 0 ? [hf] : [])].map((f) => {
              const v = valueAt(f, hover.day);
              return (
                <div key={f.id} className="tr">
                  <i style={{ background: colorOf(f.id) ?? "var(--muted)" }} />
                  <span className="nm">{f.name}</span>
                  <b>{v == null ? "—" : mode === "pct" ? `${Math.round((100 * v) / Math.max(1, f.area_ha))}%` : fmt.area(v)}</b>
                </div>
              );
            })}
            {hf && slotOf(hf.id) < 0 && <div className="hint">{pins.includes(null) ? t("cf_click_pin") : t("cf_pin_full")}</div>}
          </div>
        )}
      </div>
      <div className="cf-table-wrap">
        <table className="cf-table">
          <thead>
            <tr>
              <th className="pin">
                <span className="sr-only">{t("cf_pin")}</span>
              </th>
              {th("name", t("cf_fire"), false)}
              {th("start", t("cf_started"))}
              {th("area", t("cf_final"))}
              {th("t50", t("cf_t50"))}
              {th("t90", t("cf_t90"))}
              {th("peak", t("cf_peak_day"))}
              {th("adv", t("cf_advance"))}
              {th("frp", t("cf_peak_frp"))}
              <th>{t("cf_fuel")}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((f) => {
              const c = colorOf(f.id);
              return (
                <tr key={f.id} className={`${f.id === cur ? "cur" : ""} ${hover?.id === f.id ? "hl" : ""}`} data-fire={f.id}>
                  <td className="pin">
                    <button className={`pinbox ${c ? "on" : ""}`} style={c ? { background: c, borderColor: c } : undefined} onClick={() => togglePin(f.id)} aria-pressed={!!c} aria-label={`${t("cf_pin")}: ${f.name}`} disabled={!c && !pins.includes(null)} />
                  </td>
                  <td className="nm">
                    <button className="linkish" onClick={() => open(f.id)} title={t("cf_open")}>
                      {f.live && <span className="live-tag">LIVE</span>} {f.name}
                    </button>
                    <small>{f.region}</small>
                  </td>
                  <td className="num">{f.first_detection ? fmt.date(Date.parse(f.first_detection) / 1000) : "—"}</td>
                  <td className="num">
                    {fmt.area(f.area_ha)}
                    {f.live && <small>{t("cf_so_far")}</small>}
                  </td>
                  <td className="num">{dur(f.t50_h)}</td>
                  <td className="num">{dur(f.t90_h)}</td>
                  <td className="num">
                    {f.peak_day_ha != null ? fmt.area(f.peak_day_ha) : "—"}
                    {f.peak_day && <small>{fmt.dayShort(Date.parse(f.peak_day + "T12:00:00Z") / 1000)}</small>}
                  </td>
                  <td className="num">{f.max_advance_km != null ? fmt.dist(f.max_advance_km) : "—"}</td>
                  <td className="num">{f.peak_frp_mw != null ? `${fmt.num(f.peak_frp_mw)} MW` : "—"}</td>
                  <td className="fuel">
                    {f.fuels?.length ? (
                      <>
                        <i style={{ background: f.fuels[0].color }} />
                        {landcoverLabel(lang, f.fuels[0].label)} {f.fuels[0].pct}%
                      </>
                    ) : (
                      "—"
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="muted cf-note">{t("cf_note")}</p>
    </div>
  );
}

function Fact({ label, name, value }: { label: string; name: string; value: string }) {
  return (
    <div className="cf-fact">
      <div className="lbl">{label}</div>
      <div className="nm">{name}</div>
      <div className="v">{value}</div>
    </div>
  );
}
