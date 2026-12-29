import { usePhrase } from "../phrases";
import { useEffect, useRef, useState } from "react";
import { useStore } from "../store";
import { getSims } from "../sim/registry";
import type { IncidentBundle } from "../data/types";
import { activeHotspots, freshestNear, gridToLngLat, lngLatToGrid, windToward } from "../data/analytics";
import { daylight, sunPosition } from "../lib/sun";
import { compass, fmtLatLon, offset } from "../lib/geo";
import { DroneView, type Palette } from "../map/fx/droneView";
import { spreadModel } from "../model/client";
import type { DroneState } from "../sim/drones";
import { drawnDrones } from "../sim/visual";
import { Icon } from "./icons";
import { useFmt } from "../lib/format";
import { useT } from "../i18n";

const REDUCED = matchMedia("(prefers-reduced-motion: reduce)");

function loadImage(url: string): Promise<HTMLImageElement | null> {
  const img = new Image();
  img.crossOrigin = "anonymous";
  img.src = url;
  return img.decode().then(
    () => img,
    () => null,
  );
}

export function DroneCam() {
  const b = useStore((s) => s.bundle)!;
  const sel = useStore((s) => s.selectedDrone);
  const open = useStore((s) => s.cameraOpen);
  const mode = useStore((s) => s.mode);
  const fmt = useFmt();
  const t = useT();
  const w_ = usePhrase();
  const [pal, setPal] = useState<Palette>("ironbow");
  const [zoom, setZoom] = useState(1);
  const [full, setFull] = useState(false);
  const host = useRef<HTMLDivElement>(null);
  const hud = useRef<HTMLCanvasElement>(null);
  const live = useRef({ pal, zoom, fmt });
  live.current = { pal, zoom, fmt };
  const on = open && !!sel && mode === "drones";

  useEffect(() => {
    if (!on) return;
    const canvas = hud.current!;
    const ctx = canvas.getContext("2d")!;
    // a WebGL canvas cannot be reused after its context is released, so each mount makes its own
    const gl = document.createElement("canvas");
    gl.setAttribute("aria-hidden", "true");
    host.current!.prepend(gl);
    let view: DroneView | null = null;
    try {
      view = new DroneView(gl, b);
    } catch {
      /* no WebGL: the HUD still shows the telemetry */
    }
    let gone = false;
    let dirty = true;
    spreadModel(b).dem.then((d) => {
      if (gone) return;
      view?.setDem(d);
      dirty = true;
    });
    const c = b.meta.imagery?.corners;
    if (c) {
      Promise.all([loadImage(b.base + "s2_pre.jpg" + b.version), loadImage(b.base + "s2_post.jpg" + b.version)]).then(([pre, post]) => {
        if (gone) return;
        const [x0, y0] = lngLatToGrid(b, c[0][0], c[0][1]);
        const [x1, y1] = lngLatToGrid(b, c[2][0], c[2][1]);
        const { width: W, height: H } = b.arrival;
        view?.setImagery(pre, post, [x0 / W, y0 / H, (x1 - x0) / W, (y1 - y0) / H]);
        dirty = true;
      });
    }
    const { drones } = getSims(b);
    const di = drones.all(0).findIndex((d) => d.spec.id === sel);
    let raf = 0;
    let last = 0;
    let clock = 0;
    let key = "";
    let aim: [number, number] | null = null;

    const draw = (now: number) => {
      raf = requestAnimationFrame(draw);
      const st = useStore.getState();
      const { pal, zoom, fmt } = live.current;
      const cw = canvas.clientWidth;
      const ch = canvas.clientHeight;
      if (!cw || !ch) return;
      const k = [st.time, pal, zoom, cw, ch].join("|");
      // the picture moves by itself (flames, gimbal) unless motion is off or there is no GPU
      const soft = !!view?.software && st.fx !== "high";
      const still = REDUCED.matches || st.fxLevel === "simple" || (soft && !st.playing);
      if (still && k === key && !dirty) return;
      if (now - last < (soft ? 260 : 31)) return;
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      if (!still) clock += dt;
      key = k;
      dirty = false;

      const T = st.time;
      const d = drones.state(T, di);
      const pose = drawnDrones.get(sel!) ?? { pos: d.pos, alt: d.altAgl, heading: d.heading };
      // point the gimbal at the live edge beside the hot spot; without one, look ahead and down
      const at = d.targetPos ? freshestNear(b, d.targetPos, T, 2500) ?? d.targetPos : offset(pose.pos, 700, pose.heading);
      const g = lngLatToGrid(b, at[0], at[1]);
      aim = aim && Math.hypot(g[0] - aim[0], g[1] - aim[1]) * b.meta.grid.res_m < 6000 && st.playing ? [aim[0] + (g[0] - aim[0]) * 0.12, aim[1] + (g[1] - aim[1]) * 0.12] : g;
      const [gx, gy] = lngLatToGrid(b, pose.pos[0], pose.pos[1]);
      const sun = sunPosition(T, b.meta.center[0], b.meta.center[1]);
      const day = daylight(T, b.meta.center[0], b.meta.center[1]);
      const az = (sun.azimuth * Math.PI) / 180;
      const al = (Math.max(sun.altitude, 3) * Math.PI) / 180;
      const wind = windToward(b, T);
      const wa = (wind.toward * Math.PI) / 180;
      let range = 0;
      if (view) {
        range = view.aim({ gx, gy, agl: Math.max(60, pose.alt), tx: aim[0], ty: aim[1] }, zoom, cw / ch, clock);
        // a real long-wave core has 640 columns; the daylight camera is sharper
        const w = Math.min(cw * Math.min(2, devicePixelRatio || 1), soft ? 300 : pal === "eo" ? 1100 : 640);
        view.render({
          time: T,
          t0: b.meta.t0_epoch,
          clock,
          day,
          sun: [Math.sin(az) * Math.cos(al), Math.cos(az) * Math.cos(al), Math.sin(al)],
          wind: [Math.sin(wa), Math.cos(wa), wind.kmh / 3.6],
          palette: pal,
          postK: T > Date.parse(b.meta.end) / 1000 - 86400 ? 1 : 0,
          w: Math.round(w),
          h: Math.round((w * ch) / cw),
        });
      }
      drawHud(ctx, canvas, d, view, { b, T, pal, zoom, range, at: aim, fmt });
    };
    raf = requestAnimationFrame(draw);
    return () => {
      gone = true;
      cancelAnimationFrame(raf);
      view?.dispose();
      gl.remove();
    };
  }, [b, sel, on]);

  if (!on) return null;
  return (
    <div className={`cam ${full ? "full" : ""}`}>
      <div className="cam-view" ref={host}>
        <canvas ref={hud} className="hud" role="img" aria-label={`${sel}: ${t("cam_alt")}`} />
      </div>
      <div className="cam-bar">
        <b>{sel}</b>
        <div className="seg" role="group" aria-label={w_("Palette")}>
          {(["eo", "ironbow", "whitehot", "blackhot"] as Palette[]).map((p) => (
            <button key={p} className={pal === p ? "on" : ""} aria-pressed={pal === p} title={t(`cam_${p}`)} onClick={() => setPal(p)}>
              {p === "eo" ? "EO" : p === "ironbow" ? "IR" : p === "whitehot" ? "WH" : "BH"}
            </button>
          ))}
        </div>
        <div className="seg" role="group" aria-label="Zoom">
          {[1, 2, 4].map((z) => (
            <button key={z} className={zoom === z ? "on" : ""} aria-pressed={zoom === z} onClick={() => setZoom(z)}>
              {z}×
            </button>
          ))}
        </div>
        <span className="chip sim">SIM</span>
        <div className="x">
          <button onClick={() => setFull((f) => !f)} aria-label={w_("Toggle full view")}>
            <Icon name={full ? "min" : "max"} size={14} />
          </button>
          <button onClick={() => useStore.getState().set({ cameraOpen: false })} aria-label={w_("Close camera")}>
            <Icon name="x" size={14} />
          </button>
        </div>
      </div>
    </div>
  );
}

interface HudInput {
  b: IncidentBundle;
  T: number;
  pal: Palette;
  zoom: number;
  range: number;
  at: [number, number];
  fmt: ReturnType<typeof useFmt>;
}

/** Telemetry over the picture, drawn at display resolution. */
function drawHud(ctx: CanvasRenderingContext2D, canvas: HTMLCanvasElement, d: DroneState, view: DroneView | null, o: HudInput) {
  const dpr = window.devicePixelRatio || 1;
  const cw = Math.round(canvas.clientWidth * dpr);
  const ch = Math.round(canvas.clientHeight * dpr);
  if (canvas.width !== cw || canvas.height !== ch) {
    canvas.width = cw;
    canvas.height = ch;
  }
  ctx.clearRect(0, 0, cw, ch);
  const s = Math.min(ch / 300, cw / 440);
  ctx.save();
  ctx.scale(s, s);
  const vw = cw / s;
  const vh = ch / s;
  const ink = o.pal === "blackhot" ? "#10201a" : "#e9fbe9";
  ctx.strokeStyle = ink;
  ctx.fillStyle = ink;
  ctx.lineWidth = 1;
  ctx.font = `600 11px "JetBrains Mono", ui-monospace, monospace`;
  ctx.shadowColor = o.pal === "blackhot" ? "rgba(255,255,255,0.8)" : "rgba(0,0,0,0.85)";
  ctx.shadowBlur = 3;
  const cx = vw / 2;
  const cy = vh / 2;
  ctx.beginPath();
  for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    ctx.moveTo(cx + dx * 7, cy + dy * 7);
    ctx.lineTo(cx + dx * 22, cy + dy * 22);
  }
  for (const [x0, y0, dx, dy] of [[14, 14, 1, 1], [vw - 14, 14, -1, 1], [14, vh - 14, 1, -1], [vw - 14, vh - 14, -1, -1]]) {
    ctx.moveTo(x0, y0 + 16 * dy);
    ctx.lineTo(x0, y0);
    ctx.lineTo(x0 + 16 * dx, y0);
  }
  ctx.stroke();
  // compass tape: where the camera looks
  const az = view ? ((Math.atan2(view.fwd.x, view.fwd.y) * 180) / Math.PI + 360) % 360 : d.heading;
  ctx.textAlign = "center";
  for (let k = -40; k <= 40; k += 10) {
    const h = Math.round(az / 10) * 10 + k;
    const x = cx + (h - az) * 3;
    if (Math.abs(x - cx) > 122) continue;
    ctx.fillRect(x, 26, 1, h % 30 === 0 ? 7 : 4);
    if (h % 30 === 0) ctx.fillText(compass(((h % 360) + 360) % 360), x, 45);
  }
  ctx.fillText(`${String(Math.round(az) % 360).padStart(3, "0")}°`, cx, 20);
  // boxes on the hot spots in view, with the power the satellites measured
  ctx.textAlign = "left";
  let boxes = 0;
  for (const h of activeHotspots(o.b, o.T).slice(0, 6)) {
    const at = freshestNear(o.b, h.pos, o.T, 2500) ?? h.pos;
    const g = lngLatToGrid(o.b, at[0], at[1]);
    const p = view?.project(g[0], g[1]);
    if (!p || p[0] < 0.06 || p[0] > 0.86 || p[1] < 0.3 || p[1] > 0.78 || boxes > 2) continue;
    boxes++;
    const x = p[0] * vw;
    const y = p[1] * vh;
    const tgt = h.id === d.target;
    ctx.strokeStyle = tgt ? "#ff5c4d" : ink;
    ctx.fillStyle = tgt ? "#ff8a7a" : ink;
    if (o.pal === "blackhot" && tgt) ctx.fillStyle = "#c92a2a";
    const r = tgt ? 15 : 9;
    ctx.strokeRect(x - r, y - r, r * 2, r * 2);
    ctx.fillText(`${h.id} ${Math.round(h.frp)} MW`, x + r + 5, y - r + 9);
  }
  ctx.fillStyle = ink;
  const night = daylight(o.T, o.b.meta.center[0], o.b.meta.center[1]) < 0.35;
  const name = o.pal === "eo" ? (night ? "EO LOW LIGHT" : "EO DAYLIGHT") : `IR ${o.pal === "ironbow" ? "IRONBOW" : o.pal === "whitehot" ? "WHITE HOT" : "BLACK HOT"}`;
  ctx.fillText(`${d.spec.id} · ${d.spec.name.toUpperCase()}`, 22, 70);
  ctx.fillText(`${name} · ${o.zoom}×`, 22, 86);
  ctx.fillText(`ALT ${o.fmt.alt(d.altAgl)} AGL`, 22, vh - 54);
  ctx.fillText(`GS  ${o.fmt.speed(d.speedKmh)}`, 22, vh - 38);
  const ll = gridToLngLat(o.b, o.at[0], o.at[1]);
  ctx.fillText(fmtLatLon(ll[0], ll[1]), 22, vh - 22);
  ctx.textAlign = "right";
  ctx.fillText(`${new Date(o.T * 1000).toISOString().slice(0, 16).replace("T", " ")} UTC`, vw - 22, 70);
  if (o.range) ctx.fillText(`RNG ${o.fmt.alt(o.range)}`, vw - 22, 86);
  ctx.fillText(`BAT ${Math.round(d.battery)}%`, vw - 22, vh - 38);
  ctx.fillText(`LNK ${d.linkDbm} dBm`, vw - 22, vh - 22);
  ctx.fillText("SIM", vw - 34, vh - 54);
  ctx.fillStyle = "#ff4d4d";
  ctx.beginPath();
  ctx.arc(vw - 26, vh - 58, 4, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}
