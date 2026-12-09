/**
 * Singleton lazy loader for the Tier-2 Plotly bundle.
 *
 * The dynamic import is the only reference to `plotly.js-dist-min`; Vite emits
 * it as a separate async chunk, so opening a normal `plot` / `bode` sheet never
 * downloads the ~4 MB library. A rejected load clears the cache so a transient
 * network error can be retried.
 */
import type { PlotlyStatic } from "plotly.js-dist-min";

let pending: Promise<PlotlyStatic> | null = null;
let loaded: PlotlyStatic | null = null;

export function loadPlotly(): Promise<PlotlyStatic> {
  if (loaded !== null) return Promise.resolve(loaded);
  if (pending !== null) return pending;

  const created = import("plotly.js-dist-min")
    .then((module) => {
      // The UMD bundle exposes the API as `default` after Vite's interop.
      const api = (module as { default?: PlotlyStatic }).default ?? (module as unknown as PlotlyStatic);
      loaded = api;
      return api;
    })
    .catch((error: unknown) => {
      if (pending === created) pending = null;
      throw error;
    });
  pending = created;
  return created;
}

/** True after the module has been evaluated (for diagnostics/tests). */
export function isPlotlyLoaded(): boolean {
  return loaded !== null;
}

export type { PlotlyStatic };
