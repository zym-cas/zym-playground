/**
 * 演算本 UI 的共享 Chromium 驱动，供 e2e-smoke / e2e-zim-v2 复用。
 *
 * 当前 UI 与旧 REPL 的差异（脚本迁移的原因）：
 *   - 左侧是一整张多行 CodeMirror 文档，没有提交键；任何编辑在 100ms 防抖后
 *     由 Worker 重新求值整个文档；
 *   - 右侧没有历史卡片，每个文档块对应一个绝对定位的
 *     `.zym-result-block[aria-label="第 N 行的结果"]`；
 *   - 不存在 `.zym-preview`、`.zym-repl-shell`、`.is-nudging` 这些旧结构。
 *
 * 所有选择器只在这里维护：UI 再改结构时只需更新本文件。
 */

import puppeteer from "puppeteer-core";

export const CHROME_PATH = process.env.CHROME_PATH ?? "/usr/bin/chromium-browser";

export const SELECTORS = {
  app: ".zym-app",
  editor: ".zym-sheet-editor .cm-content",
  editorShell: ".zym-sheet-editor",
  rows: ".zym-result-block",
  modeSwitch: (mode) => `.zym-mode-switch [data-mode="${mode}"]`,
  clearIdle: 'header button[title="清空整张演算纸"]',
  clearArmed: 'header button[title*="再次点击"]',
};

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** 单行摘要，用于断言失败时的 observed 说明。 */
export function compact(value, max = 400) {
  const text = String(value ?? "").replace(/\s+/gu, " ").trim();
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

/** 轮询直到 `fn` 返回真值；超时抛出带最后错误的异常。 */
export async function waitUntil(fn, { timeout = 15000, interval = 50, label = "condition" } = {}) {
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

export async function launchBrowser({ width = 1280, height = 1000 } = {}) {
  return puppeteer.launch({
    executablePath: CHROME_PATH,
    // 本机要求显式 --headless=new + --no-sandbox。
    headless: false,
    defaultViewport: { width, height, deviceScaleFactor: 1 },
    args: [
      "--headless=new",
      "--no-sandbox",
      "--disable-setuid-sandbox",
      "--disable-dev-shm-usage",
      "--disable-gpu",
      "--hide-scrollbars",
      `--window-size=${width},${height}`,
    ],
  });
}

/**
 * 等首屏引擎就绪。
 *
 * 顶栏在 Worker 回答前显示“正在加载引擎…”；该文案消失且编辑区已挂载，
 * 就说明首屏文档已经可以求值。
 */
export async function waitReady(page) {
  await page.waitForFunction(
    () =>
      document.querySelector(".zym-sheet-editor .cm-content") !== null &&
      !document.body.innerText.includes("正在加载引擎"),
    { timeout: 120000, polling: 100 },
  );
  await page.evaluate(() => document.fonts.ready);
}

/**
 * 读编辑区纯文本。
 *
 * `.cm-line` 按逻辑行一一对应（换行由行内 widget 处理），比 `innerText`
 * 稳定；空文档会渲染占位 widget，需要把它扣掉。
 */
export async function editorText(page) {
  return page.$eval(SELECTORS.editor, (node) => {
    const lines = [...node.querySelectorAll(".cm-line")].map((line) => line.textContent ?? "");
    const placeholder = node.querySelector(".cm-placeholder");
    const text = lines.join("\n");
    if (placeholder === null) return text;
    const hint = placeholder.textContent ?? "";
    return hint === "" ? text : text.replace(hint, "");
  });
}

export async function focusEditor(page) {
  await page.evaluate((selector) => {
    document.querySelector(selector)?.focus();
  }, SELECTORS.editor);
  await page.waitForFunction(
    () => document.activeElement?.classList.contains("cm-content") === true,
    { timeout: 5000 },
  );
}

/**
 * 用一次输入事件替换整张文档。
 *
 * 先 Ctrl+A + Backspace 清空再 `sendCharacter`：直接把新文本覆盖到全选范围
 * 会在“多行 → 单行”时留下一个尾随空行（CodeMirror 的选区边界行为）。
 */
export async function setDoc(page, text, { timeout = 15000 } = {}) {
  await focusEditor(page);
  await page.keyboard.down("Control");
  await page.keyboard.press("KeyA");
  await page.keyboard.up("Control");
  await page.keyboard.press("Backspace");
  await waitUntil(async () => (await editorText(page)) === "", {
    timeout: 5000,
    label: "清空编辑区",
  });
  if (text === "") return;
  await page.keyboard.sendCharacter(text);
  await waitUntil(async () => (await editorText(page)) === text, {
    timeout,
    label: `编辑区内容等于 ${JSON.stringify(compact(text, 80))}`,
  });
}

/** 读右侧全部结果行（含 status=empty 的占位行）。 */
export async function readRows(page) {
  return page.$$eval(SELECTORS.rows, (blocks) =>
    blocks.map((block) => {
      const label = block.getAttribute("aria-label") ?? "";
      const match = label.match(/^第 (\d+) 行的结果$/u);
      const math = block.querySelector(".zym-result-math");
      const error = block.querySelector(".zym-result-error");
      const note = block.querySelector(".zym-result-note");
      const lazy = block.querySelector(".zym-result-lazy");
      return {
        line: match === null ? null : Number(match[1]),
        status: block.dataset.status ?? null,
        text: (block.innerText ?? "").replace(/\s+/gu, " ").trim(),
        latex: [...block.querySelectorAll('annotation[encoding="application/x-tex"]')]
          .map((node) => (node.textContent ?? "").trim())
          .filter((value) => value !== ""),
        hasKatex: block.querySelector(".katex") !== null,
        mathColor: math === null ? null : getComputedStyle(math).color,
        error: error === null ? null : (error.textContent ?? "").trim(),
        errorTitle: error?.getAttribute("title") ?? null,
        note: note === null ? null : (note.textContent ?? "").trim(),
        lazyNote: lazy === null ? null : (lazy.textContent ?? "").trim(),
      };
    }),
  );
}

/** 等到第 `line` 行的结果满足 `predicate`（旧结果会被新求值替换）。 */
export async function waitRow(
  page,
  line,
  predicate = () => true,
  { timeout = 60000, interval = 60, label } = {},
) {
  return waitUntil(
    async () => {
      const rows = await readRows(page);
      const row = rows.find((item) => item.line === line);
      if (row === undefined || !predicate(row)) return null;
      return row;
    },
    { timeout, interval, label: label ?? `第 ${line} 行的结果` },
  );
}

export async function waitRowCount(page, count, { timeout = 20000 } = {}) {
  return waitUntil(
    async () => ((await readRows(page)).length === count ? true : null),
    { timeout, label: `结果行数等于 ${count}` },
  );
}

/** 点击顶栏数学 / 电路开关，并等 `.zym-app[data-mode]` 跟上。 */
export async function clickMode(page, mode) {
  await page.click(SELECTORS.modeSwitch(mode));
  await waitUntil(
    async () =>
      (await page.$eval(SELECTORS.app, (node) => node.getAttribute("data-mode"))) === mode,
    { timeout: 5000, label: `切到 ${mode} 模式` },
  );
  await sleep(150);
}

/** 顶栏模式强调色与按钮状态（浅色主题下数学 #3366BB / 电路 #C26538）。 */
export async function modeState(page) {
  return page.evaluate(
    ({ app, circuit }) => {
      const root = document.querySelector(app);
      if (root === null) return null;
      const style = getComputedStyle(root);
      const button = document.querySelector(circuit);
      return {
        mode: root.getAttribute("data-mode"),
        accent: style.getPropertyValue("--accent").trim(),
        accentHover: style.getPropertyValue("--accent-hover").trim(),
        circuitPressed: button?.getAttribute("aria-pressed") ?? null,
      };
    },
    { app: SELECTORS.app, circuit: SELECTORS.modeSwitch("circuit") },
  );
}

/** 顶栏“清空”→确认（两次点击）清空整张演算纸。 */
export async function clearSheet(page) {
  await page.click(SELECTORS.clearIdle);
  await waitUntil(async () => (await page.$(SELECTORS.clearArmed)) !== null, {
    timeout: 3000,
    label: "清空按钮进入确认态",
  });
  await page.click(SELECTORS.clearArmed);
  await waitUntil(async () => (await editorText(page)) === "", {
    timeout: 5000,
    label: "清空整张演算纸",
  });
  await waitRowCount(page, 0, { timeout: 15000 });
}
