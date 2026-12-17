/**
 * Static analyzer: namespace conflicts, bare builtin values, argument counts
 * and the `x(y + 1)` multiplication trap. It never evaluates anything and its
 * output is directly consumable by the CodeMirror linter.
 */

import type { Expr, Program, Statement } from "./ast.ts";
import type { ReplMode } from "./ast.ts";
import {
  isReservedName,
  lookupBuiltin,
  type RegistryEntry,
} from "./registry.ts";
import { t } from "../i18n";
import type { Diagnostic } from "./span.ts";
import { diagnostic } from "./span.ts";
import { signatureArity } from "./coercion.ts";

export interface AnalyzeOptions {
  readonly mode: ReplMode;
  /** Names currently bound in the session (for W201 / user function calls). */
  readonly boundNames?: readonly string[];
  /** User-defined function names currently visible. */
  readonly definedFunctions?: readonly string[];
}

interface FnInfo {
  readonly arity: number;
  readonly span: import("./span.ts").Span;
}

function acceptsArity(entry: RegistryEntry, arity: number): boolean {
  return entry.signatures.some((signature) => {
    const { min, max } = signatureArity(signature);
    return arity >= min && arity <= max;
  });
}

function arityText(entry: RegistryEntry): string {
  let min = Number.POSITIVE_INFINITY;
  let max = 0;
  for (const signature of entry.signatures) {
    const range = signatureArity(signature);
    min = Math.min(min, range.min);
    max = Math.max(max, range.max);
  }
  if (min === max) return `${min}`;
  if (max === Number.POSITIVE_INFINITY) return t("common.atLeast", { min });
  return `${min}–${max}`;
}

class Analyzer {
  private readonly options: AnalyzeOptions;
  private readonly diagnostics: Diagnostic[] = [];
  private readonly functions = new Map<string, FnInfo>();

  constructor(options: AnalyzeOptions) {
    this.options = options;
    for (const name of options.definedFunctions ?? []) {
      this.functions.set(name, { arity: -1, span: { start: 0, end: 0 } });
    }
  }

  run(program: Program): Diagnostic[] {
    for (const statement of program.statements) this.statement(statement);
    return this.diagnostics;
  }

  private push(entry: Diagnostic): void {
    this.diagnostics.push(entry);
  }

  private isReserved(name: string): boolean {
    return isReservedName(name, this.options.mode);
  }

  private checkAssignable(name: string, span: import("./span.ts").Span, escaped: boolean): void {
    if (escaped || !this.isReserved(name)) return;
    const entry = lookupBuiltin(name);
    const kind =
      entry === undefined
        ? t("analyzer.kind.reserved")
        : entry.namespace === "function"
          ? t("analyzer.kind.builtinFunction")
          : entry.namespace === "constant"
            ? t("analyzer.kind.builtinConstant")
            : t("analyzer.kind.keyword");
    this.push(
      diagnostic(
        "static",
        "E201",
        span,
        t("analyzer.cannotAssign", { name, kind }),
        t("analyzer.cannotAssignHint"),
      ),
    );
  }

  private statement(statement: Statement): void {
    switch (statement.kind) {
      case "assign":
        this.checkAssignable(statement.name.name, statement.name.span, statement.name.escaped);
        this.expr(statement.value, false);
        break;
      case "fn_def":
        this.checkAssignable(statement.name.name, statement.name.span, statement.name.escaped);
        for (const param of statement.params) {
          if (param.name === statement.name.name) {
            this.push(
              diagnostic(
                "static",
                "E203",
                param.span,
                t("analyzer.paramShadowsFunction", { param: param.name }),
                t("analyzer.paramShadowsFunctionHint"),
              ),
            );
          }
        }
        this.functions.set(statement.name.name, {
          arity: statement.params.length,
          span: statement.name.span,
        });
        this.expr(statement.body, false);
        break;
      case "expr":
        this.expr(statement.expr, false);
        break;
      case "del":
      case "unassume":
        for (const name of statement.names) {
          if (!name.escaped && this.isReserved(name.name)) {
            this.push(
              diagnostic(
                "static",
                "E201",
                name.span,
                t("analyzer.reservedDelete", { name: name.name }),
                t("analyzer.reservedNamespaceHint"),
              ),
            );
          }
        }
        break;
      case "assume":
        for (const item of statement.items) {
          if (!item.symbol.escaped && this.isReserved(item.symbol.name)) {
            this.push(
              diagnostic(
                "static",
                "E201",
                item.symbol.span,
                t("analyzer.reservedAssume", { name: item.symbol.name }),
                t("analyzer.reservedAssumeHint"),
              ),
            );
          }
          if (item.kind === "predicate") {
            for (const predicate of item.predicates) {
              if (!PREDICATES.has(predicate.name)) {
                this.push(
                  diagnostic(
                    "static",
                    "E203",
                    predicate.span,
                    t("analyzer.unknownPredicate", { predicate: predicate.name }),
                    t("analyzer.availablePredicates", { predicates: [...PREDICATES].join(" / ") }),
                  ),
                );
              }
            }
          }
        }
        break;
      case "meta":
      case "mode":
      case "help":
        break;
    }
  }

  private expr(expr: Expr, asCallee: boolean): void {
    switch (expr.kind) {
      case "number":
      case "string":
      case "hist":
        return;
      case "ident": {
        if (asCallee || expr.escaped) return;
        const entry = lookupBuiltin(expr.name);
        if (entry !== undefined) {
          const released = entry.releasedInMode === this.options.mode && expr.name === entry.name;
          if (!released && (entry.namespace === "function" || entry.namespace === "command")) {
            if (expr.name === "true" || expr.name === "false") return;
            this.push(
              diagnostic(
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
              ),
            );
          }
        }
        return;
      }
      case "group":
        this.expr(expr.expression, false);
        return;
      case "unary":
        this.expr(expr.operand, false);
        return;
      case "binary":
        this.expr(expr.left, false);
        this.expr(expr.right, false);
        return;
      case "relation":
        this.expr(expr.left, false);
        this.expr(expr.right, false);
        return;
      case "call": {
        const name = expr.callee.name;
        const entry = expr.callee.escaped ? undefined : lookupBuiltin(name);
        if (entry !== undefined) {
          if (entry.namespace !== "function") {
            this.push(
              diagnostic(
                "static",
                "E202",
                expr.callee.span,
                t("analyzer.notCallable", {
                  name,
                  kind:
                    entry.namespace === "constant"
                      ? t("analyzer.kind.constant")
                      : t("analyzer.kind.keyword"),
                }),
                t("analyzer.notCallableHint", { name }),
              ),
            );
          } else if (!acceptsArity(entry, expr.args.length)) {
            this.push(
              diagnostic(
                "static",
                "E203",
                expr.callee.span,
                t("analyzer.wrongArity", {
                  name,
                  expected: arityText(entry),
                  actual: expr.args.length,
                }),
                t("analyzer.signatureHint", {
                  signatures: entry.signatures.map((signature) => signature.display).join("；"),
                }),
              ),
            );
          }
        } else {
          const user = this.functions.get(name);
          if (user !== undefined && user.arity >= 0 && user.arity !== expr.args.length) {
            this.push(
              diagnostic(
                "static",
                "E203",
                expr.callee.span,
                t("analyzer.wrongArity", {
                  name,
                  expected: user.arity,
                  actual: expr.args.length,
                }),
                t("analyzer.userFunctionSignature", {
                  name,
                  signature: `${name}(${Array.from({ length: user.arity }, (_, index) => `t${index + 1}`).join(", ")})`,
                }),
              ),
            );
          } else if (!expr.callee.escaped && user === undefined) {
            this.push(
              diagnostic(
                "static",
                "W201",
                expr.callee.span,
                t("analyzer.unknownFunction", { name }),
                t("analyzer.unknownFunctionHint", { name }),
              ),
            );
          }
        }
        for (const arg of expr.args) this.expr(arg, false);
        return;
      }
      case "member":
        this.expr(expr.object, false);
        return;
      case "index":
        this.expr(expr.object, false);
        for (const index of expr.indices) this.expr(index, false);
        return;
      case "list":
        for (const item of expr.items) this.expr(item, false);
        return;
      case "dict":
        for (const entry of expr.entries) {
          this.expr(entry.key, false);
          this.expr(entry.value, false);
        }
        return;
    }
  }
}

const PREDICATES: ReadonlySet<string> = new Set([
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
]);

/** Analyzes a parsed program in a given session mode. */
export function analyze(program: Program, options: AnalyzeOptions): Diagnostic[] {
  return new Analyzer(options).run(program);
}
