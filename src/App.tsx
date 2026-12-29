import { useEffect } from "react";
import { useStore, timeRange, type Mode } from "./store";
import { useT } from "./i18n";
import { TopBar } from "./ui/TopBar";
import { RightPanel } from "./ui/RightPanel";
import { Dock } from "./ui/Dock";
import { MapView } from "./map/MapView";
import { Modals } from "./ui/Modals";
import { Tour } from "./ui/Tour";
import { firstVisit, Guide } from "./ui/Guide";
import { Cinema, startCinema, stopCinema } from "./ui/Cinema";
import { loadIndex } from "./data/load";
import { selectIncident } from "./app-actions";
import { readUrl, syncUrl } from "./url";
import { passesWithFire } from "./data/analytics";
import { runForecast, useSpreadModel } from "./model/actions";
import { GlobeView } from "./globe/GlobeView";
import { RecordingPill } from "./ui/ExportMenu";
import { eventsForMode } from "./ui/events";

function usePlayback() {
  useEffect(() => {
    let raf = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const dt = Math.min(0.5, (now - last) / 1000); // keep the requested speed on slow devices; cap tab-switch jumps
      last = now;
      const s = useStore.getState();
      if (s.playing && s.bundle) {
        const [, t1] = timeRange(s.bundle);
        const next = s.time + dt * s.speed * 3600;
        if (next >= t1) {
          s.setTime(t1);
          s.set({ playing: false });
        } else s.setTime(next);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);
}

function useKeyboard() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA") return;
      const s = useStore.getState();
      if (e.key === "?" && !e.metaKey && !e.ctrlKey) {
        s.set({ panel: s.panel === "keys" ? null : "keys" });
        return;
      }
      if (s.panel || s.welcome) return; // dialogs handle their own keys
      const b = s.bundle;
      if (!b || s.globe) return; // the globe has its own keys
      const [t0, t1] = timeRange(b);
      const modes: Mode[] = ["incident", "drones", "resources"];
      switch (e.key) {
        case " ":
          e.preventDefault();
          if (!s.playing && s.time >= t1 - 60) s.setTime(t0);
          s.set({ playing: !s.playing });
          break;
        case "ArrowRight":
          if ((e.target as HTMLElement)?.getAttribute("role") === "slider") return;
          s.setTime(s.time + (e.shiftKey ? 86400 : 3600));
          break;
        case "ArrowLeft":
          if ((e.target as HTMLElement)?.getAttribute("role") === "slider") return;
          s.setTime(s.time - (e.shiftKey ? 86400 : 3600));
          break;
        case "1":
        case "2":
        case "3":
          s.set({ mode: modes[Number(e.key) - 1], follow: null });
          break;
        case ".":
        case ",": {
          const ps = passesWithFire(b);
          const p = e.key === "." ? ps.find((x) => x.t > s.time + 60) : [...ps].reverse().find((x) => x.t < s.time - 60);
          if (p) s.setTime(p.t);
          break;
        }
        case "[":
        case "]": {
          const evs = eventsForMode(b, s.mode, s.lang);
          const ev = e.key === "]" ? evs.find((x) => x.t > s.time + 60) : [...evs].reverse().find((x) => x.t < s.time - 60);
          if (ev) {
            s.setTime(ev.t);
            s.set({ selectedEvent: ev.t });
          }
          break;
        }
        case "r":
        case "R":
          s.set({ follow: null });
          s.flyTo({ bounds: b.meta.bbox, pitch: s.view3d ? 52 : 0, bearing: -12 });
          break;
        case "f":
        case "F":
          if (e.metaKey || e.ctrlKey || e.altKey) return;
          s.set({ playing: false, mode: "incident" });
          void runForecast();
          break;
        case "g":
        case "G":
          if (e.metaKey || e.ctrlKey || e.altKey || !s.worldPath) return;
          s.set({ globe: true, follow: null, playing: false });
          break;
        case "d":
        case "D":
          if (e.metaKey || e.ctrlKey || e.altKey) return;
          s.set({ view3d: !s.view3d });
          break;
        case "c":
        case "C":
          if (e.metaKey || e.ctrlKey || e.altKey) return;
          if (s.cinema) stopCinema();
          else startCinema();
          break;
        case "Escape":
          if (s.cinema) return stopCinema();
          s.set({ follow: null, cameraOpen: false, panel: null, sheetOpen: false });
          break;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}

export function App() {
  const bundle = useStore((s) => s.bundle);
  const loading = useStore((s) => s.loading);
  const error = useStore((s) => s.error);
  const toast = useStore((s) => s.toast);
  const theme = useStore((s) => s.theme);
  const globe = useStore((s) => s.globe);
  const lang = useStore((s) => s.lang);
  const cinema = useStore((s) => s.cinema);
  const t = useT();
  usePlayback();
  useKeyboard();
  useSpreadModel();

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.documentElement.lang = lang;
  }, [theme, lang]);

  useEffect(() => {
    const url = readUrl();
    useStore.getState().set({
      lang: url.lang ?? (navigator.language.startsWith("pt") ? "pt" : navigator.language.startsWith("es") ? "es" : "en"),
      units: url.units ?? "metric",
      tz: url.tz ?? "local",
      theme: url.theme ?? (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"),
      mode: url.mode ?? "incident",
    });
    loadIndex()
      .then(({ incidents: idx, world, updated }) => {
        // a bare visit opens on the Earth (every fire on the planet this week) when the global
        // scan is in the build; a shared link opens its incident
        const known = url.incident && idx.some((i) => i.id === url.incident);
        const globe = !!world && (url.globe || (!known && !url.tour));
        useStore.getState().set({ index: idx, worldPath: world, liveUpdated: updated, globe });
        if (!known && !url.tour && firstVisit()) useStore.getState().set({ welcome: true });
        if (globe && !known) return;
        const id = known ? url.incident : idx.find((i) => i.id === "park-2024")?.id ?? idx[0]?.id;
        if (id) return selectIncident(id, url).then(() => url.tour && useStore.getState().set({ tour: 0 }));
      })
      .catch((e) => useStore.getState().set({ error: String(e) }));
  }, []);

  // keep the address bar in sync, a few times a second at most
  useEffect(() => {
    let tm: ReturnType<typeof setTimeout> | undefined;
    return useStore.subscribe((s, p) => {
      if (s.time === p.time && s.mode === p.mode && s.incidentId === p.incidentId && s.lang === p.lang && s.globe === p.globe && s.forecast === p.forecast) return;
      clearTimeout(tm);
      tm = setTimeout(syncUrl, 400);
    });
  }, []);

  useEffect(() => {
    if (bundle) document.title = `${bundle.meta.name} · Emberline`;
  }, [bundle]);

  return (
    <div className={`app ${cinema ? "cinema" : ""}`}>
      {/* the replay sits under the Earth view; keep focus and screen readers out of it while the globe is up */}
      <div className="replay" inert={globe}>
        <TopBar />
        {bundle && (
          <main className="main">
            <div className="left">
              <MapView />
              <Dock />
            </div>
            <RightPanel />
          </main>
        )}
      </div>
      <GlobeView />
      {(loading != null || (!bundle && !error)) && (
        <div className="loading" aria-live="polite">
          <div className="ld-embers" aria-hidden="true">
            {Array.from({ length: 16 }, (_, i) => (
              <i key={i} style={{ left: `${(i * 61.8) % 100}%`, animationDelay: `${-((i * 0.77) % 6)}s`, animationDuration: `${4.5 + ((i * 1.3) % 4)}s` }} />
            ))}
          </div>
          <div className="box">
            <svg className="ld-logo" width="64" height="64" viewBox="0 0 32 32" aria-hidden="true">
              <path d="M3 26 L12 10 L17 18 L21 13 L29 26 Z" fill="#f2691b" />
              <path d="M3 26 L12 10 L15 15 L10 26 Z" fill="#8f2606" opacity=".6" />
            </svg>
            <div className="ld-name">Emberline</div>
            <div className="ld-msg">{t("loading")}…</div>
            <div className="pbar">
              <i style={{ width: `${Math.round((loading ?? 0.05) * 100)}%` }} />
            </div>
          </div>
        </div>
      )}
      {error && (
        <div className="loading">
          <div className="box">
            <b>{t("load_fail")}</b>
            <p className="muted">{error}</p>
          </div>
        </div>
      )}
      <Modals />
      <RecordingPill />
      <Cinema />
      <Tour />
      <Guide />
      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}
