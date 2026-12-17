import { describe, expect, it } from "vitest";

import {
  DOMAIN_BENCHMARKS,
  LANDSCAPE_BENCHMARKS,
  PLATFORM_TARGETS,
  SCALING_BENCHMARKS,
  SIMULATION_BENCHMARKS,
  bidirectionalLogPercent,
  formatSpeedup,
  logSpeedupPercent,
  speedupFromRatio,
} from "./benchmarks";

describe("benchmarks dataset & helpers", () => {
  it("contains all 11 reference libraries, 7 domains A-G, and 3 platform targets", () => {
    expect(LANDSCAPE_BENCHMARKS).toHaveLength(11);
    expect(DOMAIN_BENCHMARKS.map((d) => d.id)).toEqual(["A", "B", "C", "D", "E", "F", "G"]);
    expect(SCALING_BENCHMARKS).toHaveLength(4);
    expect(SIMULATION_BENCHMARKS).toHaveLength(5);
    expect(PLATFORM_TARGETS).toHaveLength(3);

    for (const item of LANDSCAPE_BENCHMARKS) {
      expect(item.pairs).toBeGreaterThan(0);
      expect(item.ratio1t).toBeGreaterThan(0);
      expect(item.ratio16t).toBeGreaterThan(0);
    }
  });

  it("computes and formats speedups monotonically", () => {
    expect(speedupFromRatio(0.5)).toBe(2);
    expect(formatSpeedup(0.012)).toBe("83.3×");
    expect(formatSpeedup(0.4)).toBe("2.50×");
    expect(formatSpeedup(2.608)).toBe("慢 2.61×");
    expect(formatSpeedup(2.608, true)).toBe("0.38×");
  });

  it("maps ratios cleanly onto logarithmic scales", () => {
    expect(logSpeedupPercent(1, 100)).toBe(0);
    expect(logSpeedupPercent(0.1, 100)).toBeCloseTo(50, 5);
    expect(logSpeedupPercent(0.01, 100)).toBeCloseTo(100, 5);
    expect(logSpeedupPercent(2, 100)).toBe(0);

    expect(bidirectionalLogPercent(1, 1000)).toBe(0);
    expect(bidirectionalLogPercent(0.1, 1000)).toBeCloseTo(33.333, 2);
    expect(bidirectionalLogPercent(10, 1000)).toBeCloseTo(-33.333, 2);
  });
});
