/**
 * Real `zym-wasm` implementation of the evaluator's `ZymEnginePort`.
 *
 * Audit notes (vendor/zym-wasm/zym_wasm.d.ts, built from
 * ../zym/crates/zym-wasm):
 *   - `ZymContext` exposes symbol/integer/rational/parse/parseLatex/parallel,
 *     `solveParametric`, `groebner` (module-level), `assumePositive/Real`,
 *     `clearAssumptions`.
 *   - `ZymExpr` exposes add/sub/mul/div/pow/neg and every simplifier / calculus
 *     / solve primitive used below; all methods take `&self` or `&ZymExpr`,
 *     so arguments are borrowed, never consumed.
 *   - `ZymMatrix` exposes det/inv/rref/charpoly/tolist/get; transpose, rank and
 *     nullspace are derived from those primitives.
 *   - `ZymIntMatrix` exposes hnf/snf/lll; entries are validated as exact
 *     integers by coercion before construction.
 *   - The Wasm build has no structured constructor for `sin(x)` etc., so a
 *     fixed internal template (`sin(__zym_arg)`) is parsed once per function
 *     and the placeholder is replaced with `xreplace` — never with user text.
 *
 * Ownership: every ZymExpr/ZymMatrix stored in a ZymValue is immutable and is
 * never `.free()`ed while it can still be referenced by the environment,
 * history or a closure. wasm-bindgen registers FinalizationRegistry cleanup;
 * explicit frees are only performed for short-lived cache objects that are
 * provably dropped here (`rebuild`).
 */

import type {
  Coerced,
  MatrixValue,
  ParamType,
  ZymEnginePort,
  ZymValue,
} from "../lang/types.ts";
import type { ReplMode } from "../lang/ast.ts";
import type { Span } from "../lang/span.ts";
import { DiagnosticError, fail } from "../lang/span.ts";
import { coerceArg, coerceExpr, coerceSignature, signatureArity } from "../lang/coercion.ts";
import { canonicalName, lookupBuiltin } from "../lang/registry.ts";
import { formatValue } from "../lang/format.ts";
import type { ZymContext, ZymExpr, ZymFactor, ZymMatrix } from "zym-wasm";

type ZymNamespace = typeof import("zym-wasm");

const UNARY_METHODS: Readonly<Record<string, (expr: ZymExpr) => ZymExpr>> = {
  simplify: (expr) => expr.simplify(),
  simplify_fast: (expr) => expr.simplifyFast(),
  expand: (expr) => expr.expand(),
  factor: (expr) => expr.factor(),
  cancel: (expr) => expr.cancel(),
  cancel_exact: (expr) => expr.cancelExact(),
  rat_normal: (expr) => expr.ratNormal(),
  together: (expr) => expr.together(),
  trigsimp: (expr) => expr.trigsimp(),
  fu: (expr) => expr.fu(),
  powsimp: (expr) => expr.powsimp(),
  powdenest: (expr) => expr.powdenest(),
  logcombine: (expr) => expr.logcombine(),
  expand_log: (expr) => expr.expandLog(),
  radsimp: (expr) => expr.radsimp(),
  sqrtdenest: (expr) => expr.sqrtdenest(),
  nsimplify: (expr) => expr.nsimplify(),
  refine: (expr) => expr.refine(),
  fold_parallel: (expr) => expr.foldParallel(),
  expand_parallel: (expr) => expr.expandParallel(),
};

const FUNCTION_KIND: Readonly<Record<string, string>> = {
  sin: "sin",
  cos: "cos",
  tan: "tan",
  cot: "cot",
  sec: "sec",
  csc: "csc",
  asin: "asin",
  atan: "atan",
  sinh: "sinh",
  cosh: "cosh",
  tanh: "tanh",
  exp: "exp",
  log: "log",
  sqrt: "sqrt",
  abs: "abs",
};

/** Exact decimal/scientific literal → (numerator, denominator) strings. */
function decimalParts(text: string): { numerator: string; denominator: string; exponent: number } {
  const match = /^([0-9]+)(?:\.([0-9]+))?(?:[eE]([+-]?[0-9]+))?$/.exec(text);
  if (match === null) {
    throw new Error(`invalid numeric literal: ${text}`);
  }
  const integer = match[1]!;
  const fraction = match[2] ?? "";
  const exponent = match[3] === undefined ? 0 : Number(match[3]);
  let digits = `${integer}${fraction}`.replace(/^0+(?=\d)/, "");
  if (digits === "") digits = "0";
  const scale = exponent - fraction.length;
  return {
    numerator: digits,
    denominator: "1",
    exponent: scale,
  };
}

function pow10(exponent: number): bigint {
  let value = 1n;
  for (let index = 0; index < exponent; index += 1) value *= 10n;
  return value;
}

function isDiagnosticError(error: unknown): error is DiagnosticError {
  return error instanceof DiagnosticError;
}

/** Thrown inside a port call; converted into a structured engine diagnostic. */
function engineFailure(operation: string, span: Span, error: unknown): never {
  if (isDiagnosticError(error)) throw error;
  const detail = error instanceof Error ? error.message : String(error);
  fail(
    "engine",
    "E503",
    span,
    `${operation} 被底层计算引擎拒绝`,
    detail,
  );
}

export class ZymAdapter implements ZymEnginePort {
  private readonly zym: ZymNamespace;
  private ctx: ZymContext;
  private currentMode: ReplMode;
  private readonly assumptionMap = new Map<string, Set<string>>();
  private readonly functionTemplates = new Map<string, { template: ZymExpr; placeholder: ZymExpr }>();

  constructor(zym: ZymNamespace, mode: ReplMode = "math") {
    this.zym = zym;
    this.currentMode = mode;
    this.ctx = new zym.ZymContext();
  }

  get mode(): ReplMode {
    return this.currentMode;
  }

  setMode(mode: ReplMode): void {
    this.currentMode = mode;
  }

  // ── leaves / constructors ───────────────────────────────────────────────

  symbol(name: string): ZymExpr {
    return this.ctx.symbol(name);
  }

  integer(value: number | bigint | string): ZymExpr {
    return this.ctx.integer(value);
  }

  fromDecimal(text: string): ZymExpr {
    const parts = decimalParts(text);
    const digits = BigInt(parts.numerator);
    if (parts.exponent >= 0) {
      return this.ctx.integer((digits * pow10(parts.exponent)).toString());
    }
    return this.ctx.rational(parts.numerator, pow10(-parts.exponent).toString());
  }

  constant(name: string): ZymExpr {
    // Build every constant in *this* ZymContext. The module-level `zym.pi()` /
    // `zym.e()` helpers create nodes in the process-wide default context, and
    // mixing contexts breaks every subsequent binary operation.
    const canonical = canonicalName(name);
    // Fixed literals only: no user text ever reaches parse() here.
    const FIXED_LITERALS: Readonly<Record<string, string>> = {
      pi: "pi",
      e: "e",
      i: "i",
      oo: "oo",
      neginfinity: "neginfinity",
      zoo: "zoo",
      nan: "nan",
      EulerGamma: "eulergamma",
      Catalan: "catalan",
      GoldenRatio: "goldenratio",
    };
    const literal = FIXED_LITERALS[canonical];
    if (literal === undefined) return this.ctx.symbol(canonical);
    return this.ctx.parse(literal);
  }

  add(a: ZymExpr, b: ZymExpr): ZymExpr {
    return a.add(b);
  }

  sub(a: ZymExpr, b: ZymExpr): ZymExpr {
    return a.sub(b);
  }

  mul(a: ZymExpr, b: ZymExpr): ZymExpr {
    return a.mul(b);
  }

  div(a: ZymExpr, b: ZymExpr): ZymExpr {
    return a.div(b);
  }

  pow(a: ZymExpr, b: ZymExpr): ZymExpr {
    return a.pow(b);
  }

  neg(a: ZymExpr): ZymExpr {
    return a.neg();
  }

  simplify(expr: ZymExpr): ZymExpr {
    return expr.simplify();
  }

  parallel(exprs: readonly ZymExpr[]): ZymExpr {
    return this.ctx.parallel([...exprs]);
  }

  unaryFunction(name: string, arg: ZymExpr): ZymExpr {
    const canonical = canonicalName(name);
    const engineName = FUNCTION_KIND[canonical];
    if (engineName === undefined) {
      fail("engine", "E503", { start: 0, end: 0 }, `函数 ${name} 尚未在 Wasm 适配层实现`);
    }
    let cached = this.functionTemplates.get(canonical);
    if (cached === undefined) {
      const placeholderName = "__zym_arg";
      const placeholder = this.ctx.symbol(placeholderName);
      const template = this.ctx.parse(`${engineName}(${placeholderName})`);
      cached = { template, placeholder };
      this.functionTemplates.set(canonical, cached);
    }
    // xreplace is non-destructive: the cached template remains valid.
    return cached.template.xreplace(cached.placeholder, arg);
  }

  // ── matrices ────────────────────────────────────────────────────────────

  matrixFromRows(rows: readonly (readonly ZymExpr[])[]): ZymMatrix {
    return new this.zym.ZymMatrix(rows.map((row) => [...row]));
  }

  matrixRows(mat: ZymMatrix): ZymExpr[][] {
    const raw = mat.tolist() as unknown as ZymExpr[][];
    return raw.map((row) => [...row]);
  }

  matrixGet(mat: ZymMatrix, row: number, col: number): ZymExpr {
    return mat.get(row, col);
  }

  matrixInverse(mat: ZymMatrix): ZymMatrix {
    return mat.inv();
  }

  matrixTranspose(mat: ZymMatrix): ZymMatrix {
    const rows = this.matrixRows(mat);
    const transposed: ZymExpr[][] = [];
    for (let col = 0; col < mat.cols; col += 1) {
      const line: ZymExpr[] = [];
      for (let row = 0; row < mat.rows; row += 1) line.push(rows[row]![col]!);
      transposed.push(line);
    }
    return this.matrixFromRows(transposed);
  }

  matrixDet(mat: ZymMatrix): ZymExpr {
    return mat.det();
  }

  matrixRref(mat: ZymMatrix): { mat: ZymMatrix; pivots: number[] } {
    const pair = mat.rref() as unknown as [ZymMatrix, number[]];
    return { mat: pair[0], pivots: [...pair[1]] };
  }

  matrixCharPoly(mat: ZymMatrix, variable: ZymExpr): ZymExpr {
    return mat.charpoly(variable);
  }

  // ── introspection / rendering ───────────────────────────────────────────

  exprLatex(expr: ZymExpr): string {
    return expr.toLatex();
  }

  exprInfix(expr: ZymExpr, mode: ReplMode): string {
    return expr.toInfix(mode === "circuit");
  }

  exprEquals(a: ZymExpr, b: ZymExpr): boolean {
    return a.equals(b);
  }

  exprIsZero(expr: ZymExpr): boolean {
    return expr.isZeroSymbolic();
  }

  exprAsRational(expr: ZymExpr): [string, string] | null {
    const value = expr.asRational();
    if (value === undefined || value.length !== 2) return null;
    return [value[0]!, value[1]!];
  }

  // ── assumptions ─────────────────────────────────────────────────────────

  assume(name: string, predicate: string): boolean {
    const current = this.assumptionMap.get(name) ?? new Set<string>();
    const opposite = OPPOSITES[predicate];
    if (opposite !== undefined && current.has(opposite)) {
      fail(
        "domain",
        "E405",
        { start: 0, end: 0 },
        `假设矛盾：${name} 已经声明为 ${opposite}，不能再声明为 ${predicate}`,
        "请先执行 unassume 撤销旧假设。",
      );
    }
    current.add(predicate);
    this.assumptionMap.set(name, current);

    if (predicate === "positive") {
      try {
        this.ctx.assumePositive(name);
      } catch {
        return false;
      }
      return true;
    }
    if (predicate === "real") {
      try {
        this.ctx.assumeReal(name);
      } catch {
        return false;
      }
      return true;
    }
    return false;
  }

  unassume(name: string): readonly string[] {
    const current = this.assumptionMap.get(name);
    if (current === undefined) return [];
    const removed = [...current];
    this.assumptionMap.delete(name);
    // wasm only supports context-wide clearing; already-interned symbols keep
    // their immutable attributes. The session-level store is authoritative for
    // `ask`, while `clearAssumptions` removes the request stack for new work.
    try {
      this.ctx.clearAssumptions();
      for (const [symbol, predicates] of this.assumptionMap) {
        for (const predicate of predicates) {
          if (predicate === "positive") this.ctx.assumePositive(symbol);
          else if (predicate === "real") this.ctx.assumeReal(symbol);
        }
      }
    } catch {
      // Keep the JS-level removal; engine-side immutability is reported by the
      // command result rather than crashing the session.
    }
    return removed;
  }

  ask(expr: ZymExpr, predicate: string): boolean | null {
    // Exact rational values can be decided without the engine.
    const rational = this.exprAsRational(expr);
    if (rational !== null) {
      const numerator = BigInt(rational[0]);
      const denominator = BigInt(rational[1]);
      const isInteger = denominator === 1n;
      switch (predicate) {
        case "real":
        case "complex":
        case "rational":
        case "finite":
          return true;
        case "integer":
          return isInteger;
        case "positive":
          return numerator > 0n;
        case "negative":
          return numerator < 0n;
        case "nonnegative":
          return numerator >= 0n;
        case "nonpositive":
          return numerator <= 0n;
        case "nonzero":
          return numerator !== 0n;
        case "even":
          return isInteger && numerator % 2n === 0n;
        case "odd":
          return isInteger && (numerator < 0n ? -numerator : numerator) % 2n === 1n;
        default:
          return null;
      }
    }

    const name = this.symbolNameOf(expr);
    if (name === null) return null;
    const facts = this.assumptionMap.get(name);
    if (facts === undefined) return null;
    if (facts.has(predicate)) return true;
    if (IMPLIED[predicate]?.some((implied) => facts.has(implied)) === true) return true;
    const opposite = OPPOSITES[predicate];
    if (opposite !== undefined && facts.has(opposite)) return false;
    return null;
  }

  assumptionsFor(name: string): readonly string[] {
    return [...(this.assumptionMap.get(name) ?? [])];
  }

  assumptionNames(): readonly string[] {
    return [...this.assumptionMap.keys()];
  }

  private symbolNameOf(expr: ZymExpr): string | null {
    const symbols = expr.freeSymbols();
    if (symbols.length !== 1) return null;
    const text = symbols[0]!.toString();
    return text === expr.toString() ? text : null;
  }

  // ── lifecycle ───────────────────────────────────────────────────────────

  rebuild(): void {
    for (const cached of this.functionTemplates.values()) {
      // These are private cache objects not referenced by any ZymValue.
      cached.placeholder.free();
      cached.template.free();
    }
    this.functionTemplates.clear();
    this.assumptionMap.clear();
    try {
      this.ctx.free();
    } catch {
      // Context may already be gone at shutdown.
    }
    this.ctx = new this.zym.ZymContext();
  }

  // ── builtin dispatch ────────────────────────────────────────────────────

  callBuiltin(name: string, args: readonly ZymValue[], spans: readonly Span[]): ZymValue {
    const canonical = canonicalName(name);
    const span = spans[0] ?? { start: 0, end: 0 };
    try {
      return this.dispatch(canonical, args, spans, span);
    } catch (error) {
      if (isDiagnosticError(error)) throw error;
      engineFailure(canonical, span, error);
    }
  }

  private dispatch(
    name: string,
    args: readonly ZymValue[],
    spans: readonly Span[],
    span: Span,
  ): ZymValue {
    // Unary simplification family.
    const unaryMethod = UNARY_METHODS[name];
    if (unaryMethod !== undefined) {
      return this.mapValue(a => unaryMethod(a), args[0]!, span, name);
    }

    if (FUNCTION_KIND[name] !== undefined) {
      const expr = coerceExpr(args[0]!, this, spans[0] ?? span);
      return { kind: "expr", expr: this.unaryFunction(name, expr.expr) };
    }

    switch (name) {
      case "parallel": {
        if (args.length < 2) {
          fail("static", "E203", span, `parallel 期望至少 2 个参数，但收到 ${args.length} 个`);
        }
        const exprs = args.map((arg, index) =>
          coerceExpr(arg, this, spans[index] ?? span, index).expr,
        );
        return { kind: "expr", expr: this.parallel(exprs) };
      }
      case "RootOf": {
        const poly = coerceSignatureByIndex(name, args, spans, this, 0);
        const variable = coerceSignatureByIndex(name, args, spans, this, 1);
        const index = coerceSignatureByIndex(name, args, spans, this, 2);
        return {
          kind: "expr",
          expr: this.zym.ZymExpr.rootOf(
            asExpr(poly),
            asExpr(variable),
            Number(asInt(index)),
          ),
        };
      }
      case "Matrix": {
        const matrix = coerceArg(args[0]!, "Matrix", this, spans[0] ?? span, 0);
        if (matrix.tag !== "matrix") fail("type", "E301", span, "Matrix 期望二维列表");
        return matrix.value;
      }
      case "Eq": {
        const lhs = coerceExpr(args[0]!, this, spans[0] ?? span, 0);
        const rhs = coerceExpr(args[1]!, this, spans[1] ?? span, 1);
        return { kind: "equation", lhs: lhs.expr, rhs: rhs.expr };
      }
      case "factor_list":
        return this.factorList(args, spans, span);
      case "apart":
      case "collect": {
        const target = coerceExpr(args[0]!, this, spans[0] ?? span, 0);
        const variable = coerceSignatureByIndex(name, args, spans, this, 1);
        const expr =
          name === "apart"
            ? target.expr.apart(asExpr(variable))
            : target.expr.collect(asExpr(variable));
        return { kind: "expr", expr };
      }
      case "diff":
        return this.diff(args, spans, span);
      case "integrate":
        return this.integrate(args, spans, span);
      case "limit":
        return this.limit(args, spans, span);
      case "series":
      case "series_terms":
        return this.series(name, args, spans, span);
      case "sum":
        return this.sum(args, spans, span);
      case "solve":
        return this.solve(args, spans, span);
      case "solve_system":
        return this.solveSystem(args, spans, span);
      case "solve_parametric":
        return this.solveParametric(args, spans, span);
      case "roots":
        return this.roots(args, spans, span);
      case "poly_coeffs": {
        const expr = coerceExpr(args[0]!, this, spans[0] ?? span, 0);
        const variable = coerceSignatureByIndex(name, args, spans, this, 1);
        const coeffs = expr.expr.polyCoeffs(asExpr(variable));
        return listOf(coeffs.map((expr) => ({ kind: "expr", expr })));
      }
      case "groebner":
        return this.groebner(args, spans, span);
      case "det": {
        const matrix = this.matrixArg(args[0]!, spans[0] ?? span);
        this.requireSquare(matrix, spans[0] ?? span, "det");
        return { kind: "expr", expr: matrix.mat.det() };
      }
      case "inv": {
        const matrix = this.matrixArg(args[0]!, spans[0] ?? span);
        this.requireSquare(matrix, spans[0] ?? span, "inv");
        try {
          const mat = matrix.mat.inv();
          return { kind: "matrix", mat, rows: mat.rows, cols: mat.cols };
        } catch (error) {
          fail(
            "engine",
            "E501",
            spans[0] ?? span,
            "矩阵不可逆（行列式为 0）",
            error instanceof Error ? error.message : undefined,
          );
        }
      }
      case "rref": {
        const matrix = this.matrixArg(args[0]!, spans[0] ?? span);
        const result = this.matrixRref(matrix.mat);
        return { kind: "matrix", mat: result.mat, rows: result.mat.rows, cols: result.mat.cols };
      }
      case "rank": {
        const matrix = this.matrixArg(args[0]!, spans[0] ?? span);
        const result = this.matrixRref(matrix.mat);
        return { kind: "expr", expr: this.integer(result.pivots.length) };
      }
      case "transpose": {
        const matrix = this.matrixArg(args[0]!, spans[0] ?? span);
        const mat = this.matrixTranspose(matrix.mat);
        return { kind: "matrix", mat, rows: mat.rows, cols: mat.cols };
      }
      case "nullspace":
        return this.nullspace(args, spans, span);
      case "charpoly": {
        const matrix = this.matrixArg(args[0]!, spans[0] ?? span);
        this.requireSquare(matrix, spans[0] ?? span, "charpoly");
        const variable = coerceSignatureByIndex(name, args, spans, this, 1);
        return { kind: "expr", expr: matrix.mat.charpoly(asExpr(variable)) };
      }
      case "hnf":
      case "snf":
      case "lll":
        return this.intNormalForm(name, args, spans, span);
      case "subs":
        return this.subs(args, spans, span);
      case "xreplace":
        return this.xreplace(args, spans, span);
      case "N":
        return this.numeric(args, spans, span);
      case "ask":
        return this.askBuiltin(args, spans, span);
      case "from_latex": {
        const text = args[0]!;
        if (text.kind !== "string") fail("type", "E301", spans[0] ?? span, "from_latex 期望字符串");
        if (
          /[=<>]/.test(text.value) ||
          /\\(?:le|leq|ge|geq|ne|neq)\b/.test(text.value)
        ) {
          fail(
            "engine",
            "E503",
            spans[0] ?? span,
            "from_latex 暂时无法把关系式转换为一等方程",
            "当前 zym-wasm 未暴露 Relation 的 lhs/rhs 访问器；请先用表达式形式输入。",
          );
        }
        return { kind: "expr", expr: this.ctx.parseLatex(text.value) };
      }
      case "latex": {
        const formatted = formatValue(args[0]!, this, this.mode);
        return { kind: "string", value: formatted.latex };
      }
      case "lhs":
      case "rhs": {
        const value = args[0]!;
        if (value.kind !== "equation" && value.kind !== "inequality") {
          fail("type", "E301", spans[0] ?? span, `${name} 期望方程或不等式`);
        }
        return { kind: "expr", expr: name === "lhs" ? value.lhs : value.rhs };
      }
      default:
        fail(
          "engine",
          "E503",
          span,
          `内置函数 ${name} 尚未在 zym-wasm 适配层实现`,
          "请查看注册表中该命令的开放状态。",
        );
    }
  }

  private requireSquare(matrix: MatrixValue, span: Span, operation: string): void {
    if (matrix.rows !== matrix.cols) {
      fail(
        "domain",
        "E403",
        span,
        `${operation} 要求方阵，收到 ${matrix.rows}×${matrix.cols}`,
        "行列式 / 逆矩阵 / 特征多项式只对行数等于列数的矩阵有定义。",
      );
    }
  }

  private matrixArg(value: ZymValue, span: Span): MatrixValue {
    const matrix = coerceArg(value, "Matrix", this, span, 0);
    if (matrix.tag !== "matrix") fail("type", "E301", span, "期望矩阵");
    return matrix.value;
  }

  private mapValue(
    transform: (expr: ZymExpr) => ZymExpr,
    value: ZymValue,
    span: Span,
    operation: string,
  ): ZymValue {
    switch (value.kind) {
      case "symbol":
      case "expr":
        return { kind: "expr", expr: transform(value.expr) };
      case "equation":
        return {
          kind: "equation",
          lhs: transform(value.lhs),
          rhs: transform(value.rhs),
        };
      case "matrix": {
        const rows: ZymExpr[][] = [];
        for (let row = 0; row < value.rows; row += 1) {
          const line: ZymExpr[] = [];
          for (let col = 0; col < value.cols; col += 1) {
            line.push(transform(this.matrixGet(value.mat, row, col)));
          }
          rows.push(line);
        }
        const mat = this.matrixFromRows(rows);
        return { kind: "matrix", mat, rows: value.rows, cols: value.cols };
      }
      default:
        fail(
          "type",
          "E301",
          span,
          `${operation} 不支持该值类型`,
          "simplify / expand / factor 等只接受表达式、等式或矩阵。",
        );
    }
  }


  private factorList(args: readonly ZymValue[], spans: readonly Span[], span: Span): ZymValue {
    const expr = coerceExpr(args[0]!, this, spans[0] ?? span);
    const factors = expr.expr.factorList();
    const unit = factors.find((factor) => factor.multiplicity === 0) ?? factors[0];
    if (unit === undefined) {
      return listOf([]);
    }
    const rest = factors.filter((factor) => factor !== unit);
    return listOf([
      { kind: "expr", expr: unit.factor },
      listOf(
        rest.map((factor) =>
          listOf([
            { kind: "expr", expr: factor.factor },
            { kind: "expr", expr: this.integer(factor.multiplicity) },
          ]),
        ),
      ),
    ]);
  }

  private diff(args: readonly ZymValue[], spans: readonly Span[], span: Span): ZymValue {
    const target = args[0]!;
    const variable = coerceSignatureByIndex("diff", args, spans, this, 1);
    const orderCoerced = args.length >= 3
      ? coerceSignatureByIndex("diff", args, spans, this, 2)
      : undefined;
    const order = orderCoerced === undefined ? 1 : Number(asInt(orderCoerced));
    const variableExpr = asExpr(variable);
    return this.mapValue(
      (expr) => expr.diff(variableExpr, order),
      target,
      spans[0] ?? span,
      "diff",
    );
  }

  private integrate(args: readonly ZymValue[], spans: readonly Span[], span: Span): ZymValue {
    const expr = coerceExpr(args[0]!, this, spans[0] ?? span, 0);
    const variable = coerceSignatureByIndex("integrate", args, spans, this, 1);
    let lo: ZymExpr | undefined;
    let hi: ZymExpr | undefined;
    if (args.length >= 4) {
      lo = coerceExpr(args[2]!, this, spans[2] ?? span, 2).expr;
      hi = coerceExpr(args[3]!, this, spans[3] ?? span, 3).expr;
    }
    return {
      kind: "expr",
      expr: expr.expr.integrate(asExpr(variable), lo, hi),
    };
  }

  private limit(args: readonly ZymValue[], spans: readonly Span[], span: Span): ZymValue {
    const expr = coerceExpr(args[0]!, this, spans[0] ?? span, 0);
    const variable = coerceSignatureByIndex("limit", args, spans, this, 1);
    const point = coerceExpr(args[2]!, this, spans[2] ?? span, 2);
    let direction = "+-";
    if (args.length >= 4) {
      const dir = coerceArg(args[3]!, { kind: "enum", values: ["+-", "+", "-"] }, this, spans[3] ?? span, 3);
      if (dir.tag !== "enum") fail("type", "E301", spans[3] ?? span, "limit 方向期望 \"+\" / \"-\" / \"+/-\"");
      direction = dir.value;
    }
    return {
      kind: "expr",
      expr: expr.expr.limit(asExpr(variable), point.expr, direction),
    };
  }

  private series(
    name: string,
    args: readonly ZymValue[],
    spans: readonly Span[],
    span: Span,
  ): ZymValue {
    const expr = coerceExpr(args[0]!, this, spans[0] ?? span, 0);
    const variable = coerceSignatureByIndex(name, args, spans, this, 1);
    const point = args.length >= 3 ? coerceExpr(args[2]!, this, spans[2] ?? span, 2).expr : undefined;
    const order = args.length >= 4 ? Number(asInt(coerceSignatureByIndex(name, args, spans, this, 3))) : 6;
    const result =
      name === "series"
        ? expr.expr.series(asExpr(variable), point, order)
        : expr.expr.seriesTerms(asExpr(variable), point, order);
    return { kind: "expr", expr: result };
  }

  private sum(args: readonly ZymValue[], spans: readonly Span[], span: Span): ZymValue {
    const expr = coerceExpr(args[0]!, this, spans[0] ?? span, 0);
    const variable = coerceSignatureByIndex("sum", args, spans, this, 1);
    const lo = coerceExpr(args[2]!, this, spans[2] ?? span, 2);
    const hi = coerceExpr(args[3]!, this, spans[3] ?? span, 3);
    return { kind: "expr", expr: expr.expr.summation(asExpr(variable), lo.expr, hi.expr) };
  }

  private solve(args: readonly ZymValue[], spans: readonly Span[], span: Span): ZymValue {
    if (args[0]!.kind === "list") {
      return this.solveSystem(args, spans, span);
    }
    if (args[0]!.kind === "inequality") {
      fail(
        "engine",
        "E503",
        spans[0] ?? span,
        "不等式求解尚未在 zym-wasm 中暴露",
        "当前引擎只暴露等式求解；请把不等式改写为等式，或等待后续版本。",
      );
    }
    const target = coerceArg(args[0]!, "ZeroExpr", this, spans[0] ?? span, 0);
    const variable = coerceSignatureByIndex("solve", args, spans, this, 1);
    const solutions = asExpr(target).solve(asExpr(variable));
    return listOf(solutions.map((expr) => ({ kind: "expr", expr })));
  }

  private solveSystem(args: readonly ZymValue[], spans: readonly Span[], span: Span): ZymValue {
    const equations = coerceArg(args[0]!, { kind: "list", elem: "ZeroExpr" }, this, spans[0] ?? span, 0);
    const variables = coerceArg(args[1]!, { kind: "list", elem: "BindSymbol" }, this, spans[1] ?? span, 1);
    if (equations.tag !== "list" || variables.tag !== "list") {
      fail("type", "E301", span, "solve_system 期望方程列表与变量列表");
    }
    const polys = equations.items.map((item) => asExpr(item));
    const vars = variables.items.map((item) => asExpr(item));
    const names = variables.value.items.map((item) => (item.kind === "symbol" ? item.name : "x"));
    const raw = this.zym.solveSystem(polys, vars) as unknown as ZymExpr[][];
    return listOf(
      raw.map((tuple) => ({
        kind: "dict",
        entries: tuple.map((expr, index) => ({
          key: { kind: "symbol", name: names[index] ?? `x${index}`, expr: vars[index]! },
          val: { kind: "expr", expr },
        })),
      })),
    );
  }

  private solveParametric(
    args: readonly ZymValue[],
    spans: readonly Span[],
    span: Span,
  ): ZymValue {
    const equations = coerceArg(args[0]!, { kind: "list", elem: "ZeroExpr" }, this, spans[0] ?? span, 0);
    const variables = coerceArg(args[1]!, { kind: "list", elem: "BindSymbol" }, this, spans[1] ?? span, 1);
    if (equations.tag !== "list" || variables.tag !== "list") {
      fail("type", "E301", span, "solve_parametric 期望方程列表与变量列表");
    }
    const polys = equations.items.map((item) => asExpr(item));
    const vars = variables.items.map((item) => asExpr(item));
    const branches = this.ctx.solveParametric(polys, vars) as unknown as Array<
      Array<[ZymExpr, ZymExpr]>
    >;
    return listOf(
      branches.map((branch) => ({
        kind: "dict",
        entries: branch.map(([variable, value]) => ({
          key: { kind: "symbol", name: this.symbolNameOf(variable) ?? "x", expr: variable },
          val: { kind: "expr", expr: value },
        })),
      })),
    );
  }

  private roots(args: readonly ZymValue[], spans: readonly Span[], span: Span): ZymValue {
    const expr = coerceExpr(args[0]!, this, spans[0] ?? span, 0);
    const variable = coerceSignatureByIndex("roots", args, spans, this, 1);
    const roots = expr.expr.rootsWithMultiplicity(asExpr(variable));
    return listOf(
      roots.map((root) =>
        listOf([
          { kind: "expr", expr: root.factor },
          { kind: "expr", expr: this.integer(root.multiplicity) },
        ]),
      ),
    );
  }

  private groebner(args: readonly ZymValue[], spans: readonly Span[], span: Span): ZymValue {
    const polys = coerceArg(args[0]!, { kind: "list", elem: "ZeroExpr" }, this, spans[0] ?? span, 0);
    const vars = coerceArg(args[1]!, { kind: "list", elem: "BindSymbol" }, this, spans[1] ?? span, 1);
    if (polys.tag !== "list" || vars.tag !== "list") {
      fail("type", "E301", span, "groebner 期望多项式列表与变量列表");
    }
    let order = "grevlex";
    if (args.length >= 3) {
      const orderValue = coerceArg(
        args[2]!,
        { kind: "enum", values: ["grevlex", "lex", "grlex"] },
        this,
        spans[2] ?? span,
        2,
      );
      if (orderValue.tag !== "enum") fail("type", "E301", spans[2] ?? span, "groebner 项序不合法");
      order = orderValue.value;
    }
    const basis = this.zym.groebner(
      polys.items.map((item) => asExpr(item)),
      vars.items.map((item) => asExpr(item)),
      order,
      null,
    );
    return listOf(basis.map((expr) => ({ kind: "expr", expr })));
  }

  private nullspace(args: readonly ZymValue[], spans: readonly Span[], span: Span): ZymValue {
    const matrix = this.matrixArg(args[0]!, spans[0] ?? span);
    const { mat: reduced, pivots } = this.matrixRref(matrix.mat);
    const pivotSet = new Set(pivots);
    const basis: ZymValue[] = [];
    for (let free = 0; free < matrix.cols; free += 1) {
      if (pivotSet.has(free)) continue;
      const column: ZymExpr[] = [];
      for (let row = 0; row < matrix.cols; row += 1) {
        column.push(row === free ? this.integer(1) : this.integer(0));
      }
      pivots.forEach((pivot, pivotRow) => {
        const coefficient = this.matrixGet(reduced, pivotRow, free);
        column[pivot] = coefficient.neg();
      });
      const basisMatrix = this.matrixFromRows(column.map((entry) => [entry]));
      basis.push({
        kind: "matrix",
        mat: basisMatrix,
        rows: basisMatrix.rows,
        cols: 1,
      });
    }
    return listOf(basis);
  }

  private intNormalForm(
    name: "hnf" | "snf" | "lll",
    args: readonly ZymValue[],
    spans: readonly Span[],
    span: Span,
  ): ZymValue {
    const coerced = coerceArg(args[0]!, "IntMatrix", this, spans[0] ?? span, 0);
    if (coerced.tag !== "intmatrix") fail("type", "E301", span, "期望整数矩阵");
    const intMatrix = new this.zym.ZymIntMatrix(coerced.ints.map((row) => row.map(String)));
    const parts =
      name === "hnf"
        ? intMatrix.hnfParts()
        : name === "snf"
          ? intMatrix.snfParts()
          : intMatrix.lllParts();
    const first = parts[0];
    if (first === undefined) fail("engine", "E501", span, `${name} 没有返回结果`);
    const rows = first.tolist() as unknown as bigint[][];
    const symbolic = rows.map((row) => row.map((entry) => this.integer(BigInt(entry))));
    const mat = this.matrixFromRows(symbolic);
    return { kind: "matrix", mat, rows: symbolic.length, cols: symbolic[0]?.length ?? 0 };
  }

  private subs(args: readonly ZymValue[], spans: readonly Span[], span: Span): ZymValue {
    const target = args[0]!;
    if (args.length === 2) {
      const dict = coerceArg(args[1]!, "DictExpr", this, spans[1] ?? span, 1);
      if (dict.tag !== "dict") fail("type", "E301", span, "subs 期望映射字典");
      const pairs: [ZymExpr, ZymExpr][] = dict.value.entries.map((entry) => [
        asSymbolExpr(entry.key, this, span),
        coerceExpr(entry.val, this, span).expr,
      ]);
      return this.transformTarget(target, (expr) => expr.subs(pairs.map(([k]) => k), pairs.map(([, v]) => v)), span, "subs");
    }
    const variable = coerceExpr(args[1]!, this, spans[1] ?? span, 1);
    const value = coerceExpr(args[2]!, this, spans[2] ?? span, 2);
    return this.transformTarget(target, (expr) => expr.subs([variable.expr], [value.expr]), span, "subs");
  }

  private xreplace(args: readonly ZymValue[], spans: readonly Span[], span: Span): ZymValue {
    const target = args[0]!;
    const dict = coerceArg(args[1]!, "DictExpr", this, spans[1] ?? span, 1);
    if (dict.tag !== "dict") fail("type", "E301", span, "xreplace 期望映射字典");
    const pairs: [ZymExpr, ZymExpr][] = dict.value.entries.map((entry) => [
      coerceExpr(entry.key, this, span).expr,
      coerceExpr(entry.val, this, span).expr,
    ]);
    return this.transformTarget(
      target,
      (expr) => pairs.reduce((current, [from, to]) => current.xreplace(from, to), expr),
      span,
      "xreplace",
    );
  }

  private transformTarget(
    target: ZymValue,
    transform: (expr: ZymExpr) => ZymExpr,
    span: Span,
    operation: string,
  ): ZymValue {
    return this.mapValue(transform, target, span, operation);
  }

  private numeric(args: readonly ZymValue[], spans: readonly Span[], _span: Span): ZymValue {
    const dps =
      args.length >= 2
        ? Number(asInt(coerceSignatureByIndex("N", args, spans, this, 1)))
        : 15;
    return this.numericValue(args[0]!, dps);
  }

  private numericValue(value: ZymValue, dps: number): ZymValue {
    switch (value.kind) {
      case "symbol":
      case "expr":
        return { kind: "expr", expr: value.expr.evalfMp(dps) };
      case "equation":
        return {
          kind: "equation",
          lhs: value.lhs.evalfMp(dps),
          rhs: value.rhs.evalfMp(dps),
        };
      case "inequality":
        return {
          kind: "inequality",
          op: value.op,
          lhs: value.lhs.evalfMp(dps),
          rhs: value.rhs.evalfMp(dps),
        };
      case "matrix": {
        const rows = this.matrixRows(value.mat).map((row) => row.map((entry) => entry.evalfMp(dps)));
        const mat = this.matrixFromRows(rows);
        return { kind: "matrix", mat, rows: value.rows, cols: value.cols };
      }
      case "list":
        return { kind: "list", items: value.items.map((item) => this.numericValue(item, dps)) };
      case "dict":
        return {
          kind: "dict",
          entries: value.entries.map((entry) => ({
            key: entry.key,
            val: this.numericValue(entry.val, dps),
          })),
        };
      default:
        fail("type", "E301", { start: 0, end: 0 }, "N 不支持该值类型");
    }
  }

  private askBuiltin(args: readonly ZymValue[], spans: readonly Span[], span: Span): ZymValue {
    const expr = coerceExpr(args[0]!, this, spans[0] ?? span, 0);
    const predicate = coerceArg(
      args[1]!,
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
        ],
      },
      this,
      spans[1] ?? span,
      1,
    );
    if (predicate.tag !== "enum") fail("type", "E301", span, "ask 期望谓词");
    return { kind: "bool", value: this.ask(expr.expr, predicate.value) };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Small helpers
// ─────────────────────────────────────────────────────────────────────────────

const OPPOSITES: Readonly<Record<string, string>> = {
  positive: "negative",
  negative: "positive",
  nonnegative: "nonpositive",
  nonpositive: "nonnegative",
  real: "complex",
  complex: "real",
  even: "odd",
  odd: "even",
};

const IMPLIED: Readonly<Record<string, readonly string[]>> = {
  real: ["positive", "negative", "nonnegative", "nonpositive", "integer", "rational"],
  complex: ["real", "positive", "negative", "nonnegative", "nonpositive"],
  integer: ["rational"],
  rational: ["real"],
  nonnegative: ["real", "positive", "nonnegative"],
  nonpositive: ["real", "negative", "nonpositive"],
  nonzero: ["real", "positive", "negative", "nonzero"],
};

function listOf(items: readonly ZymValue[]): ZymValue {
  return { kind: "list", items };
}

function asExpr(value: Coerced | ZymValue): ZymExpr {
  if ("tag" in value) {
    switch (value.tag) {
      case "expr":
        return value.value.expr;
      case "zero":
        return value.value.expr;
      case "symbol":
        return value.value.expr;
      case "equation":
        return value.value.lhs;
      case "relation":
        return value.value.lhs;
      default:
        throw new Error("expected an expression value");
    }
  }
  if (value.kind === "symbol" || value.kind === "expr") return value.expr;
  throw new Error("expected an expression value");
}

function asInt(value: Coerced): bigint {
  if (value.tag !== "int") throw new Error("expected an integer value");
  return value.integer;
}

function asSymbolExpr(value: ZymValue, _port: ZymAdapter, span: Span): ZymExpr {
  if (value.kind === "symbol" || value.kind === "expr") {
    return value.expr;
  }
  fail("type", "E301", span, "字典键必须是符号", "例如 {x: 6, y: 4}。");
}

function coerceSignatureByIndex(
  name: string,
  args: readonly ZymValue[],
  spans: readonly Span[],
  port: ZymAdapter,
  index: number,
): Coerced {
  const entry = lookupBuiltin(name);
  if (entry === undefined || entry.signatures.length === 0) {
    fail("engine", "E503", spans[index] ?? { start: 0, end: 0 }, `${name} 不在注册表中`);
  }
  let lastError: unknown = null;
  for (const signature of entry.signatures) {
    const range = signatureArity(signature);
    if (args.length < range.min || args.length > range.max) continue;
    try {
      const coerced = coerceSignature(signature, args, port, spans);
      const value = coerced[index];
      if (value === undefined) {
        fail("static", "E203", spans[0] ?? { start: 0, end: 0 }, `${name} 缺少第 ${index + 1} 个参数`);
      }
      return value;
    } catch (error) {
      lastError = error;
    }
  }
  if (lastError instanceof DiagnosticError) throw lastError;
  fail("static", "E203", spans[0] ?? { start: 0, end: 0 }, `${name} 的参数个数或类型不匹配`);
}

// Keep the type import referenced (documentation-only in the emitted JS).
export type { ZymEnginePort, ZymFactor, ZymMatrix, ParamType, ZymValue };
