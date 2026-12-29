import { useState } from "react";
import type maplibregl from "maplibre-gl";
import { useStore, timeRange } from "../store";
import { useT } from "../i18n";
import { useFmt } from "../lib/format";
import { Dropdown } from "./common";
import { Icon } from "./icons";
import { shareUrl } from "../url";
import { burnedAreaGeoJSON, detectionsCSV, download, forecastGeoJSON, perimetersGeoJSON, recordTimelapse, snapshotPNG, videoMime, type Recording } from "../lib/export";

const stamp = (t: number) => new Date(t * 1000).toISOString().slice(0, 16).replace(/[-:]/g, "").replace("T", "-") + "Z";
const getMap = () => (window as unknown as { __map?: maplibregl.Map }).__map;

/** Share & export: a link to this exact view, and every layer of the replay as a file. */
export function ExportMenu() {
  const t = useT();
  const fmt = useFmt();
  const hasForecast = useStore((s) => s.forecast?.status === "done");
  const run = (fn: () => void | Promise<void>, close: () => void) => {
    close();
    Promise.resolve()
      .then(fn)
      .catch((e) => useStore.getState().showToast(String((e as Error).message ?? e)));
  };
  return (
    <Dropdown
      guide="share"
      align="right"
      button={
        <>
          <Icon name="share" size={15} />
          <span className="lbl">{t("share")}</span>
          <Icon name="chev" size={12} />
        </>
      }
    >
      {(close) => (
        <>
          <button
            className="mi"
            data-action="share-link"
            onClick={() =>
              run(() => {
                const url = shareUrl();
                return navigator.clipboard?.writeText(url).then(
                  () => useStore.getState().showToast(t("link_copied")),
                  () => useStore.getState().showToast(url),
                );
              }, close)
            }
          >
            <Icon name="share" size={14} /> {t("ex_link")}
          </button>
          <hr />
          <div className="mh">{t("ex_pictures")}</div>
          <button
            className="mi"
            data-action="export-png"
            onClick={() =>
              run(async () => {
                const s = useStore.getState();
                const map = getMap();
                if (!map || !s.bundle) return;
                download(`${s.bundle.meta.id}-${stamp(s.time)}.png`, await snapshotPNG(map, s.bundle, s.time, fmt, t("ex_burned_word")));
              }, close)
            }
          >
            <Icon name="camera" size={14} /> {t("ex_png")}
          </button>
          <button className="mi" data-action="export-video" onClick={() => run(() => useStore.getState().set({ panel: "record", playing: false }), close)}>
            <Icon name="play" size={14} /> {t("ex_video")}…
          </button>
          <div className="mh">{t("ex_data")}</div>
          <button
            className="mi"
            data-action="export-burned"
            onClick={() =>
              run(() => {
                const s = useStore.getState();
                if (s.bundle) download(`${s.bundle.meta.id}-burned-${stamp(s.time)}.geojson`, JSON.stringify(burnedAreaGeoJSON(s.bundle, s.time)), "application/geo+json");
              }, close)
            }
          >
            <Icon name="flame" size={14} /> {t("ex_burned")}
          </button>
          <button
            className="mi"
            data-action="export-perimeters"
            onClick={() =>
              run(() => {
                const s = useStore.getState();
                if (s.bundle) download(`${s.bundle.meta.id}-daily-perimeters.geojson`, JSON.stringify(perimetersGeoJSON(s.bundle)), "application/geo+json");
              }, close)
            }
          >
            <Icon name="route" size={14} /> {t("ex_perims")}
          </button>
          <button
            className="mi"
            data-action="export-forecast"
            disabled={!hasForecast}
            title={hasForecast ? undefined : t("ex_forecast_none")}
            onClick={() =>
              run(() => {
                const s = useStore.getState();
                const f = s.forecast?.result;
                if (s.bundle && f) download(`${s.bundle.meta.id}-forecast-${stamp(f.issue)}-${f.horizonH}h.geojson`, JSON.stringify(forecastGeoJSON(s.bundle, f, f.horizonH > 12 ? 3 : 1)), "application/geo+json");
              }, close)
            }
          >
            <Icon name="trend" size={14} /> {t("ex_forecast")}
          </button>
          <button
            className="mi"
            data-action="export-detections"
            onClick={() =>
              run(() => {
                const s = useStore.getState();
                if (s.bundle) download(`${s.bundle.meta.id}-viirs-detections-to-${stamp(s.time)}.csv`, detectionsCSV(s.bundle, s.time), "text/csv");
              }, close)
            }
          >
            <Icon name="sat" size={14} /> {t("ex_dets")}
          </button>
        </>
      )}
    </Dropdown>
  );
}

let active: Recording | null = null;

export function RecordDialog({ onClose }: { onClose: () => void }) {
  const t = useT();
  const fmt = useFmt();
  const [len, setLen] = useState(20);
  const [span, setSpan] = useState<"whole" | "cursor">("whole");
  const supported = !!videoMime();
  const start = () => {
    const s = useStore.getState();
    const map = getMap();
    if (!map || !s.bundle) return;
    const [t0, t1] = timeRange(s.bundle);
    const from = span === "whole" ? Math.max(t0, Date.parse(s.bundle.meta.stats.first_detection) / 1000 - 6 * 3600) : s.time;
    const back = s.time;
    onClose();
    try {
      active = recordTimelapse(map, s.bundle, from, t1, len, fmt, t("ex_burned_word"), (p) => useStore.getState().set({ recording: p }));
    } catch (e) {
      s.showToast((e as Error).message);
      return;
    }
    useStore.getState().set({ recording: 0 });
    const id = s.bundle.meta.id;
    active.done
      .then((blob) => {
        download(`${id}-timelapse.${blob.type.includes("mp4") ? "mp4" : "webm"}`, blob);
        useStore.getState().showToast(t("rec_saved"));
      })
      .catch(() => {})
      .finally(() => {
        active = null;
        useStore.getState().set({ recording: null });
        useStore.getState().setTime(back);
      });
  };
  return (
    <div className="rec">
      <h2>{t("rec_title")}</h2>
      <p className="muted">{t("rec_sub")}</p>
      {!supported && <p className="note">{t("rec_unsupported")}</p>}
      <div className="rec-row">
        <span className="lbl">{t("rec_len")}</span>
        <span className="seg">
          {[10, 20, 40].map((v) => (
            <button key={v} className={len === v ? "on" : ""} onClick={() => setLen(v)}>
              {v} s
            </button>
          ))}
        </span>
      </div>
      <div className="rec-row">
        <span className="lbl">{t("rec_range")}</span>
        <span className="seg">
          <button className={span === "whole" ? "on" : ""} onClick={() => setSpan("whole")}>
            {t("rec_whole")}
          </button>
          <button className={span === "cursor" ? "on" : ""} onClick={() => setSpan("cursor")}>
            {t("rec_from_cursor")}
          </button>
        </span>
      </div>
      <div className="rec-actions">
        <button className="btn" onClick={onClose}>
          {t("rec_cancel")}
        </button>
        <button className="btn primary" onClick={start} disabled={!supported} data-action="record-start">
          <Icon name="play" size={12} /> {t("rec_start")}
        </button>
      </div>
    </div>
  );
}

export function RecordingPill() {
  const p = useStore((s) => s.recording);
  const t = useT();
  if (p == null) return null;
  return (
    <div className="rec-pill" role="status">
      <span className="rec-dot" /> {t("rec_recording")} {Math.round(p * 100)}%
      <span className="rec-bar">
        <i style={{ width: `${p * 100}%` }} />
      </span>
      <button className="btn sm" onClick={() => active?.cancel()} data-action="record-cancel">
        {t("rec_cancel")}
      </button>
    </div>
  );
}
