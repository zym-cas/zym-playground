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
  if (max === Number.POSITIVE_INFINITY) return `至少 ${min}`;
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
        ? "保留名"
        : entry.namespace === "function"
          ? "内置函数"
          : entry.namespace === "constant"
            ? "内置常量"
            : "关键字";
    this.push(
      diagnostic(
        "static",
        "E201",
        span,
        `${name} 是${kind}，不能作为变量名赋值`,
        "如确实需要同名符号，请使用反引号转义，例如 `i`。",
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
                `参数 “${param.name}” 与函数名相同`,
                "请换一个参数名，避免遮蔽函数自身。",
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
                `${name.name} 是内置名字，不能作为普通变量删除 / 撤销`,
                "该名字属于保留命名空间。",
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
                `${item.symbol.name} 是内置名字，不能作为假设符号`,
                "请改用自由符号名。",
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
                    `未知假设谓词 “${predicate.name}”`,
                    `可用谓词：${[...PREDICATES].join(" / ")}。`,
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
                `${expr.name} 是${entry.namespace === "function" ? "函数" : "关键字"}而非符号`,
                `是否想写 ${expr.name}(...)?`,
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
                `${name} 是${entry.namespace === "constant" ? "常量" : "关键字"}，不是可调用函数`,
                `请检查 ${name}(...) 的写法。`,
              ),
            );
          } else if (!acceptsArity(entry, expr.args.length)) {
            this.push(
              diagnostic(
                "static",
                "E203",
                expr.callee.span,
                `${name} 期望 ${arityText(entry)} 个参数，但收到 ${expr.args.length} 个`,
                `签名：${entry.signatures.map((signature) => signature.display).join("；")}`,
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
                `${name} 期望 ${user.arity} 个参数，但收到 ${expr.args.length} 个`,
                `函数 ${name} 定义为 ${name}(${Array.from({ length: user.arity }, (_, index) => `t${index + 1}`).join(", ")})。`,
              ),
            );
          } else if (!expr.callee.escaped && user === undefined) {
            this.push(
              diagnostic(
                "static",
                "W201",
                expr.callee.span,
                `${name} 不是已知函数；若表示乘法请写 ${name} * (...)`,
                `若想定义函数，请写 ${name}(t) = ...；若为内置函数，请检查拼写。`,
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
]);

/** Analyzes a parsed program in a given session mode. */
export function analyze(program: Program, options: AnalyzeOptions): Diagnostic[] {
  return new Analyzer(options).run(program);
}
