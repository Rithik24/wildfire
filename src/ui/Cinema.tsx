// Cinema mode: the interface steps aside, the fire plays through in about eighty seconds, and the
// camera drifts around it (the camera itself is in MapView's frame loop). Captions carry the time,
// the size and the moments that mattered.

import { useEffect, useRef, useState } from "react";
import { timeRange, useStore } from "../store";
import { useT } from "../i18n";
import { useFmt } from "../lib/format";
import { areaAt } from "../data/analytics";
import { eventsForMode } from "./events";
import { Icon } from "./icons";

const RUN_S = 80;
let before: { speed: number; mode: ReturnType<typeof useStore.getState>["mode"] } | null = null;

export function startCinema() {
  const s = useStore.getState();
  const b = s.bundle;
  if (!b || s.cinema) return;
  before = { speed: s.speed, mode: s.mode };
  const [t0, t1] = timeRange(b);
  const first = Math.max(t0, Date.parse(b.meta.stats.first_detection) / 1000 - 3600);
  // most of a fire is a long quiet tail: play until nearly all of it has burned
  const total = areaAt(b, t1);
  let end = t1;
  for (let t = first; t < t1; t += 3600)
    if (areaAt(b, t) > total * 0.985) {
      end = Math.min(t1, t + 12 * 3600);
      break;
    }
  const speed = Math.max(0.4, (end - first) / 3600 / RUN_S);
  if (s.time > end - 7200 || s.time < first) s.setTime(first);
  s.set({ cinema: true, panel: null, cameraOpen: false, follow: null, compare: null, sheetOpen: false, tour: null, mode: "incident", view3d: true, speed, playing: true, hover: null });
}

export function stopCinema() {
  const s = useStore.getState();
  if (!s.cinema) return;
  s.set({ cinema: false, playing: false, speed: before?.speed ?? 3, mode: before?.mode ?? s.mode });
  const b = s.bundle;
  if (b) setTimeout(() => useStore.getState().flyTo({ bounds: b.meta.bbox, pitch: 52, bearing: -12, duration: 1800 }), 350);
}

export function Cinema() {
  const on = useStore((s) => s.cinema);
  return on ? <Film /> : null;
}

function Film() {
  const b = useStore((s) => s.bundle)!;
  const lang = useStore((s) => s.lang);
  const playing = useStore((s) => s.playing);
  const t = useStore((s) => Math.floor(s.time / 300) * 300);
  const tr = useT();
  const fmt = useFmt();
  const [idle, setIdle] = useState(false);
  const exit = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    exit.current?.focus({ preventScroll: true });
    let tm = setTimeout(() => setIdle(true), 2600);
    const wake = () => {
      setIdle(false);
      clearTimeout(tm);
      tm = setTimeout(() => setIdle(true), 2600);
    };
    for (const e of ["pointermove", "pointerdown", "keydown"]) window.addEventListener(e, wake);
    return () => {
      clearTimeout(tm);
      for (const e of ["pointermove", "pointerdown", "keydown"]) window.removeEventListener(e, wake);
    };
  }, []);
  const [t0, t1] = timeRange(b);
  const speed = useStore((s) => s.speed);
  // the latest big moment stays up for about seven seconds of film
  const now = eventsForMode(b, "incident", lang).filter((e) => e.major && e.t <= t && t - e.t < speed * 3600 * 7).at(-1);
  const day = Math.floor((t - Date.parse(b.meta.stats.first_detection) / 1000) / 86400) + 1;
  return (
    <div role="region" aria-label={tr("cinema")} className={`film ${idle && playing ? "idle" : ""}`}>
      <div className="film-bar top" />
      <div className="film-bar bottom" />
      <div className="film-title">
        <b>{b.meta.name}</b>
        <span>{b.meta.region}</span>
      </div>
      {now && (
        <div className="film-event" key={now.t + now.title}>
          <b>{now.title}</b>
          <span>{now.detail}</span>
        </div>
      )}
      <div className="film-low">
        <div className="film-when">
          <span className="d">{day >= 1 ? tr("cin_day").replace("{n}", String(day)) : ""}</span>
          <span className="t">{fmt.dateTime(t)}</span>
        </div>
        <div className="film-area">
          <span className="n">{fmt.num(fmt.areaVal(areaAt(b, t)))}</span>
          <span className="u">
            {fmt.areaUnit} {tr("cin_burned")}
          </span>
        </div>
      </div>
      <div className="film-line" aria-hidden="true">
        <i style={{ width: `${((t - t0) / (t1 - t0)) * 100}%` }} />
      </div>
      <div className="film-ctl">
        <button onClick={() => useStore.getState().set({ playing: !playing })} aria-label={tr(playing ? "pause" : "play")}>
          <Icon name={playing ? "pause" : "play"} size={16} />
        </button>
        <button onClick={stopCinema} ref={exit} aria-label={tr("cin_exit")} data-action="cinema-exit">
          <Icon name="x" size={16} /> <span>{tr("cin_exit")}</span>
        </button>
      </div>
    </div>
  );
}
