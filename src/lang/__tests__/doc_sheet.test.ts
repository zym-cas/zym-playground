/**
 * Live-sheet document tests: block splitting + whole-document evaluation.
 *
 * These drive the real vendored zym-wasm build through ZymAdapter, exactly like
 * the conformance suite, but through `evaluateDocument` (the Worker's path).
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { beforeAll, describe, expect, it } from "vitest";
import init, * as zym from "zym-wasm";

import { ZymAdapter } from "../../engine/zymAdapter.ts";
import { evaluateDocument } from "../../engine/documentEval.ts";
import { blockAtLine, splitDocument } from "../docBlocks.ts";
import { ACCEPTANCE_SHEET, SHEET_EXAMPLES, STARTER_SHEET } from "../../examples.ts";

const wasmBytes = readFileSync(
  fileURLToPath(new URL("../../../vendor/zym-wasm/zym_wasm_bg.wasm", import.meta.url)),
);

beforeAll(async () => {
  await init({ module_or_path: wasmBytes });
});

function adapter(mode: "math" | "circuit" = "math"): ZymAdapter {
  return new ZymAdapter(zym, mode);
}

describe("splitDocument", () => {
  it("turns every physical line into its own block", () => {
    const blocks = splitDocument("a = 1\nb = 2\nc = a + b");
    expect(blocks).toHaveLength(3);
    expect(blocks.map((block) => [block.startLine, block.endLine])).toEqual([
      [1, 1],
      [2, 2],
      [3, 3],
    ]);
    expect(blocks[2]!.source).toBe("c = a + b");
  });

  it("keeps a multi-line bracket group in one block", () => {
    const source = "A = [[1, x],\n     [0, 1]]\nA^-1";
    const blocks = splitDocument(source);
    expect(blocks).toHaveLength(2);
    expect(blocks[0]!.startLine).toBe(1);
    expect(blocks[0]!.endLine).toBe(2);
    expect(blocks[0]!.source).toBe("A = [[1, x],\n     [0, 1]]");
    expect(blocks[1]!.source).toBe("A^-1");
    expect(blocks[0]!.endOffset).toBe(source.indexOf("\nA^-1"));
    expect(source.slice(blocks[1]!.startOffset, blocks[1]!.endOffset)).toBe("A^-1");
  });

  it("marks blank and comment-only lines without evaluating them", () => {
    const blocks = splitDocument("# 注释\n\nx + 1\n  # 尾注");
    expect(blocks.map((block) => block.isCommentOrBlank)).toEqual([true, true, false, true]);
    expect(blocks[2]!.source).toBe("x + 1");
  });

  it("ignores brackets inside strings, backticks and line comments", () => {
    const blocks = splitDocument('a = "((["\nb = `(x`\nc = 1 # )]]\nd = 2');
    expect(blocks).toHaveLength(4);
    expect(blocks.every((block) => block.startLine === block.endLine)).toBe(true);
  });

  it("keeps a comment line inside a continuation in the same block", () => {
    const source = "A = [[1, 2],\n# 第二行\n     [3, 4]]\nA";
    const blocks = splitDocument(source);
    expect(blocks).toHaveLength(2);
    expect(blocks[0]!.startLine).toBe(1);
    expect(blocks[0]!.endLine).toBe(3);
  });

  it("covers a trailing empty line and exposes blockAtLine", () => {
    const blocks = splitDocument("a = 1\n");
    expect(blocks).toHaveLength(2);
    expect(blocks[1]!.startLine).toBe(2);
    expect(blocks[1]!.isCommentOrBlank).toBe(true);
    expect(blockAtLine(blocks, 2)?.startLine).toBe(2);
    expect(blockAtLine(blocks, 99)).toBeNull();
  });
});

describe("evaluateDocument", () => {
  it("links a changed equation constant through solve_system and subs", () => {
    const base = [
      "# 联立方程求解与验算",
      "eq1 = x + y == 10",
      "eq2 = x - y == 2",
      "sol = solve_system([eq1, eq2], [x, y])",
      "subs(x^2 + y^2, sol[0])",
    ].join("\n");

    const report = evaluateDocument(adapter(), base, "math");
    expect(report.blocks).toHaveLength(5);
    expect(report.blocks[0]!.status).toBe("empty");
    expect(report.blocks[1]!.latex).toBe("x + y = 10");
    expect(report.blocks[3]!.latex).toContain("x = 6");
    expect(report.blocks[3]!.latex).toContain("y = 4");
    expect(report.blocks[4]!.latex).toBe("52");
    expect(report.blocks.map((block) => block.stepIndex)).toEqual([null, 1, 2, 3, 4]);

    // Editing line 2 must update every dependent result below it.
    const edited = base.replace("x + y == 10", "x + y == 12");
    const next = evaluateDocument(adapter(), edited, "math");
    expect(next.blocks[3]!.latex).toContain("x = 7");
    expect(next.blocks[3]!.latex).toContain("y = 5");
    expect(next.blocks[4]!.latex).toBe("74");
    expect(next.blocks[4]!.stepIndex).toBe(4);
  });

  it("contains a broken line without clearing earlier or later results", () => {
    const source = ["a = 2", "b = a + 1", "b + *", "c = 10", "c * 2"].join("\n");
    const report = evaluateDocument(adapter(), source, "math");

    expect(report.blocks[0]!.status).toBe("value");
    expect(report.blocks[0]!.latex).toBe("2");
    expect(report.blocks[1]!.latex).toBe("3");
    expect(report.blocks[2]!.status).toBe("error");
    expect(report.blocks[2]!.diagnostics.length).toBeGreaterThan(0);
    // Diagnostics are mapped into whole-document coordinates.
    const diagnostic = report.blocks[2]!.diagnostics[0]!;
    expect(diagnostic.span.start).toBeGreaterThanOrEqual(source.indexOf("b + *"));
    expect(diagnostic.span.end).toBeLessThanOrEqual(source.indexOf("c = 10"));
    expect(report.blocks[3]!.latex).toBe("10");
    expect(report.blocks[4]!.latex).toBe("20");
  });

  it("evaluates a multi-line symbolic matrix block and its inverse", () => {
    const source = ["A = [[1, x],", "     [0, 1]]", "A^-1", "det(A)"].join("\n");
    const report = evaluateDocument(adapter(), source, "math");

    expect(report.blocks).toHaveLength(3);
    expect(report.blocks[0]!.endLine).toBe(2);
    expect(report.blocks[0]!.latex).toContain("\\begin{bmatrix}");
    expect(report.blocks[1]!.latex).toContain("\\begin{bmatrix}");
    expect(report.blocks[1]!.latex).toContain("-x");
    expect(report.blocks[2]!.latex).toBe("1");
  });

  it("records assumptions and unit statements as readable notes", () => {
    const source = ["assume x > 0", "refine(sqrt(x^2))", "vars"].join("\n");
    const report = evaluateDocument(adapter(), source, "math");
    expect(report.blocks[0]!.status).toBe("assumption");
    expect(report.blocks[0]!.note).toContain("x > 0");
    expect(report.blocks[1]!.latex).toBe("x");
    expect(report.blocks[2]!.status).toBe("meta");
    expect(report.blocks[2]!.note).toContain("变量");
    expect([...report.session.bindings().keys()]).toEqual([]);
  });

  it("supports _ and _n across document blocks", () => {
    const source = ["10 + 5", "_ * 2", "_1 + 1"].join("\n");
    const report = evaluateDocument(adapter(), source, "math");
    expect(report.blocks.map((block) => block.latex)).toEqual(["15", "30", "16"]);
    expect(report.blocks.map((block) => block.stepIndex)).toEqual([1, 2, 3]);
  });

  it("evaluates circuit parallel blocks in circuit mode", () => {
    const source = [
      "R1 = 10",
      "R2 = 20",
      "R1*R2/(R1 + R2)",
      "a || b",
      "expand_parallel((a || b) || c)",
    ].join("\n");
    const report = evaluateDocument(adapter("circuit"), source, "circuit");
    expect(report.mode).toBe("circuit");
    expect(report.blocks[3]!.latex).toContain("\\parallel");
    expect(report.blocks[2]!.latex).toBe("\\frac{20}{3}");
    expect(report.blocks[4]!.latex).not.toContain("\\parallel");
  });
});

describe("shipped sheets", () => {
  it("evaluates the starter, all examples and the acceptance sheet without block errors", () => {
    const sheets = [
      { name: "starter", mode: "math" as const, source: STARTER_SHEET },
      ...SHEET_EXAMPLES.map((example) => ({
        name: example.id,
        mode: example.mode,
        source: example.source,
      })),
      { name: "acceptance", mode: "circuit" as const, source: ACCEPTANCE_SHEET },
    ];

    for (const sheet of sheets) {
      const report = evaluateDocument(adapter(sheet.mode), sheet.source, sheet.mode);
      const errors = report.blocks.filter((block) => block.status === "error");
      expect(errors, `${sheet.name}: ${JSON.stringify(errors)}`).toHaveLength(0);
      expect(
        report.blocks.some((block) => block.status === "value"),
        `${sheet.name} should produce at least one value`,
      ).toBe(true);
    }
  });
});
