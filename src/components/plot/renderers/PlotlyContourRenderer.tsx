/**
 * Tier-2 contour / heatmap renderer over the same flat JIT grid as `plot3d`.
 */
import { useMemo } from "react";

import type { GridPlotSample } from "../../../lang/types.ts";
import PlotlyHost from "../PlotlyHost.tsx";
import { colorbar, contourLayout, LOW_SAT_COLORSCALE } from "../plotlyTheme.ts";
import type { RendererProps } from "../types.ts";

const HEIGHT = 300;

export function PlotlyContourRenderer({ plot, data, width, resetToken, dark }: RendererProps) {
  const grid = data as GridPlotSample;
  const uirevision = `${plot.plotId}:${resetToken}`;

  const traces = useMemo(() => {
    const z: number[][] = [];
    for (let iy = 0; iy < grid.ny; iy += 1) {
      const row: number[] = [];
      const offset = iy * grid.nx;
      for (let ix = 0; ix < grid.nx; ix += 1) row.push(grid.zFlat[offset + ix]!);
      z.push(row);
    }
    return [
      {
        type: "contour",
        x: Array.from(grid.xs),
        y: Array.from(grid.ys),
        z,
        colorscale: LOW_SAT_COLORSCALE,
        showscale: true,
        colorbar: colorbar(dark),
        contours: { coloring: "heatmap", showlines: true },
        line: { width: 0.6, color: "rgba(255,255,255,0.42)" },
        connectgaps: false,
        hovertemplate: "x = %{x:.3f}<br>y = %{y:.3f}<br>f = %{z:.4f}<extra></extra>",
      },
    ];
  }, [grid, dark]);

  const layout = useMemo(() => {
    const base = contourLayout(dark, width, HEIGHT, uirevision);
    return {
      ...base,
      xaxis: {
        ...(base.xaxis as Record<string, unknown>),
        title: { text: plot.varName, font: { size: 11 } },
      },
      yaxis: {
        ...(base.yaxis as Record<string, unknown>),
        title: { text: plot.varNameY ?? "y", font: { size: 11 } },
      },
    };
  }, [dark, uirevision, width, plot.varName, plot.varNameY]);

  return (
    <PlotlyHost
      plotId={plot.plotId}
      width={width}
      height={HEIGHT}
      traces={traces}
      layout={layout}
    />
  );
}

export default PlotlyContourRenderer;
