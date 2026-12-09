/**
 * Plot renderer registry.
 *
 * Adding `smith`, `nyquist` or `vector_field` later is one registration entry:
 * the card shell, parameter sliders, resampling and export chrome stay shared.
 */
import type { PlotType } from "../../lang/types.ts";
import { CanvasBodeRenderer } from "./renderers/CanvasBodeRenderer.tsx";
import { CanvasCartesianRenderer } from "./renderers/CanvasCartesianRenderer.tsx";
import { PlotlyContourRenderer } from "./renderers/PlotlyContourRenderer.tsx";
import { PlotlyPolarRenderer } from "./renderers/PlotlyPolarRenderer.tsx";
import { PlotlySurface3DRenderer } from "./renderers/PlotlySurface3DRenderer.tsx";
import type { RendererComponent } from "./types.ts";

const RENDERERS: Readonly<Record<PlotType, RendererComponent>> = {
  cartesian: CanvasCartesianRenderer,
  bode: CanvasBodeRenderer,
  surface3d: PlotlySurface3DRenderer,
  polar: PlotlyPolarRenderer,
  contour: PlotlyContourRenderer,
};

/** Tier-2 renderers load Plotly; Tier-1 never touches it. */
const TIER2: ReadonlySet<PlotType> = new Set(["surface3d", "polar", "contour"]);

export function rendererFor(plotType: PlotType): RendererComponent | null {
  return RENDERERS[plotType] ?? null;
}

export function isTier2(plotType: PlotType): boolean {
  return TIER2.has(plotType);
}

export function registeredPlotTypes(): readonly PlotType[] {
  return Object.keys(RENDERERS) as PlotType[];
}
