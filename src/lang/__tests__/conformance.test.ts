/**
 * ZymLang v2.0 §10 conformance suite (T01–T14).
 *
 * T01–T06 drive the real vendored zym-wasm build (init + ZymAdapter), not a
 * mock. The remaining cases exercise the same evaluator over the real engine.
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { beforeAll, describe, expect, it } from "vitest";
import init, * as zym from "zym-wasm";

import { ZymAdapter } from "../../engine/zymAdapter.ts";
import { analyze } from "../analyzer.ts";
import type { ReplMode } from "../ast.ts";
import { Evaluator } from "../evaluator.ts";
import { formatValue } from "../format.ts";
import { parse } from "../parser.ts";
import type { Diagnostic } from "../span.ts";
import type { ZymValue } from "../types.ts";

const wasmBytes = readFileSync(
  fileURLToPath(new URL("../../../vendor/zym-wasm/zym_wasm_bg.wasm", import.meta.url)),
);

beforeAll(async () => {
  await init({ module_or_path: wasmBytes });
});

interface Session {
  readonly adapter: ZymAdapter;
  readonly evaluator: Evaluator;
  eval(line: string, seq: number): ZymValue;
  exec(line: string, seq: number): void;
  evalWithDiagnostics(line: string, seq: number): { value: ZymValue | null; diagnostics: Diagnostic[] };
  infix(value: ZymValue): string;
  latex(value: ZymValue): string;
}

function newSession(mode: ReplMode = "math"): Session {
  const adapter = new ZymAdapter(zym, mode);
  const evaluator = new Evaluator(adapter);
  const run = (line: string, seq: number): ZymValue => {
    const parsed = parse(line, evaluator.mode);
    expect(parsed.diagnostics, `${line}: ${JSON.stringify(parsed.diagnostics)}`).toHaveLength(0);
    const report = evaluator.evaluate(parsed.program, seq);
    if (report.outcome.status !== "value") {
      throw new Error(`${line}: expected value, got ${JSON.stringify(report.outcome)}`);
    }
    return report.outcome.value;
  };
  return {
    adapter,
    evaluator,
    eval: run,
    exec(line, seq) {
      const parsed = parse(line, evaluator.mode);
      expect(parsed.diagnostics, `${line}: ${JSON.stringify(parsed.diagnostics)}`).toHaveLength(0);
      evaluator.evaluate(parsed.program, seq);
    },
    evalWithDiagnostics(line, seq) {
      const parsed = parse(line, evaluator.mode);
      if (parsed.diagnostics.length > 0) {
        return { value: null, diagnostics: [...parsed.diagnostics] };
      }
      try {
        const report = evaluator.evaluate(parsed.program, seq);
        if (report.outcome.status !== "value") {
          return { value: null, diagnostics: [] };
        }
        return { value: report.outcome.value, diagnostics: [] };
      } catch (error) {
        const diagnostic = (error as { diagnostic?: Diagnostic }).diagnostic;
        return { value: null, diagnostics: diagnostic ? [diagnostic] : [] };
      }
    },
    infix(value) {
      return formatValue(value, adapter, evaluator.mode).infix;
    },
    latex(value) {
      return formatValue(value, adapter, evaluator.mode).latex;
    },
  };
}

function expectError(
  session: Session,
  line: string,
  code: string,
  seq: number,
): Diagnostic {
  const result = session.evalWithDiagnostics(line, seq);
  const diagnostic = result.diagnostics[0];
  expect(diagnostic, `${line}: expected ${code}`).toBeDefined();
  expect(diagnostic?.code).toBe(code);
  return diagnostic!;
}

describe("v2.0 conformance T01–T14", () => {
  it("T01: bind equations and solve the system into List<Dict>", () => {
    const session = newSession();
    session.eval("equation1 = x + y == 10", 1);
    session.eval("equation2 = x - y == 2", 2);
    const solved = session.eval("solve_system([equation1, equation2], [x, y])", 3);

    expect(solved.kind).toBe("list");
    if (solved.kind !== "list") return;
    expect(solved.items).toHaveLength(1);
    const dict = solved.items[0]!;
    expect(dict.kind).toBe("dict");
    if (dict.kind !== "dict") return;
    const entries = Object.fromEntries(
      dict.entries.map((entry) => [
        entry.key.kind === "symbol" ? entry.key.name : "?",
        entry.val.kind === "expr" || entry.val.kind === "symbol" ? session.infix(entry.val) : "?",
      ]),
    );
    expect(entries).toEqual({ x: "6", y: "4" });
    expect(session.latex(solved)).toContain("x = 6");
  });

  it("T02: sol = _ keeps the dict and subs consumes sol[0]", () => {
    const session = newSession();
    session.eval("equation1 = x + y == 10", 1);
    session.eval("equation2 = x - y == 2", 2);
    session.eval("solve_system([equation1, equation2], [x, y])", 3);
    session.eval("sol = _", 4);
    const substituted = session.eval("subs(x^2 + y^2, sol[0])", 5);
    expect(session.infix(substituted)).toBe("52");
  });

  it("T03: equation + equation adds both sides", () => {
    const session = newSession();
    session.eval("eq1 = x + y == 10", 1);
    session.eval("eq2 = x - y == 2", 2);
    const sum = session.eval("eq1 + eq2", 3);
    expect(sum.kind).toBe("equation");
    if (sum.kind !== "equation") return;
    expect(session.adapter.exprInfix(sum.lhs, "math")).toBe("2*x");
    expect(session.adapter.exprInfix(sum.rhs, "math")).toBe("12");
  });

  it("T04: equation members and simplify keep the equation first-class", () => {
    const session = newSession();
    session.eval("eq = x + 1 == 0", 1);
    const lhs = session.eval("eq.lhs", 2);
    const rhs = session.eval("eq.rhs", 3);
    const simplified = session.eval("simplify(eq)", 4);
    expect(session.infix(lhs)).toBe("x + 1");
    expect(session.infix(rhs)).toBe("0");
    expect(simplified.kind).toBe("equation");
  });

  it("T05: a bound variable cannot be used as a BindSymbol (E302, precise span)", () => {
    const session = newSession();
    session.eval("x = 3", 1);
    const line = "diff(x^2, x)";
    const diagnostic = expectError(session, line, "E302", 2);
    expect(line.slice(diagnostic.span.start, diagnostic.span.end)).toBe("x");
    expect(diagnostic.span.start).toBe(line.lastIndexOf("x"));
    expect(diagnostic.message).toContain("当前已绑定为 3");
  });

  it("T06: an equation passed to Expr is E301 with a .lhs hint", () => {
    const session = newSession();
    session.eval("eq = x + y == 10", 1);
    const line = "diff(eq, x)";
    const diagnostic = expectError(session, line, "E301", 2);
    expect(line.slice(diagnostic.span.start, diagnostic.span.end)).toBe("eq");
    expect(diagnostic.message).toContain("收到等式");
    expect(diagnostic.hint ?? "").toContain(".lhs");
  });

  it("T07: a single = is a syntax error E105 at the = token", () => {
    const parsed = parse("solve(x = 2, x)", "math");
    const diagnostic = parsed.diagnostics.find((item) => item.code === "E105");
    expect(diagnostic).toBeDefined();
    expect("solve(x = 2, x)".slice(diagnostic!.span.start, diagnostic!.span.end)).toBe("=");
  });

  it("T08: nested lists promote to a matrix; inverse and product work", () => {
    const session = newSession();
    const matrix = session.eval("A = [[1, x], [0, 1]]", 1);
    expect(matrix.kind).toBe("matrix");

    const inverse = session.eval("A^-1", 2);
    expect(inverse.kind).toBe("matrix");
    if (inverse.kind !== "matrix") return;
    expect(session.adapter.exprInfix(inverse.mat.get(0, 0), "math")).toBe("1");
    expect(session.adapter.exprInfix(inverse.mat.get(0, 1), "math")).toBe("-x");
    expect(session.adapter.exprInfix(inverse.mat.get(1, 0), "math")).toBe("0");
    expect(session.adapter.exprInfix(inverse.mat.get(1, 1), "math")).toBe("1");

    const product = session.eval("A * _", 3);
    expect(product.kind).toBe("matrix");
    if (product.kind !== "matrix") return;
    const entries = [0, 1].flatMap((row) =>
      [0, 1].map((col) => session.adapter.exprInfix(product.mat.get(row, col), "math")),
    );
    expect(entries).toEqual(["1", "0", "0", "1"]);
  });

  it("T09: hnf accepts an int matrix and rejects symbolic entries with (r, c)", () => {
    const session = newSession();
    const matrix = session.eval("M = [[2, 4], [0, 6]]", 1);
    expect(matrix.kind).toBe("matrix");
    const hnf = session.eval("hnf(M)", 2);
    expect(hnf.kind).toBe("matrix");
    if (hnf.kind !== "matrix") return;
    expect([0, 1].flatMap((row) =>
      [0, 1].map((col) => session.adapter.exprInfix(hnf.mat.get(row, col), "math")),
    )).toEqual(["2", "4", "0", "6"]);

    const bad = expectError(session, "hnf([[1, x], [0, 1]])", "E304", 3);
    expect(bad.message).toContain("(0, 1)");
  });

  it("T10: lexical closure captures a at definition time", () => {
    const session = newSession();
    session.eval("a = 2", 1);
    session.eval("f(t) = t^2 + a", 2);
    session.eval("a = 100", 3);
    const value = session.eval("f(3)", 4);
    expect(session.infix(value)).toBe("11");
  });

  it("supports zero-argument user functions and caps recursion at 64", () => {
    const session = newSession();
    session.eval("g() = 42", 1);
    expect(session.infix(session.eval("g()", 2))).toBe("42");

    session.eval("loop(x) = loop(x)", 3);
    const diagnostic = expectError(session, "loop(1)", "E405", 4);
    expect(diagnostic.message).toContain("64");
  });

  it("supplementary adapters: solve overloads, linear algebra, roots and N", () => {
    const session = newSession();
    const system = session.eval("solve([x + y == 3, x - y == 1], [x, y])", 1);
    expect(system.kind).toBe("list");
    const single = session.eval("solve(x^2 - 4, x)", 12);
    expect(single.kind).toBe("list");
    expect(session.infix(session.eval("solve(x^2 - 4 == 0, x)", 13))).toContain("2");

    session.eval("A = [[1, 2], [3, 4]]", 2);
    expect(session.infix(session.eval("det(A)", 3))).toBe("-2");
    expect(session.infix(session.eval("rank([[1,2],[2,4]])", 4))).toBe("1");
    expect(session.infix(session.eval("charpoly(A, lam)", 5))).toContain("lam^2");

    const transposed = session.eval("transpose([[1,2],[3,4]])", 6);
    expect(transposed.kind).toBe("matrix");
    if (transposed.kind === "matrix") {
      expect(session.adapter.exprInfix(transposed.mat.get(0, 1), "math")).toBe("3");
    }

    const roots = session.eval("roots(x^2 - 4, x)", 7);
    expect(roots.kind).toBe("list");
    const coefficients = session.eval("poly_coeffs(x^3 + 2*x + 1, x)", 8);
    expect(coefficients.kind).toBe("list");
    const numeric = session.eval("N(pi, 15)", 9);
    expect(session.infix(numeric)).toContain("3.14159");
    const substituted = session.eval("subs(x^2 + y, x, 3)", 10);
    expect(session.infix(substituted)).toBe("y + 9");
    const parametric = session.eval("solve_parametric([x - a == 0], [x])", 11);
    expect(parametric.kind).toBe("list");
    const fromLatex = session.eval('from_latex("\\\\frac{x}{2}")', 14);
    expect(fromLatex.kind).toBe("expr");
    expect(session.eval("pi + 1", 15).kind).toBe("expr");
    expect(session.eval("e^x", 16).kind).toBe("expr");
    expect(session.eval("i*2", 17).kind).toBe("expr");
  });

  it("supplementary transforms: apart/collect, calculus, sums, factor_list, RootOf", () => {
    const session = newSession();
    expect(session.eval("apart(1/(x*(x+1)), x)", 1).kind).toBe("expr");
    expect(session.eval("collect(x^2 + x*y + x, x)", 2).kind).toBe("expr");
    expect(session.eval("series(sin(x), x, 0, 6)", 3).kind).toBe("expr");
    expect(session.eval("integrate(x*sin(x), x)", 4).kind).toBe("expr");
    expect(session.infix(session.eval("limit(sin(x)/x, x, 0)", 5))).toBe("1");
    expect(session.infix(session.eval("sum(k, k, 1, 10)", 6))).toBe("55");
    expect(session.eval("factor_list(x^2 - 1)", 7).kind).toBe("list");
    expect(session.eval("RootOf(x^2 - 1, x, 0)", 8).kind).toBe("expr");
  });

  it("releases lowercase i as a symbol only in circuit mode", () => {
    const math = newSession("math");
    const imaginary = math.eval("i", 1);
    expect(imaginary.kind).toBe("expr");

    const circuit = newSession("circuit");
    const current = circuit.eval("i", 1);
    expect(current.kind).toBe("symbol");
    if (current.kind === "symbol") expect(current.name).toBe("i");

    const upper = circuit.eval("I", 2);
    expect(upper.kind).toBe("expr");
  });

  it("T11: circuit || and expand_parallel", () => {
    const session = newSession("circuit");
    session.exec("mode circuit", 1);
    const z = session.eval("Z = R1 + R2 || (1/(s*C))", 2);
    expect(session.infix(z)).toContain("||");
    const expanded = session.eval("expand_parallel(Z)", 3);
    expect(session.infix(expanded)).not.toContain("||");
    expect(session.latex(expanded)).not.toContain("\\parallel");
  });

  it("T12: 0.1 + 0.2 is exactly 3/10", () => {
    const session = newSession();
    const value = session.eval("0.1 + 0.2", 1);
    expect(session.infix(value)).toBe("3/10");
    expect(session.latex(value)).toBe("\\frac{3}{10}");
  });

  it("T13: assume x > 0 drives refine and ask", () => {
    const session = newSession();
    session.exec("assume x > 0", 1);
    const refined = session.eval("refine(sqrt(x^2))", 2);
    expect(session.infix(refined)).toBe("x");
    const answer = session.eval('ask(x, "positive")', 3);
    expect(answer).toEqual({ kind: "bool", value: true });
  });

  it("T14: reserved assignment, bare function and x(y+1)", () => {
    const check = (source: string) => analyze(parse(source, "math").program, { mode: "math" });
    expect(check("sin = 1").some((item) => item.code === "E201")).toBe(true);
    expect(check("sin * x").some((item) => item.code === "E202")).toBe(true);
    const warning = check("x(y + 1)").find((item) => item.code === "W201");
    expect(warning?.severity).toBe("warning");
  });

  it("Batch W1: solves inequalities natively via solve and solve_inequality", () => {
    const session = newSession();
    const ltSol = session.eval("solve(x^2 < 4, x)", 1);
    expect(ltSol.kind).toBe("expr");
    expect(session.infix(ltSol)).toContain("-2");
    expect(session.infix(ltSol)).toContain("2");
    expect(session.latex(ltSol).length).toBeGreaterThan(0);

    const ratSol = session.eval("solve_inequality((x - 1)/(x + 2) >= 0, x)", 2);
    expect(ratSol.kind).toBe("expr");
    expect(session.infix(ratSol)).toContain("-2");
    expect(session.infix(ratSol)).toContain("1");
  });

  it("Batch W1: full 13-predicate assumptions, 3-valued ask, unassume and simplify_with_assumptions", () => {
    const session = newSession();
    session.exec("assume x > 0", 1);
    expect(session.eval('ask(x, "positive")', 2)).toEqual({ kind: "bool", value: true });
    expect(session.eval('ask(x, "negative")', 3)).toEqual({ kind: "bool", value: false });
    expect(session.eval('ask(x, "integer")', 4)).toEqual({ kind: "bool", value: null });
    expect(session.eval('ask(x^2 + 1, "positive")', 5)).toEqual({ kind: "bool", value: true });
    expect(session.infix(session.eval("simplify_with_assumptions(sqrt(x^2))", 6))).toBe("x");

    const contra = session.evalWithDiagnostics("assume x < 0", 7);
    expect(contra.diagnostics[0]?.code).toBe("E405");
    expect(session.eval('ask(x, "positive")', 8)).toEqual({ kind: "bool", value: true });

    session.exec("unassume x", 9);
    expect(session.eval('ask(x, "positive")', 10)).toEqual({ kind: "bool", value: null });

    session.exec("assume x < 0", 11);
    expect(session.infix(session.eval("refine(sqrt(x^2))", 12))).toBe("-x");

    session.exec("assume z: zero", 13);
    expect(session.eval('ask(z, "zero")', 14)).toEqual({ kind: "bool", value: true });
  });

  it("Batch W1: native matrix arithmetic, rank, transpose, nullspace, trace, row_join and col_join", () => {
    const session = newSession();
    session.eval("A = [[1, 2], [3, 4]]", 1);
    session.eval("B = [[2, 0], [1, 2]]", 2);

    expect(session.infix(session.eval("trace(A)", 3))).toBe("5");
    expect(session.infix(session.eval("rank([[1, 2], [2, 4]])", 4))).toBe("1");
    expect(session.eval("nullspace([[1, 2], [2, 4]])", 5).kind).toBe("list");
    expect(session.infix(session.eval("A + B", 6))).toBe("[[3, 2], [4, 6]]");
    expect(session.infix(session.eval("A - B", 7))).toBe("[[-1, 2], [2, 2]]");
    expect(session.infix(session.eval("2 * A", 8))).toBe("[[2, 4], [6, 8]]");
    expect(session.infix(session.eval("-A", 9))).toBe("[[-1, -2], [-3, -4]]");
    expect(session.infix(session.eval("row_join(A, B)", 10))).toBe("[[1, 2, 2, 0], [3, 4, 1, 2]]");
    expect(session.infix(session.eval("col_join(A, B)", 11))).toBe("[[1, 2], [3, 4], [2, 0], [1, 2]]");
  });

  it("Batch W1: from_latex equations/inequalities, piecewise and count_ops", () => {
    const session = newSession();
    const eq = session.eval('from_latex("x^2 + 1 = 0")', 1);
    expect(eq.kind).toBe("equation");

    const ineq = session.eval('from_latex("x \\\\le y")', 2);
    expect(ineq.kind).toBe("inequality");
    if (ineq.kind === "inequality") {
      expect(ineq.op).toBe("<=");
    }

    const badTex = expectError(session, 'from_latex("\\\\frac{1}{")', "E503", 3);
    expect(badTex.message).toContain("LaTeX");

    const pw = session.eval("piecewise([[x, x > 0], [-x, true]])", 4);
    expect(pw.kind).toBe("expr");
    expect(session.infix(pw)).toContain("piecewise");

    const ops = session.eval("count_ops(x^2 + 2*x + 1)", 5);
    expect(Number(session.infix(ops))).toBeGreaterThanOrEqual(3);
  });
});
