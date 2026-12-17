/**
 * Verified performance comparison and ecosystem data for Zym v0.3.0.
 *
 * All numbers come directly from:
 *   - zym/README.md
 *   - zym/docs/compare/benchmark-2026-11-25-full-landscape.md
 *   - zym/docs/compare/benchmark-2026-11-26-p5d4.md
 *   - zym-playground/docs/plot-jit-audit.md
 */

export interface HeroMetric {
  readonly value: string;
  readonly label: string;
  readonly detail: string;
  readonly tone?: "math" | "circuit";
}

export interface LandscapeEntry {
  readonly id: string;
  readonly library: string;
  readonly version: string;
  readonly pairs: number;
  /** Ratio = zym / ref (< 1.0 means Zym is faster). Uses net CLI floor for msolve. */
  readonly ratio1t: number;
  readonly ratio16t: number;
  readonly rawRatio1t?: number;
  readonly wins1t: string;
  readonly wins16t: string;
  readonly note: string;
}

export interface DomainLibScore {
  readonly library: string;
  readonly pairs: number;
  readonly ratio1t: number;
  readonly ratio16t: number;
  readonly wins1t: string;
  readonly wins16t: string;
}

export interface DomainBenchmark {
  readonly id: "A" | "B" | "C" | "D" | "E" | "F" | "G";
  readonly shortTitle: string;
  readonly title: string;
  readonly note: string;
  readonly scores: readonly DomainLibScore[];
}

export interface ScalingEntry {
  readonly workload: string;
  readonly time1t: string;
  readonly time16t: string;
  readonly speedup: number;
  readonly referenceNote: string;
}

export interface OptimizationHighlight {
  readonly tag: string;
  readonly title: string;
  readonly metric: string;
  readonly subtext: string;
}

export interface SimulationBenchmarkRow {
  readonly domain: string;
  readonly task: string;
  readonly zymResult: string;
  readonly baseline: string;
  readonly tone: "dae" | "circuit";
}

export interface PlatformTarget {
  readonly id: "rust" | "python" | "wasm";
  readonly badge: string;
  readonly title: string;
  readonly summary: string;
}

export interface CodeSnippet {
  readonly id: "rust" | "python" | "wasm";
  readonly label: string;
  readonly filename: string;
  readonly code: string;
}

export const HERO_METRICS: readonly HeroMetric[] = [
  {
    value: "83×",
    label: "跨领域领先 SymPy",
    detail: "1t 几何均值 0.012×",
    tone: "math",
  },
  {
    value: "2.5×",
    label: "单核领先 Symbolica",
    detail: "1t 0.400× · 73 对",
    tone: "math",
  },
  {
    value: "0.2 ms",
    label: "浏览器即时重采样",
    detail: "1024 点实时重采样",
    tone: "math",
  },
  {
    value: "253 / 253",
    label: "ngspice-47 全量对拍",
    detail: "10 套电路回归全通过",
    tone: "circuit",
  },
];

export const LANDSCAPE_BENCHMARKS: readonly LandscapeEntry[] = [
  {
    id: "sympy",
    library: "SymPy",
    version: "1.14.0",
    pairs: 96,
    ratio1t: 0.012,
    ratio16t: 0.011,
    wins1t: "89/96",
    wins16t: "90/96",
    note: "覆盖最广，跨领域快约 83×",
  },
  {
    id: "msolve",
    library: "msolve",
    version: "0.11.0",
    pairs: 8,
    ratio1t: 0.054,
    ratio16t: 0.054,
    rawRatio1t: 0.026,
    wins1t: "7/8",
    wins16t: "8/8",
    note: "扣除 1.72 ms 启动耗时后的净比值（原始 0.026×）",
  },
  {
    id: "ginacsym",
    library: "GinacSym",
    version: "1.0.7",
    pairs: 42,
    ratio1t: 0.060,
    ratio16t: 0.047,
    wins1t: "39/42",
    wins16t: "39/42",
    note: "跨领域领先约 16.7×",
  },
  {
    id: "simplipy",
    library: "SimpliPy",
    version: "0.15.0",
    pairs: 1,
    ratio1t: 0.078,
    ratio16t: 0.077,
    wins1t: "1/1",
    wins16t: "1/1",
    note: "1 万条表达式化简（16t 进一步降至 5.81 ms）",
  },
  {
    id: "symengine",
    library: "SymEngine",
    version: "0.15.0",
    pairs: 35,
    ratio1t: 0.085,
    ratio16t: 0.064,
    wins1t: "30/35",
    wins16t: "30/35",
    note: "规则重写与微积分级数全面领先",
  },
  {
    id: "numpy",
    library: "NumPy",
    version: "2.3.5",
    pairs: 6,
    ratio1t: 0.109,
    ratio16t: 0.036,
    wins1t: "5/6",
    wins16t: "6/6",
    note: "百万点求值 16t 仅 4.39 ms（快 15.5×）",
  },
  {
    id: "giac",
    library: "Giac",
    version: "2.1.0",
    pairs: 83,
    ratio1t: 0.249,
    ratio16t: 0.207,
    wins1t: "65/83",
    wins16t: "66/83",
    note: "微积分 19/19 全胜，Gröbner 基 8/8 全胜",
  },
  {
    id: "alkahest",
    library: "Alkahest",
    version: "3.14.0",
    pairs: 20,
    ratio1t: 0.327,
    ratio16t: 0.237,
    wins1t: "19/20",
    wins16t: "19/20",
    note: "大表达式批量求值 16t 快 83.6×",
  },
  {
    id: "symbolica",
    library: "Symbolica",
    version: "3.0.2",
    pairs: 73,
    ratio1t: 0.400,
    ratio16t: 0.321,
    wins1t: "50/73",
    wins16t: "56/73",
    note: "单核快 2.5×，级数 6/6 全胜（0.020×）",
  },
  {
    id: "gmpy2",
    library: "gmpy2",
    version: "2.3.2",
    pairs: 3,
    ratio1t: 0.913,
    ratio16t: 0.908,
    wins1t: "1/3",
    wins16t: "1/3",
    note: "大整数乘法 131 Kbit 快 1.86×（0.54×），16 Kbit 1.29×",
  },
  {
    id: "flint",
    library: "FLINT",
    version: "3.6",
    pairs: 52,
    ratio1t: 0.962,
    ratio16t: 0.719,
    wins1t: "21/52",
    wins16t: "27/52",
    note: "因式分解与 GCD 领先（0.465×）；128 阶行列式 16t 反超",
  },
];

export const DOMAIN_BENCHMARKS: readonly DomainBenchmark[] = [
  {
    id: "A",
    shortTitle: "A 多项式",
    title: "大整数与多元多项式",
    note: "稀疏多项式 4,000 项快于 FLINT（0.50×）；稠密 Fateman 仍由 Giac 领先（3.53×）。",
    scores: [
      { library: "SymEngine", pairs: 10, ratio1t: 0.007, ratio16t: 0.005, wins1t: "8/10", wins16t: "8/10" },
      { library: "GinacSym", pairs: 10, ratio1t: 0.042, ratio16t: 0.026, wins1t: "8/10", wins16t: "8/10" },
      { library: "SymPy", pairs: 12, ratio1t: 0.181, ratio16t: 0.107, wins1t: "9/12", wins16t: "10/12" },
      { library: "Symbolica", pairs: 15, ratio1t: 0.521, ratio16t: 0.273, wins1t: "8/15", wins16t: "12/15" },
      { library: "FLINT", pairs: 15, ratio1t: 1.157, ratio16t: 0.606, wins1t: "5/15", wins16t: "9/15" },
      { library: "gmpy2 (初测)", pairs: 3, ratio1t: 1.699, ratio16t: 1.357, wins1t: "0/3", wins16t: "0/3" },
      { library: "Giac", pairs: 15, ratio1t: 3.529, ratio16t: 1.848, wins1t: "3/15", wins16t: "3/15" },
    ],
  },
  {
    id: "B",
    shortTitle: "B 因式分解",
    title: "因式分解、GCD 与实根隔离",
    note: "几何均值全面领先 5 家参考库；20 阶数值求根比 SymPy 快约 1,500×（有限域分解略慢于 FLINT）。",
    scores: [
      { library: "GinacSym", pairs: 2, ratio1t: 0.006, ratio16t: 0.006, wins1t: "2/2", wins16t: "2/2" },
      { library: "SymPy", pairs: 26, ratio1t: 0.058, ratio16t: 0.058, wins1t: "22/26", wins16t: "22/26" },
      { library: "Giac", pairs: 19, ratio1t: 0.113, ratio16t: 0.113, wins1t: "18/19", wins16t: "18/19" },
      { library: "FLINT", pairs: 23, ratio1t: 0.465, ratio16t: 0.467, wins1t: "15/23", wins16t: "15/23" },
      { library: "Symbolica", pairs: 26, ratio1t: 0.582, ratio16t: 0.583, wins1t: "16/26", wins16t: "17/26" },
    ],
  },
  {
    id: "C",
    shortTitle: "C Gröbner 基",
    title: "Gröbner 基与多项式方程组",
    note: "对 Symbolica（0.422×）、Giac（0.064×）、SymPy（0.004×）均大幅领先，msolve 已扣除启动耗时。",
    scores: [
      { library: "SymPy", pairs: 8, ratio1t: 0.004, ratio16t: 0.004, wins1t: "8/8", wins16t: "8/8" },
      { library: "msolve (净值)", pairs: 8, ratio1t: 0.054, ratio16t: 0.054, wins1t: "7/8", wins16t: "8/8" },
      { library: "Giac", pairs: 8, ratio1t: 0.064, ratio16t: 0.064, wins1t: "8/8", wins16t: "8/8" },
      { library: "Symbolica", pairs: 8, ratio1t: 0.422, ratio16t: 0.423, wins1t: "7/8", wins16t: "7/8" },
    ],
  },
  {
    id: "D",
    shortTitle: "D 线性代数",
    title: "精确线性代数与整数矩阵",
    note: "大幅领先 SymPy/Giac；初测单核慢于 FLINT，16 线程在 128 阶行列式已反超至 3.03 ms。",
    scores: [
      { library: "SymPy", pairs: 17, ratio1t: 0.012, ratio16t: 0.009, wins1t: "17/17", wins16t: "17/17" },
      { library: "GinacSym", pairs: 14, ratio1t: 0.044, ratio16t: 0.030, wins1t: "13/14", wins16t: "13/14" },
      { library: "SymEngine", pairs: 14, ratio1t: 0.111, ratio16t: 0.075, wins1t: "12/14", wins16t: "12/14" },
      { library: "Giac", pairs: 11, ratio1t: 0.576, ratio16t: 0.348, wins1t: "7/11", wins16t: "8/11" },
      { library: "FLINT", pairs: 14, ratio1t: 2.608, ratio16t: 1.753, wins1t: "1/14", wins16t: "3/14" },
    ],
  },
  {
    id: "E",
    shortTitle: "E 化简重写",
    title: "规则重写、求导与批量化简",
    note: "单核领先全部 7 家对比库；1 万条语料化简 16t 仅 5.81 ms（SymPy 耗时超 106 秒）。",
    scores: [
      { library: "SymPy", pairs: 14, ratio1t: 0.005, ratio16t: 0.005, wins1t: "14/14", wins16t: "14/14" },
      { library: "SimpliPy", pairs: 1, ratio1t: 0.078, ratio16t: 0.077, wins1t: "1/1", wins16t: "1/1" },
      { library: "Giac", pairs: 11, ratio1t: 0.193, ratio16t: 0.196, wins1t: "10/11", wins16t: "10/11" },
      { library: "GinacSym", pairs: 9, ratio1t: 0.261, ratio16t: 0.264, wins1t: "9/9", wins16t: "9/9" },
      { library: "Alkahest", pairs: 13, ratio1t: 0.508, ratio16t: 0.514, wins1t: "12/13", wins16t: "12/13" },
      { library: "SymEngine", pairs: 5, ratio1t: 0.625, ratio16t: 0.632, wins1t: "5/5", wins16t: "5/5" },
      { library: "Symbolica", pairs: 12, ratio1t: 0.722, ratio16t: 0.730, wins1t: "8/12", wins16t: "8/12" },
    ],
  },
  {
    id: "F",
    shortTitle: "F 微积分",
    title: "符号微积分（级数 / 极限 / 积分 / 求和）",
    note: "57 项单核交集中赢下 56 项，全部 19 项均在 0.05 ms 内完成（仅 tan 16 阶略慢于 SymEngine 5.4%）。",
    scores: [
      { library: "SymPy", pairs: 19, ratio1t: 0.001, ratio16t: 0.001, wins1t: "19/19", wins16t: "19/19" },
      { library: "Symbolica", pairs: 6, ratio1t: 0.020, ratio16t: 0.020, wins1t: "6/6", wins16t: "6/6" },
      { library: "GinacSym", pairs: 7, ratio1t: 0.054, ratio16t: 0.055, wins1t: "7/7", wins16t: "7/7" },
      { library: "Giac", pairs: 19, ratio1t: 0.086, ratio16t: 0.085, wins1t: "19/19", wins16t: "19/19" },
      { library: "SymEngine", pairs: 6, ratio1t: 0.511, ratio16t: 0.511, wins1t: "5/6", wins16t: "5/6" },
    ],
  },
  {
    id: "G",
    shortTitle: "G 数值求值",
    title: "向量化批量求值",
    note: "百万点求值 16t 仅 4.39 ms，比 NumPy 快 15.5×、比 Symbolica 快 25.4×。",
    scores: [
      { library: "NumPy", pairs: 6, ratio1t: 0.109, ratio16t: 0.036, wins1t: "5/6", wins16t: "6/6" },
      { library: "Alkahest", pairs: 7, ratio1t: 0.144, ratio16t: 0.056, wins1t: "7/7", wins16t: "7/7" },
      { library: "Symbolica", pairs: 6, ratio1t: 0.238, ratio16t: 0.079, wins1t: "5/6", wins16t: "6/6" },
    ],
  },
];

export const SCALING_BENCHMARKS: readonly ScalingEntry[] = [
  {
    workload: "百万点批量求值",
    time1t: "43.7 ms",
    time16t: "4.39 ms",
    speedup: 9.96,
    referenceNote: "NumPy 68.1 ms · Symbolica 111.7 ms",
  },
  {
    workload: "共享大表达式求值 (65,536 点)",
    time1t: "4.38 ms",
    time16t: "0.54 ms",
    speedup: 8.12,
    referenceNote: "Symbolica 4.33 ms · Alkahest 45.1 ms",
  },
  {
    workload: "128×128 精确整数行列式",
    time1t: "21.44 ms",
    time16t: "3.03 ms",
    speedup: 7.07,
    referenceNote: "FLINT 4.95 ms · Giac 5.04 ms",
  },
  {
    workload: "1 万条表达式批量化简",
    time1t: "28.17 ms",
    time16t: "5.81 ms",
    speedup: 4.85,
    referenceNote: "Symbolica 95.5 ms · Alkahest 69.5 ms",
  },
];

export const OPTIMIZATION_HIGHLIGHTS: readonly OptimizationHighlight[] = [
  {
    tag: "批量化简",
    title: "1 万条表达式",
    metric: "5.81 ms",
    subtext: "较单核快 4.85×，仅为 Symbolica 耗时的 6%",
  },
  {
    tag: "精确矩阵",
    title: "128 阶整数行列式",
    metric: "3.03 ms",
    subtext: "多核快 7.07×，反超 FLINT 与 Giac",
  },
  {
    tag: "大整数运算",
    title: "131 Kbit 大整数乘",
    metric: "0.095 ms",
    subtext: "比 gmpy2（0.177 ms）快 1.86×",
  },
  {
    tag: "浏览器端",
    title: "1024 点实时重采样",
    metric: "0.2 ms",
    subtext: "拖动参数滑块亚毫秒级刷新画面",
  },
];

export const SIMULATION_BENCHMARKS: readonly SimulationBenchmarkRow[] = [
  {
    domain: "HB-PAC",
    task: "混频器 64 频点扫描与伴随梯度",
    zymResult: "前向 1.56 ms / 伴随 2.18 ms",
    baseline: "5,768× vs ngspice-47 瞬态",
    tone: "circuit",
  },
  {
    domain: "模拟 IC",
    task: "Sky130 32T 运放全局优化",
    zymResult: "1.198 mW · TT/FF/SS 全角达标",
    baseline: "-31.8% 功耗 · 1,447× vs BSIM4",
    tone: "circuit",
  },
  {
    domain: "Shooting PSS",
    task: "500 kHz Buck 变换器联合优化",
    zymResult: "100.21 ms（效率提升至 85.43%）",
    baseline: "506–1,953× vs ngspice-47",
    tone: "circuit",
  },
  {
    domain: "双音 HB",
    task: "2.4 GHz LNA/PA OIP3 联合优化",
    zymResult: "232.13 ms（OIP3 +7.48 dB）",
    baseline: "433–483× vs ngspice-47",
    tone: "circuit",
  },
  {
    domain: "可微 DAE",
    task: "Cart-Pole 轨迹优化 & 1k 节点 PDE",
    zymResult: "50 步仅 380 µs / 伴随 4.02 ms",
    baseline: "2.77× 向量加速 · 误差 1.94e-15",
    tone: "dae",
  },
];

export const PLATFORM_TARGETS: readonly PlatformTarget[] = [
  {
    id: "rust",
    badge: "zym",
    title: "Rust 原生引擎",
    summary: "完整符号计算、多核并行与可微电路仿真，零 C/C++ 外部依赖。",
  },
  {
    id: "python",
    badge: "zym-py",
    title: "Python 科学计算栈",
    summary: "原生扩展与零拷贝内存视图，直接配合 NumPy 与 SciPy 优化器。",
  },
  {
    id: "wasm",
    badge: "zym-wasm",
    title: "浏览器 WebAssembly",
    summary: "单文件纯本地运行，支持实/复频实时扫频与 WebGPU 加速。",
  },
];

export const CODE_SNIPPETS: readonly CodeSnippet[] = [
  {
    id: "rust",
    label: "Rust",
    filename: "main.rs",
    code: `use zym::prelude::*;

let ctx = Context::new();
let (s, r, c) = (ctx.symbol("s"), ctx.symbol("R"), ctx.symbol("C"));
let h = ctx.parse_circuit("R || (1/(s*C))").unwrap().fold_parallel();

let program = ctx
    .compile(&[h.clone(), h.diff(&r).simplify()], &[s], &[r, c])
    .unwrap();`,
  },
  {
    id: "python",
    label: "Python",
    filename: "optimize_buck.py",
    code: `import zym

# SPICE 网表直接生成可微 Shooting PSS 求解器，对接 SciPy 优化
plan = zym.ShootingPssPlan.from_spice(
    netlist_str,
    params=["l_val", "c_val", "r_on", "duty"],
)`,
  },
  {
    id: "wasm",
    label: "WebAssembly",
    filename: "bode_sweep.ts",
    code: `import init, { ZymContext } from "zym-wasm";

await init();
const ctx = new ZymContext();
const expr = ctx.parseCircuit("R || (1/(s*C))").foldParallel();
const program = ctx.compile([expr], ["s"], ["R", "C"]);`,
  },
];

/** Convert a `zym / reference` time ratio into a human-friendly speedup multiplier. */
export function speedupFromRatio(ratio: number): number {
  if (!Number.isFinite(ratio) || ratio <= 0) return 1;
  return 1 / ratio;
}

/**
 * Format a `zym / reference` ratio as a crisp label:
 *   ratio <= 1 -> "83.3×", "2.50×", "1.04×"
 *   ratio >  1 -> "慢 2.61×" or compact "0.38×".
 */
export function formatSpeedup(ratio: number, compact = false): string {
  if (!Number.isFinite(ratio) || ratio <= 0) return "—";
  const speedup = 1 / ratio;
  if (speedup >= 10) return `${speedup.toFixed(1)}×`;
  if (speedup >= 1) return `${speedup.toFixed(2)}×`;
  if (compact) return `${speedup.toFixed(2)}×`;
  return `慢 ${ratio.toFixed(2)}×`;
}

/**
 * Map a speedup >= 1 onto [0, 100]% using a base-10 logarithmic scale.
 */
export function logSpeedupPercent(ratio: number, maxSpeedup = 100): number {
  if (!Number.isFinite(ratio) || ratio <= 0 || maxSpeedup <= 1) return 0;
  const speedup = 1 / ratio;
  if (speedup <= 1) return 0;
  const clamped = Math.min(speedup, maxSpeedup);
  return (Math.log10(clamped) / Math.log10(maxSpeedup)) * 100;
}

/**
 * Map any `zym / reference` ratio onto a bidirectional [-100, +100]% scale
 * around `1×`: positive = Zym faster, negative = reference faster.
 */
export function bidirectionalLogPercent(ratio: number, maxFactor = 1000): number {
  if (!Number.isFinite(ratio) || ratio <= 0 || maxFactor <= 1) return 0;
  if (ratio === 1) return 0;
  const logMax = Math.log10(maxFactor);
  if (ratio < 1) {
    const speedup = Math.min(1 / ratio, maxFactor);
    return (Math.log10(speedup) / logMax) * 100;
  }
  const slowdown = Math.min(ratio, maxFactor);
  return -(Math.log10(slowdown) / logMax) * 100;
}
