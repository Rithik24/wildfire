import { useMemo } from "react";
import { useStore, useQuantTime, timeRange } from "../store";
import { landcoverLabel, useT } from "../i18n";
import { useFmt, type Fmt } from "../lib/format";
import { Chip } from "./common";
import { Icon } from "./icons";
import { compass } from "../lib/geo";
import { cancelHindcast, clearForecast, runForecast, runHindcast } from "../model/actions";
import { FORECAST_RAMP, ROS_STOPS, VERIFY_COLORS, isochroneStep } from "../map/overlays";
import type { HindcastPoint } from "../model/client";

/** Front speed in m/h, readable at every scale. */
export function fmtRos(fmt: Fmt, mh: number): string {
  if (fmt.speedUnit === "mph") {
    const mph = mh / 1609.34;
    return mph >= 1 ? `${fmt.num(mph, 1)} mph` : `${fmt.num(mh / 20.1168)} ch/h`;
  }
  return mh >= 1000 ? `${fmt.num(mh / 1000, 1)} km/h` : `${fmt.num(mh)} m/h`;
}

const rgb = (c: readonly number[]) => `rgb(${c.join(",")})`;

export function FrontSpeedCard() {
  const f = useStore((s) => s.front);
  const on = useStore((s) => s.layers.ros.on);
  const fmt = useFmt();
  const t = useT();
  const n = f?.vectors.length ?? 0;
  return (
    <div className="card" data-card="front">
      <h3>
        <Icon name="route" /> {t("front_speed")} <span className="sub">{t("last_12h")}</span>
        <span className="right-x">
          <Chip p="derived" title="Distance each stretch of today's edge advanced in the last 12 h, from the satellite-derived arrival-time grid" />
        </span>
      </h3>
      {n ? (
        <div className="tiles">
          <div className="tile">
            <div className="lbl">{t("fs_fastest")}</div>
            <div className="val">{fmtRos(fmt, f!.max)}</div>
          </div>
          <div className="tile">
            <div className="lbl">{t("fs_typical")}</div>
            <div className="val">{fmtRos(fmt, f!.median)}</div>
            <div className="hint">p90 {fmtRos(fmt, f!.p90)}</div>
          </div>
          <div className="tile">
            <div className="lbl">{t("fs_heading")}</div>
            <div className="val">{f!.bearing != null ? compass(f!.bearing) : "—"}</div>
            <div className="hint">{f!.bearing != null ? `${Math.round(f!.bearing)}°` : ""}</div>
          </div>
        </div>
      ) : (
        <p className="note" style={{ marginTop: 0 }}>
          {t("fs_still")}
        </p>
      )}
      <div className="card-foot">
        <button className={`btn sm ${on ? "on" : ""}`} onClick={() => useStore.getState().setLayer("ros", { on: !on })} aria-pressed={on}>
          <Icon name="route" size={13} /> {on ? t("fs_hide") : t("fs_show")}
        </button>
        {on && (
          <span className="ramp-legend" aria-label="Arrow colour scale">
            <i style={{ background: `linear-gradient(90deg,${ROS_STOPS.map((s) => s[1]).join(",")})` }} />
            <span>{fmtRos(fmt, 0)}</span>
            <span>{fmtRos(fmt, 3000)}+</span>
          </span>
        )}
      </div>
    </div>
  );
}

function SkillBar({ label, v, color, best }: { label: string; v: number; color: string; best: boolean }) {
  return (
    <div className="skill-row">
      <span>{label}</span>
      <span className="skill-bar">
        <i style={{ width: `${Math.round(v * 100)}%`, background: color }} />
      </span>
      <b style={{ color: best ? "var(--text)" : "var(--muted)" }}>{v.toFixed(2)}</b>
    </div>
  );
}

export function ForecastCard() {
  const b = useStore((s) => s.bundle)!;
  const fc = useStore((s) => s.forecast);
  const horizon = useStore((s) => s.forecastHorizon);
  const view = useStore((s) => s.forecastView);
  const layerOn = useStore((s) => s.layers.forecast.on);
  const info = useStore((s) => s.modelInfo);
  const time = useQuantTime(300);
  const fmt = useFmt();
  const t = useT();
  const r = fc?.status === "done" ? fc.result : undefined;
  const cellHa = b.arrival.cellHa;
  const atIssue = fc && Math.abs(fc.issue - time) < 600;
  const [, tEnd] = timeRange(b);
  const step = isochroneStep(fc?.horizonH ?? horizon);
  const unverifiable = r && r.skill == null;
  return (
    <div className="card" data-card="forecast">
      <h3>
        <Icon name="trend" /> {t("fc_title")}
        <span className="right-x">
          <Chip p="model" />
        </span>
      </h3>
      <div className="fc-controls">
        <div className="seg" role="group" aria-label={t("fc_horizon")}>
          {[6, 12, 24].map((h) => (
            <button key={h} className={horizon === h ? "on" : ""} onClick={() => useStore.getState().set({ forecastHorizon: h })} aria-pressed={horizon === h}>
              {h} h
            </button>
          ))}
        </div>
        <button className="btn sm primary" onClick={() => runForecast()} disabled={fc?.status === "running"} data-action="forecast">
          <Icon name="play" size={12} /> {fc && !atIssue ? t("fc_reissue") : t("fc_run")}
        </button>
      </div>
      {!fc && <p className="note">{t("fc_intro")}</p>}
      {fc?.status === "running" && (
        <p className="note" aria-live="polite">
          <span className="spinner" /> {t("fc_running")} {fmt.dateTime(fc.issue)}…
        </p>
      )}
      {fc?.status === "error" && <p className="note">{fc.error}</p>}
      {r && (
        <>
          <p className="fc-when">
            {t("fc_issued")} <b>{fmt.dateTime(r.issue)}</b> → <b>{fmt.dateTime(r.issue + r.horizonH * 3600)}</b>
            {!layerOn && (
              <button className="linkish" onClick={() => useStore.getState().setLayer("forecast", { on: true })}>
                {t("fc_show_layer")}
              </button>
            )}
          </p>
          {!r.calib.ok ? (
            // nothing to fit the model to: say so instead of showing a forecast of zero
            <p className="note" data-fc="unfit">
              {t(r.issue - b.arrival.sorted[0] < r.calib.windowH * 3600 ? "fc_too_young" : "fc_no_front")}
            </p>
          ) : r.calib.k === 0 ? (
            <p className="note">{t("fc_no_growth")}</p>
          ) : null}
        </>
      )}
      {r?.calib.ok && (
        <>
          <div className="tiles">
            <div className="tile">
              <div className="lbl">{t("fc_predicted")}</div>
              <div className="val">+{fmt.area(r.predictedCells * cellHa)}</div>
              <div className="hint">
                <Chip p="model" />
              </div>
            </div>
            <div className="tile">
              <div className="lbl">{t("fc_observed")}</div>
              <div className="val">{r.observedCells != null ? `+${fmt.area(r.observedCells * cellHa)}` : "—"}</div>
              <div className="hint">{r.observedCells != null ? <Chip p="derived" /> : t("fc_not_yet")}</div>
            </div>
            <div className="tile">
              <div className="lbl">{t("fc_head")}</div>
              <div className="val">{fmtRos(fmt, r.headRos)}</div>
              <div className="hint">{t("fc_calibrated")}</div>
            </div>
          </div>
          {r.skill && r.skillRef && (
            <div className="skill" data-skill={r.skill.sorensen.toFixed(3)}>
              <div className="skill-h">
                {t("fc_skill")}{" "}
                <span className="muted" title="Sørensen–Dice overlap of forecast and observed new growth (1 = perfect, 0 = no overlap). Area burned before the forecast is excluded.">
                  (Sørensen, {t("fc_new_growth")})
                </span>
              </div>
              <SkillBar label={t("fc_model")} v={r.skill.sorensen} color="var(--chip-model)" best={r.skill.sorensen >= r.skillRef.sorensen} />
              <SkillBar label={t("fc_baseline")} v={r.skillRef.sorensen} color="var(--muted)" best={r.skillRef.sorensen > r.skill.sorensen} />
              <div className="hint muted">
                {t("fc_hit_rate")} {Math.round(r.skill.pod * 100)}% · {t("fc_false_alarms")} {Math.round(r.skill.far * 100)}%
              </div>
            </div>
          )}
          {unverifiable && <p className="note">{r.issue + r.horizonH * 3600 > tEnd ? t("fc_future") : t("fc_not_verifiable")}</p>}
          <div className="card-foot">
            <div className="seg" role="group" aria-label={t("fc_view")}>
              <button className={view === "forecast" ? "on" : ""} onClick={() => useStore.getState().set({ forecastView: "forecast" })}>
                {t("fc_view_forecast")}
              </button>
              <button className={view === "verify" ? "on" : ""} disabled={!r.skill} onClick={() => useStore.getState().set({ forecastView: "verify" })} data-action="verify">
                {t("fc_view_verify")}
              </button>
            </div>
            {r.issue + r.horizonH * 3600 <= tEnd && (
              <button
                className="btn sm"
                onClick={() => {
                  const st = useStore.getState();
                  st.set({ playing: false });
                  st.setTime(r.issue + r.horizonH * 3600);
                }}
              >
                {t("fc_jump")} +{r.horizonH} h
              </button>
            )}
            <button className="btn sm" onClick={clearForecast} aria-label={t("fc_clear")} title={t("fc_clear")}>
              <Icon name="x" size={12} />
            </button>
          </div>
          {view === "forecast" ? (
            <div className="ramp-legend wide">
              <i style={{ background: `linear-gradient(90deg,${FORECAST_RAMP.map((s) => `rgb(${s[1]},${s[2]},${s[3]})`).join(",")})` }} />
              <span>+0 h</span>
              <span>{t("fc_lines_every")} {step} h</span>
              <span>+{r.horizonH} h</span>
            </div>
          ) : (
            <div className="legend-inline">
              <span>
                <i style={{ background: rgb(VERIFY_COLORS.hit) }} /> {t("fc_hit")}
              </span>
              <span>
                <i style={{ background: rgb(VERIFY_COLORS.miss) }} /> {t("fc_miss")}
              </span>
              <span>
                <i style={{ background: rgb(VERIFY_COLORS.falseAlarm) }} /> {t("fc_fa")}
              </span>
            </div>
          )}
        </>
      )}
      <Hindcast />
      <p className="note">
        {t("fc_method")}
        {info && !info.dem ? ` ${t("fc_no_dem")}` : ""}
      </p>
    </div>
  );
}

function Hindcast() {
  const b = useStore((s) => s.bundle)!;
  const h = useStore((s) => s.hindcast);
  const t = useT();
  const fmt = useFmt();
  const [t0, t1] = timeRange(b);
  const pts = h?.points ?? [];
  const summary = useMemo(() => {
    if (!pts.length) return null;
    const mean = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length;
    return {
      model: mean(pts.map((p) => p.sorensen)),
      ref: mean(pts.map((p) => p.sorensenRef)),
      better: pts.filter((p) => p.sorensen > p.sorensenRef).length,
    };
  }, [pts]);
  return (
    <div className="hindcast" data-hindcast={h?.status ?? "idle"}>
      <div className="skill-h">
        {t("hc_title")}
        {!h || h.status !== "running" ? (
          <button className="btn sm" onClick={() => runHindcast(24, 12)} data-action="hindcast">
            {h ? t("hc_rerun") : t("hc_run")}
          </button>
        ) : (
          <button className="btn sm" onClick={cancelHindcast}>
            {t("hc_stop")} · {h.done}/{h.total || "…"}
          </button>
        )}
      </div>
      {!h && <p className="note" style={{ marginTop: 2 }}>{t("hc_intro")}</p>}
      {h && (
        <>
          <HindcastChart pts={pts} t0={t0} t1={t1} fmt={fmt} />
          {summary && (
            <p className="note" style={{ marginTop: 4 }} data-summary={`${summary.model.toFixed(3)}|${summary.ref.toFixed(3)}`}>
              {t("hc_mean")} <b style={{ color: "var(--chip-model)" }}>{summary.model.toFixed(2)}</b> {t("hc_vs")} {summary.ref.toFixed(2)} · {t("hc_better")} {summary.better}/{pts.length}
            </p>
          )}
        </>
      )}
    </div>
  );
}

function HindcastChart({ pts, t0, t1, fmt }: { pts: HindcastPoint[]; t0: number; t1: number; fmt: Fmt }) {
  const W = 300;
  const H = 86;
  const x = (tt: number) => 4 + ((tt - t0) / Math.max(1, t1 - t0)) * (W - 8);
  const y = (v: number) => H - 14 - v * (H - 22);
  const go = (p: HindcastPoint) => {
    const st = useStore.getState();
    st.set({ playing: false });
    st.setTime(p.issue);
    runForecast(p.issue, 24);
  };
  return (
    <svg className="hc-chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Forecast skill per issue time">
      {[0, 0.5, 1].map((v) => (
        <g key={v}>
          <line x1={4} x2={W - 4} y1={y(v)} y2={y(v)} className="grid" />
          <text x={W - 4} y={y(v) - 2} textAnchor="end" className="ax">
            {v}
          </text>
        </g>
      ))}
      {pts.map((p) => (
        <g key={p.issue} className="hc-pt" onClick={() => go(p)}>
          <title>
            {fmt.dateTime(p.issue)}: model {p.sorensen.toFixed(2)}, baseline {p.sorensenRef.toFixed(2)}
          </title>
          <line x1={x(p.issue)} x2={x(p.issue)} y1={y(p.sorensen)} y2={y(p.sorensenRef)} className={p.sorensen >= p.sorensenRef ? "up" : "down"} />
          <circle cx={x(p.issue)} cy={y(p.sorensenRef)} r={2.2} className="ref" />
          <circle cx={x(p.issue)} cy={y(p.sorensen)} r={3} className="mod" />
          <rect x={x(p.issue) - 4} y={0} width={8} height={H} fill="transparent" />
        </g>
      ))}
      <text x={4} y={H - 2} className="ax">
        {fmt.dayShort(t0)}
      </text>
      <text x={W - 4} y={H - 2} textAnchor="end" className="ax">
        {fmt.dayShort(t1)}
      </text>
    </svg>
  );
}

export function LandcoverCard() {
  const b = useStore((s) => s.bundle)!;
  const on = useStore((s) => s.layers.landcover.on);
  const lang = useStore((s) => s.lang);
  const time = useQuantTime(3600);
  const fmt = useFmt();
  const t = useT();
  const lc = b.meta.landcover;
  const codes = b.landcover;
  // burned area by class up to the cursor
  const now = useMemo(() => {
    if (!codes) return null;
    const m = new Map<number, number>();
    const a = b.arrival.t;
    for (let i = 0; i < a.length; i++) if (a[i] <= time) m.set(codes[i], (m.get(codes[i]) ?? 0) + 1);
    return m;
  }, [b, codes, time]);
  if (!lc || !now) return null;
  const rows = lc.classes
    .map((c) => ({ ...c, nowHa: (now.get(c.code) ?? 0) * b.arrival.cellHa }))
    .filter((c) => c.burned_ha > 0)
    .sort((a, z) => z.burned_ha - a.burned_ha);
  const total = rows.reduce((s, c) => s + c.nowHa, 0);
  return (
    <div className="card" data-card="landcover">
      <h3>
        <Icon name="layers" /> {t("lc_title")} <span className="sub">{t("lc_by_cursor")}</span>
        <span className="right-x">
          <Chip p="external" title={lc.source} />
        </span>
      </h3>
      {total > 0 ? (
        <>
          <div className="stack" aria-hidden>
            {rows.map((c) => (
              <i key={c.code} style={{ width: `${(100 * c.nowHa) / total}%`, background: c.color }} title={landcoverLabel(lang, c.label)} />
            ))}
          </div>
          <div className="lc-rows">
            {rows.slice(0, 6).map((c) => (
              <div key={c.code} className="lc-row">
                <i style={{ background: c.color }} />
                <span>{landcoverLabel(lang, c.label)}</span>
                <b>{fmt.area(c.nowHa)}</b>
                <span className="muted">{total ? Math.round((100 * c.nowHa) / total) : 0}%</span>
              </div>
            ))}
          </div>
        </>
      ) : (
        <p className="note" style={{ marginTop: 0 }}>
          {t("lc_none")}
        </p>
      )}
      <div className="card-foot">
        <button className={`btn sm ${on ? "on" : ""}`} onClick={() => useStore.getState().setLayer("landcover", { on: !on })} aria-pressed={on}>
          <Icon name="layers" size={13} /> {on ? t("lc_hide") : t("lc_show")}
        </button>
        <span className="muted" style={{ fontSize: 11 }}>
          ESA WorldCover {lc.year}
        </span>
      </div>
    </div>
  );
}
