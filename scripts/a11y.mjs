// Accessibility audit: runs axe-core on the replay (light and dark), the Earth view and the
// dialogs, and fails on any violation.
//
//   npm run build && npx vite preview --port 4173 &
//   npm i --no-save playwright axe-core && npx playwright install chromium
//   node scripts/a11y.mjs [http://127.0.0.1:4173/]

import { createRequire } from "node:module";

let chromium, axePath;
try {
  ({ chromium } = await import("playwright"));
  axePath = createRequire(import.meta.url).resolve("axe-core/axe.min.js");
} catch {
  console.error("needs playwright and axe-core: npm i --no-save playwright axe-core && npx playwright install chromium");
  process.exit(2);
}
const base = process.argv[2] ?? "http://127.0.0.1:4173/";
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM || undefined,
  args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"],
});
const page = await browser.newPage({ viewport: { width: 1600, height: 940 } });
let failed = 0;

async function audit(label) {
  await page.addScriptTag({ path: axePath });
  const violations = await page.evaluate(async () => {
    const r = await window.axe.run(document, { resultTypes: ["violations"] });
    return r.violations.map((v) => ({ id: v.id, impact: v.impact, help: v.help, nodes: v.nodes.slice(0, 5).map((n) => n.target.join(" ")) }));
  });
  console.log(`${violations.length ? "FAIL" : "ok  "}  ${label}${violations.length ? `: ${violations.length} rules` : ""}`);
  for (const v of violations) console.log(`      [${v.impact}] ${v.id}: ${v.help}\n        ${v.nodes.join("\n        ")}`);
  failed += violations.length;
}
const set = (patch) => page.evaluate((p) => window.__store.getState().set(p), patch);

await page.goto(`${base}?incident=park-2024`, { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => window.__store?.getState().bundle && window.__store.getState().loading == null, null, { timeout: 60000 });
await page.waitForTimeout(2500);
await audit("replay, light theme");
for (const mode of ["drones", "resources"]) {
  await set({ mode });
  await page.waitForTimeout(800);
  await audit(`replay, ${mode} mode`);
}
await set({ mode: "incident", theme: "dark" });
await page.waitForTimeout(800);
await audit("replay, dark theme");
await set({ theme: "light" });
await set({ welcome: true });
await page.waitForTimeout(1000);
await audit("welcome");
await set({ welcome: false, guide: 5 });
await page.waitForTimeout(1600);
await audit("newcomer tour");
await set({ guide: null, sheetOpen: false });
await set({ cinema: true });
await page.waitForTimeout(1500);
await audit("cinema mode");
await set({ cinema: false });
for (const panel of ["incidents", "fires", "about", "keys"]) {
  await set({ panel });
  await page.waitForTimeout(1000);
  await audit(`dialog: ${panel}`);
  await set({ panel: null });
}
await set({ globe: true });
await page.waitForSelector(".gp-count", { timeout: 60000 }).catch(() => {});
await page.waitForTimeout(2000);
await audit("Earth view");
await browser.close();
process.exit(failed ? 1 : 0);
