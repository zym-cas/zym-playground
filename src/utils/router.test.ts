import { describe, expect, it } from "vitest";

import {
  buildPlaygroundHash,
  extractExampleFromHash,
  resolveHomeSectionFromHash,
  resolveViewFromHash,
} from "./router";

describe("hash router", () => {
  it("routes root, empty, and home anchors to home view", () => {
    expect(resolveViewFromHash("")).toBe("home");
    expect(resolveViewFromHash("#")).toBe("home");
    expect(resolveViewFromHash("#home")).toBe("home");
    expect(resolveViewFromHash("#features")).toBe("home");
    expect(resolveViewFromHash("#benchmarks")).toBe("home");
    expect(resolveViewFromHash("#simulation")).toBe("home");
    expect(resolveViewFromHash("#architecture")).toBe("home");
  });

  it("routes playground hashes and #s= share links to playground view", () => {
    expect(resolveViewFromHash("#playground")).toBe("playground");
    expect(resolveViewFromHash("#/playground")).toBe("playground");
    expect(resolveViewFromHash("#playground?example=circuit")).toBe("playground");
    expect(resolveViewFromHash("#s=1.abc")).toBe("playground");
    expect(resolveViewFromHash("#s=0.xyz")).toBe("playground");
  });

  it("extracts example ids from playground hashes", () => {
    expect(extractExampleFromHash("#playground?example=circuit")).toBe("circuit");
    expect(extractExampleFromHash("#/playground?example=plot3d")).toBe("plot3d");
    expect(extractExampleFromHash("#playground")).toBeNull();
    expect(extractExampleFromHash("#playground?example=")).toBeNull();
    expect(extractExampleFromHash("#benchmarks?example=circuit")).toBeNull();
  });

  it("resolves known homepage section anchors", () => {
    expect(resolveHomeSectionFromHash("#features")).toBe("features");
    expect(resolveHomeSectionFromHash("#benchmarks")).toBe("benchmarks");
    expect(resolveHomeSectionFromHash("#simulation")).toBe("simulation");
    expect(resolveHomeSectionFromHash("#architecture")).toBe("architecture");
    expect(resolveHomeSectionFromHash("#playground")).toBeNull();
    expect(resolveHomeSectionFromHash("#unknown")).toBeNull();
  });

  it("builds playground hashes cleanly", () => {
    expect(buildPlaygroundHash()).toBe("#playground");
    expect(buildPlaygroundHash("")).toBe("#playground");
    expect(buildPlaygroundHash("calculus")).toBe("#playground?example=calculus");
  });
});
