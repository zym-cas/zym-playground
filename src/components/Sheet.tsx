/**
 * The live side-by-side sheet.
 *
 * Layout: one outer scroll container; inside it a grid with the editor (56%),
 * a 1px divider and the result column (44%). The divider can be dragged; below
 * 768px the result column is hidden and results are rendered as block widgets
 * right under their source block.
 *
 * Alignment: result rows are absolutely positioned at the editor's
 * `lineBlockAt(startLine).top`. When a result is taller than its source block a
 * spacer widget of exactly the missing height is appended after the block, so
 * the following rows never drift.
 */

import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import type { EditorView } from "@codemirror/view";

import type { DocBlockResult } from "../engine/documentEval.ts";
import { setSheetSpacers, type SheetSpacer } from "../editor/alignment";
import { forceCodeMirrorMeasure } from "../editor/measure";
import { LiveSheet, type LiveSheetHandle } from "../editor/LiveSheet";
import type { MobileRow } from "../editor/mobileResults";
import type { ReplMode } from "../lang/ast";
import type { Diagnostic } from "../lang/span";
import { renderLatexHtml } from "./ui";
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
  autoFocus?: boolean;
  ref?: React.Ref<SheetHandle>;
}

const NARROW_QUERY = "(max-width: 767px)";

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

function mobileRowsFrom(results: readonly DocBlockResult[]): MobileRow[] {
  const rows: MobileRow[] = [];
  for (const row of results) {
    if (row.status === "value" && row.latex !== null) {
      rows.push({
        key: `mobile-${row.startLine}`,
        endLine: row.endLine,
        kind: "math",
        html: renderLatexHtml(row.latex, true),
      });
    } else if (row.status === "error") {
      rows.push({
        key: `mobile-${row.startLine}`,
        endLine: row.endLine,
        kind: "error",
        text: row.note ?? "这一行还没有算完",
      });
    } else if ((row.status === "meta" || row.status === "assumption") && row.note !== null) {
      rows.push({
        key: `mobile-${row.startLine}`,
        endLine: row.endLine,
        kind: "note",
        text: row.note,
      });
    }
  }
  return rows;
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
  autoFocus = false,
  ref,
}: SheetProps) {
  const [split, setSplit] = useState(56);
  const [narrow, setNarrow] = useState(
    () => typeof window !== "undefined" && window.matchMedia(NARROW_QUERY).matches,
  );
  const [geometry, setGeometry] = useState<RowGeometry[]>([]);
  const [ready, setReady] = useState(false);

  const bodyRef = useRef<HTMLDivElement | null>(null);
  const rightRef = useRef<HTMLDivElement | null>(null);
  const liveRef = useRef<LiveSheetHandle | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const draggingRef = useRef(false);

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
    const right = rightRef.current;
    if (view === null || right === null) return;

    if (narrowRef.current) {
      if (spacersRef.current.size > 0) {
        spacersRef.current = new Map();
        view.dispatch({ effects: setSheetSpacers.of([]) });
      }
      forceDispatchRef.current = false;
      // Mobile results are block widgets and wrapped lines change height too;
      // measure before returning so the gutter stays aligned.
      forceCodeMirrorMeasure(view);
      return;
    }

    const rows = resultsRef.current;
    if (rows.length === 0) {
      if (forceDispatchRef.current || spacersRef.current.size > 0) {
        spacersRef.current = new Map();
        view.dispatch({ effects: setSheetSpacers.of([]) });
      }
      forceDispatchRef.current = false;
      setGeometry([]);
      forceCodeMirrorMeasure(view);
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
      forceCodeMirrorMeasure(view);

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
    forceCodeMirrorMeasure(view);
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
  useLayoutEffect(() => {
    if (lastSourceRef.current !== source) {
      lastSourceRef.current = source;
      spacersRef.current = new Map();
      // Re-anchor the mapped spacer widgets after an edit.
      forceDispatchRef.current = true;
    }
    syncRef.current();
  }, [source, results, split, mode]);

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

  // Block widgets for the narrow layout still create extra line elements in
  // CodeMirror, so only publish them when the result column is actually
  // hidden. On desktop the document must stay one `.cm-line` per source line
  // for the alignment measurement.
  const mobileRows = useMemo(
    () => (narrow ? mobileRowsFrom(results) : []),
    [results, narrow],
  );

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
          mobileRows={mobileRows}
          mobile={narrow}
          activeLine={activeLine}
          onActiveLineChange={onActiveLineChange}
          onViewReady={(view) => {
            viewRef.current = view;
            scheduleRef.current();
          }}
          autoFocus={autoFocus}
        />
      </div>

      <div
        className="zym-sheet__divider"
        role="separator"
        aria-orientation="vertical"
        aria-label="拖动调整左右比例，双击恢复"
        title="拖动调整左右比例，双击恢复 56 / 44"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onDoubleClick={() => setSplit(56)}
      />

      <div ref={rightRef} className="zym-sheet__right">
        <ResultPane
          rows={results}
          geometry={geometry}
          activeLine={activeLine}
          ready={ready}
          onRegisterContent={registerContent}
          onInsertStep={insertStep}
        />
      </div>
    </div>
  );
}

export default Sheet;
