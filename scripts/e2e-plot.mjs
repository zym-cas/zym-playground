#!/usr/bin/env node
/**
 * Interactive plot / bode end-to-end gate.
 *
 * Checks, in a real Chromium:
 *   - `series` renders ascending powers with O(·) pinned last;
 *   - left/right rows share one baseline (delta < 1px) and the active-line
 *     band reaches the centre divider without a white strip;
 *   - `plot` / `bode` cards render with sliders and a JIT backend label;
 *   - sliders, wheel zoom and drags only send `sample-plot` messages (the
 *     document evaluation count never grows);
 *   - high-frequency wheel events are coalesced to at most two samples;
 *   - the Bode crosshair tooltip shows f / dB / °;
 *   - no console errors.
 *
 * Usage: node scripts/e2e-plot.mjs [url]
 *   URL defaults to http://localhost:5199/ (start `npm run dev -- --port 5199`).
 */
import { launchBrowser, sleep, waitReady } from "./sheet-e2e.mjs";

const URL = process.argv[2] ?? process.env.ZYM_E2E_URL ?? "http://localhost:5199/#playground";
const SOURCE = [
  "# 函数图像与交互调参",
  "plot([a * exp(-b*x) * sin(w*x), a * exp(-b*x)], x, 0, 15, {a: 1, b: 0.25, w: 3})",
  "series(cos(x), x, 0, 6)",
  "plot(1/x, x, -5, 5)",
  "bode(1/(1 + s*R*C), s, 10, 1e6, {R: 1000, C: 1e-6})",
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

const browser = await launchBrowser({ width: 1360, height: 1100 });
try {
  const page = await browser.newPage();
  const consoleErrors = [];
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  page.on("pageerror", (error) => consoleErrors.push(String(error)));

  // Count Worker messages by type before any app code runs.
  await page.evaluateOnNewDocument(() => {
    window.__workerSends = {};
    const original = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (message, transfer) {
      const type = message && typeof message === "object" ? message.type : "unknown";
      window.__workerSends[type] = (window.__workerSends[type] ?? 0) + 1;
      return original.call(this, message, transfer);
    };
  });

  await page.goto(URL, { waitUntil: "networkidle0", timeout: 120000 });
  await page.evaluate((source) => localStorage.setItem("zym-sheet-doc", source), SOURCE);
  await page.reload({ waitUntil: "networkidle0" });
  await waitReady(page);
  await page.evaluate(() => document.fonts.ready);
  await page.waitForFunction(
    () => document.querySelectorAll(".zym-plot-card").length >= 3,
    { timeout: 30000 },
  );
  await sleep(800);

  console.log("rendering");
  const rendered = await page.evaluate(() => ({
    series: document.querySelector(
      '.zym-result-math annotation[encoding="application/x-tex"]',
    )?.textContent ?? null,
    cards: [...document.querySelectorAll(".zym-plot-card")].map((card) => ({
      id: card.dataset.plotId,
      kind: card.dataset.plotKind,
      backend: card.dataset.backend,
      params: [...card.querySelectorAll(".zym-plot-param__name")].map(
        (node) => node.textContent,
      ),
      metric: card.querySelector(".zym-plot-metric")?.textContent ?? "",
      error: card.querySelector(".zym-plot-error")?.textContent ?? null,
    })),
    resultErrors: [...document.querySelectorAll(".zym-result-error")].map(
      (node) => node.textContent,
    ),
    emptyFallbacks: [...document.querySelectorAll(".zym-result-fallback")].map(
      (node) => node.textContent,
    ),
  }));
  console.log(JSON.stringify(rendered, null, 1));

  check(
    rendered.series ===
      "1 - \\frac{x^{2}}{2} + \\frac{x^{4}}{24} + \\mathcal{O}\\left(x^{6}\\right)",
    "series is ascending with O(·) last",
    rendered.series,
  );
  check(rendered.cards.length >= 3, "three plot cards rendered", rendered.cards.length);
  const first = rendered.cards.find((card) => card.kind === "cartesian");
  const bode = rendered.cards.find((card) => card.kind === "bode");
  check(
    first !== undefined && JSON.stringify(first.params) === JSON.stringify(["a", "b", "w"]),
    "plot extracted a/b/w sliders",
    first?.params,
  );
  check(
    bode !== undefined &&
      JSON.stringify(bode.params) === JSON.stringify(["C", "R"]) &&
      bode.backend === "Zym JIT",
    "bode uses device sliders and the complex micro-JIT",
    bode,
  );
  check(first?.backend === "Zym JIT", "plot uses the real micro-JIT", first?.backend);
  check(rendered.resultErrors.length === 0, "no block-level errors", rendered.resultErrors);
  check(rendered.emptyFallbacks.length === 0, "no raw-LaTeX fallback rows");

  console.log("geometry");
  const geometry = await page.evaluate(() => {
    const lines = [...document.querySelectorAll(".cm-line")];
    const active = document.querySelector(".cm-activeLine")?.getBoundingClientRect();
    const divider = document.querySelector(".zym-sheet__divider")?.getBoundingClientRect();
    const rows = [...document.querySelectorAll(".zym-result-block")].map((row) => {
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
    return {
      rows,
      activeGap: active && divider ? divider.left - active.right : null,
      activeRadius: active ? getComputedStyle(document.querySelector(".cm-activeLine")).borderRadius : null,
    };
  });
  console.log(JSON.stringify(geometry, null, 1));
  check(
    geometry.rows.every((row) => row.delta !== null && row.delta < 1),
    "every result row is aligned with its source line (<1px)",
    geometry.rows,
  );
  check(
    geometry.activeGap !== null && Math.abs(geometry.activeGap) < 1,
    "active-line highlight reaches the divider",
    geometry.activeGap,
  );
  check(geometry.activeRadius === "0px", "active-line highlight has square corners", geometry.activeRadius);

  console.log("active band on a plot row");
  await page.click(".zym-sheet-editor .cm-content");
  await page.keyboard.down("Control");
  await page.keyboard.press("Home");
  await page.keyboard.up("Control");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await sleep(300);
  const activeBand = await page.evaluate(() => {
    const active = document.querySelector(".cm-activeLine")?.getBoundingClientRect();
    const row = document.querySelector('.zym-result-block[data-active="true"]')?.getBoundingClientRect();
    return active && row
      ? { top: Math.abs(active.top - row.top), bottom: Math.abs(active.bottom - row.bottom) }
      : null;
  });
  console.log(JSON.stringify(activeBand));
  check(
    activeBand !== null && activeBand.top < 1 && activeBand.bottom < 1.5,
    "active band covers the plot card on both sides",
    activeBand,
  );

  console.log("fast channel");
  const sends = () => page.evaluate(() => ({ ...window.__workerSends }));
  const before = await sends();

  const slider = await (await page.$('.zym-plot-card[data-plot-kind="cartesian"] .zym-plot-param__slider')).asElement();
  await slider.focus();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await sleep(350);
  const afterSlider = await sends();
  check(
    (afterSlider["sample-plot"] ?? 0) > (before["sample-plot"] ?? 0),
    "slider sends sample-plot",
    afterSlider,
  );
  check(
    (afterSlider["eval-document"] ?? 0) === (before["eval-document"] ?? 0),
    "slider never re-evaluates the document",
    afterSlider,
  );

  const beforeBode = await sends();
  const bodeSlider = await (
    await page.$('.zym-plot-card[data-plot-kind="bode"] .zym-plot-param__slider')
  ).asElement();
  await bodeSlider.focus();
  await page.keyboard.press("ArrowRight");
  await sleep(350);
  const afterBode = await sends();
  check(
    (afterBode["sample-plot"] ?? 0) > (beforeBode["sample-plot"] ?? 0) &&
      (afterBode["eval-document"] ?? 0) === (beforeBode["eval-document"] ?? 0),
    "bode device slider resamples without a document pass",
    afterBode,
  );

  // Steady-state interaction latency (Worker-side sampleMs), measured after
  // the first document sample so compile / first-run warm-up is excluded.
  const benchSliders = async (kind, sliderIndex, count) => {
    const card = (await page.$$(`.zym-plot-card[data-plot-kind="${kind}"]`))[0];
    const sliders = await card.$$(".zym-plot-param__slider");
    const slider = sliders[sliderIndex];
    await slider.evaluate((node) => node.scrollIntoView({ block: "center" }));
    await slider.focus();
    const values = [];
    for (let index = 0; index < count; index += 1) {
      await page.keyboard.press("ArrowRight");
      await sleep(70);
      const text = await card.evaluate(
        (node) => node.querySelector(".zym-plot-metric")?.textContent ?? "",
      );
      const match = /·\s*([0-9.]+)\s*ms/.exec(text);
      if (match) values.push(Number(match[1]));
    }
    values.sort((left, right) => left - right);
    return {
      kind,
      n: values.length,
      min: values[0],
      p50: values[Math.floor(values.length * 0.5)],
      p90: values[Math.floor(values.length * 0.9)],
      max: values[values.length - 1],
    };
  };
  const plotBench = await benchSliders("cartesian", 0, 12);
  const bodeBench = await benchSliders("bode", 1, 12);
  console.log("interaction latency", { plotBench, bodeBench });
  check(
    plotBench.p50 < 1 && bodeBench.p50 < 1,
    "interactive resampling is sub-millisecond (p50) for plot and bode",
    { plotBench, bodeBench },
  );

  const cartesianCanvas = await page.$(
    '.zym-plot-card[data-plot-kind="cartesian"]:last-of-type canvas, .zym-plot-card[data-plot-kind="cartesian"] canvas',
  );
  await cartesianCanvas.evaluate((node) => node.scrollIntoView({ block: "center" }));
  await sleep(250);
  const canvasBox = await cartesianCanvas.boundingBox();
  await page.mouse.move(canvasBox.x + canvasBox.width / 2, canvasBox.y + canvasBox.height / 2);
  const beforeWheel = await sends();
  // Ten synchronous wheel events must collapse into at most two samples.
  await page.evaluate(() => {
    const canvas = document.querySelector(".zym-plot-canvas");
    for (let index = 0; index < 10; index += 1) {
      canvas.dispatchEvent(
        new WheelEvent("wheel", { deltaY: -40, clientX: 200, clientY: 120, bubbles: true, cancelable: true }),
      );
    }
  });
  await sleep(400);
  const afterWheel = await sends();
  const wheelSamples = (afterWheel["sample-plot"] ?? 0) - (beforeWheel["sample-plot"] ?? 0);
  check(wheelSamples >= 1 && wheelSamples <= 2, "wheel events are rAF-coalesced", wheelSamples);
  check(
    (afterWheel["eval-document"] ?? 0) === (beforeWheel["eval-document"] ?? 0),
    "wheel zoom never re-evaluates the document",
    afterWheel,
  );

  const beforeDrag = await sends();
  await page.mouse.move(canvasBox.x + canvasBox.width * 0.5, canvasBox.y + canvasBox.height * 0.5);
  await page.mouse.down();
  await page.mouse.move(canvasBox.x + canvasBox.width * 0.35, canvasBox.y + canvasBox.height * 0.45, { steps: 6 });
  await page.mouse.up();
  await sleep(350);
  const afterDrag = await sends();
  check(
    (afterDrag["sample-plot"] ?? 0) > (beforeDrag["sample-plot"] ?? 0),
    "dragging pans and resamples",
    afterDrag,
  );
  check(
    (afterDrag["eval-document"] ?? 0) === (beforeDrag["eval-document"] ?? 0),
    "dragging never re-evaluates the document",
    afterDrag,
  );

  await page.click('.zym-plot-tool[title="重置视野"]');
  await sleep(300);

  console.log("bode hover");
  const phaseCanvas = await page.$(".zym-bode canvas:nth-of-type(2)");
  await phaseCanvas.evaluate((node) => node.scrollIntoView({ block: "center" }));
  await sleep(250);
  const phaseBox = await phaseCanvas.boundingBox();
  await page.mouse.move(phaseBox.x + phaseBox.width * 0.4, phaseBox.y + 60);
  await sleep(250);
  const tooltip = await page.evaluate(
    () => document.querySelector(".zym-bode-tooltip")?.textContent ?? null,
  );
  check(
    typeof tooltip === "string" && tooltip.includes("dB") && tooltip.includes("°"),
    "bode tooltip shows f, magnitude and phase",
    tooltip,
  );

  await page.hover('.zym-plot-card[data-plot-kind="bode"]');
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
  await page.click('.zym-plot-tool[title="导出 PNG"]');
  await sleep(400);
  const downloads = await page.evaluate(() => window.__downloads);
  console.log("downloads", downloads);
  check(
    downloads.length === 1 &&
      /^zym-(plot|bode)-\d+\.png$/.test(downloads[0].name) &&
      downloads[0].href.startsWith("blob:"),
    "export PNG builds a downloadable image",
    downloads,
  );

  const finalSends = await sends();
  console.log("worker messages", finalSends);
  check(
    (finalSends["eval-document"] ?? 0) <= 2,
    "only the initial document evaluations ran",
    finalSends["eval-document"],
  );
  check(consoleErrors.length === 0, "consoleErrors is empty", consoleErrors);

  await page.evaluate(() => document.querySelector(".zym-scroll")?.scrollTo(0, 220));
  await sleep(200);
  await page.screenshot({ path: "preview/plot-e2e.png" });
  console.log("screenshot: preview/plot-e2e.png");
} finally {
  await browser.close();
}

if (failures.length > 0) {
  console.error(`\n${failures.length} check(s) failed:\n- ${failures.join("\n- ")}`);
  process.exitCode = 1;
} else {
  console.log("\nall plot e2e checks passed");
}
