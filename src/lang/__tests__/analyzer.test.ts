import { describe, expect, it } from "vitest";

import { analyze } from "../analyzer.ts";
import { parse } from "../parser.ts";
import type { ReplMode } from "../ast.ts";

function diagnostics(source: string, mode: ReplMode = "math") {
  const parsed = parse(source, mode);
  return analyze(parsed.program, { mode });
}

describe("static analyzer", () => {
  it("E201: rejects assigning to a builtin function or a history slot", () => {
    const found = diagnostics("sin = 1");
    expect(found.some((item) => item.code === "E201" && item.severity === "error")).toBe(true);
    expect(diagnostics("_ = 1").some((item) => item.code === "E201")).toBe(true);
    expect(diagnostics("_2 = 1").some((item) => item.code === "E201")).toBe(true);
  });

  it("allows backtick-escaped names to opt out of the reserved namespace", () => {
    expect(diagnostics("`sin` = 1").some((item) => item.code === "E201")).toBe(false);
    expect(diagnostics("`i` = 1", "math").some((item) => item.code === "E201")).toBe(false);
  });

  it("E202: rejects a builtin function used as a value", () => {
    const found = diagnostics("sin * x");
    expect(found.some((item) => item.code === "E202")).toBe(true);
  });

  it("E203: checks builtin arity statically", () => {
    const found = diagnostics("diff(x^2)");
    const error = found.find((item) => item.code === "E203");
    expect(error).toBeDefined();
    expect(error?.message).toContain("2–3");
  });

  it("W201: warns when an unknown symbol is followed by parentheses", () => {
    const found = diagnostics("x(y + 1)");
    const warning = found.find((item) => item.code === "W201");
    expect(warning?.severity).toBe("warning");
    expect(warning?.span).toEqual({ start: 0, end: 1 });
  });

  it("does not warn for builtins or user functions", () => {
    expect(diagnostics("sin(x)")).toHaveLength(0);
    expect(diagnostics("f(t) = t^2 + 1; f(2)")).toHaveLength(0);
  });

  it("does not warn about a user function's own parameters", () => {
    expect(diagnostics("f(x) = x + 1")).toHaveLength(0);
  });

  it("releases i in circuit mode but not in math mode", () => {
    expect(diagnostics("i = 1", "math").some((item) => item.code === "E201")).toBe(true);
    expect(diagnostics("i = 1", "circuit").some((item) => item.code === "E201")).toBe(false);
    expect(diagnostics("I = 1", "circuit").some((item) => item.code === "E201")).toBe(true);
  });

  it("keeps the KaTeX preview independent from evaluation", () => {
    // The analyzer is a pure AST consumer: no wasm initialization is needed.
    expect(diagnostics("equation1 = x + y == 10")).toHaveLength(0);
  });
});
