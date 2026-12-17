/**
 * Runtime value system and the minimal engine port the evaluator depends on.
 *
 * `ZymValue` is the only tagged union stored in the environment, history slots
 * and function closures. Symbolic leaves stay as `ZymExpr` / `ZymMatrix`
 * handles; equations, inequalities, lists, dictionaries, functions, booleans,
 * strings and units are never flattened back into a bare expression.
 */

import type { Expr } from "./ast.ts";
import type { ReplMode } from "./ast.ts";
import type { Span } from "./span.ts";
import type { ZymExpr, ZymMatrix } from "zym-wasm";

// ─────────────────────────────────────────────────────────────────────────────
// Values
// ─────────────────────────────────────────────────────────────────────────────

export interface SymbolValue {
  readonly kind: "symbol";
  readonly name: string;
  readonly expr: ZymExpr;
}

/** One term of a `series` / `series_terms` result, already ordered by power. */
export interface SeriesTermDisplay {
  readonly latex: string;
  readonly infix: string;
  /** The term prints a leading minus sign (joined as ` - `). */
  readonly negative: boolean;
}

/**
 * Presentation metadata for truncated power series.
 *
 * The engine's canonical Add printer orders terms by its own normal form, which
 * can put `O(·)` in the middle. `formatValue` consumes this ascending list and
 * always pins the remainder last, so the reader sees
 * `1 - x²/2 + x⁴/24 + O(x⁶)` regardless of the engine's internal order.
 */
export interface SeriesDisplay {
  readonly terms: readonly SeriesTermDisplay[];
  readonly remainderLatex: string | null;
  readonly remainderInfix: string | null;
}

export interface ExprValue {
  readonly kind: "expr";
  /** Invariant: the root node is never a relation. */
  readonly expr: ZymExpr;
  /** Name of the binding this value came from, when known (E302 hints). */
  readonly origin?: string;
  /** Present only for `series` / `series_terms`; drives display ordering. */
  readonly series?: SeriesDisplay;
}

export interface EquationValue {
  readonly kind: "equation";
  readonly lhs: ZymExpr;
  readonly rhs: ZymExpr;
  /** Name of the binding this value came from, when known (E302 hints). */
  readonly origin?: string;
}

export type InequalityOperator = "!=" | "<" | "<=" | ">" | ">=";

export interface InequalityValue {
  readonly kind: "inequality";
  readonly op: InequalityOperator;
  readonly lhs: ZymExpr;
  readonly rhs: ZymExpr;
  readonly origin?: string;
}

export interface MatrixValue {
  readonly kind: "matrix";
  readonly mat: ZymMatrix;
  readonly rows: number;
  readonly cols: number;
  readonly origin?: string;
}

export interface ListValue {
  readonly kind: "list";
  readonly items: readonly ZymValue[];
  readonly origin?: string;
}

export interface DictEntryValue {
  readonly key: ZymValue;
  readonly val: ZymValue;
}

export interface DictValue {
  readonly kind: "dict";
  readonly entries: readonly DictEntryValue[];
  readonly origin?: string;
}

export type EnvSnapshot = ReadonlyMap<string, ZymValue>;

export interface FunctionValue {
  readonly kind: "function";
  readonly name?: string;
  readonly params: readonly string[];
  readonly body: Expr;
  /** Shallow immutable snapshot captured at definition time. */
  readonly closure: EnvSnapshot;
  readonly origin?: string;
}

export interface BoolValue {
  readonly kind: "bool";
  /** Three-valued logic: true / false / unknown (null). */
  readonly value: boolean | null;
  readonly origin?: string;
}

export interface StringValue {
  readonly kind: "string";
  readonly value: string;
  readonly origin?: string;
}

export interface UnitValue {
  readonly kind: "unit";
  readonly note?: string;
  readonly origin?: string;
}

// ─────────────────────────────────────────────────────────────────────────────
// Plots (first-class interactive `plot` / `bode` values)
// ─────────────────────────────────────────────────────────────────────────────

export interface PlotCurve {
  readonly label: string;
  readonly latex: string;
  readonly colorIdx: number;
}

export interface PlotParam {
  readonly name: string;
  readonly value: number;
  readonly min: number;
  readonly max: number;
  readonly scale: "linear" | "log";
}

export type PlotType = "cartesian" | "bode" | "surface3d" | "polar" | "contour";
export type GridPlotType = "surface3d" | "contour";

interface BasePlotSample {
  readonly plotId: string;
  readonly plotType: PlotType;
  /** Primary domain: x for plot/plot3d/contour, frequency for bode, θ for polar. */
  readonly domain: readonly [number, number];
  readonly points: number;
  readonly sampleMs: number;
}

/** `plot`: x grid + one y plane per curve. */
export interface CartesianPlotSample extends BasePlotSample {
  readonly plotType: "cartesian";
  readonly x: Float64Array;
  readonly curves: readonly Float64Array[];
}

/** `bode`: frequency grid + dB planes + phase planes (degrees). */
export interface BodePlotSample extends BasePlotSample {
  readonly plotType: "bode";
  readonly x: Float64Array;
  readonly curves: readonly Float64Array[];
  readonly phase: readonly Float64Array[];
}

/**
 * `plot3d` / `contour`: flat row-major grid.
 *
 * `zFlat[iy * nx + ix] = f(xs[ix], ys[iy])`; invalid samples are `NaN`.
 */
export interface GridPlotSample extends BasePlotSample {
  readonly plotType: GridPlotType;
  readonly xs: Float64Array;
  readonly ys: Float64Array;
  readonly nx: number;
  readonly ny: number;
  readonly zFlat: Float64Array;
}

/** `polar`: angle grid in radians + one radius plane per curve. */
export interface PolarPlotSample extends BasePlotSample {
  readonly plotType: "polar";
  readonly theta: Float64Array;
  readonly rs: readonly Float64Array[];
}

/**
 * One pre-rendered sample batch.
 *
 * Typed arrays cross the Worker boundary with structured clone / transfer,
 * never as plain object graphs. Renderers narrow on `plotType`.
 */
export type PlotSamplePayload =
  | CartesianPlotSample
  | BodePlotSample
  | GridPlotSample
  | PolarPlotSample;

export interface PlotValue {
  readonly kind: "plot";
  /** Assignment origin, when the plot came from a named binding. */
  readonly origin?: string;
  readonly plotId: string;
  readonly plotType: PlotType;
  /** Primary variable: x / s / theta. */
  readonly varName: string;
  /** Second independent variable for `plot3d` / `contour`. */
  readonly varNameY?: string;
  /** Primary domain. */
  readonly domain: readonly [number, number];
  /** Second domain for `plot3d` / `contour`. */
  readonly domainY?: readonly [number, number];
  readonly curves: readonly PlotCurve[];
  readonly params: readonly PlotParam[];
  readonly initialData: PlotSamplePayload;
  /** e.g. `Zym JIT` / `Zym Sweep`. */
  readonly backendLabel: string;
  readonly compileMs: number;
  readonly sampleMs: number;
}

/** Structured-clone-safe description of a plot (no runtime handles). */
export type PlotInfo = Omit<PlotValue, "kind">;

export type ZymValue =
  | SymbolValue
  | ExprValue
  | EquationValue
  | InequalityValue
  | MatrixValue
  | ListValue
  | DictValue
  | FunctionValue
  | BoolValue
  | StringValue
  | UnitValue
  | PlotValue;

/** Assignment metadata returned alongside a value outcome. */
export interface AssignmentInfo {
  readonly name: string;
  readonly value: ZymValue;
  readonly replaced: boolean;
}

export type MetaOutcome =
  | { readonly kind: "reset" }
  | { readonly kind: "clear" }
  | { readonly kind: "vars" }
  | { readonly kind: "del"; readonly removed: readonly string[]; readonly missing: readonly string[] }
  | { readonly kind: "mode"; readonly mode: ReplMode }
  | { readonly kind: "help"; readonly topic: string | null };

export interface AssumptionChangeValue {
  readonly symbol: string;
  readonly predicates: readonly string[];
  readonly applied: boolean;
  readonly unsupported: readonly string[];
}

/** Last statement outcome from one input line. */
export type Outcome =
  | {
      readonly status: "value";
      readonly value: ZymValue;
      readonly assignment: AssignmentInfo | null;
    }
  | {
      readonly status: "meta";
      readonly meta: MetaOutcome;
      readonly unit: UnitValue;
    }
  | {
      readonly status: "assumption";
      readonly changes: readonly AssumptionChangeValue[];
      readonly unit: UnitValue;
    }
  | { readonly status: "empty" };

export type ValueKind = ZymValue["kind"];

/** Values that can act as scalar operands. */
export type ScalarValue = SymbolValue | ExprValue;

/** Result of coercing one argument against a `ParamType`. */
export type Coerced =
  | { readonly tag: "expr"; readonly value: ScalarValue }
  | { readonly tag: "zero"; readonly value: ScalarValue }
  | { readonly tag: "equation"; readonly value: EquationValue }
  | { readonly tag: "relation"; readonly value: EquationValue | InequalityValue }
  | { readonly tag: "symbol"; readonly value: SymbolValue }
  | { readonly tag: "matrix"; readonly value: MatrixValue }
  | {
      readonly tag: "intmatrix";
      readonly value: MatrixValue;
      readonly ints: bigint[][];
    }
  | {
      readonly tag: "int";
      readonly value: import("zym-wasm").ZymExpr;
      readonly integer: bigint;
    }
  | { readonly tag: "string"; readonly value: string }
  | { readonly tag: "dict"; readonly value: DictValue }
  | { readonly tag: "any"; readonly value: ZymValue }
  | { readonly tag: "enum"; readonly value: string }
  | {
      readonly tag: "list";
      readonly value: ListValue;
      readonly items: Coerced[];
    };

export function isScalar(value: ZymValue): value is ScalarValue {
  return value.kind === "symbol" || value.kind === "expr";
}

export const UNIT: UnitValue = Object.freeze({ kind: "unit" });

// ─────────────────────────────────────────────────────────────────────────────
// Parameter contracts (BuiltinRegistry)
// ─────────────────────────────────────────────────────────────────────────────

export type ParamType =
  | "Expr"
  | "ZeroExpr"
  | "Equation"
  | "Relation"
  | "BindSymbol"
  | "Matrix"
  | "IntMatrix"
  | "Int"
  | "Nat"
  | "PosInt"
  | "String"
  | "DictExpr"
  | "Any"
  | { readonly kind: "enum"; readonly values: readonly string[] }
  | {
      readonly kind: "list";
      readonly elem: ParamType;
      readonly allowSingleton?: boolean;
    }
  | { readonly kind: "union"; readonly options: readonly ParamType[] };

/** Result type of a builtin overload, used by the registry previews. */
export type ReturnType =
  | "expr"
  | "equation"
  | "inequality"
  | "matrix"
  | "list"
  | "dict"
  | "bool"
  | "string"
  | "unit"
  | "plot";

// ─────────────────────────────────────────────────────────────────────────────
// Engine port
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Small surface the pure evaluator uses. The real implementation lives in
 * `src/engine/zymAdapter.ts`; tests can provide a structurally identical fake.
 */
export interface ZymEnginePort {
  readonly mode: ReplMode;

  // leaves / structured constructors
  symbol(name: string): ZymExpr;
  integer(value: number | bigint | string): ZymExpr;
  /** Exact decimal/scientific literal, never routed through f64. */
  fromDecimal(text: string): ZymExpr;
  constant(name: string): ZymExpr;

  // scalar algebra
  add(a: ZymExpr, b: ZymExpr): ZymExpr;
  sub(a: ZymExpr, b: ZymExpr): ZymExpr;
  mul(a: ZymExpr, b: ZymExpr): ZymExpr;
  div(a: ZymExpr, b: ZymExpr): ZymExpr;
  pow(a: ZymExpr, b: ZymExpr): ZymExpr;
  neg(a: ZymExpr): ZymExpr;
  simplify(expr: ZymExpr): ZymExpr;
  parallel(exprs: readonly ZymExpr[]): ZymExpr;
  /** Structured unary constructor: sin/cos/… via adapter-owned templates. */
  unaryFunction(name: string, arg: ZymExpr): ZymExpr;

  // matrices
  matrixFromRows(rows: readonly (readonly ZymExpr[])[]): ZymMatrix;
  matrixRows(mat: ZymMatrix): ZymExpr[][];
  matrixGet(mat: ZymMatrix, row: number, col: number): ZymExpr;
  matrixAdd(a: ZymMatrix, b: ZymMatrix): ZymMatrix;
  matrixSub(a: ZymMatrix, b: ZymMatrix): ZymMatrix;
  matrixMul(a: ZymMatrix, b: ZymMatrix): ZymMatrix;
  matrixScale(mat: ZymMatrix, scalar: ZymExpr): ZymMatrix;
  matrixNeg(mat: ZymMatrix): ZymMatrix;
  matrixInverse(mat: ZymMatrix): ZymMatrix;
  matrixTranspose(mat: ZymMatrix): ZymMatrix;
  matrixDet(mat: ZymMatrix): ZymExpr;
  matrixRref(mat: ZymMatrix): { mat: ZymMatrix; pivots: number[] };
  matrixRank(mat: ZymMatrix): number;
  matrixNullspace(mat: ZymMatrix): ZymMatrix[];
  matrixTrace(mat: ZymMatrix): ZymExpr;
  matrixRowJoin(a: ZymMatrix, b: ZymMatrix): ZymMatrix;
  matrixColJoin(a: ZymMatrix, b: ZymMatrix): ZymMatrix;
  matrixCharPoly(mat: ZymMatrix, variable: ZymExpr): ZymExpr;

  // expression introspection / rendering
  exprLatex(expr: ZymExpr): string;
  exprInfix(expr: ZymExpr, mode: ReplMode): string;
  exprEquals(a: ZymExpr, b: ZymExpr): boolean;
  exprIsZero(expr: ZymExpr): boolean;
  /** `[numerator, denominator]` for exact rationals, otherwise null. */
  exprAsRational(expr: ZymExpr): [string, string] | null;

  // builtins (coercion + wasm dispatch live in the adapter)
  callBuiltin(name: string, args: readonly ZymValue[], spans: readonly Span[]): ZymValue;

  // assumptions (session-level; may be partially unsupported by wasm)
  assume(name: string, predicate: string): boolean;
  unassume(name: string): readonly string[];
  ask(expr: ZymExpr, predicate: string): boolean | null;
  assumptionsFor(name: string): readonly string[];
  assumptionNames(): readonly string[];

  // lifecycle
  setMode(mode: ReplMode): void;
  rebuild(): void;
}
