/**
 * Single entry point to the vendored `zym-wasm` web build.
 *
 * The package is produced by `npm run build:wasm` into `vendor/zym-wasm/` and
 * resolved through the `zym-wasm` alias in vite.config.ts. `init()` there is
 * the wasm-bindgen default export; the wasm binary URL is passed explicitly so
 * the same loader works from the main thread and from a module Worker.
 */
import init, * as zym from "zym-wasm";

import wasmUrl from "../../vendor/zym-wasm/zym_wasm_bg.wasm?url";

export type ZymModule = typeof zym;

let pending: Promise<ZymModule> | null = null;

/**
 * Loads (once) the wasm-bindgen web build.
 *
 * `wasmUrlOverride` is used by the Worker when the main thread supplied an
 * explicit URL in `InitRequest.wasmUrl`; the first successful load wins, since
 * wasm-bindgen can only instantiate its module once per realm.
 */
export function loadZymWasm(wasmUrlOverride?: string): Promise<ZymModule> {
  if (pending !== null) return pending;

  const created = init({ module_or_path: wasmUrlOverride ?? wasmUrl }).then(() => zym);
  created.catch(() => {
    // Allow a retry after a transient fetch/instantiation failure.
    if (pending === created) pending = null;
  });
  pending = created;
  return created;
}
