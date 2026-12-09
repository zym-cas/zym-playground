/**
 * Shared Canvas 2D primitives for the Tier-1 renderers.
 *
 * Kept free of React so the cartesian and Bode renderers can reuse exactly the
 * same retina setup, tick maths, asymptote-breaking polyline and tooltip chrome.
 */
import { PLOT_COLORS } from "./plotlyTheme.ts";

export interface Palette {
  readonly background: string;
  readonly grid: string;
  readonly axis: string;
  readonly text: string;
  readonly border: string;
}

export interface CanvasArea {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export const TICK_FONT =
  '11.5px "JetBrains Mono", "SF Mono", "PingFang SC", monospace';
export const LABEL_FONT = '11.5px Inter, "PingFang SC", "Noto Sans SC", sans-serif';

export function palette(): Palette {
  const dark =
    typeof document !== "undefined" &&
    document.documentElement.dataset.theme === "dark";
  return dark
    ? {
        background: "#171C24",
        grid: "#2B3544",
        axis: "#5A6B80",
        text: "#94A3B8",
        border: "#2B3544",
      }
    : {
        background: "#FFFFFF",
        grid: "#E6ECF2",
        axis: "#8B9AB0",
        text: "#526074",
        border: "#DCE4EE",
      };
}

export function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value));
}

export function linearTicks(min: number, max: number, count = 6): number[] {
  const span = max - min;
  if (!Number.isFinite(span) || span <= 0) return [];
  const raw = span / Math.max(2, count);
  const power = 10 ** Math.floor(Math.log10(raw));
  const scaled = raw / power;
  const step = (scaled >= 5 ? 10 : scaled >= 2 ? 5 : scaled >= 1 ? 2 : 1) * power;
  const first = Math.ceil(min / step) * step;
  const ticks: number[] = [];
  for (let value = first; value <= max + step * 1e-9 && ticks.length < 40; value += step) {
    ticks.push(Math.abs(value) < step * 1e-9 ? 0 : value);
  }
  return ticks;
}

export function decadeTicks(min: number, max: number): number[] {
  const lo = Math.log10(Math.max(min, 1e-12));
  const hi = Math.log10(max);
  const ticks: number[] = [];
  for (let exponent = Math.floor(lo); exponent <= Math.ceil(hi); exponent += 1) {
    const value = 10 ** exponent;
    if (value >= min * 0.999 && value <= max * 1.001) ticks.push(value);
  }
  return ticks;
}

export function formatTick(value: number): string {
  if (value === 0) return "0";
  const magnitude = Math.abs(value);
  if (magnitude >= 1e5 || magnitude < 1e-3) {
    return value.toExponential(1).replace("e+", "e").replace(".0e", "e");
  }
  const rounded = Number(value.toPrecision(4));
  return Number.isInteger(rounded) ? String(rounded) : String(rounded);
}

/** `10 Hz`, `1 kHz`, `100 kHz`, `1 MHz` … */
export function formatFrequency(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return String(value);
  const units: readonly [number, string][] = [
    [1e9, "GHz"],
    [1e6, "MHz"],
    [1e3, "kHz"],
    [1, "Hz"],
  ];
  for (const [scale, unit] of units) {
    if (value >= scale) {
      const amount = value / scale;
      const text =
        amount >= 10
          ? amount.toFixed(0)
          : String(Number(amount.toPrecision(3)));
      return `${text} ${unit}`;
    }
  }
  return `${value.toPrecision(3)} Hz`;
}

/** 2 %–98 % quantile band with 15 % breathing room. */
export function smartRange(curves: readonly Float64Array[]): [number, number] {
  const values: number[] = [];
  for (const curve of curves) {
    for (let index = 0; index < curve.length; index += 1) {
      const value = curve[index]!;
      if (Number.isFinite(value)) values.push(value);
    }
  }
  if (values.length === 0) return [-1, 1];
  values.sort((left, right) => left - right);
  const low = values[Math.floor(values.length * 0.02)]!;
  const high = values[Math.min(values.length - 1, Math.floor(values.length * 0.98))]!;
  if (!Number.isFinite(low) || !Number.isFinite(high)) return [-1, 1];
  if (high - low < 1e-12) {
    const center = (high + low) / 2 || 0;
    return [center - 1, center + 1];
  }
  const pad = (high - low) * 0.15;
  return [low - pad, high + pad];
}

export function paddedRange(
  values: readonly number[],
  fallback: [number, number],
): [number, number] {
  let low = Number.POSITIVE_INFINITY;
  let high = Number.NEGATIVE_INFINITY;
  for (const value of values) {
    if (!Number.isFinite(value)) continue;
    if (value < low) low = value;
    if (value > high) high = value;
  }
  if (!Number.isFinite(low) || !Number.isFinite(high)) return fallback;
  if (high - low < 1e-9) {
    const pad = Math.max(1, Math.abs(high) * 0.1);
    return [low - pad, high + pad];
  }
  const pad = (high - low) * 0.08;
  return [low - pad, high + pad];
}

export function prepareCanvas(
  canvas: HTMLCanvasElement,
  width: number,
  height: number,
  colors: Palette,
): CanvasRenderingContext2D | null {
  const ratio = Math.max(1, Math.min(3, window.devicePixelRatio || 1));
  const pixelWidth = Math.round(width * ratio);
  const pixelHeight = Math.round(height * ratio);
  if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
  if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
  canvas.style.width = `${width}px`;
  canvas.style.height = `${height}px`;
  const context = canvas.getContext("2d");
  if (context === null) return null;
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  context.clearRect(0, 0, width, height);
  context.fillStyle = colors.background;
  context.fillRect(0, 0, width, height);
  context.lineWidth = 1;
  context.textBaseline = "middle";
  return context;
}

export function drawGrid(
  context: CanvasRenderingContext2D,
  area: CanvasArea,
  xTicks: readonly { value: number; label?: string }[],
  yTicks: readonly { value: number; label: string }[],
  xScale: (value: number) => number,
  yScale: (value: number) => number,
  colors: Palette,
): void {
  context.save();
  context.beginPath();
  context.strokeStyle = colors.grid;
  for (const tick of xTicks) {
    const x = xScale(tick.value);
    if (x < area.left - 0.5 || x > area.left + area.width + 0.5) continue;
    context.moveTo(Math.round(x) + 0.5, area.top);
    context.lineTo(Math.round(x) + 0.5, area.top + area.height);
  }
  for (const tick of yTicks) {
    const y = yScale(tick.value);
    if (y < area.top - 0.5 || y > area.top + area.height + 0.5) continue;
    context.moveTo(area.left, Math.round(y) + 0.5);
    context.lineTo(area.left + area.width, Math.round(y) + 0.5);
  }
  context.stroke();

  context.fillStyle = colors.text;
  context.font = TICK_FONT;
  context.textAlign = "right";
  for (const tick of yTicks) {
    const y = yScale(tick.value);
    if (y < area.top - 0.5 || y > area.top + area.height + 0.5) continue;
    context.fillText(tick.label, area.left - 8, y);
  }
  context.textAlign = "center";
  for (const tick of xTicks) {
    const x = xScale(tick.value);
    if (x < area.left - 0.5 || x > area.left + area.width + 0.5) continue;
    context.fillText(tick.label ?? formatTick(tick.value), x, area.top + area.height + 14);
  }
  context.restore();
}

export function drawPolyline(
  context: CanvasRenderingContext2D,
  xs: Float64Array,
  ys: Float64Array,
  xScale: (value: number) => number,
  yScale: (value: number) => number,
  area: CanvasArea,
  color: string,
): void {
  context.save();
  context.beginPath();
  context.rect(area.left, area.top, area.width, area.height);
  context.clip();
  context.strokeStyle = color;
  context.lineWidth = 2;
  context.lineJoin = "round";
  context.lineCap = "round";
  context.beginPath();
  let open = false;
  let lastY = 0;
  const jumpLimit = area.height * 1.6;
  for (let index = 0; index < xs.length; index += 1) {
    const x = xs[index]!;
    const y = ys[index]!;
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      open = false;
      continue;
    }
    const px = xScale(x);
    const py = yScale(y);
    if (!Number.isFinite(px) || !Number.isFinite(py)) {
      open = false;
      continue;
    }
    if (open) {
      // Break vertical asymptotes (tan, 1/x) instead of connecting branches.
      const cross =
        (lastY > area.top + area.height && py < area.top) ||
        (lastY < area.top && py > area.top + area.height);
      if (Math.abs(py - lastY) > jumpLimit || cross) open = false;
    }
    if (!open) {
      context.moveTo(px, py);
      open = true;
    } else {
      context.lineTo(px, py);
    }
    lastY = py;
  }
  context.stroke();
  context.restore();
}

export function drawCrosshair(
  context: CanvasRenderingContext2D,
  area: CanvasArea,
  x: number,
  y: number | null,
  colors: Palette,
): void {
  context.save();
  context.strokeStyle = colors.axis;
  context.globalAlpha = 0.8;
  context.setLineDash([3, 3]);
  context.beginPath();
  context.moveTo(Math.round(x) + 0.5, area.top);
  context.lineTo(Math.round(x) + 0.5, area.top + area.height);
  if (y !== null) {
    context.moveTo(area.left, Math.round(y) + 0.5);
    context.lineTo(area.left + area.width, Math.round(y) + 0.5);
  }
  context.stroke();
  context.restore();
}

export function drawTooltip(
  context: CanvasRenderingContext2D,
  area: CanvasArea,
  anchorX: number,
  anchorY: number,
  lines: readonly string[],
  colors: Palette,
): void {
  if (lines.length === 0) return;
  context.save();
  context.font = TICK_FONT;
  let width = 0;
  for (const line of lines) width = Math.max(width, context.measureText(line).width);
  const boxWidth = Math.ceil(width) + 18;
  const boxHeight = lines.length * 17 + 10;
  let left = anchorX + 14;
  if (left + boxWidth > area.left + area.width) left = anchorX - boxWidth - 14;
  left = clamp(left, area.left + 2, area.left + area.width - boxWidth - 2);
  let top = anchorY - boxHeight / 2;
  top = clamp(top, area.top + 2, area.top + area.height - boxHeight - 2);

  context.fillStyle = colors.background;
  context.strokeStyle = colors.border;
  context.lineWidth = 1;
  context.beginPath();
  context.roundRect(left + 0.5, top + 0.5, boxWidth, boxHeight, 6);
  context.fill();
  context.stroke();

  context.fillStyle = colors.text;
  context.textAlign = "left";
  lines.forEach((line, index) => {
    context.fillText(line, left + 9, top + 14 + index * 17);
  });
  context.restore();
}

export { PLOT_COLORS };
