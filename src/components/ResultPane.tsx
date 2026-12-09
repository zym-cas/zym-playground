/**
 * Right half of the sheet: result rows absolutely positioned at the vertical
 * coordinate of their source line.
 *
 * Zero button noise by default: clicking a formula copies its LaTeX and shows a
 * light "✓ 已复制" bubble; two minimal icons fade in at the right edge on hover
 * (copy LaTeX, insert `_n`). A broken line only paints its own compact red
 * strip — earlier results stay untouched.
 */

import { Copy, TextCursorInput } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import type { DocBlockResult } from "../engine/documentEval.ts";
import type { SamplePlotOptions } from "../engine/clientTypes.ts";
import { useI18n } from "../i18n/I18nProvider";
import type { PlotSamplePayload } from "../lang/types.ts";
import PlotCard from "./plot/PlotCard.tsx";
import { renderLatexHtml } from "./ui";

export interface RowGeometry {
  readonly startLine: number;
  readonly top: number;
  readonly leftHeight: number;
}

export interface ResultPaneProps {
  rows: readonly DocBlockResult[];
  geometry: readonly RowGeometry[];
  activeLine: number;
  /** False until the first geometry pass; keeps rows from flashing at top 0. */
  ready: boolean;
  onRegisterContent(startLine: number, element: HTMLElement | null): void;
  onInsertStep(stepIndex: number): void;
  samplePlot(plotId: string, options: SamplePlotOptions): Promise<PlotSamplePayload>;
}

type CopyState = "idle" | "ok";

/** Async clipboard first, then the legacy textarea fallback (file://, old IEs). */
async function writeClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fall through to execCommand
  }
  try {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.top = "-1000px";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(area);
    return ok;
  } catch {
    return false;
  }
}

function ResultRow({
  row,
  geometry,
  active,
  visible,
  onRegisterContent,
  onInsertStep,
  samplePlot,
}: {
  row: DocBlockResult;
  geometry: RowGeometry | undefined;
  active: boolean;
  visible: boolean;
  onRegisterContent(startLine: number, element: HTMLElement | null): void;
  onInsertStep(stepIndex: number): void;
  samplePlot(plotId: string, options: SamplePlotOptions): Promise<PlotSamplePayload>;
}) {
  const { t } = useI18n();
  const [copyState, setCopyState] = useState<CopyState>("idle");
  const timer = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    },
    [],
  );

  const html = useMemo(
    () => (row.status === "value" && row.latex !== null ? renderLatexHtml(row.latex, true) : ""),
    [row.status, row.latex],
  );
  const mathRef = useRef<HTMLDivElement | null>(null);
  // Rows are not rendered until the first geometry pass; the layout effect
  // must also run on that transition, not only when the LaTeX changes.
  const renderable = geometry !== undefined;

  /**
   * KaTeX display math draws the fraction numerator slightly above its own
   * layout box and the denominator slightly below it. With `overflow-y: hidden`
   * (needed for horizontal scrolling) those few pixels were clipped, which cut
   * the top of numerators like 20/3. Measure the real painted extent and add
   * exactly that much padding, so the box includes the whole formula again.
   */
  useLayoutEffect(() => {
    const element = mathRef.current;
    if (element === null || html === "") return;
    element.style.paddingTop = "0px";
    element.style.paddingBottom = "0px";
    element.style.marginTop = "0px";
    const box = element.getBoundingClientRect();
    let minTop = box.top;
    let maxBottom = box.bottom;
    for (const child of element.querySelectorAll<HTMLElement>(".katex-html, .katex-html *")) {
      const rect = child.getBoundingClientRect();
      // Skip zero-size boxes: KaTeX's vlist positioning wrappers and struts
      // have no painted area, but some sit far above the formula box.
      if (rect.width === 0 || rect.height === 0) continue;
      if (rect.top < minTop) minTop = rect.top;
      if (rect.bottom > maxBottom) maxBottom = rect.bottom;
    }
    const padTop = Math.max(0, Math.ceil(box.top - minTop));
    const padBottom = Math.max(0, Math.ceil(maxBottom - box.bottom));
    // Padding keeps the painted extents inside the clipped scroll box, but
    // padding-top would push the formula down by the same amount and break its
    // baseline alignment with the code line. Cancel that shift with an equal
    // negative margin: the painted content stays at the source line's top.
    if (padTop > 0) {
      element.style.paddingTop = `${padTop + 2}px`;
      element.style.marginTop = `-${padTop + 2}px`;
    } else {
      element.style.paddingTop = "";
      element.style.marginTop = "";
    }
    element.style.paddingBottom = padBottom > 0 ? `${padBottom + 4}px` : "";
  }, [html, renderable]);

  const firstError = useMemo(
    () => row.diagnostics.find((item) => item.severity === "error"),
    [row.diagnostics],
  );

  const copy = async () => {
    if (row.latex === null) return;
    const ok = await writeClipboard(row.latex);
    if (!ok) return;
    setCopyState("ok");
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      setCopyState("idle");
      timer.current = null;
    }, 1300);
  };

  if (geometry === undefined) return null;

  return (
    <div
      className="zym-result-block"
      data-active={active ? "true" : "false"}
      data-status={row.status}
      style={{ top: geometry.top, minHeight: geometry.leftHeight, visibility: visible ? "visible" : "hidden" }}
      aria-label={t("result.lineAria", { line: row.startLine })}
    >
      <div
        className="zym-result-content"
        ref={(element) => onRegisterContent(row.startLine, element)}
      >
        {row.status === "value" && row.plot !== null ? (
          <PlotCard key={row.plot.plotId} plot={row.plot} sample={samplePlot} />
        ) : null}

        {row.status === "value" && row.latex !== null ? (
          html !== "" ? (
            <div
              ref={mathRef}
              className="zym-result-math"
              title={t("result.copyLatexTitle")}
              onClick={() => {
                void copy();
              }}
              // Content comes from engine LaTeX rendered by katex.renderToString({trust:false}).
              dangerouslySetInnerHTML={{ __html: html }}
            />
          ) : (
            <code className="zym-result-fallback">{row.latex}</code>
          )
        ) : null}

        {(row.status === "meta" || row.status === "assumption") && row.note !== null ? (
          <p className="zym-result-note">{row.note}</p>
        ) : null}

        {row.status === "error" ? (
          <p
            className="zym-result-error"
            title={
              firstError === undefined
                ? (row.note ?? t("result.notDone"))
                : firstError.hint === undefined
                  ? firstError.message
                  : t("result.errorTitleWithHint", {
                      message: firstError.message,
                      hint: firstError.hint,
                    })
            }
          >
            {firstError?.message ?? row.note ?? t("result.notDone")}
          </p>
        ) : null}

        {row.lazyNote !== null && row.status === "value" ? (
          <p className="zym-result-lazy">{row.lazyNote}</p>
        ) : null}
      </div>

      {row.status === "value" && row.latex !== null ? (
        <div className="zym-result-actions">
          <button
            type="button"
            title={t("result.copyLatex")}
            aria-label={t("result.copyLineAria", { line: row.startLine })}
            onClick={() => {
              void copy();
            }}
            className="zym-result-action"
          >
            <Copy aria-hidden />
          </button>
          {row.stepIndex !== null ? (
            <button
              type="button"
              title={t("result.insertStepTitle", { step: row.stepIndex })}
              aria-label={t("result.insertStepAria", { step: row.stepIndex })}
              onClick={() => onInsertStep(row.stepIndex!)}
              className="zym-result-action"
            >
              <TextCursorInput aria-hidden />
            </button>
          ) : null}
        </div>
      ) : null}

      {copyState === "ok" ? <span className="zym-copy-toast">{t("result.copied")}</span> : null}
    </div>
  );
}

export function ResultPane({
  rows,
  geometry,
  activeLine,
  ready,
  onRegisterContent,
  onInsertStep,
  samplePlot,
}: ResultPaneProps) {
  const geometryByLine = useMemo(() => {
    const map = new Map<number, RowGeometry>();
    for (const entry of geometry) map.set(entry.startLine, entry);
    return map;
  }, [geometry]);

  return (
    <div className="zym-result-layer">
      {rows.map((row) => (
        <ResultRow
          key={`${row.startLine}-${row.status}`}
          row={row}
          geometry={geometryByLine.get(row.startLine)}
          active={activeLine >= row.startLine && activeLine <= row.endLine}
          visible={ready}
          onRegisterContent={onRegisterContent}
          onInsertStep={onInsertStep}
          samplePlot={samplePlot}
        />
      ))}
    </div>
  );
}

export default ResultPane;
