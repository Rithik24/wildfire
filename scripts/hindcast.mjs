// Forecast skill of the spread model on every archive fire, through the app's own worker:
// a 24 h forecast every 12 h, each scored against the satellite-observed growth.
//
//   npm run build && npx vite preview --port 4173 &
//   node scripts/hindcast.mjs [http://127.0.0.1:4173/]
//
// Prints per-fire and overall mean Sørensen (new growth only) for the model and for the
// uniform-buffer reference, the numbers quoted in the README.

import { chromium } from "playwright";

const base = process.argv[2] ?? "http://127.0.0.1:4173/";
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined, args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const index = await (await fetch(new URL("data/index.json", base))).json();
const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : NaN);
const all = [];
const perFire = [];
console.log("fire               n   model  buffer  model ahead");
for (const inc of index.incidents.filter((i) => !i.live)) {
  const page = await browser.newPage();
  await page.goto(`${base}?incident=${inc.id}`, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => window.__store?.getState().bundle && window.__store.getState().modelInfo, null, { timeout: 90000 });
  await page.evaluate(() => document.querySelector('[data-action="hindcast"]').click());
  await page.waitForFunction(() => window.__store.getState().hindcast?.status === "done", null, { timeout: 600000 });
  const pts = await page.evaluate(() => window.__store.getState().hindcast.points);
  await page.close();
  all.push(...pts);
  if (pts.length) perFire.push([mean(pts.map((p) => p.sorensen)), mean(pts.map((p) => p.sorensenRef))]);
  const ahead = pts.filter((p) => p.sorensen > p.sorensenRef).length;
  console.log(`${inc.id.padEnd(18)} ${String(pts.length).padStart(2)}   ${mean(pts.map((p) => p.sorensen)).toFixed(3)}  ${mean(pts.map((p) => p.sorensenRef)).toFixed(3)}   ${ahead}/${pts.length}`);
}
console.log(`\nall forecasts      ${all.length}  ${mean(all.map((p) => p.sorensen)).toFixed(3)}  ${mean(all.map((p) => p.sorensenRef)).toFixed(3)}   ${all.filter((p) => p.sorensen > p.sorensenRef).length}/${all.length}`);
console.log(`mean of fires          ${mean(perFire.map((p) => p[0])).toFixed(3)}  ${mean(perFire.map((p) => p[1])).toFixed(3)}`);
await browser.close();
