import { describe, expect, it } from "vitest";

import type { BinaryExpr, Expr, RelationExpr, UnaryExpr } from "../ast.ts";
import { lex } from "../lexer.ts";
import { parse } from "../parser.ts";

function firstExpr(source: string, mode: "math" | "circuit" = "math"): Expr {
  const result = parse(source, mode);
  expect(result.diagnostics, JSON.stringify(result.diagnostics)).toHaveLength(0);
  const statement = result.program.statements[0];
  expect(statement?.kind).toBe("expr");
  if (statement?.kind !== "expr") throw new Error("unreachable");
  return statement.expr;
}

function binary(expr: Expr): BinaryExpr {
  expect(expr.kind).toBe("binary");
  return expr as BinaryExpr;
}

function unary(expr: Expr): UnaryExpr {
  expect(expr.kind).toBe("unary");
  return expr as UnaryExpr;
}

describe("lexer", () => {
  it("keeps exact numeric literal text", () => {
    const { tokens } = lex("0.1 + 0.2 + 1.5e-3");
    const numbers = tokens.filter((token) => token.kind === "number").map((token) => token.text);
    expect(numbers).toEqual(["0.1", "0.2", "1.5e-3"]);
  });

  it("preserves LaTeX backslashes inside string literals", () => {
    const simple = lex('"\\frac{x}{2}"').tokens[0]!;
    expect(simple.stringValue).toBe("\\frac{x}{2}");
    const escaped = lex('"\\\\frac{x}{2}"').tokens[0]!;
    expect(escaped.stringValue).toBe("\\frac{x}{2}");
  });

  it("recognises history refs, escaped identifiers, Unicode and comments", () => {
    const { tokens } = lex("_ + _2 + R_1 + ω_0 + `i` # comment");
    expect(tokens.filter((token) => token.kind === "hist").map((token) => token.history)).toEqual([
      "last",
      2,
    ]);
    expect(tokens.filter((token) => token.kind === "ident").map((token) => token.name)).toEqual([
      "R_1",
      "ω_0",
      "i",
    ]);
    expect(tokens.at(-1)?.kind).toBe("eof");
  });
});

describe("Pratt binding powers", () => {
  it("parses -x^2 as -(x^2)", () => {
    const expr = unary(firstExpr("-x^2"));
    expect(expr.operator).toBe("-");
    const power = binary(expr.operand);
    expect(power.operator).toBe("^");
    expect(power.left.kind).toBe("ident");
  });

  it("parses x^-2 as x^(-2)", () => {
    const power = binary(firstExpr("x^-2"));
    expect(power.operator).toBe("^");
    const exponent = unary(power.right);
    expect(exponent.operator).toBe("-");
  });

  it("makes ^ right-associative", () => {
    const outer = binary(firstExpr("a^b^c"));
    expect(outer.operator).toBe("^");
    expect(outer.left.kind).toBe("ident");
    const inner = binary(outer.right);
    expect(inner.operator).toBe("^");
  });

  it("puts circuit || strictly between + and *", () => {
    const plus = binary(firstExpr("R1 + R2 || R3", "circuit"));
    expect(plus.operator).toBe("+");
    const parallel = binary(plus.right);
    expect(parallel.operator).toBe("||");

    const parallelOuter = binary(firstExpr("R1 || R2 * R3", "circuit"));
    expect(parallelOuter.operator).toBe("||");
    expect(binary(parallelOuter.right).operator).toBe("*");
  });

  it("rejects || in math mode", () => {
    const result = parse("R1 || R2", "math");
    expect(result.diagnostics[0]?.code).toBe("E101");
  });
});

describe("implicit multiplication table", () => {
  it.each([
    ["2x", "2", "x"],
    ["2(x+1)", "2", "(x+1)"],
    ["2 sin(x)", "2", "sin(x)"],
    ["(a+b)x", "(a+b)", "x"],
    ["(x+1)(x-1)", "(x+1)", "(x-1)"],
    ["f(x)y", "f(x)", "y"],
    ["f(x)2", "f(x)", "2"],
  ])("parses %s as implicit multiplication", (source) => {
    const expr = binary(firstExpr(source));
    expect(expr.operator).toBe("*");
    expect(expr.implicit).toBe(true);
  });

  it("treats ident(...) as a call, never implicit multiplication", () => {
    const expr = firstExpr("f(x + 1)");
    expect(expr.kind).toBe("call");
  });

  it("reports E107 for an identifier followed by another identifier", () => {
    const result = parse("sin x", "math");
    expect(result.diagnostics[0]?.code).toBe("E107");
    expect(result.diagnostics[0]?.span).toEqual({ start: 4, end: 5 });
  });
});

describe("statement forms and errors", () => {
  it("distinguishes fn_def from assignment", () => {
    const fn = parse("f(t) = t^2 + 1", "math");
    expect(fn.program.statements[0]?.kind).toBe("fn_def");

    const assign = parse("x = 3", "math");
    expect(assign.program.statements[0]?.kind).toBe("assign");

    const relation = parse("f(x) == 0", "math");
    expect(relation.program.statements[0]?.kind).toBe("expr");
  });

  it("reports E105 for a single = inside an expression", () => {
    const result = parse("solve(x = 2, x)", "math");
    const diagnostic = result.diagnostics.find((item) => item.code === "E105");
    expect(diagnostic).toBeDefined();
    expect("solve(x = 2, x)".slice(diagnostic!.span.start, diagnostic!.span.end)).toBe("=");
  });

  it("reports E106 for chained relations", () => {
    const result = parse("a == b == c", "math");
    expect(result.diagnostics.some((item) => item.code === "E106")).toBe(true);
  });

  it("accepts a parenthesised continuation across newlines", () => {
    const expr = firstExpr("(x +\n y) * 2");
    expect(binary(expr).operator).toBe("*");
  });

  it("parses semicolon-separated statements and member/index chains", () => {
    const result = parse("a = 1; b = [[1, 2], [3, 4]]; b.T[0, 1]", "math");
    expect(result.diagnostics).toHaveLength(0);
    expect(result.program.statements).toHaveLength(3);
    const last = result.program.statements[2];
    expect(last?.kind).toBe("expr");
    if (last?.kind === "expr") expect(last.expr.kind).toBe("index");
  });

  it("parses exact relation equations", () => {
    const expr = firstExpr("x + y == 10");
    expect(expr.kind).toBe("relation");
    expect((expr as RelationExpr).operator).toBe("==");
  });
});
