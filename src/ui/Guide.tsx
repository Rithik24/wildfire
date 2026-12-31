// The newcomer tour: a welcome dialog, then a spotlight that walks across the real interface. Each
// stop puts the app in the state it describes, says what the part is and what it is good for.
// (The story of a single fire is a separate thing: see Tour.tsx.)

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { DEFAULT_LAYERS, timeRange, useStore, type Mode } from "../store";
import { useT, type Lang } from "../i18n";
import { defaultTime, selectIncident } from "../app-actions";
import { runForecast } from "../model/actions";
import { observedUntil } from "../model/client";
import { frontGeometry } from "../data/analytics";
import { Icon } from "./icons";
import { Chip } from "./common";
import { BY_HAND, GUIDE, type StepId } from "./guide-text";

const SEEN = "emberline.welcome";
export function firstVisit(): boolean {
  try {
    return !localStorage.getItem(SEEN);
  } catch {
    return false; // storage blocked: do not greet on every load
  }
}
function markSeen() {
  try {
    localStorage.setItem(SEEN, "1");
  } catch {
    /* fine */
  }
}

interface Step {
  id: StepId;
  /** first selector on screen wins; none: the card sits in the middle */
  at: string[];
  icon: Parameters<typeof Icon>[0]["name"];
  globe?: boolean;
  mode?: Mode;
  /** part of the right-hand panel (a drawer on small screens) */
  panel?: boolean;
  setup?: () => void;
  /** hidden on phones */
  wide?: boolean;
}

const st = () => useStore.getState();

/** The big day, a few hours before the peak: the most legible moment of any fire. */
function bigMoment(): number {
  const b = st().bundle!;
  return Math.min(defaultTime(b), timeRange(b)[1] - 600);
}

function flyToHead(zoomBy = 0, pitch = 58) {
  const b = st().bundle!;
  const head = frontGeometry(b, bigMoment()).head ?? b.meta.center;
  const zoom = Math.max(9.6, 12.6 - Math.log2(Math.max(1, b.meta.stats.area_ha / 2000)) / 2);
  st().flyTo({ center: head, zoom: zoom + zoomBy, pitch, bearing: -18, duration: 2400 });
}

const STEPS: Step[] = [
  { id: "earth", icon: "globe", at: [".globe-panel"], globe: true },
  { id: "week", icon: "play", at: [".globe-player"], globe: true, setup: () => window.dispatchEvent(new CustomEvent("emberline:globe-play")) },
  { id: "map", icon: "flame", at: [".map-wrap"], mode: "incident", setup: () => (st().setTime(bigMoment()), st().flyTo({ fire: true, duration: 2600 })) },
  {
    id: "time",
    icon: "clock",
    at: [".timeline"],
    mode: "incident",
    setup: () => {
      st().setTime(bigMoment() - 8 * 3600);
      st().set({ playing: true, speed: 1 });
    },
  },
  { id: "events", icon: "calendar", at: [".events"], mode: "incident", wide: true },
  { id: "now", icon: "flame", at: ['[data-card="now"]'], mode: "incident", panel: true, setup: () => st().setTime(bigMoment()) },
  { id: "charts", icon: "chart", at: [".charts"], mode: "incident" },
  { id: "layers", icon: "layers", at: ['[data-card="layers"]'], mode: "incident", panel: true },
  { id: "weather", icon: "wind", at: ['[data-card="weather"]'], mode: "incident", panel: true },
  {
    id: "forecast",
    icon: "trend",
    at: ['[data-card="forecast"]'],
    mode: "incident",
    panel: true,
    setup: () => {
      const b = st().bundle!;
      // the model is fitted to the 12 h before it is issued, and scored on the 12 h after
      const t = Math.max(bigMoment() - 6 * 3600, b.arrival.sorted[0] + 13 * 3600);
      st().setTime(Math.min(t, observedUntil(b) - 12.2 * 3600));
      if (st().forecast?.status !== "done") void runForecast(undefined, 12);
    },
  },
  { id: "drones", icon: "drone", at: ['[data-card="fleet"]'], mode: "drones", panel: true, setup: () => (st().setTime(bigMoment() + 3600), st().set({ selectedDrone: "UAV-02", cameraOpen: false }), flyToHead(1)) },
  { id: "camera", icon: "camera", at: [".cam"], mode: "drones", setup: () => (st().setTime(bigMoment() + 3600), st().set({ selectedDrone: "UAV-02", cameraOpen: true })) },
  { id: "response", icon: "plane", at: ['[data-card="units"]'], mode: "resources", panel: true, setup: () => (st().setTime(midday()), flyToHead(0)) },
  {
    id: "compare",
    icon: "compare",
    at: [".map-wrap"],
    mode: "incident",
    setup: () => {
      const b = st().bundle!;
      if (!b.meta.imagery) return;
      const layers = structuredClone(DEFAULT_LAYERS);
      for (const k of ["burned", "front", "detections", "smoke", "hotspots", "ops"] as const) layers[k].on = false;
      st().setTime(timeRange(b)[1]);
      st().set({ compare: 0.5, layers });
      st().flyTo({ bounds: b.meta.bbox, pitch: 35, bearing: 0, duration: 2000 });
    },
  },
  { id: "fires", icon: "pin", at: [".tb-incident"], mode: "incident", setup: () => st().setTime(bigMoment()) },
  { id: "share", icon: "share", at: ['[data-guide="share"]'], mode: "incident" },
  { id: "end", icon: "flame", at: [], mode: "incident", setup: () => st().flyTo({ fire: true, duration: 2400 }) },
];

/** Early afternoon on the day after the peak: aircraft are up. */
function midday(): number {
  const b = st().bundle!;
  const off = b.meta.utc_offset_h * 3600;
  const t = Math.floor((bigMoment() + off) / 86400) * 86400 - off + 14 * 3600;
  return Math.min(t, timeRange(b)[1] - 3600);
}

export function startGuide() {
  markSeen();
  st().set({ welcome: false, tour: null, guide: 0, panel: null, playing: false });
}

/** Open the story of the current fire (or of the Park Fire when none is open). */
export async function startStory() {
  markSeen();
  st().set({ welcome: false, guide: null, panel: null });
  if (!(await ensureFire())) return;
  st().set({ globe: false, tour: 0, playing: false });
}

async function ensureFire(): Promise<boolean> {
  if (st().bundle) return true;
  const idx = st().index;
  const id = idx.find((i) => i.id === "park-2024")?.id ?? idx[0]?.id;
  if (!id) return false;
  await selectIncident(id);
  return !!st().bundle;
}

export function Guide() {
  const i = useStore((s) => s.guide);
  const welcome = useStore((s) => s.welcome);
  if (welcome) return <Welcome />;
  return i == null ? null : <Walk i={i} />;
}

/* ---------- welcome ---------- */

function Welcome() {
  const t = useT();
  const lang = useStore((s) => s.lang);
  const bundle = useStore((s) => s.bundle);
  const ref = useRef<HTMLDivElement>(null);
  const close = useCallback(() => {
    markSeen();
    st().set({ welcome: false });
  }, []);
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    ref.current?.focus({ preventScroll: true });
    const k = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        close();
      }
      if (e.key === "Tab") trap(e, ref.current);
    };
    window.addEventListener("keydown", k, true);
    return () => {
      window.removeEventListener("keydown", k, true);
      prev?.focus?.({ preventScroll: true });
    };
  }, [close]);
  return (
    <div className="welcome-bg" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="welcome" role="dialog" aria-modal="true" aria-labelledby="welcome-h" tabIndex={-1} ref={ref}>
        <div className="wl-langs" role="group" aria-label={t("language")}>
          {(["en", "pt", "es"] as Lang[]).map((l) => (
            <button key={l} className={lang === l ? "on" : ""} aria-pressed={lang === l} onClick={() => st().set({ lang: l })}>
              {l === "en" ? "English" : l === "pt" ? "Português" : "Español"}
            </button>
          ))}
        </div>
        <Logo />
        <h2 id="welcome-h">{t("wl_title")}</h2>
        <p>{t("wl_body")}</p>
        <div className="wl-choices">
          <button className="wl-choice main" onClick={startGuide} data-action="guide-start">
            <Icon name="route" size={22} />
            <b>{t("wl_tour")}</b>
            <span>{t("wl_tour_sub")}</span>
          </button>
          <button className="wl-choice" onClick={() => void startStory()} data-action="story-start">
            <Icon name="play" size={22} />
            <b>{t("wl_story")}</b>
            <span>{t("wl_story_sub").replace("{f}", bundle?.meta.name ?? "Park Fire")}</span>
          </button>
          <button className="wl-choice" onClick={close} data-action="welcome-close">
            <Icon name="search" size={22} />
            <b>{t("wl_free")}</b>
            <span>{t("wl_free_sub")}</span>
          </button>
        </div>
        <p className="wl-note">
          <Icon name="alert" size={14} /> {t("wl_note")}
        </p>
      </div>
    </div>
  );
}

function Logo() {
  return (
    <svg className="wl-logo" width="54" height="54" viewBox="0 0 32 32" aria-hidden="true">
      <defs>
        <linearGradient id="wlg" x1="0" y1="1" x2="0" y2="0">
          <stop offset="0" stopColor="#d9480f" />
          <stop offset="1" stopColor="#ffc069" />
        </linearGradient>
      </defs>
      <path d="M3 26 L12 10 L17 18 L21 13 L29 26 Z" fill="url(#wlg)" />
      <path d="M3 26 L12 10 L15 15 L10 26 Z" fill="#9c2a07" opacity=".55" />
    </svg>
  );
}

/** Keep Tab inside the dialog. */
function trap(e: KeyboardEvent, el: HTMLElement | null) {
  const f = el?.querySelectorAll<HTMLElement>("button, a[href]");
  if (!f?.length) return;
  const a = document.activeElement;
  const first = f[0];
  const last = f[f.length - 1];
  if (e.shiftKey && (a === first || a === el)) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && a === last) {
    e.preventDefault();
    first.focus();
  }
}

/* ---------- the walk ---------- */

/** Scroll the target into view, to a place where the card fits beside it. */
function showBoth(el: HTMLElement, card: HTMLElement | null) {
  const gap = 24;
  const fits = () => {
    const r = el.getBoundingClientRect();
    const w = (card?.offsetWidth ?? 0) + gap;
    const h = (card?.offsetHeight ?? 0) + gap;
    if (r.top >= h || innerHeight - r.bottom >= h) return true;
    // a phone never has room at the side; a panel still sliding in would look as if it did
    return innerWidth >= 760 && (r.left >= w || innerWidth - r.right >= w);
  };
  for (const block of ["center", "end", "start"] as const) {
    el.scrollIntoView({ block, behavior: "auto" });
    if (fits()) return;
  }
  // too tall for both: its top stays in view and the card sits over the end
}

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

function Walk({ i }: { i: number }) {
  const t = useT();
  const lang = useStore((s) => s.lang);
  const ready = useStore((s) => (s.index.length ? 1 : 0));
  const loading = useStore((s) => s.loading != null);
  const phone = innerWidth < 760;
  const steps = useMemo(() => {
    const world = !!st().worldPath;
    return STEPS.filter((s) => (!s.globe || world) && !(s.wide && phone));
  }, [phone, ready]);
  const k = Math.min(i, steps.length - 1);
  const step = steps[k];
  const card = useRef<HTMLDivElement>(null);
  const mask = useRef<HTMLDivElement>(null);
  const ring = useRef<HTMLDivElement>(null);
  const [stageFor, setStageFor] = useState<StepId | null>(null); // the stop whose stage is set
  const settled = stageFor === step.id;
  const lastBox = useRef<Box | null>(null);
  const before = useRef<{ layers: ReturnType<typeof st>["layers"]; speed: number } | null>(null);
  before.current ??= { layers: st().layers, speed: st().speed };

  const quit = useCallback(() => {
    const b = before.current;
    st().set({ guide: null, playing: false, compare: null, cameraOpen: false, sheetOpen: false, layers: b?.layers ?? st().layers, speed: b?.speed ?? 3 });
  }, []);
  const go = useCallback((n: number) => (n >= steps.length ? quit() : st().set({ guide: Math.max(0, n) })), [steps.length, quit]);

  // put the app into the state this stop talks about
  useEffect(() => {
    let off = false;
    let grow: ResizeObserver | undefined;
    (async () => {
      if (!step.globe && !(await ensureFire())) return;
      if (off) return;
      st().set({
        globe: !!step.globe,
        mode: step.mode ?? st().mode,
        playing: false,
        follow: null,
        compare: null,
        cameraOpen: false,
        panel: null,
        layers: structuredClone(before.current!.layers),
        sheetOpen: innerWidth <= 1180 && !!step.panel,
      });
      step.setup?.();
      await new Promise((r) => setTimeout(r, step.panel ? 280 : 60));
      if (off) return;
      const el = find(step.at);
      if (el && (step.panel || phone)) {
        showBoth(el, card.current);
        // a panel may grow when its results arrive
        let h = el.offsetHeight;
        grow = new ResizeObserver(() => {
          if (Math.abs(el.offsetHeight - h) < 24) return;
          h = el.offsetHeight;
          showBoth(el, card.current);
        });
        grow.observe(el);
      }
      setStageFor(step.id);
      card.current?.focus({ preventScroll: true });
    })();
    return () => {
      off = true;
      grow?.disconnect();
    };
  }, [step, phone]);

  // follow the target: it may move, load late, or resize
  useLayoutEffect(() => {
    let raf = 0;
    let key = "";
    const place = () => {
      raf = requestAnimationFrame(place);
      const c = card.current;
      if (!c || !mask.current || !ring.current) return;
      const W = innerWidth;
      const H = innerHeight;
      const el = settled ? find(step.at) : null;
      const r = el?.getBoundingClientRect();
      const pad = 6;
      // until the next stop is ready the spotlight waits where it was, then glides across
      const box: Box | null = !settled ? lastBox.current : r && r.width > 4 && r.height > 4 ? clip({ x: r.left - pad, y: r.top - pad, w: r.width + pad * 2, h: r.height + pad * 2 }, W, H) : null;
      const cw = c.offsetWidth;
      const ch = c.offsetHeight;
      if (settled) lastBox.current = box;
      const nk = [settled, box && [box.x, box.y, box.w, box.h].map(Math.round).join(), cw, ch, W, H].join("|");
      if (nk === key) return;
      key = nk;
      const b = box ?? { x: W / 2, y: H / 2, w: 0, h: 0 };
      const x2 = b.x + b.w;
      const y2 = b.y + b.h;
      mask.current.style.clipPath = `polygon(evenodd, 0 0, 100% 0, 100% 100%, 0 100%, 0 0, ${b.x}px ${b.y}px, ${x2}px ${b.y}px, ${x2}px ${y2}px, ${b.x}px ${y2}px, ${b.x}px ${b.y}px)`;
      Object.assign(ring.current.style, { left: `${b.x}px`, top: `${b.y}px`, width: `${b.w}px`, height: `${b.h}px`, opacity: settled && box ? "1" : "0" });
      const [x, y] = seat(box, cw, ch, W, H);
      c.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
      c.style.opacity = "1";
    };
    raf = requestAnimationFrame(place);
    return () => cancelAnimationFrame(raf);
  }, [step, settled]);

  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA" || st().panel) return;
      if (e.key === "Escape") quit();
      else if (e.key === "ArrowRight" || (e.key === "Enter" && e.target === card.current)) go(k + 1);
      else if (e.key === "ArrowLeft") go(k - 1);
      else return;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    window.addEventListener("keydown", on, true);
    return () => window.removeEventListener("keydown", on, true);
  }, [k, go, quit]);

  const w = GUIDE[lang][step.id];
  const hand = BY_HAND[lang][matchMedia("(pointer: coarse)").matches ? "touch" : "mouse"];
  const body = w.body.replace(/\{(\w+)\}/g, (_m, key: string) => hand[key] ?? "");
  const last = k === steps.length - 1;
  return (
    <div className={`guide ${step.globe ? "sky" : ""}`}>
      <div className="guide-mask" ref={mask} />
      <div className="guide-ring" ref={ring} />
      <div className="guide-card" ref={card} role="dialog" aria-labelledby="guide-h" aria-describedby="guide-d" tabIndex={-1} data-step={step.id} data-settled={settled}>
        <div className="gd-top">
          <span className="gd-icon">
            <Icon name={step.icon} size={18} />
          </span>
          <h3 id="guide-h">{w.title}</h3>
          <button className="icon-btn" onClick={quit} aria-label={t("gd_skip")} title={t("gd_skip")}>
            <Icon name="x" size={15} />
          </button>
        </div>
        <div id="guide-d" aria-live="polite">
          <p>{body}</p>
          {step.id === "now" && (
            <ul className="gd-chips">
              {(["real", "derived", "reported", "external", "model", "sim"] as const).map((p) => (
                <li key={p}>
                  <Chip p={p} /> {t(`gd_${p}`)}
                </li>
              ))}
            </ul>
          )}
          <p className="gd-use">
            <b>{t(last ? "gd_note" : "gd_use")}</b> {w.use}
          </p>
        </div>
        <div className="gd-bar" aria-hidden="true">
          <i style={{ width: `${((k + 1) / steps.length) * 100}%` }} />
        </div>
        <div className="gd-nav">
          <span className="n">
            {k + 1} / {steps.length}
          </span>
          {last ? (
            <button className="btn sm" onClick={() => (quit(), void startStory())}>
              <Icon name="play" size={11} /> {t("gd_story")}
            </button>
          ) : (
            k > 0 && (
              <button className="btn sm" onClick={() => go(k - 1)}>
                {t("back")}
              </button>
            )
          )}
          <button className="btn sm primary" onClick={() => go(k + 1)} disabled={loading} data-action="guide-next">
            {last ? t("gd_done") : t("next")}
          </button>
        </div>
      </div>
    </div>
  );
}

function find(sel: string[]): HTMLElement | null {
  for (const s of sel) {
    const el = document.querySelector<HTMLElement>(s);
    if (el && el.offsetParent !== null) return el;
  }
  return null;
}

function clip(b: Box, W: number, H: number): Box {
  const x = Math.max(4, b.x);
  const y = Math.max(4, b.y);
  return { x, y, w: Math.max(0, Math.min(W - 4, b.x + b.w) - x), h: Math.max(0, Math.min(H - 4, b.y + b.h) - y) };
}

/** Beside the target where there is most room; inside a corner of it when it fills the screen. */
function seat(b: Box | null, cw: number, ch: number, W: number, H: number): [number, number] {
  const m = 14;
  if (!b) return [(W - cw) / 2, (H - ch) / 2];
  const cx = (x: number) => Math.min(W - cw - m, Math.max(m, x));
  const cy = (y: number) => Math.min(H - ch - m, Math.max(m, y));
  if (W < 760) return [(W - cw) / 2, b.y >= ch + m * 2 ? Math.min(b.y - ch - m, H * 0.12) : H - ch - m];
  const room = { r: W - b.x - b.w - m * 2 - cw, l: b.x - m * 2 - cw, t: b.y - m * 2 - ch, b: H - b.y - b.h - m * 2 - ch };
  if (room.r >= 0 && b.w < W * 0.6) return [b.x + b.w + m, cy(b.y + b.h / 2 - ch / 2)];
  if (room.l >= 0) return [b.x - cw - m, cy(b.y + b.h / 2 - ch / 2)];
  if (room.t >= 0) return [cx(b.x + b.w / 2 - cw / 2), b.y - ch - m];
  if (room.b >= 0) return [cx(b.x + b.w / 2 - cw / 2), b.y + b.h + m];
  return [b.x + m * 2, cy(b.y + b.h - ch - m * 2)];
}
