/**
 * Tier-2 polar renderer.
 *
 * Negative radii follow the mathematical convention `(r < 0) → (|r|, θ+π)`.
 * The original `(θ, r)` pair rides along in `customdata`, so hover still
 * reports the true algebraic radius instead of the reflected point.
 */
import { useMemo } from "react";

import type { PolarPlotSample } from "../../../lang/types.ts";
import PlotlyHost from "../PlotlyHost.tsx";
import { PLOT_COLORS, polarLayout } from "../plotlyTheme.ts";
import type { RendererProps } from "../types.ts";

const HEIGHT = 300;
const DEG = 180 / Math.PI;

export function PlotlyPolarRenderer({ plot, data, width, resetToken, dark }: RendererProps) {
  const sample = data as PolarPlotSample;
  const uirevision = `${plot.plotId}:${resetToken}`;

  const traces = useMemo(
    () =>
      sample.rs.map((curve, index) => {
        const theta: number[] = [];
        const r: number[] = [];
        const customdata: [number, number, number][] = [];
        for (let point = 0; point < sample.theta.length; point += 1) {
          const angle = sample.theta[point]!;
          const radius = curve[point]!;
          customdata.push([angle, angle * DEG, radius]);
          if (!Number.isFinite(angle) || !Number.isFinite(radius)) {
            theta.push(Number.NaN);
            r.push(Number.NaN);
          } else if (radius < 0) {
            theta.push((angle + Math.PI) * DEG);
            r.push(-radius);
          } else {
            theta.push(angle * DEG);
            r.push(radius);
          }
        }
        return {
          type: "scatterpolar",
          mode: "lines",
          theta,
          r,
          customdata,
          line: {
            color: PLOT_COLORS[index % PLOT_COLORS.length]!,
            width: 2,
            shape: "spline",
            smoothing: 0.45,
          },
          fill: "none",
          hovertemplate:
            "θ = %{customdata[0]:.4f} rad (%{customdata[1]:.1f}°)<br>" +
            "r = %{customdata[2]:.4f}<extra></extra>",
        };
      }),
    [sample],
  );

  const layout = useMemo(() => {
    const base = polarLayout(dark, width, HEIGHT, uirevision);
    const polar = base.polar as {
      radialaxis: Record<string, unknown>;
    } & Record<string, unknown>;
    // Four-ish radial labels keep the centre of a polar chart readable.
    let maxRadius = 0;
    for (const curve of sample.rs) {
      for (const value of curve) {
        if (Number.isFinite(value)) maxRadius = Math.max(maxRadius, Math.abs(value));
      }
    }
    const raw = maxRadius > 0 ? maxRadius / 4 : 1;
    const power = 10 ** Math.floor(Math.log10(raw));
    const scaled = raw / power;
    const step = (scaled >= 5 ? 10 : scaled >= 2 ? 5 : scaled >= 1 ? 2 : 1) * power;
    const rangeMax = Math.max(step, Math.ceil((maxRadius || step) / step) * step);
    return {
      ...base,
      polar: {
        ...polar,
        radialaxis: {
          ...polar.radialaxis,
          tick0: 0,
          dtick: step,
          range: [0, rangeMax],
        },
      },
    };
  }, [dark, uirevision, width, sample]);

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

export default PlotlyPolarRenderer;
