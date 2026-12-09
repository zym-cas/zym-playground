/**
 * Operator dispatch matrix from §5.
 *
 * Every illegal `(op, left.kind, right.kind)` combination is an E305 tied to
 * the operator span. Matrix dimension errors are E403, zero denominators E404.
 */

import type {
  BinaryOperator,
  RelationOperator,
  UnaryOperator,
} from "./ast.ts";
import type {
  EquationValue,
  ExprValue,
  MatrixValue,
  ScalarValue,
  ZymEnginePort,
  ZymValue,
} from "./types.ts";
import { t } from "../i18n";
import { fail, type Span } from "./span.ts";

function kindOf(value: ZymValue): string {
  switch (value.kind) {
    case "symbol":
      return t("operators.kind.symbol", { name: value.name });
    case "expr":
      return t("operators.kind.expr");
    case "equation":
      return t("operators.kind.equation");
    case "inequality":
      return t("operators.kind.inequality");
    case "matrix":
      return t("operators.kind.matrix", { rows: value.rows, cols: value.cols });
    case "list":
      return t("operators.kind.list");
    case "dict":
      return t("operators.kind.dict");
    case "function":
      return t("operators.kind.function");
    case "bool":
      return t("operators.kind.bool");
    case "string":
      return t("operators.kind.string");
    case "unit":
      return t("operators.kind.unit");
    case "plot":
      return t("operators.kind.plot");
  }
}

function unsupported(op: string, left: ZymValue, right: ZymValue | null, span: Span): never {
  fail(
    "type",
    "E305",
    span,
    right === null
      ? t("operators.unsupportedUnary", { op, left: kindOf(left) })
      : t("operators.unsupportedBinary", {
          op,
          left: kindOf(left),
          right: kindOf(right),
        }),
    t("operators.unsupportedHint"),
  );
}

function scalarExpr(value: ScalarValue): import("zym-wasm").ZymExpr {
  return value.expr;
}

function makeExpr(expr: import("zym-wasm").ZymExpr): ExprValue {
  return { kind: "expr", expr };
}

function isIntExpr(value: ZymValue, port: ZymEnginePort): bigint | null {
  if (value.kind !== "expr" && value.kind !== "symbol") return null;
  const rational = port.exprAsRational(value.expr);
  if (rational === null || rational[1] !== "1") return null;
  return BigInt(rational[0]);
}

function matrixAdd(
  left: MatrixValue,
  right: MatrixValue,
  port: ZymEnginePort,
  subtract: boolean,
  span: Span,
): MatrixValue {
  if (left.rows !== right.rows || left.cols !== right.cols) {
    fail(
      "domain",
      "E403",
      span,
      t("operators.matrixAddShape", {
        leftRows: left.rows,
        leftCols: left.cols,
        rightRows: right.rows,
        rightCols: right.cols,
      }),
      t("operators.matrixAddShapeHint"),
    );
  }
  const rows: import("zym-wasm").ZymExpr[][] = [];
  for (let row = 0; row < left.rows; row += 1) {
    const line: import("zym-wasm").ZymExpr[] = [];
    for (let col = 0; col < left.cols; col += 1) {
      const a = port.matrixGet(left.mat, row, col);
      const b = port.matrixGet(right.mat, row, col);
      line.push(subtract ? port.sub(a, b) : port.add(a, b));
    }
    rows.push(line);
  }
  const mat = port.matrixFromRows(rows);
  return { kind: "matrix", mat, rows: left.rows, cols: left.cols };
}

function matrixScale(
  matrix: MatrixValue,
  scalar: ScalarValue,
  port: ZymEnginePort,
): MatrixValue {
  const rows: import("zym-wasm").ZymExpr[][] = [];
  for (let row = 0; row < matrix.rows; row += 1) {
    const line: import("zym-wasm").ZymExpr[] = [];
    for (let col = 0; col < matrix.cols; col += 1) {
      line.push(port.mul(port.matrixGet(matrix.mat, row, col), scalarExpr(scalar)));
    }
    rows.push(line);
  }
  return {
    kind: "matrix",
    mat: port.matrixFromRows(rows),
    rows: matrix.rows,
    cols: matrix.cols,
  };
}

function matrixDivide(
  matrix: MatrixValue,
  scalar: ScalarValue,
  port: ZymEnginePort,
  span: Span,
): MatrixValue {
  if (port.exprIsZero(scalar.expr)) {
    fail("domain", "E404", span, t("operators.divideByZero"), t("operators.divideByZeroHint"));
  }
  const rows: import("zym-wasm").ZymExpr[][] = [];
  for (let row = 0; row < matrix.rows; row += 1) {
    const line: import("zym-wasm").ZymExpr[] = [];
    for (let col = 0; col < matrix.cols; col += 1) {
      line.push(port.div(port.matrixGet(matrix.mat, row, col), scalar.expr));
    }
    rows.push(line);
  }
  return {
    kind: "matrix",
    mat: port.matrixFromRows(rows),
    rows: matrix.rows,
    cols: matrix.cols,
  };
}

function zeroMatrix(rows: number, cols: number, port: ZymEnginePort): MatrixValue {
  const zero = port.integer(0);
  const data = Array.from({ length: rows }, () => Array.from({ length: cols }, () => zero));
  return { kind: "matrix", mat: port.matrixFromRows(data), rows, cols };
}

function identityMatrix(size: number, port: ZymEnginePort): MatrixValue {
  const zero = port.integer(0);
  const one = port.integer(1);
  const data = Array.from({ length: size }, (_, row) =>
    Array.from({ length: size }, (_, col) => (row === col ? one : zero)),
  );
  return { kind: "matrix", mat: port.matrixFromRows(data), rows: size, cols: size };
}

function matrixMultiply(
  left: MatrixValue,
  right: MatrixValue,
  port: ZymEnginePort,
  span: Span,
): MatrixValue {
  if (left.cols !== right.rows) {
    fail(
      "domain",
      "E403",
      span,
      t("operators.matrixMultiplyShape", {
        leftRows: left.rows,
        leftCols: left.cols,
        rightRows: right.rows,
        rightCols: right.cols,
      }),
      t("operators.matrixMultiplyShapeHint"),
    );
  }
  const rows: import("zym-wasm").ZymExpr[][] = [];
  for (let row = 0; row < left.rows; row += 1) {
    const line: import("zym-wasm").ZymExpr[] = [];
    for (let col = 0; col < right.cols; col += 1) {
      let sum: import("zym-wasm").ZymExpr | null = null;
      for (let k = 0; k < left.cols; k += 1) {
        const product = port.mul(
          port.matrixGet(left.mat, row, k),
          port.matrixGet(right.mat, k, col),
        );
        sum = sum === null ? product : port.add(sum, product);
      }
      line.push(port.simplify(sum ?? port.integer(0)));
    }
    rows.push(line);
  }
  return {
    kind: "matrix",
    mat: port.matrixFromRows(rows),
    rows: left.rows,
    cols: right.cols,
  };
}

function matrixPower(
  matrix: MatrixValue,
  exponent: bigint,
  port: ZymEnginePort,
  span: Span,
): MatrixValue {
  if (matrix.rows !== matrix.cols) {
    fail(
      "domain",
      "E403",
      span,
      t("operators.matrixPowerSquare", { rows: matrix.rows, cols: matrix.cols }),
      t("operators.matrixPowerSquareHint"),
    );
  }
  if (exponent === 0n) return identityMatrix(matrix.rows, port);
  if (exponent === 1n) return matrix;
  if (exponent < 0n) {
    let base: MatrixValue;
    try {
      base = { ...matrix, mat: port.matrixInverse(matrix.mat) };
    } catch (error) {
      fail("engine", "E501", span, t("operators.matrixNotInvertible"), messageOf(error));
    }
    return matrixPowerPositive(base, -exponent, port);
  }
  return matrixPowerPositive(matrix, exponent, port);
}

function matrixPowerPositive(
  matrix: MatrixValue,
  exponent: bigint,
  port: ZymEnginePort,
): MatrixValue {
  let result = identityMatrix(matrix.rows, port);
  let base = matrix;
  let remaining = exponent;
  while (remaining > 0n) {
    if (remaining & 1n) result = matrixMultiply(result, base, port, matrixSpan());
    remaining >>= 1n;
    if (remaining > 0n) base = matrixMultiply(base, base, port, matrixSpan());
  }
  return result;
}

function matrixSpan(): Span {
  return { start: 0, end: 0 };
}

function messageOf(error: unknown): string | undefined {
  return error instanceof Error ? error.message : undefined;
}

function equationOperand(
  equation: EquationValue,
  scalar: ScalarValue,
  port: ZymEnginePort,
  subtract: boolean,
): EquationValue {
  const value = scalarExpr(scalar);
  // §5.1: (Equation, Scalar) and (Scalar, Equation) both add/subtract the
  // scalar on *both* sides, preserving the equation.
  return {
    kind: "equation",
    lhs: subtract ? port.sub(equation.lhs, value) : port.add(equation.lhs, value),
    rhs: subtract ? port.sub(equation.rhs, value) : port.add(equation.rhs, value),
  };
}

/** Binary operator dispatch (§5.1). */
export function applyBinary(
  operator: BinaryOperator,
  left: ZymValue,
  right: ZymValue,
  port: ZymEnginePort,
  span: Span,
): ZymValue {
  switch (operator) {
    case "+":
    case "-": {
      const subtract = operator === "-";
      if ((left.kind === "symbol" || left.kind === "expr") && (right.kind === "symbol" || right.kind === "expr")) {
        const expr = subtract
          ? port.sub(left.expr, right.expr)
          : port.add(left.expr, right.expr);
        return makeExpr(expr);
      }
      if (left.kind === "matrix" && right.kind === "matrix") {
        return matrixAdd(left, right, port, subtract, span);
      }
      if (left.kind === "equation" && right.kind === "equation") {
        return {
          kind: "equation",
          lhs: subtract ? port.sub(left.lhs, right.lhs) : port.add(left.lhs, right.lhs),
          rhs: subtract ? port.sub(left.rhs, right.rhs) : port.add(left.rhs, right.rhs),
        } satisfies EquationValue;
      }
      if (left.kind === "equation" && (right.kind === "symbol" || right.kind === "expr")) {
        return equationOperand(left, right, port, subtract);
      }
      if ((left.kind === "symbol" || left.kind === "expr") && right.kind === "equation") {
        return equationOperand(right, left, port, subtract);
      }
      if (operator === "+" && left.kind === "list" && right.kind === "list") {
        return { kind: "list", items: [...left.items, ...right.items] };
      }
      return unsupported(operator, left, right, span);
    }
    case "*": {
      if ((left.kind === "symbol" || left.kind === "expr") && (right.kind === "symbol" || right.kind === "expr")) {
        return makeExpr(port.mul(left.expr, right.expr));
      }
      if (left.kind === "matrix" && right.kind === "matrix") {
        return matrixMultiply(left, right, port, span);
      }
      if (left.kind === "matrix" && (right.kind === "symbol" || right.kind === "expr")) {
        return matrixScale(left, right, port);
      }
      if ((left.kind === "symbol" || left.kind === "expr") && right.kind === "matrix") {
        return matrixScale(right, left, port);
      }
      if (left.kind === "equation" && (right.kind === "symbol" || right.kind === "expr")) {
        return {
          kind: "equation",
          lhs: port.mul(left.lhs, right.expr),
          rhs: port.mul(left.rhs, right.expr),
        };
      }
      if ((left.kind === "symbol" || left.kind === "expr") && right.kind === "equation") {
        return {
          kind: "equation",
          lhs: port.mul(left.expr, right.lhs),
          rhs: port.mul(left.expr, right.rhs),
        };
      }
      return unsupported(operator, left, right, span);
    }
    case "/": {
      if ((left.kind === "symbol" || left.kind === "expr") && (right.kind === "symbol" || right.kind === "expr")) {
        if (port.exprIsZero(right.expr)) {
          fail("domain", "E404", span, t("operators.divideByZero"), t("operators.divideByZeroHint"));
        }
        return makeExpr(port.div(left.expr, right.expr));
      }
      if (left.kind === "matrix" && (right.kind === "symbol" || right.kind === "expr")) {
        return matrixDivide(left, right, port, span);
      }
      if (left.kind === "equation" && (right.kind === "symbol" || right.kind === "expr")) {
        if (port.exprIsZero(right.expr)) {
          fail("domain", "E404", span, t("operators.divideByZero"), t("operators.divideEquationByZeroHint"));
        }
        return {
          kind: "equation",
          lhs: port.div(left.lhs, right.expr),
          rhs: port.div(left.rhs, right.expr),
        };
      }
      return unsupported(operator, left, right, span);
    }
    case "^":
    case "**": {
      if ((left.kind === "symbol" || left.kind === "expr") && (right.kind === "symbol" || right.kind === "expr")) {
        return makeExpr(port.pow(left.expr, right.expr));
      }
      if (left.kind === "matrix") {
        const exponent = isIntExpr(right, port);
        if (exponent === null) {
          fail(
            "type",
            "E305",
            span,
            t("operators.matrixExponentInteger"),
            t("operators.matrixExponentIntegerHint"),
          );
        }
        return matrixPower(left, exponent, port, span);
      }
      return unsupported(operator, left, right, span);
    }
    case "||": {
      if ((left.kind === "symbol" || left.kind === "expr") && (right.kind === "symbol" || right.kind === "expr")) {
        return makeExpr(port.parallel([left.expr, right.expr]));
      }
      return unsupported(operator, left, right, span);
    }
  }
}

/** Relation dispatch: `==` creates an equation, the rest inequalities. */
export function applyRelation(
  operator: RelationOperator,
  left: ZymValue,
  right: ZymValue,
  _port: ZymEnginePort,
  span: Span,
): ZymValue {
  if (
    (left.kind !== "symbol" && left.kind !== "expr") ||
    (right.kind !== "symbol" && right.kind !== "expr")
  ) {
    unsupported(operator, left, right, span);
  }
  if (operator === "==") {
    return { kind: "equation", lhs: left.expr, rhs: right.expr } satisfies EquationValue;
  }
  return {
    kind: "inequality",
    op: operator,
    lhs: left.expr,
    rhs: right.expr,
  };
}

/** Unary operator dispatch (§5.2). */
export function applyUnary(
  operator: UnaryOperator,
  value: ZymValue,
  port: ZymEnginePort,
  span: Span,
): ZymValue {
  if (operator === "+") {
    if (value.kind === "symbol" || value.kind === "expr" || value.kind === "matrix" || value.kind === "equation") {
      return value;
    }
    return unsupported(operator, value, null, span);
  }

  switch (value.kind) {
    case "symbol":
    case "expr":
      return makeExpr(port.neg(value.expr));
    case "matrix": {
      const rows: import("zym-wasm").ZymExpr[][] = [];
      for (let row = 0; row < value.rows; row += 1) {
        const line: import("zym-wasm").ZymExpr[] = [];
        for (let col = 0; col < value.cols; col += 1) {
          line.push(port.neg(port.matrixGet(value.mat, row, col)));
        }
        rows.push(line);
      }
      return {
        kind: "matrix",
        mat: port.matrixFromRows(rows),
        rows: value.rows,
        cols: value.cols,
      };
    }
    case "equation":
      return {
        kind: "equation",
        lhs: port.neg(value.lhs),
        rhs: port.neg(value.rhs),
      };
    default:
      return unsupported(operator, value, null, span);
  }
}

/** Matrix/list element access helpers used by the evaluator and builtins. */
export function matrixRow(matrix: MatrixValue, row: number, port: ZymEnginePort): ZymValue {
  const items: ZymValue[] = [];
  for (let col = 0; col < matrix.cols; col += 1) {
    items.push({ kind: "expr", expr: port.matrixGet(matrix.mat, row, col) });
  }
  return { kind: "list", items };
}

export function matrixCell(matrix: MatrixValue, row: number, col: number, port: ZymEnginePort): ZymValue {
  return { kind: "expr", expr: port.matrixGet(matrix.mat, row, col) };
}

export function emptyZeroMatrix(rows: number, cols: number, port: ZymEnginePort): MatrixValue {
  return zeroMatrix(rows, cols, port);
}
