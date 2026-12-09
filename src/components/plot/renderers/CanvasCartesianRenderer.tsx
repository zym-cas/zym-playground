/**
 * Tier-1 cartesian renderer (the original fast Canvas 2D path).
 *
 * Interaction (wheel zoom / drag pan) only calls `onDomain`; the card shell
 * coalesces those calls into one `samplePlot` per animation frame. Y auto-fit
 * is local and locks once the user pans/zooms until the card is reset.
 */
import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";

import { useI18n } from "../../../i18n/I18nProvider";
import type { CartesianPlotSample } from "../../../lang/types.ts";
import {
  clamp,
  drawCrosshair,
  drawGrid,
  drawPolyline,
  drawTooltip,
  formatTick,
  linearTicks,
  palette,
  PLOT_COLORS,
  prepareCanvas,
  smartRange,
} from "../canvasUtils.ts";
import type { RendererProps } from "../types.ts";

const HEIGHT = 262;
const MARGIN = { left: 56, right: 16, top: 14, bottom: 28 };

export function CanvasCartesianRenderer({
  data,
  width,
  domain,
  resetToken,
  dark,
  onDomain,
}: RendererProps) {
  const { t } = useI18n();
  // The registry guarantees this renderer only receives cartesian payloads.
  const sample = data as CartesianPlotSample;
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [yView, setYView] = useState<[number, number] | null>(null);
  const [hover, setHover] = useState<{ index: number; y: number } | null>(null);
  /** Auto Y fitting stops after the first explicit pan/zoom. */
  const userAdjustedRef = useRef(false);
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    domain: readonly [number, number];
    y: [number, number];
  } | null>(null);

  const height = HEIGHT;
  const area = useMemo(
    () => ({
      left: MARGIN.left,
      top: MARGIN.top,
      width: Math.max(40, width - MARGIN.left - MARGIN.right),
      height: height - MARGIN.top - MARGIN.bottom,
    }),
    [width, height],
  );

  useEffect(() => {
    if (userAdjustedRef.current) return;
    setYView(smartRange(sample.curves));
  }, [sample]);

  useEffect(() => {
    userAdjustedRef.current = false;
    setYView(smartRange(sample.curves));
    setHover(null);
  }, [resetToken, sample]);

  const yRange: [number, number] = yView ?? smartRange(sample.curves);
  const xScale = (value: number) =>
    area.left + ((value - domain[0]) / (domain[1] - domain[0] || 1)) * area.width;
  const yScale = (value: number) =>
    area.top +
    area.height -
    ((value - yRange[0]) / (yRange[1] - yRange[0] || 1)) * area.height;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (canvas === null) return;
    const colors = palette();
    const context = prepareCanvas(canvas, width, height, colors);
    if (context === null) return;

    const xTicks = linearTicks(domain[0], domain[1], 6).map((value) => ({ value }));
    const yTicks = linearTicks(yRange[0], yRange[1], 6).map((value) => ({
      value,
      label: formatTick(value),
    }));
    drawGrid(context, area, xTicks, yTicks, xScale, yScale, colors);

    context.save();
    context.strokeStyle = colors.axis;
    context.lineWidth = 1;
    if (domain[0] <= 0 && domain[1] >= 0) {
      const x = Math.round(xScale(0)) + 0.5;
      context.beginPath();
      context.moveTo(x, area.top);
      context.lineTo(x, area.top + area.height);
      context.stroke();
    }
    if (yRange[0] <= 0 && yRange[1] >= 0) {
      const y = Math.round(yScale(0)) + 0.5;
      context.beginPath();
      context.moveTo(area.left, y);
      context.lineTo(area.left + area.width, y);
      context.stroke();
    }
    context.restore();

    sample.curves.forEach((curve, index) => {
      drawPolyline(
        context,
        sample.x,
        curve,
        xScale,
        yScale,
        area,
        PLOT_COLORS[index % PLOT_COLORS.length]!,
      );
    });

    if (hover !== null) {
      const x = sample.x[hover.index];
      const px = xScale(x ?? domain[0]);
      drawCrosshair(context, area, px, hover.y, colors);
      sample.curves.forEach((curve, index) => {
        const value = curve[hover.index];
        if (value === undefined || !Number.isFinite(value)) return;
        context.save();
        context.fillStyle = PLOT_COLORS[index % PLOT_COLORS.length]!;
        context.beginPath();
        context.arc(px, yScale(value), 3.25, 0, Math.PI * 2);
        context.fill();
        context.restore();
      });
      const lines = [`x = ${formatTick(x ?? domain[0])}`];
      sample.curves.forEach((curve, index) => {
        const value = curve[hover.index];
        lines.push(
          `${sample.curves.length > 1 ? `y${index + 1}` : "y"} = ${
            value === undefined || !Number.isFinite(value) ? "—" : formatTick(value)
          }`,
        );
      });
      drawTooltip(context, area, px, hover.y, lines, colors);
    }
  }, [sample, width, height, domain, yRange[0], yRange[1], hover, area, dark]);

  // Wheel handler kept in a ref so the native listener is attached once.
  const wheelRef = useRef<(event: WheelEvent) => void>(() => {});
  wheelRef.current = (event: WheelEvent) => {
    const canvas = canvasRef.current;
    if (canvas === null || onDomain === undefined) return;
    event.preventDefault();
    const rect = canvas.getBoundingClientRect();
    const fx = clamp((event.clientX - rect.left - area.left) / area.width, 0, 1);
    const fy = clamp((event.clientY - rect.top - area.top) / area.height, 0, 1);
    const factor = Math.exp(clamp(event.deltaY, -120, 120) * 0.0018);
    const spanX = domain[1] - domain[0];
    const anchorX = domain[0] + fx * spanX;
    const nextX: [number, number] = [
      anchorX - (anchorX - domain[0]) * factor,
      anchorX + (domain[1] - anchorX) * factor,
    ];
    if (!Number.isFinite(nextX[0]) || !Number.isFinite(nextX[1])) return;
    if (nextX[1] - nextX[0] < 1e-9) return;
    const yLow = yView?.[0] ?? yRange[0];
    const yHigh = yView?.[1] ?? yRange[1];
    const anchorY = yHigh - fy * (yHigh - yLow);
    const nextY: [number, number] = [
      anchorY - (anchorY - yLow) * factor,
      anchorY + (yHigh - anchorY) * factor,
    ];
    userAdjustedRef.current = true;
    setYView(nextY);
    onDomain(nextX);
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (canvas === null) return;
    const handler = (event: WheelEvent) => wheelRef.current(event);
    canvas.addEventListener("wheel", handler, { passive: false });
    return () => canvas.removeEventListener("wheel", handler);
  }, []);

  const pointerDown = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (event.button !== 0) return;
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      domain,
      y: [yView?.[0] ?? yRange[0], yView?.[1] ?? yRange[1]],
    };
    event.currentTarget.setPointerCapture(event.pointerId);
    event.preventDefault();
  };

  const pointerMove = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (canvas === null) return;
    const rect = canvas.getBoundingClientRect();
    const localX = event.clientX - rect.left;
    const localY = event.clientY - rect.top;

    const drag = dragRef.current;
    if (drag !== null && drag.pointerId === event.pointerId) {
      if (onDomain === undefined) return;
      const dx = event.clientX - drag.startX;
      const dy = event.clientY - drag.startY;
      const spanX = drag.domain[1] - drag.domain[0];
      const spanY = drag.y[1] - drag.y[0];
      const nextX: [number, number] = [
        drag.domain[0] - (dx / area.width) * spanX,
        drag.domain[1] - (dx / area.width) * spanX,
      ];
      const nextY: [number, number] = [
        drag.y[0] + (dy / area.height) * spanY,
        drag.y[1] + (dy / area.height) * spanY,
      ];
      userAdjustedRef.current = true;
      setYView(nextY);
      onDomain(nextX);
      return;
    }

    if (
      localX < area.left ||
      localX > area.left + area.width ||
      localY < area.top ||
      localY > area.top + area.height
    ) {
      if (hover !== null) setHover(null);
      return;
    }
    const ratio = (localX - area.left) / area.width;
    const index = clamp(Math.round(ratio * (sample.points - 1)), 0, sample.points - 1);
    setHover({ index, y: localY });
  };

  const pointerUp = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    if (drag === null) return;
    dragRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  return (
    <canvas
      ref={canvasRef}
      className="zym-plot-canvas"
      role="img"
      aria-label={t("plot.cartesianAria")}
      onPointerDown={pointerDown}
      onPointerMove={pointerMove}
      onPointerUp={pointerUp}
      onPointerCancel={pointerUp}
      onPointerLeave={() => {
        if (dragRef.current === null) setHover(null);
      }}
    />
  );
}

export default CanvasCartesianRenderer;
