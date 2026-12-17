#!/usr/bin/env node
/**
 * v2.0 端到端冒烟：真实 Chromium 驱动生产预览，验证多行演算本的验收会话。
 *
 * 与旧 REPL 版本的差异：没有提交键与历史卡片；每份用例一次性写入整张文档，
 * 再等右侧对应行的结果。之前的 resetSession 由“整张替换”取代。
 *
 * 用法（服务需已启动）：
 *   npm run build
 *   npx vite preview --port 4173 --strictPort
 *   node scripts/e2e-zim-v2.mjs
 *
 * 可用环境变量：SMOKE_URL、CHROME_PATH。
 */

import fs from "node:fs/promises";
import path from "node:path";

import {
  clearSheet,
  clickMode,
  compact,
  editorText,
  launchBrowser,
  modeState,
  SELECTORS,
  setDoc,
  sleep,
  waitReady,
  waitRow,
  waitRowCount,
  waitUntil,
} from "./sheet-e2e.mjs";

const BASE_URL = process.env.SMOKE_URL ?? "http://localhost:4173/#playground";
const ROOT = path.resolve(import.meta.dirname, "..");
const SHOT = path.join(ROOT, "preview", "zym-v2-session.png");

async function readLint(page) {
  return page.evaluate((shell) => ({
    errorMarkers: document.querySelectorAll(`${shell} .cm-lintRange-error`).length,
    warningMarkers: document.querySelectorAll(`${shell} .cm-lintRange-warning`).length,
  }), SELECTORS.editorShell);
}

async function main() {
  await fs.mkdir(path.dirname(SHOT), { recursive: true });
  const browser = await launchBrowser({ width: 1280, height: 1100 });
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
    await waitReady(page);
    await sleep(400);

    // A. 方程 → solve_system → sol = _ → subs
    await setDoc(
      page,
      [
        "equation1 = x + y == 10",
        "equation2 = x - y == 2",
        "solve_system([equation1, equation2], [x, y])",
        "sol = _",
        "subs(x^2 + y^2, sol[0])",
      ].join("\n"),
    );
    await waitRowCount(page, 5);
    const solved = await waitRow(
      page,
      3,
      (row) => row.status === "value" && row.latex.join(" ").includes("x = 6"),
    );
    const bound = await waitRow(
      page,
      4,
      (row) => row.status === "value" && row.latex.join(" ").includes("x = 6"),
      { label: "sol = _ 复用上一步解" },
    );
    const substituted = await waitRow(
      page,
      5,
      (row) => row.status === "value" && row.latex.join(" ").trim() === "52",
    );
    cases.push({
      name: "solve_system + sol = _ + subs",
      pass:
        solved.latex.join(" ").includes("x = 6") &&
        bound.latex.join(" ").includes("x = 6") &&
        substituted.latex.join(" ").trim() === "52",
      observed: { solved, bound, substituted },
    });

    // B. 精确小数
    await setDoc(page, "0.1 + 0.2");
    await waitRowCount(page, 1);
    const decimal = await waitRow(
      page,
      1,
      (row) => row.latex.join(" ").includes("\\frac{3}{10}"),
    );
    cases.push({
      name: "0.1 + 0.2 = 3/10",
      pass: decimal.latex.join(" ").includes("\\frac{3}{10}"),
      observed: decimal,
    });

    // C. 矩阵字面量、逆矩阵、A * _
    await setDoc(page, ["A = [[1, x], [0, 1]]", "A^-1", "A * _"].join("\n"));
    await waitRowCount(page, 3);
    const inverse = await waitRow(
      page,
      2,
      (row) => row.status === "value" && row.latex.join(" ").includes("bmatrix"),
    );
    const identity = await waitRow(
      page,
      3,
      (row) => row.status === "value" && row.latex.join(" ").includes("bmatrix"),
    );
    const inverseLatex = inverse.latex.join(" ");
    const identityLatex = identity.latex.join(" ");
    cases.push({
      name: "矩阵求逆与 A * _",
      pass:
        inverseLatex.includes("-x") &&
        !identityLatex.includes("-x") &&
        identityLatex.includes("1 & 0"),
      observed: { inverse, identity },
    });

    // D. 词法闭包
    await setDoc(page, ["a = 2", "f(t) = t^2 + a", "a = 100", "f(3)"].join("\n"));
    await waitRowCount(page, 4);
    const closure = await waitRow(
      page,
      4,
      (row) => row.status === "value" && row.latex.join(" ").trim() === "11",
    );
    cases.push({
      name: "词法闭包 f(3) = 11",
      pass: closure.latex.join(" ").trim() === "11",
      observed: closure,
    });

    // E. 电路模式、|| 与 expand_parallel
    await clickMode(page, "circuit");
    const circuitState = await modeState(page);
    await setDoc(page, ["Z = R1 + R2 || (1/(s*C))", "expand_parallel(Z)"].join("\n"));
    await waitRowCount(page, 2);
    const z = await waitRow(page, 1, (row) => row.status === "value" && row.latex.length > 0);
    const expanded = await waitRow(
      page,
      2,
      (row) => row.status === "value" && row.latex.length > 0,
    );
    const zLatex = z.latex.join(" ");
    const expandedLatex = expanded.latex.join(" ");
    cases.push({
      name: "电路模式 || 与 expand_parallel",
      pass:
        circuitState?.mode === "circuit" &&
        circuitState.accent.toLowerCase() === "#c26538" &&
        circuitState.circuitPressed === "true" &&
        zLatex.includes("\\parallel") &&
        !expandedLatex.includes("\\parallel") &&
        expandedLatex.length > 0,
      observed: { circuitState, z, expanded },
    });

    // F. 运行时 E302 + 静态 E201 诊断
    await setDoc(page, ["x = 3", "diff(x^2, x)", "sin = 1"].join("\n"));
    await waitRowCount(page, 3);
    const runtimeError = await waitRow(
      page,
      2,
      (row) => row.status === "error" && (row.error ?? "").includes("当前已绑定为 3"),
    );
    const staticError = await waitRow(
      page,
      3,
      (row) => row.status === "error" && (row.error ?? "").includes("内置函数"),
    );
    const lint = await waitUntil(
      async () => {
        const state = await readLint(page);
        return state.errorMarkers > 0 ? state : null;
      },
      { timeout: 10000, label: "错误行出现 lint 标记" },
    );
    cases.push({
      name: "运行时 E302 与静态 E201 诊断",
      pass:
        (runtimeError.errorTitle ?? "").includes("del x") &&
        (staticError.errorTitle ?? "").includes("反引号") &&
        lint.errorMarkers > 0,
      observed: { runtimeError, staticError, lint },
    });

    // 截图保留错误诊断现场。
    await page.screenshot({ path: SHOT });

    // G. 清空后模式与主题保持
    await clearSheet(page);
    const after = await page.evaluate((app) => ({
      mode: document.querySelector(app)?.getAttribute("data-mode") ?? null,
      theme: document.documentElement.dataset.theme ?? null,
      rows: document.querySelectorAll(".zym-result-block").length,
    }), SELECTORS.app);
    const text = await editorText(page);
    cases.push({
      name: "清空整张演算纸后模式与主题保持",
      pass: after.mode === "circuit" && after.theme === "light" && after.rows === 0 && text === "",
      observed: { ...after, text },
    });

    console.log(
      JSON.stringify({ cases, consoleErrors, shot: path.relative(ROOT, SHOT) }, null, 2),
    );
    if (cases.some((item) => !item.pass) || consoleErrors.length > 0) process.exitCode = 2;
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.log(
    JSON.stringify({ cases: [], fatal: compact(error?.stack ?? error, 2000) }, null, 2),
  );
  process.exitCode = 1;
});
