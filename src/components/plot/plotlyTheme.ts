/**
 * Plotly theme matched to the sheet tokens.
 *
 * Everything here is plain data: renderers only merge a few trace-specific
 * fields into these layouts. The palette avoids Plotly's saturated defaults so
 * 3D/contour/polar cards sit next to the Canvas 2D cards without a visual jump.
 */
import type { PlotlyConfig } from "plotly.js-dist-min";

export const PLOT_COLORS: readonly string[] = [
  "#3366BB", // 湖蓝
  "#2A7A68", // 青玉
  "#C26538", // 陶橙
  "#7554A8", // 紫罗兰
  "#3B8294", // 青黛
];

export const LOW_SAT_COLORSCALE: readonly (readonly [number, string])[] = [
  [0, "#2B4C7E"],
  [0.25, "#3E7CB1"],
  [0.5, "#6AB09C"],
  [0.75, "#DFB87A"],
  [1, "#C26538"],
];

export const PLOTLY_CONFIG: PlotlyConfig = {
  displayModeBar: "hover",
  displaylogo: false,
  responsive: true,
  modeBarButtonsToRemove: ["sendDataToCloud", "lasso2d", "select2d", "autoScale2d"],
};

export interface PlotlyPalette {
  readonly background: string;
  readonly plot: string;
  readonly grid: string;
  readonly axis: string;
  readonly text: string;
  readonly zeroline: string;
  readonly hoverBg: string;
  readonly hoverBorder: string;
}

export function plotlyPalette(dark: boolean): PlotlyPalette {
  return dark
    ? {
        background: "#171C24",
        plot: "#171C24",
        grid: "#2B3544",
        axis: "#5A6B80",
        text: "#94A3B8",
        zeroline: "#3A4658",
        hoverBg: "#1D2430",
        hoverBorder: "#3A4658",
      }
    : {
        background: "#FFFFFF",
        plot: "#FFFFFF",
        grid: "#E6ECF2",
        axis: "#8B9AB0",
        text: "#526074",
        zeroline: "#C9D4E3",
        hoverBg: "#FFFFFF",
        hoverBorder: "#DCE4EE",
      };
}

const FONT_STACK =
  '"JetBrains Mono", "SF Mono", "PingFang SC", "Noto Sans Mono", monospace';

export function baseLayout(
  dark: boolean,
  width: number,
  height: number,
  uirevision: string,
): Record<string, unknown> {
  const colors = plotlyPalette(dark);
  return {
    width,
    height,
    paper_bgcolor: "transparent",
    plot_bgcolor: colors.plot,
    font: { family: FONT_STACK, size: 11.5, color: colors.text },
    margin: { l: 52, r: 18, t: 16, b: 40 },
    showlegend: false,
    uirevision,
    hovermode: "closest",
    hoverlabel: {
      bgcolor: colors.hoverBg,
      bordercolor: colors.hoverBorder,
      font: { family: FONT_STACK, size: 11, color: colors.text },
    },
    modebar: {
      bgcolor: "transparent",
      color: colors.axis,
      activecolor: colors.text,
    },
  };
}

export function cartesianAxis(dark: boolean): Record<string, unknown> {
  const colors = plotlyPalette(dark);
  return {
    gridcolor: colors.grid,
    zerolinecolor: colors.zeroline,
    linecolor: colors.axis,
    tickfont: { family: FONT_STACK, size: 11, color: colors.text },
    showgrid: true,
    zeroline: true,
    ticks: "outside",
    tickcolor: colors.grid,
    automargin: true,
  };
}

export function sceneLayout(
  dark: boolean,
  uirevision: string,
  width: number,
  height: number,
): Record<string, unknown> {
  const colors = plotlyPalette(dark);
  const axis = {
    backgroundcolor: colors.plot,
    gridcolor: colors.grid,
    zerolinecolor: colors.zeroline,
    linecolor: colors.axis,
    tickfont: { family: FONT_STACK, size: 10.5, color: colors.text },
    title: { font: { family: FONT_STACK, size: 11, color: colors.text } },
    showbackground: true,
    showgrid: true,
    zeroline: true,
  };
  return {
    ...baseLayout(dark, width, height, uirevision),
    margin: { l: 8, r: 8, t: 8, b: 8 },
    scene: {
      bgcolor: colors.plot,
      uirevision,
      xaxis: axis,
      yaxis: axis,
      zaxis: axis,
      aspectmode: "cube",
      dragmode: "orbit",
      camera: { eye: { x: 1.55, y: 1.55, z: 1.05 } },
    },
  };
}

export function contourLayout(
  dark: boolean,
  width: number,
  height: number,
  uirevision: string,
): Record<string, unknown> {
  const layout = baseLayout(dark, width, height, uirevision);
  return {
    ...layout,
    margin: { l: 52, r: 24, t: 14, b: 38 },
    xaxis: cartesianAxis(dark),
    yaxis: cartesianAxis(dark),
  };
}

export function polarLayout(
  dark: boolean,
  width: number,
  height: number,
  uirevision: string,
): Record<string, unknown> {
  const colors = plotlyPalette(dark);
  const layout = baseLayout(dark, width, height, uirevision);
  return {
    ...layout,
    margin: { l: 34, r: 34, t: 16, b: 28 },
    polar: {
      bgcolor: colors.plot,
      uirevision,
      radialaxis: {
        gridcolor: colors.grid,
        linecolor: colors.axis,
        tickfont: { family: FONT_STACK, size: 10.5, color: colors.text },
        angle: 90,
        tickangle: 0,
        nticks: 5,
        showline: true,
      },
      angularaxis: {
        gridcolor: colors.grid,
        linecolor: colors.axis,
        tickfont: { family: FONT_STACK, size: 10.5, color: colors.text },
        direction: "counterclockwise",
        rotation: 0,
        thetaunit: "degrees",
      },
    },
  };
}

export function colorbar(dark: boolean): Record<string, unknown> {
  const colors = plotlyPalette(dark);
  return {
    thickness: 10,
    len: 0.72,
    outlinewidth: 0,
    tickfont: { family: FONT_STACK, size: 10.5, color: colors.text },
    tickcolor: colors.grid,
  };
}
