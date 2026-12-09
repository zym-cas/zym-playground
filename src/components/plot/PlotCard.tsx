/**
 * Unified plot card shell.
 *
 * The shell owns everything that is renderer-independent: parameter sliders,
 * rAF-coalesced `samplePlot` requests, legend, metrics, reset/export tools and
 * the ResizeObserver link to the sheet alignment. The actual drawing is
 * delegated to the pluggable renderer registry.
 */
import { Download, RotateCcw } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import type { SamplePlotOptions } from "../../engine/clientTypes.ts";
import { useI18n } from "../../i18n/I18nProvider";
import type { PlotInfo, PlotParam, PlotSamplePayload } from "../../lang/types.ts";
import { loadPlotly } from "./plotlyLoader.ts";
import { PLOT_COLORS } from "./plotlyTheme.ts";
import { isTier2, rendererFor } from "./rendererRegistry.ts";

function paramValues(params: readonly PlotParam[]): Record<string, number> {
  return Object.fromEntries(params.map((param) => [param.name, param.value]));
}

/** Number input text: compact for ordinary values, scientific for devices. */
function formatParamValue(value: number): string {
  const magnitude = Math.abs(value);
  if (magnitude !== 0 && (magnitude < 1e-3 || magnitude >= 1e6)) {
    return value.toExponential(3);
  }
  return String(Number(value.toPrecision(6)));
}

function useDarkTheme(): boolean {
  const read = () =>
    typeof document !== "undefined" &&
    document.documentElement.dataset.theme === "dark";
  const [dark, setDark] = useState(read);
  useEffect(() => {
    if (typeof MutationObserver === "undefined") return;
    const observer = new MutationObserver(() => setDark(read()));
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });
    return () => observer.disconnect();
  }, []);
  return dark;
}

async function downloadPng(dataUrl: string, plotId: string): Promise<void> {
  const anchor = document.createElement("a");
  anchor.href = dataUrl;
  anchor.download = `zym-${plotId}.png`;
  anchor.click();
}

async function exportCanvasPng(card: HTMLDivElement, plotId: string): Promise<void> {
  const canvases = [...card.querySelectorAll<HTMLCanvasElement>("canvas.zym-plot-canvas")];
  if (canvases.length === 0) return;
  const padding = 16;
  const width = Math.max(...canvases.map((canvas) => canvas.width));
  const height =
    canvases.reduce((total, canvas) => total + canvas.height, 0) +
    padding * 2 +
    (canvases.length - 1) * 10;
  const output = document.createElement("canvas");
  output.width = width + padding * 2;
  output.height = height;
  const context = output.getContext("2d");
  if (context === null) return;
  const dark = document.documentElement.dataset.theme === "dark";
  context.fillStyle = dark ? "#171C24" : "#FFFFFF";
  context.fillRect(0, 0, output.width, output.height);
  let top = padding;
  for (const canvas of canvases) {
    context.drawImage(canvas, padding, top);
    top += canvas.height + 10;
  }
  const blob = await new Promise<Blob | null>((resolve) => output.toBlob(resolve, "image/png"));
  if (blob === null) return;
  const url = URL.createObjectURL(blob);
  await downloadPng(url, plotId);
  window.setTimeout(() => URL.revokeObjectURL(url), 2000);
}

async function exportPlotlyPng(card: HTMLDivElement, plotId: string): Promise<void> {
  const container = card.querySelector<HTMLElement>(".zym-plotly");
  if (container === null) return;
  const plotly = await loadPlotly();
  const dataUrl = await plotly.toImage(container, {
    format: "png",
    width: Math.round(container.clientWidth * 2),
    height: Math.round(container.clientHeight * 2),
    scale: 1,
  });
  await downloadPng(dataUrl, plotId);
}

export interface PlotCardProps {
  readonly plot: PlotInfo;
  readonly sample: (plotId: string, options: SamplePlotOptions) => Promise<PlotSamplePayload>;
}

export function PlotCard({ plot, sample }: PlotCardProps) {
  const { t } = useI18n();
  const cardRef = useRef<HTMLDivElement | null>(null);
  const dark = useDarkTheme();
  const [width, setWidth] = useState(0);
  const [params, setParams] = useState<readonly PlotParam[]>(plot.params);
  const [data, setData] = useState<PlotSamplePayload>(plot.initialData);
  const [sampleMs, setSampleMs] = useState(plot.sampleMs);
  const [domain, setDomain] = useState<readonly [number, number]>(plot.domain);
  const [resetToken, setResetToken] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const paramsRef = useRef(params);
  paramsRef.current = params;
  const domainRef = useRef(domain);
  domainRef.current = domain;

  const frameRef = useRef<number | null>(null);
  const jobRef = useRef<SamplePlotOptions | null>(null);
  const requestSeqRef = useRef(0);
  const appliedSeqRef = useRef(0);
  const flushRef = useRef<() => void>(() => {});
  const scheduleRef = useRef<(options: SamplePlotOptions) => void>(() => {});

  // Measure before the first paint: a Plotly surface created at a guessed
  // width and then resized one frame later can lose its WebGL context on
  // software rasterizers. Tier-2 renderers wait for the real width.
  useLayoutEffect(() => {
    const element = cardRef.current;
    if (element === null) return;
    // Match ResizeObserver's content-box width (exclude the card's 1px
    // borders); a 2px first-pass mismatch would trigger a second Plotly.react
    // while the WebGL context is still initialising.
    const measured = element.clientWidth;
    if (measured > 0) setWidth(measured);
  }, []);

  // ── width (drives Canvas backing store and Plotly layout) ────────────────
  useEffect(() => {
    const element = cardRef.current;
    if (element === null || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry === undefined) return;
      const next = Math.max(240, Math.round(entry.contentRect.width));
      setWidth((previous) => (Math.abs(previous - next) < 1 ? previous : next));
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // ── rAF-coalesced sample requests ────────────────────────────────────────
  const flush = useCallback(() => {
    frameRef.current = null;
    const job = jobRef.current;
    jobRef.current = null;
    if (job === null) return;
    const seq = requestSeqRef.current + 1;
    requestSeqRef.current = seq;
    sample(plot.plotId, job)
      .then((payload) => {
        if (seq < appliedSeqRef.current) return;
        appliedSeqRef.current = seq;
        setData(payload);
        setSampleMs(payload.sampleMs);
        setError(null);
      })
      .catch((cause: unknown) => {
        if (seq < appliedSeqRef.current) return;
        setError(cause instanceof Error ? cause.message : String(cause));
      });
  }, [plot.plotId, sample]);
  flushRef.current = flush;

  const schedule = useCallback((options: SamplePlotOptions) => {
    jobRef.current = options;
    if (frameRef.current !== null) return;
    frameRef.current = window.requestAnimationFrame(() => flushRef.current());
  }, []);
  scheduleRef.current = schedule;

  useEffect(
    () => () => {
      if (frameRef.current !== null) window.cancelAnimationFrame(frameRef.current);
      frameRef.current = null;
      jobRef.current = null;
    },
    [],
  );

  // ── parameter edits ───────────────────────────────────────────────────────
  const updateParam = useCallback((name: string, patch: Partial<PlotParam>) => {
    // Compute outside the state updater: StrictMode invokes updaters twice.
    const next = paramsRef.current.map((param) => {
      if (param.name !== name) return param;
      let candidate = { ...param, ...patch };
      if (patch.scale === "log" && candidate.min <= 0) {
        candidate = {
          ...candidate,
          min: Math.max(
            1e-12,
            Math.min(
              candidate.min > 0 ? candidate.min : candidate.value / 100,
              candidate.max / 10,
            ),
          ),
        };
      }
      if (candidate.min >= candidate.max) {
        candidate = { ...candidate, min: candidate.value / 10, max: candidate.value * 10 };
      }
      return {
        ...candidate,
        value: Math.min(candidate.max, Math.max(candidate.min, candidate.value)),
      };
    });
    paramsRef.current = next;
    setParams(next);
    scheduleRef.current({
      domain: domainRef.current,
      params: paramValues(next),
    });
  }, []);

  // ── view reset ────────────────────────────────────────────────────────────
  const resetView = useCallback(() => {
    setDomain(plot.domain);
    domainRef.current = plot.domain;
    setResetToken((token) => token + 1);
    scheduleRef.current({
      domain: plot.domain,
      params: paramValues(paramsRef.current),
    });
  }, [plot.domain]);

  const onDomain = useCallback((next: readonly [number, number]) => {
    setDomain(next);
    domainRef.current = next;
    scheduleRef.current({
      domain: next,
      params: paramValues(paramsRef.current),
    });
  }, []);

  const Renderer = rendererFor(plot.plotType);

  return (
    <div
      ref={cardRef}
      className="zym-plot-card"
      data-plot-kind={plot.plotType}
      data-plot-id={plot.plotId}
      data-backend={plot.backendLabel}
      data-tier={isTier2(plot.plotType) ? "2" : "1"}
    >
      <div className="zym-plot-card__head">
        <div className="zym-plot-legend">
          {plot.curves.map((curve, index) => (
            <span key={`${curve.label}-${index}`} className="zym-plot-legend__item">
              <span
                className="zym-plot-legend__swatch"
                style={{ background: PLOT_COLORS[curve.colorIdx % PLOT_COLORS.length] }}
              />
              <span className="zym-plot-legend__label" title={curve.latex}>
                {curve.label}
              </span>
            </span>
          ))}
        </div>
        <div className="zym-plot-tools">
          <button
            type="button"
            className="zym-plot-tool"
            title={t("plot.resetView")}
            aria-label={t("plot.resetView")}
            onClick={resetView}
          >
            <RotateCcw aria-hidden />
          </button>
          <button
            type="button"
            className="zym-plot-tool"
            title={t("plot.exportPng")}
            aria-label={t("plot.exportPng")}
            onClick={() => {
              const card = cardRef.current;
              if (card === null) return;
              void (isTier2(plot.plotType)
                ? exportPlotlyPng(card, plot.plotId)
                : exportCanvasPng(card, plot.plotId));
            }}
          >
            <Download aria-hidden />
          </button>
        </div>
      </div>

      {Renderer === null ? (
        <p className="zym-plot-error">{t("plot.unsupportedRenderer")}</p>
      ) : width > 0 ? (
        <Renderer
          plot={plot}
          data={data}
          width={width}
          domain={domain}
          resetToken={resetToken}
          dark={dark}
          onDomain={onDomain}
        />
      ) : null}

      <div className="zym-plot-card__foot">
        <span className="zym-plot-metric">
          {t("plot.metric", { points: data.points, ms: sampleMs.toFixed(2) })} ·{" "}
          {plot.backendLabel}
        </span>
        {error === null ? null : <span className="zym-plot-error">{error}</span>}
      </div>

      {params.length > 0 ? (
        <div className="zym-plot-params">
          {params.map((param) => (
            <ParamRow key={param.name} param={param} onChange={updateParam} />
          ))}
        </div>
      ) : null}
    </div>
  );
}

function ParamRow({
  param,
  onChange,
}: {
  param: PlotParam;
  onChange(name: string, patch: Partial<PlotParam>): void;
}) {
  const { t } = useI18n();
  const logarithmic = param.scale === "log" && param.min > 0 && param.max > 0;
  const sliderMin = logarithmic ? Math.log10(param.min) : param.min;
  const sliderMax = logarithmic ? Math.log10(param.max) : param.max;
  const sliderValue = logarithmic ? Math.log10(Math.max(param.value, param.min)) : param.value;
  const step = logarithmic ? 0.005 : Math.max((param.max - param.min) / 2000, Number.EPSILON);

  return (
    <div className="zym-plot-param">
      <span className="zym-plot-param__name" title={param.name}>
        {param.name}
      </span>
      <input
        className="zym-plot-param__value"
        type="number"
        step="any"
        value={formatParamValue(param.value)}
        aria-label={t("plot.paramValue", { name: param.name })}
        onChange={(event) => {
          const value = Number(event.target.value);
          if (Number.isFinite(value)) onChange(param.name, { value });
        }}
      />
      <input
        className="zym-plot-param__slider"
        type="range"
        min={sliderMin}
        max={sliderMax}
        step={step}
        value={sliderValue}
        aria-label={t("plot.paramSlider", { name: param.name })}
        onChange={(event) => {
          const raw = Number(event.target.value);
          const value = logarithmic ? 10 ** raw : raw;
          onChange(param.name, { value });
        }}
      />
      <input
        className="zym-plot-param__bound"
        type="number"
        step="any"
        value={formatParamValue(param.min)}
        aria-label={t("plot.paramMin", { name: param.name })}
        onChange={(event) => {
          const value = Number(event.target.value);
          if (Number.isFinite(value) && value < param.max) onChange(param.name, { min: value });
        }}
      />
      <span className="zym-plot-param__dash">–</span>
      <input
        className="zym-plot-param__bound"
        type="number"
        step="any"
        value={formatParamValue(param.max)}
        aria-label={t("plot.paramMax", { name: param.name })}
        onChange={(event) => {
          const value = Number(event.target.value);
          if (Number.isFinite(value) && value > param.min) onChange(param.name, { max: value });
        }}
      />
      <button
        type="button"
        className="zym-plot-param__scale"
        title={t("plot.toggleScale")}
        aria-label={t("plot.toggleScale")}
        onClick={() => onChange(param.name, { scale: param.scale === "log" ? "linear" : "log" })}
      >
        {param.scale === "log" ? "log" : "lin"}
      </button>
    </div>
  );
}

export default PlotCard;
