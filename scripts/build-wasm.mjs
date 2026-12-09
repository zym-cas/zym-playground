#!/usr/bin/env node
/**
 * Build the `zym-wasm` crate as a browser ES module (`--target web`).
 *
 * The upstream `crates/zym-wasm/build-pkg.sh` only emits `--target nodejs`
 * packages into the zym repository. The Playground needs the web target, so
 * this script drives the same cargo profile from *outside* the engine repo and
 * publishes the result into `./vendor/zym-wasm/`.
 *
 * Guarantees:
 *   - never writes into `$ZYM_WASM_DIR` (the zym checkout): the cargo target
 *     directory is project-local and `--locked` forbids Cargo.lock updates;
 *   - repeatable: output is staged in a temp directory and swapped in only
 *     after every artifact was produced and checked;
 *   - refuses a wasm-bindgen CLI whose version differs from the crate pin
 *     (`wasm-bindgen = "=0.2.130"`), because JS glue and Rust ABI must match.
 *
 * Environment overrides:
 *   ZYM_WASM_DIR       crate directory      (default ../zym/crates/zym-wasm)
 *   ZYM_WASM_OUT_DIR   output directory     (default ./vendor/zym-wasm)
 *   ZYM_CARGO_TARGET_DIR cargo target dir   (default ./.cargo-target)
 *   ZYM_CARGO_PROFILE  cargo profile        (default wasm-release)
 *   ZYM_WASM_BINDGEN   wasm-bindgen binary
 *   ZYM_WASM_OPT       wasm-opt binary ("none" to skip optimisation)
 *   ZYM_SKIP_WASM_OPT=1 skip wasm-opt even when installed
 *   ZYM_WASM_SIMD=1     build with wasm32 `simd128` (default: off)
 *
 * `simd128` is off by default: the vendored baseline build runs in every
 * WebAssembly engine, while `-C target-feature=+simd128` requires a modern
 * Chromium / Firefox / Safari 16.4+. Enabling it lets the Zym micro-JIT emit
 * SIMD kernels; the wasm binary is built with the same wasm-opt pipeline.
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const rel = (p) => path.relative(ROOT, p) || ".";

const WASM_DIR = path.resolve(ROOT, process.env.ZYM_WASM_DIR ?? "../zym/crates/zym-wasm");
const OUT_DIR = path.resolve(ROOT, process.env.ZYM_WASM_OUT_DIR ?? "vendor/zym-wasm");
const TARGET_DIR = path.resolve(ROOT, process.env.ZYM_CARGO_TARGET_DIR ?? ".cargo-target");
const PROFILE = process.env.ZYM_CARGO_PROFILE ?? "wasm-release";
const SIMD128 = process.env.ZYM_WASM_SIMD === "1";
const CRATE = "zym-wasm";
const ARTIFACT = "zym_wasm"; // [lib] name, hyphens -> underscores

const log = (msg) => console.log(`[build-wasm] ${msg}`);
const fail = (msg) => {
  console.error(`[build-wasm] error: ${msg}`);
  process.exit(1);
};

// ---------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------

if (!fs.existsSync(path.join(WASM_DIR, "Cargo.toml"))) {
  fail(`$ZYM_WASM_DIR does not contain a Cargo.toml: ${WASM_DIR}`);
}
if (path.resolve(OUT_DIR).startsWith(path.resolve(WASM_DIR) + path.sep)) {
  fail(`refusing to write the output inside the zym checkout (${OUT_DIR})`);
}

const crateToml = fs.readFileSync(path.join(WASM_DIR, "Cargo.toml"), "utf8");
const pinMatch = crateToml.match(/wasm-bindgen\s*=\s*"[=~^]*([0-9]+\.[0-9]+\.[0-9]+)"/);
const EXPECTED_BINDGEN = pinMatch ? pinMatch[1] : "0.2.130";

// The workspace declares `rust-version = "1.100"`; this host ships 1.99.
// malachite-base 0.15 uses `impl Trait for !`, which needs the never_type gate
// until that version. Detect the shortfall rather than patching the engine.
const rustcVersion = spawnSync("rustc", ["--version"], { encoding: "utf8" }).stdout ?? "";
const rustcMinor = (() => {
  const m = rustcVersion.match(/rustc (\d+)\.(\d+)/);
  return m ? Number(m[1]) * 1000 + Number(m[2]) : Infinity;
})();
const NEEDS_BOOTSTRAP = rustcMinor < 1000 + 100; // < 1.100

// ---------------------------------------------------------------------------
// Tool discovery
// ---------------------------------------------------------------------------

function findWasmBindgen() {
  const candidates = [];
  if (process.env.ZYM_WASM_BINDGEN) candidates.push(process.env.ZYM_WASM_BINDGEN);
  candidates.push(path.join(ROOT, ".tools/bin/wasm-bindgen"));
  const cacheRoot = path.join(os.homedir(), ".cache/.wasm-pack");
  if (fs.existsSync(cacheRoot)) {
    for (const entry of fs.readdirSync(cacheRoot)) {
      if (entry.startsWith("wasm-bindgen-")) {
        candidates.push(path.join(cacheRoot, entry, "wasm-bindgen"));
      }
    }
  }
  const onPath = spawnSync("sh", ["-c", "command -v wasm-bindgen"], { encoding: "utf8" });
  if (onPath.status === 0 && onPath.stdout.trim()) candidates.push(onPath.stdout.trim());

  for (const candidate of candidates) {
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
    } catch {
      continue;
    }
    const out = spawnSync(candidate, ["--version"], { encoding: "utf8" });
    const version = (out.stdout ?? "").trim().replace(/^wasm-bindgen\s*/, "");
    if (version === EXPECTED_BINDGEN) return { bin: candidate, version };
  }
  fail(
    `no wasm-bindgen ${EXPECTED_BINDGEN} CLI found. Install exactly:\n` +
      `  cargo install wasm-bindgen-cli --version ${EXPECTED_BINDGEN} --locked\n` +
      `or set ZYM_WASM_BINDGEN=/path/to/wasm-bindgen`,
  );
}

function findWasmOpt() {
  if (process.env.ZYM_SKIP_WASM_OPT === "1") return null;
  if (process.env.ZYM_WASM_OPT === "none") return null;
  const candidate = process.env.ZYM_WASM_OPT || "wasm-opt";
  const probe = spawnSync(candidate, ["--version"], { encoding: "utf8" });
  if (probe.status !== 0) {
    log(`warning: ${candidate} not found; publishing unoptimised wasm`);
    return null;
  }
  return candidate;
}

// ---------------------------------------------------------------------------
// Build
// ---------------------------------------------------------------------------

const wasmBindgen = findWasmBindgen();
log(`crate:        ${WASM_DIR}`);
log(`output:       ${OUT_DIR}`);
log(`target dir:   ${TARGET_DIR}`);
log(`wasm-bindgen: ${wasmBindgen.bin} (${wasmBindgen.version})`);
log(`simd128:      ${SIMD128 ? "on (-C target-feature=+simd128)" : "off (baseline)"}`);

function cargoBuild(profile, bootstrap) {
  const env = {
    ...process.env,
    CARGO_TARGET_DIR: TARGET_DIR,
    RUSTFLAGS: [
      process.env.RUSTFLAGS ?? "",
      SIMD128 ? "-C target-feature=+simd128" : "",
      bootstrap ? "-Zcrate-attr=feature(never_type)" : "",
    ]
      .filter(Boolean)
      .join(" "),
  };
  if (bootstrap) env.RUSTC_BOOTSTRAP = "1";
  else delete env.RUSTC_BOOTSTRAP;

  log(
    `cargo build --profile ${profile} --target wasm32-unknown-unknown -p ${CRATE}` +
      (bootstrap ? " (never_type bootstrap for rustc older than the 1.100 rust-version)" : ""),
  );
  const started = Date.now();
  const result = spawnSync(
    "cargo",
    [
      "build",
      "--manifest-path",
      path.join(WASM_DIR, "Cargo.toml"),
      "--target",
      "wasm32-unknown-unknown",
      "--profile",
      profile,
      "-p",
      CRATE,
      "--locked",
      "--ignore-rust-version",
    ],
    { cwd: ROOT, env, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
  return { result, output, seconds: (Date.now() - started) / 1000 };
}

const bootstrap = NEEDS_BOOTSTRAP && process.env.ZYM_NO_RUSTC_BOOTSTRAP !== "1";
let build = cargoBuild(PROFILE, bootstrap);
let profileUsed = PROFILE;

const oom = (text) =>
  /signal: 9|Killed|memory allocation of .* failed|out of memory/i.test(text);
const neverType = (text) => /the `!` type is experimental|E0658/.test(text);

if (build.result.status !== 0 && bootstrap === false && neverType(build.output)) {
  log("rustc rejected malachite-base's never_type impl; retrying with the bootstrap gate");
  build = cargoBuild(PROFILE, true);
}

if (build.result.status !== 0 && profileUsed === "wasm-release" && oom(build.output)) {
  log("wasm-release (fat LTO) ran out of memory; falling back to --profile release");
  profileUsed = "release";
  build = cargoBuild("release", bootstrap);
}

if (build.result.status !== 0) {
  console.error(build.output.slice(-8000));
  fail(`cargo build failed (profile ${profileUsed}, ${build.seconds.toFixed(1)}s)`);
}
log(`cargo build finished in ${build.seconds.toFixed(1)}s (profile ${profileUsed})`);

const profileDir = profileUsed === "wasm-release" ? "wasm-release" : "release";
const rawWasm = path.join(TARGET_DIR, "wasm32-unknown-unknown", profileDir, `${ARTIFACT}.wasm`);
if (!fs.existsSync(rawWasm)) fail(`cargo did not produce ${rawWasm}`);

// ---------------------------------------------------------------------------
// wasm-bindgen --target web (staged, then verified, then published)
// ---------------------------------------------------------------------------

const staging = path.join(TARGET_DIR, "wasm-web-staging");
fs.rmSync(staging, { recursive: true, force: true });
fs.mkdirSync(staging, { recursive: true });

const bindgen = spawnSync(
  wasmBindgen.bin,
  ["--target", "web", "--out-dir", staging, "--out-name", ARTIFACT, rawWasm],
  { cwd: ROOT, encoding: "utf8" },
);
if (bindgen.status !== 0) {
  console.error(bindgen.stderr ?? "");
  fail("wasm-bindgen --target web failed");
}

const jsPath = path.join(staging, `${ARTIFACT}.js`);
const wasmPath = path.join(staging, `${ARTIFACT}_bg.wasm`);
const dtsPath = path.join(staging, `${ARTIFACT}.d.ts`);
for (const file of [jsPath, wasmPath, dtsPath]) {
  if (!fs.existsSync(file)) fail(`wasm-bindgen did not emit ${file}`);
}

// Guard against accidentally shipping the nodejs target: that glue uses
// `require()`/`module.exports` and has no default init export.
const glue = fs.readFileSync(jsPath, "utf8");
if (/\bmodule\.exports\b|\brequire\(/.test(glue)) {
  fail("generated glue looks like --target nodejs, not --target web");
}
// Recent wasm-bindgen re-exports the init function as `export { initSync,
// __wbg_init as default }` instead of `export default __wbg_init`.
if (!/export\s+default\b/.test(glue) && !/export\s*\{[^}]*\bas\s+default\b/.test(glue)) {
  fail("generated glue has no default export (expected the web init function)");
}

const rawBytes = fs.statSync(wasmPath).size;
const wasmOpt = findWasmOpt();
let wasmBytes = rawBytes;
if (wasmOpt) {
  const optPath = path.join(staging, `${ARTIFACT}_bg.opt.wasm`);
  const opt = spawnSync(
    wasmOpt,
    [
      "-O3",
      ...(SIMD128 ? ["--enable-simd"] : []),
      "--strip-debug",
      "--enable-bulk-memory",
      "--enable-mutable-globals",
      "--enable-nontrapping-float-to-int",
      "--enable-reference-types",
      "--enable-sign-ext",
      "--enable-multivalue",
      "--enable-extended-const",
      wasmPath,
      "-o",
      optPath,
    ],
    { encoding: "utf8" },
  );
  if (opt.status !== 0) {
    log(`warning: wasm-opt failed; keeping the unoptimised binary\n${opt.stderr ?? ""}`);
  } else {
    fs.renameSync(optPath, wasmPath);
    wasmBytes = fs.statSync(wasmPath).size;
  }
}

const meta = {
  crate: CRATE,
  target: "web",
  profile: profileUsed,
  wasmBindgen: wasmBindgen.version,
  rustc: rustcVersion.trim(),
  builtAt: new Date().toISOString(),
  rawWasmBytes: rawBytes,
  wasmBytes,
  wasmOpt: Boolean(wasmOpt),
  simd128: SIMD128,
};
fs.writeFileSync(path.join(staging, "build-info.json"), JSON.stringify(meta, null, 2) + "\n");

// Publish: replace the old directory wholesale so stale files never linger.
fs.rmSync(OUT_DIR, { recursive: true, force: true });
fs.mkdirSync(path.dirname(OUT_DIR), { recursive: true });
fs.renameSync(staging, OUT_DIR);

log(`published ${rel(OUT_DIR)}`);
for (const name of fs.readdirSync(OUT_DIR).sort()) {
  const size = fs.statSync(path.join(OUT_DIR, name)).size;
  log(`  ${name.padEnd(24)} ${size.toLocaleString("en-US")} B`);
}
log(
  `wasm ${rawBytes.toLocaleString("en-US")} B -> ${wasmBytes.toLocaleString("en-US")} B ` +
    `(${wasmOpt ? "wasm-opt -O3" : "no wasm-opt"}) in ${build.seconds.toFixed(1)}s total cargo time`,
);
