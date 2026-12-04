#!/usr/bin/env node
/**
 * 端到端冒烟：真实 Chromium 驱动 `vite preview` 的生产产物，逐条验证
 * 实时预览 / integrate / diff(_) / assume+refine / 电路模式 / 冲突拦截 / reset。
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
 */

import fs from "node:fs/promises";
import path from "node:path";

import puppeteer from "puppeteer-core";

const ROOT = path.resolve(import.meta.dirname, "..");
const BASE_URL = process.env.SMOKE_URL ?? "http://localhost:4173/";
const CHROME_PATH = process.env.CHROME_PATH ?? "/usr/bin/chromium-browser";
const SHOT_REL = "preview/first-screen.png";
const SHOT_PATH = path.join(ROOT, SHOT_REL);

const EDITOR = ".zym-repl-shell .cm-content";
const PREVIEW = ".zym-preview";
const CARDS = 'article[aria-label*="历史记录"]';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function compact(value, max = 400) {
  const text = String(value ?? "").replace(/\s+/gu, " ").trim();
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

async function waitUntil(fn, { timeout = 15000, interval = 50, label = "condition" } = {}) {
  const started = Date.now();
  let lastError = null;
  while (Date.now() - started < timeout) {
    try {
      const result = await fn();
      if (result) return result;
    } catch (error) {
      lastError = error;
    }
    await sleep(interval);
  }
  throw new Error(
    `等待超时（${timeout}ms）：${label}${lastError ? `；最后错误：${lastError.message}` : ""}`,
  );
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

async function readCards(page) {
  return page.$$eval(CARDS, (cards) =>
    cards.map((card) => {
      const katex = card.querySelector(".katex");
      return {
        label: card.getAttribute("aria-label"),
        text: card.innerText.replace(/\s+/gu, " ").trim(),
        latex: [...card.querySelectorAll('annotation[encoding="application/x-tex"]')]
          .map((node) => (node.textContent ?? "").trim())
          .filter((value) => value !== ""),
        hasKatex: katex !== null,
        pending: card.innerText.includes("正在演算"),
        error: card.innerText.includes("这一步没有算出来"),
        katexColor: katex === null ? null : getComputedStyle(katex).color,
      };
    }),
  );
}

async function waitForCard(page, count, timeout = 120000) {
  await page.waitForFunction(
    (expected, selector) => {
      const cards = document.querySelectorAll(selector);
      if (cards.length !== expected) return false;
      const last = cards[cards.length - 1];
      return last instanceof HTMLElement && !last.innerText.includes("正在演算");
    },
    { timeout, polling: 100 },
    count,
    CARDS,
  );
  const cards = await readCards(page);
  return cards[cards.length - 1] ?? null;
}

async function editorText(page) {
  // CodeMirror 的 placeholder 是 .cm-content 里的装饰 widget，textContent 会带上它；
  // 判断“输入框是否为空”时必须把这段占位文字扣掉。
  return page.$eval(EDITOR, (node) => {
    const placeholder = node.querySelector(".cm-placeholder");
    const text = node.textContent ?? "";
    if (placeholder === null) return text;
    return text.replace(placeholder.textContent ?? "", "");
  });
}

async function focusEditor(page) {
  await page.click(EDITOR);
  await page.waitForFunction(
    () => document.activeElement?.classList.contains("cm-content") === true,
    { timeout: 5000 },
  );
}

async function clearEditor(page) {
  await focusEditor(page);
  await page.keyboard.down("Control");
  await page.keyboard.press("KeyA");
  await page.keyboard.up("Control");
  await page.keyboard.press("Backspace");
  await waitUntil(async () => (await editorText(page)).trim() === "", {
    timeout: 5000,
    label: "输入框清空",
  });
}

async function typeLine(page, line) {
  await focusEditor(page);
  await page.keyboard.type(line, { delay: 25 });
  await waitUntil(async () => (await editorText(page)) === line, {
    timeout: 8000,
    label: `输入框内容等于 ${line}`,
  });
  // 关掉自动补全面板，避免 Enter 被“接受候选”吞掉。
  await page.keyboard.press("Escape");
  await sleep(80);
}

async function submitLine(page, line) {
  await clearEditor(page);
  await typeLine(page, line);
  await page.keyboard.press("Enter");
}

async function previewState(page) {
  return page.evaluate(() => {
    const root = document.querySelector(".zym-preview");
    if (!root) return null;
    const math = root.querySelector(".zym-preview__math");
    const katex = math?.querySelector(".katex") ?? null;
    const inner = root.querySelector(".zym-preview__inner");
    return {
      open: root.getAttribute("data-open"),
      mode: root.getAttribute("data-mode"),
      height: inner ? Math.round(inner.getBoundingClientRect().height * 10) / 10 : null,
      hasKatex: katex !== null,
      katexColor: katex ? getComputedStyle(katex).color : null,
      latex: [...root.querySelectorAll('annotation[encoding="application/x-tex"]')]
        .map((node) => (node.textContent ?? "").trim())
        .filter((value) => value !== ""),
      note: root.querySelector(".zym-preview__note")?.textContent?.trim() ?? null,
    };
  });
}

function makeCase(name, expected, observed, pass) {
  return { name, expected, observed: compact(observed, 500), pass: Boolean(pass) };
}

async function run() {
  await assertServer();
  await fs.mkdir(path.dirname(SHOT_PATH), { recursive: true });

  const browser = await puppeteer.launch({
    executablePath: CHROME_PATH,
    // 用显式参数满足本机要求：--headless=new + --no-sandbox。
    headless: false,
    defaultViewport: { width: 1280, height: 1000, deviceScaleFactor: 1 },
    args: [
      "--headless=new",
      "--no-sandbox",
      "--disable-setuid-sandbox",
      "--disable-dev-shm-usage",
      "--disable-gpu",
      "--hide-scrollbars",
      "--window-size=1280,1000",
    ],
  });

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
    await page.waitForFunction(
      () => document.body.innerText.includes("本地就绪"),
      { timeout: 120000, polling: 200 },
    );
    await page.evaluate(() => document.fonts.ready);
    await sleep(600);

    const boot = await page.evaluate(() => ({
      title: document.title,
      theme: document.documentElement.dataset.theme ?? null,
      mode: document.querySelector("#root > div")?.getAttribute("data-mode") ?? null,
      bodyBg: getComputedStyle(document.body).backgroundColor,
      initialPreviewOpen: document.querySelector(".zym-preview")?.getAttribute("data-open") ?? null,
      initialCards: document.querySelectorAll('article[aria-label*="历史记录"]').length,
      emptyState: document.querySelector('[aria-label="欢迎与示例"]') !== null,
    }));
    notes.push(
      `首屏：title=${JSON.stringify(boot.title)} theme=${boot.theme} mode=${boot.mode} ` +
        `bodyBg=${boot.bodyBg} previewOpen=${boot.initialPreviewOpen} cards=${boot.initialCards} ` +
        `emptyState=${boot.emptyState}`,
    );

    await page.screenshot({ path: SHOT_PATH });
    notes.push(`首屏截图：${SHOT_REL}`);

    // ── 1. 实时预览 ─────────────────────────────────────────────────────────
    try {
      const baseline = await previewState(page);
      await focusEditor(page);
      await page.keyboard.type("sin(x) + 1", { delay: 35 });
      const opened = await waitUntil(
        async () => {
          const state = await previewState(page);
          return state?.open === "true" && state.hasKatex ? state : null;
        },
        { timeout: 15000, label: "输入时预览展开并渲染 KaTeX" },
      );
      const typed = await editorText(page);
      await clearEditor(page);
      await waitUntil(async () => (await previewState(page))?.open === "false", {
        timeout: 5000,
        label: "清空后预览 data-open=false",
      });
      await sleep(350);
      const collapsed = await previewState(page);
      cases.push(
        makeCase(
          "1 实时预览：输入时展开主墨色 KaTeX，清空后收回",
          "输入 sin(x) + 1 时 .zym-preview[data-open=true] 出现 KaTeX（主墨色 #09090B），清空后 data-open=false、高度收回 0",
          `baseline.open=${baseline?.open}；输入内容=${JSON.stringify(typed)}；open=${opened.open}，KaTeX=${opened.hasKatex}，latex=${JSON.stringify(opened.latex)}，颜色=${opened.katexColor}；清空后 open=${collapsed?.open}，高度=${collapsed?.height}px，仍有公式=${collapsed?.hasKatex ?? false}`,
          baseline?.open === "false" &&
            opened.open === "true" &&
            opened.hasKatex &&
            opened.katexColor === "rgb(9, 9, 11)" &&
            collapsed?.open === "false" &&
            collapsed?.height === 0,
        ),
      );
    } catch (error) {
      cases.push(makeCase("1 实时预览：输入时展开主墨色 KaTeX，清空后收回", "同上", `异常：${error.message}`, false));
    }

    // ── 2. integrate(x*sin(x), x) ───────────────────────────────────────────
    let integrationLatex = null;
    try {
      await submitLine(page, "integrate(x*sin(x), x)");
      const card = await waitForCard(page, 1);
      integrationLatex = card?.latex ?? null;
      cases.push(
        makeCase(
          "2 integrate(x*sin(x), x) 出结果卡",
          "出现第 1 条历史结果卡，KaTeX 渲染出原函数（非 pending / 非错误）",
          `${card?.label}；latex=${JSON.stringify(card?.latex)}；KaTeX=${card?.hasKatex}；错误=${card?.error}；摘要=${JSON.stringify(card?.text?.slice(0, 160))}`,
          card !== null && card.hasKatex && !card.error && card.latex.length > 0,
        ),
      );
    } catch (error) {
      cases.push(makeCase("2 integrate(x*sin(x), x) 出结果卡", "同上", `异常：${error.message}`, false));
    }


    // ── 3. diff(_, x) 用历史引用 ────────────────────────────────────────────
    try {
      await submitLine(page, "diff(_, x)");
      const card = await waitForCard(page, 2);
      cases.push(
        makeCase(
          "3 diff(_, x) 用历史引用求导",
          "第 2 条结果卡对第 1 条结果求导（_ 引用生效），KaTeX 有结果",
          `${card?.label}；latex=${JSON.stringify(card?.latex)}；KaTeX=${card?.hasKatex}；错误=${card?.error}；摘要=${JSON.stringify(card?.text?.slice(0, 160))}`,
          card !== null && card.hasKatex && !card.error && card.latex.length > 0,
        ),
      );
    } catch (error) {
      cases.push(makeCase("3 diff(_, x) 用历史引用求导", "同上", `异常：${error.message}`, false));
    }

    // ── 4. assume x > 0 → refine(sqrt(x^2)) ────────────────────────────────
    try {
      await submitLine(page, "assume x > 0");
      const assumeCard = await waitForCard(page, 3);
      await submitLine(page, "refine(sqrt(x^2))");
      const card = await waitForCard(page, 4);
      const latex = card?.latex?.join(" ; ") ?? "";
      cases.push(
        makeCase(
          "4 assume x > 0 后 refine(sqrt(x^2))",
          "assume 记为 meta 卡；refine 结果按引擎真实行为为 |x| 或 x",
          `assume 卡=${JSON.stringify(assumeCard?.text?.slice(0, 120))}；refine latex=${JSON.stringify(card?.latex)}；KaTeX=${card?.hasKatex}；错误=${card?.error}`,
          assumeCard !== null &&
            !assumeCard.error &&
            card !== null &&
            card.hasKatex &&
            !card.error &&
            (latex.includes("|x|") || latex === "x" || latex.includes("\\left|x\\right|") || latex.includes("\\lvert x\\rvert")),
        ),
      );
    } catch (error) {
      cases.push(makeCase("4 assume x > 0 后 refine(sqrt(x^2))", "同上", `异常：${error.message}`, false));
    }

    // ── 5. 电路模式 + fold_parallel ────────────────────────────────────────
    try {
      const before = await page.evaluate(() => ({
        mode: document.querySelector("#root > div")?.getAttribute("data-mode") ?? null,
        accent: getComputedStyle(document.querySelector("#root > div")).getPropertyValue("--accent").trim(),
        modeAccent: getComputedStyle(document.querySelector("#root > div")).getPropertyValue("--mode-accent").trim(),
        runBg: [...document.querySelectorAll("button")]
          .find((button) => (button.textContent ?? "").trim() === "运行")
          ?.closest("button")
          ? getComputedStyle(
              [...document.querySelectorAll("button")].find(
                (button) => (button.textContent ?? "").trim() === "运行",
              ),
            ).backgroundColor
          : null,
      }));
      await page.click('[aria-label="演算模式"] button:last-of-type');
      await waitUntil(
        async () =>
          (await page.$eval("#root > div", (node) => node.getAttribute("data-mode"))) === "circuit",
        { timeout: 5000, label: "切到 circuit 模式" },
      );
      await sleep(450);
      const after = await page.evaluate(() => {
        const root = document.querySelector("#root > div");
        const run = [...document.querySelectorAll("button")].find(
          (button) => (button.textContent ?? "").trim() === "运行",
        );
        return {
          mode: root?.getAttribute("data-mode") ?? null,
          accent: root ? getComputedStyle(root).getPropertyValue("--accent").trim() : null,
          modeAccent: root ? getComputedStyle(root).getPropertyValue("--mode-accent").trim() : null,
          runBg: run ? getComputedStyle(run).backgroundColor : null,
        };
      });
      await submitLine(page, "fold_parallel(R1*R2/(R1+R2))");
      const card = await waitForCard(page, 5);
      cases.push(
        makeCase(
          "5 电路模式 fold_parallel 计算且仅橙色指示线点缀",
          "切到电路模式后 data-mode=circuit、--mode-accent 变为 #EA580C，主按钮保持深碳黑 rgb(24,24,27)，fold_parallel 出结果卡",
          `切换前 mode=${before.mode} accent=${before.accent} modeAccent=${before.modeAccent} runBg=${before.runBg}；切换后 mode=${after.mode} accent=${after.accent} modeAccent=${after.modeAccent} runBg=${after.runBg}；fold latex=${JSON.stringify(card?.latex)}；KaTeX=${card?.hasKatex}；错误=${card?.error}`,
          after.mode === "circuit" &&
            after.accent.toLowerCase() === "#18181b" &&
            after.modeAccent.toLowerCase() === "#ea580c" &&
            after.runBg === "rgb(24, 24, 27)" &&
            card !== null &&
            card.hasKatex &&
            !card.error &&
            card.latex.length > 0,
        ),
      );
    } catch (error) {
      cases.push(makeCase("5 电路模式 fold_parallel 计算且仅橙色指示线点缀", "同上", `异常：${error.message}`, false));
    }

    // ── 6. sin = 1 冲突标红 + 强行回车轻晃 / 红线提示 ──────────────────────
    try {
      await clearEditor(page);
      await typeLine(page, "sin = 1");
      const lint = await waitUntil(
        async () => {
          const state = await page.evaluate(() => ({
            markers: document.querySelectorAll(".zym-repl-shell .cm-lintRange-error").length,
            panelErrors: [...document.querySelectorAll("span")].some(
              (node) => /^\d+\s*处需要修正$/u.test((node.textContent ?? "").trim()),
            ),
            errorText: [...document.querySelectorAll("span")]
              .map((node) => (node.textContent ?? "").trim())
              .find((text) => /处需要修正$/u.test(text)) ?? null,
            markerDecorationColor:
              document.querySelector(".zym-repl-shell .cm-lintRange-error") === null
                ? null
                : getComputedStyle(
                    document.querySelector(".zym-repl-shell .cm-lintRange-error"),
                  ).textDecorationColor,
          }));
          return state.markers > 0 ? state : null;
        },
        { timeout: 10000, label: "sin = 1 出现红色 error 诊断" },
      );

      await page.evaluate(() => {
        window.__smoke = { nudgeSeen: false };
        const shell = document.querySelector(".zym-repl-shell");
        if (shell !== null) {
          new MutationObserver(() => {
            if (shell.classList.contains("is-nudging")) window.__smoke.nudgeSeen = true;
          }).observe(shell, { attributes: true, attributeFilter: ["class"] });
        }
      });

      const cardsBefore = await page.$$eval(CARDS, (cards) => cards.length);
      await page.keyboard.press("Enter");
      await sleep(120);
      const nudgeSeen = await page.evaluate(() => Boolean(window.__smoke?.nudgeSeen));
      const notice = await waitUntil(
        async () =>
          page.evaluate(() => {
            const paragraph = [...document.querySelectorAll("p")].find((node) =>
              (node.textContent ?? "").includes("不能当变量名"),
            );
            if (!paragraph) return null;
            const bar = paragraph.closest("div");
            const style = bar ? getComputedStyle(bar) : null;
            return {
              text: paragraph.textContent?.trim() ?? "",
              barClass: bar?.className ?? null,
              barBg: style?.backgroundColor ?? null,
              barBorderLeft: style ? `${style.borderLeftWidth} ${style.borderLeftColor}` : null,
              cardCount: document.querySelectorAll('article[aria-label*="历史记录"]').length,
            };
          }),
        { timeout: 4000, label: "出现红线冲突提示条" },
      );

      const pass =
        lint.markers > 0 &&
        lint.panelErrors &&
        nudgeSeen &&
        notice?.barClass?.includes("border-danger") === true &&
        notice?.barBg === "rgba(0, 0, 0, 0)" &&
        notice?.barBorderLeft === "2px rgb(220, 38, 38)" &&
        notice?.cardCount === cardsBefore;
      cases.push(
        makeCase(
          "6 sin = 1 冲突标红 + 回车轻晃 + 红线提示",
          "输入 sin = 1 时出现 error 红线与“N 处需要修正”；回车触发 .is-nudging 轻晃与 2px 红线提示条，且不产生历史卡",
          `error 波浪线标记=${lint.markers}，装饰色=${lint.markerDecorationColor}，计数=${JSON.stringify(lint.errorText)}；回车后 nudgeSeen=${nudgeSeen}；提示条 class=${compact(notice?.barClass, 200)}，背景=${notice?.barBg}，左边线=${notice?.barBorderLeft}，文本=${JSON.stringify(notice?.text)}；历史卡 ${cardsBefore}→${notice?.cardCount}`,
          pass,
        ),
      );
      await clearEditor(page);
    } catch (error) {
      cases.push(makeCase("6 sin = 1 冲突标红 + 回车轻晃 + 红线提示", "同上", `异常：${error.message}`, false));
    }

    // ── 7. reset 清空会话 ─────────────────────────────────────────────────
    try {
      const before = await page.$$eval(CARDS, (cards) => cards.length);
      await submitLine(page, "reset");
      await waitUntil(
        async () => (await page.$$eval(CARDS, (cards) => cards.length)) === 0,
        { timeout: 15000, label: "reset 后历史卡归零" },
      );
      await waitUntil(
        async () => page.evaluate(() => document.querySelector('[aria-label="欢迎与示例"]') !== null),
        { timeout: 5000, label: "reset 后回到空状态" },
      );
      const after = await page.evaluate(() => {
        const content = document.querySelector(".zym-repl-shell .cm-content");
        const placeholder = content?.querySelector(".cm-placeholder") ?? null;
        const raw = content?.textContent ?? "";
        return {
          cards: document.querySelectorAll('article[aria-label*="历史记录"]').length,
          emptyState: document.querySelector('[aria-label="欢迎与示例"]') !== null,
          input: placeholder === null ? raw : raw.replace(placeholder.textContent ?? "", ""),
          placeholder: placeholder?.textContent ?? null,
          previewOpen: document.querySelector(".zym-preview")?.getAttribute("data-open") ?? null,
        };
      });
      cases.push(
        makeCase(
          "7 reset 清空会话",
          "reset 后历史卡全部消失、回到欢迎空状态、输入框为空",
          `reset 前历史卡=${before}；reset 后 cards=${after.cards}，emptyState=${after.emptyState}，input=${JSON.stringify(after.input)}，previewOpen=${after.previewOpen}`,
          before > 0 && after.cards === 0 && after.emptyState && (after.input ?? "").trim() === "",
        ),
      );
    } catch (error) {
      cases.push(makeCase("7 reset 清空会话", "同上", `异常：${error.message}`, false));
    }
  } finally {
    if (page) {
      const shotOk = await fs
        .access(SHOT_PATH)
        .then(() => true)
        .catch(() => false);
      if (!shotOk) notes.push("首屏截图未生成");
    }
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
