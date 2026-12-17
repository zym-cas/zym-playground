/**
 * The single source of truth for names, overloads, parameter contracts, course
 * tags and Chinese documentation.
 *
 * The parser, analyzer, evaluator, completion popup, signature bar and helper
 * drawer all consume this module. Signatures use the v2.0 `ParamType` grammar;
 * `kind` is a presentation-friendly projection kept for the existing UI.
 */

import type { ParamType, ReturnType } from "./types.ts";
import type { ReplMode } from "./ast.ts";

export type RegistryNamespace = "command" | "function" | "constant";

export type EngineBinding = "repl" | "wasm" | "adapter" | "missing";

export type RegistryUsage = "call" | "statement" | "meta" | "constant" | "keyword";

export type ParamKind =
  | "expr"
  | "expr-list"
  | "symbol"
  | "symbol-list"
  | "matrix"
  | "integer"
  | "dps"
  | "order"
  | "point"
  | "direction"
  | "monomial-order"
  | "mode"
  | "ident"
  | "assumption"
  | "predicate"
  | "mapping"
  | "latex";

export interface RegistryParam {
  readonly name: string;
  readonly type: ParamType;
  readonly kind: ParamKind;
  readonly hint: string;
  readonly optional?: boolean;
  readonly variadic?: boolean;
  readonly defaultText?: string;
  readonly options?: readonly string[];
}

export interface RegistrySignature {
  readonly display: string;
  readonly params: readonly RegistryParam[];
  readonly returnType: ReturnType;
  readonly summary?: string;
}

export interface RegistryEntry {
  readonly name: string;
  readonly namespace: RegistryNamespace;
  readonly usage: RegistryUsage;
  readonly summary: string;
  readonly aliases: readonly string[];
  readonly courses: readonly CourseTag[];
  readonly popularity: number;
  readonly signatures: readonly RegistrySignature[];
  readonly binding: EngineBinding;
  readonly engineNote?: string;
  readonly limitations?: readonly string[];
  readonly releasedInMode?: ReplMode;
}

export type CourseTag =
  | "calculus"
  | "linear-algebra"
  | "equations"
  | "circuits"
  | "plotting";

export interface CourseTagDefinition {
  readonly id: CourseTag;
  readonly label: string;
  readonly shortLabel: string;
  readonly tone: "sky" | "mint" | "amber" | "orange" | "violet";
}

export const COURSE_TAGS: readonly CourseTagDefinition[] = [
  { id: "calculus", label: "高等数学", shortLabel: "高数", tone: "sky" },
  { id: "linear-algebra", label: "线性代数", shortLabel: "线代", tone: "mint" },
  { id: "equations", label: "方程与化简", shortLabel: "方程", tone: "amber" },
  { id: "circuits", label: "电路分析", shortLabel: "电路", tone: "orange" },
  { id: "plotting", label: "图像与可视化", shortLabel: "图像", tone: "violet" },
];

export const COURSE_TAG_IDS: readonly CourseTag[] = COURSE_TAGS.map((course) => course.id);

// ─────────────────────────────────────────────────────────────────────────────
// Small builders
// ─────────────────────────────────────────────────────────────────────────────

type ParamExtra = Omit<Partial<RegistryParam>, "name" | "type" | "kind" | "hint"> & {
  kind?: ParamKind;
};

function inferKind(type: ParamType): ParamKind {
  if (type === "Expr" || type === "ZeroExpr" || type === "Equation" || type === "Relation" || type === "Any") {
    return "expr";
  }
  if (type === "BindSymbol") return "symbol";
  if (type === "Matrix" || type === "IntMatrix") return "matrix";
  if (type === "Int" || type === "Nat" || type === "PosInt") return "integer";
  if (type === "String") return "latex";
  if (type === "DictExpr") return "mapping";
  if (typeof type === "object" && type.kind === "list") {
    return type.elem === "BindSymbol" ? "symbol-list" : "expr-list";
  }
  return "expr";
}

function p(name: string, type: ParamType, hint: string, extra: ParamExtra = {}): RegistryParam {
  return { name, type, hint, kind: extra.kind ?? inferKind(type), ...extra };
}

const EXPR = (name: string, hint = "代数表达式"): RegistryParam => p(name, "Expr", hint);
const ZERO = (name: string, hint = "等于零的表达式或等式"): RegistryParam =>
  p(name, "ZeroExpr", hint);
const SYM = (name: string, hint = "绑定变量（纯符号）"): RegistryParam =>
  p(name, "BindSymbol", hint);
const MAT = (name = "M", hint = "符号矩阵"): RegistryParam => p(name, "Matrix", hint);
const INTMAT = (name = "M", hint = "精确整数矩阵"): RegistryParam =>
  p(name, "IntMatrix", hint);
const NAT = (name: string, hint = "非负整数"): RegistryParam => p(name, "Nat", hint);
const STR = (name: string, hint = "字符串字面量"): RegistryParam => p(name, "String", hint);
const LIST = (name: string, elem: ParamType, hint: string): RegistryParam =>
  p(name, { kind: "list", elem }, hint);

function fn(
  name: string,
  summary: string,
  courses: readonly CourseTag[],
  popularity: number,
  signatures: readonly RegistrySignature[],
  extra: Partial<Omit<RegistryEntry, "name" | "summary" | "courses" | "popularity" | "signatures" | "namespace" | "usage" | "aliases">> & {
    aliases?: readonly string[];
  } = {},
): RegistryEntry {
  return {
    name,
    namespace: "function",
    usage: "call",
    summary,
    aliases: extra.aliases ?? [],
    courses,
    popularity,
    signatures,
    binding: extra.binding ?? "wasm",
    ...(extra.engineNote === undefined ? {} : { engineNote: extra.engineNote }),
    ...(extra.limitations === undefined ? {} : { limitations: extra.limitations }),
    ...(extra.releasedInMode === undefined ? {} : { releasedInMode: extra.releasedInMode }),
  };
}

function sig(
  display: string,
  returnType: ReturnType,
  params: readonly RegistryParam[],
  summary?: string,
): RegistrySignature {
  return { display, returnType, params, ...(summary === undefined ? {} : { summary }) };
}

const CALC: readonly CourseTag[] = ["calculus"];
const LIN: readonly CourseTag[] = ["linear-algebra"];
const EQ: readonly CourseTag[] = ["equations"];
const CIRC: readonly CourseTag[] = ["circuits"];
const PLOT: readonly CourseTag[] = ["plotting"];

// ─────────────────────────────────────────────────────────────────────────────
// Keywords and meta statements
// ─────────────────────────────────────────────────────────────────────────────

export const COMMANDS: readonly RegistryEntry[] = [
  {
    name: "reset",
    namespace: "command",
    usage: "meta",
    summary: "重置引擎会话：清空变量、假设与历史结果",
    aliases: [],
    courses: [],
    popularity: 40,
    signatures: [],
    binding: "repl",
  },
  {
    name: "clear",
    namespace: "command",
    usage: "meta",
    summary: "清空历史结果引用（保留变量与假设）",
    aliases: [],
    courses: [],
    popularity: 34,
    signatures: [],
    binding: "repl",
  },
  {
    name: "vars",
    namespace: "command",
    usage: "meta",
    summary: "查看当前变量与假设表",
    aliases: [],
    courses: [],
    popularity: 38,
    signatures: [],
    binding: "repl",
  },
  {
    name: "del",
    namespace: "command",
    usage: "meta",
    summary: "删除变量的绑定（保留假设）",
    aliases: [],
    courses: [],
    popularity: 36,
    signatures: [sig("del x, y", "unit", [p("x", "BindSymbol", "要删除的变量名", { kind: "ident", variadic: true })])],
    binding: "repl",
  },
  {
    name: "mode",
    namespace: "command",
    usage: "meta",
    summary: "切换数学 / 电路模式",
    aliases: [],
    courses: [],
    popularity: 50,
    signatures: [
      sig("mode math", "unit", [p("math", { kind: "enum", values: ["math", "circuit"] }, "目标模式", { kind: "mode" })], "math 下 i 为虚数单位；circuit 下 i 释放为电流符号，并启用 || 并联运算符"),
    ],
    binding: "repl",
  },
  {
    name: "help",
    namespace: "command",
    usage: "meta",
    summary: "打开语法速查",
    aliases: [],
    courses: [],
    popularity: 42,
    signatures: [sig("help", "unit", [p("topic", "String", "可选命令名", { optional: true, kind: "ident" })])],
    binding: "repl",
  },
  {
    name: "assume",
    namespace: "command",
    usage: "statement",
    summary: "声明符号假设",
    aliases: [],
    courses: [],
    popularity: 46,
    signatures: [
      sig("assume x > 0", "unit", [p("x", "BindSymbol", "被假设的符号", { kind: "assumption" })], "支持 >, >=, <, <=, != 与 x: real & positive 形式"),
    ],
    binding: "repl",
  },
  {
    name: "unassume",
    namespace: "command",
    usage: "statement",
    summary: "撤销符号假设",
    aliases: [],
    courses: [],
    popularity: 30,
    signatures: [sig("unassume x", "unit", [p("x", "BindSymbol", "符号名", { kind: "ident", variadic: true })])],
    binding: "repl",
  },
  {
    name: "true",
    namespace: "command",
    usage: "keyword",
    summary: "三值逻辑真",
    aliases: [],
    courses: [],
    popularity: 20,
    signatures: [],
    binding: "repl",
  },
  {
    name: "false",
    namespace: "command",
    usage: "keyword",
    summary: "三值逻辑假",
    aliases: [],
    courses: [],
    popularity: 20,
    signatures: [],
    binding: "repl",
  },
];

// ─────────────────────────────────────────────────────────────────────────────
// Functions
// ─────────────────────────────────────────────────────────────────────────────

export const FUNCTIONS: readonly RegistryEntry[] = [
  // 7.1 elementary functions / constructors
  ...(["sin", "cos", "tan", "cot", "sec", "csc"] as const).map((name, index) =>
    fn(
      name,
      ["正弦函数", "余弦函数", "正切函数", "余切函数", "正割函数", "余割函数"][index]!,
      CALC,
      94 - index * 8,
      [sig(`${name}(x)`, "expr", [EXPR("x", "弧度表达式")])],
    ),
  ),
  fn("asin", "反正弦函数", CALC, 58, [sig("asin(x)", "expr", [EXPR("x", "定义域内的表达式")])], {
    aliases: ["arcsin"],
  }),
  fn("atan", "反正切函数", CALC, 64, [sig("atan(x)", "expr", [EXPR("x", "任意实数表达式")])], {
    aliases: ["arctan"],
  }),
  ...(["sinh", "cosh", "tanh"] as const).map((name, index) =>
    fn(
      name,
      ["双曲正弦", "双曲余弦", "双曲正切"][index]!,
      CALC,
      58 - index * 4,
      [sig(`${name}(x)`, "expr", [EXPR("x", "实变量表达式")])],
    ),
  ),
  fn("exp", "指数函数", CALC, 86, [sig("exp(x)", "expr", [EXPR("x", "指数表达式")])]),
  fn("log", "自然对数", CALC, 88, [sig("log(x)", "expr", [EXPR("x", "对数自变量")])], {
    aliases: ["ln"],
  }),
  fn("sqrt", "平方根", CALC, 90, [sig("sqrt(x)", "expr", [EXPR("x", "被开方表达式")])]),
  fn("abs", "绝对值", CALC, 84, [sig("abs(x)", "expr", [EXPR("x", "任意表达式")])]),
  fn(
    "parallel",
    "并联结构（a || b = 1 / (1/a + 1/b)）",
    ["calculus", "circuits"],
    64,
    [
      sig("parallel(z, z2, ...)", "expr", [
        EXPR("z", "第一个阻抗表达式"),
        p("zs", "Expr", "至少一个额外阻抗", { variadic: true }),
      ]),
    ],
    { engineNote: "ctx.parallel([...])；自动展平嵌套并联。" },
  ),
  fn(
    "RootOf",
    "多项式根的结构化表示",
    EQ,
    42,
    [sig("RootOf(poly, var, index)", "expr", [ZERO("poly", "一元多项式"), SYM("var", "根变量"), NAT("index", "根的序号")])],
    { engineNote: "ZymExpr.rootOf(poly, var, index)。" },
  ),
  fn(
    "Matrix",
    "显式构造符号矩阵",
    LIN,
    54,
    [
      sig("Matrix([[a, b], [c, d]])", "matrix", [
        p("rows", { kind: "list", elem: { kind: "list", elem: "Expr" } }, "二维嵌套表达式列表", { kind: "matrix" }),
      ]),
    ],
    { binding: "adapter", engineNote: "new ZymMatrix(rows)；规则二维列表也会自动提升。" },
  ),
  fn("Eq", "显式构造一等方程对象", EQ, 44, [sig("Eq(lhs, rhs)", "equation", [EXPR("lhs"), EXPR("rhs")])], {
    binding: "adapter",
  }),

  // 7.2 simplification
  fn("simplify", "综合化简（方程两端 / 矩阵逐元素）", EQ, 96, [
    sig("simplify(e)", "expr", [p("e", { kind: "union", options: ["Expr", "Equation", "Matrix"] }, "表达式、方程或矩阵")]),
  ]),
  fn("simplify_fast", "零膨胀快速规范化简", EQ, 58, [
    sig("simplify_fast(e)", "expr", [p("e", { kind: "union", options: ["Expr", "Equation", "Matrix"] }, "表达式、方程或矩阵")]),
  ]),
  fn("expand", "展开乘积与幂", EQ, 82, [
    sig("expand(e)", "expr", [p("e", { kind: "union", options: ["Expr", "Equation", "Matrix"] }, "表达式、方程或矩阵")]),
  ]),
  fn("factor", "不可约因式分解", EQ, 86, [
    sig("factor(e)", "expr", [p("e", { kind: "union", options: ["Expr", "Equation"] }, "表达式或方程")]),
  ]),
  fn("factor_list", "返回 [unit, [[factor, mult], ...]]", EQ, 40, [
    sig("factor_list(e)", "list", [EXPR("e")]),
  ]),
  fn("cancel", "有理分式约分（带保护）", EQ, 72, [
    sig("cancel(e)", "expr", [p("e", { kind: "union", options: ["Expr", "Equation", "Matrix"] }, "表达式、方程或矩阵")]),
  ]),
  fn("cancel_exact", "无上限的精确有理约分", EQ, 42, [
    sig("cancel_exact(e)", "expr", [p("e", { kind: "union", options: ["Expr", "Equation", "Matrix"] }, "表达式、方程或矩阵")]),
  ]),
  fn("rat_normal", "幂等有理规范形", EQ, 55, [
    sig("rat_normal(e)", "expr", [p("e", { kind: "union", options: ["Expr", "Equation", "Matrix"] }, "表达式、方程或矩阵")]),
  ]),
  fn("together", "通分合并", EQ, 62, [
    sig("together(e)", "expr", [p("e", { kind: "union", options: ["Expr", "Equation"] }, "表达式或方程")]),
  ]),
  fn("apart", "部分分式分解", EQ, 52, [
    sig("apart(e, x)", "expr", [EXPR("e"), SYM("x", "分解变量")]),
  ]),
  fn("collect", "按 x 的幂次合并同类项", EQ, 56, [
    sig("collect(e, x)", "expr", [EXPR("e"), SYM("x", "整理变量")]),
  ]),
  fn("trigsimp", "三角化简", EQ, 66, [
    sig("trigsimp(e)", "expr", [p("e", { kind: "union", options: ["Expr", "Equation"] }, "表达式或方程")]),
  ]),
  fn("fu", "Fu 策略三角化简", EQ, 38, [
    sig("fu(e)", "expr", [p("e", { kind: "union", options: ["Expr", "Equation"] }, "表达式或方程")]),
  ]),
  fn("powsimp", "幂合并", EQ, 54, [sig("powsimp(e)", "expr", [EXPR("e")])]),
  fn("powdenest", "嵌套幂化简", EQ, 40, [sig("powdenest(e)", "expr", [EXPR("e")])]),
  fn("logcombine", "对数合并", EQ, 50, [sig("logcombine(e)", "expr", [EXPR("e")])]),
  fn("expand_log", "展开对数", EQ, 46, [sig("expand_log(e)", "expr", [EXPR("e")])]),
  fn("radsimp", "分母有理化", EQ, 48, [sig("radsimp(e)", "expr", [EXPR("e")])]),
  fn("sqrtdenest", "嵌套根式化简", EQ, 36, [sig("sqrtdenest(e)", "expr", [EXPR("e")])]),
  fn("nsimplify", "识别近似小数为精确有理数 / 常数", EQ, 44, [sig("nsimplify(e)", "expr", [EXPR("e")])]),
  fn("refine", "结合当前 assume 假设做严格化简", EQ, 60, [
    sig("refine(e)", "expr", [p("e", { kind: "union", options: ["Expr", "Equation"] }, "表达式或方程")]),
  ]),
  fn("simplify_with_assumptions", "结合当前 assume 假设化简", EQ, 56, [
    sig("simplify_with_assumptions(e)", "expr", [
      p("e", { kind: "union", options: ["Expr", "Equation", "Matrix"] }, "表达式、方程或矩阵"),
    ]),
  ]),
  fn("piecewise", "构造分段函数 Piecewise", ["calculus", "equations"], 52, [
    sig("piecewise([[e1, c1], [e2, true]])", "expr", [
      p("branches", { kind: "list", elem: "Any" }, "分支列表 [[表达式, 条件], ...]"),
    ]),
  ]),
  fn("count_ops", "统计表达式运算节点数量", EQ, 36, [
    sig("count_ops(e)", "expr", [EXPR("e")]),
  ]),

  // 7.3 calculus
  fn("diff", "符号求导（支持矩阵逐元素与高阶）", CALC, 92, [
    sig("diff(e, x, n=1)", "expr", [
      p("e", { kind: "union", options: ["Expr", "Matrix"] }, "表达式或矩阵"),
      SYM("x", "求导变量"),
      p("n", "PosInt", "求导阶数", { optional: true, defaultText: "1", kind: "integer" }),
    ]),
  ]),
  fn("integrate", "不定积分", CALC, 84, [
    sig("integrate(e, x)", "expr", [EXPR("e"), SYM("x", "积分变量")]),
  ]),
  fn("integrate", "定积分与广义积分", CALC, 80, [
    sig("integrate(e, x, lo, hi)", "expr", [EXPR("e"), SYM("x", "积分变量"), EXPR("lo", "下限"), EXPR("hi", "上限")]),
  ]),
  fn("limit", "Gruntz 符号极限", CALC, 74, [
    sig("limit(e, x, pt, dir=\"+-\")", "expr", [
      EXPR("e"),
      SYM("x", "趋近变量"),
      EXPR("pt", "趋近点"),
      p("dir", { kind: "enum", values: ["+-", "+", "-"] }, "方向", { optional: true, defaultText: "\"+-\"", kind: "direction" }),
    ]),
  ]),
  fn("series", "含 O(·) 余项的级数展开", CALC, 70, [
    sig("series(e, x, x0=0, order=6)", "expr", [
      EXPR("e"),
      SYM("x", "展开变量"),
      p("x0", "Expr", "展开点", { optional: true, defaultText: "0", kind: "point" }),
      p("order", "PosInt", "阶数", { optional: true, defaultText: "6", kind: "order" }),
    ]),
  ]),
  fn("series_terms", "展开至指定次数并去掉 O(·)", CALC, 42, [
    sig("series_terms(e, x, x0=0, deg=6)", "expr", [
      EXPR("e"),
      SYM("x", "展开变量"),
      p("x0", "Expr", "展开点", { optional: true, defaultText: "0", kind: "point" }),
      p("deg", "Nat", "次数", { optional: true, defaultText: "6", kind: "order" }),
    ]),
  ]),
  fn("sum", "多项式与 Gosper 符号求和", CALC, 68, [
    sig("sum(e, k, lo, hi)", "expr", [EXPR("e"), SYM("k", "求和指标"), EXPR("lo", "下限"), EXPR("hi", "上限")]),
  ], { aliases: ["summation"] }),

  // 7.4 solving
  fn("solve", "单变量方程或不等式求解", EQ, 94, [
    sig("solve(eq, x)", "list", [
      p("eq", { kind: "union", options: ["ZeroExpr", "Relation"] }, "方程、不等式或等于零的表达式", { kind: "expr" }),
      SYM("x", "求解变量"),
    ]),
  ]),
  fn("solve_inequality", "单变量不等式求解（返回区间 / 集合解）", EQ, 76, [
    sig("solve_inequality(rel, x)", "expr", [
      p("rel", "Relation", "不等式或方程"),
      SYM("x", "求解变量"),
    ]),
  ]),
  fn("solve", "多元方程组求解", EQ, 96, [
    sig("solve(eqs, vars)", "list", [
      LIST("eqs", "ZeroExpr", "方程列表；绑定方程会自动归约为 lhs - rhs"),
      LIST("vars", "BindSymbol", "未知数列表"),
    ]),
  ]),
  fn("solve_system", "多元线性 / 多项式方程组求解", EQ, 98, [
    sig("solve_system(eqs, vars)", "list", [
      LIST("eqs", "ZeroExpr", "方程列表；Equation 自动归约为 lhs - rhs"),
      LIST("vars", "BindSymbol", "未知数列表"),
    ]),
  ]),
  fn("solve_parametric", "含参方程组求解", EQ, 64, [
    sig("solve_parametric(eqs, vars)", "list", [LIST("eqs", "ZeroExpr", "方程列表"), LIST("vars", "BindSymbol", "未知数列表")]),
  ]),
  fn("roots", "返回 [[root, multiplicity], ...]", EQ, 56, [
    sig("roots(poly, x)", "list", [ZERO("poly", "一元多项式"), SYM("x", "根变量")]),
  ]),
  fn("poly_coeffs", "按降幂返回符号系数列表", EQ, 52, [
    sig("poly_coeffs(poly, x)", "list", [ZERO("poly", "一元多项式"), SYM("x", "多项式变量")]),
  ]),
  fn("groebner", "计算多项式理想的 Gröbner 基", EQ, 48, [
    sig("groebner(polys, vars, order=\"grevlex\")", "list", [
      LIST("polys", "ZeroExpr", "多项式列表"),
      LIST("vars", "BindSymbol", "未知数列表"),
      p("order", { kind: "enum", values: ["grevlex", "lex", "grlex"] }, "项序", {
        optional: true,
        defaultText: "\"grevlex\"",
        kind: "monomial-order",
      }),
    ]),
  ]),

  // 7.5 linear algebra / circuits / tools
  fn("det", "行列式", LIN, 84, [sig("det(M)", "expr", [MAT()])]),
  fn("inv", "逆矩阵", LIN, 88, [sig("inv(M)", "matrix", [MAT()])]),
  fn("rref", "行最简形", LIN, 72, [sig("rref(M)", "matrix", [MAT()])]),
  fn("rank", "矩阵秩（精确整数）", LIN, 66, [sig("rank(M)", "expr", [MAT()])], {
    engineNote: "ZymMatrix.rank()。",
  }),
  fn("transpose", "转置", LIN, 74, [sig("transpose(M)", "matrix", [MAT()])], {
    engineNote: "ZymMatrix.transpose()。",
  }),
  fn("nullspace", "零空间基向量列表", LIN, 46, [sig("nullspace(M)", "list", [MAT()])], {
    engineNote: "ZymMatrix.nullspace()。",
  }),
  fn("trace", "方阵的迹（对角线元素之和）", LIN, 68, [sig("trace(M)", "expr", [MAT()])], {
    engineNote: "ZymMatrix.trace()。",
  }),
  fn("row_join", "矩阵按行横向拼接 [A | B]", LIN, 46, [
    sig("row_join(A, B)", "matrix", [MAT("A", "左侧矩阵"), MAT("B", "右侧矩阵")]),
  ]),
  fn("col_join", "矩阵按列纵向拼接 [A; B]", LIN, 44, [
    sig("col_join(A, B)", "matrix", [MAT("A", "上方矩阵"), MAT("B", "下方矩阵")]),
  ]),
  fn("charpoly", "特征多项式", LIN, 62, [sig("charpoly(M, lam)", "expr", [MAT(), SYM("lam", "特征变量")])]),
  fn("hnf", "整矩阵 Hermite 标准形", LIN, 44, [sig("hnf(M)", "matrix", [INTMAT()])]),
  fn("snf", "整矩阵 Smith 标准形", LIN, 40, [sig("snf(M)", "matrix", [INTMAT()])]),
  fn("lll", "整矩阵 LLL 规约", LIN, 38, [sig("lll(M)", "matrix", [INTMAT()])]),
  fn("fold_parallel", "电路阻抗并联折叠", CIRC, 78, [
    sig("fold_parallel(e)", "expr", [p("e", { kind: "union", options: ["Expr", "Equation"] }, "表达式或方程")]),
  ]),
  fn("expand_parallel", "电路阻抗并联展开", CIRC, 80, [
    sig("expand_parallel(e)", "expr", [p("e", { kind: "union", options: ["Expr", "Equation"] }, "表达式或方程")]),
  ]),
  fn("subs", "单变量代数代换", EQ, 90, [
    sig("subs(target, x, val)", "expr", [
      p("target", { kind: "union", options: ["Expr", "Equation", "Matrix"] }, "代换目标"),
      EXPR("x"),
      EXPR("val"),
    ]),
  ]),
  fn("subs", "多变量同时代换（兼容 sol[0]）", EQ, 94, [
    sig("subs(target, map)", "expr", [
      p("target", { kind: "union", options: ["Expr", "Equation", "Matrix"] }, "代换目标"),
      p("map", "DictExpr", "映射字典，可直接使用 solve_system 返回的 sol[0]", { kind: "mapping" }),
    ]),
  ]),
  fn("xreplace", "DAG 精确结构替换", EQ, 48, [
    sig("xreplace(target, map)", "expr", [
      p("target", { kind: "union", options: ["Expr", "Equation", "Matrix"] }, "替换目标"),
      p("map", "DictExpr", "精确映射字典", { kind: "mapping" }),
    ]),
  ]),
  fn("N", "高精度数值求值", EQ, 60, [
    sig("N(target, dps=15)", "expr", [
      p("target", { kind: "union", options: ["Expr", "Equation", "Matrix", { kind: "list", elem: "Any" }, "DictExpr"] }, "任意结构"),
      p("dps", "PosInt", "有效位数", { optional: true, defaultText: "15", kind: "dps" }),
    ]),
  ], { aliases: ["evalf"] }),
  fn("ask", "三值假设查询（True / False / Unknown）", EQ, 50, [
    sig("ask(e, pred)", "bool", [
      EXPR("e"),
      p(
        "pred",
        {
          kind: "enum",
          values: [
            "real",
            "complex",
            "integer",
            "rational",
            "positive",
            "nonnegative",
            "negative",
            "nonpositive",
            "nonzero",
            "finite",
            "even",
            "odd",
            "zero",
          ],
        },
        "谓词",
        { kind: "predicate" },
      ),
    ]),
  ]),
  fn("from_latex", "解析 LaTeX 字符串（支持等式与不等式）", EQ, 40, [
    sig("from_latex(tex)", "expr", [STR("tex", "LaTeX 文本")]),
  ]),
  fn("latex", "返回值的标准 LaTeX 文本", EQ, 34, [sig("latex(val)", "string", [p("val", "Any", "任意值", { kind: "expr" })])]),
  fn("lhs", "提取方程 / 不等式左端", EQ, 58, [
    sig("lhs(rel)", "expr", [p("rel", "Relation", "方程或不等式", { kind: "expr" })]),
  ], { aliases: [] }),
  fn("rhs", "提取方程 / 不等式右端", EQ, 58, [
    sig("rhs(rel)", "expr", [p("rel", "Relation", "方程或不等式", { kind: "expr" })]),
  ], { aliases: [] }),

  // 7.6 interactive plots (Zym JIT fast channel)
  fn(
    "plot",
    "交互式二维曲线：自动提取自由参数为实时滑块",
    PLOT,
    76,
    [
      sig(
        "plot(target, x, xmin=-10, xmax=10, params={})",
        "plot",
        [
          p(
            "target",
            { kind: "union", options: ["Expr", { kind: "list", elem: "Expr", allowSingleton: true }] },
            "一个或多个以 x 为自变量的表达式",
            { kind: "expr" },
          ),
          SYM("x", "自变量（纯符号）"),
          p("xmin", "Expr", "左端点（可写 -2*pi 等表达式）", {
            optional: true,
            defaultText: "-10",
            kind: "point",
          }),
          p("xmax", "Expr", "右端点", {
            optional: true,
            defaultText: "10",
            kind: "point",
          }),
          p("params", "DictExpr", "自由参数初值，如 {a: 1, w: 3}", {
            optional: true,
            kind: "mapping",
          }),
        ],
      ),
    ],
    {
      binding: "adapter",
      engineNote: "Zym 多输出融合编译（compile + createRealSession），拖滑块/缩放只走 samplePlot 重采样。",
      limitations: [
        "含未闭式积分、RootOf 或用户自定义函数的表达式无法编译为 JIT 内核（E503），请先化简或改写为闭式表达式。",
      ],
    },
  ),
  fn(
    "bode",
    "电路频响 Bode 图：幅频（dB）与相频（°）双图联动",
    ["circuits", "plotting"],
    72,
    [
      sig(
        "bode(target, s, fmin=10, fmax=1e6, params={})",
        "plot",
        [
          p(
            "target",
            { kind: "union", options: ["Expr", { kind: "list", elem: "Expr", allowSingleton: true }] },
            "以复频变量 s 表示的传递函数 / 阻抗",
            { kind: "expr" },
          ),
          SYM("s", "复频变量（纯符号）"),
          p("fmin", "Expr", "起始频率 (Hz)", {
            optional: true,
            defaultText: "10",
            kind: "point",
          }),
          p("fmax", "Expr", "终止频率 (Hz)", {
            optional: true,
            defaultText: "1e6",
            kind: "point",
          }),
          p("params", "DictExpr", "器件参数初值，如 {R: 1000, C: 1e-6}", {
            optional: true,
            kind: "mapping",
          }),
        ],
      ),
    ],
    {
      binding: "adapter",
      engineNote: "对数等比采样 f∈[fmin,fmax]，代入 s=j·2πf 复数求值；器件参数默认对数滑块。",
      limitations: [
        "复数通道不支持微 JIT 时自动回退为 Zym 解释器 sweep；数值仍然零重编。",
      ],
    },
  ),
  fn(
    "plot3d",
    "交互式 3D 曲面：64×64 Zym JIT 网格 + 实时参数滑块",
    PLOT,
    70,
    [
      sig(
        "plot3d(f, x, y, params={})",
        "plot",
        [
          EXPR("f", "以 x、y 为自变量的曲面高度表达式"),
          SYM("x", "第一个自变量（默认 [-5, 5]）"),
          SYM("y", "第二个自变量（默认 [-5, 5]）"),
          p("params", "DictExpr", "自由参数初值，如 {t: 0}", {
            optional: true,
            kind: "mapping",
          }),
        ],
      ),
      sig(
        "plot3d(f, x, xmin, xmax, y, ymin, ymax, params={})",
        "plot",
        [
          EXPR("f", "以 x、y 为自变量的曲面高度表达式"),
          SYM("x", "第一个自变量"),
          EXPR("xmin", "x 左端点"),
          EXPR("xmax", "x 右端点"),
          SYM("y", "第二个自变量"),
          EXPR("ymin", "y 下端点"),
          EXPR("ymax", "y 上端点"),
          p("params", "DictExpr", "自由参数初值", {
            optional: true,
            kind: "mapping",
          }),
        ],
      ),
    ],
    {
      binding: "adapter",
      engineNote: "vars=[x,y] 的 4096 点 SoA 网格一次性 JIT 求值，滑块只重采样不重编译。",
      limitations: [
        "3D 曲面使用 WebGL；浏览器禁用 WebGL 时会显示加载/渲染错误提示。",
        "含未闭式积分、RootOf 或用户函数的表达式无法编译为 JIT 内核（E503）。",
      ],
    },
  ),
  fn(
    "polar",
    "极坐标曲线 r(θ)：支持多条曲线叠加与负半径转换",
    PLOT,
    66,
    [
      sig(
        "polar(target, theta, tmin=0, tmax=2*pi, params={})",
        "plot",
        [
          p(
            "target",
            { kind: "union", options: ["Expr", { kind: "list", elem: "Expr", allowSingleton: true }] },
            "一个或多个半径表达式 r(θ)",
            { kind: "expr" },
          ),
          SYM("theta", "极角变量（弧度）"),
          p("tmin", "Expr", "起始角", {
            optional: true,
            defaultText: "0",
            kind: "point",
          }),
          p("tmax", "Expr", "终止角", {
            optional: true,
            defaultText: "2*pi",
            kind: "point",
          }),
          p("params", "DictExpr", "自由参数初值，如 {a: 1}", {
            optional: true,
            kind: "mapping",
          }),
        ],
      ),
    ],
    {
      binding: "adapter",
      engineNote: "vars=[theta] 的 720 点多输出融合编译；r<0 在渲染层转为 |r|、θ+π。",
    },
  ),
  fn(
    "contour",
    "交互式等高线 / 热力图：64×64 Zym JIT 网格",
    PLOT,
    62,
    [
      sig(
        "contour(f, x, y, params={})",
        "plot",
        [
          EXPR("f", "以 x、y 为自变量的标量场表达式"),
          SYM("x", "第一个自变量（默认 [-5, 5]）"),
          SYM("y", "第二个自变量（默认 [-5, 5]）"),
          p("params", "DictExpr", "自由参数初值", {
            optional: true,
            kind: "mapping",
          }),
        ],
      ),
      sig(
        "contour(f, x, xmin, xmax, y, ymin, ymax, params={})",
        "plot",
        [
          EXPR("f", "以 x、y 为自变量的标量场表达式"),
          SYM("x", "第一个自变量"),
          EXPR("xmin", "x 左端点"),
          EXPR("xmax", "x 右端点"),
          SYM("y", "第二个自变量"),
          EXPR("ymin", "y 下端点"),
          EXPR("ymax", "y 上端点"),
          p("params", "DictExpr", "自由参数初值", {
            optional: true,
            kind: "mapping",
          }),
        ],
      ),
    ],
    {
      binding: "adapter",
      engineNote: "与 plot3d 共用 64×64 SoA 网格 JIT；NaN 点自动断开。",
      limitations: ["含未闭式积分、RootOf 或用户函数的表达式无法编译为 JIT 内核（E503）。"],
    },
  ),
];

// ─────────────────────────────────────────────────────────────────────────────
// Constants
// ─────────────────────────────────────────────────────────────────────────────

function constant(
  name: string,
  summary: string,
  popularity: number,
  courses: readonly CourseTag[],
  aliases: readonly string[] = [],
  releasedInMode?: ReplMode,
): RegistryEntry {
  return {
    name,
    namespace: "constant",
    usage: "constant",
    summary,
    aliases,
    courses,
    popularity,
    signatures: [],
    binding: "wasm",
    ...(releasedInMode === undefined ? {} : { releasedInMode }),
  };
}

export const CONSTANTS: readonly RegistryEntry[] = [
  constant("pi", "圆周率 π", 95, CALC),
  constant("e", "自然常数 e", 90, CALC, ["E"]),
  constant("i", "虚数单位（电路模式下为电流符号）", 88, ["calculus", "circuits"], ["I"], "circuit"),
  constant("oo", "正无穷 +∞", 76, CALC, ["inf", "infinity"]),
  constant("neginfinity", "负无穷 -∞", 40, CALC),
  constant("zoo", "复无穷（complex infinity）", 34, CALC),
  constant("nan", "非数 NaN", 30, CALC),
  constant("EulerGamma", "欧拉–马歇罗尼常数 γ", 30, CALC, ["eulergamma"]),
  constant("Catalan", "卡塔兰常数 G", 24, CALC, ["catalan"]),
  constant("GoldenRatio", "黄金比例 φ", 26, CALC, ["goldenratio"]),
];

/**
 * Merge overload declarations that share a canonical name (`solve`,
 * `integrate`, `subs`) into one entry so the analyzer, signature bar and
 * adapter all see the complete overload set.
 */
function mergeOverloads(entries: readonly RegistryEntry[]): RegistryEntry[] {
  const merged = new Map<string, RegistryEntry>();
  for (const entry of entries) {
    const existing = merged.get(entry.name);
    if (existing === undefined) {
      merged.set(entry.name, entry);
      continue;
    }
    const limitations = [
      ...(existing.limitations ?? []),
      ...(entry.limitations ?? []),
    ].filter((value, index, values) => values.indexOf(value) === index);
    merged.set(entry.name, {
      ...existing,
      signatures: [...existing.signatures, ...entry.signatures],
      aliases: [...new Set([...existing.aliases, ...entry.aliases])],
      courses: [...new Set([...existing.courses, ...entry.courses])],
      popularity: Math.max(existing.popularity, entry.popularity),
      ...(limitations.length === 0 ? {} : { limitations }),
      ...(existing.engineNote === undefined && entry.engineNote !== undefined
        ? { engineNote: entry.engineNote }
        : {}),
    });
  }
  return [...merged.values()];
}

export const REGISTRY: readonly RegistryEntry[] = mergeOverloads([
  ...COMMANDS,
  ...FUNCTIONS,
  ...CONSTANTS,
]);

/** Spec terminology alias: the single builtin registry. */
export const BUILTIN_REGISTRY: readonly RegistryEntry[] = REGISTRY;
export type BuiltinRegistryEntry = RegistryEntry;

export const REGISTRY_BY_NAMESPACE: Readonly<Record<RegistryNamespace, readonly RegistryEntry[]>> = {
  command: REGISTRY.filter((entry) => entry.namespace === "command"),
  function: REGISTRY.filter((entry) => entry.namespace === "function"),
  constant: REGISTRY.filter((entry) => entry.namespace === "constant"),
};

export const CANONICAL_INDEX: ReadonlyMap<string, RegistryEntry> = new Map(
  REGISTRY.map((entry) => [entry.name, entry] as const),
);

export const ALIAS_INDEX: ReadonlyMap<string, RegistryEntry> = new Map(
  REGISTRY.flatMap((entry) => entry.aliases.map((alias) => [alias, entry] as const)),
);

export const REGISTRY_INDEX: ReadonlyMap<string, RegistryEntry> = new Map([
  ...CANONICAL_INDEX,
  ...ALIAS_INDEX,
]);

export const RESERVED_NAMES: readonly string[] = REGISTRY.flatMap((entry) => [
  entry.name,
  ...entry.aliases,
]);

/**
 * Keyword namespace from §1.2. `true` / `false` live in the registry; the
 * remaining statement words are listed here so the parser and analyzer share
 * one set.
 */
export const KEYWORDS: ReadonlySet<string> = new Set([
  "assume",
  "unassume",
  "del",
  "reset",
  "clear",
  "vars",
  "mode",
  "help",
  "true",
  "false",
]);

export const RESERVED_SET: ReadonlySet<string> = new Set([
  ...RESERVED_NAMES,
  ...KEYWORDS,
  // Read-only history names.
  "_",
]);

export const HISTORY_NAMES: ReadonlySet<string> = new Set(["_"]);

export const META_COMMAND_NAMES: readonly string[] = COMMANDS.filter(
  (entry) => entry.usage === "meta",
).map((entry) => entry.name);

/** Canonical entry for a name (aliases resolved), if it is a builtin. */
export function lookupBuiltin(name: string): RegistryEntry | undefined {
  return REGISTRY_INDEX.get(name);
}

/** Canonical spelling for an alias. */
export function canonicalName(name: string): string {
  return REGISTRY_INDEX.get(name)?.name ?? name;
}

/** True when the identifier is a builtin function (callable). */
export function isBuiltinFunction(name: string): boolean {
  return REGISTRY_INDEX.get(name)?.namespace === "function";
}

/** True when the name cannot be assigned to. */
export function isReservedName(name: string, mode: ReplMode): boolean {
  const entry = REGISTRY_INDEX.get(name);
  // Only the canonical lowercase `i` is released in circuit mode; `I` remains
  // the imaginary unit (§1.2).
  if (entry?.releasedInMode === mode && name === entry.name) return false;
  if (name === "true" || name === "false") return true;
  if (name === "_" || /^_[1-9][0-9]*$/.test(name)) return true;
  return entry !== undefined;
}
