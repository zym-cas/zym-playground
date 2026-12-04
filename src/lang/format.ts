/**
 * `ZymValue` → LaTeX / plain infix rendering per §9.
 *
 * The renderer is pure apart from the port callbacks that ask the engine for
 * the canonical LaTeX of symbolic leaves.
 */

import { exprLatex as astExprLatex, identLatex } from "./astLatex.ts";
import type { ZymValue, ZymEnginePort } from "./types.ts";
import type { ReplMode } from "./ast.ts";

export type ValueShape =
  | "scalar"
  | "equation"
  | "inequality"
  | "matrix"
  | "list"
  | "dict"
  | "function"
  | "boolean"
  | "string"
  | "unit";

export interface FormattedValue {
  readonly latex: string;
  readonly infix: string;
  readonly shape: ValueShape;
  /** Present when the engine could not find an elementary closed form. */
  readonly lazyNote?: string;
}

const INEQUALITY_LATEX: Readonly<Record<string, string>> = {
  "!=": "\\ne",
  "<": "<",
  "<=": "\\le",
  ">": ">",
  ">=": "\\ge",
};

function escapeLatexText(text: string): string {
  return text.replace(/[\\{}%$&#^_~]/g, (character) => `\\${character}`);
}

function escapePlain(text: string): string {
  return text.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function matrixLatex(rows: readonly (readonly string[])[]): string {
  const body = rows.map((row) => row.join(" & ")).join(" \\\\ ");
  return `\\begin{bmatrix} ${body} \\end{bmatrix}`;
}

function matrixInfix(rows: readonly (readonly string[])[]): string {
  return `[${rows.map((row) => `[${row.join(", ")}]`).join(", ")}]`;
}

/** Renders any runtime value. */
export function formatValue(
  value: ZymValue,
  port: ZymEnginePort,
  mode: ReplMode,
): FormattedValue {
  switch (value.kind) {
    case "symbol":
    case "expr": {
      const latex = port.exprLatex(value.expr);
      const infix = port.exprInfix(value.expr, mode);
      return { latex, infix, shape: "scalar", ...(lazyNote(infix) ?? {}) };
    }
    case "equation": {
      const lhs = port.exprLatex(value.lhs);
      const rhs = port.exprLatex(value.rhs);
      return {
        latex: `${lhs} = ${rhs}`,
        infix: `${port.exprInfix(value.lhs, mode)} = ${port.exprInfix(value.rhs, mode)}`,
        shape: "equation",
      };
    }
    case "inequality": {
      const op = INEQUALITY_LATEX[value.op] ?? value.op;
      return {
        latex: `${port.exprLatex(value.lhs)} ${op} ${port.exprLatex(value.rhs)}`,
        infix: `${port.exprInfix(value.lhs, mode)} ${value.op} ${port.exprInfix(value.rhs, mode)}`,
        shape: "inequality",
      };
    }
    case "matrix": {
      const rows = port.matrixRows(value.mat);
      const latexRows = rows.map((row) => row.map((entry) => port.exprLatex(entry)));
      const infixRows = rows.map((row) => row.map((entry) => port.exprInfix(entry, mode)));
      return {
        latex: matrixLatex(latexRows),
        infix: matrixInfix(infixRows),
        shape: "matrix",
      };
    }
    case "list": {
      if (value.items.length === 0) {
        return { latex: "\\left[\\right]", infix: "[]", shape: "list" };
      }
      const formatted = value.items.map((item) => formatValue(item, port, mode));
      return {
        latex: `\\left[${formatted.map((item) => item.latex).join(",\\;")}\\right]`,
        infix: `[${formatted.map((item) => item.infix).join(", ")}]`,
        shape: "list",
      };
    }
    case "dict": {
      if (value.entries.length === 0) {
        return { latex: "\\left\\{\\right\\}", infix: "{}", shape: "dict" };
      }
      const formatted = value.entries.map((entry) => ({
        key: formatValue(entry.key, port, mode),
        val: formatValue(entry.val, port, mode),
      }));
      return {
        latex: `\\left\\{${formatted
          .map((entry) => `${entry.key.latex} = ${entry.val.latex}`)
          .join(",\\;")}\\right\\}`,
        infix: `{${formatted.map((entry) => `${entry.key.infix} = ${entry.val.infix}`).join(", ")}}`,
        shape: "dict",
      };
    }
    case "function": {
      const params = value.params.map((param) => identLatex(param)).join(", ");
      const name = value.name === undefined ? "f" : identLatex(value.name);
      return {
        latex: `${name}\\left(${params}\\right) \\mapsto ${astExprLatex(value.body)}`,
        infix: `${value.name ?? "f"}(${value.params.join(", ")}) = ${astInfix(value.body)}`,
        shape: "function",
      };
    }
    case "bool": {
      const label = value.value === true ? "True" : value.value === false ? "False" : "Unknown";
      return { latex: `\\text{${label}}`, infix: label, shape: "boolean" };
    }
    case "string":
      return {
        latex: `\\text{“${escapeLatexText(value.value)}”}`,
        infix: `"${escapePlain(value.value)}"`,
        shape: "string",
      };
    case "unit":
      return {
        latex: `\\text{${escapeLatexText(value.note ?? "已更新会话状态")}}`,
        infix: value.note ?? "已更新会话状态",
        shape: "unit",
      };
  }
}

function lazyNote(infix: string): { lazyNote: string } | null {
  if (/\b(Integral|integral|Limit|limit|Sum|sum)\b/.test(infix)) {
    return { lazyNote: "未找到初等闭式解，已保留符号形式" };
  }
  return null;
}

/** Minimal infix printer for function bodies (no Wasm needed). */
function astInfix(expr: import("./ast.ts").Expr): string {
  switch (expr.kind) {
    case "number":
      return expr.raw;
    case "ident":
      return expr.name;
    case "hist":
      return expr.target === "last" ? "_" : `_${expr.target}`;
    case "string":
      return JSON.stringify(expr.value);
    case "group":
      return `(${astInfix(expr.expression)})`;
    case "unary":
      return `${expr.operator}${astInfix(expr.operand)}`;
    case "binary":
      return `${astInfix(expr.left)} ${expr.operator} ${astInfix(expr.right)}`;
    case "relation":
      return `${astInfix(expr.left)} ${expr.operator} ${astInfix(expr.right)}`;
    case "call":
      return `${expr.callee.name}(${expr.args.map(astInfix).join(", ")})`;
    case "member":
      return `${astInfix(expr.object)}.${expr.property}`;
    case "index":
      return `${astInfix(expr.object)}[${expr.indices.map(astInfix).join(", ")}]`;
    case "list":
      return `[${expr.items.map(astInfix).join(", ")}]`;
    case "dict":
      return `{${expr.entries.map((entry) => `${astInfix(entry.key)}: ${astInfix(entry.value)}`).join(", ")}}`;
  }
}

/** One-line plain text used inside diagnostics (E302 etc.). */
export function displayText(value: ZymValue, port: ZymEnginePort, mode: ReplMode): string {
  return formatValue(value, port, mode).infix;
}
