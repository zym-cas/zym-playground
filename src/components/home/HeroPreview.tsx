import katex from "katex";
import { ArrowRight } from "lucide-react";
import { useMemo, useState } from "react";

interface PreviewLine {
  readonly code: string;
  readonly isComment?: boolean;
  readonly latex?: string;
  readonly note?: string;
  readonly isBodeSparkline?: boolean;
}

interface PreviewTab {
  readonly id: string;
  readonly label: string;
  readonly exampleId: string;
  readonly modeLabel: string;
  readonly tone: "math" | "circuit";
  readonly lines: readonly PreviewLine[];
}

const PREVIEW_TABS: readonly PreviewTab[] = [
  {
    id: "calculus",
    label: "微积分",
    exampleId: "calculus",
    modeLabel: "数学模式",
    tone: "math",
    lines: [
      { code: "# 求导、积分、极限与级数展开", isComment: true, note: "浏览器本地实时演算" },
      { code: "f = x^3 - 3*x + 1", latex: "x^{3} - 3 x + 1" },
      { code: "diff(f, x)", latex: "3 x^{2} - 3" },
      { code: "integrate(3*x^2 - 3, x)", latex: "x^{3} - 3 x" },
      { code: "limit(sin(x)/x, x, 0)", latex: "1" },
      {
        code: "series(cos(x), x, 0, 6)",
        latex: "1 - \\frac{x^{2}}{2} + \\frac{x^{4}}{24} + \\mathcal{O}\\left(x^{6}\\right)",
      },
    ],
  },
  {
    id: "circuit",
    label: "电路与 Bode",
    exampleId: "circuit",
    modeLabel: "电路模式",
    tone: "circuit",
    lines: [
      { code: "# 并联化简与 Bode 扫频", isComment: true, note: "1024 点 0.2 ms 重采样" },
      { code: "a || b", latex: "a \\parallel b" },
      {
        code: "expand_parallel((a || b) || c)",
        latex: "\\frac{a b c}{a b + a c + b c}",
      },
      {
        code: "H = 1/(1 + s*(R1 || R2)*C)",
        latex: "\\frac{1}{1 + C s \\left(R_{1} \\parallel R_{2}\\right)}",
      },
      {
        code: "bode(H, s, 10, 1e6, {R1: 1k, C: 1e-7})",
        isBodeSparkline: true,
      },
    ],
  },
  {
    id: "matrix",
    label: "符号矩阵",
    exampleId: "matrix",
    modeLabel: "数学模式",
    tone: "math",
    lines: [
      { code: "# 逆矩阵、行列式与特征多项式", isComment: true, note: "符号矩阵实时求解" },
      { code: "A = [[1, x], [0, 1]]", latex: "\\begin{bmatrix} 1 & x \\\\ 0 & 1 \\end{bmatrix}" },
      { code: "A^-1", latex: "\\begin{bmatrix} 1 & -x \\\\ 0 & 1 \\end{bmatrix}" },
      { code: "det(A)", latex: "1" },
      { code: "charpoly(A, lam)", latex: "\\lambda^{2} - 2 \\lambda + 1" },
    ],
  },
];

function renderLatexHtml(latex: string): string {
  return katex.renderToString(latex, {
    displayMode: false,
    throwOnError: false,
    strict: false,
  });
}

function BodeMiniSparkline() {
  return (
    <div className="zym-hero-bode-mini" aria-label="Bode 幅频与相频预览">
      <svg viewBox="0 0 148 34" width="148" height="34" fill="none" aria-hidden>
        <line x1="0" y1="9" x2="148" y2="9" stroke="var(--border)" strokeDasharray="2 2" />
        <line x1="0" y1="25" x2="148" y2="25" stroke="var(--border)" strokeDasharray="2 2" />
        <path
          d="M2 7 L56 7 Q78 7 92 15 L146 31"
          stroke="var(--circuit-accent)"
          strokeWidth="1.8"
          strokeLinecap="round"
        />
        <path
          d="M2 10 C42 10, 62 12, 78 20 C94 28, 114 30, 146 30"
          stroke="var(--accent)"
          strokeWidth="1.3"
          strokeDasharray="3 2"
        />
      </svg>
      <span className="zym-hero-row-note" style={{ fontFamily: "var(--font-code)" }}>
        1024 pts · 0.2 ms
      </span>
    </div>
  );
}

export interface HeroPreviewProps {
  onOpenPlayground(exampleId?: string): void;
}

export function HeroPreview({ onOpenPlayground }: HeroPreviewProps) {
  const [activeId, setActiveId] = useState<string>(PREVIEW_TABS[0]!.id);
  const activeTab = useMemo(
    () => PREVIEW_TABS.find((tab) => tab.id === activeId) ?? PREVIEW_TABS[0]!,
    [activeId],
  );

  const renderedLatex = useMemo(
    () => activeTab.lines.map((line) => (line.latex ? renderLatexHtml(line.latex) : null)),
    [activeTab],
  );

  return (
    <div className="zym-hero-sheet" aria-label="Zym 在线试用预览">
      <div className="zym-hero-sheet__bar">
        <div className="zym-hero-sheet__tabs" role="tablist" aria-label="演示示例">
          {PREVIEW_TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={tab.id === activeTab.id}
              data-active={tab.id === activeTab.id}
              data-tone={tab.tone}
              className="zym-hero-tab"
              onClick={() => setActiveId(tab.id)}
            >
              {tab.label}
            </button>
          ))}
        </div>
        <span className="zym-hero-sheet__mode" data-tone={activeTab.tone}>
          {activeTab.modeLabel}
        </span>
      </div>

      <div className="zym-hero-sheet__body">
        <div className="zym-hero-sheet__left">
          {activeTab.lines.map((line, idx) => (
            <div key={line.code} className="zym-hero-row-code">
              <span className="zym-hero-row-ln">{idx + 1}</span>
              <span className={line.isComment ? "zym-hero-row-comment" : undefined}>
                {line.code}
              </span>
            </div>
          ))}
        </div>

        <div className="zym-hero-sheet__divider" aria-hidden />

        <div className="zym-hero-sheet__right">
          {activeTab.lines.map((line, idx) => (
            <div key={line.code} className="zym-hero-row-result">
              {line.isBodeSparkline ? (
                <BodeMiniSparkline />
              ) : renderedLatex[idx] !== null ? (
                <span dangerouslySetInnerHTML={{ __html: renderedLatex[idx]! }} />
              ) : line.note ? (
                <span className="zym-hero-row-note">{line.note}</span>
              ) : null}
            </div>
          ))}
        </div>
      </div>

      <div className="zym-hero-sheet__foot">
        <span>纯本地运行 · 点击公式复制 LaTeX</span>
        <button
          type="button"
          className="zym-hero-sheet__run"
          onClick={() => onOpenPlayground(activeTab.exampleId)}
        >
          在线试用
          <ArrowRight size={13} aria-hidden />
        </button>
      </div>
    </div>
  );
}

export default HeroPreview;
