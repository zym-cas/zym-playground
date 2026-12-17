/**
 * Zym Playground — the live side-by-side sheet.
 *
 * Three fixed bands: a 46px workbench bar, one scrolling sheet with the editor
 * on the left (56%) and results on the right (44%), and a 38px math shortcut
 * strip. The document is the single source of truth: every change is debounced
 * by 100ms, evaluated block by block in the Worker from a clean environment,
 * and persisted to localStorage.
 */

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import HelperDrawer from "./HelperDrawer";
import OperatorBar from "./OperatorBar";
import Sheet, { type SheetHandle } from "./Sheet";
import TopBar from "./TopBar";
import { createEngineClient } from "../engine/workerClient";
import { SHEET_EXAMPLES, STARTER_SHEET } from "../examples.ts";
import { exampleSource, starterSheet } from "../i18n/content";
import { t as translate } from "../i18n";
import { useI18n } from "../i18n/I18nProvider";
import { splitDocument } from "../lang/docBlocks";
import { COURSE_TAGS, REGISTRY } from "../lang/registry";
import { buildInsertTemplate } from "../editor/completionSource";
import { decodeShareHash } from "../utils/share";
import type {
  EngineClient,
  EngineClientStatus,
  EvalDocumentResult,
  SamplePlotOptions,
} from "../engine/clientTypes";
import type { PlotSamplePayload } from "../lang/types";
import type { ReplMode } from "../lang/ast";
import type { Diagnostic } from "../lang/span";
import type { RegistryEntry } from "../lang/registry";
import type { CourseSection, DrawerTab, VarsSnapshot } from "../types";
import type { DocBlockResult } from "../engine/documentEval";

export interface PlaygroundViewProps {
  theme: "light" | "dark";
  onThemeChange(theme: "light" | "dark"): void;
  onGoHome(): void;
  initialExampleId?: string | null;
  onConsumeInitialExample?(): void;
}

const DOC_KEY = "zym-sheet-doc";
const MODE_KEY = "zym-sheet-mode";
const DEBOUNCE_MS = 100;

const EMPTY_VARS: VarsSnapshot = { revision: 0, mode: "math", entries: [], historyDepth: 0 };

function readDoc(): string {
  try {
    const stored = window.localStorage.getItem(DOC_KEY);
    if (stored !== null) return stored;
  } catch {
    // Ignore unavailable storage.
  }
  return starterSheet(STARTER_SHEET);
}

function readMode(): ReplMode {
  try {
    return window.localStorage.getItem(MODE_KEY) === "circuit" ? "circuit" : "math";
  } catch {
    return "math";
  }
}

function asDiagnostic(error: unknown): Diagnostic {
  if (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    "span" in error &&
    "message" in error
  ) {
    return error as Diagnostic;
  }
  return {
    phase: "engine",
    severity: "error",
    code: "E503",
    span: { start: 0, end: 0 },
    message:
      error instanceof Error && error.message
        ? error.message
        : translate("app.engineUnavailable"),
  };
}

/** Insert template for a registry entry (commands keep their space form). */
function templateForEntry(entry: RegistryEntry, mode: ReplMode): string {
  switch (entry.name) {
    case "reset":
    case "clear":
    case "vars":
      return entry.name;
    case "mode":
      return `mode ${mode === "circuit" ? "math" : "circuit"}`;
    case "help":
      return "help ";
    case "del":
      return "del x";
    case "assume":
      return "assume x > 0";
    case "unassume":
      return "unassume x";
    default:
      return buildInsertTemplate(entry).insertText;
  }
}

interface LineShift {
  readonly afterLine: number;
  readonly delta: number;
  readonly dropFrom: number;
  readonly dropTo: number;
}

/**
 * Line-level diff between two document strings. Used to keep already rendered
 * result rows on their logical lines while the debounced Worker evaluation for
 * the new text is still in flight.
 */
function computeLineShift(previous: string, next: string): LineShift | null {
  if (previous === next) return null;
  const before = previous.split("\n");
  const after = next.split("\n");

  let prefix = 0;
  while (prefix < before.length && prefix < after.length && before[prefix] === after[prefix]) {
    prefix += 1;
  }

  let oldEnd = before.length - 1;
  let newEnd = after.length - 1;
  while (oldEnd >= prefix && newEnd >= prefix && before[oldEnd] === after[newEnd]) {
    oldEnd -= 1;
    newEnd -= 1;
  }

  const oldCount = oldEnd - prefix + 1;
  const newCount = newEnd - prefix + 1;
  const delta = newCount - oldCount;
  if (delta === 0) return null;

  if (delta > 0) {
    return { afterLine: prefix, delta, dropFrom: 0, dropTo: -1 };
  }
  return {
    afterLine: prefix + oldCount,
    delta,
    dropFrom: prefix + 1,
    dropTo: prefix + oldCount,
  };
}

function applyLineShift(
  blocks: readonly DocBlockResult[],
  shift: LineShift,
): readonly DocBlockResult[] {
  const next: DocBlockResult[] = [];
  for (const block of blocks) {
    if (block.startLine >= shift.dropFrom && block.startLine <= shift.dropTo) continue;
    if (block.startLine > shift.afterLine) {
      next.push({
        ...block,
        startLine: block.startLine + shift.delta,
        endLine: block.endLine + shift.delta,
      });
    } else {
      next.push(block);
    }
  }
  return next;
}

export function PlaygroundView({
  theme,
  onThemeChange,
  onGoHome,
  initialExampleId,
  onConsumeInitialExample,
}: PlaygroundViewProps) {
  const { t, locale } = useI18n();
  const [doc, setDoc] = useState<string>(readDoc);
  const [mode, setMode] = useState<ReplMode>(readMode);
  const [status, setStatus] = useState<EngineClientStatus>(() => ({
    lifecycle: "booting",
    busy: false,
    mode: readMode(),
    info: null,
    error: null,
    replay: null,
  }));
  const [result, setResult] = useState<EvalDocumentResult | null>(null);
  const [blocks, setBlocks] = useState<readonly DocBlockResult[]>([]);
  const previousDocRef = useRef(doc);
  const [evalError, setEvalError] = useState<Diagnostic | null>(null);
  const [activeLine, setActiveLine] = useState(1);
  const [composing, setComposing] = useState(false);
  const [drawer, setDrawer] = useState<DrawerTab | null>(null);

  const clientRef = useRef<EngineClient | null>(null);
  const sheetRef = useRef<SheetHandle | null>(null);
  const revisionRef = useRef(0);

  // ── engine lifecycle ─────────────────────────────────────────────────────
  useEffect(() => {
    let disposed = false;
    let unsubscribe: (() => void) | null = null;
    let engine: EngineClient;

    try {
      engine = createEngineClient();
    } catch (error) {
      setStatus((previous) => ({
        ...previous,
        lifecycle: "error",
        error: asDiagnostic(error),
      }));
      return;
    }

    clientRef.current = engine;
    engine.setLocale(locale);
    unsubscribe = engine.subscribe((next) => {
      if (!disposed) setStatus(next);
    });
    engine.start().catch((error: unknown) => {
      if (disposed) return;
      setStatus((previous) => ({
        ...previous,
        lifecycle: "error",
        error: asDiagnostic(error),
      }));
    });

    return () => {
      disposed = true;
      unsubscribe?.();
      if (clientRef.current === engine) clientRef.current = null;
      engine.dispose();
    };
  }, []);

  // ── language → Worker ────────────────────────────────────────────────────
  useEffect(() => {
    clientRef.current?.setLocale(locale);
  }, [locale]);

  // ── persistence ──────────────────────────────────────────────────────────
  useEffect(() => {
    try {
      window.localStorage.setItem(DOC_KEY, doc);
    } catch {
      // Ignore quota / private mode.
    }
  }, [doc]);

  useEffect(() => {
    try {
      window.localStorage.setItem(MODE_KEY, mode);
    } catch {
      // Ignore.
    }
  }, [mode]);

  // ── share link (#s=...) ──────────────────────────────────────────────────
  useEffect(() => {
    let cancelled = false;

    const loadFromHash = (hash: string) => {
      if (!hash.startsWith("#s=")) return;
      decodeShareHash(hash)
        .then((payload) => {
          if (cancelled || payload === null) return;
          setMode(payload.mode);
          setDoc(payload.text);
          setResult(null);
          setBlocks([]);
          setEvalError(null);
          setActiveLine(1);
        })
        .catch(() => {
          // decodeShareHash handles malformed hashes safely.
        });
    };

    loadFromHash(window.location.hash);
    const onHashChange = () => loadFromHash(window.location.hash);
    window.addEventListener("hashchange", onHashChange);
    return () => {
      cancelled = true;
      window.removeEventListener("hashchange", onHashChange);
    };
  }, []);

  // ── initial example requested from Homepage ──────────────────────────────
  useEffect(() => {
    if (!initialExampleId) return;
    if (window.location.hash.startsWith("#s=")) {
      onConsumeInitialExample?.();
      return;
    }
    const example = SHEET_EXAMPLES.find((item) => item.id === initialExampleId);
    if (example !== undefined) {
      const source = exampleSource(example);
      if (source !== doc || example.mode !== mode) {
        setMode(example.mode);
        setResult(null);
        setBlocks([]);
        setEvalError(null);
        setDoc(source);
        setActiveLine(1);
      }
    }
    onConsumeInitialExample?.();
  }, [initialExampleId, onConsumeInitialExample]);

  // ── document evaluation (100ms debounce) ─────────────────────────────────
  useEffect(() => {
    if (status.lifecycle !== "ready") return;
    if (composing) {
      revisionRef.current += 1;
      return;
    }
    const engine = clientRef.current;
    if (engine === null) return;

    const revision = revisionRef.current + 1;
    revisionRef.current = revision;
    let cancelled = false;

    const timer = window.setTimeout(() => {
      engine
        .evalDocument(doc, mode)
        .then((next) => {
          if (cancelled || revision !== revisionRef.current) return;
          setResult(next);
          setEvalError(null);
        })
        .catch((error: unknown) => {
          if (cancelled || revision !== revisionRef.current) return;
          setEvalError(asDiagnostic(error));
        });
    }, DEBOUNCE_MS);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [doc, mode, status.lifecycle, composing, locale]);

  // ── keyboard: Ctrl/⌘+K opens the syntax drawer ───────────────────────────
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setDrawer((previous) => (previous === "courses" ? null : "courses"));
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(() => {
    if (result === null) return;
    setBlocks(result.blocks);
  }, [result]);

  useLayoutEffect(() => {
    const previous = previousDocRef.current;
    if (previous === doc) return;
    previousDocRef.current = doc;
    const shift = computeLineShift(previous, doc);
    if (shift === null) return;
    setBlocks((current) => applyLineShift(current, shift));
  }, [doc]);

  // ── derived data ─────────────────────────────────────────────────────────
  const rows: readonly DocBlockResult[] = blocks;
  const diagnostics = useMemo(
    () => rows.flatMap((row) => row.diagnostics),
    [rows],
  );
  const vars = result?.vars ?? EMPTY_VARS;

  const boundNames = useMemo(
    () => vars.entries.filter((entry) => entry.bound).map((entry) => entry.name),
    [vars],
  );
  const definedFunctions = useMemo(
    () => vars.entries.filter((entry) => entry.isFunction === true).map((entry) => entry.name),
    [vars],
  );

  const sections = useMemo<readonly CourseSection[]>(
    () =>
      COURSE_TAGS.map((tag) => ({
        ...tag,
        entries: REGISTRY.filter((entry) => entry.courses.includes(tag.id)).sort(
          (a, b) => b.popularity - a.popularity || a.name.localeCompare(b.name),
        ),
      })),
    [],
  );

  useEffect(() => {
    const lines = Math.max(1, splitDocument(doc).length);
    if (activeLine > lines) setActiveLine(lines);
  }, [doc, activeLine]);

  // ── actions ──────────────────────────────────────────────────────────────
  const handleClear = useCallback(() => {
    setDoc("");
    setResult(null);
    setBlocks([]);
    setEvalError(null);
    setActiveLine(1);
    window.setTimeout(() => sheetRef.current?.focus(), 0);
  }, []);

  const handlePickExample = useCallback(
    (id: string) => {
      const example = SHEET_EXAMPLES.find((item) => item.id === id);
      if (example === undefined) return;
      const source = exampleSource(example);
      if (source !== doc || example.mode !== mode) {
        setMode(example.mode);
        setResult(null);
        setBlocks([]);
        setDoc(source);
        setActiveLine(1);
      }
      window.setTimeout(() => sheetRef.current?.focus(), 0);
    },
    [doc, mode],
  );

  const handleInsert = useCallback((template: string) => {
    sheetRef.current?.insertSnippet(template);
  }, []);

  const handleSamplePlot = useCallback(
    (plotId: string, options: SamplePlotOptions): Promise<PlotSamplePayload> => {
      const engine = clientRef.current;
      if (engine === null) {
        return Promise.reject(new Error(translate("app.engineUnavailable")));
      }
      return engine.samplePlot(plotId, options);
    },
    [],
  );

  const toggleDrawer = useCallback((tab: DrawerTab | null) => {
    setDrawer((previous) => (tab === null ? null : previous === tab ? null : tab));
  }, []);

  const handleInsertEntry = useCallback(
    (entry: RegistryEntry) => {
      sheetRef.current?.insertSnippet(templateForEntry(entry, mode));
      setDrawer(null);
    },
    [mode],
  );

  const engineError = evalError ?? (status.lifecycle === "error" ? status.error : null);
  const autoFocus =
    typeof window !== "undefined" && (window.matchMedia?.("(pointer: fine)").matches ?? true);

  return (
    <div className={`zym-app${theme === "dark" ? " is-dark" : ""}`} data-mode={mode}>
      <TopBar
        mode={mode}
        onModeChange={setMode}
        theme={theme}
        onThemeChange={onThemeChange}
        onGoHome={onGoHome}
        engineReady={status.lifecycle === "ready"}
        variableCount={boundNames.length}
        activeDrawer={drawer}
        onToggleDrawer={toggleDrawer}
        onPickExample={handlePickExample}
        onClear={handleClear}
        docText={doc}
      />

      {engineError !== null ? (
        <div
          role="alert"
          className="border-b border-line bg-danger-soft px-4 py-1.5 text-[12.5px] leading-relaxed text-danger"
        >
          {engineError.message}
          {status.lifecycle === "recovering" ? t("app.recovering") : null}
        </div>
      ) : null}

      <div className="zym-scroll">
        <main className="zym-sheet" aria-label={t("app.sheetAria")}>
          <h1 className="sr-only">{t("app.sheetHeading")}</h1>
          <Sheet
            ref={sheetRef}
            source={doc}
            onChange={setDoc}
            mode={mode}
            results={rows}
            diagnostics={diagnostics}
            variables={boundNames}
            definedFunctions={definedFunctions}
            activeLine={activeLine}
            onActiveLineChange={setActiveLine}
            composing={composing}
            onComposingChange={setComposing}
            samplePlot={handleSamplePlot}
            autoFocus={autoFocus}
          />
        </main>
      </div>

      <OperatorBar
        mode={mode}
        elapsedMs={result?.elapsedMs ?? null}
        onInsert={handleInsert}
        onOpenReference={() => toggleDrawer("courses")}
      />

      <HelperDrawer
        open={drawer !== null}
        activeTab={drawer ?? "courses"}
        onTabChange={setDrawer}
        onClose={() => setDrawer(null)}
        sections={sections}
        vars={vars}
        onInsertEntry={handleInsertEntry}
      />
    </div>
  );
}

export default PlaygroundView;
