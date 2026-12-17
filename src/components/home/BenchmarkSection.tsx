import { useMemo, useState } from "react";

import {
  DOMAIN_BENCHMARKS,
  LANDSCAPE_BENCHMARKS,
  OPTIMIZATION_HIGHLIGHTS,
  SCALING_BENCHMARKS,
  bidirectionalLogPercent,
  formatSpeedup,
  logSpeedupPercent,
} from "../../data/benchmarks";

type BenchTab = "landscape" | "domains" | "scaling";
type ThreadMode = "1t" | "16t";

const LOG_TICKS = [
  { label: "1×", ratio: 1 },
  { label: "3×", ratio: 1 / 3 },
  { label: "10×", ratio: 0.1 },
  { label: "30×", ratio: 1 / 30 },
  { label: "100×", ratio: 0.01 },
];

export function BenchmarkSection() {
  const [activeTab, setActiveTab] = useState<BenchTab>("landscape");
  const [threadMode, setThreadMode] = useState<ThreadMode>("1t");
  const [selectedDomain, setSelectedDomain] = useState<"A" | "B" | "C" | "D" | "E" | "F" | "G">(
    "B",
  );
  const [selectedLibId, setSelectedLibId] = useState<string | null>(null);

  const sortedLandscape = useMemo(() => {
    return [...LANDSCAPE_BENCHMARKS].sort((a, b) => {
      const ra = threadMode === "1t" ? a.ratio1t : a.ratio16t;
      const rb = threadMode === "1t" ? b.ratio1t : b.ratio16t;
      return ra - rb;
    });
  }, [threadMode]);

  const currentDomain = useMemo(
    () => DOMAIN_BENCHMARKS.find((item) => item.id === selectedDomain) ?? DOMAIN_BENCHMARKS[0]!,
    [selectedDomain],
  );

  return (
    <section id="benchmarks" className="zym-section zym-section--alt">
      <div className="zym-home-container">
        <div className="zym-section__head">
          <div>
            <span className="zym-section__eyebrow">BENCHMARKS · 820 PAIRS</span>
            <h2 className="zym-section__title">11 大符号与数值计算库横评</h2>
            <p className="zym-section__desc">
              7 大领域 · 820 组实测，默认单核同口径对比。
            </p>
          </div>
        </div>

        <div className="zym-bench-panel">
          <div className="zym-bench-toolbar">
            <div className="zym-segmented" role="tablist" aria-label="性能维度切换">
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === "landscape"}
                data-active={activeTab === "landscape"}
                onClick={() => setActiveTab("landscape")}
              >
                11 库全景横评
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === "domains"}
                data-active={activeTab === "domains"}
                onClick={() => setActiveTab("domains")}
              >
                分领域 A–G
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === "scaling"}
                data-active={activeTab === "scaling"}
                onClick={() => setActiveTab("scaling")}
              >
                多核加速
              </button>
            </div>

            {activeTab !== "scaling" ? (
              <div className="zym-segmented" role="group" aria-label="线程模式">
                <button
                  type="button"
                  aria-pressed={threadMode === "1t"}
                  data-active={threadMode === "1t"}
                  onClick={() => setThreadMode("1t")}
                >
                  单核 (1t)
                </button>
                <button
                  type="button"
                  aria-pressed={threadMode === "16t"}
                  data-active={threadMode === "16t"}
                  onClick={() => setThreadMode("16t")}
                >
                  16 核 (16t)
                </button>
              </div>
            ) : null}
          </div>

          <div className="zym-bench-body">
            {activeTab === "landscape" ? (
              <div>
                <div className="zym-chart-scale" aria-hidden>
                  <span>参考库</span>
                  <div className="zym-chart-axis">
                    {LOG_TICKS.map((tick) => (
                      <span
                        key={tick.label}
                        className="zym-chart-tick"
                        style={{ left: `${logSpeedupPercent(tick.ratio, 100)}%` }}
                      >
                        {tick.label}
                      </span>
                    ))}
                  </div>
                  <span style={{ textAlign: "right" }}>加速比 · 耗时比 · 胜场</span>
                </div>

                <div className="zym-bar-rows">
                  {sortedLandscape.map((entry) => {
                    const ratio = threadMode === "1t" ? entry.ratio1t : entry.ratio16t;
                    const wins = threadMode === "1t" ? entry.wins1t : entry.wins16t;
                    const widthPct = Math.max(2, logSpeedupPercent(ratio, 100));
                    const expanded = selectedLibId === entry.id;

                    return (
                      <div
                        key={entry.id}
                        className="zym-bar-row"
                        onClick={() => setSelectedLibId(expanded ? null : entry.id)}
                        style={{ cursor: "pointer" }}
                        title="点击查看备注"
                      >
                        <div className="zym-bar-lib">
                          <span className="zym-bar-lib__name">
                            {entry.library}{" "}
                            <span style={{ fontWeight: 400, color: "var(--ink-muted)", fontSize: 12 }}>
                              {entry.version}
                            </span>
                          </span>
                          <span className="zym-bar-lib__meta">{entry.pairs} 对</span>
                        </div>

                        <div
                          className="zym-bar-track"
                          role="img"
                          aria-label={`${entry.library} 加速 ${formatSpeedup(ratio)}`}
                        >
                          {LOG_TICKS.slice(1, -1).map((tick) => (
                            <span
                              key={tick.label}
                              className="zym-bar-gridline"
                              style={{ left: `${logSpeedupPercent(tick.ratio, 100)}%` }}
                            />
                          ))}
                          <div
                            className={`zym-bar-fill${threadMode === "16t" ? " zym-bar-fill--16t" : ""}`}
                            style={{ width: `${widthPct}%` }}
                          />
                        </div>

                        <div className="zym-bar-stats">
                          <span className="zym-bar-speedup">{formatSpeedup(ratio)}</span>
                          <span className="zym-bar-ratio">{ratio.toFixed(3)}×</span>
                          <span className="zym-bar-wins">{wins}</span>
                        </div>

                        {expanded ? <div className="zym-bar-note">{entry.note}</div> : null}
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : null}

            {activeTab === "domains" ? (
              <div>
                <div className="zym-domain-pills" role="tablist" aria-label="测试领域">
                  {DOMAIN_BENCHMARKS.map((domain) => (
                    <button
                      key={domain.id}
                      type="button"
                      role="tab"
                      aria-selected={domain.id === currentDomain.id}
                      data-active={domain.id === currentDomain.id}
                      className="zym-domain-pill"
                      onClick={() => setSelectedDomain(domain.id)}
                    >
                      {domain.shortTitle}
                    </button>
                  ))}
                </div>

                <div className="zym-domain-summary">
                  <div className="zym-domain-summary__title">
                    <span>
                      Domain {currentDomain.id} · {currentDomain.title}
                    </span>
                  </div>
                  <p className="zym-domain-summary__text">{currentDomain.note}</p>
                </div>

                <div className="zym-chart-header">
                  <span>中线为 1×，向右为 Zym 更快，向左为参考库更快</span>
                  <span>{threadMode === "1t" ? "单核 (1t)" : "16 核 (16t)"}</span>
                </div>

                <div className="zym-bar-rows">
                  {currentDomain.scores.map((score) => {
                    const ratio = threadMode === "1t" ? score.ratio1t : score.ratio16t;
                    const wins = threadMode === "1t" ? score.wins1t : score.wins16t;
                    const signedPct = bidirectionalLogPercent(ratio, 1000);
                    const isWin = ratio <= 1;
                    const halfSpan = Math.min(50, Math.abs(signedPct) * 0.5);

                    return (
                      <div key={score.library} className="zym-bar-row">
                        <div className="zym-bar-lib">
                          <span className="zym-bar-lib__name">{score.library}</span>
                          <span className="zym-bar-lib__meta">{score.pairs} 对</span>
                        </div>

                        <div
                          className="zym-bidir-track"
                          role="img"
                          aria-label={`${score.library} ${formatSpeedup(ratio)}`}
                        >
                          <div className="zym-bidir-center" />
                          <div
                            className={`zym-bidir-fill ${isWin ? "zym-bidir-fill--win" : "zym-bidir-fill--loss"}`}
                            style={
                              isWin
                                ? { left: "50%", width: `${Math.max(1.5, halfSpan)}%` }
                                : {
                                    left: `${Math.max(0, 50 - Math.max(1.5, halfSpan))}%`,
                                    width: `${Math.max(1.5, halfSpan)}%`,
                                  }
                            }
                          />
                        </div>

                        <div className="zym-bar-stats">
                          <span
                            className={`zym-bar-speedup${!isWin ? " zym-bar-speedup--slow" : ""}`}
                          >
                            {formatSpeedup(ratio)}
                          </span>
                          <span className="zym-bar-ratio">{ratio.toFixed(3)}×</span>
                          <span className="zym-bar-wins">{wins}</span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : null}

            {activeTab === "scaling" ? (
              <div>
                <div className="zym-highlight-grid">
                  {OPTIMIZATION_HIGHLIGHTS.map((item) => (
                    <div key={item.title} className="zym-highlight-card">
                      <span className="zym-highlight-card__tag">{item.tag}</span>
                      <div className="zym-highlight-card__metric">{item.metric}</div>
                      <div className="zym-highlight-card__title">{item.title}</div>
                      <div className="zym-highlight-card__sub">{item.subtext}</div>
                    </div>
                  ))}
                </div>

                <div className="zym-table-wrap">
                  <table className="zym-table">
                    <thead>
                      <tr>
                        <th>工作负载</th>
                        <th>单核 (1t)</th>
                        <th>16 线程 (16t)</th>
                        <th>加速比</th>
                        <th>参考对比</th>
                      </tr>
                    </thead>
                    <tbody>
                      {SCALING_BENCHMARKS.map((row) => (
                        <tr key={row.workload}>
                          <td>
                            <strong>{row.workload}</strong>
                          </td>
                          <td className="zym-table--num">{row.time1t}</td>
                          <td className="zym-table--num">
                            <strong>{row.time16t}</strong>
                          </td>
                          <td className="zym-table--num" style={{ color: "var(--accent)" }}>
                            <strong>{row.speedup.toFixed(2)}×</strong>
                          </td>
                          <td style={{ color: "var(--ink-muted)" }}>{row.referenceNote}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ) : null}
          </div>

          <div className="zym-bench-footnote">
            测试环境：Ryzen 7 8845H · Best-of-5 · 校验和 0 失配 · 参考库均为单线程 · msolve
            为扣除启动耗时后的净值
          </div>
        </div>
      </div>
    </section>
  );
}

export default BenchmarkSection;
