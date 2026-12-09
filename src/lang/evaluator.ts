/**
 * Big-step, call-by-value evaluator for ZymLang v2.0.
 *
 * The evaluator owns variables, history and closures. All symbolic operations
 * go through `ZymEnginePort`; it never parses text, splits statements with
 * regular expressions, or rebuilds source strings.
 */

import type {
  AssumeItem,
  Expr,
  Program,
  Statement,
} from "./ast.ts";
import {
  canonicalName,
  isReservedName,
  lookupBuiltin,
} from "./registry.ts";
import { t } from "../i18n";
import { fail, type Diagnostic, type Span } from "./span.ts";
import { applyBinary, applyRelation, applyUnary } from "./operators.ts";
import type {
  AssignmentInfo,
  DictEntryValue,
  FunctionValue,
  MatrixValue,
  Outcome,
  ZymEnginePort,
  ZymValue,
} from "./types.ts";
import type { ReplMode } from "./ast.ts";

export const MAX_CALL_DEPTH = 64;

export interface AssumptionChange {
  readonly symbol: string;
  readonly predicates: readonly string[];
  readonly applied: boolean;
  readonly unsupported: readonly string[];
}

export interface EvalReport {
  readonly outcome: Outcome;
  /** Number of non-unit results recorded so far. */
  readonly historyDepth: number;
}

const RELATION_PREDICATE: Readonly<Record<string, string>> = {
  ">": "positive",
  ">=": "nonnegative",
  "<": "negative",
  "<=": "nonpositive",
  "!=": "nonzero",
};

/** The runtime session: environment + history + closures. */
export class Evaluator {
  private readonly port: ZymEnginePort;
  private readonly env = new Map<string, ZymValue>();
  private readonly history = new Map<number, ZymValue>();
  private lastValue: ZymValue | null = null;
  private callDepth = 0;

  constructor(port: ZymEnginePort) {
    this.port = port;
  }

  /** Current engine mode. */
  get mode(): ReplMode {
    return this.port.mode;
  }

  /** All user bindings, for the variables drawer. */
  bindings(): ReadonlyMap<string, ZymValue> {
    return this.env;
  }

  /** Non-unit results recorded so far. */
  historyDepth(): number {
    return this.history.size;
  }

  /** The value `_` currently refers to. */
  last(): ZymValue | null {
    return this.lastValue;
  }

  /** Resolves `_` / `_n` without evaluating. */
  historyValue(target: "last" | number): ZymValue | null {
    if (target === "last") return this.lastValue;
    return this.history.get(target) ?? null;
  }

  /** Resets variables, history and engine assumptions. */
  reset(): void {
    this.env.clear();
    this.history.clear();
    this.lastValue = null;
    this.callDepth = 0;
    this.port.rebuild();
  }

  /** Clears only history slots (the `clear` command). */
  clearHistory(): void {
    this.history.clear();
    this.lastValue = null;
  }

  /** Removes bindings but keeps assumptions. */
  deleteBindings(names: readonly string[]): { removed: string[]; missing: string[] } {
    const removed: string[] = [];
    const missing: string[] = [];
    for (const name of names) {
      if (this.env.delete(name)) removed.push(name);
      else missing.push(name);
    }
    return { removed, missing };
  }

  /** Evaluates one parsed program; returns the last statement's outcome. */
  evaluate(program: Program, seq: number): EvalReport {
    let outcome: Outcome = { status: "empty" };
    for (const statement of program.statements) {
      outcome = this.evalStatement(statement, seq);
    }
    return { outcome, historyDepth: this.history.size };
  }

  private record(seq: number, value: ZymValue): void {
    if (value.kind === "unit") return;
    this.history.set(seq, value);
    this.lastValue = value;
  }

  private evalStatement(statement: Statement, seq: number): Outcome {
    switch (statement.kind) {
      case "expr": {
        const value = this.evalExpr(statement.expr, this.env);
        this.record(seq, value);
        return { status: "value", value, assignment: null };
      }
      case "assign": {
        this.ensureAssignable(statement.name.name, statement.name.span, statement.name.escaped);
        const replaced = this.env.has(statement.name.name);
        const value = this.evalExpr(statement.value, this.env);
        this.env.set(statement.name.name, value);
        this.record(seq, value);
        return {
          status: "value",
          value,
          assignment: { name: statement.name.name, value, replaced } satisfies AssignmentInfo,
        };
      }
      case "fn_def": {
        this.ensureAssignable(statement.name.name, statement.name.span, statement.name.escaped);
        const seen = new Set<string>();
        for (const param of statement.params) {
          if (seen.has(param.name)) {
            fail(
              "type",
              "E203",
              param.span,
              t("evaluator.duplicateParam", { param: param.name }),
              t("evaluator.duplicateParamHint"),
            );
          }
          seen.add(param.name);
        }
        const closure = new Map(this.env);
        const value: FunctionValue = {
          kind: "function",
          name: statement.name.name,
          params: statement.params.map((param) => param.name),
          body: statement.body,
          closure,
        };
        // Recursion: the function can see itself inside its captured snapshot.
        closure.set(statement.name.name, value);
        this.env.set(statement.name.name, value);
        this.record(seq, value);
        return { status: "value", value, assignment: null };
      }
      case "meta":
        return this.evalMeta(statement.command);
      case "del": {
        const result = this.deleteBindings(statement.names.map((name) => name.name));
        return {
          status: "meta",
          meta: { kind: "del", removed: result.removed, missing: result.missing },
          unit: { kind: "unit", note: t("evaluator.note.bound") },
        };
      }
      case "mode": {
        this.port.setMode(statement.mode);
        return {
          status: "meta",
          meta: { kind: "mode", mode: statement.mode },
          unit: {
            kind: "unit",
            note: t("evaluator.note.mode", {
              mode:
                statement.mode === "circuit"
                  ? t("evaluator.mode.circuit")
                  : t("evaluator.mode.math"),
            }),
          },
        };
      }
      case "help":
        return {
          status: "meta",
          meta: { kind: "help", topic: statement.topic },
          unit: { kind: "unit", note: t("evaluator.note.help") },
        };
      case "assume":
        return this.evalAssume(statement.items);
      case "unassume": {
        const changes: AssumptionChange[] = [];
        for (const name of statement.names) {
          const removed = this.port.unassume(name.name);
          changes.push({
            symbol: name.name,
            predicates: removed,
            applied: false,
            unsupported: [],
          });
        }
        return {
          status: "assumption",
          changes,
          unit: { kind: "unit", note: t("evaluator.note.unassume") },
        };
      }
    }
  }

  private evalMeta(command: "reset" | "clear" | "vars"): Outcome {
    switch (command) {
      case "reset":
        this.reset();
        return { status: "meta", meta: { kind: "reset" }, unit: { kind: "unit" } };
      case "clear":
        this.clearHistory();
        return { status: "meta", meta: { kind: "clear" }, unit: { kind: "unit" } };
      case "vars":
        return { status: "meta", meta: { kind: "vars" }, unit: { kind: "unit" } };
    }
  }

  private evalAssume(items: readonly AssumeItem[]): Outcome {
    const changes: AssumptionChange[] = [];
    for (const item of items) {
      const name = item.symbol.name;
      const predicates: string[] =
        item.kind === "relation"
          ? [RELATION_PREDICATE[item.relation] ?? item.relation]
          : item.predicates.map((predicate) => predicate.name);
      const unsupported: string[] = [];
      let applied = true;
      for (const predicate of predicates) {
        const wroteEngine = this.port.assume(name, predicate);
        if (!wroteEngine) unsupported.push(predicate);
      }
      if (unsupported.length === predicates.length) applied = false;
      changes.push({ symbol: name, predicates, applied, unsupported });
    }
    return {
      status: "assumption",
      changes,
      unit: { kind: "unit", note: t("evaluator.note.assume") },
    };
  }

  private ensureAssignable(name: string, span: Span, escaped = false): void {
    if (!escaped && isReservedName(name, this.mode)) {
      const entry = lookupBuiltin(name);
      const kind =
        entry === undefined
          ? t("analyzer.kind.reserved")
          : entry.namespace === "function"
            ? t("analyzer.kind.builtinFunction")
            : entry.namespace === "constant"
              ? t("analyzer.kind.builtinConstant")
              : t("analyzer.kind.keyword");
      fail(
        "static",
        "E201",
        span,
        t("analyzer.cannotAssign", { name, kind }),
        t("analyzer.cannotAssignHint"),
      );
    }
  }

  // ── Expression evaluation ─────────────────────────────────────────────────

  private evalExpr(expr: Expr, env: ReadonlyMap<string, ZymValue>): ZymValue {
    switch (expr.kind) {
      case "number":
        return { kind: "expr", expr: this.port.fromDecimal(expr.raw) };
      case "string":
        return { kind: "string", value: expr.value };
      case "hist": {
        const value = this.historyValue(expr.target);
        if (value === null) {
          fail(
            "domain",
            "E401",
            expr.span,
            expr.target === "last"
              ? t("evaluator.noHistory")
              : t("evaluator.missingHistory", { target: expr.target }),
            t("evaluator.historyHint"),
          );
        }
        return value;
      }
      case "ident":
        return this.evalIdent(expr, env);
      case "group":
        return this.evalExpr(expr.expression, env);
      case "unary": {
        const operand = this.evalExpr(expr.operand, env);
        return applyUnary(expr.operator, operand, this.port, expr.span);
      }
      case "binary": {
        const left = this.evalExpr(expr.left, env);
        const right = this.evalExpr(expr.right, env);
        return applyBinary(expr.operator, left, right, this.port, expr.span);
      }
      case "relation": {
        const left = this.evalExpr(expr.left, env);
        const right = this.evalExpr(expr.right, env);
        return applyRelation(expr.operator, left, right, this.port, expr.span);
      }
      case "call":
        return this.evalCall(expr, env);
      case "member": {
        const object = this.evalExpr(expr.object, env);
        return this.evalMember(object, expr.property, expr.span);
      }
      case "index": {
        const object = this.evalExpr(expr.object, env);
        const indices = expr.indices.map((index) => this.evalExpr(index, env));
        return this.evalIndex(object, indices, expr.span);
      }
      case "list": {
        const items = expr.items.map((item) => this.evalExpr(item, env));
        const promoted = this.promoteMatrix(items);
        return promoted ?? { kind: "list", items };
      }
      case "dict": {
        const entries: DictEntryValue[] = expr.entries.map((entry) => ({
          key: this.evalExpr(entry.key, env),
          val: this.evalExpr(entry.value, env),
        }));
        return { kind: "dict", entries };
      }
    }
  }

  private evalIdent(
    expr: Extract<Expr, { kind: "ident" }>,
    env: ReadonlyMap<string, ZymValue>,
  ): ZymValue {
    const bound = env.get(expr.name);
    if (bound !== undefined) {
      if (bound.kind !== "symbol" && bound.origin === undefined) {
        return { ...bound, origin: expr.name };
      }
      return bound;
    }

    // Backtick-escaped names behave as ordinary symbols (they only opt out of
    // the reserved namespace), so look up the environment first.
    if (expr.escaped) {
      return { kind: "symbol", name: expr.name, expr: this.port.symbol(expr.name) };
    }

    if (expr.name === "true") return { kind: "bool", value: true };
    if (expr.name === "false") return { kind: "bool", value: false };

    const entry = lookupBuiltin(expr.name);
    if (entry !== undefined) {
      const released = entry.releasedInMode === this.mode && expr.name === entry.name;
      if (entry.namespace === "constant" && !released) {
        return { kind: "expr", expr: this.port.constant(canonicalName(expr.name)) };
      }
      if (entry.namespace === "function" || entry.namespace === "command") {
        fail(
          "static",
          "E202",
          expr.span,
          t("analyzer.builtinNotSymbol", {
            name: expr.name,
            kind:
              entry.namespace === "function"
                ? t("analyzer.kind.function")
                : t("analyzer.kind.keyword"),
          }),
          t("analyzer.builtinNotSymbolHint", { name: expr.name }),
        );
      }
      if (entry.namespace === "constant" && released) {
        return { kind: "symbol", name: expr.name, expr: this.port.symbol(expr.name) };
      }
    }

    return { kind: "symbol", name: expr.name, expr: this.port.symbol(expr.name) };
  }

  private evalCall(
    expr: Extract<Expr, { kind: "call" }>,
    env: ReadonlyMap<string, ZymValue>,
  ): ZymValue {
    const name = expr.callee.name;
    const bound = env.get(name);
    if (bound !== undefined && bound.kind === "function") {
      const args = expr.args.map((arg) => this.evalExpr(arg, env));
      return this.callUserFunction(bound, args, expr.span);
    }

    const entry = expr.callee.escaped ? undefined : lookupBuiltin(name);
    if (entry !== undefined && entry.namespace === "function") {
      const args = expr.args.map((arg) => this.evalExpr(arg, env));
      return this.port.callBuiltin(canonicalName(name), args, expr.argSpans);
    }

    if (entry !== undefined) {
      fail(
        "static",
        "E202",
        expr.span,
        t("evaluator.notCallable", { name }),
        t("analyzer.notCallableHint", { name }),
      );
    }

    fail(
      "static",
      "E202",
      expr.callee.span,
      t("evaluator.unknownFunction", { name }),
      t("evaluator.unknownFunctionHint", { name }),
    );
  }

  private callUserFunction(
    fn: FunctionValue,
    args: readonly ZymValue[],
    span: Span,
  ): ZymValue {
    if (args.length !== fn.params.length) {
      fail(
        "static",
        "E203",
        span,
        t("analyzer.wrongArity", {
          name: fn.name ?? t("analyzer.kind.function"),
          expected: fn.params.length,
          actual: args.length,
        }),
        t("evaluator.functionDefinition", {
          name: fn.name ?? "f",
          params: fn.params.join(", "),
        }),
      );
    }
    if (this.callDepth >= MAX_CALL_DEPTH) {
      fail(
        "domain",
        "E405",
        span,
        t("evaluator.recursionDepth", { depth: MAX_CALL_DEPTH }),
        t("evaluator.recursionDepthHint"),
      );
    }

    const child = new Map(fn.closure);
    fn.params.forEach((param, index) => child.set(param, args[index]!));

    this.callDepth += 1;
    try {
      return this.evalExpr(fn.body, child);
    } finally {
      this.callDepth -= 1;
    }
  }

  private evalMember(value: ZymValue, property: string, span: Span): ZymValue {
    if (value.kind === "equation" || value.kind === "inequality") {
      if (property === "lhs") return { kind: "expr", expr: value.lhs };
      if (property === "rhs") return { kind: "expr", expr: value.rhs };
      fail(
        "type",
        "E305",
        span,
        t("evaluator.relationMembers", {
          kind:
            value.kind === "equation"
              ? t("evaluator.kind.equation")
              : t("evaluator.kind.inequality"),
        }),
        t("evaluator.receivedMember", { property }),
      );
    }
    if (value.kind === "matrix") {
      if (property === "rows") return { kind: "expr", expr: this.port.integer(value.rows) };
      if (property === "cols") return { kind: "expr", expr: this.port.integer(value.cols) };
      if (property === "T") {
        const mat = this.port.matrixTranspose(value.mat);
        return { kind: "matrix", mat, rows: value.cols, cols: value.rows };
      }
      fail(
        "type",
        "E305",
        span,
        t("evaluator.matrixMembers", { property }),
        t("evaluator.matrixMembersHint"),
      );
    }
    if (value.kind === "list") {
      if (property === "len") {
        return { kind: "expr", expr: this.port.integer(value.items.length) };
      }
      fail("type", "E305", span, t("evaluator.listMembers", { property }), t("evaluator.listMembersHint"));
    }
    if (value.kind === "dict") {
      if (property === "len") {
        return { kind: "expr", expr: this.port.integer(value.entries.length) };
      }
      if (property === "keys") {
        return { kind: "list", items: value.entries.map((entry) => entry.key) };
      }
      if (property === "values") {
        return { kind: "list", items: value.entries.map((entry) => entry.val) };
      }
      fail(
        "type",
        "E305",
        span,
        t("evaluator.dictMembers", { property }),
        t("evaluator.dictMembersHint"),
      );
    }
    fail(
      "type",
      "E305",
      span,
      t("evaluator.noMembers", { property }),
      t("evaluator.noMembersHint"),
    );
  }

  private evalIndex(value: ZymValue, indices: readonly ZymValue[], span: Span): ZymValue {
    if (value.kind === "matrix") {
      const numbers = indices.map((index) => this.integerIndex(index, span));
      if (numbers.length === 1) {
        const row = this.normalizeIndex(numbers[0]!, value.rows, span);
        const items: ZymValue[] = [];
        for (let col = 0; col < value.cols; col += 1) {
          items.push({ kind: "expr", expr: this.port.matrixGet(value.mat, row, col) });
        }
        return { kind: "list", items };
      }
      if (numbers.length === 2) {
        const row = this.normalizeIndex(numbers[0]!, value.rows, span);
        const col = this.normalizeIndex(numbers[1]!, value.cols, span);
        return { kind: "expr", expr: this.port.matrixGet(value.mat, row, col) };
      }
      fail(
      "domain",
      "E401",
      span,
      t("evaluator.matrixIndexArity"),
      t("evaluator.matrixIndexArityHint"),
    );
    }
    if (value.kind === "list") {
      if (indices.length !== 1) {
        fail("domain", "E401", span, t("evaluator.listIndexArity"), t("evaluator.listIndexArityHint"));
      }
      const index = this.normalizeIndex(this.integerIndex(indices[0]!, span), value.items.length, span);
      return value.items[index]!;
    }
    if (value.kind === "dict") {
      if (indices.length !== 1) {
        fail("domain", "E401", span, t("evaluator.dictIndexArity"), t("evaluator.dictIndexArityHint"));
      }
      const key = indices[0]!;
      const found = value.entries.find((entry) => this.valuesEqual(entry.key, key));
      if (found === undefined) {
        fail("domain", "E402", span, t("evaluator.dictMissingKey"), t("evaluator.dictMissingKeyHint"));
      }
      return found.val;
    }
    fail("type", "E305", span, t("evaluator.notIndexable"), t("evaluator.notIndexableHint"));
  }

  private integerIndex(value: ZymValue, span: Span): number {
    if (value.kind !== "expr" && value.kind !== "symbol") {
      fail("domain", "E401", span, t("evaluator.indexNotInteger"), t("evaluator.indexNotIntegerHint"));
    }
    const rational = this.port.exprAsRational(value.expr);
    if (rational === null || rational[1] !== "1") {
      fail("domain", "E401", span, t("evaluator.indexNotInteger"), t("evaluator.indexNotIntegerHint"));
    }
    const parsed = Number(rational[0]);
    if (!Number.isSafeInteger(parsed)) {
      fail("domain", "E401", span, t("evaluator.indexOutOfRange"), t("evaluator.indexOutOfRangeHint"));
    }
    return parsed;
  }

  private normalizeIndex(index: number, length: number, span: Span): number {
    const normalized = index < 0 ? length + index : index;
    if (normalized < 0 || normalized >= length) {
      fail(
        "domain",
        "E401",
        span,
        t("evaluator.indexOutOfBounds", { index, length }),
        t("evaluator.indexOutOfBoundsHint"),
      );
    }
    return normalized;
  }

  private valuesEqual(left: ZymValue, right: ZymValue): boolean {
    if (left.kind === "symbol" && right.kind === "symbol") return left.name === right.name;
    if (left.kind === "symbol" && right.kind === "expr") {
      return this.port.exprEquals(left.expr, right.expr);
    }
    if (left.kind === "expr" && right.kind === "symbol") {
      return this.port.exprEquals(left.expr, right.expr);
    }
    if (left.kind === "expr" && right.kind === "expr") {
      return this.port.exprEquals(left.expr, right.expr);
    }
    if (left.kind === "string" && right.kind === "string") return left.value === right.value;
    if (left.kind === "bool" && right.kind === "bool") return left.value === right.value;
    return false;
  }

  private promoteMatrix(items: readonly ZymValue[]): MatrixValue | null {
    if (items.length === 0) return null;
    if (!items.every((item) => item.kind === "list")) return null;
    const rows = items as unknown as readonly { kind: "list"; items: readonly ZymValue[] }[];
    const width = rows[0]!.items.length;
    if (width === 0) return null;
    if (!rows.every((row) => row.items.length === width)) return null;
    if (!rows.every((row) => row.items.every((item) => item.kind === "symbol" || item.kind === "expr"))) {
      return null;
    }
    const handles = rows.map((row) =>
      row.items.map((item) =>
        item.kind === "symbol" ? item.expr : (item as { expr: import("zym-wasm").ZymExpr }).expr,
      ),
    );
    const mat = this.port.matrixFromRows(handles);
    return { kind: "matrix", mat, rows: rows.length, cols: width };
  }
}

/** Convenience wrapper used by the worker and tests. */
export function evaluateProgram(
  evaluator: Evaluator,
  program: Program,
  seq: number,
): EvalReport {
  return evaluator.evaluate(program, seq);
}

export type { Diagnostic };
