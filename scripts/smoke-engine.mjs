#!/usr/bin/env node
/**
 * Engine smoke — loads the real vendored `--target web` zym-wasm build and
 * drives the v2.0 lexer → parser → evaluator pipeline in Node.
 *
 * Run: node scripts/smoke-engine.mjs
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const wasmJs = path.join(root, "vendor/zym-wasm/zym_wasm.js");
const wasmBin = path.join(root, "vendor/zym-wasm/zym_wasm_bg.wasm");

const zym = await import(wasmJs);
await zym.default({ module_or_path: fs.readFileSync(wasmBin) });

const { ZymAdapter } = await import("../src/engine/zymAdapter.ts");
const { Evaluator } = await import("../src/lang/evaluator.ts");
const { parse } = await import("../src/lang/parser.ts");
const { formatValue } = await import("../src/lang/format.ts");

const failures = [];
function check(condition, message) {
  if (!condition) failures.push(message);
}

const adapter = new ZymAdapter(zym, "math");
const evaluator = new Evaluator(adapter);

function run(label, line, seq) {
  const parsed = parse(line, evaluator.mode);
  if (parsed.diagnostics.length > 0) {
    console.log(`\n[${seq}] ${label}\n    parse: ${JSON.stringify(parsed.diagnostics)}`);
    check(false, `${label}: parse diagnostics`);
    return null;
  }
  try {
    const report = evaluator.evaluate(parsed.program, seq);
    const outcome = report.outcome;
    console.log(`\n[${seq}] ${label}`);
    if (outcome.status === "value") {
      const formatted = formatValue(outcome.value, adapter, evaluator.mode);
      console.log(`    value  : ${outcome.value.kind}`);
      console.log(`    infix  : ${formatted.infix}`);
      console.log(`    latex  : ${formatted.latex}`);
      return outcome.value;
    }
    console.log(`    status : ${outcome.status}`);
    return null;
  } catch (error) {
    const diagnostic = error?.diagnostic;
    console.log(`\n[${seq}] ${label}`);
    console.log(`    error  : ${diagnostic?.code ?? "unknown"}`);
    console.log(`    message: ${diagnostic?.message ?? error}`);
    if (diagnostic?.hint) console.log(`    hint   : ${diagnostic.hint}`);
    return null;
  }
}

const assume = run("assume x > 0", "assume x > 0", 3);
check(assume === null, "assume is an assumption statement");

const refined = run("refine(sqrt(x^2))", "refine(sqrt(x^2))", 4);
check(refined !== null, "refine should succeed");

const integral = run("integrate(x*sin(x), x)", "integrate(x*sin(x), x)", 3);
check(integral !== null, "integrate should succeed");

const derivative = run("diff(_, x)", "diff(_, x)", 4);
check(derivative !== null, "diff(_, x) should succeed");

adapter.setMode("circuit");
run("mode circuit", "mode circuit", 5);
const folded = run("fold_parallel(R1*R2/(R1+R2))", "fold_parallel(R1*R2/(R1+R2))", 6);
check(folded !== null, "fold_parallel should succeed");

adapter.setMode("math");
run("x = 3", "x = 3", 7);
run("diff(x^2, x)  (expect E302)", "diff(x^2, x)", 8);

const rank = run("rank([[1,2],[3,4]])  (derived from RREF)", "rank([[1,2],[3,4]])", 9);
check(rank !== null, "rank should now be supported via RREF");

run("reset", "reset", 10);
const snapshot = evaluator.bindings();
console.log(`\n[snapshot after reset]\n    mode=${evaluator.mode} entries=${snapshot.size} historyDepth=${evaluator.historyDepth()}`);
check(snapshot.size === 0, "reset should clear bindings");
check(evaluator.historyDepth() === 0, "reset should clear history");

run("_ after reset", "_", 11);

console.log("\n──────────────────────────────────────────────");
if (failures.length === 0) {
  console.log("SMOKE PASS — all assertions passed.");
  process.exit(0);
}
console.error(`SMOKE FAIL — ${failures.length} failures:`);
for (const failure of failures) console.error(`  - ${failure}`);
process.exit(1);
