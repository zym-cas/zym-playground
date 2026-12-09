/**
 * Minimal declarations for the UMD `plotly.js-dist-min` bundle.
 *
 * We deliberately avoid `@types/plotly.js`: the project only needs the small
 * imperative surface used by the lazy Tier-2 renderers, and the dist bundle is
 * the pre-minified UMD build.
 */
declare module "plotly.js-dist-min" {
  export interface PlotlyConfig {
    readonly responsive?: boolean;
    readonly displayModeBar?: boolean | "hover" | "false" | "true";
    readonly displaylogo?: boolean;
    readonly modeBarButtonsToRemove?: readonly string[];
    readonly scrollZoom?: boolean;
  }

  export interface PlotlyImageOptions {
    readonly format?: "png" | "jpeg" | "svg" | "webp";
    readonly width?: number;
    readonly height?: number;
    readonly scale?: number;
  }

  export interface PlotlyStatic {
    react(
      root: HTMLElement | string,
      data: readonly unknown[],
      layout?: Record<string, unknown>,
      config?: PlotlyConfig,
    ): Promise<unknown>;
    newPlot(
      root: HTMLElement | string,
      data: readonly unknown[],
      layout?: Record<string, unknown>,
      config?: PlotlyConfig,
    ): Promise<unknown>;
    relayout(root: HTMLElement | string, layout: Record<string, unknown>): Promise<unknown>;
    purge(root: HTMLElement | string): void;
    toImage(root: HTMLElement | string, options?: PlotlyImageOptions): Promise<string>;
    Plots: {
      resize(root: HTMLElement | string): void;
    };
  }

  const Plotly: PlotlyStatic;
  export default Plotly;
}
