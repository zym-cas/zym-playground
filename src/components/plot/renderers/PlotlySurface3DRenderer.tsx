/**
 * Tier-2 3D surface renderer.
 *
 * The Worker already produced a row-major `zFlat` grid; this file only folds
 * it into Plotly's `z[y][x]` convention. `uirevision` is stable for a given
 * plot + reset token so slider updates keep the user's rotated camera.
 */
import { useMemo } from "react";

import type { GridPlotSample } from "../../../lang/types.ts";
import PlotlyHost from "../PlotlyHost.tsx";
import { colorbar, LOW_SAT_COLORSCALE, sceneLayout } from "../plotlyTheme.ts";
import type { RendererProps } from "../types.ts";

const HEIGHT = 340;

export function PlotlySurface3DRenderer({ plot, data, width, resetToken, dark }: RendererProps) {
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
        type: "surface",
        x: Array.from(grid.xs),
        y: Array.from(grid.ys),
        z,
        colorscale: LOW_SAT_COLORSCALE,
        showscale: true,
        colorbar: colorbar(dark),
        contours: { z: { show: false } },
        lighting: {
          ambient: 0.58,
          diffuse: 0.82,
          specular: 0.08,
          roughness: 0.92,
          fresnel: 0.1,
        },
        hovertemplate: "x = %{x:.3f}<br>y = %{y:.3f}<br>z = %{z:.4f}<extra></extra>",
      },
    ];
  }, [grid, dark]);

  const layout = useMemo(() => {
    const base = sceneLayout(dark, uirevision, width, HEIGHT);
    const scene = base.scene as {
      xaxis: Record<string, unknown>;
      yaxis: Record<string, unknown>;
    } & Record<string, unknown>;
    return {
      ...base,
      scene: {
        ...scene,
        xaxis: { ...scene.xaxis, title: { text: plot.varName, font: { size: 11 } } },
        yaxis: {
          ...scene.yaxis,
          title: { text: plot.varNameY ?? "y", font: { size: 11 } },
        },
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

export default PlotlySurface3DRenderer;
