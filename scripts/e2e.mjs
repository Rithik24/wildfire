// Interaction test: drives every control of the app in headless Chromium and fails on any page
// error, missing element or control without effect.
//
//   npm run build && npx vite preview --port 4173 &
//   npm i --no-save playwright && npx playwright install chromium
//   node scripts/e2e.mjs [http://127.0.0.1:4173/] [out-dir]
//
// PART=2/3 runs the second third of the checks, so three processes can share the work.

let chromium;
try {
  ({ chromium } = await import("playwright"));
} catch {
  console.error("playwright is not installed: npm i --no-save playwright && npx playwright install chromium");
  process.exit(2);
}
const base = process.argv[2] ?? "http://127.0.0.1:4173/";
const out = process.argv[3] ?? "screenshots";
const fs = await import("node:fs");
fs.mkdirSync(out, { recursive: true });

// CHROMIUM=/path/to/chrome uses a browser that is already installed instead of Playwright's own.
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM || undefined,
  args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"],
});
const ctx = await browser.newContext({ viewport: { width: 1600, height: 940 }, permissions: ["clipboard-read", "clipboard-write"] });
const page = await ctx.newPage();
const errors = [];
const results = [];
page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
page.on("console", (m) => {
  if (m.type() === "error" && !/Failed to (load|fetch)|AJAXError|ERR_|CORS|eonet|firms/i.test(m.text())) errors.push(`console: ${m.text().slice(0, 200)}`);
});

const st = (expr, arg) => page.evaluate(expr, arg);
const store = () => page.evaluate(() => window.__store.getState() && JSON.parse(JSON.stringify((({ time, mode, playing, lang, theme, units, tz, compare, tour, panel, selectedDrone, cameraOpen, follow, selectedUnit, selectedHotspot, view3d, incidentId, layers }) => ({ time, mode, playing, lang, theme, units, tz, compare, tour, panel, selectedDrone, cameraOpen, follow, selectedUnit, selectedHotspot, view3d, incidentId, layers }))(window.__store.getState()))));
const total = (fs.readFileSync(new URL(import.meta.url), "utf8").match(/^await check\(/gm) ?? []).length;
const [part, parts] = (process.env.PART ?? "1/1").split("/").map(Number);
const only = process.env.ONLY; // run just the checks whose name contains this
let nth = 0;
const mine = () => {
  const i = nth++;
  return i >= Math.floor(((part - 1) * total) / parts) && i < Math.floor((part * total) / parts);
};
async function check(name, fn) {
  const here = mine();
  if (only ? !name.includes(only) : !here) return;
  const n0 = errors.length;
  try {
    const r = await fn();
    if (r === false) throw new Error("assertion failed");
    results.push(`ok    ${name}`);
  } catch (e) {
    results.push(`FAIL  ${name}: ${e.message.split("\n")[0]}`);
  }
  if (errors.length > n0) results.push(`      errors during ${name}: ${errors.slice(n0).join(" | ")}`);
}
const ready = () => page.waitForFunction(() => window.__map && window.__map.getLayer("fire") && window.__store && window.__store.getState().loading == null, null, { timeout: 60000 });

await page.goto(`${base}?incident=park-2024`, { waitUntil: "domcontentloaded" });
await ready();
await page.waitForTimeout(2500);

await check("default opens on the peak-power overpass", async () => {
  const s = await store();
  const peak = await st(() => window.__store.getState().bundle.meta.events.find((e) => e.kind === "frp").t);
  return s.incidentId === "park-2024" && s.mode === "incident" && Math.abs(s.time - peak) < 3600;
});

await check("opens framed on the fire", async () => {
  const f = await st(() => {
    const m = window.__map;
    const { bundle: b, time } = window.__store.getState();
    const { t, width } = b.arrival;
    const g = b.meta.grid;
    const H = 20037508.342789244;
    const box = m.getContainer();
    let inside = 0;
    let all = 0;
    let x0 = 1;
    let x1 = 0;
    for (let i = 0; i < t.length; i += 37) {
      if (!(t[i] <= time)) continue;
      const x = g.x0 + ((i % width) + 0.5) * g.res_mercator;
      const y = g.y1 - (Math.floor(i / width) + 0.5) * g.res_mercator;
      const q = m.project([(x / H) * 180, (Math.atan(Math.sinh((y / H) * Math.PI)) * 180) / Math.PI]);
      const [u, v] = [q.x / box.clientWidth, q.y / box.clientHeight];
      all++;
      if (u > 0 && u < 1 && v > 0 && v < 1) inside++;
      x0 = Math.min(x0, u);
      x1 = Math.max(x1, u);
    }
    return { inside: inside / all, span: x1 - x0 };
  });
  return f.inside > 0.97 && f.span > 0.4;
});

await check("compass and wind arrow follow the camera", async () => {
  const turn = (sel) => page.locator(sel).evaluate((e) => Number(/rotate\((-?[\d.]+)deg\)/.exec(e.style.transform)[1]));
  await st(() => window.__map.jumpTo({ bearing: 40 }));
  await page.waitForTimeout(400);
  const [c0, w0] = [await turn(".compass svg"), await turn(".wind svg")];
  await st(() => window.__map.jumpTo({ bearing: 100 }));
  await page.waitForTimeout(400);
  const [c1, w1] = [await turn(".compass svg"), await turn(".wind svg")];
  const gap = (a, b) => (((a - b) % 360) + 360) % 360;
  return Math.round(c0) === -40 && Math.round(c1) === -100 && Math.round(gap(w0, w1)) === 60;
});

await check("play advances time, pause stops it", async () => {
  const t0 = (await store()).time;
  await page.keyboard.press(" ");
  const fps = await page.evaluate(() => new Promise((res) => {
    let n = 0;
    const s = performance.now();
    const f = () => (performance.now() - s < 2000 ? (n++, requestAnimationFrame(f)) : res(n / 2));
    requestAnimationFrame(f);
  }));
  await page.keyboard.press(" ");
  const s = await store();
  results.push(`      playback ≈ ${fps.toFixed(0)} fps in software WebGL`);
  return !s.playing && s.time > t0 + 3600;
});

await check("keyboard: arrows, passes, events, modes", async () => {
  const t0 = (await store()).time;
  await page.keyboard.press("ArrowRight");
  const t1 = (await store()).time;
  await page.keyboard.press("Shift+ArrowLeft");
  const t2 = (await store()).time;
  await page.keyboard.press(".");
  const t3 = (await store()).time;
  await page.keyboard.press("]");
  const t4 = await st(() => ({ t: window.__store.getState().time, ev: window.__store.getState().selectedEvent }));
  await page.keyboard.press("[");
  const t5 = (await store()).time;
  await page.keyboard.press("2");
  const m2 = (await store()).mode;
  await page.keyboard.press("3");
  const m3 = (await store()).mode;
  await page.keyboard.press("1");
  return Math.round(t1 - t0) === 3600 && Math.round(t1 - t2) === 86400 && t3 > t2 && t4.t > t3 && t4.ev === t4.t && t5 < t4.t && m2 === "drones" && m3 === "resources";
});

await check("timeline drag seeks", async () => {
  const box = await page.locator(".track").boundingBox();
  await page.mouse.click(box.x + box.width * 0.1, box.y + 20);
  const a = (await store()).time;
  await page.mouse.click(box.x + box.width * 0.6, box.y + 20);
  const b = (await store()).time;
  return b - a > 86400 * 5;
});

await check("prev/next event buttons", async () => {
  const t0 = (await store()).time;
  await page.click('button[aria-label="Previous event"]');
  const t1 = (await store()).time;
  await page.click('button[aria-label="Next event"]');
  const t2 = (await store()).time;
  return t1 < t0 && t2 > t1;
});

await check("speed selector", async () => {
  await page.selectOption(".tl-ctrl select", "12");
  return (await store()).playing === false && (await st(() => window.__store.getState().speed)) === 12;
});

await check("key event click jumps time and camera", async () => {
  // the fly-to animation itself is MapLibre's; assert the app requested it and moved the clock
  const cam0 = await st(() => window.__store.getState().camera?.id ?? null);
  const evT = await st(() => window.__store.getState().bundle.meta.events[3].t);
  await page.click(".events-list .ev >> nth=3");
  await page.waitForTimeout(500);
  const cam1 = await st(() => window.__store.getState().camera);
  const s = await store();
  return cam1 && cam1.id !== cam0 && Array.isArray(cam1.center) && Math.abs(s.time - evT) < 5;
});

await check("event search filters the list", async () => {
  const n0 = await page.locator(".events-list .ev").count();
  await page.fill(".events-h input", "night");
  const n1 = await page.locator(".events-list .ev").count();
  await page.fill(".events-h input", "");
  return n1 > 0 && n1 < n0;
});

await check("chart click seeks", async () => {
  const box = await page.locator(".chart-body >> nth=0").boundingBox();
  await page.mouse.move(box.x + box.width * 0.8, box.y + box.height / 2, { steps: 4 });
  await page.waitForTimeout(200);
  await page.mouse.click(box.x + box.width * 0.8, box.y + box.height / 2);
  const s = await store();
  return s.time > Date.parse("2024-08-05T00:00:00Z") / 1000;
});

await check("every layer toggles and the map follows", async () => {
  const boxes = page.locator(".layer input[type=checkbox]");
  const n = await boxes.count();
  for (let i = 0; i < n; i++) {
    await boxes.nth(i).click();
    await page.waitForTimeout(80);
    await boxes.nth(i).click();
  }
  await page.locator(".layer", { hasText: "Daily perimeters" }).locator("input[type=checkbox]").check();
  await page.waitForTimeout(300);
  const vis = await st(() => window.__map.getLayoutProperty("perimeters", "visibility"));
  await page.locator(".layer", { hasText: "Daily perimeters" }).locator("input[type=checkbox]").uncheck();
  const vis2 = await st(() => window.__map.getLayoutProperty("perimeters", "visibility"));
  return n >= 14 && vis === "visible" && vis2 === "none";
});

await check("opacity slider", async () => {
  await page.locator(".layer", { hasText: "Burned area" }).locator("input[type=range]").fill("0.4");
  return (await store()).layers.burned.opacity === 0.4;
});

await check("2D / 3D toggle", async () => {
  await page.click(".hud.br button:has-text('2D')");
  await page.waitForTimeout(900);
  const terr2d = await st(() => !!window.__map.getTerrain());
  await page.click(".hud.br button:has-text('3D')");
  await page.waitForTimeout(900);
  const terr3d = await st(() => !!window.__map.getTerrain());
  return !terr2d && terr3d;
});

await check("View menu: exaggeration, units, time zone, theme", async () => {
  await page.click(".tb-btn:has-text('View')");
  await page.click(".menu .mi:has-text('×2.5')");
  const ex = await st(() => window.__map.getTerrain()?.exaggeration);
  await page.click(".tb-btn:has-text('View')");
  await page.click(".menu .mi:has-text('Imperial')");
  await page.click(".menu .mi:has-text('UTC')");
  await page.click(".menu .mi:has-text('Dark')");
  await page.keyboard.press("Escape");
  const s = await store();
  const theme = await st(() => document.documentElement.dataset.theme);
  const tz = await page.locator(".tl-head span").first().textContent();
  return ex === 2.5 && s.units === "imperial" && s.tz === "utc" && theme === "dark" && /UTC/.test(tz);
});
await page.screenshot({ path: `${out}/dark-imperial.png` });

await check("Analysis menu: compare slider, progression, severity, perimeters", async () => {
  await page.click(".tb-btn:has-text('Analysis')");
  await page.click(".menu .mi:has-text('Before / after')");
  await page.locator(".compare-bar input").fill("0.8");
  const op = await st(() => window.__map.getPaintProperty("s2post", "raster-opacity"));
  await page.click(".compare-bar button");
  for (const name of ["Arrival-time map", "Burn severity", "Daily perimeters"]) {
    await page.click(".tb-btn:has-text('Analysis')");
    await page.click(`.menu .mi:has-text('${name}')`);
  }
  const s = await store();
  return op === 0.8 && s.compare == null && s.layers.progression.on && s.layers.severity.on && s.layers.perimeters.on && (await page.locator(".legend").count()) === 1;
});
await page.screenshot({ path: `${out}/analysis.png` });

await check("hover readout", async () => {
  const box = await page.locator(".map").boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.waitForTimeout(300);
  return (await page.locator(".hover-tip").count()) === 1;
});

await check("spread forecast: issue, score, verify, timeline band", async () => {
  await page.keyboard.press("1");
  await st(() => window.__store.getState().setTime(Date.parse("2024-07-26T22:00:00Z") / 1000));
  await page.locator('[data-action="forecast"]').click();
  await page.waitForFunction(() => window.__store.getState().forecast?.status === "done", null, { timeout: 60000 });
  const r = await st(() => {
    const f = window.__store.getState().forecast.result;
    return { pred: f.predictedCells, obs: f.observedCells, s: f.skill?.sorensen, sr: f.skillRef?.sorensen, vis: window.__map.getLayoutProperty("forecast", "visibility") };
  });
  if (!(r.pred > 1000 && r.obs > 1000 && r.s > 0.1 && r.sr > 0 && r.vis !== "none")) return false;
  await page.locator('[data-action="verify"]').click();
  const v = await st(() => window.__store.getState().forecastView);
  const band = await page.locator(".tl-forecast").count();
  const bars = await page.locator(".skill-row").count();
  await page.locator('[data-card="forecast"] .seg button', { hasText: "Forecast" }).click();
  return v === "verify" && band === 1 && bars === 2;
});

await check("F key forecasts from the cursor", async () => {
  await st(() => window.__store.getState().setTime(Date.parse("2024-07-27T22:00:00Z") / 1000));
  await page.locator("body").press("f");
  await page.waitForFunction(() => window.__store.getState().forecast?.status === "done" && window.__store.getState().forecast.issue === Date.parse("2024-07-27T22:00:00Z") / 1000, null, { timeout: 60000 });
  return true;
});

await check("hindcast scores forecasts through the fire", async () => {
  await page.locator('[data-action="hindcast"]').click();
  await page.waitForFunction(() => window.__store.getState().hindcast?.status === "done", null, { timeout: 240000 });
  const h = await st(() => window.__store.getState().hindcast);
  const dots = await page.locator(".hc-chart .mod").count();
  return h.points.length >= 20 && dots === h.points.length && h.points.every((p) => p.sorensen >= 0 && p.sorensen <= 1);
});

await check("front-speed arrows and land cover", async () => {
  await page.waitForFunction(() => window.__store.getState().front?.vectors.length > 10, null, { timeout: 30000 });
  await page.locator('[data-card="front"] button').first().click();
  await page.waitForTimeout(500);
  const ros = await st(() => window.__map.getLayoutProperty("ros", "visibility"));
  const feats = await st(() => window.__map.querySourceFeatures("ros").length);
  await page.locator('[data-card="front"] button').first().click();
  const rows = await page.locator(".lc-row").count();
  await page.locator('[data-card="landcover"] .card-foot button').click();
  const lc = await st(() => window.__map.getLayoutProperty("landcover", "visibility"));
  await page.locator('[data-card="landcover"] .card-foot button').click();
  await st(() => window.__store.getState().set({ forecast: null, hindcast: null }));
  return ros === "visible" && feats > 0 && rows >= 2 && lc === "visible";
});

await check("fire weather: FFWI chart, fuel moisture, growth correlation", async () => {
  await page.locator(".chart-tabs button", { hasText: "Fire weather" }).click();
  await page.waitForTimeout(300);
  const chart = page.locator(".chart", { has: page.locator(".chart-tabs") });
  const line = await chart.locator("svg path").count();
  const thr = await chart.locator('line[stroke="#c92a2a"]').count();
  const tiles = await page.locator(".card .tile .lbl", { hasText: "FFWI" }).count();
  const fuel = await page.locator(".card .tile .lbl", { hasText: "Fuel moisture" }).count();
  const corr = await page.locator("[data-fw-corr]").count();
  await page.locator(".chart-tabs button", { hasText: "Fire power" }).click();
  const back = await page.locator(".chart-tabs button.on", { hasText: "Fire power" }).count();
  return line >= 1 && thr === 1 && tiles === 1 && fuel === 1 && corr === 1 && back === 1;
});

await check("compare fires: growth curves, pins, sorting, tooltip", async () => {
  await page.click(".tb-btn:has-text('Analysis')");
  await page.click("[data-action='compare-fires']");
  await page.waitForSelector(".cf-chart svg");
  const n = await st(() => window.__store.getState().index.filter((i) => i.curve && i.curve.length > 1).length);
  const lines = await page.locator(".cf-chart .ln").count();
  const pinned0 = await page.locator(".cf-chart .ln.pinned").count();
  const curRow = await page.locator(".cf-table tr.cur").count();
  await page.locator(".cf-table th button", { hasText: "To 90%" }).click();
  const firstT90 = await page.locator(".cf-table tbody tr").first().getAttribute("data-fire");
  const fastest = await st(() => [...window.__store.getState().index].filter((i) => i.t90_h != null).sort((a, b) => a.t90_h - b.t90_h)[0].id);
  // pin a fourth fire from the table, then unpin it from the legend
  await page.locator(".cf-table tbody tr:not(.cur) .pinbox:not(.on)").first().click();
  const pinned1 = await page.locator(".cf-chart .ln.pinned").count();
  await page.locator(".cf-pin").last().click();
  const pinned2 = await page.locator(".cf-chart .ln.pinned").count();
  const box = await page.locator(".cf-chart svg").boundingBox();
  await page.mouse.move(box.x + box.width * 0.25, box.y + box.height * 0.4);
  const tip = await page.locator(".cf-tip .tr").count();
  await page.locator(".seg button", { hasText: "% of final area" }).click();
  await page.screenshot({ path: `${out}/compare.png` });
  await page.keyboard.press("Escape");
  return lines === n && n >= 10 && pinned0 === 3 && curRow === 1 && firstT90 === fastest && pinned1 === 4 && pinned2 === 3 && tip >= 3;
});

await check("drone mode: select, camera palettes, zoom, full view, follow", async () => {
  await page.click(".modes button:has-text('Drones')");
  await page.click(".right .row >> nth=2");
  await page.waitForTimeout(800);
  for (const p of ["EO", "WH", "BH", "IR"]) await page.click(`.cam .seg button:has-text('${p}')`);
  await page.click(".cam .seg button:has-text('4×')");
  await page.click('button[aria-label="Toggle full view"]');
  await page.waitForTimeout(500);
  const full = await page.locator(".cam.full").count();
  await page.click('button[aria-label="Toggle full view"]');
  await page.click(".btn:has-text('Follow')");
  const f = (await store()).follow;
  await page.click(".btn:has-text('Following')");
  // the picture is WebGL, which can only be read off the screen: a real scene has many shades
  const shot = await page.locator(".cam-view").screenshot();
  const shades = await page.evaluate(async (b64) => {
    const im = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
    const c = new OffscreenCanvas(im.width, im.height).getContext("2d");
    c.drawImage(im, 0, 0);
    const d = c.getImageData(0, 0, im.width, im.height).data;
    const seen = new Set();
    for (let k = 0; k < d.length; k += 4 * 37) seen.add(((d[k] >> 4) << 8) | ((d[k + 1] >> 4) << 4) | (d[k + 2] >> 4));
    return seen.size;
  }, shot.toString("base64"));
  if (shades < 25) throw new Error(`camera shows ${shades} shades`);
  return full === 1 && f === "UAV-03";
});
await page.screenshot({ path: `${out}/drones.png` });

await check("hot spot list flies to the hot spot", async () => {
  const n = await page.locator(".right .card:has-text('Tracked hot spots') .row").count();
  if (!n) return true; // none active at this instant
  await page.click(".right .card:has-text('Tracked hot spots') .row >> nth=0");
  return !!(await store()).selectedHotspot;
});

await check("resources mode: unit card, chase, ride along, overview", async () => {
  await page.click(".modes button:has-text('Resources')");
  await page.click(".right .row:has-text('T-131')");
  await page.click(".btn:has-text('Chase')");
  const f1 = (await store()).follow;
  await page.click(".right .row:has-text('E-31')");
  await page.click(".btn:has-text('Ride along')");
  const f2 = (await store()).follow;
  await page.click(".btn:has-text('Overview')");
  const f3 = (await store()).follow;
  return f1 === "T-131" && f2 === "E-31" && f3 === null;
});
await page.screenshot({ path: `${out}/resources.png` });

await check("chart CSV download", async () => {
  await page.click(".chart .menu-btn >> nth=0");
  const box = await page.locator(".menu").boundingBox();
  const [d] = await Promise.all([page.waitForEvent("download", { timeout: 30000 }), page.click(".menu .mi:has-text('CSV')")]);
  return box.x >= 0 && /\.csv$/.test(d.suggestedFilename());
});

await check("exports: burned area, perimeters, forecast, detections, picture, timelapse", async () => {
  const grab = async (action) => {
    await page.click(".tb-btn:has-text('Share')");
    const [dl] = await Promise.all([page.waitForEvent("download", { timeout: 30000 }), page.click(`[data-action='${action}']`)]);
    const p = await dl.path();
    return { name: dl.suggestedFilename(), body: fs.readFileSync(p) };
  };
  await st(() => { const s = window.__store.getState(); s.set({ mode: "incident", follow: null }); s.setTime(Date.parse("2024-07-26T22:00:00Z") / 1000); });
  await page.waitForTimeout(400);
  const burned = await grab("export-burned");
  const g = JSON.parse(burned.body.toString());
  const f0 = g.features[0];
  const expectHa = await st(() => {
    const b = window.__store.getState().bundle;
    const t = window.__store.getState().time;
    let n = 0;
    for (const a of b.arrival.t) if (a <= t) n++;
    return Math.round(n * b.arrival.cellHa);
  });
  const ringOk = f0.geometry.type === "MultiPolygon" && f0.geometry.coordinates.length >= 1 && f0.geometry.coordinates.every((p) => p.every((r) => r.length >= 4 && r[0][0] === r.at(-1)[0] && r[0][1] === r.at(-1)[1]));
  const inBox = await page.evaluate((c) => { const [w, s, e, n] = window.__store.getState().bundle.meta.bbox; return c.every(([x, y]) => x >= w - 0.05 && x <= e + 0.05 && y >= s - 0.05 && y <= n + 0.05); }, f0.geometry.coordinates.flat(2));
  const per = JSON.parse((await grab("export-perimeters")).body.toString());
  const dets = (await grab("export-detections")).body.toString().trim().split("\n");
  const nDet = await st(() => { const s = window.__store.getState(); const b = s.bundle; return b.detections.t.filter((m) => b.meta.t0_epoch + m * 60 <= s.time).length; });
  // forecast export needs a forecast
  await page.locator('[data-action="forecast"]').click();
  await page.waitForFunction(() => window.__store.getState().forecast?.status === "done", null, { timeout: 60000 });
  const fc = JSON.parse((await grab("export-forecast")).body.toString());
  const areas = fc.features.map((f) => f.properties.area_ha);
  const nested = areas.every((a, i) => i === 0 || a <= areas[i - 1]);
  await st(() => window.__store.getState().set({ forecast: null }));
  const png = await grab("export-png");
  const isPng = png.body.subarray(1, 4).toString() === "PNG" && png.body.length > 20000;
  // a short timelapse from near the end
  await page.click(".tb-btn:has-text('Share')");
  await page.click("[data-action='export-video']");
  await page.locator(".rec .seg button", { hasText: "10 s" }).click();
  await page.locator(".rec .seg button", { hasText: "From the cursor" }).click();
  await st(() => { const s = window.__store.getState(); s.setTime(Date.parse(s.bundle.meta.end) / 1000 - 6 * 3600); });
  const [vid] = await Promise.all([page.waitForEvent("download", { timeout: 90000 }), page.click("[data-action='record-start']")]);
  const vbody = fs.readFileSync(await vid.path());
  const isWebm = vbody.subarray(0, 4).toString("hex") === "1a45dfa3" && vbody.length > 10000;
  const pill = await page.locator(".rec-pill").count();
  const ok = Math.abs(f0.properties.area_ha - expectHa) <= 1 && ringOk && inBox && per.features.length > 3 && dets.length - 1 === nDet && dets[0].startsWith("time_utc") && fc.features.length >= 4 && nested && isPng && isWebm && pill === 0;
  if (!ok) throw new Error(JSON.stringify({ area: [f0.properties.area_ha, expectHa], ringOk, inBox, per: per.features.length, dets: [dets.length - 1, nDet], fc: fc.features.length, nested, isPng, isWebm, vlen: vbody.length, pill }));
  return true;
});

await check("fire now: modelled smoke column, fuel burned, CO2 released", async () => {
  await st(() => { const s = window.__store.getState(); s.set({ mode: "incident", follow: null }); s.setTime(Date.parse("2024-07-26T22:00:00Z") / 1000); });
  await page.waitForTimeout(800);
  const tiles = await page.$$eval(".right .tile", (els) => els.map((e) => [e.querySelector(".lbl")?.textContent.trim(), e.querySelector(".val")?.textContent.trim(), e.getAttribute("title") ?? ""]));
  const get = (k) => tiles.find(([l]) => l?.includes(k)) ?? ["", "", ""];
  const [, plume, ptitle] = get("Plume top");
  const [, fuel] = get("Fuel burned");
  const [, co2] = get("CO₂ released");
  const mass = (x) => { const m = x.match(/([\d.,]+)\s*(Mt|kt|t)\b/); return m ? Number(m[1].replace(/,/g, "")) * { t: 1, kt: 1e3, Mt: 1e6 }[m[2]] : NaN; };
  const h = Number(plume.replace(/[^\d]/g, "")) / (/ft/.test(plume) ? 3.281 : 1); // metres, whichever units an earlier check left on
  const ratio = mass(co2) / mass(fuel);
  // more fuel has burned a day later
  await st(() => { const s = window.__store.getState(); s.setTime(s.time + 86400); });
  await page.waitForTimeout(800);
  const later = mass((await page.$$eval(".right .tile", (els) => els.map((e) => [e.querySelector(".lbl")?.textContent.trim(), e.querySelector(".val")?.textContent.trim()]))).find(([l]) => l?.includes("Fuel burned"))[1]);
  const ok = h >= 500 && h <= 12000 && /Sofiev/.test(ptitle) && mass(fuel) > 1000 && Math.abs(ratio - 1.6) < 0.1 && later > mass(fuel);
  if (!ok) throw new Error(JSON.stringify({ plume, ptitle, fuel, co2, later }));
  return true;
});

await check("? lists keyboard shortcuts; D toggles 3D; G opens Earth", async () => {
  await page.keyboard.press("?");
  await page.waitForTimeout(200);
  const kbd = await page.locator(".modal .keys kbd").count();
  const open = (await store()).panel === "keys";
  // keys meant for the replay do nothing while the dialog is open
  const t0 = (await store()).time;
  await page.keyboard.press("ArrowRight");
  const still = (await store()).time === t0;
  await page.keyboard.press("Escape");
  const closed = (await store()).panel === null;
  const v0 = (await store()).view3d;
  await page.keyboard.press("d");
  const v1 = (await store()).view3d;
  await page.keyboard.press("d");
  const hasWorld = await st(() => !!window.__store.getState().worldPath);
  let globe = true;
  if (hasWorld) {
    await page.keyboard.press("g");
    globe = await st(() => window.__store.getState().globe);
    await st(() => window.__store.getState().set({ globe: false }));
    await page.waitForTimeout(300);
  }
  const ok = kbd > 15 && open && still && closed && v1 === !v0 && globe;
  if (!ok) throw new Error(JSON.stringify({ kbd, open, still, closed, v0, v1, globe }));
  return true;
});

await check("a forecast link re-runs the same forecast", async () => {
  await st(() => { const s = window.__store.getState(); s.set({ mode: "incident" }); s.setTime(Date.parse("2024-07-25T18:00:00Z") / 1000); });
  await page.locator('[data-action="forecast"]').click();
  // with terrain: a slow connection first shows a forecast without slopes, then replaces it
  const sloped = () => { const f = window.__store?.getState().forecast; return f?.status === "done" && f.result.terrain; };
  await page.waitForFunction(sloped, null, { timeout: 90000 });
  await page.waitForTimeout(700);
  const addr = await page.evaluate(() => location.search);
  const f0 = await st(() => { const f = window.__store.getState().forecast; return { issue: f.issue, h: f.horizonH, n: f.result.tau.filter((x) => x <= f.horizonH).length }; });
  const p2 = await ctx.newPage();
  await p2.goto(`${base}${addr}`, { waitUntil: "domcontentloaded" });
  await p2.waitForFunction(sloped, null, { timeout: 90000 });
  const f1 = await p2.evaluate(() => { const f = window.__store.getState().forecast; return { issue: f.issue, h: f.horizonH, n: f.result.tau.filter((x) => x <= f.horizonH).length, on: window.__store.getState().layers.forecast.on }; });
  await p2.close();
  await st(() => window.__store.getState().set({ forecast: null }));
  const ok = /fc=2024-07-25T18%3A00Z%2C\d+/.test(addr) && Math.abs(f1.issue - f0.issue) < 61 && f1.h === f0.h && f1.n === f0.n && f0.n > 0 && f1.on;
  if (!ok) throw new Error(JSON.stringify({ addr, f0, f1 }));
  return true;
});

await check("share copies a deep link that restores the view", async () => {
  await st(() => window.__store.getState().set({ units: "imperial", theme: "dark" }));
  await page.click(".modes button:has-text('Drones')");
  await page.click(".tb-btn:has-text('Share')");
  await page.click("[data-action='share-link']");
  await page.waitForTimeout(300);
  const url = await page.evaluate(() => navigator.clipboard.readText());
  const s0 = await store();
  const p2 = await ctx.newPage();
  await p2.goto(url, { waitUntil: "domcontentloaded" });
  await p2.waitForFunction(() => window.__store && window.__store.getState().bundle && window.__store.getState().loading == null, null, { timeout: 60000 });
  const s1 = await p2.evaluate(() => window.__store.getState());
  await p2.close();
  return url.includes("mode=drones") && s1.mode === "drones" && Math.abs(s1.time - s0.time) < 61 && s1.units === "imperial" && s1.theme === "dark";
});

await check("language switch (PT, ES)", async () => {
  await page.selectOption(".tb-right select", "pt");
  const pt = await page.locator(".modes").textContent();
  await page.selectOption(".tb-right select", "es");
  const es = await page.locator(".modes").textContent();
  await page.selectOption(".tb-right select", "en");
  return /Recursos/.test(pt) && /Incidente/.test(es);
});

await check("About / Methods modal", async () => {
  await page.click('button[aria-label="About"]');
  const txt = await page.locator(".modal").textContent();
  await page.screenshot({ path: `${out}/about.png` });
  await page.keyboard.press("Escape");
  return /dNBR/.test(txt) && /EFIRE/.test(txt) && (await page.locator(".modal").count()) === 0;
});

await check("Live FIRMS modal opens and degrades gracefully offline", async () => {
  await page.click(".tb-btn:has-text('Analysis')");
  await page.click(".menu .mi:has-text('Live FIRMS')");
  await page.waitForTimeout(2500);
  const ok = (await page.locator(".modal input").count()) === 1;
  await page.keyboard.press("Escape");
  return ok;
});

// the newcomer tour, stop by stop: something real is highlighted, the card is on screen, the words are filled in
async function walkTour(from, to) {
  await page.setViewportSize({ width: 1280, height: 760 });
  if (from > 0) await st((n) => window.__store.getState().set({ guide: n, welcome: false }), from);
  const seen = [];
  const bad = [];
  for (let k = from; k < to; k++) {
    if (!(await page.locator(".guide-card").count())) break;
    await page.waitForFunction((n) => !document.querySelector("[data-action='guide-next']")?.disabled && document.querySelector(".gd-nav .n")?.textContent.trim().startsWith(`${n} /`), k + 1, { timeout: 60000 });
    // the highlight has arrived when it stops moving
    await page.waitForFunction(() => {
      const r = document.querySelector(".guide-ring");
      const now = `${r.style.opacity}|${JSON.stringify(r.getBoundingClientRect())}`;
      const same = window.__ring === now && document.querySelector(".guide-card").dataset.settled === "true";
      window.__ring = now;
      return same && ((r.style.opacity === "1" && r.getBoundingClientRect().width > 20) || document.querySelector(".guide-card").dataset.step === "end");
    }, null, { timeout: 20000, polling: 300 }).catch(() => {});
    const r = await page.evaluate(() => {
      const c = document.querySelector(".guide-card");
      const b = c.getBoundingClientRect();
      const ring = document.querySelector(".guide-ring");
      const rr = ring.getBoundingClientRect();
      return { step: c.dataset.step, inside: b.left >= 0 && b.top >= 0 && b.right <= innerWidth + 1 && b.bottom <= innerHeight + 1, ring: ring.style.opacity === "1" && rr.width > 20 && rr.height > 20, text: c.textContent };
    });
    seen.push(r.step);
    if (!r.inside) bad.push(`${r.step}: card off screen`);
    if (!r.ring && r.step !== "end") bad.push(`${r.step}: nothing highlighted`);
    if (/[{}]|undefined/.test(r.text)) bad.push(`${r.step}: unfilled text`);
    for (const l of ["pt", "es", "en"]) {
      await st((x) => window.__store.getState().set({ lang: x }), l);
      const txt = await page.locator(".guide-card").textContent();
      if (/[{}]|undefined/.test(txt) || (l !== "en" && txt === r.text)) bad.push(`${r.step}: ${l} not translated`);
    }
    await page.keyboard.press("ArrowRight");
  }
  await page.setViewportSize({ width: 1600, height: 940 });
  if (bad.length) throw new Error(bad.join("; "));
  return seen;
}

await check("newcomer tour, first half: welcome, Earth, map, timeline, charts, layers", async () => {
  await st(() => window.__store.getState().set({ mode: "incident", globe: false, panel: null }));
  await page.click("[data-action='tour']");
  await page.waitForSelector(".welcome");
  await page.screenshot({ path: `${out}/welcome.png` });
  await page.click("[data-action='guide-start']");
  const world = await st(() => !!window.__store.getState().worldPath);
  const n = world ? 8 : 6;
  const seen = await walkTour(0, n);
  await page.keyboard.press("Escape");
  const left = await st(() => window.__store.getState().guide);
  const want = [...(world ? ["earth", "week"] : []), "map", "time", "events", "now", "charts", "layers"];
  if (seen.join() !== want.join()) throw new Error(seen.join());
  return left === null;
});

await check("newcomer tour, second half: weather to share, then everything is as it was", async () => {
  await st(() => window.__store.getState().set({ mode: "incident", globe: false, panel: null }));
  const layers0 = await st(() => JSON.stringify(window.__store.getState().layers));
  const world = await st(() => !!window.__store.getState().worldPath);
  const n = world ? 8 : 6;
  const seen = await walkTour(n, n + 9);
  const s = await st(() => (({ guide, compare, cameraOpen, globe, playing, layers }) => ({ guide, compare, cameraOpen, globe, playing, layers: JSON.stringify(layers) }))(window.__store.getState()));
  if (seen.join() !== "weather,forecast,drones,camera,response,compare,fires,share,end") throw new Error(seen.join());
  return s.guide === null && s.compare === null && !s.cameraOpen && !s.globe && !s.playing && s.layers === layers0;
});

await check("cinema mode: interface steps aside, camera circles, Escape brings it back", async () => {
  await st(() => window.__store.getState().set({ mode: "incident", globe: false }));
  await page.keyboard.press("c");
  await page.waitForSelector(".film");
  const b0 = await st(() => window.__map.getBearing());
  const t0 = (await store()).time;
  await page.waitForTimeout(3500);
  const during = await page.evaluate(() => ({ bar: getComputedStyle(document.querySelector(".topbar")).display, w: document.querySelector(".map canvas").clientWidth, h: document.querySelector(".map canvas").clientHeight, bearing: window.__map.getBearing() }));
  const t1 = (await store()).time;
  await page.screenshot({ path: `${out}/cinema.png` });
  await page.keyboard.press("Escape");
  await page.waitForTimeout(900);
  const after = await page.evaluate(() => ({ film: document.querySelectorAll(".film").length, bar: getComputedStyle(document.querySelector(".topbar")).display, speed: window.__store.getState().speed }));
  const ok = during.bar === "none" && during.w === 1600 && during.h === 940 && during.bearing !== b0 && t1 > t0 && after.film === 0 && after.bar === "flex" && [0.5, 1, 3, 6, 12, 24].includes(after.speed);
  if (!ok) throw new Error(JSON.stringify({ b0, during, t0, t1, after }));
  return true;
});

await check("effects: every level draws, simple swaps the shader for a plain image, the choice is kept", async () => {
  for (const level of ["Medium", "Low", "Simple, no animation", "High"]) {
    await page.click(".tb-btn:has-text('View')");
    await page.click(`.menu .mi:text-is("${level}")`);
    await page.click(".tb-btn:has-text('View')");
    await page.waitForTimeout(900);
    const r = await st(() => ({ level: window.__store.getState().fxLevel, kept: localStorage.getItem("emberline.fx"), raster: window.__map.getLayoutProperty("fire-raster", "visibility") }));
    const want = level.split(",")[0].toLowerCase();
    if (r.level !== want || r.kept !== want || (want === "simple") !== (r.raster === "visible")) throw new Error(`${level}: ${JSON.stringify(r)}`);
  }
  await page.click(".tb-btn:has-text('View')");
  await page.click(".menu .mi:text-is('Automatic')");
  await page.keyboard.press("Escape");
  return (await st(() => localStorage.getItem("emberline.fx"))) === null;
});

await check("the top bar and chart headers fit from 1100 to 1600 px in every language", async () => {
  const bad = [];
  for (const w of [1600, 1440, 1280, 1100])
    for (const l of ["en", "pt", "es"]) {
      await page.setViewportSize({ width: w, height: 860 });
      await st((x) => window.__store.getState().set({ lang: x }), l);
      await page.waitForTimeout(350);
      const r = await page.evaluate(() => {
        const bar = document.querySelector(".topbar");
        const heads = [...document.querySelectorAll(".chart-h")].filter((h) => [...h.children].some((c) => c.getBoundingClientRect().right > h.getBoundingClientRect().right + 1));
        return { bar: bar.scrollWidth - bar.clientWidth, heads: heads.map((h) => h.textContent) };
      });
      if (r.bar > 0 || r.heads.length) bad.push(`${w} ${l}: ${JSON.stringify(r)}`);
    }
  await page.setViewportSize({ width: 1600, height: 940 });
  await st(() => window.__store.getState().set({ lang: "en" }));
  if (bad.length) throw new Error(bad.join(" | "));
  return true;
});

await check("story runs through every chapter", async () => {
  await page.click("[data-action='tour']");
  await page.click("[data-action='story-start']");
  let n = 0;
  while ((await page.locator(".tour-card").count()) && n < 20) {
    await page.waitForTimeout(700);
    if (n === 5) await page.screenshot({ path: `${out}/tour.png` });
    await page.click(".tour-card .btn.primary");
    n++;
  }
  return n >= 8 && (await store()).tour === null;
});

await check("incident picker switches incidents", async () => {
  await page.click(".tb-incident");
  await page.screenshot({ path: `${out}/incidents.png` });
  await page.click(".inc-card:has-text('Palisades')");
  await ready();
  const a = (await store()).incidentId;
  await page.click(".tb-incident");
  await page.click(".inc-card:has-text('Pantanal')");
  await ready();
  const b = (await store()).incidentId;
  await page.waitForTimeout(1500);
  return a === "palisades-2025" && b === "pantanal-2024";
});

await check("picker: archive search, world map pins, live tab", async () => {
  await page.click(".tb-incident");
  await page.waitForTimeout(1500);
  const pins = await page.locator(".wm-pin:not(.static)").count();
  const total = await st(() => window.__store.getState().index.length);
  await page.fill(".picker-bar input", "japan");
  const filtered = await page.locator(".inc-card").count();
  await page.fill(".picker-bar input", "");
  const liveN = await st(() => window.__store.getState().index.filter((i) => i.live).length);
  let liveOk = true;
  if (liveN) {
    await page.click(".picker-bar button:has-text('Burning now')");
    liveOk = (await page.locator(".inc-card").count()) === liveN && (await page.locator(".inc-card .live-tag").count()) === liveN;
  }
  await page.keyboard.press("Escape");
  return pins === total && filtered >= 1 && filtered < total && liveOk;
});

await check("critical fire weather shows as key events and chart bands", async () => {
  await page.click(".tb-incident");
  await page.click(".inc-card:has-text('Smokehouse')");
  await ready();
  await page.waitForTimeout(800);
  const ev = await page.locator(".events-list", { hasText: "Critical fire weather" }).count();
  await page.locator(".chart-tabs button", { hasText: "Fire weather" }).click();
  await page.waitForTimeout(300);
  const bands = await page.locator(".chart rect title", { hasText: "Critical fire weather" }).count();
  await page.locator(".chart-tabs button", { hasText: "Fire power" }).click();
  return ev >= 1 && bands >= 1;
});

await check("live fire opens on 'now' with model weather and no severity layer", async () => {
  const live = await st(() => window.__store.getState().index.find((i) => i.live)?.id ?? null);
  if (!live) return true; // build without a live scan
  await page.click(".tb-live");
  await page.click(".inc-card >> nth=0");
  await ready();
  await page.waitForTimeout(1000);
  const s = await store();
  const end = await st(() => Date.parse(window.__store.getState().bundle.meta.end) / 1000);
  const sev = await page.locator(".layer", { hasText: "Burn severity" }).count();
  const tag = await page.locator(".tb-incident .live-tag").count();
  return s.incidentId.startsWith("live-") && Math.abs(s.time - end) < 3600 && sev === 0 && tag === 1;
});

await check("Earth: globe of every fire, replay, selection, fly-in to a replay and back", async () => {
  await page.goto(base, { waitUntil: "domcontentloaded" });
  const world = await page.waitForFunction(() => window.__store && window.__store.getState().index.length > 0, null, { timeout: 60000 }).then(() => st(() => window.__store.getState().worldPath));
  if (!world) return true; // build without the global scan: a bare visit opens the flagship replay
  await page.waitForFunction(() => window.__globe && window.__globe.getLayer("fire-core") && window.__globe.getGlobalState().frame > 0, null, { timeout: 60000 });
  if (await page.locator(".welcome").count()) await page.click("[data-action='welcome-close']");
  await page.waitForFunction(() => window.__globe.queryRenderedFeatures({ layers: ["fire-core"] }).length > 100, null, { timeout: 60000 });
  await page.screenshot({ path: `${out}/globe.png` });
  const f0 = await st(() => window.__globe.getGlobalState().frame);
  const kpi = await page.locator(".gp-kpi .val").first().textContent();
  const regions = await page.locator(".gp-reg").count();
  await page.click(".gp-item[data-complex='0']");
  await page.waitForSelector(".globe-sel[data-sel='complex']");
  await page.click("[data-action='globe-play']");
  await page.waitForTimeout(1200);
  const f1 = await st(() => window.__globe.getGlobalState().frame);
  await page.click("[data-action='globe-play']");
  await page.keyboard.press("Escape");
  const card = await page.locator(".globe-sel").count();
  // open a replay from the globe: a live fire when the build has one, else an archive chip
  const live = await page.locator(".gp-item .dot.live").count();
  if (live) await page.locator(".gp-item:has(.dot.live)").first().click();
  else await page.locator(".gp-chip", { hasText: "Park" }).click();
  await page.waitForSelector(".globe-sel[data-sel='incident']");
  await page.click("[data-action='globe-open']");
  await page.waitForFunction(() => !document.querySelector(".globe") && window.__store.getState().bundle && window.__map?.getLayer("fire"), null, { timeout: 90000 });
  const opened = await st(() => window.__store.getState().incidentId);
  // back out to the Earth from the top bar, then Escape returns to the replay
  await page.click("[data-action='globe']");
  await page.waitForSelector(".globe");
  await page.waitForTimeout(800);
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => !document.querySelector(".globe"), null, { timeout: 5000 });
  const view = await page.waitForFunction(() => !location.search.includes("view=globe"), null, { timeout: 3000 }).then(() => false, () => true);
  const ok = /\d/.test(kpi ?? "") && regions === 6 && f1 !== f0 && card === 0 && !!opened && (live ? opened.startsWith("live-") : opened === "park-2024") && !view;
  if (!ok) throw new Error(JSON.stringify({ kpi, regions, f0, f1, card, opened, live, view }));
  return true;
});

// mobile
const m = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
m.on("pageerror", (e) => errors.push(`mobile pageerror: ${e.message}`));
if (part === parts || only) {
  await m.goto(`${base}?incident=palisades-2025`, { waitUntil: "domcontentloaded" });
  await m.waitForFunction(() => window.__map && window.__map.getLayer("fire"), null, { timeout: 60000 });
}
await check("mobile: everything fits, drawer opens", async () => {
  const overflow = await m.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  const offscreen = await m.evaluate(() => [...document.querySelectorAll(".topbar button, .topbar select")].filter((e) => {
    const r = e.getBoundingClientRect();
    return getComputedStyle(e).display !== "none" && r.width > 0 && r.right > window.innerWidth + 1;
  }).map((e) => e.textContent || e.getAttribute("aria-label")));
  await m.click('button[aria-label="Panel"]');
  await m.waitForTimeout(500);
  const open = await m.locator(".right.open").count();
  await m.screenshot({ path: `${out}/mobile-drawer.png` });
  if (offscreen.length) throw new Error(`off-screen: ${offscreen.join(", ")}`);
  return !overflow && open === 1;
});

await check("mobile: the tour card leaves the top of each panel in view", async () => {
  await m.evaluate(() => window.__store.getState().set({ guide: 0 }));
  const covered = [];
  for (const step of ["now", "layers", "weather", "forecast", "camera"]) {
    for (let n = 0; n < 20; n++) {
      await m.waitForSelector('.guide-card[data-settled="true"]', { timeout: 30000 });
      if ((await m.getAttribute(".guide-card", "data-step")) === step) break;
      await m.evaluate(() => window.__store.getState().set({ guide: window.__store.getState().guide + 1 }));
      await m.waitForTimeout(150);
    }
    let hit = 1;
    // the card and the ring glide into place
    for (let n = 0; n < 25 && hit; n++) {
      await m.waitForTimeout(300);
      hit = await m.evaluate(() => {
        const [a, b] = [".guide-card", ".guide-ring"].map((q) => document.querySelector(q).getBoundingClientRect());
        if (b.width < 20) return 1;
        const end = Math.min(b.bottom, b.top + 280);
        return Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) * Math.max(0, Math.min(a.bottom, end) - Math.max(a.top, b.top));
      });
    }
    if (hit) covered.push(step);
  }
  await m.evaluate(() => window.__store.getState().set({ guide: null, sheetOpen: false, cameraOpen: false, mode: "incident" }));
  if (covered.length) throw new Error(`covered: ${covered.join(", ")}`);
});

await check("mobile: Earth view fits, panel is a bottom sheet", async () => {
  const world = await m.evaluate(() => window.__store.getState().worldPath);
  if (!world) return true;
  await m.click("[data-action='globe']");
  await m.waitForFunction(() => window.__globe && window.__globe.getLayer("fire-core"), null, { timeout: 60000 });
  await m.waitForTimeout(2500);
  const overflow = await m.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  const r = await m.evaluate(() => {
    const p = document.querySelector(".globe-panel").getBoundingClientRect();
    const pl = document.querySelector(".globe-player").getBoundingClientRect();
    return { panelBottom: p.bottom, panelTop: p.top, playerBottom: pl.bottom, playerRight: pl.right, h: innerHeight, w: innerWidth };
  });
  await m.screenshot({ path: `${out}/mobile-globe.png` });
  return !overflow && Math.abs(r.panelBottom - r.h) < 2 && r.playerBottom <= r.panelTop + 1 && r.playerRight <= r.w;
});

console.log(results.join("\n"));
console.log(errors.length ? `\n${errors.length} page errors:\n${errors.join("\n")}` : "\nno page errors");
await browser.close();
process.exit(results.some((r) => r.startsWith("FAIL")) || errors.length ? 1 : 0);
