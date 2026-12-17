import {
  ArrowRight,
  Check,
  Copy,
  ExternalLink,
  Moon,
  Sparkles,
  Sun,
  Zap,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";

import {
  CODE_SNIPPETS,
  HERO_METRICS,
  PLATFORM_TARGETS,
  SIMULATION_BENCHMARKS,
} from "../../data/benchmarks";
import { SHEET_EXAMPLES } from "../../examples";
import { exampleDescription, exampleTitle } from "../../i18n/content";
import BenchmarkSection from "./BenchmarkSection";
import HeroPreview from "./HeroPreview";

export interface HomePageProps {
  theme: "light" | "dark";
  onThemeChange(theme: "light" | "dark"): void;
  onOpenPlayground(exampleId?: string): void;
  initialSection?: string | null;
}

const GITHUB_ZYM_URL = "https://github.com/zym-cas/zym";
const GITHUB_PLAYGROUND_URL = "https://github.com/zym-cas/zym-playground";

function BrandMark() {
  return (
    <span className="zym-brand-mark" aria-hidden>
      <svg viewBox="0 0 24 24" width="14" height="14" fill="none">
        <path
          d="M6.5 6.2h11L6.5 17.8h11"
          stroke="currentColor"
          strokeWidth="2.2"
          strokeLinecap="square"
          strokeLinejoin="miter"
        />
      </svg>
    </span>
  );
}

export function HomePage({
  theme,
  onThemeChange,
  onOpenPlayground,
  initialSection,
}: HomePageProps) {
  const [activeSnippetId, setActiveSnippetId] = useState<"rust" | "python" | "wasm">("rust");
  const [copiedSnippet, setCopiedSnippet] = useState(false);

  const activeSnippet = useMemo(
    () => CODE_SNIPPETS.find((s) => s.id === activeSnippetId) ?? CODE_SNIPPETS[0]!,
    [activeSnippetId],
  );

  useEffect(() => {
    if (!initialSection) return;
    const el = document.getElementById(initialSection);
    el?.scrollIntoView({ behavior: "smooth" });
  }, [initialSection]);

  useEffect(() => {
    if (!copiedSnippet) return;
    const timer = window.setTimeout(() => setCopiedSnippet(false), 1500);
    return () => window.clearTimeout(timer);
  }, [copiedSnippet]);

  const scrollToSection = useCallback((id: string) => {
    const el = document.getElementById(id);
    if (el) {
      el.scrollIntoView({ behavior: "smooth" });
    }
  }, []);

  const handleCopySnippet = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(activeSnippet.code);
      setCopiedSnippet(true);
    } catch {
      // Clipboard unavailable in insecure context.
    }
  }, [activeSnippet.code]);

  return (
    <div className="zym-home">
      {/* ── Sticky Navigation ─────────────────────────────────────────────── */}
      <header className="zym-home-nav">
        <div className="zym-home-container zym-home-nav__inner">
          <a
            href="#top"
            className="zym-home-brand"
            onClick={(event) => {
              event.preventDefault();
              document.querySelector(".zym-home")?.scrollTo({ top: 0, behavior: "smooth" });
            }}
          >
            <BrandMark />
            <span className="zym-brand-word">Zym</span>
            <span className="zym-home-version">v0.3.0</span>
          </a>

          <nav className="zym-home-links" aria-label="页面导航">
            <a
              href="#benchmarks"
              className="zym-home-link"
              onClick={(e) => {
                e.preventDefault();
                scrollToSection("benchmarks");
              }}
            >
              性能对比
            </a>
            <a
              href="#simulation"
              className="zym-home-link"
              onClick={(e) => {
                e.preventDefault();
                scrollToSection("simulation");
              }}
            >
              电路与 DAE
            </a>
            <a
              href="#ecosystem"
              className="zym-home-link"
              onClick={(e) => {
                e.preventDefault();
                scrollToSection("ecosystem");
              }}
            >
              三端接入
            </a>
            <a
              href="#examples"
              className="zym-home-link"
              onClick={(e) => {
                e.preventDefault();
                scrollToSection("examples");
              }}
            >
              示例
            </a>
          </nav>

          <div className="zym-home-nav__actions">
            <a
              href={GITHUB_ZYM_URL}
              target="_blank"
              rel="noreferrer"
              className="zym-btn-ghost"
              aria-label="Zym GitHub 仓库"
            >
              <span>GitHub</span>
              <ExternalLink size={13} aria-hidden />
            </a>

            <button
              type="button"
              className="zym-btn-ghost"
              aria-label={theme === "light" ? "切换到暗色模式" : "切换到浅色模式"}
              title={theme === "light" ? "切换到暗色模式" : "切换到浅色模式"}
              onClick={() => onThemeChange(theme === "light" ? "dark" : "light")}
            >
              {theme === "light" ? <Moon size={15} aria-hidden /> : <Sun size={15} aria-hidden />}
            </button>

            <button
              type="button"
              className="zym-btn-primary zym-btn-primary--sm"
              onClick={() => onOpenPlayground()}
            >
              在线试用
              <ArrowRight size={14} aria-hidden />
            </button>
          </div>
        </div>
      </header>

      {/* ── Hero + Live Preview ───────────────────────────────────────────── */}
      <section id="features" className="zym-hero">
        <div className="zym-home-container zym-hero__inner">
          <div className="zym-hero__grid">
            <div>
              <div className="zym-hero__badge">
                <span className="zym-hero__dot" aria-hidden />
                <span>Rust · MIT 开源 · v0.3.0</span>
              </div>

              <h1 className="zym-hero__title">
                高性能符号计算
                <br />
                <span className="zym-hero__accent">与电路仿真引擎</span>
              </h1>

              <p className="zym-hero__lead">
                纯 Rust 编写的计算机代数、可微 DAE 与电路仿真内核，支持桌面多核与浏览器本地运行。
              </p>

              <div className="zym-hero__ctas">
                <button
                  type="button"
                  className="zym-btn-primary"
                  onClick={() => onOpenPlayground()}
                >
                  在线试用
                  <ArrowRight size={16} aria-hidden />
                </button>
                <a
                  href="#benchmarks"
                  className="zym-btn-secondary"
                  onClick={(e) => {
                    e.preventDefault();
                    scrollToSection("benchmarks");
                  }}
                >
                  查看性能对比
                </a>
              </div>
            </div>

            <HeroPreview onOpenPlayground={onOpenPlayground} />
          </div>

          <div className="zym-kpi-strip" aria-label="核心性能指标">
            {HERO_METRICS.map((metric) => (
              <div
                key={metric.label}
                className="zym-kpi-card"
                data-tone={metric.tone ?? "math"}
              >
                <div className="zym-kpi-card__value">{metric.value}</div>
                <div className="zym-kpi-card__label">{metric.label}</div>
                <div className="zym-kpi-card__detail">{metric.detail}</div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ── 11-Library Benchmark Section ──────────────────────────────────── */}
      <BenchmarkSection />

      {/* ── Differentiable DAE & Circuit Simulation ───────────────────────── */}
      <section id="simulation" className="zym-section">
        <div className="zym-home-container">
          <div className="zym-section__head">
            <div>
              <span className="zym-section__eyebrow zym-section__eyebrow--circuit">
                CIRCUIT &amp; DIFFERENTIABLE DAE
              </span>
              <h2 className="zym-section__title">可微 DAE 与模拟 / RF / 电源仿真</h2>
              <p className="zym-section__desc">
                支持 SPICE、谐波平衡、Shooting PSS 与可微 DAE，相比 ngspice-47 提速数百至数千倍。
              </p>
            </div>
          </div>

          <div className="zym-sim-cards">
            <div className="zym-sim-card">
              <div className="zym-sim-card__val">5,768×</div>
              <div className="zym-sim-card__title">HB-PAC 混频器伴随</div>
              <div className="zym-sim-card__desc">
                64 频点扫描前向 1.56 ms / 伴随 2.18 ms，对比 ngspice-47 瞬态。
              </div>
            </div>
            <div className="zym-sim-card">
              <div className="zym-sim-card__val">1,447×</div>
              <div className="zym-sim-card__title">32T 运放全局优化</div>
              <div className="zym-sim-card__desc">
                功耗下降 31.8% 至 1.198 mW，TT/FF/SS 全工艺角达标。
              </div>
            </div>
            <div className="zym-sim-card">
              <div className="zym-sim-card__val">253 / 253</div>
              <div className="zym-sim-card__title">ngspice-47 回归对拍</div>
              <div className="zym-sim-card__desc">
                DC / AC / 瞬态 / 噪声 / HB / Shooting PSS 10 套测试全通过。
              </div>
            </div>
          </div>

          <div className="zym-table-wrap">
            <table className="zym-table">
              <thead>
                <tr>
                  <th>仿真域</th>
                  <th>测试任务</th>
                  <th>Zym 实测</th>
                  <th>对比基准</th>
                </tr>
              </thead>
              <tbody>
                {SIMULATION_BENCHMARKS.map((row) => (
                  <tr key={row.task}>
                    <td>
                      <span
                        className={`zym-pill ${row.tone === "dae" ? "zym-pill--dae" : "zym-pill--circuit"}`}
                      >
                        {row.domain}
                      </span>
                    </td>
                    <td>
                      <strong>{row.task}</strong>
                    </td>
                    <td className="zym-table--num">{row.zymResult}</td>
                    <td style={{ color: "var(--ink-muted)" }}>{row.baseline}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      {/* ── 3-Target Ecosystem ────────────────────────────────────────────── */}
      <section id="ecosystem" className="zym-section zym-section--alt">
        <div className="zym-home-container">
          <div className="zym-section__head">
            <div>
              <span className="zym-section__eyebrow">RUST · PYTHON · WEBASSEMBLY</span>
              <h2 className="zym-section__title">三端一致接入</h2>
              <p className="zym-section__desc">
                同一引擎内核，覆盖 Rust 原生应用、Python 科学计算与纯浏览器端。
              </p>
            </div>
          </div>

          <div className="zym-eco-split">
            <div className="zym-code-card">
              <div className="zym-code-card__head">
                <div className="zym-segmented" role="tablist" aria-label="三端代码示例">
                  {CODE_SNIPPETS.map((snippet) => (
                    <button
                      key={snippet.id}
                      type="button"
                      role="tab"
                      aria-selected={snippet.id === activeSnippet.id}
                      data-active={snippet.id === activeSnippet.id}
                      onClick={() => setActiveSnippetId(snippet.id)}
                    >
                      {snippet.label}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  className="zym-btn-ghost"
                  onClick={() => void handleCopySnippet()}
                  aria-label="复制示例代码"
                >
                  {copiedSnippet ? (
                    <>
                      <Check size={13} aria-hidden />
                      <span>已复制</span>
                    </>
                  ) : (
                    <>
                      <Copy size={13} aria-hidden />
                      <span>{activeSnippet.filename}</span>
                    </>
                  )}
                </button>
              </div>
              <pre className="zym-code-card__pre">
                <code>{activeSnippet.code}</code>
              </pre>
            </div>

            <div className="zym-platform-stack">
              {PLATFORM_TARGETS.map((target) => (
                <div key={target.id} className="zym-platform-card">
                  <span className="zym-platform-card__badge">{target.badge}</span>
                  <div className="zym-platform-card__title">{target.title}</div>
                  <div className="zym-platform-card__summary">{target.summary}</div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* ── Quick-Launch Interactive Workbooks ────────────────────────────── */}
      <section id="examples" className="zym-section">
        <div className="zym-home-container">
          <div className="zym-section__head">
            <div>
              <span className="zym-section__eyebrow">PLAYGROUND</span>
              <h2 className="zym-section__title">在浏览器里直接试用</h2>
              <p className="zym-section__desc">
                点击任意示例即可在线试用，全部计算在本地完成。
              </p>
            </div>
            <button
              type="button"
              className="zym-btn-primary"
              onClick={() => onOpenPlayground()}
            >
              在线试用
              <ArrowRight size={15} aria-hidden />
            </button>
          </div>

          <div className="zym-workbook-grid">
            {SHEET_EXAMPLES.map((example) => (
              <button
                key={example.id}
                type="button"
                className="zym-workbook-card"
                onClick={() => onOpenPlayground(example.id)}
              >
                <span
                  className={`zym-pill ${
                    example.mode === "circuit" ? "zym-pill--circuit" : "zym-pill--dae"
                  }`}
                >
                  {example.mode === "circuit" ? (
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                      <Zap size={11} aria-hidden />
                      电路模式
                    </span>
                  ) : (
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                      <Sparkles size={11} aria-hidden />
                      数学模式
                    </span>
                  )}
                </span>
                <div className="zym-workbook-card__title">{exampleTitle(example)}</div>
                <div className="zym-workbook-card__desc">{exampleDescription(example)}</div>
                <pre className="zym-workbook-card__code">
                  {example.source.split("\n").slice(0, 2).join("\n")}
                </pre>
              </button>
            ))}
          </div>
        </div>
      </section>

      {/* ── Footer ────────────────────────────────────────────────────────── */}
      <footer className="zym-home-footer">
        <div className="zym-home-container zym-home-footer__inner">
          <div>
            <strong>Zym v0.3.0</strong> · MIT License · Copyright © 2026 ToddZZF
          </div>
          <div className="zym-home-footer__links">
            <a href={GITHUB_ZYM_URL} target="_blank" rel="noreferrer">
              zym-cas/zym
            </a>
            <a href={GITHUB_PLAYGROUND_URL} target="_blank" rel="noreferrer">
              zym-cas/zym-playground
            </a>
            <a
              href="#playground"
              onClick={(e) => {
                e.preventDefault();
                onOpenPlayground();
              }}
            >
              在线试用
            </a>
          </div>
        </div>
      </footer>
    </div>
  );
}

export default HomePage;
