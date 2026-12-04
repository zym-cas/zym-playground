/**
 * 界面组件共用的小工具。
 *
 * 只放三样东西：class 合并、KaTeX 同步渲染、课程 / 假设的展示映射。
 * 这里不定义任何业务状态，也不复制 tokens.css 里的颜色。
 */

import katex from "katex";
import { useMemo } from "react";

/** 拼 class，过滤 false / null / undefined。 */
export function cx(...values: ReadonlyArray<string | false | null | undefined>): string {
  return values.filter(Boolean).join(" ");
}

/**
 * 主线程同步渲染 KaTeX（零闪烁）。
 * 只用于「可信来源」的 LaTeX：引擎输出、变量表与内置示意公式。
 * `display` 为 true 时使用展示排版（分式、矩阵更清晰），供结果栏使用。
 */
export function renderLatexHtml(latex: string, display = false): string {
  try {
    return katex.renderToString(latex, {
      throwOnError: false,
      displayMode: display,
      strict: "ignore",
      trust: false,
    });
  } catch {
    // 极少数非法 LaTeX：交给调用方回退成等宽原文，绝不吞掉内容。
    return "";
  }
}

/** 渲染一小段公式；失败时退回等宽 LaTeX 原文。 */
export function Formula({
  latex,
  className,
}: {
  latex: string;
  className?: string;
}) {
  const html = useMemo(() => renderLatexHtml(latex), [latex]);

  if (html === "") {
    return (
      <code className={cx("break-all font-mono text-[0.82em] text-ink-secondary", className)}>
        {latex}
      </code>
    );
  }

  return (
    <span
      className={cx("inline-block max-w-full overflow-x-auto overflow-y-hidden align-middle", className)}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}

/** zym-core 的 12 个假设位，中文短标签。 */
export const ASSUMPTION_LABELS: Readonly<Record<string, string>> = {
  real: "实数",
  complex: "复数",
  integer: "整数",
  rational: "有理数",
  positive: "正数",
  nonnegative: "非负",
  negative: "负数",
  nonpositive: "非正",
  nonzero: "非零",
  finite: "有限",
  even: "偶数",
  odd: "奇数",
};

