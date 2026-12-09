/**
 * Interactive plot / bode coverage, driven by the real vendored zym-wasm build.
 *
 * The same adapter the Worker uses compiles the multi-output JIT programme,
 * pins a sweep session and re-samples it in place. These tests therefore cover
 * both the language surface (runtime value, free-parameter extraction, type
 * checks) and the fast channel (no recompilation between samples).
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { afterEach, beforeAll, describe, expect, it } from "vitest";
import init, * as zym from "zym-wasm";

import { evaluateDocument } from "../../engine/documentEval.ts";
import { ZymAdapter } from "../../engine/zymAdapter.ts";
import { Evaluator } from "../evaluator.ts";
import { formatValue } from "../format.ts";
import { parse } from "../parser.ts";
import type { ReplMode } from "../ast.ts";
import type { Diagnostic } from "../span.ts";
import type {
  BodePlotSample,
  CartesianPlotSample,
  GridPlotSample,
  PlotSamplePayload,
  PolarPlotSample,
  PlotValue,
  ZymValue,
} from "../types.ts";

const wasmBytes = readFileSync(
  fileURLToPath(new URL("../../../vendor/zym-wasm/zym_wasm_bg.wasm", import.meta.url)),
);

beforeAll(async () => {
  await init({ module_or_path: wasmBytes });
});

const sessions: ZymAdapter[] = [];

function newSession(mode: ReplMode = "math"): {
  adapter: ZymAdapter;
  evaluator: Evaluator;
  eval(line: string, seq: number): ZymValue;
  evalOrDiagnostic(
    line: string,
    seq: number,
  ): { value: ZymValue | null; diagnostic: Diagnostic | null };
  infix(value: ZymValue): string;
  latex(value: ZymValue): string;
} {
  const adapter = new ZymAdapter(zym, mode);
  sessions.push(adapter);
  const evaluator = new Evaluator(adapter);
  const run = (line: string, seq: number): ZymValue => {
    const parsed = parse(line, evaluator.mode);
    expect(parsed.diagnostics, `${line}: ${JSON.stringify(parsed.diagnostics)}`).toHaveLength(0);
    const report = evaluator.evaluate(parsed.program, seq);
    if (report.outcome.status !== "value") {
      throw new Error(`${line}: expected a value, got ${JSON.stringify(report.outcome)}`);
    }
    return report.outcome.value;
  };
  return {
    adapter,
    evaluator,
    eval: run,
    evalOrDiagnostic(line, seq) {
      const parsed = parse(line, evaluator.mode);
      if (parsed.diagnostics.length > 0) {
        return { value: null, diagnostic: parsed.diagnostics[0]! };
      }
      try {
        const report = evaluator.evaluate(parsed.program, seq);
        return report.outcome.status === "value"
          ? { value: report.outcome.value, diagnostic: null }
          : { value: null, diagnostic: null };
      } catch (error) {
        return {
          value: null,
          diagnostic: (error as { diagnostic?: Diagnostic }).diagnostic ?? null,
        };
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

afterEach(() => {
  for (const adapter of sessions.splice(0)) adapter.releasePlots();
});

function expectPlot(value: ZymValue): PlotValue {
  expect(value.kind).toBe("plot");
  return value as PlotValue;
}

function cart(sample: PlotSamplePayload): CartesianPlotSample {
  expect(sample.plotType).toBe("cartesian");
  return sample as CartesianPlotSample;
}

function bode(sample: PlotSamplePayload): BodePlotSample {
  expect(sample.plotType).toBe("bode");
  return sample as BodePlotSample;
}

function grid(sample: PlotSamplePayload): GridPlotSample {
  expect(sample.plotType === "surface3d" || sample.plotType === "contour").toBe(true);
  return sample as GridPlotSample;
}

function polarSample(sample: PlotSamplePayload): PolarPlotSample {
  expect(sample.plotType).toBe("polar");
  return sample as PolarPlotSample;
}

describe("series display ordering", () => {
  it("renders ascending powers with the remainder pinned last", () => {
    const session = newSession();
    const value = session.eval("series(cos(x), x, 0, 6)", 1);
    expect(session.latex(value)).toBe(
      "1 - \\frac{x^{2}}{2} + \\frac{x^{4}}{24} + \\mathcal{O}\\left(x^{6}\\right)",
    );
    expect(session.infix(value)).toBe("1 - x^2/2 + x^4/24 + O(x^6)");
  });

  it("orders around a non-zero expansion point", () => {
    const session = newSession();
    const value = session.eval("series(log(x), x, 1, 5)", 1);
    const latex = session.latex(value);
    expect(latex.indexOf("- 1")).toBeLessThan(latex.indexOf("\\left(x - 1\\right)^{2}"));
    expect(latex.indexOf("\\left(x - 1\\right)^{2}")).toBeLessThan(
      latex.indexOf("\\left(x - 1\\right)^{3}"),
    );
    expect(latex.endsWith("\\mathcal{O}\\left(\\left(x - 1\\right)^{5}\\right)")).toBe(true);
  });

  it("keeps series_terms ordered without inventing a remainder", () => {
    const session = newSession();
    const value = session.eval("series_terms(exp(x), x, 0, 4)", 1);
    const infix = session.infix(value);
    expect(infix).toBe("1 + x + x^2/2 + x^3/6 + x^4/24");
    expect(infix).not.toContain("O(");
  });

  it("falls back to the engine ordering for a Laurent series", () => {
    const session = newSession();
    const value = session.eval("series(1/x, x, 0, 4)", 1);
    expect(session.infix(value)).toBe("1/x");
  });
});

describe("plot", () => {
  it("compiles multiple curves and extracts free symbols as sliders", () => {
    const session = newSession();
    const value = expectPlot(
      session.eval(
        "plot([a * exp(-b*x) * sin(w*x), a * exp(-b*x)], x, 0, 15, {a: 1, b: 0.25, w: 3})",
        1,
      ),
    );

    expect(value.plotType).toBe("cartesian");
    expect(value.varName).toBe("x");
    expect(value.domain[0]).toBe(0);
    expect(value.domain[1]).toBe(15);
    expect(value.curves).toHaveLength(2);
    expect(value.params.map((param) => param.name)).toEqual(["a", "b", "w"]);
    expect(value.params.map((param) => param.value)).toEqual([1, 0.25, 3]);
    expect(value.params.every((param) => param.scale === "linear")).toBe(true);
    expect(value.backendLabel).toBe("Zym JIT");
    expect(value.compileMs).toBeGreaterThanOrEqual(0);
    expect(value.initialData.points).toBe(1024);
    expect(cart(value.initialData).x).toHaveLength(1024);
    expect(cart(value.initialData).curves[0]).toHaveLength(1024);
  });

  it("evaluates expression bounds such as -2*pi .. 2*pi", () => {
    const session = newSession();
    const value = expectPlot(session.eval("plot(sin(x), x, -2*pi, 2*pi)", 1));
    expect(value.domain[0]).toBeCloseTo(-2 * Math.PI, 9);
    expect(value.domain[1]).toBeCloseTo(2 * Math.PI, 9);
    expect(value.params).toEqual([]);
  });

  it("re-samples through the pre-compiled handle without recompiling", () => {
    const session = newSession();
    const value = expectPlot(session.eval("plot(a*sin(x), x, 0, 6, {a: 1})", 1));
    const before = cart(value.initialData).curves[0]!;
    const resampled = session.adapter.samplePlot({
      plotId: value.plotId,
      domain: [0, 6],
      params: { a: 3 },
    });
    expect(resampled.plotId).toBe(value.plotId);
    expect(resampled.points).toBe(1024);
    expect(cart(resampled).curves[0]![512]!).toBeCloseTo(before[512]! * 3, 9);
    expect(resampled.sampleMs).toBeGreaterThanOrEqual(0);

    // A new viewport only moves the input grid; the handle survives.
    const zoomed = session.adapter.samplePlot({
      plotId: value.plotId,
      domain: [1, 2],
      params: { a: 3 },
      points: 512,
    });
    expect(zoomed.points).toBe(512);
    expect(zoomed.domain).toEqual([1, 2]);
    expect(cart(zoomed).x[0]).toBeCloseTo(1, 12);
    expect(cart(zoomed).x[511]).toBeCloseTo(2, 12);
  });

  it("samples the JIT curve at the analytic value (LICM regression)", () => {
    const session = newSession();
    const value = expectPlot(session.eval("plot(a*sin(w*x), x, 0, 10, {a: 1, w: 3})", 1));
    const target = 2;
    let index = 0;
    for (let i = 1; i < cart(value.initialData).x.length; i += 1) {
      if (
        Math.abs(cart(value.initialData).x[i]! - target) <
        Math.abs(cart(value.initialData).x[index]! - target)
      ) {
        index = i;
      }
    }
    const x = cart(value.initialData).x[index]!;
    expect(cart(value.initialData).curves[0]![index]!).toBeCloseTo(Math.sin(3 * x), 9);
  });

  it("keeps scalar slots aligned with the extracted parameter names", () => {
    const session = newSession();
    const value = expectPlot(session.eval("plot(a*x + b*x^2, x, 0, 4, {a: 2, b: 10})", 1));
    const nearestX = (payload: { x: Float64Array }, target: number) => {
      let best = 0;
      for (let index = 1; index < payload.x.length; index += 1) {
        if (Math.abs(payload.x[index]! - target) < Math.abs(payload.x[best]! - target)) best = index;
      }
      return best;
    };
    const index = nearestX(cart(value.initialData), 2);
    const x = cart(value.initialData).x[index]!;
    // a·x + b·x² with a = 2, b = 10 (a swap would give 10x + 2x²).
    expect(cart(value.initialData).curves[0]![index]!).toBeCloseTo(2 * x + 10 * x * x, 9);

    const resampled = session.adapter.samplePlot({
      plotId: value.plotId,
      domain: [0, 4],
      params: { a: 3, b: 7 },
    });
    expect(cart(resampled).curves[0]![index]!).toBeCloseTo(3 * x + 7 * x * x, 9);
  });

  it("releases handles on rebuild and rejects stale plot ids (E503)", () => {
    const session = newSession();
    const value = expectPlot(session.eval("plot(sin(x), x)", 1));
    session.adapter.rebuild();
    let diagnostic: Diagnostic | null = null;
    try {
      session.adapter.samplePlot({ plotId: value.plotId, domain: [0, 1], params: {} });
    } catch (error) {
      diagnostic = (error as { diagnostic?: Diagnostic }).diagnostic ?? null;
    }
    expect(diagnostic?.code).toBe("E503");
  });

  it("reports E503 for expressions the JIT cannot lower", () => {
    const session = newSession();
    const result = session.evalOrDiagnostic("plot(integrate(exp(-x^2), x), x)", 1);
    expect(result.value).toBeNull();
    expect(result.diagnostic?.code).toBe("E503");
    expect(result.diagnostic?.message).toContain("JIT");
  });

  it("rejects a bound variable as the plot variable (E302)", () => {
    const session = newSession();
    session.eval("x = 2", 1);
    const result = session.evalOrDiagnostic("plot(sin(x), x)", 2);
    expect(result.diagnostic?.code).toBe("E302");
  });

  it("rejects a non-numeric parameter initial value", () => {
    const session = newSession();
    const result = session.evalOrDiagnostic("plot(a*x, x, 0, 1, {a: y})", 1);
    expect(result.diagnostic?.code).toBe("E301");
  });
});

describe("upstream JIT parity (fixed invariant LICM)", () => {
  /**
   * These are the exact expressions that failed before zym commit b950ad2
   * ("key Wasm micro-JIT invariants by SSA id, not physical slot"). Keeping
   * them here makes a regression in the vendored wasm build fail CI rather
   * than silently drawing a wrong curve.
   */
  function maxAbsDiff(left: Float64Array, right: Float64Array): number {
    let worst = 0;
    for (let index = 0; index < left.length; index += 1) {
      const a = left[index]!;
      const b = right[index]!;
      if (!Number.isFinite(a) || !Number.isFinite(b)) {
        if (a !== b) return Number.POSITIVE_INFINITY;
        continue;
      }
      worst = Math.max(worst, Math.abs(a - b));
    }
    return worst;
  }

  function realParity(
    expression: string,
    paramNames: readonly string[],
    values: readonly number[],
  ): { jitActive: boolean; maxDiff: number } {
    const ctx = new zym.ZymContext();
    const x = ctx.symbol("x");
    const params = paramNames.map((name) => ctx.symbol(name));
    const program = zym.compile([ctx.parse(expression)], [x], params);
    const n = 1024;
    const outputs: Float64Array[] = [];
    let jitActive = false;
    for (const enabled of [true, false]) {
      const session = program.createRealSession(n);
      if (enabled) jitActive = session.jitActive;
      const plane = session.varView(0);
      for (let index = 0; index < n; index += 1) plane[index] = (index / (n - 1)) * 15;
      const paramsView = session.paramsView();
      values.forEach((value, index) => {
        paramsView[index] = value;
      });
      session.setJitEnabled(enabled);
      session.run();
      outputs.push(new Float64Array(session.outView()));
      session.close();
    }
    program.free();
    return { jitActive, maxDiff: maxAbsDiff(outputs[0]!, outputs[1]!) };
  }

  it("matches the interpreter for previously clobbered real invariants", () => {
    const cases: readonly [string, readonly string[], readonly number[]][] = [
      ["1 + a*sin(b*x)", ["a", "b"], [2, 3]],
      ["1 + x*R*C", ["R", "C"], [1000, 1e-6]],
      ["a*sin(w*x)", ["a", "w"], [1, 3]],
      ["a*exp(-b*x)*sin(w*x)", ["a", "b", "w"], [1, 0.25, 3]],
      ["1000*exp(-b*x)*sin(w*x)", ["b", "w"], [0.25, 3]],
      [
        "a*exp(-b*x)*w*cos(w*x) - a*b*exp(-b*x)*sin(w*x)",
        ["a", "b", "w"],
        [1, 0.25, 3],
      ],
    ];
    for (const [expression, names, values] of cases) {
      const result = realParity(expression, names, values);
      expect(result.jitActive, `${expression}: micro-JIT should be active`).toBe(true);
      expect(result.maxDiff, `${expression}: JIT vs interpreter`).toBeLessThan(1e-12);
    }
  });

  it("matches the interpreter for complex SoA kernels", () => {
    const ctx = new zym.ZymContext();
    const s = ctx.symbol("s");
    const r = ctx.symbol("R");
    const c = ctx.symbol("C");
    const program = zym.compile([ctx.parse("1/(1 + s*R*C)")], [s], [r, c]);
    const n = 1024;
    const real: Float64Array[] = [];
    const imag: Float64Array[] = [];
    let jitActive = false;
    for (const enabled of [true, false]) {
      const session = program.createComplexSoaSession(n);
      if (enabled) jitActive = session.jitActive;
      const re = session.varReView(0);
      const im = session.varImView(0);
      for (let index = 0; index < n; index += 1) {
        re[index] = 0;
        im[index] = 2 * Math.PI * 10 ** (index / (n - 1) * 5);
      }
      const params = session.paramsView();
      params[0] = 1000;
      params[1] = 1e-6;
      session.setJitEnabled(enabled);
      session.run();
      real.push(new Float64Array(session.outReView()));
      imag.push(new Float64Array(session.outImView()));
      session.close();
    }
    program.free();
    expect(jitActive).toBe(true);
    expect(maxAbsDiff(real[0]!, real[1]!)).toBeLessThan(1e-12);
    expect(maxAbsDiff(imag[0]!, imag[1]!)).toBeLessThan(1e-12);
  });
});

describe("document containment", () => {
  it("keeps earlier and later results when a plot cannot be compiled", () => {
    const adapter = new ZymAdapter(zym, "math");
    sessions.push(adapter);
    const report = evaluateDocument(
      adapter,
      ["a = 2", "plot(integrate(exp(-x^2), x), x)", "a * 3"].join("\n"),
      "math",
    );
    expect(report.blocks).toHaveLength(3);
    expect(report.blocks[0]!.status).toBe("value");
    expect(report.blocks[0]!.latex).toBe("2");
    expect(report.blocks[1]!.status).toBe("error");
    expect(report.blocks[1]!.diagnostics[0]?.code).toBe("E503");
    expect(report.blocks[1]!.diagnostics[0]?.phase).toBe("engine");
    expect(report.blocks[2]!.status).toBe("value");
    expect(report.blocks[2]!.latex).toBe("6");
  });
});

describe("plot3d / contour", () => {
  const sampleAt = (payload: GridPlotSample, ix: number, iy: number) =>
    payload.zFlat[iy * payload.nx + ix]!;

  it("compiles a 64×64 grid and matches the analytic surface", () => {
    const session = newSession();
    const value = expectPlot(
      session.eval("plot3d(sin(sqrt(x^2 + y^2) - t), x, -6, 6, y, -6, 6, {t: 0})", 1),
    );
    expect(value.plotType).toBe("surface3d");
    expect(value.varName).toBe("x");
    expect(value.varNameY).toBe("y");
    expect(value.domain).toEqual([-6, 6]);
    expect(value.domainY).toEqual([-6, 6]);
    expect(value.params.map((param) => param.name)).toEqual(["t"]);
    expect(value.backendLabel).toBe("Zym JIT");

    const initial = grid(value.initialData);
    expect(initial.nx).toBe(64);
    expect(initial.ny).toBe(64);
    expect(initial.points).toBe(4096);
    expect(initial.xs).toHaveLength(64);
    expect(initial.ys).toHaveLength(64);
    expect(initial.zFlat).toHaveLength(4096);
    for (const [ix, iy] of [[0, 0], [17, 31], [63, 63], [32, 5]] as const) {
      const x = initial.xs[ix]!;
      const y = initial.ys[iy]!;
      expect(sampleAt(initial, ix, iy)).toBeCloseTo(
        Math.sin(Math.hypot(x, y) - 0),
        12,
      );
    }

    const resampled = session.adapter.samplePlot({
      plotId: value.plotId,
      domain: value.domain,
      params: { t: 1 },
    });
    expect(resampled.plotId).toBe(value.plotId);
    const next = grid(resampled);
    for (const [ix, iy] of [[3, 7], [40, 20]] as const) {
      const x = next.xs[ix]!;
      const y = next.ys[iy]!;
      expect(sampleAt(next, ix, iy)).toBeCloseTo(Math.sin(Math.hypot(x, y) - 1), 12);
    }
  });

  it("supports the full overload and symbolic bounds", () => {
    const session = newSession();
    const value = expectPlot(
      session.eval("plot3d(sin(x) + cos(y), x, -2*pi, 2*pi, y, -1, 1, {})", 1),
    );
    expect(value.domain[0]).toBeCloseTo(-2 * Math.PI, 12);
    expect(value.domain[1]).toBeCloseTo(2 * Math.PI, 12);
    expect(value.domainY).toEqual([-1, 1]);
    expect(value.params).toEqual([]);
  });

  it("evaluates the contour grid and resamples on a parameter change", () => {
    const session = newSession();
    const value = expectPlot(
      session.eval("contour(x^2 - y^2 + a*x*y, x, -2, 2, y, -1, 1, {a: 0.5})", 1),
    );
    expect(value.plotType).toBe("contour");
    expect(value.params.map((param) => param.name)).toEqual(["a"]);
    const initial = grid(value.initialData);
    expect(initial.plotType).toBe("contour");

    let worst = 0;
    for (let iy = 0; iy < initial.ny; iy += 1) {
      for (let ix = 0; ix < initial.nx; ix += 1) {
        const x = initial.xs[ix]!;
        const y = initial.ys[iy]!;
        const expected = x * x - y * y + 0.5 * x * y;
        worst = Math.max(worst, Math.abs(sampleAt(initial, ix, iy) - expected));
      }
    }
    expect(worst).toBeLessThan(1e-12);

    const resampled = grid(session.adapter.samplePlot({
      plotId: value.plotId,
      domain: value.domain,
      params: { a: 1.5 },
    }));
    const ix = 17;
    const iy = 9;
    const x = resampled.xs[ix]!;
    const y = resampled.ys[iy]!;
    expect(sampleAt(resampled, ix, iy)).toBeCloseTo(x * x - y * y + 1.5 * x * y, 12);

    // 80×80 = 6400 points is requested through the generic `points` field.
    const high = grid(session.adapter.samplePlot({
      plotId: value.plotId,
      domain: value.domain,
      params: { a: 0.5 },
      points: 6400,
    }));
    expect(high.nx).toBe(80);
    expect(high.ny).toBe(80);
    expect(high.zFlat).toHaveLength(6400);
    const hx = high.xs[37]!;
    const hy = high.ys[22]!;
    expect(sampleAt(high, 37, 22)).toBeCloseTo(hx * hx - hy * hy + 0.5 * hx * hy, 12);
  });

  it("rejects duplicate variables and malformed overloads", () => {
    const session = newSession();
    const duplicate = session.evalOrDiagnostic("plot3d(sin(x), x, x)", 1);
    expect(duplicate.diagnostic?.code).toBe("E301");
    const arity = session.evalOrDiagnostic("plot3d(sin(x), x)", 2);
    expect(arity.diagnostic?.code).toBe("E203");
  });
});

describe("polar", () => {
  it("fuses multiple curves and keeps negative radii raw", () => {
    const session = newSession();
    const value = expectPlot(
      session.eval("polar([1 + a*cos(3*theta), 1.5], theta, 0, 2*pi, {a: 1})", 1),
    );
    expect(value.plotType).toBe("polar");
    expect(value.varName).toBe("theta");
    expect(value.params.map((param) => param.name)).toEqual(["a"]);
    expect(value.curves).toHaveLength(2);

    const initial = polarSample(value.initialData);
    expect(initial.theta).toHaveLength(720);
    expect(initial.rs).toHaveLength(2);
    expect(initial.theta[0]).toBeCloseTo(0, 12);
    expect(initial.theta[719]).toBeCloseTo(2 * Math.PI, 12);

    const roses = initial.rs[0]!;
    // r = 1 + cos(3θ) at θ=π/3 is 0; with a=2 it is -1 (kept raw for the renderer).
    const at = Math.round((Math.PI / 3) / (2 * Math.PI) * 719);
    expect(Math.abs(roses[at]!)).toBeLessThan(0.02);

    const negative = expectPlot(
      session.eval("polar(1 + 2*cos(3*theta), theta, 0, 2*pi)", 2),
    );
    const negativeSample = polarSample(negative.initialData);
    expect(negativeSample.rs[0]![at]!).toBeLessThan(-0.9);

    const resampled = polarSample(session.adapter.samplePlot({
      plotId: value.plotId,
      domain: value.domain,
      params: { a: 0.5 },
    }));
    expect(resampled.plotId).toBe(value.plotId);
    const mid = 120;
    expect(resampled.rs[0]![mid]!).toBeCloseTo(
      1 + 0.5 * Math.cos(3 * resampled.theta[mid]!),
      12,
    );
  });

  it("rejects a bound angle variable", () => {
    const session = newSession();
    session.eval("theta = 1", 1);
    const result = session.evalOrDiagnostic("polar(theta, theta)", 2);
    expect(result.diagnostic?.code).toBe("E302");
  });

  it("marks the new plot commands as reserved names (E201)", () => {
    const session = newSession();
    for (const [index, line] of ["plot3d = 1", "polar = 1", "contour = 1"].entries()) {
      const result = session.evalOrDiagnostic(line, index + 1);
      expect(result.diagnostic?.code, line).toBe("E201");
    }
  });
});

describe("bode", () => {
  it("samples a first-order low-pass from 10 Hz to 1 MHz", () => {
    const session = newSession("circuit");
    const value = expectPlot(
      session.eval("bode(1/(1 + s*R*C), s, 10, 1e6, {R: 1000, C: 1e-6})", 1),
    );

    expect(value.plotType).toBe("bode");
    // The fixed upstream micro-JIT handles complex SoA kernels; bode should no
    // longer be pinned to the interpreted sweep.
    expect(value.backendLabel).toBe("Zym JIT");
    expect(value.varName).toBe("s");
    expect(value.domain).toEqual([10, 1e6]);
    expect(value.params.map((param) => param.name)).toEqual(["C", "R"]);
    expect(value.params.every((param) => param.scale === "log")).toBe(true);
    expect(value.params.find((param) => param.name === "R")?.value).toBe(1000);

    const magnitude = bode(value.initialData).curves[0]!;
    const phase = bode(value.initialData).phase?.[0];
    expect(phase).toBeDefined();
    expect(magnitude).toHaveLength(1024);

    // f_c = 1 / (2πRC) ≈ 159.15 Hz: find the nearest sample and check −3 dB.
    const target = 1 / (2 * Math.PI * 1000 * 1e-6);
    let nearest = 0;
    for (let index = 1; index < bode(value.initialData).x.length; index += 1) {
      if (
        Math.abs(bode(value.initialData).x[index]! - target) <
        Math.abs(bode(value.initialData).x[nearest]! - target)
      ) {
        nearest = index;
      }
    }
    expect(magnitude[nearest]!).toBeCloseTo(-3.0103, 1);
    expect(phase![nearest]!).toBeCloseTo(-45, 0);
  });

  it("uses logarithmic device defaults and re-samples on a slider change", () => {
    const session = newSession("circuit");
    const value = expectPlot(session.eval("bode(1/(1 + s*R*C), s)", 1));
    const R = value.params.find((param) => param.name === "R")!;
    const C = value.params.find((param) => param.name === "C")!;
    expect(R.value).toBe(1000);
    expect(C.value).toBe(1e-6);
    expect(R.min).toBeCloseTo(10, 9);
    expect(R.max).toBeCloseTo(1e5, 2);

    const resampled = session.adapter.samplePlot({
      plotId: value.plotId,
      domain: value.domain,
      params: { R: 100, C: 1e-6 },
    });
    // R = 100 Ω is one decade below the default, so fc = 1/(2πRC) moves one
    // decade *up*: the −3 dB point must land at a higher frequency index.
    const cutoffIndex = (payload: BodePlotSample) => {
      let best = 0;
      for (let index = 1; index < (payload as BodePlotSample).curves[0]!.length; index += 1) {
        if (
          Math.abs((payload as BodePlotSample).curves[0]![index]! + 3) <
          Math.abs((payload as BodePlotSample).curves[0]![best]! + 3)
        ) {
          best = index;
        }
      }
      return best;
    };
    expect(cutoffIndex(bode(resampled))).toBeGreaterThan(cutoffIndex(bode(value.initialData)));
  });
});
