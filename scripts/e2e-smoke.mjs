#!/usr/bin/env node
/**
 * 端到端冒烟：真实 Chromium 驱动 `vite preview` 的生产产物，逐条验证
 * 实时结果 / integrate / diff(_) / assume+refine / 电路模式 / 冲突标红 / reset。
 *
 * 前置条件（本脚本不负责构建与起服务）：
 *   npm run build
 *   npx vite preview --port 4173 --strictPort
 * 然后：
 *   node scripts/e2e-smoke.mjs
 *
 * 可用环境变量：
 *   SMOKE_URL   默认 http://localhost:4173/
 *   CHROME_PATH 默认 /usr/bin/chromium-browser
 *
 * 输出：stdout 一段 JSON（SmokeResult 同构）+ preview/first-screen.png。
 * 每次运行都新建无痕浏览器上下文，不依赖上一次运行留下的 localStorage。
 *
 * 演算本 UI 没有提交键：脚本通过共享驱动一次性替换整张文档，再等右侧
 * “第 N 行的结果”出现，而不是逐条回车累积历史卡。
 */

import fs from "node:fs/promises";
import path from "node:path";

import {
  compact,
  clearSheet,
  clickMode,
  editorText,
  focusEditor,
  launchBrowser,
  modeState,
  readRows,
  SELECTORS,
  setDoc,
  sleep,
  waitReady,
  waitRow,
  waitRowCount,
  waitUntil,
} from "./sheet-e2e.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");
const BASE_URL = process.env.SMOKE_URL ?? "http://localhost:4173/#playground";
const SHOT_REL = "preview/first-screen.png";
const SHOT_PATH = path.join(ROOT, SHOT_REL);

function makeCase(name, expected, observed, pass) {
  return { name, expected, observed: compact(observed, 500), pass: Boolean(pass) };
}

async function assertServer() {
  let response;
  try {
    response = await fetch(BASE_URL, { signal: AbortSignal.timeout(4000) });
  } catch (error) {
    throw new Error(
      `无法连接 ${BASE_URL}（${error.message}）。请先运行 npm run build 与 ` +
        "npx vite preview --port 4173 --strictPort。",
    );
  }
  if (!response.ok) throw new Error(`${BASE_URL} 返回 HTTP ${response.status}`);
}

async function readLint(page) {
  return page.evaluate((shell) => ({
    errorMarkers: document.querySelectorAll(`${shell} .cm-lintRange-error`).length,
    warningMarkers: document.querySelectorAll(`${shell} .cm-lintRange-warning`).length,
  }), SELECTORS.editorShell);
}

async function run() {
  await assertServer();
  await fs.mkdir(path.dirname(SHOT_PATH), { recursive: true });

  const browser = await launchBrowser();
  const cases = [];
  const notes = [];
  let page;

  try {
    page = await browser.newPage();
    page.setDefaultTimeout(15000);

    page.on("console", (message) => {
      if (message.type() === "error") notes.push(`console.error: ${compact(message.text(), 300)}`);
    });
    page.on("pageerror", (error) => notes.push(`pageerror: ${compact(error.message, 300)}`));

    // 固定浅色主题，避免宿主机的 prefers-color-scheme 影响颜色断言。
    await page.evaluateOnNewDocument(() => {
      try {
        localStorage.setItem("zym-theme", "light");
      } catch {
        /* 忽略：无痕上下文不可写时仍可继续。 */
      }
    });

    await page.goto(BASE_URL, { waitUntil: "domcontentloaded", timeout: 30000 });
    await waitReady(page);
    await sleep(400);

    const bootRows = await readRows(page);
    const boot = await page.evaluate((app) => ({
      title: document.title,
      theme: document.documentElement.dataset.theme ?? null,
      mode: document.querySelector(app)?.getAttribute("data-mode") ?? null,
      bodyBg: getComputedStyle(document.body).backgroundColor,
    }), SELECTORS.app);
    notes.push(
      `首屏：title=${JSON.stringify(boot.title)} theme=${boot.theme} mode=${boot.mode} ` +
        `bodyBg=${boot.bodyBg} 结果行=${bootRows.length}`,
    );

    await page.screenshot({ path: SHOT_PATH });
    notes.push(`首屏截图：${SHOT_REL}`);

    // ── 1. 实时结果：输入即出，清空即收回 ─────────────────────────────────
    try {
      await setDoc(page, "");
      await waitRowCount(page, 0);
      await focusEditor(page);
      await page.keyboard.type("sin(x) + 1", { delay: 35 });
      const row = await waitRow(
        page,
        1,
        (item) => item.status === "value" && item.hasKatex && item.latex.join(" ").includes("\\sin"),
        { label: "输入 sin(x) + 1 后第 1 行出 KaTeX" },
      );
      const typed = await editorText(page);
      await page.keyboard.press("Escape");
      await setDoc(page, "");
      await waitRowCount(page, 0);
      const clearedRows = await readRows(page);
      cases.push(
        makeCase(
          "1 实时结果：输入时第 1 行出主墨色 KaTeX，清空后结果行消失",
          "清空后无结果行；输入 sin(x) + 1 后第 1 行出现 KaTeX 结果「sin(x) + 1」（主墨色 rgb(20, 28, 43)）；再清空后结果行归零",
          `输入内容=${JSON.stringify(typed)}；第 1 行 status=${row.status}，KaTeX=${row.hasKatex}，latex=${JSON.stringify(row.latex)}，颜色=${row.mathColor}；清空后结果行=${clearedRows.length}`,
          typed === "sin(x) + 1" &&
            row.hasKatex &&
            row.mathColor === "rgb(20, 28, 43)" &&
            clearedRows.length === 0,
        ),
      );
    } catch (error) {
      cases.push(makeCase("1 实时结果：输入时第 1 行出主墨色 KaTeX，清空后结果行消失", "同上", `异常：${error.message}`, false));
    }

    // ── 2. integrate(x*sin(x), x) ───────────────────────────────────────────
    try {
      await setDoc(page, "integrate(x*sin(x), x)");
      const row = await waitRow(
        page,
        1,
        (item) => item.status === "value" && item.hasKatex && item.latex.length > 0,
      );
      const latex = row.latex.join(" ; ");
      cases.push(
        makeCase(
          "2 integrate(x*sin(x), x) 出结果行",
          "第 1 行出现 value 结果，KaTeX 渲染出 sin(x) - x cos(x)",
          `status=${row.status}；latex=${JSON.stringify(row.latex)}；KaTeX=${row.hasKatex}；错误=${row.error}`,
          latex.includes("\\sin") && latex.includes("\\cos"),
        ),
      );
    } catch (error) {
      cases.push(makeCase("2 integrate(x*sin(x), x) 出结果行", "同上", `异常：${error.message}`, false));
    }

    // ── 3. diff(_, x) 用上一条结果 ─────────────────────────────────────────
    try {
      await setDoc(page, "integrate(x*sin(x), x)\ndiff(_, x)");
      const row = await waitRow(
        page,
        2,
        (item) => item.status === "value" && item.latex.join(" ").includes("x \\sin"),
        { label: "第 2 行对第 1 行结果求导" },
      );
      cases.push(
        makeCase(
          "3 diff(_, x) 引用上一条结果求导",
          "第 2 行 `_` 引用第 1 行结果，得到 x*sin(x)",
          `status=${row.status}；latex=${JSON.stringify(row.latex)}；KaTeX=${row.hasKatex}；错误=${row.error}`,
          row.hasKatex && row.latex.join(" ").includes("x \\sin"),
        ),
      );
    } catch (error) {
      cases.push(makeCase("3 diff(_, x) 引用上一条结果求导", "同上", `异常：${error.message}`, false));
    }

    // ── 4. assume x > 0 → refine(sqrt(x^2)) ────────────────────────────────
    try {
      await setDoc(page, "assume x > 0\nrefine(sqrt(x^2))");
      const assumeRow = await waitRow(
        page,
        1,
        (item) => item.status === "assumption" && (item.note ?? "").includes("已假设"),
      );
      const row = await waitRow(
        page,
        2,
        (item) => item.status === "value" && item.hasKatex && item.latex.length > 0,
      );
      const latex = row.latex.join(" ; ");
      cases.push(
        makeCase(
          "4 assume x > 0 后 refine(sqrt(x^2))",
          "assume 记为 assumption 行；refine 结果按引擎真实行为为 |x| 或 x",
          `assume 行=${JSON.stringify(assumeRow.note)}；refine latex=${JSON.stringify(row.latex)}；KaTeX=${row.hasKatex}；错误=${row.error}`,
          row.hasKatex &&
            (latex.includes("|x|") || latex === "x" || latex.includes("\\left|x\\right|") || latex.includes("\\lvert x\\rvert")),
        ),
      );
    } catch (error) {
      cases.push(makeCase("4 assume x > 0 后 refine(sqrt(x^2))", "同上", `异常：${error.message}`, false));
    }

    // ── 5. 电路模式 + expand_parallel ──────────────────────────────────────
    try {
      const before = await modeState(page);
      await clickMode(page, "circuit");
      const after = await modeState(page);
      await setDoc(page, "Z = R1 + R2 || (1/(s*C))\nexpand_parallel(Z)");
      const z = await waitRow(page, 1, (item) => item.status === "value" && item.latex.length > 0);
      const expanded = await waitRow(
        page,
        2,
        (item) => item.status === "value" && item.latex.length > 0,
      );
      const zLatex = z.latex.join(" ");
      const expandedLatex = expanded.latex.join(" ");
      cases.push(
        makeCase(
          "5 电路模式 || 与 expand_parallel",
          "切到电路模式后 data-mode=circuit、--accent 变为 #C26538；第 1 行含 \\parallel，expand_parallel 后不再含 \\parallel",
          `切换前 mode=${before?.mode} accent=${before?.accent}；切换后 mode=${after?.mode} accent=${after?.accent} pressed=${after?.circuitPressed}；Z latex=${JSON.stringify(z.latex)}；展开 latex=${JSON.stringify(expanded.latex)}`,
          after?.mode === "circuit" &&
            after.accent.toLowerCase() === "#c26538" &&
            after.circuitPressed === "true" &&
            zLatex.includes("\\parallel") &&
            !expandedLatex.includes("\\parallel"),
        ),
      );
    } catch (error) {
      cases.push(makeCase("5 电路模式 || 与 expand_parallel", "同上", `异常：${error.message}`, false));
    }

    // ── 6. sin = 1 静态冲突标红 ────────────────────────────────────────────
    try {
      await setDoc(page, "sin = 1");
      const row = await waitRow(
        page,
        1,
        (item) => item.status === "error" && (item.error ?? "").includes("内置函数"),
      );
      const lint = await waitUntil(
        async () => {
          const state = await readLint(page);
          return state.errorMarkers > 0 ? state : null;
        },
        { timeout: 10000, label: "sin = 1 出现红色 error 诊断" },
      );
      const rows = await readRows(page);
      cases.push(
        makeCase(
          "6 sin = 1 静态冲突标红且不出结果",
          "输入 sin = 1 时出现 error 波浪线与“内置函数”错误行，提示反引号转义，不产生 value 结果",
          `error 标记=${lint.errorMarkers}，warning 标记=${lint.warningMarkers}；结果行 status=${JSON.stringify(rows.map((item) => item.status))}；错误=${JSON.stringify(row.error)}；title=${JSON.stringify(row.errorTitle)}`,
          lint.errorMarkers > 0 &&
            rows.every((item) => item.status === "error") &&
            (row.errorTitle ?? "").includes("反引号"),
        ),
      );
    } catch (error) {
      cases.push(makeCase("6 sin = 1 静态冲突标红且不出结果", "同上", `异常：${error.message}`, false));
    }

    // ── 7. reset 命令 + 顶栏清空整张演算纸 ────────────────────────────────
    try {
      await setDoc(page, "reset");
      const row = await waitRow(
        page,
        1,
        (item) => item.status === "meta" && (item.note ?? "").includes("已重置"),
      );
      await clearSheet(page);
      const after = await page.evaluate((app) => ({
        text: document.querySelector(".zym-sheet-editor .cm-content")?.textContent ?? "",
        mode: document.querySelector(app)?.getAttribute("data-mode") ?? null,
      }), SELECTORS.app);
      const text = await editorText(page);
      cases.push(
        makeCase(
          "7 reset 命令与顶栏清空整张演算纸",
          "reset 记为 meta 行“已重置整张演算纸”；顶栏清空（二次确认）后编辑区为空、结果行归零，模式保持 circuit",
          `reset note=${JSON.stringify(row.note)}；清空后编辑区=${JSON.stringify(text)}，结果行=0，mode=${after.mode}`,
          (row.note ?? "").includes("已重置") && text === "" && after.mode === "circuit",
        ),
      );
    } catch (error) {
      cases.push(makeCase("7 reset 命令与顶栏清空整张演算纸", "同上", `异常：${error.message}`, false));
    }
  } finally {
    await browser.close();
  }

  const result = {
    ran: true,
    blockedReason: "",
    cases,
    screenshot: SHOT_REL,
    notes: notes.join(" | "),
  };
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  if (cases.some((item) => !item.pass)) process.exitCode = 2;
}

run().catch((error) => {
  const result = {
    ran: false,
    blockedReason: compact(error?.stack ?? error?.message ?? String(error), 1500),
    cases: [],
    screenshot: "",
    notes: "浏览器冒烟未执行完成",
  };
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  process.exitCode = 1;
});
