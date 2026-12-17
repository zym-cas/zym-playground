#!/usr/bin/env node
/**
 * Tier-2 Plotly end-to-end gate.
 *
 * Checks in a real Chromium (X11; WebGL is required for `surface`):
 *   - a normal 2D sheet downloads **no** Plotly chunk;
 *   - the 3D example loads the async Plotly chunk and renders surface/polar/
 *     contour cards with the shared low-saturation theme;
 *   - rotating the surface and then dragging the parameter slider preserves
 *     the camera (`uirevision`) while only sending `sample-plot`;
 *   - cards below the Plotly cards stay aligned with their source lines;
 *   - light and dark themes both render without console errors.
 *
 * Usage:
 *   npm run build && npm run preview -- --port 4173
 *   node scripts/e2e-plotly.mjs [url]
 */
import puppeteer from "puppeteer-core";

import { sleep, waitReady } from "./sheet-e2e.mjs";

const URL = process.argv[2] ?? process.env.ZYM_E2E_URL ?? "http://localhost:4173/#playground";
const CHROME = process.env.CHROME_PATH ?? "/usr/bin/chromium-browser";

const CALCULUS = [
  "# 微积分：求导、积分、极限与级数展开",
  "f = x^3 - 3*x + 1",
  "diff(f, x)",
  "integrate(3*x^2 - 3, x)",
  "limit(sin(x)/x, x, 0)",
  "series(cos(x), x, 0, 6)",
].join("\n");

const failures = [];
function check(condition, label, detail) {
  if (condition) {
    console.log(`  ✓ ${label}`);
  } else {
    failures.push(label);
    console.error(`  ✗ ${label}${detail === undefined ? "" : ` — ${JSON.stringify(detail)}`}`);
  }
}

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: false,
  defaultViewport: { width: 1360, height: 1100, deviceScaleFactor: 1 },
  args: [
    "--no-sandbox",
    "--disable-dev-shm-usage",
    "--hide-scrollbars",
    "--ignore-gpu-blocklist",
    "--enable-unsafe-swiftshader",
    "--window-size=1360,1100",
  ],
});

try {
  const page = await browser.newPage();
  const consoleErrors = [];
  const requests = [];
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  page.on("pageerror", (error) => consoleErrors.push(String(error)));
  page.on("request", (request) => requests.push(request.url()));
  await page.evaluateOnNewDocument(() => {
    window.__workerSends = {};
    const original = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (message, transfer) {
      const type = message && typeof message === "object" ? message.type : "unknown";
      window.__workerSends[type] = (window.__workerSends[type] ?? 0) + 1;
      return original.call(this, message, transfer);
    };
  });

  // ── 1. normal 2D sheet: no Plotly request ───────────────────────────────
  console.log("2D sheet");
  await page.goto(URL, { waitUntil: "networkidle0", timeout: 120000 });
  await waitReady(page);
  await page.evaluate((source) => localStorage.setItem("zym-sheet-doc", source), CALCULUS);
  await page.reload({ waitUntil: "networkidle0" });
  await waitReady(page);
  await sleep(1200);
  const plotlyBefore = requests.filter((url) => /plotly/i.test(url));
  const cardsBefore = await page.evaluate(() => document.querySelectorAll(".zym-plot-card").length);
  check(cardsBefore === 0, "calculus sheet has no plot cards", cardsBefore);
  check(plotlyBefore.length === 0, "no Plotly asset requested for a 2D sheet", plotlyBefore);
  const sendsBefore = await page.evaluate(() => ({ ...window.__workerSends }));
  console.log("worker messages", sendsBefore);

  // ── 2. switch to the 3D example via the examples menu ───────────────────
  console.log("Tier-2 example");
  await page.click('header button[title="载入一份多行演算示例"]');
  await sleep(200);
  const clicked = await page.evaluate(() => {
    const item = [...document.querySelectorAll(".zym-menu button, .zym-menu [role=menuitem], .zym-menu a")]
      .find((node) => (node.textContent ?? "").includes("3D 曲面、极坐标与等高线"));
    if (item === undefined) return false;
    item.click();
    return true;
  });
  check(clicked, "examples menu contains the 3D/polar/contour template");
  await page.waitForFunction(
    () => document.querySelectorAll(".zym-plot-card").length >= 3,
    { timeout: 60000 },
  );
  await page.waitForFunction(
    () => [...document.querySelectorAll(".zym-plot-card")].every(
      (card) => card.querySelector(".zym-plot-loading") === null,
    ),
    { timeout: 60000 },
  );
  await sleep(1200);

  const plotlyChunk = requests.filter((url) => /plotly\.min-.*\.js/i.test(url));
  check(plotlyChunk.length === 1, "Plotly async chunk requested exactly once", plotlyChunk);
  const cards = await page.evaluate(() =>
    [...document.querySelectorAll(".zym-plot-card")].map((card) => ({
      kind: card.dataset.plotKind,
      tier: card.dataset.tier,
      backend: card.dataset.backend,
      metric: card.querySelector(".zym-plot-metric")?.textContent ?? "",
      loading: card.querySelector(".zym-plot-loading")?.textContent ?? null,
      plotly: card.querySelector(".zym-plotly") !== null,
      canvases: card.querySelectorAll("canvas").length,
      svgs: card.querySelectorAll("svg").length,
    })),
  );
  console.log(JSON.stringify(cards, null, 1));
  const kinds = cards.map((card) => card.kind);
  check(
    ["surface3d", "polar", "contour"].every((kind) => kinds.includes(kind)),
    "surface3d / polar / contour cards rendered",
    kinds,
  );
  check(cards.every((card) => card.tier === "2" && card.backend === "Zym JIT"), "Tier-2 cards use Zym JIT", cards);
  check(cards.every((card) => card.loading === null), "no Plotly loading/error overlays", cards);
  const surface = cards.find((card) => card.kind === "surface3d");
  check(surface !== undefined && surface.canvases >= 1, "3D surface created a WebGL canvas", surface);

  // ── 3. camera lock + fast channel ───────────────────────────────────────
  console.log("camera / fast channel");
  const surfaceCard = await page.$('.zym-plot-card[data-plot-kind="surface3d"]');
  await surfaceCard.evaluate((node) => node.scrollIntoView({ block: "center" }));
  await sleep(300);
  const readCamera = () =>
    page.evaluate(() => {
      const container = document.querySelector('.zym-plot-card[data-plot-kind="surface3d"] .zym-plotly');
      const eye = container?._fullLayout?.scene?.camera?.eye;
      return eye === undefined ? null : { x: eye.x, y: eye.y, z: eye.z };
    });
  const cameraInitial = await readCamera();
  const box = await surfaceCard.boundingBox();
  const plotBox = await (await page.$('.zym-plot-card[data-plot-kind="surface3d"] .zym-plotly')).boundingBox();
  await page.mouse.move(plotBox.x + plotBox.width * 0.45, plotBox.y + plotBox.height * 0.45);
  await page.mouse.down();
  await page.mouse.move(plotBox.x + plotBox.width * 0.62, plotBox.y + plotBox.height * 0.32, { steps: 8 });
  await page.mouse.up();
  await sleep(400);
  const cameraRotated = await readCamera();
  check(cameraInitial !== null && cameraRotated !== null, "3D camera is readable", { cameraInitial, cameraRotated });
  check(
    cameraInitial !== null &&
      cameraRotated !== null &&
      (Math.abs(cameraInitial.x - cameraRotated.x) > 1e-4 ||
        Math.abs(cameraInitial.y - cameraRotated.y) > 1e-4 ||
        Math.abs(cameraInitial.z - cameraRotated.z) > 1e-4),
    "dragging rotates the 3D camera",
    { cameraInitial, cameraRotated },
  );

  const sendsBeforeSlider = await page.evaluate(() => ({ ...window.__workerSends }));
  const slider = await (await page.$('.zym-plot-card[data-plot-kind="surface3d"] .zym-plot-param__slider')).asElement();
  await slider.focus();
  const sampleTimes = [];
  for (let index = 0; index < 6; index += 1) {
    await page.keyboard.press("ArrowRight");
    await sleep(120);
    const metric = await surfaceCard.evaluate(
      (node) => node.querySelector(".zym-plot-metric")?.textContent ?? "",
    );
    const match = /·\s*([0-9.]+)\s*ms/.exec(metric);
    if (match) sampleTimes.push(Number(match[1]));
  }
  await sleep(300);
  const sendsAfterSlider = await page.evaluate(() => ({ ...window.__workerSends }));
  const cameraAfterSlider = await readCamera();
  sampleTimes.sort((left, right) => left - right);
  const median = sampleTimes[Math.floor(sampleTimes.length / 2)] ?? Number.NaN;
  console.log("3D sample ms", sampleTimes, "median", median);
  check(
    cameraAfterSlider !== null &&
      cameraRotated !== null &&
      Math.abs(cameraAfterSlider.x - cameraRotated.x) < 1e-6 &&
      Math.abs(cameraAfterSlider.y - cameraRotated.y) < 1e-6 &&
      Math.abs(cameraAfterSlider.z - cameraRotated.z) < 1e-6,
    "slider update preserves the rotated camera",
    { cameraRotated, cameraAfterSlider },
  );
  check(
    (sendsAfterSlider["sample-plot"] ?? 0) > (sendsBeforeSlider["sample-plot"] ?? 0),
    "3D slider sends sample-plot",
    sendsAfterSlider,
  );
  check(
    (sendsAfterSlider["eval-document"] ?? 0) === (sendsBeforeSlider["eval-document"] ?? 0),
    "3D slider never re-evaluates the document",
    sendsAfterSlider,
  );
  check(Number.isFinite(median) && median < 20, "3D grid resampling stays fast", sampleTimes);

  // Reset must restore the default 3D camera, and PNG export must work.
  await page.hover('.zym-plot-card[data-plot-kind="surface3d"]');
  await page.click('.zym-plot-card[data-plot-kind="surface3d"] .zym-plot-tool[title="重置视野"]');
  await sleep(800);
  const cameraReset = await readCamera();
  check(
    cameraInitial !== null &&
      cameraReset !== null &&
      Math.abs(cameraReset.x - cameraInitial.x) < 1e-5 &&
      Math.abs(cameraReset.y - cameraInitial.y) < 1e-5 &&
      Math.abs(cameraReset.z - cameraInitial.z) < 1e-5,
    "reset restores the default 3D camera",
    { cameraInitial, cameraReset },
  );

  await page.evaluate(() => {
    window.__downloads = [];
    const original = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () {
      if (this.download) {
        window.__downloads.push({ name: this.download, href: this.href });
        return;
      }
      return original.call(this);
    };
  });
  await page.click('.zym-plot-card[data-plot-kind="surface3d"] .zym-plot-tool[title="导出 PNG"]');
  await sleep(1200);
  const downloads = await page.evaluate(() => window.__downloads);
  console.log("downloads", downloads.map((item) => item.name));
  check(
    downloads.length === 1 &&
      /^zym-surface3d-\d+\.png$/.test(downloads[0].name) &&
      /^(data:image\/png|blob:)/.test(downloads[0].href),
    "3D card exports a PNG",
    downloads,
  );

  // ── 4. alignment below the three cards ──────────────────────────────────
  console.log("alignment");
  const alignment = await page.evaluate(() => {
    const lines = [...document.querySelectorAll(".cm-line")];
    return [...document.querySelectorAll(".zym-result-block")].map((row) => {
      const lineNumber = Number((row.getAttribute("aria-label") ?? "").replace(/\D+/g, ""));
      const line = lines[lineNumber - 1];
      return {
        line: lineNumber,
        delta:
          line === undefined
            ? null
            : Math.abs(line.getBoundingClientRect().top - row.getBoundingClientRect().top),
      };
    });
  });
  console.log(JSON.stringify(alignment));
  check(
    alignment.every((row) => row.delta !== null && row.delta < 1),
    "rows below Tier-2 cards stay aligned (<1px)",
    alignment,
  );

  // ── 5. light / dark screenshots ─────────────────────────────────────────
  await page.evaluate(() => document.querySelector(".zym-scroll")?.scrollTo(0, 0));
  await sleep(400);
  await page.screenshot({ path: "preview/plotly-e2e-light.png" });
  await page.click('header button[aria-label="切换到暗色模式"]');
  await sleep(800);
  const dark = await page.evaluate(() => ({
    theme: document.documentElement.dataset.theme,
    card: getComputedStyle(document.querySelector(".zym-plot-card")).backgroundColor,
    loading: [...document.querySelectorAll(".zym-plot-loading")].map((node) => node.textContent),
  }));
  check(dark.theme === "dark" && dark.card === "rgb(23, 28, 36)", "dark theme applies to Tier-2 cards", dark);
  check(dark.loading.length === 0, "no loading/error overlays in dark mode", dark.loading);
  await page.screenshot({ path: "preview/plotly-e2e-dark.png" });

  // ── 6. unmounting Tier-2 cards purges Plotly without errors ─────────────
  await page.click('header button[title="载入一份多行演算示例"]');
  await sleep(200);
  await page.evaluate(() => {
    const item = [...document.querySelectorAll(".zym-menu button, .zym-menu [role=menuitem], .zym-menu a")]
      .find((node) => (node.textContent ?? "").includes("微积分推导"));
    item?.click();
  });
  await page.waitForFunction(
    () => document.querySelectorAll(".zym-plot-card").length === 0,
    { timeout: 30000 },
  );
  await sleep(500);
  check(
    consoleErrors.length === 0,
    "leaving the 3D example purges Plotly without console errors",
    consoleErrors,
  );

  const sendsFinal = await page.evaluate(() => ({ ...window.__workerSends }));
  console.log("worker messages", sendsFinal);
  check(consoleErrors.length === 0, "consoleErrors is empty", consoleErrors);
  console.log("screenshots: preview/plotly-e2e-light.png, preview/plotly-e2e-dark.png");
} finally {
  await browser.close();
}

if (failures.length > 0) {
  console.error(`\n${failures.length} check(s) failed:\n- ${failures.join("\n- ")}`);
  process.exitCode = 1;
} else {
  console.log("\nall Plotly e2e checks passed");
}
