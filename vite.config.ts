import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

const root = path.dirname(fileURLToPath(import.meta.url));

/**
 * Resolution order for the wasm package (mirrors scripts/build-wasm.mjs):
 *   1. ./vendor/zym-wasm/                     (built by `npm run build:wasm`)
 *   2. $ZYM_WASM_DIR/pkg-web/                 (an externally built web package)
 * $ZYM_WASM_DIR defaults to ../zym/crates/zym-wasm.
 */
const zymWasmDir = path.resolve(root, process.env.ZYM_WASM_DIR ?? "../zym/crates/zym-wasm");
const packageCandidates = [
  path.join(root, "vendor/zym-wasm"),
  path.join(zymWasmDir, "pkg-web"),
];
const wasmPackage = packageCandidates.find((dir) =>
  fs.existsSync(path.join(dir, "zym_wasm.js")),
);

if (!wasmPackage) {
  throw new Error(
    "zym-wasm web package not found. Run `npm run build:wasm` first " +
      `(looked in ${packageCandidates.map((p) => path.relative(root, p)).join(", ")}).`,
  );
}

const wasmEntry = path.join(wasmPackage, "zym_wasm.js");

export default defineConfig({
  // GitHub Pages project sites live under /<repo>/; the deploy workflow sets
  // ZYM_BASE. Local dev and `vite preview` keep serving from the root.
  base: process.env.ZYM_BASE ?? "/",

  plugins: [react(), tailwindcss()],

  resolve: {
    alias: [
      // The vendored package has no package.json; alias the bare specifier to
      // its single ES-module entry so both the app and the Worker use it.
      { find: /^zym-wasm$/, replacement: wasmEntry },
    ],
  },

  // Keep the wasm-bindgen glue out of esbuild/rolldown pre-bundling: its
  // `new URL('zym_wasm_bg.wasm', import.meta.url)` and snippet imports must be
  // served as-is by Vite, not rewritten by a dependency optimiser.
  optimizeDeps: {
    exclude: ["zym-wasm"],
  },

  worker: {
    format: "es",
    // zym-wasm 的 `live_ptr` 会用 `constructor.name === "ZymExpr"` 校验句柄
    // （crates/zym-wasm/src/expr.rs 的 borrow/coerce）。压缩器把类名改成
    // 单字母后，所有经过 borrow 的 API（subs、ZymMatrix 构造等）都会报
    // "must be a symbol expression or a symbol name"。只对 Worker 产物保留
    // 类/函数名即可修复，主 bundle 不受影响。
    rolldownOptions: {
      output: {
        keepNames: true,
      },
    },
  },

  server: {
    fs: {
      allow: [root, wasmPackage, zymWasmDir],
    },
  },

  build: {
    target: "es2022",
    // Emit the .wasm as a real asset (never inline) so it stays cacheable.
    assetsInlineLimit: 0,
    sourcemap: false,
  },

  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
  },
});
