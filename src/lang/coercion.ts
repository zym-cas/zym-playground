/**
 * The only five legal implicit coercions in ZymLang v2.0 (§4.1), plus precise
 * diagnostics for everything that is *not* silently coerced.
 */

import type {
  Coerced,
  ParamType,
  ZymEnginePort,
} from "./types.ts";
import type {
  DictValue,
  EquationValue,
  InequalityValue,
  MatrixValue,
  ScalarValue,
  SymbolValue,
  ZymValue,
} from "./types.ts";
import { diagnostic, fail, type Span } from "./span.ts";
import { formatValue } from "./format.ts";
import type { RegistrySignature } from "./registry.ts";

const MATRIX_ELEMENT_KINDS = new Set(["symbol", "expr"]);

function describe(value: ZymValue, port: ZymEnginePort): string {
  switch (value.kind) {
    case "equation":
      return `等式 ${formatValue(value, port, port.mode).infix}`;
    case "inequality":
      return `不等式 ${formatValue(value, port, port.mode).infix}`;
    case "matrix":
      return `${value.rows}×${value.cols} 矩阵`;
    case "list":
      return "列表";
    case "dict":
      return "字典";
    case "function":
      return "用户函数";
    case "bool":
      return "布尔值";
    case "string":
      return "字符串";
    case "unit":
      return "会话状态";
    case "symbol":
      return `符号 ${value.name}`;
    case "expr":
      return `表达式 ${formatValue(value, port, port.mode).infix}`;
  }
}

function describeExpected(type: ParamType): string {
  if (typeof type === "string") {
    switch (type) {
      case "Expr":
        return "代数表达式";
      case "ZeroExpr":
        return "等式或代数表达式";
      case "Equation":
        return "等式";
      case "Relation":
        return "等式或不等式";
      case "BindSymbol":
        return "绑定符号";
      case "Matrix":
        return "矩阵";
      case "IntMatrix":
        return "整数矩阵";
      case "Int":
        return "精确整数";
      case "Nat":
        return "非负整数";
      case "PosInt":
        return "正整数";
      case "String":
        return "字符串";
      case "DictExpr":
        return "映射字典";
      case "Any":
        return "任意值";
      default:
        return type;
    }
  }
  if (type.kind === "list") return `列表<${describeExpected(type.elem)}>`;
  if (type.kind === "enum") return `枚举 ${type.values.join(" / ")}`;
  return type.options.map(describeExpected).join(" 或 ");
}

function typeError(
  span: Span,
  index: number,
  expected: ParamType,
  received: ZymValue,
  port: ZymEnginePort,
  hint?: string,
): never {
  fail(
    "type",
    "E301",
    span,
    `第 ${index + 1} 个参数期望 ${describeExpected(expected)}，收到${describe(received, port)}`,
    hint,
  );
}

/** `Expr`: symbol | expr. Equations are rejected with an actionable hint. */
export function coerceExpr(value: ZymValue, port: ZymEnginePort, span: Span, index = 0): ScalarValue {
  if (value.kind === "symbol" || value.kind === "expr") return value;
  if (value.kind === "equation") {
    typeError(
      span,
      index,
      "Expr",
      value,
      port,
      "如需使用等式左侧或右侧，请写 .lhs / .rhs；若想按 “左边减右边” 送入求解器，请使用期望 ZeroExpr 的函数。",
    );
  }
  typeError(span, index, "Expr", value, port);
}

/** `ZeroExpr`: symbol | expr | equation → equation is reduced to lhs - rhs. */
export function coerceZeroExpr(
  value: ZymValue,
  port: ZymEnginePort,
  span: Span,
  index = 0,
): ScalarValue {
  if (value.kind === "symbol" || value.kind === "expr") return value;
  if (value.kind === "equation") {
    const expr = port.sub(value.lhs, value.rhs);
    return { kind: "expr", expr };
  }
  if (value.kind === "inequality") {
    fail(
      "type",
      "E301",
      span,
      `第 ${index + 1} 个参数此处仅接受等式或代数表达式，不支持不等式`,
      "请先把不等式转换为等式，或使用 solve 的不等式形式。",
    );
  }
  typeError(span, index, "ZeroExpr", value, port);
}

export function coerceEquation(
  value: ZymValue,
  port: ZymEnginePort,
  span: Span,
  index = 0,
): EquationValue {
  if (value.kind !== "equation") typeError(span, index, "Equation", value, port);
  return value;
}

export function coerceRelation(
  value: ZymValue,
  port: ZymEnginePort,
  span: Span,
  index = 0,
): EquationValue | InequalityValue {
  if (value.kind !== "equation" && value.kind !== "inequality") {
    typeError(span, index, "Relation", value, port);
  }
  return value;
}

/** `BindSymbol`: only a bare symbol; a bound numeric value is E302. */
export function coerceBindSymbol(
  value: ZymValue,
  port: ZymEnginePort,
  span: Span,
  index = 0,
): SymbolValue {
  if (value.kind === "symbol") return value;
  if (value.origin !== undefined) {
    const text = formatValue(value, port, port.mode).infix;
    const name = value.origin;
    fail(
      "type",
      "E302",
      span,
      `“${name}” 当前已绑定为 ${text}，不能作为绑定变量`,
      `请先执行 del ${name} 清除绑定，或改用其他符号。`,
    );
  }
  typeError(span, index, "BindSymbol", value, port);
}

/** `Matrix`: matrix | rectangular non-empty 2-D list of scalars. */
export function coerceMatrix(
  value: ZymValue,
  port: ZymEnginePort,
  span: Span,
  index = 0,
): MatrixValue {
  if (value.kind === "matrix") return value;
  if (value.kind === "list") {
    if (value.items.length === 0) {
      fail("type", "E303", span, "矩阵不能为空", "请至少提供一行元素。");
    }
    const rowLists = value.items;
    if (!rowLists.every((item) => item.kind === "list")) {
      typeError(span, index, "Matrix", value, port, "二维矩阵应写成 [[a, b], [c, d]]。");
    }
    const rows = rowLists as unknown as readonly { kind: "list"; items: readonly ZymValue[] }[];
    const width = rows[0]!.items.length;
    if (width === 0) {
      fail("type", "E303", span, "矩阵不能有空行", "请至少提供一列元素。");
    }
    for (const row of rows) {
      if (row.items.length !== width) {
        fail(
          "type",
          "E303",
          span,
          "矩阵各行长度必须一致",
          `第一行有 ${width} 列，但有一行有 ${row.items.length} 列。`,
        );
      }
      for (const item of row.items) {
        if (!MATRIX_ELEMENT_KINDS.has(item.kind)) {
          fail(
            "type",
            "E303",
            span,
            "矩阵元素必须是符号或代数表达式",
            `收到${describe(item, port)}；请先把每个元素化简为表达式。`,
          );
        }
      }
    }
    const handles = rows.map((row) =>
      row.items.map((item) => (item.kind === "symbol" ? item.expr : (item as { expr: import("zym-wasm").ZymExpr }).expr)),
    );
    const mat = port.matrixFromRows(handles);
    return { kind: "matrix", mat, rows: rows.length, cols: width };
  }
  typeError(span, index, "Matrix", value, port);
}

/** `IntMatrix`: a matrix whose entries are exact integers. */
export function coerceIntMatrix(
  value: ZymValue,
  port: ZymEnginePort,
  span: Span,
  index = 0,
): { value: MatrixValue; ints: bigint[][] } {
  const matrix = coerceMatrix(value, port, span, index);
  const ints: bigint[][] = [];
  for (let row = 0; row < matrix.rows; row += 1) {
    const line: bigint[] = [];
    for (let col = 0; col < matrix.cols; col += 1) {
      const entry = port.matrixGet(matrix.mat, row, col);
      const rational = port.exprAsRational(entry);
      if (rational === null || rational[1] !== "1") {
        fail(
          "type",
          "E304",
          span,
          `hnf / snf / lll 仅支持整数矩阵，元素 (${row}, ${col}) 不是整数`,
          "请把矩阵中的所有元素改为精确整数（分母为 1）后再试。",
        );
      }
      line.push(BigInt(rational[0]));
    }
    ints.push(line);
  }
  return { value: matrix, ints };
}

export function coerceInt(
  value: ZymValue,
  port: ZymEnginePort,
  span: Span,
  index = 0,
  constraint: "Int" | "Nat" | "PosInt" = "Int",
): { value: import("zym-wasm").ZymExpr; integer: bigint } {
  const scalar = coerceExpr(value, port, span, index);
  const rational = port.exprAsRational(scalar.expr);
  if (rational === null || rational[1] !== "1") {
    typeError(span, index, constraint, value, port);
  }
  const integer = BigInt(rational[0]);
  if (constraint === "Nat" && integer < 0n) typeError(span, index, "Nat", value, port);
  if (constraint === "PosInt" && integer < 1n) typeError(span, index, "PosInt", value, port);
  return { value: scalar.expr, integer };
}

export function coerceString(
  value: ZymValue,
  port: ZymEnginePort,
  span: Span,
  index = 0,
): string {
  if (value.kind === "string") return value.value;
  typeError(span, index, "String", value, port);
}

export function coerceDict(
  value: ZymValue,
  port: ZymEnginePort,
  span: Span,
  index = 0,
): DictValue {
  if (value.kind === "dict") return value;
  typeError(span, index, "DictExpr", value, port);
}

/** Generic coercion used by the registry-driven builtin dispatcher. */
export function coerceArg(
  value: ZymValue,
  type: ParamType,
  port: ZymEnginePort,
  span: Span,
  index = 0,
): Coerced {
  if (typeof type === "string") {
    switch (type) {
      case "Expr":
        return { tag: "expr", value: coerceExpr(value, port, span, index) };
      case "ZeroExpr":
        return { tag: "zero", value: coerceZeroExpr(value, port, span, index) };
      case "Equation":
        return { tag: "equation", value: coerceEquation(value, port, span, index) };
      case "Relation":
        return { tag: "relation", value: coerceRelation(value, port, span, index) };
      case "BindSymbol":
        return { tag: "symbol", value: coerceBindSymbol(value, port, span, index) };
      case "Matrix":
        return { tag: "matrix", value: coerceMatrix(value, port, span, index) };
      case "IntMatrix": {
        const coerced = coerceIntMatrix(value, port, span, index);
        return { tag: "intmatrix", ...coerced };
      }
      case "Int":
        return { tag: "int", ...coerceInt(value, port, span, index, "Int") };
      case "Nat":
        return { tag: "int", ...coerceInt(value, port, span, index, "Nat") };
      case "PosInt":
        return { tag: "int", ...coerceInt(value, port, span, index, "PosInt") };
      case "String":
        return { tag: "string", value: coerceString(value, port, span, index) };
      case "DictExpr":
        return { tag: "dict", value: coerceDict(value, port, span, index) };
      case "Any":
        if (value.kind === "unit") typeError(span, index, "Any", value, port);
        return { tag: "any", value };
      default:
        return typeError(span, index, type, value, port);
    }
  }

  if (type.kind === "enum") {
    const text = literalEnumText(value, port);
    if (text === null || !type.values.includes(text)) {
      fail(
        "type",
        "E301",
        span,
        `第 ${index + 1} 个参数期望 ${type.values.map((item) => `"${item}"`).join(" / ")}`,
        `收到 ${formatValue(value, port, port.mode).infix}。`,
      );
    }
    return { tag: "enum", value: text };
  }

  if (type.kind === "list") {
    const items =
      value.kind === "list"
        ? value.items
        : type.allowSingleton === true
          ? [value]
          : typeError(span, index, type, value, port);
    const coerced = items.map((item, position) =>
      coerceArg(item, type.elem, port, span, position),
    );
    return {
      tag: "list",
      value: value.kind === "list" ? value : { kind: "list", items },
      items: coerced,
    };
  }

  // union: first successful option wins. On failure prefer the most specific
  // diagnostic (an equation passed to Expr must mention .lhs / .rhs).
  for (const option of type.options) {
    try {
      return coerceArg(value, option, port, span, index);
    } catch {
      // Try the next option.
    }
  }
  if (value.kind === "equation" && type.options.includes("Expr")) {
    return { tag: "expr", value: coerceExpr(value, port, span, index) };
  }
  if (value.kind === "inequality" && type.options.includes("Expr")) {
    typeError(span, index, "Expr", value, port);
  }
  typeError(span, index, type, value, port, "请检查实参类型是否匹配任一重载。");
}

function literalEnumText(value: ZymValue, port: ZymEnginePort): string | null {
  if (value.kind === "string") return value.value;
  if (value.kind === "symbol") return value.name;
  if (value.kind === "expr") {
    return formatValue(value, port, port.mode).infix.replace(/^"(.*)"$/, "$1");
  }
  return null;
}

/** Coerces a whole signature (used by the adapter). */
export function coerceSignature(
  signature: RegistrySignature,
  args: readonly ZymValue[],
  port: ZymEnginePort,
  spans: readonly Span[],
): (Coerced | undefined)[] {
  const params = signature.params;
  let min = 0;
  let variadic = false;
  for (const param of params) {
    if (param.variadic) {
      min += 1;
      variadic = true;
      break;
    }
    if (!param.optional) min += 1;
  }
  const max = variadic ? Number.POSITIVE_INFINITY : params.length;
  if (args.length < min || args.length > max) {
    const expected = min === max ? `${min}` : variadic ? `至少 ${min}` : `${min}–${max}`;
    fail(
      "static",
      "E203",
      spans[0] ?? { start: 0, end: 0 },
      `${signature.display.split("(")[0]} 期望 ${expected} 个参数，但收到 ${args.length} 个`,
      `签名：${signature.display}`,
    );
  }

  const coerced: (Coerced | undefined)[] = [];
  let argIndex = 0;
  for (let index = 0; index < params.length; index += 1) {
    const param = params[index]!;
    if (param.variadic) {
      while (argIndex < args.length) {
        coerced.push(
          coerceArg(args[argIndex]!, param.type, port, spans[argIndex] ?? { start: 0, end: 0 }, argIndex),
        );
        argIndex += 1;
      }
      break;
    }
    if (argIndex >= args.length) {
      coerced.push(undefined);
      continue;
    }
    coerced.push(
      coerceArg(args[argIndex]!, param.type, port, spans[argIndex] ?? { start: 0, end: 0 }, argIndex),
    );
    argIndex += 1;
  }
  return coerced;
}

/** Number of required / maximum arguments across overloads (analyzer E203). */
export function signatureArity(signature: RegistrySignature): { min: number; max: number } {
  let min = 0;
  let max = 0;
  for (const param of signature.params) {
    if (param.variadic) {
      min += 1;
      return { min, max: Number.POSITIVE_INFINITY };
    }
    max += 1;
    if (!param.optional) min += 1;
  }
  return { min, max };
}

/** Utility used by tests to build a diagnostic without throwing. */
export function coerceError(
  phase: "type" | "static",
  code: string,
  span: Span,
  message: string,
  hint?: string,
): ReturnType<typeof diagnostic> {
  return diagnostic(phase, code, span, message, hint);
}
