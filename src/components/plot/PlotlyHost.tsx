/**
 * Imperative Plotly host shared by all Tier-2 renderers.
 *
 * - Lazily imports the Plotly bundle once (`plotlyLoader`).
 * - Creates the plot container imperatively, outside React's reconciler, so
 *   Plotly's DOM/WebGL mutations never race a React style update.
 * - Always updates through `Plotly.react`, never `newPlot`.
 * - Purges on unmount so WebGL contexts and DOM listeners are released.
 * - Shows a quiet loading strip while the async chunk downloads.
 */
import { useEffect, useRef, useState } from "react";

import { useI18n } from "../../i18n/I18nProvider";
import { loadPlotly, type PlotlyStatic } from "./plotlyLoader.ts";
import { PLOTLY_CONFIG } from "./plotlyTheme.ts";

export interface PlotlyHostProps {
  readonly plotId: string;
  readonly width: number;
  readonly height: number;
  readonly traces: readonly unknown[];
  readonly layout: Record<string, unknown>;
}

type Status = "loading" | "ready" | "error";

export function PlotlyHost({ plotId, width, height, traces, layout }: PlotlyHostProps) {
  const { t } = useI18n();
  const hostRef = useRef<HTMLDivElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const plotlyRef = useRef<PlotlyStatic | null>(null);
  const [status, setStatus] = useState<Status>("loading");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    loadPlotly()
      .then((api) => {
        if (cancelled) return;
        plotlyRef.current = api;
        setStatus("ready");
      })
      .catch((cause: unknown) => {
        if (cancelled) return;
        setStatus("error");
        setError(cause instanceof Error ? cause.message : String(cause));
      });
    return () => {
      cancelled = true;
      const api = plotlyRef.current;
      const container = containerRef.current;
      if (api !== null && container !== null) {
        try {
          api.purge(container);
        } catch {
          // Already detached.
        }
      }
      container?.remove();
      containerRef.current = null;
      plotlyRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (status !== "ready") return;
    const api = plotlyRef.current;
    const host = hostRef.current;
    if (api === null || host === null) return;

    let container = containerRef.current;
    if (container === null) {
      // Created outside React so Plotly owns every child of this node.
      container = document.createElement("div");
      container.className = "zym-plotly";
      container.dataset.plotlyReady = "true";
      host.appendChild(container);
      containerRef.current = container;
    }
    container.style.width = `${width}px`;
    container.style.height = `${height}px`;

    let cancelled = false;
    const fail = (cause: unknown) => {
      if (cancelled) return;
      // Release the partially created WebGL context instead of leaving it
      // attached to an error card.
      try {
        api.purge(container);
      } catch {
        // Nothing to release.
      }
      setStatus("error");
      setError(cause instanceof Error ? cause.message : String(cause));
    };
    try {
      const pending = api.react(
        container,
        traces,
        { ...layout, width, height },
        PLOTLY_CONFIG,
      );
      if (pending !== undefined && typeof pending.catch === "function") {
        pending.catch(fail);
      }
    } catch (cause) {
      fail(cause);
    }
    return () => {
      cancelled = true;
    };
  }, [status, traces, layout, width, height]);

  return (
    <div
      ref={hostRef}
      className="zym-plotly-host"
      data-plot-id={plotId}
      style={{ height }}
    >
      {status === "loading" ? (
        <div className="zym-plot-loading" role="status">
          <span className="zym-plot-loading__bar" aria-hidden="true" />
          <span>{t("plot.loadingEngine")}</span>
        </div>
      ) : null}
      {status === "error" ? (
        <div className="zym-plot-loading zym-plot-loading--error" role="alert">
          {t("plot.loadFailed")}
          {error === null ? null : <span className="zym-plot-loading__detail">{error}</span>}
        </div>
      ) : null}
    </div>
  );
}

export default PlotlyHost;
