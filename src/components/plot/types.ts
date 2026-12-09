/**
 * Renderer plugin contract.
 *
 * A renderer is a pure consumer of neutral plot data. It never parses source
 * or compiles expressions: the Worker owns all numerical work. Tier-1 Canvas
 * renderers additionally drive domain changes (zoom/pan) through `onDomain`;
 * Tier-2 Plotly renderers keep their own camera/axis state.
 */
import type { ComponentType } from "react";

import type { PlotInfo, PlotSamplePayload } from "../../lang/types.ts";

export interface RendererProps {
  readonly plot: PlotInfo;
  readonly data: PlotSamplePayload;
  readonly width: number;
  readonly domain: readonly [number, number];
  /** Incremented by the card's reset button; view state should reset. */
  readonly resetToken: number;
  readonly dark: boolean;
  /** Tier-1 only: request a new x/θ/frequency domain (resampled by the card). */
  onDomain?(next: readonly [number, number]): void;
}

export type RendererComponent = ComponentType<RendererProps>;
