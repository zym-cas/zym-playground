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
import { t } from "../i18n";
import { diagnostic, fail, type Span } from "./span.ts";
import { formatValue } from "./format.ts";
import type { RegistrySignature } from "./registry.ts";

const MATRIX_ELEMENT_KINDS = new Set(["symbol", "expr"]);

function describe(value: ZymValue, port: ZymEnginePort): string {
  switch (value.kind) {
    case "equation":
      return t("coercion.value.equation", { text: formatValue(value, port, port.mode).infix });
    case "inequality":
      return t("coercion.value.inequality", { text: formatValue(value, port, port.mode).infix });
    case "matrix":
      return t("coercion.value.matrix", { rows: value.rows, cols: value.cols });
    case "list":
      return t("coercion.value.list");
    case "dict":
      return t("coercion.value.dict");
    case "function":
      return t("coercion.value.function");
    case "bool":
      return t("coercion.value.bool");
    case "string":
      return t("coercion.value.string");
    case "unit":
      return t("coercion.value.unit");
    case "symbol":
      return t("coercion.value.symbol", { name: value.name });
    case "expr":
      return t("coercion.value.expr", { text: formatValue(value, port, port.mode).infix });
    case "plot":
      return t("coercion.value.plot");
  }
}

function describeExpected(type: ParamType): string {
  if (typeof type === "string") {
    switch (type) {
      case "Expr":
        return t("type.Expr");
      case "ZeroExpr":
        return t("type.ZeroExpr");
      case "Equation":
        return t("type.Equation");
      case "Relation":
        return t("type.Relation");
      case "BindSymbol":
        return t("type.BindSymbol");
      case "Matrix":
        return t("type.Matrix");
      case "IntMatrix":
        return t("type.IntMatrix");
      case "Int":
        return t("type.Int");
      case "Nat":
        return t("type.Nat");
      case "PosInt":
        return t("type.PosInt");
      case "String":
        return t("type.String");
      case "DictExpr":
        return t("type.DictExpr");
      case "Any":
        return t("type.Any");
      default:
        return type;
    }
  }
  if (type.kind === "list") return t("coercion.listOf", { elem: describeExpected(type.elem) });
  if (type.kind === "enum") return t("coercion.enumOf", { values: type.values.join(" / ") });
  return type.options.map(describeExpected).join(t("coercion.unionSeparator"));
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
    t("coercion.typeError", {
      index: index + 1,
      expected: describeExpected(expected),
      received: describe(received, port),
    }),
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
      t("coercion.equationAsExprHint"),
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
      t("coercion.inequalityNotAllowed", { index: index + 1 }),
      t("coercion.inequalityNotAllowedHint"),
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
      t("coercion.symbolAlreadyBound", { name, text }),
      t("coercion.symbolAlreadyBoundHint", { name }),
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
      fail("type", "E303", span, t("coercion.matrixEmpty"), t("coercion.matrixEmptyHint"));
    }
    const rowLists = value.items;
    if (!rowLists.every((item) => item.kind === "list")) {
      typeError(span, index, "Matrix", value, port, t("coercion.matrixShapeHint"));
    }
    const rows = rowLists as unknown as readonly { kind: "list"; items: readonly ZymValue[] }[];
    const width = rows[0]!.items.length;
    if (width === 0) {
      fail("type", "E303", span, t("coercion.matrixEmptyRow"), t("coercion.matrixEmptyRowHint"));
    }
    for (const row of rows) {
      if (row.items.length !== width) {
        fail(
          "type",
          "E303",
          span,
          t("coercion.matrixRagged"),
          t("coercion.matrixRaggedHint", { width, actual: row.items.length }),
        );
      }
      for (const item of row.items) {
        if (!MATRIX_ELEMENT_KINDS.has(item.kind)) {
          fail(
            "type",
            "E303",
            span,
            t("coercion.matrixElementKind"),
            t("coercion.matrixElementKindHint", { received: describe(item, port) }),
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
          t("coercion.intMatrixEntry", { row, col }),
          t("coercion.intMatrixEntryHint"),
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
        t("coercion.enumExpected", {
          index: index + 1,
          values: type.values.map((item) => `"${item}"`).join(" / "),
        }),
        t("coercion.enumReceived", { received: formatValue(value, port, port.mode).infix }),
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
  typeError(span, index, type, value, port, t("coercion.overloadMismatchHint"));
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
    const expected =
      min === max
        ? `${min}`
        : variadic
          ? t("common.atLeast", { min })
          : `${min}–${max}`;
    fail(
      "static",
      "E203",
      spans[0] ?? { start: 0, end: 0 },
      t("analyzer.wrongArity", {
        name: signature.display.split("(")[0],
        expected,
        actual: args.length,
      }),
      t("analyzer.signatureHint", { signatures: signature.display }),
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
