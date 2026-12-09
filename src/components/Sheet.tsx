/**
 * The live side-by-side sheet.
 *
 * Layout: one outer scroll container; inside it a grid with the editor (56%),
 * a 1px divider and the result column (44%). The divider can be dragged.
 *
 * Below 768px the layout stacks: the result pane is hidden and results are
 * rendered in an absolutely positioned layer inside the left column, directly
 * under their source block. The editor reserves that space with line padding.
 * They are deliberately NOT CodeMirror block widgets: block widgets create
 * extra `.cm-line` buffers, which broke wrapping, caret placement and the
 * line-number gutter in the mobile webview.
 *
 * Alignment: result rows are positioned at the source line's top (desktop) or
 * at the block's last line + a small gap (mobile). Line padding of exactly the
 * missing height keeps every following row on the same baseline.
 */

import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import type { EditorView } from "@codemirror/view";

import type { SamplePlotOptions } from "../engine/clientTypes.ts";
import type { DocBlockResult } from "../engine/documentEval.ts";
import { setSheetSpacers, type SheetSpacer } from "../editor/alignment";
import { forceCodeMirrorMeasure } from "../editor/measure";
import { LiveSheet, type LiveSheetHandle } from "../editor/LiveSheet";
import { useI18n } from "../i18n/I18nProvider";
import type { ReplMode } from "../lang/ast";
import type { Diagnostic } from "../lang/span";
import type { PlotSamplePayload } from "../lang/types.ts";
import ResultPane, { type RowGeometry } from "./ResultPane";

export interface SheetHandle {
  insertSnippet(template: string): void;
  insertText(text: string): void;
  focus(): void;
}

export interface SheetProps {
  source: string;
  onChange(next: string): void;
  mode: ReplMode;
  results: readonly DocBlockResult[];
  diagnostics: readonly Diagnostic[];
  variables: readonly string[];
  definedFunctions: readonly string[];
  activeLine: number;
  onActiveLineChange(line: number): void;
  /** IME composition in progress: pause evaluation and forced measures. */
  composing?: boolean;
  onComposingChange?(composing: boolean): void;
  /** Interaction fast channel for compiled plots; never re-evaluates the doc. */
  samplePlot(plotId: string, options: SamplePlotOptions): Promise<PlotSamplePayload>;
  autoFocus?: boolean;
  ref?: React.Ref<SheetHandle>;
}

const NARROW_QUERY = "(max-width: 767px)";
/** Vertical breathing room around a stacked mobile result. */
const MOBILE_RESULT_GAP = 10;

function sameGeometry(left: readonly RowGeometry[], right: readonly RowGeometry[]): boolean {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    const a = left[index]!;
    const b = right[index]!;
    if (
      a.startLine !== b.startLine ||
      Math.round(a.top) !== Math.round(b.top) ||
      Math.round(a.leftHeight) !== Math.round(b.leftHeight)
    ) {
      return false;
    }
  }
  return true;
}

export function Sheet({
  source,
  onChange,
  mode,
  results,
  diagnostics,
  variables,
  definedFunctions,
  activeLine,
  onActiveLineChange,
  composing = false,
  onComposingChange,
  samplePlot,
  autoFocus = false,
  ref,
}: SheetProps) {
  const { t } = useI18n();
  const [split, setSplit] = useState(56);
  const [narrow, setNarrow] = useState(
    () => typeof window !== "undefined" && window.matchMedia(NARROW_QUERY).matches,
  );
  const [geometry, setGeometry] = useState<RowGeometry[]>([]);
  const [ready, setReady] = useState(false);
  const [mobileLineTops, setMobileLineTops] = useState<readonly number[]>([]);

  const bodyRef = useRef<HTMLDivElement | null>(null);
  const rightRef = useRef<HTMLDivElement | null>(null);
  const mobileLayerRef = useRef<HTMLDivElement | null>(null);
  const liveRef = useRef<LiveSheetHandle | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const draggingRef = useRef(false);

  const composingRef = useRef(composing);
  composingRef.current = composing;

  const resultsRef = useRef(results);
  resultsRef.current = results;

  const narrowRef = useRef(narrow);
  narrowRef.current = narrow;

  const spacersRef = useRef(new Map<number, number>());
  /** Forces one full spacer rewrite after an edit, even when heights match. */
  const forceDispatchRef = useRef(true);
  const contentsRef = useRef(new Map<number, HTMLElement>());
  const observerRef = useRef<ResizeObserver | null>(null);
  const frameRef = useRef<number | null>(null);

  const syncRef = useRef<() => void>(() => {});
  const scheduleRef = useRef<() => void>(() => {});

  // ── alignment ────────────────────────────────────────────────────────────

  // setTimeout rather than requestAnimationFrame: timers still run when the
  // tab is backgrounded or the browser pauses animation frames, and alignment
  // must never depend on the page being painted.
  const schedule = useCallback(() => {
    if (frameRef.current !== null) return;
    frameRef.current = window.setTimeout(() => {
      frameRef.current = null;
      syncRef.current();
    }, 16);
  }, []);

  const sync = useCallback(() => {
    const view = viewRef.current;
    if (view === null) return;
    // Do not force a CodeMirror measure while the IME is composing; it can
    // rescroll/reflow the editor under the popup. Measure after composition.
    const force = () => {
      if (!composingRef.current) forceCodeMirrorMeasure(view);
    };

    if (narrowRef.current) {
      const layer = mobileLayerRef.current;
      if (layer === null) return;
      const rows = resultsRef.current;
      const layerRect = layer.getBoundingClientRect();

      const readLines = () => {
        const elements = view.contentDOM.querySelectorAll<HTMLElement>(
          ".cm-line.zym-doc-line",
        );
        const result: { top: number; bottom: number; padBottom: number }[] = [];
        for (const element of elements) {
          const rect = element.getBoundingClientRect();
          const padBottom = Number.parseFloat(getComputedStyle(element).paddingBottom) || 0;
          result.push({
            top: rect.top - layerRect.top,
            bottom: rect.bottom - layerRect.top,
            padBottom,
          });
        }
        return result;
      };

      let lines = readLines();
      const publishLines = (measured: readonly { top: number }[]) => {
        const tops = measured.map((line) => Math.round(line.top * 100) / 100);
        setMobileLineTops((previous) => {
          if (
            previous.length === tops.length &&
            tops.every((top, index) => Math.abs(top - previous[index]!) <= 0.5)
          ) {
            return previous;
          }
          return tops;
        });
      };

      if (rows.length === 0) {
        if (forceDispatchRef.current || spacersRef.current.size > 0) {
          spacersRef.current = new Map();
          view.dispatch({ effects: setSheetSpacers.of([]) });
          force();
          lines = readLines();
        }
        forceDispatchRef.current = false;
        setGeometry([]);
        publishLines(lines);
        return;
      }

      const heights = new Map<number, number>();
      for (const row of rows) {
        const content = contentsRef.current.get(row.startLine);
        heights.set(row.startLine, content ? content.getBoundingClientRect().height : 0);
      }

      const wanted = new Map<number, number>();
      for (const row of rows) {
        const height = heights.get(row.startLine) ?? 0;
        const pad = height > 0 ? Math.ceil(height + MOBILE_RESULT_GAP) : 0;
        if (pad > 0) wanted.set(row.startLine, pad);
      }

      let changed = wanted.size !== spacersRef.current.size;
      if (!changed) {
        for (const [line, height] of wanted) {
          if ((spacersRef.current.get(line) ?? 0) !== height) {
            changed = true;
            break;
          }
        }
      }

      if (changed || forceDispatchRef.current) {
        forceDispatchRef.current = false;
        spacersRef.current = wanted;
        const endByStart = new Map<number, number>();
        for (const row of rows) endByStart.set(row.startLine, row.endLine);
        const specs: SheetSpacer[] = [];
        for (const [startLine, height] of wanted) {
          specs.push({
            endLine: endByStart.get(startLine) ?? startLine,
            height,
            key: String(startLine),
          });
        }
        view.dispatch({ effects: setSheetSpacers.of(specs) });
        force();
        lines = readLines();
      }

      const geometry: RowGeometry[] = rows.map((row) => {
        const endIndex = Math.min(Math.max(1, row.endLine), lines.length);
        const end = lines[endIndex - 1];
        const height = heights.get(row.startLine) ?? 0;
        return {
          startLine: row.startLine,
          // The result sits in the padding below the block's last line.
          top: end ? end.bottom - end.padBottom + MOBILE_RESULT_GAP / 2 : 0,
          leftHeight: height,
        };
      });

      setGeometry((previous) =>
        sameGeometry(previous, geometry) ? previous : geometry,
      );
      setReady(true);
      publishLines(lines);
      force();
      return;
    }

    const right = rightRef.current;
    if (right === null) return;
    const rows = resultsRef.current;
    if (rows.length === 0) {
      if (forceDispatchRef.current || spacersRef.current.size > 0) {
        spacersRef.current = new Map();
        view.dispatch({ effects: setSheetSpacers.of([]) });
      }
      forceDispatchRef.current = false;
      setGeometry([]);
      force();
      return;
    }

    // Measure the source lines and the rendered result content directly from
    // the DOM. This stays correct even when the webview pauses animation
    // frames and CodeMirror's asynchronous measure pass never runs.
    const measure = (): RowGeometry[] => {
      const rightRect = right.getBoundingClientRect();
      // With line padding (not block widgets) there is exactly one `.cm-line`
      // per logical line, including wrapped lines. Index order therefore
      // matches document line numbers and survives every insert / delete.
      const lineElements = view.contentDOM.querySelectorAll<HTMLElement>(".cm-line");
      const lines = new Map<number, { top: number; bottom: number; padBottom: number }>();
      for (let index = 0; index < lineElements.length; index += 1) {
        const element = lineElements[index]!;
        const rect = element.getBoundingClientRect();
        const padBottom = Number.parseFloat(getComputedStyle(element).paddingBottom) || 0;
        lines.set(index + 1, { top: rect.top, bottom: rect.bottom, padBottom });
      }

      const doc = view.state.doc;
      const origin = view.documentTop - rightRect.top;
      const geometry: RowGeometry[] = [];
      for (const row of rows) {
        const firstNumber = Math.min(Math.max(1, row.startLine), doc.lines);
        const lastNumber = Math.min(Math.max(1, row.endLine), doc.lines);
        const first = lines.get(firstNumber);
        const last = lines.get(lastNumber);
        // DOM line boxes are exact and synchronous; fall back to CodeMirror's
        // line map when a line is outside the rendered range.
        const top =
          first !== undefined
            ? first.top - rightRect.top
            : view.lineBlockAt(doc.line(firstNumber).from).top + origin;
        const bottom =
          last !== undefined
            ? last.bottom - last.padBottom - rightRect.top
            : view.lineBlockAt(doc.line(lastNumber).from).bottom + origin;
        geometry.push({
          startLine: row.startLine,
          top,
          // Exclude the alignment padding: this is the natural source height.
          leftHeight: Math.max(0, bottom - top),
        });
      }
      return geometry;
    };

    const initialGeometry = measure();

    const wanted = new Map<number, number>();
    let changed = false;
    for (const row of initialGeometry) {
      const content = contentsRef.current.get(row.startLine);
      const contentHeight = content ? content.getBoundingClientRect().height : 0;
      const extra = Math.max(0, Math.ceil(contentHeight - row.leftHeight));
      if (extra > 0) wanted.set(row.startLine, extra);
      if ((spacersRef.current.get(row.startLine) ?? 0) !== extra) changed = true;
    }
    if (wanted.size !== spacersRef.current.size) changed = true;

    if (changed || forceDispatchRef.current) {
      forceDispatchRef.current = false;
      spacersRef.current = wanted;
      const endByStart = new Map<number, number>();
      for (const row of rows) endByStart.set(row.startLine, row.endLine);
      const spacers: SheetSpacer[] = [];
      for (const [startLine, height] of wanted) {
        spacers.push({
          endLine: endByStart.get(startLine) ?? startLine,
          height,
          key: String(startLine),
        });
      }
      view.dispatch({ effects: setSheetSpacers.of(spacers) });

      // Force the gutter/height map to catch up; dispatching is only legal
      // outside an update, so this runs after `dispatch`.
      force();

      // Re-measure immediately: the line heights changed synchronously, and a
      // second pass in 16 ms would paint one frame at the old row positions.
      const finalGeometry = measure();
      setGeometry((previous) =>
        sameGeometry(previous, finalGeometry) ? previous : finalGeometry,
      );
      setReady(true);
      scheduleRef.current();
      return;
    }

    setGeometry((previous) =>
      sameGeometry(previous, initialGeometry) ? previous : initialGeometry,
    );
    setReady(true);
    force();
  }, []);

  syncRef.current = sync;
  scheduleRef.current = schedule;

  // ── measurement of the right column ──────────────────────────────────────
  useEffect(() => {
    if (typeof ResizeObserver === "undefined") return;
    // ResizeObserver is only a trigger: the actual heights are read from the
    // DOM inside the sync pass, which also works when observers are paused.
    const observer = new ResizeObserver(() => {
      scheduleRef.current();
    });
    observerRef.current = observer;
    for (const element of contentsRef.current.values()) observer.observe(element);
    return () => {
      observer.disconnect();
      observerRef.current = null;
    };
  }, []);

  const registerContent = useCallback((startLine: number, element: HTMLElement | null) => {
    const contents = contentsRef.current;
    const previous = contents.get(startLine);
    if (previous === element) return;
    if (previous !== undefined) {
      observerRef.current?.unobserve(previous);
      contents.delete(startLine);
    }
    if (element !== null) {
      element.dataset.startLine = String(startLine);
      contents.set(startLine, element);
      observerRef.current?.observe(element);
    }
    scheduleRef.current();
  }, []);

  // Recompute before paint whenever the document, results or split ratio
  // change. A 16 ms timer here painted one frame with the previous row
  // geometry, which looked like the result jumping after a line insert.
  const lastSourceRef = useRef(source);
  const lastNarrowRef = useRef(narrow);
  useLayoutEffect(() => {
    if (lastSourceRef.current !== source) {
      lastSourceRef.current = source;
      spacersRef.current = new Map();
      // Re-anchor the mapped spacer widgets after an edit.
      forceDispatchRef.current = true;
    }
    if (lastNarrowRef.current !== narrow) {
      lastNarrowRef.current = narrow;
      spacersRef.current = new Map();
      // Desktop and mobile reserve space differently; replace the whole set.
      forceDispatchRef.current = true;
    }
    syncRef.current();
  }, [source, results, split, mode, narrow, composing]);

  // Late font/KaTeX layout in the stacked mobile results can change the
  // content heights; re-run the mobile sync a couple of times after results.
  useEffect(() => {
    if (!narrow) return;
    const timers = [0, 80, 240].map((delay) =>
      window.setTimeout(() => scheduleRef.current(), delay),
    );
    return () => {
      for (const timer of timers) window.clearTimeout(timer);
    };
  }, [narrow, results]);

  // Window resize: re-measure after CodeMirror reflows.
  useEffect(() => {
    const onResize = () => scheduleRef.current();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  // Narrow-screen fallback. A `resize` listener plus an immediate sync covers
  // viewports that crossed the breakpoint before React attached the listener.
  useEffect(() => {
    const query = window.matchMedia(NARROW_QUERY);
    const update = () => {
      setNarrow(query.matches);
      scheduleRef.current();
    };
    update();
    query.addEventListener("change", update);
    window.addEventListener("resize", update);
    return () => {
      query.removeEventListener("change", update);
      window.removeEventListener("resize", update);
    };
  }, []);

  useEffect(
    () => () => {
      if (frameRef.current !== null) {
        window.clearTimeout(frameRef.current);
        frameRef.current = null;
      }
    },
    [],
  );

  // ── divider drag ─────────────────────────────────────────────────────────
  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    draggingRef.current = true;
    event.currentTarget.setPointerCapture(event.pointerId);
    document.body.classList.add("zym-resizing");
  };

  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    const body = bodyRef.current;
    if (body === null) return;
    const rect = body.getBoundingClientRect();
    if (rect.width === 0) return;
    const percent = ((event.clientX - rect.left) / rect.width) * 100;
    setSplit(Math.min(68, Math.max(40, Math.round(percent))));
  };

  const onPointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    event.currentTarget.releasePointerCapture(event.pointerId);
    document.body.classList.remove("zym-resizing");
  };

  const insertStep = useCallback((stepIndex: number) => {
    liveRef.current?.insertText(`_${stepIndex}`);
  }, []);

  useImperativeHandle(
    ref,
    () => ({
      insertSnippet(template: string) {
        liveRef.current?.insertSnippet(template);
      },
      insertText(text: string) {
        liveRef.current?.insertText(text);
      },
      focus() {
        liveRef.current?.focus();
      },
    }),
    [],
  );

  return (
    <div
      ref={bodyRef}
      className="zym-sheet__body"
      style={{ ["--split" as string]: `${split}%` }}
    >
      <div className="zym-sheet__left">
        <LiveSheet
          ref={(handle) => {
            liveRef.current = handle;
            return () => {
              if (liveRef.current === handle) liveRef.current = null;
            };
          }}
          value={source}
          onChange={onChange}
          mode={mode}
          diagnostics={diagnostics}
          variables={variables}
          definedFunctions={definedFunctions}
          mobile={narrow}
          mobileLineTops={mobileLineTops}
          onComposingChange={onComposingChange}
          activeLine={activeLine}
          onActiveLineChange={onActiveLineChange}
          onViewReady={(view) => {
            viewRef.current = view;
            scheduleRef.current();
          }}
          autoFocus={autoFocus}
        />
        {narrow ? (
          <div ref={mobileLayerRef} className="zym-mobile-results">
            <ResultPane
              rows={results}
              geometry={geometry}
              activeLine={activeLine}
              ready={ready}
              onRegisterContent={registerContent}
              onInsertStep={insertStep}
              samplePlot={samplePlot}
            />
          </div>
        ) : null}
      </div>

      <div
        className="zym-sheet__divider"
        role="separator"
        aria-orientation="vertical"
        aria-label={t("sheet.dividerAria")}
        title={t("sheet.dividerTitle")}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onDoubleClick={() => setSplit(56)}
      />

      <div ref={rightRef} className="zym-sheet__right">
        {narrow ? null : (
          <ResultPane
            rows={results}
            geometry={geometry}
            activeLine={activeLine}
            ready={ready}
            onRegisterContent={registerContent}
            onInsertStep={insertStep}
            samplePlot={samplePlot}
          />
        )}
      </div>
    </div>
  );
}

export default Sheet;
