/**
 * Tier-1 Bode renderer: magnitude (dB) over phase (°), shared log-frequency
 * axis, synchronized crosshair and a compact HTML tooltip.
 */
import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";

import { useI18n } from "../../../i18n/I18nProvider";
import type { BodePlotSample } from "../../../lang/types.ts";
import {
  clamp,
  decadeTicks,
  drawCrosshair,
  drawGrid,
  drawPolyline,
  formatFrequency,
  formatTick,
  LABEL_FONT,
  linearTicks,
  paddedRange,
  palette,
  PLOT_COLORS,
  prepareCanvas,
} from "../canvasUtils.ts";
import type { RendererProps } from "../types.ts";

const PANEL_HEIGHT = 158;
const GAP = 10;
const MARGIN = { left: 56, right: 16, top: 14, bottom: 28 };

export function CanvasBodeRenderer({ data, width, domain, resetToken, dark, onDomain }: RendererProps) {
  const { t } = useI18n();
  // The registry guarantees this renderer only receives bode payloads.
  const sample = data as BodePlotSample;
  const magnitudeRef = useRef<HTMLCanvasElement | null>(null);
  const phaseRef = useRef<HTMLCanvasElement | null>(null);
  const [hover, setHover] = useState<{ index: number; y: number } | null>(null);
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    domain: readonly [number, number];
  } | null>(null);

  useEffect(() => setHover(null), [resetToken]);

  const phases = sample.phase;
  const panelArea = useMemo(
    () => ({
      left: MARGIN.left,
      top: MARGIN.top,
      width: Math.max(40, width - MARGIN.left - MARGIN.right),
      height: PANEL_HEIGHT - MARGIN.top - MARGIN.bottom,
    }),
    [width],
  );

  const magRange = useMemo(() => {
    const values: number[] = [];
    for (const curve of sample.curves) {
      for (const value of curve) if (Number.isFinite(value)) values.push(value);
    }
    return paddedRange(values, [-60, 20]);
  }, [sample.curves]);
  const phaseRange = useMemo(() => {
    const values: number[] = [];
    for (const curve of phases) {
      for (const value of curve) if (Number.isFinite(value)) values.push(value);
    }
    return paddedRange(values, [-180, 0]);
  }, [phases]);

  const logMin = Math.log10(Math.max(domain[0], 1e-12));
  const logMax = Math.log10(Math.max(domain[1], domain[0] * 1.0001));
  const xScale = (value: number) =>
    panelArea.left +
    ((Math.log10(Math.max(value, 1e-12)) - logMin) / (logMax - logMin || 1)) * panelArea.width;
  const magScale = (value: number) =>
    panelArea.top +
    panelArea.height -
    ((value - magRange[0]) / (magRange[1] - magRange[0] || 1)) * panelArea.height;
  const phaseScale = (value: number) =>
    panelArea.top +
    panelArea.height -
    ((value - phaseRange[0]) / (phaseRange[1] - phaseRange[0] || 1)) * panelArea.height;

  const xTicks = decadeTicks(domain[0], domain[1]).map((value) => ({
    value,
    label: formatFrequency(value),
  }));

  useEffect(() => {
    const draw = (canvas: HTMLCanvasElement | null, kind: "magnitude" | "phase") => {
      if (canvas === null) return;
      const colors = palette();
      const context = prepareCanvas(canvas, width, PANEL_HEIGHT, colors);
      if (context === null) return;
      const yTicks =
        kind === "magnitude"
          ? linearTicks(magRange[0], magRange[1], 6).map((value) => ({
              value,
              label: `${formatTick(value)}`,
            }))
          : linearTicks(phaseRange[0], phaseRange[1], 6).map((value) => ({
              value,
              label: `${formatTick(value)}°`,
            }));

      drawGrid(
        context,
        panelArea,
        kind === "phase" ? xTicks : xTicks.map((tick) => ({ value: tick.value, label: "" })),
        yTicks,
        xScale,
        kind === "magnitude" ? magScale : phaseScale,
        colors,
      );

      context.save();
      context.fillStyle = colors.text;
      context.font = LABEL_FONT;
      context.textAlign = "left";
      context.fillText(
        kind === "magnitude" ? t("plot.magnitudeAxis") : t("plot.phaseAxis"),
        panelArea.left,
        panelArea.top - 6,
      );
      context.restore();

      const scale = kind === "magnitude" ? magScale : phaseScale;
      const series = kind === "magnitude" ? sample.curves : phases;
      series.forEach((curve, index) => {
        drawPolyline(
          context,
          sample.x,
          curve,
          xScale,
          scale,
          panelArea,
          PLOT_COLORS[index % PLOT_COLORS.length]!,
        );
      });

      if (hover !== null) {
        const px = xScale(sample.x[hover.index] ?? domain[0]);
        drawCrosshair(context, panelArea, px, kind === "phase" ? hover.y : null, colors);
        series.forEach((curve, index) => {
          const value = curve[hover.index];
          if (value === undefined || !Number.isFinite(value)) return;
          context.save();
          context.fillStyle = PLOT_COLORS[index % PLOT_COLORS.length]!;
          context.beginPath();
          context.arc(px, scale(value), 3.25, 0, Math.PI * 2);
          context.fill();
          context.restore();
        });
      }
    };
    draw(magnitudeRef.current, "magnitude");
    draw(phaseRef.current, "phase");
  }, [
    width,
    domain,
    magRange,
    phaseRange,
    panelArea,
    sample,
    phases,
    hover,
    xTicks,
    xScale,
    magScale,
    phaseScale,
    t,
    dark,
  ]);

  const tooltip = useMemo(() => {
    if (hover === null) return null;
    const frequency = sample.x[hover.index];
    if (frequency === undefined) return null;
    const lines = [formatFrequency(frequency)];
    sample.curves.forEach((curve, index) => {
      const magnitude = curve[hover.index];
      const phase = phases[index]?.[hover.index];
      const label = sample.curves.length > 1 ? `H${index + 1}` : "H";
      lines.push(
        `${label}: ${
          magnitude === undefined || !Number.isFinite(magnitude)
            ? "—"
            : `${formatTick(magnitude)} dB`
        } · ${phase === undefined || !Number.isFinite(phase) ? "—" : `${formatTick(phase)}°`}`,
      );
    });
    return lines;
  }, [hover, sample, phases]);

  const wheelRef = useRef<(event: WheelEvent) => void>(() => {});
  wheelRef.current = (event: WheelEvent) => {
    const canvas = (event.currentTarget as HTMLCanvasElement | null) ?? magnitudeRef.current;
    if (canvas === null || onDomain === undefined) return;
    event.preventDefault();
    const rect = canvas.getBoundingClientRect();
    const ratio = clamp((event.clientX - rect.left - panelArea.left) / panelArea.width, 0, 1);
    const span = logMax - logMin;
    const anchor = logMin + ratio * span;
    const factor = Math.exp(clamp(event.deltaY, -120, 120) * 0.0022);
    const nextMin = 10 ** (anchor - (anchor - logMin) * factor);
    const nextMax = 10 ** (anchor + (logMax - anchor) * factor);
    if (!Number.isFinite(nextMin) || !Number.isFinite(nextMax)) return;
    if (nextMax / nextMin < 1.0001) return;
    onDomain([nextMin, nextMax]);
  };

  useEffect(() => {
    const handler = (event: WheelEvent) => wheelRef.current(event);
    const nodes = [magnitudeRef.current, phaseRef.current];
    for (const node of nodes) node?.addEventListener("wheel", handler, { passive: false });
    return () => {
      for (const node of nodes) node?.removeEventListener("wheel", handler);
    };
  }, []);

  const pointerDown = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (event.button !== 0) return;
    dragRef.current = { pointerId: event.pointerId, startX: event.clientX, domain };
    event.currentTarget.setPointerCapture(event.pointerId);
    event.preventDefault();
  };

  const pointerMove = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const canvas = event.currentTarget;
    const rect = canvas.getBoundingClientRect();
    const drag = dragRef.current;
    if (drag !== null && drag.pointerId === event.pointerId) {
      if (onDomain === undefined) return;
      const dx = event.clientX - drag.startX;
      const span = Math.log10(drag.domain[1]) - Math.log10(drag.domain[0]);
      const shift = (dx / panelArea.width) * span;
      onDomain([
        10 ** (Math.log10(drag.domain[0]) - shift),
        10 ** (Math.log10(drag.domain[1]) - shift),
      ]);
      return;
    }
    const localX = event.clientX - rect.left;
    if (localX < panelArea.left || localX > panelArea.left + panelArea.width) {
      if (hover !== null) setHover(null);
      return;
    }
    const ratio = (localX - panelArea.left) / panelArea.width;
    const index = clamp(Math.round(ratio * (sample.points - 1)), 0, sample.points - 1);
    setHover({ index, y: event.clientY - rect.top });
  };

  const pointerUp = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    dragRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  return (
    <div className="zym-bode" style={{ gap: GAP }}>
      <canvas
        ref={magnitudeRef}
        className="zym-plot-canvas"
        role="img"
        aria-label={t("plot.magnitudeAria")}
        onPointerDown={pointerDown}
        onPointerMove={pointerMove}
        onPointerUp={pointerUp}
        onPointerCancel={pointerUp}
        onPointerLeave={() => {
          if (dragRef.current === null) setHover(null);
        }}
      />
      <canvas
        ref={phaseRef}
        className="zym-plot-canvas"
        role="img"
        aria-label={t("plot.phaseAria")}
        onPointerDown={pointerDown}
        onPointerMove={pointerMove}
        onPointerUp={pointerUp}
        onPointerCancel={pointerUp}
        onPointerLeave={() => {
          if (dragRef.current === null) setHover(null);
        }}
      />
      {tooltip === null ? null : (
        <div className="zym-bode-tooltip">
          {tooltip.map((line) => (
            <span key={line}>{line}</span>
          ))}
        </div>
      )}
      <span className="zym-bode-xlabel" aria-hidden="true">
        {t("plot.frequencyAxis")}
      </span>
    </div>
  );
}

export default CanvasBodeRenderer;
