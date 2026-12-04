#!/usr/bin/env node
/**
 * v2.0 end-to-end smoke: drives the production preview with real Chromium and
 * checks the exact acceptance session from the refactor task.
 *
 * Usage (server must already be running):
 *   npm run build
 *   npx vite preview --port 4173 --strictPort
 *   node scripts/e2e-zim-v2.mjs
 */

import fs from "node:fs/promises";
import path from "node:path";
import puppeteer from "puppeteer-core";

const BASE_URL = process.env.SMOKE_URL ?? "http://localhost:4173/";
const CHROME_PATH = process.env.CHROME_PATH ?? "/usr/bin/chromium-browser";
const ROOT = path.resolve(import.meta.dirname, "..");
const SHOT = path.join(ROOT, "preview", "zym-v2-session.png");
const EDITOR = ".zym-repl-shell .cm-content";
const CARDS = 'article[aria-label*="历史记录"]';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitUntil(fn, { timeout = 120000, interval = 80, label = "condition" } = {}) {
  const started = Date.now();
  let last = null;
  while (Date.now() - started < timeout) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (error) {
      last = error;
    }
    await sleep(interval);
  }
  throw new Error(`timeout waiting for ${label}${last ? `: ${last.message}` : ""}`);
}

async function text(page) {
  return page.$eval(EDITOR, (node) => {
    const placeholder = node.querySelector(".cm-placeholder");
    const raw = node.textContent ?? "";
    return placeholder === null ? raw : raw.replace(placeholder.textContent ?? "", "");
  });
}

async function focus(page) {
  await page.click(EDITOR);
  await page.waitForFunction(() => document.activeElement?.classList.contains("cm-content"), {
    timeout: 5000,
  });
}

async function clear(page) {
  await focus(page);
  await page.keyboard.down("Control");
  await page.keyboard.press("KeyA");
  await page.keyboard.up("Control");
  await page.keyboard.press("Backspace");
  await waitUntil(async () => (await text(page)).trim() === "", { timeout: 5000, label: "clear" });
}

async function submit(page, line, expectedCards) {
  await clear(page);
  await focus(page);
  await page.keyboard.type(line, { delay: 12 });
  await waitUntil(async () => (await text(page)) === line, { timeout: 8000, label: line });
  await page.keyboard.press("Escape");
  await sleep(60);
  await page.keyboard.press("Enter");
  if (expectedCards !== undefined) {
    await page.waitForFunction(
      (count, selector) => {
        const cards = document.querySelectorAll(selector);
        if (cards.length < count) return false;
        const last = cards[cards.length - 1];
        return last instanceof HTMLElement && !last.innerText.includes("正在演算");
      },
      { timeout: 120000, polling: 100 },
      expectedCards,
      CARDS,
    );
  }
}

async function lastCard(page) {
  return page.$$eval(CARDS, (cards) => {
    const card = cards[cards.length - 1];
    if (!card) return null;
    return {
      text: card.innerText.replace(/\s+/gu, " ").trim(),
      latex: [...card.querySelectorAll('annotation[encoding="application/x-tex"]')]
        .map((node) => (node.textContent ?? "").trim())
        .filter(Boolean),
      error: card.innerText.includes("未得出结果"),
      pending: card.innerText.includes("正在演算"),
    };
  });
}

async function resetSession(page) {
  await submit(page, "reset");
  await waitUntil(
    async () => (await page.$$eval(CARDS, (cards) => cards.length)) === 0,
    { timeout: 15000, label: "reset" },
  );
}

async function main() {
  await fs.mkdir(path.dirname(SHOT), { recursive: true });
  const browser = await puppeteer.launch({
    executablePath: CHROME_PATH,
    headless: false,
    defaultViewport: { width: 1280, height: 1100 },
    args: [
      "--headless=new",
      "--no-sandbox",
      "--disable-setuid-sandbox",
      "--disable-dev-shm-usage",
      "--disable-gpu",
      "--hide-scrollbars",
    ],
  });
  const cases = [];
  let page;
  try {
    page = await browser.newPage();
    page.setDefaultTimeout(20000);
    const consoleErrors = [];
    page.on("pageerror", (error) => consoleErrors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error") consoleErrors.push(message.text());
    });
    await page.evaluateOnNewDocument(() => localStorage.setItem("zym-theme", "light"));
    await page.goto(BASE_URL, { waitUntil: "domcontentloaded", timeout: 30000 });
    await page.waitForFunction(() => document.body.innerText.includes("本地就绪"), {
      timeout: 120000,
      polling: 200,
    });
    await page.evaluate(() => document.fonts.ready);

    // A. equations → solve_system → sol = _ → subs
    await submit(page, "equation1 = x + y == 10");
    await submit(page, "equation2 = x - y == 2");
    await submit(page, "solve_system([equation1, equation2], [x, y])", 3);
    const solved = await lastCard(page);
    await submit(page, "sol = _", 4);
    await submit(page, "subs(x^2 + y^2, sol[0])", 5);
    const substituted = await lastCard(page);
    cases.push({
      name: "solve_system + sol[0] + subs",
      pass:
        solved?.latex.join(" ").includes("x = 6") === true &&
        substituted?.latex.join(" ").trim() === "52",
      observed: { solved, substituted },
    });

    // B. exact decimal arithmetic
    await submit(page, "0.1 + 0.2", 6);
    const decimal = await lastCard(page);
    cases.push({
      name: "0.1 + 0.2",
      pass: decimal?.latex.join(" ").includes("\\frac{3}{10}") === true,
      observed: decimal,
    });

    // C. matrix literal, inverse, product with _
    await resetSession(page);
    await submit(page, "A = [[1, x], [0, 1]]", 1);
    await submit(page, "A^-1", 2);
    const inverse = await lastCard(page);
    await submit(page, "A * _", 3);
    const identity = await lastCard(page);
    const inverseLatex = inverse?.latex.join(" ") ?? "";
    const identityLatex = identity?.latex.join(" ") ?? "";
    cases.push({
      name: "matrix inverse and A * _",
      pass:
        inverseLatex.includes("bmatrix") &&
        inverseLatex.includes("-x") &&
        identityLatex.includes("bmatrix") &&
        !identityLatex.includes("-x") &&
        identityLatex.includes("1 & 0"),
      observed: { inverse, identity },
    });

    // D. lexical closure
    await resetSession(page);
    await submit(page, "a = 2", 1);
    await submit(page, "f(t) = t^2 + a", 2);
    await submit(page, "a = 100", 3);
    await submit(page, "f(3)", 4);
    const closure = await lastCard(page);
    cases.push({
      name: "lexical closure f(3) = 11",
      pass: closure?.latex.join(" ").trim() === "11",
      observed: closure,
    });

    // E. circuit mode, || and expand_parallel
    await resetSession(page);
    await submit(page, "mode circuit", 1);
    const modeCard = await lastCard(page);
    await submit(page, "Z = R1 + R2 || (1/(s*C))", 2);
    const z = await lastCard(page);
    await submit(page, "expand_parallel(Z)", 3);
    const expanded = await lastCard(page);
    const zLatex = z?.latex.join(" ") ?? "";
    const expandedLatex = expanded?.latex.join(" ") ?? "";
    cases.push({
      name: "circuit || and expand_parallel",
      pass:
        modeCard?.text.includes("电路模式") === true &&
        zLatex.includes("\\parallel") &&
        !expandedLatex.includes("\\parallel") &&
        expandedLatex.length > 0,
      observed: { modeCard, z, expanded },
    });

    // F. runtime Diagnostic card + precise linter span
    await resetSession(page);
    await submit(page, "x = 3", 1);
    await submit(page, "diff(x^2, x)", 2);
    const errorCard = await lastCard(page);
    await clear(page);
    await focus(page);
    await page.keyboard.type("sin = 1", { delay: 20 });
    await waitUntil(
      async () =>
        (await page.$$eval(".zym-repl-shell .cm-lintRange-error", (nodes) => nodes.length)) > 0,
      { timeout: 10000, label: "sin = 1 red lint" },
    );
    const lint = await page.evaluate(() => ({
      errorMarkers: document.querySelectorAll(".zym-repl-shell .cm-lintRange-error").length,
      warningMarkers: document.querySelectorAll(".zym-repl-shell .cm-lintRange-warning").length,
      countText:
        [...document.querySelectorAll("span")]
          .map((node) => (node.textContent ?? "").trim())
          .find((text) => /处需要修正$/u.test(text)) ?? null,
    }));
    cases.push({
      name: "runtime E302 card and linter diagnostics",
      pass:
        errorCard?.text.includes("E302") === true &&
        errorCard.text.includes("当前已绑定为 3") === true &&
        errorCard.text.includes("del x") === true &&
        lint.errorMarkers > 0 &&
        lint.countText !== null,
      observed: { errorCard, lint },
    });
    await clear(page);

    await page.screenshot({ path: SHOT, fullPage: false });
    const ui = await page.evaluate(() => ({
      mode: document.querySelector("#root > div")?.getAttribute("data-mode") ?? null,
      bg: getComputedStyle(document.body).backgroundColor,
      cards: document.querySelectorAll('article[aria-label*="历史记录"]').length,
    }));
    cases.push({
      name: "UI theme retained",
      pass: ui.mode === "circuit" && ui.cards === 2,
      observed: ui,
    });

    console.log(JSON.stringify({ cases, consoleErrors, shot: path.relative(ROOT, SHOT) }, null, 2));
    if (cases.some((item) => !item.pass) || consoleErrors.length > 0) process.exitCode = 2;
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.log(JSON.stringify({ cases: [], fatal: String(error?.stack ?? error) }, null, 2));
  process.exitCode = 1;
});
