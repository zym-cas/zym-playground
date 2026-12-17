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

import { t } from "../i18n";
import type {
  Coerced,
  InequalityOperator,
  MatrixValue,
  GridPlotType,
  PlotCurve,
  PlotParam,
  PlotSamplePayload,
  PlotType,
  PlotValue,
  SeriesDisplay,
  ZymEnginePort,
  ZymValue,
} from "../lang/types.ts";
import type { ReplMode } from "../lang/ast.ts";
import type { Span } from "../lang/span.ts";
import { DiagnosticError, fail } from "../lang/span.ts";
import {
  coerceArg,
  coerceBindSymbol,
  coerceDict,
  coerceExpr,
  coerceSignature,
  signatureArity,
} from "../lang/coercion.ts";
import { canonicalName, lookupBuiltin } from "../lang/registry.ts";
import { formatValue } from "../lang/format.ts";
import type {
  ZymCompiledProgram,
  ZymContext,
  ZymExpr,
  ZymFactor,
  ZymMatrix,
  ZymSweepSession,
} from "zym-wasm";

type ZymNamespace = typeof import("zym-wasm");

// ─────────────────────────────────────────────────────────────────────────────
// Plot fast-channel types
// ─────────────────────────────────────────────────────────────────────────────

export interface SamplePlotRequest {
  readonly plotId: string;
  readonly domain: readonly [number, number];
  readonly params: Readonly<Record<string, number>>;
  readonly points?: number;
}

interface PlotGrid {
  readonly xs: Float64Array;
  readonly ys: Float64Array;
  readonly xGrid: Float64Array;
  readonly yGrid: Float64Array;
  readonly nx: number;
  readonly ny: number;
}

interface PlotHandle {
  readonly plotId: string;
  readonly plotType: PlotType;
  readonly varName: string;
  readonly varNameY?: string;
  readonly domain: readonly [number, number];
  readonly domainY?: readonly [number, number];
  readonly paramNames: readonly string[];
  readonly program: ZymCompiledProgram;
  session: ZymSweepSession;
  points: number;
  readonly outputs: number;
  /** Cached per-point grids for `surface3d` / `contour`. */
  grid?: PlotGrid;
}

const PLOT_POINTS = 1024;
const POLAR_POINTS = 720;
const GRID_SIDE = 64;
const PLOT_MIN_POINTS = 64;
const PLOT_MAX_POINTS = 4096;

/** Constants never become sliders, even when the engine exposes them as symbols. */
const PLOT_CONSTANT_NAMES: ReadonlySet<string> = new Set([
  "pi",
  "e",
  "i",
  "oo",
  "neginfinity",
  "zoo",
  "nan",
  "EulerGamma",
  "Catalan",
  "GoldenRatio",
]);

/** Reasonable starting values for common circuit devices (bode only). */
const BODE_DEVICE_DEFAULTS: Readonly<Record<string, number>> = {
  R: 1000,
  C: 1e-6,
  L: 1e-3,
  gm: 1e-3,
  G: 1e-3,
};

/** Indexed device names (`R1`, `C2`, `L3`, `gm1`, …) share the base default. */
function bodeDeviceDefault(name: string): number | undefined {
  const exact = BODE_DEVICE_DEFAULTS[name];
  if (exact !== undefined) return exact;
  if (/^R\d*$/.test(name)) return BODE_DEVICE_DEFAULTS.R;
  if (/^C\d*$/.test(name)) return BODE_DEVICE_DEFAULTS.C;
  if (/^L\d*$/.test(name)) return BODE_DEVICE_DEFAULTS.L;
  if (/^gm\d*$/i.test(name)) return BODE_DEVICE_DEFAULTS.gm;
  return undefined;
}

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
  simplify_with_assumptions: (expr) => expr.simplifyWithAssumptions(),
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

function now(): number {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

/** Thrown inside a port call; converted into a structured engine diagnostic. */
function engineFailure(operation: string, span: Span, error: unknown): never {
  if (isDiagnosticError(error)) throw error;
  const detail = error instanceof Error ? error.message : String(error);
  fail(
    "engine",
    "E503",
    span,
    t("adapter.engineRejected", { operation }),
    detail,
  );
}

export class ZymAdapter implements ZymEnginePort {
  private readonly zym: ZymNamespace;
  private ctx: ZymContext;
  private currentMode: ReplMode;
  private readonly assumptionMap = new Map<string, Set<string>>();
  /** Live JIT handles for every plot currently shown in the sheet. */
  private readonly activePlots = new Map<string, PlotHandle>();
  private plotCounter = 0;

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
    // Build every constant in *this* ZymContext via constExpr().
    const canonical = canonicalName(name);
    const FIXED_LITERALS: Readonly<Record<string, string>> = {
      pi: "pi",
      e: "e",
      i: "i",
      oo: "oo",
      neginfinity: "-oo",
      zoo: "zoo",
      nan: "nan",
      EulerGamma: "eulergamma",
      Catalan: "catalan",
      GoldenRatio: "goldenratio",
    };
    const literal = FIXED_LITERALS[canonical];
    if (literal === undefined) return this.ctx.symbol(canonical);
    return this.ctx.constExpr(literal);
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
      fail(
        "engine",
        "E503",
        { start: 0, end: 0 },
        t("adapter.functionNotImplemented", { name }),
      );
    }
    return this.ctx.func(engineName, [arg]);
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

  matrixAdd(a: ZymMatrix, b: ZymMatrix): ZymMatrix {
    return a.add(b);
  }

  matrixSub(a: ZymMatrix, b: ZymMatrix): ZymMatrix {
    return a.sub(b);
  }

  matrixMul(a: ZymMatrix, b: ZymMatrix): ZymMatrix {
    return a.mul(b).simplify();
  }

  matrixScale(mat: ZymMatrix, scalar: ZymExpr): ZymMatrix {
    return mat.scale(scalar);
  }

  matrixNeg(mat: ZymMatrix): ZymMatrix {
    return mat.neg();
  }

  matrixInverse(mat: ZymMatrix): ZymMatrix {
    return mat.inv();
  }

  matrixTranspose(mat: ZymMatrix): ZymMatrix {
    return mat.transpose();
  }

  matrixDet(mat: ZymMatrix): ZymExpr {
    return mat.det();
  }

  matrixRref(mat: ZymMatrix): { mat: ZymMatrix; pivots: number[] } {
    const pair = mat.rref() as unknown as [ZymMatrix, number[]];
    return { mat: pair[0], pivots: [...pair[1]] };
  }

  matrixRank(mat: ZymMatrix): number {
    return mat.rank();
  }

  matrixNullspace(mat: ZymMatrix): ZymMatrix[] {
    return mat.nullspace();
  }

  matrixTrace(mat: ZymMatrix): ZymExpr {
    return mat.trace();
  }

  matrixRowJoin(a: ZymMatrix, b: ZymMatrix): ZymMatrix {
    return a.rowJoin(b);
  }

  matrixColJoin(a: ZymMatrix, b: ZymMatrix): ZymMatrix {
    return a.colJoin(b);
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
    try {
      this.ctx.assume(name, predicate);
    } catch (error) {
      const detail = error instanceof Error ? error.message : undefined;
      fail(
        "domain",
        "E405",
        { start: 0, end: 0 },
        t("adapter.assumptionConflictEngine", { name, predicate }),
        detail ? `${detail}；${t("adapter.assumptionConflictHint")}` : t("adapter.assumptionConflictHint"),
      );
    }
    const current = this.assumptionMap.get(name) ?? new Set<string>();
    current.add(predicate);
    this.assumptionMap.set(name, current);
    return true;
  }

  unassume(name: string): readonly string[] {
    const current = this.assumptionMap.get(name);
    if (current === undefined) return [];
    const removed = [...current];
    this.assumptionMap.delete(name);
    try {
      this.ctx.unassume(name);
    } catch {
      // Keep JS-level removal if the context is already tearing down.
    }
    return removed;
  }

  ask(expr: ZymExpr, predicate: string): boolean | null {
    const answer = this.ctx.ask(expr, predicate);
    return answer === undefined ? null : answer;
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
    // Plot handles pin Wasm linear-memory buffers; drop them before the
    // context they were compiled from, so a document pass never accumulates
    // sessions across keystrokes.
    this.releasePlots();
    this.assumptionMap.clear();
    try {
      this.ctx.free();
    } catch {
      // Context may already be gone at shutdown.
    }
    this.ctx = new this.zym.ZymContext();
  }

  /** Closes every pinned sweep session; idempotent. */
  releasePlots(): void {
    for (const handle of this.activePlots.values()) {
      try {
        handle.session.close();
        handle.session.free();
      } catch {
        // Already gone.
      }
      try {
        handle.program.free();
      } catch {
        // Already gone.
      }
    }
    this.activePlots.clear();
  }

  // ── plot fast channel ───────────────────────────────────────────────────

  /**
   * Re-samples one compiled plot without touching the document.
   *
   * The slope of this function is the whole point of the feature: only the
   * pinned parameter scalars and the per-point input plane are rewritten, then
   * the cached micro-JIT / interpreted sweep runs in place.
   */
  samplePlot(request: SamplePlotRequest): PlotSamplePayload {
    const handle = this.activePlots.get(request.plotId);
    if (handle === undefined) {
      fail(
        "engine",
        "E503",
        { start: 0, end: 0 },
        t("adapter.plotExpired"),
        t("adapter.plotExpiredHint"),
      );
    }
    const min = request.domain[0];
    const max = request.domain[1];
    if (!Number.isFinite(min) || !Number.isFinite(max) || min >= max) {
      fail(
        "domain",
        "E403",
        { start: 0, end: 0 },
        t("adapter.plotDomainInvalid"),
      );
    }
    // Grid plots have a fixed nx×ny layout; `points` is not a resample knob.
    const isGrid = handle.plotType === "surface3d" || handle.plotType === "contour";
    let points = isGrid
      ? handle.points
      : Math.min(
          PLOT_MAX_POINTS,
          Math.max(PLOT_MIN_POINTS, Math.round(request.points ?? handle.points)),
        );
    if (isGrid && request.points !== undefined && handle.domainY !== undefined) {
      // `points` is the total grid size; accept perfect squares such as
      // 80×80 (6400) without recompiling the JIT programme.
      const total = Math.round(request.points);
      const side = Math.round(Math.sqrt(total));
      if (side >= 8 && side <= 128 && side * side === total && total !== handle.points) {
        const grid = this.makePlotGrid(
          handle.domain[0],
          handle.domain[1],
          handle.domainY[0],
          handle.domainY[1],
          side,
        );
        try {
          handle.session.close();
          handle.session.free();
        } catch {
          // Already closed.
        }
        handle.session = this.createPlotSession(handle, total);
        handle.points = total;
        handle.grid = grid;
        points = total;
      }
    }
    if (!isGrid && points !== handle.points) {
      // `nPts` is pinned by the session buffer layout; resizing means one new
      // session (never a new compilation).
      try {
        handle.session.close();
        handle.session.free();
      } catch {
        // Already closed.
      }
      handle.session = this.createPlotSession(handle, points);
      handle.points = points;
    }

    const started = now();
    const { session } = handle;

    if (isGrid) {
      const grid = handle.grid;
      if (grid === undefined) {
        fail("engine", "E503", { start: 0, end: 0 }, t("adapter.plotGridMissing"));
      }
      // Re-fetch each plane immediately before writing; a view can detach.
      const xPlane = session.varView(0);
      xPlane.set(grid.xGrid);
      const yPlane = session.varView(1);
      yPlane.set(grid.yGrid);
      const params = session.paramsView();
      writePlotParams(params, handle.paramNames, request.params);
      session.run();
      const out = session.outView();
      const zFlat = new Float64Array(out.length);
      for (let index = 0; index < out.length; index += 1) {
        const value = out[index]!;
        // Non-finite values become NaN so Plotly breaks the surface/contour
        // instead of rendering a misleading spike.
        zFlat[index] = Number.isFinite(value) ? value : Number.NaN;
      }
      return {
        plotId: handle.plotId,
        plotType: handle.plotType,
        domain: handle.domain,
        points: grid.nx * grid.ny,
        xs: grid.xs.slice(),
        ys: grid.ys.slice(),
        nx: grid.nx,
        ny: grid.ny,
        zFlat,
        sampleMs: now() - started,
      };
    }

    if (handle.plotType === "polar") {
      const theta = new Float64Array(points);
      const plane = session.varView(0);
      for (let index = 0; index < points; index += 1) {
        const angle = min + ((max - min) * index) / (points - 1);
        theta[index] = angle;
        plane[index] = angle;
      }
      const params = session.paramsView();
      writePlotParams(params, handle.paramNames, request.params);
      session.run();
      const out = session.outView();
      const rs: Float64Array[] = [];
      for (let curve = 0; curve < handle.outputs; curve += 1) {
        const radius = out.slice(curve * points, (curve + 1) * points);
        for (let index = 0; index < radius.length; index += 1) {
          if (!Number.isFinite(radius[index]!)) radius[index] = Number.NaN;
        }
        rs.push(radius);
      }
      return {
        plotId: handle.plotId,
        plotType: "polar",
        domain: [min, max],
        points,
        theta,
        rs,
        sampleMs: now() - started,
      };
    }

    const grid = new Float64Array(points);

    if (handle.plotType === "bode") {
      const lo = Math.log10(min);
      const span = Math.log10(max) - lo;
      const re = session.varReView(0);
      for (let index = 0; index < points; index += 1) {
        const frequency = 10 ** (lo + (span * index) / (points - 1));
        grid[index] = frequency;
        re[index] = 0;
      }
      // Re-fetch each view immediately before writing: every Wasm call may
      // grow linear memory and detach a previously returned view.
      const im = session.varImView(0);
      for (let index = 0; index < points; index += 1) {
        im[index] = 2 * Math.PI * grid[index]!;
      }
      // Write every parameter by name; unknown names are ignored so a stale
      // slider set can never shift the scalar layout.
      const params = session.paramsView();
      writePlotParams(params, handle.paramNames, request.params);
      session.run();

      // Copy both planes before any further Wasm call; the views are
      // short-lived handles into the session's linear-memory block.
      const reOut = session.outReView();
      const realCopy = new Float64Array(reOut);
      const imOut = session.outImView();
      const imagCopy = new Float64Array(imOut);
      const magnitudes: Float64Array[] = [];
      const phases: Float64Array[] = [];
      for (let curve = 0; curve < handle.outputs; curve += 1) {
        const magnitude = new Float64Array(points);
        const phase = new Float64Array(points);
        let previous = Number.NaN;
        for (let index = 0; index < points; index += 1) {
          const offset = curve * points + index;
          const value = Math.hypot(realCopy[offset]!, imagCopy[offset]!);
          magnitude[index] = 20 * Math.log10(Math.max(value, 1e-300));
          let degrees = (Math.atan2(imagCopy[offset]!, realCopy[offset]!) * 180) / Math.PI;
          // Unwrap ±180° jumps so the phase curve stays continuous instead of
          // drawing a false vertical jump at the branch cut.
          if (Number.isFinite(previous)) {
            while (degrees - previous > 180) degrees -= 360;
            while (degrees - previous < -180) degrees += 360;
          }
          phase[index] = degrees;
          previous = degrees;
        }
        magnitudes.push(magnitude);
        phases.push(phase);
      }
      return {
        plotId: handle.plotId,
        plotType: "bode",
        domain: [min, max],
        points,
        x: grid,
        curves: magnitudes,
        phase: phases,
        sampleMs: now() - started,
      };
    }

    const plane = session.varView(0);
    for (let index = 0; index < points; index += 1) {
      const x = min + ((max - min) * index) / (points - 1);
      grid[index] = x;
      plane[index] = x;
    }
    const params = session.paramsView();
    writePlotParams(params, handle.paramNames, request.params);
    session.run();

    const flat = session.outView();
    const curves: Float64Array[] = [];
    for (let curve = 0; curve < handle.outputs; curve += 1) {
      // Copy out of Wasm linear memory: a view may detach on the next grow and
      // must never be transferred or cached.
      curves.push(flat.slice(curve * points, (curve + 1) * points));
    }
    return {
      plotId: handle.plotId,
      plotType: "cartesian",
      domain: [min, max],
      points,
      x: grid,
      curves,
      sampleMs: now() - started,
    };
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
          fail(
            "static",
            "E203",
            span,
            t("adapter.parallelArity", { actual: args.length }),
          );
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
        if (matrix.tag !== "matrix") fail("type", "E301", span, t("adapter.matrixExpectsList"));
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
      case "plot":
        return this.plotBuiltin("cartesian", args, spans, span);
      case "bode":
        return this.plotBuiltin("bode", args, spans, span);
      case "plot3d":
        return this.plotGridBuiltin("surface3d", args, spans, span);
      case "contour":
        return this.plotGridBuiltin("contour", args, spans, span);
      case "polar":
        return this.plotPolarBuiltin(args, spans, span);
      case "sum":
        return this.sum(args, spans, span);
      case "solve":
        return this.solve(args, spans, span);
      case "solve_inequality":
        return this.solveInequality(args, spans, span);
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
            t("adapter.matrixSingular"),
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
        return { kind: "expr", expr: this.integer(this.matrixRank(matrix.mat)) };
      }
      case "transpose": {
        const matrix = this.matrixArg(args[0]!, spans[0] ?? span);
        const mat = this.matrixTranspose(matrix.mat);
        return { kind: "matrix", mat, rows: mat.rows, cols: mat.cols };
      }
      case "nullspace": {
        const matrix = this.matrixArg(args[0]!, spans[0] ?? span);
        return listOf(
          this.matrixNullspace(matrix.mat).map((mat) => ({
            kind: "matrix",
            mat,
            rows: mat.rows,
            cols: mat.cols,
          })),
        );
      }
      case "trace": {
        const matrix = this.matrixArg(args[0]!, spans[0] ?? span);
        this.requireSquare(matrix, spans[0] ?? span, "trace");
        return { kind: "expr", expr: this.matrixTrace(matrix.mat) };
      }
      case "row_join": {
        const left = this.matrixArg(args[0]!, spans[0] ?? span);
        const right = this.matrixArg(args[1]!, spans[1] ?? span);
        if (left.rows !== right.rows) {
          fail(
            "domain",
            "E403",
            spans[1] ?? span,
            t("adapter.matrixRowJoinShape", { leftRows: left.rows, rightRows: right.rows }),
          );
        }
        const mat = this.matrixRowJoin(left.mat, right.mat);
        return { kind: "matrix", mat, rows: mat.rows, cols: mat.cols };
      }
      case "col_join": {
        const left = this.matrixArg(args[0]!, spans[0] ?? span);
        const right = this.matrixArg(args[1]!, spans[1] ?? span);
        if (left.cols !== right.cols) {
          fail(
            "domain",
            "E403",
            spans[1] ?? span,
            t("adapter.matrixColJoinShape", { leftCols: left.cols, rightCols: right.cols }),
          );
        }
        const mat = this.matrixColJoin(left.mat, right.mat);
        return { kind: "matrix", mat, rows: mat.rows, cols: mat.cols };
      }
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
        if (text.kind !== "string") {
          fail("type", "E301", spans[0] ?? span, t("adapter.fromLatexExpectsString"));
        }
        const checked = this.ctx.fromLatexChecked(text.value);
        try {
          const parsed = checked.expr;
          if (!checked.ok || parsed === undefined) {
            const err = checked.error;
            const detail = err?.message;
            err?.free();
            fail(
              "engine",
              "E503",
              spans[0] ?? span,
              t("adapter.fromLatexParseFailed"),
              detail,
            );
          }
          if (parsed.isRelation()) {
            const op = parsed.relOp();
            const lhs = parsed.lhs();
            const rhs = parsed.rhs();
            if (op === "eq") {
              return { kind: "equation", lhs, rhs };
            }
            const mappedOp = REL_OP_FROM_WASM[op ?? ""];
            if (mappedOp !== undefined) {
              return { kind: "inequality", op: mappedOp, lhs, rhs };
            }
          }
          return { kind: "expr", expr: parsed };
        } finally {
          checked.free();
        }
      }
      case "piecewise":
        return this.piecewise(args, spans, span);
      case "count_ops": {
        const expr = coerceExpr(args[0]!, this, spans[0] ?? span, 0);
        return { kind: "expr", expr: this.integer(expr.expr.countOps()) };
      }
      case "latex": {
        const formatted = formatValue(args[0]!, this, this.mode);
        return { kind: "string", value: formatted.latex };
      }
      case "lhs":
      case "rhs": {
        const value = args[0]!;
        if (value.kind !== "equation" && value.kind !== "inequality") {
          fail("type", "E301", spans[0] ?? span, t("adapter.relationExpected", { name }));
        }
        return { kind: "expr", expr: name === "lhs" ? value.lhs : value.rhs };
      }
      default:
        fail(
          "engine",
          "E503",
          span,
          t("adapter.builtinNotImplemented", { name }),
          t("adapter.builtinNotImplementedHint"),
        );
    }
  }

  private requireSquare(matrix: MatrixValue, span: Span, operation: string): void {
    if (matrix.rows !== matrix.cols) {
      fail(
        "domain",
        "E403",
        span,
        t("adapter.requireSquare", { operation, rows: matrix.rows, cols: matrix.cols }),
        t("adapter.requireSquareHint"),
      );
    }
  }

  private matrixArg(value: ZymValue, span: Span): MatrixValue {
    const matrix = coerceArg(value, "Matrix", this, span, 0);
    if (matrix.tag !== "matrix") fail("type", "E301", span, t("adapter.expectsMatrix"));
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
          t("adapter.transformUnsupported", { operation }),
          t("adapter.transformUnsupportedHint"),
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
      if (dir.tag !== "enum") {
        fail("type", "E301", spans[3] ?? span, t("adapter.limitDirection"));
      }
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
    const display = this.seriesDisplay(
      name,
      expr.expr,
      asExpr(variable),
      point,
      order,
      result,
    );
    return { kind: "expr", expr: result, ...(display === null ? {} : { series: display }) };
  }

  /**
   * Builds the ascending-term presentation used by `formatValue`.
   *
   * `seriesTerms` is a plain polynomial, so shifting `x → u + x₀` and asking
   * for `polyCoeffs(u)` yields exact coefficients by power. Terms are then
   * rebuilt as `cₖ·(x - x₀)^k` in ascending order; the `O(·)` remainder is
   * extracted from the engine's own rendering so its content stays exact.
   */
  private seriesDisplay(
    name: string,
    source: ZymExpr,
    variable: ZymExpr,
    point: ZymExpr | undefined,
    order: number,
    rendered: ZymExpr,
  ): SeriesDisplay | null {
    const center = point ?? this.integer(0);
    // `series` keeps terms strictly below its O(·) order; `series_terms`
    // expands through the requested degree.
    const degree = name === "series" ? Math.max(0, order - 1) : Math.max(0, order);
    try {
      const terms = source.seriesTerms(variable, center, degree);
      // `MathJax`/Zym printers normalise differently, so coefficients are
      // computed in a shifted variable to also support x₀ ≠ 0.
      const shiftedSymbol = this.ctx.freshSymbol("__zym_series_u");
      const shifted = terms.subs([variable], [shiftedSymbol.add(center)]).expand();
      const descending = shifted.polyCoeffs(shiftedSymbol);
      const ascending = [...descending].reverse();
      const base = variable.sub(center);
      const displayed: SeriesDisplay["terms"][number][] = [];
      ascending.forEach((coefficient, power) => {
        if (coefficient.isZeroSymbolic()) return;
        const exponent = power === 0 ? this.integer(1) : base.pow(this.integer(power));
        const term = coefficient.mul(exponent);
        let latex = this.exprLatex(term);
        let infix = this.exprInfix(term, this.mode);
        let negative = false;
        if (/^-\s*/u.test(latex)) {
          negative = true;
          latex = latex.replace(/^-\s*/u, "");
        }
        if (/^-\s*/u.test(infix)) {
          negative = true;
          infix = infix.replace(/^-\s*/u, "");
        }
        displayed.push({ latex, infix, negative });
      });

      let remainderLatex: string | null = null;
      let remainderInfix: string | null = null;
      if (name === "series") {
        remainderLatex = extractRemainderLatex(this.exprLatex(rendered));
        remainderInfix = extractRemainderInfix(this.exprInfix(rendered, this.mode));
      }
      if (displayed.length === 0 && remainderLatex === null) return null;
      return {
        terms: displayed,
        remainderLatex,
        remainderInfix,
      };
    } catch {
      // Laurent series, non-polynomial remainders (log at 0, …) and other
      // shapes simply keep the engine's own ordering.
      return null;
    }
  }

  // ── plot / bode ─────────────────────────────────────────────────────────

  private plotBuiltin(
    plotType: "cartesian" | "bode",
    args: readonly ZymValue[],
    spans: readonly Span[],
    span: Span,
  ): ZymValue {
    const isBode = plotType === "bode";
    if (args.length < 2) {
      fail(
        "static",
        "E203",
        span,
        t("analyzer.wrongArity", {
          name: isBode ? "bode" : "plot",
          expected: isBode ? "2–5" : "2–5",
          actual: args.length,
        }),
        t("analyzer.signatureHint", {
          signatures: isBode
            ? "bode(target, s, fmin=10, fmax=1e6, params={})"
            : "plot(target, x, xmin=-10, xmax=10, params={})",
        }),
      );
    }

    const target = args[0]!;
    const curveValues = target.kind === "list" ? target.items : [target];
    if (curveValues.length === 0) {
      fail("type", "E301", spans[0] ?? span, t("adapter.plotNeedsCurve"));
    }
    const curveExprs = curveValues.map(
      (value, index) => coerceExpr(value, this, spans[0] ?? span, index).expr,
    );

    const variable = coerceBindSymbol(args[1]!, this, spans[1] ?? span, 1);
    const varName = variable.name;

    const minExpr =
      args.length >= 3 ? coerceExpr(args[2]!, this, spans[2] ?? span, 2).expr : undefined;
    const maxExpr =
      args.length >= 4 ? coerceExpr(args[3]!, this, spans[3] ?? span, 3).expr : undefined;
    const min = minExpr === undefined
      ? (isBode ? 10 : -10)
      : this.numericFloat(minExpr, spans[2] ?? span, isBode ? "fmin" : "xmin");
    const max = maxExpr === undefined
      ? (isBode ? 1e6 : 10)
      : this.numericFloat(maxExpr, spans[3] ?? span, isBode ? "fmax" : "xmax");
    if (!Number.isFinite(min) || !Number.isFinite(max) || min >= max) {
      fail(
        "domain",
        "E403",
        spans[2] ?? span,
        t("adapter.plotDomainInvalidRange", {
          min: formatNumber(min),
          max: formatNumber(max),
        }),
        isBode ? t("adapter.plotBodeDomainHint") : t("adapter.plotDomainHint"),
      );
    }
    if (isBode && min <= 0) {
      fail("domain", "E403", spans[2] ?? span, t("adapter.plotBodePositive"));
    }

    const provided = new Map<string, number>();
    if (args.length >= 5) {
      const dict = coerceDict(args[4]!, this, spans[4] ?? span, 4);
      for (const entry of dict.entries) {
        const key = plotParamName(entry.key);
        if (key === null) {
          fail("type", "E301", spans[4] ?? span, t("adapter.plotParamKey"));
        }
        const value = coerceExpr(entry.val, this, spans[4] ?? span, 4).expr;
        provided.set(key, this.numericFloat(value, spans[4] ?? span, key));
      }
    }

    const freeNames = new Set<string>();
    for (const curve of curveExprs) {
      for (const symbol of curve.freeSymbols()) {
        const name = symbol.toString();
        if (name === varName) continue;
        // In math mode these are interned constants, never free symbols; the
        // guard keeps a circuit-mode `i` (a real current symbol) out of the
        // constant filter below.
        if (this.mode !== "circuit" && PLOT_CONSTANT_NAMES.has(name)) continue;
        freeNames.add(name);
      }
    }
    const paramNames = [...freeNames].sort((left, right) => left.localeCompare(right));
    const params: PlotParam[] = paramNames.map((name) => {
      const supplied = provided.get(name);
      if (isBode) {
        const initial = supplied ?? bodeDeviceDefault(name) ?? 1;
        const value = Number.isFinite(initial) && initial > 0 ? initial : 1;
        return {
          name,
          value,
          min: value / 100,
          max: value * 100,
          scale: "log",
        };
      }
      const value = supplied ?? 1;
      let low = -5;
      let high = 5;
      if (value < low || value > high) {
        const reach = Math.max(5, Math.abs(value) * 1.5);
        low = -reach;
        high = reach;
      }
      return { name, value, min: low, max: high, scale: "linear" };
    });

    const paramSymbols = params.map((param) => this.symbol(param.name));
    const compileStarted = now();
    let program: ZymCompiledProgram;
    try {
      program = this.zym.compile(curveExprs, [variable.expr], paramSymbols);
    } catch (error) {
      fail(
        "engine",
        "E503",
        spans[0] ?? span,
        t("adapter.plotCompileFailed", { kind: isBode ? "bode" : "plot" }),
        `${error instanceof Error ? error.message : String(error)}；${t("adapter.plotCompileHint")}`,
      );
    }
    const compileMs = now() - compileStarted;

    let session: ZymSweepSession;
    try {
      session = isBode
        ? program.createComplexSoaSession(PLOT_POINTS)
        : program.createRealSession(PLOT_POINTS);
    } catch (error) {
      try {
        program.free();
      } catch {
        // Already gone.
      }
      fail(
        "engine",
        "E503",
        spans[0] ?? span,
        t("adapter.plotSampleFailed", { kind: isBode ? "bode" : "plot" }),
        error instanceof Error ? error.message : String(error),
      );
    }

    this.plotCounter += 1;
    const plotId = `${isBode ? "bode" : "plot"}-${this.plotCounter}`;
    const handle: PlotHandle = {
      plotId,
      plotType,
      varName,
      domain: [min, max],
      paramNames,
      program,
      session,
      points: PLOT_POINTS,
      outputs: curveExprs.length,
    };
    this.activePlots.set(plotId, handle);

    let initialData: PlotSamplePayload;
    try {
      initialData = this.samplePlot({
        plotId,
        domain: [min, max],
        params: Object.fromEntries(params.map((param) => [param.name, param.value])),
        points: PLOT_POINTS,
      });
    } catch (error) {
      this.activePlots.delete(plotId);
      try {
        session.close();
        session.free();
        program.free();
      } catch {
        // Already gone.
      }
      fail(
        "engine",
        "E503",
        spans[0] ?? span,
        t("adapter.plotSampleFailed", { kind: isBode ? "bode" : "plot" }),
        error instanceof Error ? error.message : String(error),
      );
    }

    const curves: PlotCurve[] = curveExprs.map((curve, index) => ({
      label: this.exprInfix(curve, this.mode),
      latex: this.exprLatex(curve),
      colorIdx: index,
    }));

    const value: PlotValue = {
      kind: "plot",
      plotId,
      plotType,
      varName,
      domain: [min, max],
      curves,
      params,
      initialData,
      backendLabel: handle.session.jitActive ? "Zym JIT" : "Zym Sweep",
      compileMs,
      sampleMs: initialData.sampleMs,
    };
    return value;
  }

  // ── plot3d / polar / contour ────────────────────────────────────────────

  private plotGridBuiltin(
    plotType: GridPlotType,
    args: readonly ZymValue[],
    spans: readonly Span[],
    span: Span,
  ): ZymValue {
    const name = plotType === "surface3d" ? "plot3d" : "contour";
    const short = args.length === 3 || args.length === 4;
    const full = args.length === 7 || args.length === 8;
    if (!short && !full) {
      fail(
        "static",
        "E203",
        span,
        t("analyzer.wrongArity", {
          name,
          expected: "3–4 或 7–8",
          actual: args.length,
        }),
        t("analyzer.signatureHint", {
          signatures:
            plotType === "surface3d"
              ? "plot3d(f, x, y, params={}) 或 plot3d(f, x, xmin, xmax, y, ymin, ymax, params={})"
              : "contour(f, x, y, params={}) 或 contour(f, x, xmin, xmax, y, ymin, ymax, params={})",
        }),
      );
    }

    const expression = coerceExpr(args[0]!, this, spans[0] ?? span, 0).expr;
    let x: ReturnType<typeof coerceBindSymbol>;
    let y: ReturnType<typeof coerceBindSymbol>;
    let xmin = -5;
    let xmax = 5;
    let ymin = -5;
    let ymax = 5;
    let dictIndex: number | undefined;
    if (short) {
      x = coerceBindSymbol(args[1]!, this, spans[1] ?? span, 1);
      y = coerceBindSymbol(args[2]!, this, spans[2] ?? span, 2);
      dictIndex = args.length >= 4 ? 3 : undefined;
    } else {
      x = coerceBindSymbol(args[1]!, this, spans[1] ?? span, 1);
      const xminExpr = coerceExpr(args[2]!, this, spans[2] ?? span, 2).expr;
      const xmaxExpr = coerceExpr(args[3]!, this, spans[3] ?? span, 3).expr;
      y = coerceBindSymbol(args[4]!, this, spans[4] ?? span, 4);
      const yminExpr = coerceExpr(args[5]!, this, spans[5] ?? span, 5).expr;
      const ymaxExpr = coerceExpr(args[6]!, this, spans[6] ?? span, 6).expr;
      xmin = this.numericFloat(xminExpr, spans[2] ?? span, "xmin");
      xmax = this.numericFloat(xmaxExpr, spans[3] ?? span, "xmax");
      ymin = this.numericFloat(yminExpr, spans[5] ?? span, "ymin");
      ymax = this.numericFloat(ymaxExpr, spans[6] ?? span, "ymax");
      dictIndex = args.length >= 8 ? 7 : undefined;
    }
    if (x.name === y.name) {
      fail("type", "E301", spans[2] ?? span, t("adapter.plotVarsDistinct"));
    }
    if (!Number.isFinite(xmin) || !Number.isFinite(xmax) || xmin >= xmax) {
      fail(
        "domain",
        "E403",
        spans[2] ?? span,
        t("adapter.plotDomainInvalidRange", { min: formatNumber(xmin), max: formatNumber(xmax) }),
        t("adapter.plotDomainHint"),
      );
    }
    if (!Number.isFinite(ymin) || !Number.isFinite(ymax) || ymin >= ymax) {
      fail(
        "domain",
        "E403",
        spans[5] ?? span,
        t("adapter.plotDomainInvalidRange", { min: formatNumber(ymin), max: formatNumber(ymax) }),
        t("adapter.plotDomainHint"),
      );
    }

    const provided = this.readPlotParams(dictIndex === undefined ? undefined : args[dictIndex], spans[dictIndex ?? 0] ?? span, dictIndex ?? 0);
    const paramNames = this.collectPlotParams([expression], [x.name, y.name]);
    const params = this.makePlotParams(paramNames, provided, false);
    const grid = this.makePlotGrid(xmin, xmax, ymin, ymax);

    return this.createPlotValue({
      plotType,
      varName: x.name,
      varNameY: y.name,
      domain: [xmin, xmax],
      domainY: [ymin, ymax],
      curveExprs: [expression],
      vars: [x.expr, y.expr],
      paramNames,
      params,
      points: grid.nx * grid.ny,
      complex: false,
      grid,
      span,
      kindLabel: name,
    });
  }

  private plotPolarBuiltin(
    args: readonly ZymValue[],
    spans: readonly Span[],
    span: Span,
  ): ZymValue {
    if (args.length < 2 || args.length > 5) {
      fail(
        "static",
        "E203",
        span,
        t("analyzer.wrongArity", { name: "polar", expected: "2–5", actual: args.length }),
        t("analyzer.signatureHint", {
          signatures: "polar(target, theta, tmin=0, tmax=2*pi, params={})",
        }),
      );
    }
    const target = args[0]!;
    const curveValues = target.kind === "list" ? target.items : [target];
    if (curveValues.length === 0) {
      fail("type", "E301", spans[0] ?? span, t("adapter.plotNeedsCurve"));
    }
    const curveExprs = curveValues.map(
      (value, index) => coerceExpr(value, this, spans[0] ?? span, index).expr,
    );
    const theta = coerceBindSymbol(args[1]!, this, spans[1] ?? span, 1);
    const min = args.length >= 3
      ? this.numericFloat(coerceExpr(args[2]!, this, spans[2] ?? span, 2).expr, spans[2] ?? span, "tmin")
      : 0;
    const max = args.length >= 4
      ? this.numericFloat(coerceExpr(args[3]!, this, spans[3] ?? span, 3).expr, spans[3] ?? span, "tmax")
      : 2 * Math.PI;
    if (!Number.isFinite(min) || !Number.isFinite(max) || min >= max) {
      fail(
        "domain",
        "E403",
        spans[2] ?? span,
        t("adapter.plotDomainInvalidRange", { min: formatNumber(min), max: formatNumber(max) }),
        t("adapter.plotDomainHint"),
      );
    }
    const provided = this.readPlotParams(
      args.length >= 5 ? args[4] : undefined,
      spans[4] ?? span,
      4,
    );
    const paramNames = this.collectPlotParams(curveExprs, [theta.name]);
    const params = this.makePlotParams(paramNames, provided, false);
    return this.createPlotValue({
      plotType: "polar",
      varName: theta.name,
      domain: [min, max],
      curveExprs,
      vars: [theta.expr],
      paramNames,
      params,
      points: POLAR_POINTS,
      complex: false,
      span,
      kindLabel: "polar",
    });
  }

  private readPlotParams(
    value: ZymValue | undefined,
    span: Span,
    index: number,
  ): Map<string, number> {
    const provided = new Map<string, number>();
    if (value === undefined) return provided;
    const dict = coerceDict(value, this, span, index);
    for (const entry of dict.entries) {
      const key = plotParamName(entry.key);
      if (key === null) {
        fail("type", "E301", span, t("adapter.plotParamKey"));
      }
      const initial = coerceExpr(entry.val, this, span, index).expr;
      provided.set(key, this.numericFloat(initial, span, key));
    }
    return provided;
  }

  private collectPlotParams(
    curves: readonly ZymExpr[],
    excluded: readonly string[],
  ): string[] {
    const skip = new Set(excluded);
    const names = new Set<string>();
    for (const curve of curves) {
      for (const symbol of curve.freeSymbols()) {
        const name = symbol.toString();
        if (skip.has(name)) continue;
        if (this.mode !== "circuit" && PLOT_CONSTANT_NAMES.has(name)) continue;
        names.add(name);
      }
    }
    return [...names].sort((left, right) => left.localeCompare(right));
  }

  private makePlotParams(
    names: readonly string[],
    provided: ReadonlyMap<string, number>,
    bode: boolean,
  ): PlotParam[] {
    return names.map((name) => {
      const supplied = provided.get(name);
      if (bode) {
        const initial = supplied ?? bodeDeviceDefault(name) ?? 1;
        const value = Number.isFinite(initial) && initial > 0 ? initial : 1;
        return { name, value, min: value / 100, max: value * 100, scale: "log" as const };
      }
      const value = supplied ?? 1;
      let low = -5;
      let high = 5;
      if (value < low || value > high) {
        const reach = Math.max(5, Math.abs(value) * 1.5);
        low = -reach;
        high = reach;
      }
      return { name, value, min: low, max: high, scale: "linear" as const };
    });
  }

  private makePlotGrid(
    xmin: number,
    xmax: number,
    ymin: number,
    ymax: number,
    side: number = GRID_SIDE,
  ): PlotGrid {
    const nx = side;
    const ny = side;
    const xs = new Float64Array(nx);
    const ys = new Float64Array(ny);
    for (let index = 0; index < nx; index += 1) {
      xs[index] = xmin + ((xmax - xmin) * index) / (nx - 1);
    }
    for (let index = 0; index < ny; index += 1) {
      ys[index] = ymin + ((ymax - ymin) * index) / (ny - 1);
    }
    const xGrid = new Float64Array(nx * ny);
    const yGrid = new Float64Array(nx * ny);
    for (let iy = 0; iy < ny; iy += 1) {
      for (let ix = 0; ix < nx; ix += 1) {
        const offset = iy * nx + ix;
        xGrid[offset] = xs[ix]!;
        yGrid[offset] = ys[iy]!;
      }
    }
    return { xs, ys, xGrid, yGrid, nx, ny };
  }

  private createPlotValue(options: {
    plotType: PlotType;
    varName: string;
    varNameY?: string;
    domain: readonly [number, number];
    domainY?: readonly [number, number];
    curveExprs: readonly ZymExpr[];
    vars: readonly ZymExpr[];
    paramNames: readonly string[];
    params: readonly PlotParam[];
    points: number;
    complex: boolean;
    grid?: PlotGrid;
    span: Span;
    kindLabel: string;
  }): PlotValue {
    const paramSymbols = options.paramNames.map((name) => this.symbol(name));
    const compileStarted = now();
    let program: ZymCompiledProgram;
    try {
      program = this.zym.compile([...options.curveExprs], [...options.vars], paramSymbols);
    } catch (error) {
      fail(
        "engine",
        "E503",
        options.span,
        t("adapter.plotCompileFailed", { kind: options.kindLabel }),
        `${error instanceof Error ? error.message : String(error)}；${t("adapter.plotCompileHint")}`,
      );
    }
    const compileMs = now() - compileStarted;

    let session: ZymSweepSession;
    try {
      session = options.complex
        ? program.createComplexSoaSession(options.points)
        : program.createRealSession(options.points);
    } catch (error) {
      try {
        program.free();
      } catch {
        // Already gone.
      }
      fail(
        "engine",
        "E503",
        options.span,
        t("adapter.plotSampleFailed", { kind: options.kindLabel }),
        error instanceof Error ? error.message : String(error),
      );
    }

    this.plotCounter += 1;
    const plotId = `${options.plotType}-${this.plotCounter}`;
    const handle: PlotHandle = {
      plotId,
      plotType: options.plotType,
      varName: options.varName,
      ...(options.varNameY === undefined ? {} : { varNameY: options.varNameY }),
      domain: options.domain,
      ...(options.domainY === undefined ? {} : { domainY: options.domainY }),
      paramNames: options.paramNames,
      program,
      session,
      points: options.points,
      outputs: options.curveExprs.length,
      ...(options.grid === undefined ? {} : { grid: options.grid }),
    };
    this.activePlots.set(plotId, handle);

    let initialData: PlotSamplePayload;
    try {
      initialData = this.samplePlot({
        plotId,
        domain: options.domain,
        params: Object.fromEntries(options.params.map((param) => [param.name, param.value])),
        points: options.points,
      });
    } catch (error) {
      this.activePlots.delete(plotId);
      try {
        session.close();
        session.free();
        program.free();
      } catch {
        // Already gone.
      }
      fail(
        "engine",
        "E503",
        options.span,
        t("adapter.plotSampleFailed", { kind: options.kindLabel }),
        error instanceof Error ? error.message : String(error),
      );
    }

    const curves: PlotCurve[] = options.curveExprs.map((curve, index) => ({
      label: this.exprInfix(curve, this.mode),
      latex: this.exprLatex(curve),
      colorIdx: index,
    }));
    return {
      kind: "plot",
      plotId,
      plotType: options.plotType,
      varName: options.varName,
      ...(options.varNameY === undefined ? {} : { varNameY: options.varNameY }),
      domain: options.domain,
      ...(options.domainY === undefined ? {} : { domainY: options.domainY }),
      curves,
      params: options.params,
      initialData,
      backendLabel: handle.session.jitActive ? "Zym JIT" : "Zym Sweep",
      compileMs,
      sampleMs: initialData.sampleMs,
    };
  }

  private createPlotSession(handle: PlotHandle, points: number): ZymSweepSession {
    if (handle.plotType === "bode") {
      return handle.program.createComplexSoaSession(points);
    }
    return handle.program.createRealSession(points);
  }

  /**
   * Converts a numeric bound / parameter initial value to `f64`.
   *
   * Exact rationals avoid a compile; everything else (π, 2π, 1e6) goes through
   * a one-point real compile, which is the engine's own numeric evaluator.
   */
  private numericFloat(expr: ZymExpr, span: Span, name: string): number {
    const rational = this.exprAsRational(expr);
    if (rational !== null) {
      const value = Number(rational[0]) / Number(rational[1]);
      if (Number.isFinite(value)) return value;
    }
    try {
      const program = this.zym.compile([expr], [], []);
      try {
        const values = program.evalReal(new Float64Array(0), 1, null);
        const value = values[0];
        if (value !== undefined && Number.isFinite(value)) return value;
      } finally {
        program.free();
      }
    } catch {
      // Fall through to the diagnostic below.
    }
    fail(
      "type",
      "E301",
      span,
      t("adapter.plotBoundNumeric", { name }),
      t("adapter.plotBoundNumericHint"),
    );
  }

  private sum(args: readonly ZymValue[], spans: readonly Span[], span: Span): ZymValue {
    const expr = coerceExpr(args[0]!, this, spans[0] ?? span, 0);
    const variable = coerceSignatureByIndex("sum", args, spans, this, 1);
    const lo = coerceExpr(args[2]!, this, spans[2] ?? span, 2);
    const hi = coerceExpr(args[3]!, this, spans[3] ?? span, 3);
    return { kind: "expr", expr: expr.expr.summation(asExpr(variable), lo.expr, hi.expr) };
  }

  private relationExpr(
    op: "==" | InequalityOperator,
    lhs: ZymExpr,
    rhs: ZymExpr,
  ): ZymExpr {
    switch (op) {
      case "==":
        return this.ctx.eq(lhs, rhs);
      case "!=":
        return this.ctx.ne(lhs, rhs);
      case "<":
        return this.ctx.lt(lhs, rhs);
      case "<=":
        return this.ctx.le(lhs, rhs);
      case ">":
        return this.ctx.gt(lhs, rhs);
      case ">=":
        return this.ctx.ge(lhs, rhs);
    }
  }

  private solve(args: readonly ZymValue[], spans: readonly Span[], span: Span): ZymValue {
    if (args[0]!.kind === "list") {
      return this.solveSystem(args, spans, span);
    }
    if (args[0]!.kind === "inequality") {
      const variable = coerceSignatureByIndex("solve", args, spans, this, 1);
      const rel = this.relationExpr(args[0]!.op, args[0]!.lhs, args[0]!.rhs);
      return { kind: "expr", expr: this.ctx.solveInequality(rel, asExpr(variable)) };
    }
    const target = coerceArg(args[0]!, "ZeroExpr", this, spans[0] ?? span, 0);
    const variable = coerceSignatureByIndex("solve", args, spans, this, 1);
    const solutions = asExpr(target).solve(asExpr(variable));
    return listOf(solutions.map((expr) => ({ kind: "expr", expr })));
  }

  private solveInequality(args: readonly ZymValue[], spans: readonly Span[], span: Span): ZymValue {
    const relation = coerceArg(args[0]!, "Relation", this, spans[0] ?? span, 0);
    if (relation.tag !== "relation") {
      fail("type", "E301", spans[0] ?? span, t("adapter.relationExpected", { name: "solve_inequality" }));
    }
    const variable = coerceSignatureByIndex("solve_inequality", args, spans, this, 1);
    const relExpr =
      relation.value.kind === "equation"
        ? this.ctx.eq(relation.value.lhs, relation.value.rhs)
        : this.relationExpr(relation.value.op, relation.value.lhs, relation.value.rhs);
    return { kind: "expr", expr: this.ctx.solveInequality(relExpr, asExpr(variable)) };
  }

  private piecewise(args: readonly ZymValue[], spans: readonly Span[], span: Span): ZymValue {
    const input = args[0];
    if (input === undefined || input.kind !== "list" || input.items.length === 0) {
      fail("type", "E301", spans[0] ?? span, t("adapter.piecewiseBranches"));
    }
    const branches: [ZymExpr, ZymExpr | boolean][] = [];
    for (const item of input.items) {
      if (item.kind !== "list" || item.items.length !== 2) {
        fail("type", "E301", spans[0] ?? span, t("adapter.piecewiseBranchPair"));
      }
      const branchExpr = coerceExpr(item.items[0]!, this, spans[0] ?? span, 0).expr;
      const cond = item.items[1]!;
      let branchCond: ZymExpr | boolean;
      if (cond.kind === "bool" && cond.value !== null) {
        branchCond = cond.value;
      } else if (cond.kind === "equation") {
        branchCond = this.ctx.eq(cond.lhs, cond.rhs);
      } else if (cond.kind === "inequality") {
        branchCond = this.relationExpr(cond.op, cond.lhs, cond.rhs);
      } else if (cond.kind === "expr" || cond.kind === "symbol") {
        branchCond = cond.expr;
      } else {
        fail("type", "E301", spans[0] ?? span, t("adapter.piecewiseCondition"));
      }
      branches.push([branchExpr, branchCond]);
    }
    return { kind: "expr", expr: this.ctx.piecewise(branches) };
  }

  private solveSystem(args: readonly ZymValue[], spans: readonly Span[], span: Span): ZymValue {
    const equations = coerceArg(args[0]!, { kind: "list", elem: "ZeroExpr" }, this, spans[0] ?? span, 0);
    const variables = coerceArg(args[1]!, { kind: "list", elem: "BindSymbol" }, this, spans[1] ?? span, 1);
    if (equations.tag !== "list" || variables.tag !== "list") {
      fail("type", "E301", span, t("adapter.solveSystemExpectsLists"));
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
      fail("type", "E301", span, t("adapter.solveParametricExpectsLists"));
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
      fail("type", "E301", span, t("adapter.groebnerExpectsLists"));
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
      if (orderValue.tag !== "enum") {
        fail("type", "E301", spans[2] ?? span, t("adapter.groebnerOrderInvalid"));
      }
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

  private intNormalForm(
    name: "hnf" | "snf" | "lll",
    args: readonly ZymValue[],
    spans: readonly Span[],
    span: Span,
  ): ZymValue {
    const coerced = coerceArg(args[0]!, "IntMatrix", this, spans[0] ?? span, 0);
    if (coerced.tag !== "intmatrix") fail("type", "E301", span, t("adapter.expectsIntMatrix"));
    const intMatrix = new this.zym.ZymIntMatrix(coerced.ints.map((row) => row.map(String)));
    const parts =
      name === "hnf"
        ? intMatrix.hnfParts()
        : name === "snf"
          ? intMatrix.snfParts()
          : intMatrix.lllParts();
    const first = parts[0];
    if (first === undefined) fail("engine", "E501", span, t("adapter.noResult", { name }));
    const rows = first.tolist() as unknown as bigint[][];
    const symbolic = rows.map((row) => row.map((entry) => this.integer(BigInt(entry))));
    const mat = this.matrixFromRows(symbolic);
    return { kind: "matrix", mat, rows: symbolic.length, cols: symbolic[0]?.length ?? 0 };
  }

  private subs(args: readonly ZymValue[], spans: readonly Span[], span: Span): ZymValue {
    const target = args[0]!;
    if (args.length === 2) {
      const dict = coerceArg(args[1]!, "DictExpr", this, spans[1] ?? span, 1);
      if (dict.tag !== "dict") fail("type", "E301", span, t("adapter.subsExpectsDict"));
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
    if (dict.tag !== "dict") fail("type", "E301", span, t("adapter.xreplaceExpectsDict"));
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
        fail("type", "E301", { start: 0, end: 0 }, t("adapter.numericUnsupported"));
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
          "zero",
        ],
      },
      this,
      spans[1] ?? span,
      1,
    );
    if (predicate.tag !== "enum") fail("type", "E301", span, t("adapter.askExpectsPredicate"));
    return { kind: "bool", value: this.ask(expr.expr, predicate.value) };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Small helpers
// ─────────────────────────────────────────────────────────────────────────────

const REL_OP_FROM_WASM: Readonly<Record<string, InequalityOperator>> = {
  ne: "!=",
  lt: "<",
  le: "<=",
  gt: ">",
  ge: ">=",
};

function listOf(items: readonly ZymValue[]): ZymValue {
  return { kind: "list", items };
}

/** Writes the request's slider values into the pinned parameter scalars. */
function writePlotParams(
  view: Float64Array,
  names: readonly string[],
  values: Readonly<Record<string, number>>,
): void {
  names.forEach((name, position) => {
    const value = values[name];
    if (value !== undefined && Number.isFinite(value)) view[position] = value;
  });
}

function formatNumber(value: number): string {
  if (!Number.isFinite(value)) return String(value);
  return Number.isInteger(value) ? String(value) : String(Number(value.toPrecision(6)));
}

/**
 * Symbol name behind a plot `params` dictionary key.
 *
 * Keys are ordinary expressions, so an identifier that happens to be bound
 * evaluates to its value. `origin` remembers the written name, which is what
 * `{a: 1, w: 3}` means even when `a` already has a value.
 */
function plotParamName(key: ZymValue): string | null {
  if ("origin" in key && key.origin !== undefined) return key.origin;
  if (key.kind === "symbol") return key.name;
  if (key.kind === "expr") {
    const symbols = key.expr.freeSymbols();
    const text = key.expr.toString();
    if (symbols.length === 1 && symbols[0]!.toString() === text) return text;
  }
  return null;
}

/** Extracts `\mathcal{O}\left(...\right)` from an engine LaTeX string. */
function extractRemainderLatex(latex: string): string | null {
  const marker = "\\mathcal{O}\\left(";
  const start = latex.indexOf(marker);
  if (start < 0) return null;
  let depth = 1;
  for (let index = start + marker.length; index < latex.length; index += 1) {
    const character = latex[index];
    if (character === "(") depth += 1;
    else if (character === ")") {
      depth -= 1;
      if (depth === 0) return latex.slice(start, index + 1);
    }
  }
  return null;
}

/** Extracts `O(...)` from an engine infix string. */
function extractRemainderInfix(infix: string): string | null {
  const marker = "O(";
  const start = infix.indexOf(marker);
  if (start < 0) return null;
  let depth = 1;
  for (let index = start + marker.length; index < infix.length; index += 1) {
    const character = infix[index];
    if (character === "(") depth += 1;
    else if (character === ")") {
      depth -= 1;
      if (depth === 0) return infix.slice(start, index + 1);
    }
  }
  return null;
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
  fail("type", "E301", span, t("adapter.dictKeyMustBeSymbol"), t("adapter.dictKeyMustBeSymbolHint"));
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
    fail(
      "engine",
      "E503",
      spans[index] ?? { start: 0, end: 0 },
      t("adapter.notInRegistry", { name }),
    );
  }
  let lastError: unknown = null;
  for (const signature of entry.signatures) {
    const range = signatureArity(signature);
    if (args.length < range.min || args.length > range.max) continue;
    try {
      const coerced = coerceSignature(signature, args, port, spans);
      const value = coerced[index];
      if (value === undefined) {
        fail(
          "static",
          "E203",
          spans[0] ?? { start: 0, end: 0 },
          t("adapter.missingParam", { name, index: index + 1 }),
        );
      }
      return value;
    } catch (error) {
      lastError = error;
    }
  }
  if (lastError instanceof DiagnosticError) throw lastError;
  fail(
    "static",
    "E203",
    spans[0] ?? { start: 0, end: 0 },
    t("adapter.argumentsMismatch", { name }),
  );
}

// Keep the type import referenced (documentation-only in the emitted JS).
export type { ZymEnginePort, ZymFactor, ZymMatrix, ZymValue };
