import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

/**
 * Contract test for the artefact produced by `npm run build:wasm`.
 *
 * It deliberately checks the *web* target: a nodejs build would use
 * `require()` / `module.exports` and would not have a default init export.
 */
const pkgDir = fileURLToPath(new URL("../../vendor/zym-wasm/", import.meta.url));

function read(name: string): string {
  return readFileSync(path.join(pkgDir, name), "utf8");
}

describe("vendor/zym-wasm", () => {
  it("contains the web-target trio (glue, wasm, d.ts)", () => {
    for (const name of ["zym_wasm.js", "zym_wasm_bg.wasm", "zym_wasm.d.ts"]) {
      expect(statSync(path.join(pkgDir, name)).isFile(), name).toBe(true);
    }
  });

  it("has an ES-module glue with the wasm-bindgen init exports", () => {
    const glue = read("zym_wasm.js");
    expect(glue).not.toMatch(/\bmodule\.exports\b/);
    expect(glue).not.toMatch(/\brequire\(/);
    expect(glue).toMatch(/export\s*\{[^}]*\binitSync\b/);
    expect(glue).toMatch(/\bas\s+default\b|export\s+default\b/);
  });

  it("starts the wasm binary with the \\0asm magic", () => {
    const wasm = readFileSync(path.join(pkgDir, "zym_wasm_bg.wasm"));
    expect(wasm.subarray(0, 4).toString("latin1")).toBe("\0asm");
    expect(wasm.byteLength).toBeGreaterThan(1_000_000);
  });

  it("declares the audited classes and Batch W1 exports in the typings", () => {
    const dts = read("zym_wasm.d.ts");
    for (const name of [
      "ZymContext",
      "ZymExpr",
      "ZymMatrix",
      "ZymIntMatrix",
      "ZymParseDiagnostic",
      "ZymParseResult",
    ]) {
      expect(dts, name).toContain(`export class ${name}`);
    }
    for (const fnName of ["solveInequality", "fromLatexChecked", "piecewise", "constExpr"]) {
      expect(dts, fnName).toContain(fnName);
    }
    expect(dts).toContain("export default function __wbg_init");
  });
});
