/**
 * The left half of the live sheet: a full multi-line CodeMirror document.
 *
 * Everything that made the single-line REPL pleasant is kept: the registry-
 * aware syntax highlighting, the IME-style completion panel, the Tab-jumpable
 * parameter fields and the signature strip. What changes is the shape — there
 * is no submit key and no history navigation; editing any line re-evaluates the
 * whole sheet in the Worker.
 */

import {
  defaultKeymap,
  history as historyExtension,
  historyKeymap,
  indentWithTab,
} from "@codemirror/commands";
import { setDiagnostics, type Diagnostic as CmDiagnostic } from "@codemirror/lint";
import { bracketMatching } from "@codemirror/language";
import {
  Annotation,
  Compartment,
  EditorSelection,
  EditorState,
  RangeSetBuilder,
  StateEffect,
  StateField,
  type Extension,
  type TransactionSpec,
} from "@codemirror/state";
import {
  Decoration,
  EditorView,
  ViewPlugin,
  drawSelection,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
  placeholder as placeholderExtension,
  type DecorationSet,
  type ViewUpdate,
} from "@codemirror/view";
import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { REGISTRY_INDEX } from "../lang/registry";
import type { ReplMode } from "../lang/ast";
import type { Diagnostic as ReplDiagnostic } from "../lang/span";
import {
  buildSignatureHint,
  courseTagDefinition,
  createCompletionSource,
  findCallContext,
  getCompletionPrefix,
  type CompletionPrefix,
} from "./completionSource";
import { docLineClassField, sheetSpacerField } from "./alignment";
import { forceCodeMirrorMeasure } from "./measure";
import { mobileResultsField, setMobileRows, type MobileRow } from "./mobileResults";
import type { CompletionCandidate, CompletionQuery, SignatureHint } from "./props";
import SignatureBar from "./SignatureBar";
import type { Ref } from "react";

import "../styles/editor.css";

/** Must match `--zym-row-height` in editor.css. */
const COMPLETION_ROW_HEIGHT = 36;
const COMPLETION_MAX_ROWS = 8;
const COMPLETION_GAP = 6;
const COMPLETION_WIDTH = 430;

const DEFAULT_PLACEHOLDER = "写算式，右边实时出结果…";

/** One source instance is enough: the registry indexes are module-level. */
const COMPLETION_SOURCE = createCompletionSource();

// ─────────────────────────────────────────────────────────────────────────────
// Parameter fields (Tab jumping)
// ─────────────────────────────────────────────────────────────────────────────

interface ParamField {
  from: number;
  to: number;
}

interface ParamSession {
  fields: readonly ParamField[];
  active: number;
}

const setParamSession = StateEffect.define<ParamSession | null>();

const paramSessionField = StateField.define<ParamSession | null>({
  create: () => null,
  update(value, transaction) {
    let next = value;

    if (next !== null && transaction.docChanged) {
      next = {
        active: next.active,
        fields: next.fields.map((field) => ({
          from: transaction.changes.mapPos(field.from, -1),
          to: transaction.changes.mapPos(field.to, 1),
        })),
      };
    }

    for (const effect of transaction.effects) {
      if (effect.is(setParamSession)) next = effect.value;
    }

    if (next !== null && transaction.selection !== undefined) {
      const selection = transaction.newSelection.main;
      const inside = next.fields.some(
        (field) => selection.from >= field.from && selection.to <= field.to,
      );
      if (!inside) next = null;
    }
    return next;
  },
});

/** Instantiates a `${n:default}` snippet template into text + field ranges. */
function instantiateTemplate(
  template: string,
  base: number,
): { text: string; fields: ParamField[] } {
  let text = "";
  const collected: { order: number; field: ParamField }[] = [];
  let index = 0;

  while (index < template.length) {
    if (template[index] === "$" && template[index + 1] === "{") {
      let cursor = index + 2;
      let digits = "";
      while (cursor < template.length && /\d/u.test(template[cursor]!)) {
        digits += template[cursor];
        cursor += 1;
      }

      let fallback = "";
      if (template[cursor] === ":") {
        cursor += 1;
        const start = cursor;
        let depth = 1;
        while (cursor < template.length) {
          const ch = template[cursor];
          if (ch === "{") depth += 1;
          else if (ch === "}") {
            depth -= 1;
            if (depth === 0) break;
          }
          cursor += 1;
        }
        fallback = template.slice(start, cursor);
      }

      if (template[cursor] === "}") {
        const from = base + text.length;
        text += fallback;
        const parsedOrder = digits === "" ? collected.length + 1 : Number(digits);
        collected.push({
          order: parsedOrder === 0 ? Number.MAX_SAFE_INTEGER : parsedOrder,
          field: { from, to: base + text.length },
        });
        index = cursor + 1;
        continue;
      }
    }
    text += template[index];
    index += 1;
  }

  collected.sort((left, right) => left.order - right.order);
  return { text, fields: collected.map((entry) => entry.field) };
}

// ─────────────────────────────────────────────────────────────────────────────
// Registry-aware highlighting
// ─────────────────────────────────────────────────────────────────────────────

const TOKEN_PATTERN =
  /#[^\n]*|"(?:[^"\\\n]|\\.)*"?|'(?:[^'\\\n]|\\.)*'?|`[^`\n]*`?|_(?:\d+)?(?![\p{L}\p{N}_])|\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|[\p{L}_][\p{L}\p{N}_]*|\|\||==|!=|<=|>=|[+\-*/^=<>]|[()\[\]{},;:]/gu;

function buildHighlightExtension(
  mode: ReplMode,
  variables: readonly string[],
  definedFunctions: readonly string[],
): Extension {
  const variableSet = new Set(variables);
  const functionSet = new Set(definedFunctions);

  const buildDecorations = (view: EditorView): DecorationSet => {
    const text = view.state.doc.toString();
    const builder = new RangeSetBuilder<Decoration>();

    for (const match of text.matchAll(TOKEN_PATTERN)) {
      const token = match[0];
      const from = match.index;
      const to = from + token.length;
      let className: string | null = null;

      if (token.startsWith("#")) {
        className = "zym-tok-comment";
      } else if (token.startsWith('"') || token.startsWith("'")) {
        className = "zym-tok-string";
      } else if (token.startsWith("`")) {
        className = "zym-tok-variable";
      } else if (/^_(?:\d+)?$/.test(token)) {
        className = "zym-tok-history";
      } else if (/^\d/u.test(token)) {
        className = "zym-tok-number";
      } else if (token === "||") {
        className = mode === "circuit" ? "zym-tok-parallel" : "zym-tok-operator";
      } else if (/^[\p{L}_]/u.test(token)) {
        const entry = REGISTRY_INDEX.get(token);
        if (entry !== undefined) {
          if (entry.releasedInMode === mode) {
            className = null;
          } else if (entry.namespace === "command") {
            className = "zym-tok-command";
          } else if (entry.namespace === "function") {
            className = "zym-tok-function";
          } else {
            className = "zym-tok-constant";
          }
        } else if (variableSet.has(token)) {
          className = "zym-tok-variable";
        } else if (functionSet.has(token)) {
          className = "zym-tok-function";
        }
      } else {
        className = "zym-tok-operator";
      }

      if (className !== null) {
        builder.add(from, to, Decoration.mark({ class: className }));
      }
    }

    return builder.finish();
  };

  class Highlighter {
    decorations: DecorationSet;

    constructor(view: EditorView) {
      this.decorations = buildDecorations(view);
    }

    update(update: ViewUpdate) {
      if (update.docChanged) this.decorations = buildDecorations(update.view);
    }
  }

  return ViewPlugin.fromClass(Highlighter, {
    decorations: (plugin: Highlighter) => plugin.decorations,
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Diagnostics
// ─────────────────────────────────────────────────────────────────────────────

function toCmDiagnostics(
  diagnostics: readonly ReplDiagnostic[],
  docLength: number,
): CmDiagnostic[] {
  return diagnostics.map((diagnostic) => {
    const from = Math.min(Math.max(0, diagnostic.span.start), docLength);
    const rawTo = Math.min(Math.max(diagnostic.span.end, from), docLength);
    const to = rawTo > from ? rawTo : Math.min(docLength, from + 1);
    const hint = diagnostic.hint === undefined ? "" : `\n提示：${diagnostic.hint}`;
    return {
      from,
      to,
      severity: diagnostic.severity === "error" ? "error" : "warning",
      message: `${diagnostic.code}: ${diagnostic.message}${hint}`,
      source: "zym",
    } satisfies CmDiagnostic;
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Completion panel state
// ─────────────────────────────────────────────────────────────────────────────

interface PanelState {
  open: boolean;
  candidates: readonly CompletionCandidate[];
  index: number;
  key: string;
  left: number;
  top: number;
  width: number;
}

const EMPTY_PANEL: PanelState = {
  open: false,
  candidates: [],
  index: 0,
  key: "",
  left: 0,
  top: 0,
  width: COMPLETION_WIDTH,
};

type AppAnnotationKind = "accept" | "programmatic" | "external";
const appAnnotation = Annotation.define<AppAnnotationKind>();

// ─────────────────────────────────────────────────────────────────────────────
// Public API
// ─────────────────────────────────────────────────────────────────────────────

export interface LiveSheetHandle {
  focus(): void;
  /** Inserts a `${n:default}` snippet at the cursor and focuses the editor. */
  insertSnippet(template: string): void;
  /** Inserts plain text at the cursor. */
  insertText(text: string): void;
  focusParam(index: number): void;
  getView(): EditorView | null;
}

export interface LiveSheetProps {
  value: string;
  onChange(next: string): void;
  mode: ReplMode;
  /** Whole-document diagnostics (offsets already relative to the document). */
  diagnostics: readonly ReplDiagnostic[];
  variables?: readonly string[];
  definedFunctions?: readonly string[];
  /** Rows rendered as block widgets on narrow screens. */
  mobileRows?: readonly MobileRow[];
  activeLine: number;
  onActiveLineChange(line: number): void;
  /** Narrow layout: render a custom line-number gutter measured from the DOM. */
  mobile?: boolean;
  onViewReady?(view: EditorView | null): void;
  autoFocus?: boolean;
  ref?: Ref<LiveSheetHandle>;
}

export function LiveSheet({
  value,
  onChange,
  mode,
  diagnostics,
  variables = [],
  definedFunctions = [],
  mobileRows = [],
  activeLine,
  onActiveLineChange,
  mobile = false,
  onViewReady,
  autoFocus = false,
  ref,
}: LiveSheetProps) {
  const shellRef = useRef<HTMLDivElement | null>(null);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const mountedRef = useRef(true);
  const compartmentsRef = useRef({
    highlight: new Compartment(),
    placeholder: new Compartment(),
  });

  const latestRef = useRef({
    value,
    onChange,
    mode,
    diagnostics,
    variables,
    definedFunctions,
    activeLine,
    onActiveLineChange,
  });
  latestRef.current = {
    value,
    onChange,
    mode,
    diagnostics,
    variables,
    definedFunctions,
    activeLine,
    onActiveLineChange,
  };

  const [panel, setPanel] = useState<PanelState>(EMPTY_PANEL);
  const panelRef = useRef<PanelState>(EMPTY_PANEL);
  const [hint, setHint] = useState<SignatureHint | null>(null);
  const [mobileLineTops, setMobileLineTops] = useState<readonly number[]>([]);
  const mobileLineTopsRef = useRef<readonly number[]>([]);
  const lastHintKeyRef = useRef("");
  const listRef = useRef<HTMLDivElement | null>(null);
  const listboxId = useId();

  const applyPanel = (next: PanelState) => {
    if (!mountedRef.current) return;
    panelRef.current = next;
    setPanel(next);
  };
  const applyPanelRef = useRef(applyPanel);
  applyPanelRef.current = applyPanel;

  const closePanel = useCallback(() => {
    if (!mountedRef.current) return;
    if (!panelRef.current.open) return;
    panelRef.current = EMPTY_PANEL;
    setPanel(EMPTY_PANEL);
  }, []);
  const closePanelRef = useRef(closePanel);
  closePanelRef.current = closePanel;

  const insertRawRef = useRef<(template: string) => void>(() => {});
  const insertTextRef = useRef<(text: string) => void>(() => {});
  const focusParamRef = useRef<(index: number) => void>(() => {});
  const refreshCompletionRef = useRef<(() => void) | null>(null);
  const emitSignatureRef = useRef<(() => void) | null>(null);
  const lastAcceptedRef = useRef<CompletionCandidate | null>(null);

  useImperativeHandle(
    ref,
    () => ({
      focus() {
        const view = viewRef.current;
        if (view === null) return;
        view.focus();
      },
      insertSnippet(template: string) {
        insertRawRef.current(template);
      },
      insertText(text: string) {
        insertTextRef.current(text);
      },
      focusParam(index: number) {
        focusParamRef.current(index);
      },
      getView() {
        return viewRef.current;
      },
    }),
    [],
  );

  const measureMobileLines = useCallback(() => {
    const view = viewRef.current;
    const shell = shellRef.current;
    if (view === null || shell === null) return;
    // Filter out the empty `.cm-line` buffers CodeMirror creates for mobile
    // result block widgets; only real document lines carry `zym-doc-line`.
    const lineElements = view.contentDOM.querySelectorAll<HTMLElement>(
      ".cm-line.zym-doc-line",
    );
    const shellTop = shell.getBoundingClientRect().top;
    const tops: number[] = [];
    for (let index = 0; index < lineElements.length; index += 1) {
      const rect = lineElements[index]!.getBoundingClientRect();
      tops.push(Math.round((rect.top - shellTop) * 100) / 100);
    }
    const previous = mobileLineTopsRef.current;
    if (
      tops.length === previous.length &&
      tops.every((top, index) => Math.abs(top - previous[index]!) <= 0.5)
    ) {
      return;
    }
    mobileLineTopsRef.current = tops;
    setMobileLineTops(tops);
  }, []);

  // ── CodeMirror instance ──────────────────────────────────────────────────
  useEffect(() => {
    const host = hostRef.current;
    if (host === null) return;
    mountedRef.current = true;

    const applyDiagnostics = (view: EditorView) => {
      view.dispatch(
        setDiagnostics(
          view.state,
          toCmDiagnostics(latestRef.current.diagnostics, view.state.doc.length),
        ),
      );
    };

    const emitSignature = (view: EditorView) => {
      if (!mountedRef.current) return;
      if (view.contentDOM.ownerDocument.activeElement !== view.contentDOM) return;
      const state = view.state;
      const nextHint = buildSignatureHint(
        state.doc.toString(),
        state.selection.main.head,
        latestRef.current.mode,
      );
      const key =
        nextHint === null
          ? ""
          : `${nextHint.name}|${nextHint.display}|${nextHint.activeParam}|${nextHint.course ?? ""}`;
      if (key === lastHintKeyRef.current) return;
      lastHintKeyRef.current = key;
      setHint(nextHint);
    };

    const reportActiveLine = (view: EditorView) => {
      const line = view.state.doc.lineAt(view.state.selection.main.head).number;
      if (line !== latestRef.current.activeLine) {
        latestRef.current.onActiveLineChange(line);
      }
    };

    const placePanel = (view: EditorView, count: number): Pick<PanelState, "left" | "top" | "width"> => {
      const shell = shellRef.current;
      const coords = view.coordsAtPos(view.state.selection.main.head);
      if (shell === null || coords === null) {
        return { left: 8, top: 8, width: COMPLETION_WIDTH };
      }
      const rect = shell.getBoundingClientRect();
      const width = Math.min(COMPLETION_WIDTH, Math.max(280, rect.width - 16));
      const left = Math.min(Math.max(6, coords.left - rect.left), Math.max(6, rect.width - width - 8));
      const height = Math.min(Math.max(count, 1), COMPLETION_MAX_ROWS) * COMPLETION_ROW_HEIGHT + 10;
      const below = coords.bottom - rect.top + COMPLETION_GAP;
      const above = coords.top - rect.top - height - COMPLETION_GAP;
      const spaceBelow = window.innerHeight - coords.bottom;
      const top = spaceBelow > height + 12 ? below : Math.max(6, above);
      return { left, top, width };
    };

    const refreshCompletion = (view: EditorView) => {
      if (!mountedRef.current) return;
      if (view.contentDOM.ownerDocument.activeElement !== view.contentDOM) {
        closePanelRef.current();
        return;
      }
      const state = view.state;
      const selection = state.selection.main;
      if (selection.from !== selection.to) {
        closePanelRef.current();
        return;
      }
      const text = state.doc.toString();
      if (getCompletionPrefix(text, selection.head) === null) {
        closePanelRef.current();
        return;
      }
      const query: CompletionQuery = {
        line: text,
        pos: selection.head,
        mode: latestRef.current.mode,
        variables: latestRef.current.variables,
        definedFunctions: latestRef.current.definedFunctions,
        insideCallArgs: findCallContext(text, selection.head) !== null,
      };
      const candidates = COMPLETION_SOURCE(query).slice(0, COMPLETION_MAX_ROWS);
      if (candidates.length === 0) {
        closePanelRef.current();
        return;
      }

      const key = candidates
        .map((candidate) => `${candidate.kind}:${candidate.label}:${candidate.matchedAlias ?? ""}`)
        .join("|");
      const previous = panelRef.current;
      const index =
        previous.open && previous.key === key
          ? Math.min(previous.index, candidates.length - 1)
          : 0;
      const placement = placePanel(view, candidates.length);
      applyPanelRef.current({ open: true, candidates, index, key, ...placement });
    };

    const insertAt = (template: string, asTemplate: boolean) => {
      const view = viewRef.current;
      if (view === null) return;
      const selection = view.state.selection.main;
      closePanelRef.current();
      const { text, fields } = asTemplate
        ? instantiateTemplate(template, selection.from)
        : { text: template, fields: [] as ParamField[] };
      const spec: TransactionSpec = {
        changes: { from: selection.from, to: selection.to, insert: text },
        effects: setParamSession.of(fields.length > 0 ? { fields, active: 0 } : null),
        annotations: appAnnotation.of("programmatic"),
        scrollIntoView: true,
        userEvent: "input",
      };
      if (fields.length > 0) {
        spec.selection = EditorSelection.single(fields[0]!.from, fields[0]!.to);
      } else {
        spec.selection = EditorSelection.cursor(selection.from + text.length);
      }
      view.dispatch(spec);
      view.focus();
    };

    insertRawRef.current = (template: string) => insertAt(template, true);
    insertTextRef.current = (text: string) => insertAt(text, false);

    const focusParam = (index: number) => {
      const view = viewRef.current;
      if (view === null) return;
      const session = view.state.field(paramSessionField);

      if (session !== null) {
        const target = Math.max(0, Math.min(session.fields.length - 1, index));
        const field = session.fields[target]!;
        closePanelRef.current();
        view.dispatch({
          selection: EditorSelection.single(field.from, field.to),
          effects: setParamSession.of({ fields: session.fields, active: target }),
          annotations: appAnnotation.of("programmatic"),
          scrollIntoView: true,
        });
        view.focus();
        return;
      }

      const text = view.state.doc.toString();
      const context = findCallContext(text, view.state.selection.main.head);
      if (context === null) {
        view.focus();
        return;
      }
      closePanelRef.current();
      const target = Math.max(0, index);
      if (target < context.args.length) {
        const span = context.args[target]!;
        view.dispatch({
          selection:
            span.from === span.to
              ? EditorSelection.cursor(span.from)
              : EditorSelection.single(span.from, span.to),
          annotations: appAnnotation.of("programmatic"),
          scrollIntoView: true,
        });
      } else {
        const end = context.close ?? text.length;
        view.dispatch({
          selection: EditorSelection.cursor(end),
          annotations: appAnnotation.of("programmatic"),
          scrollIntoView: true,
        });
      }
      view.focus();
    };
    focusParamRef.current = focusParam;

    const moveCompletion = (direction: -1 | 1): boolean => {
      const current = panelRef.current;
      if (!current.open) return false;
      const nextIndex = Math.max(
        0,
        Math.min(current.candidates.length - 1, current.index + direction),
      );
      if (nextIndex !== current.index) {
        applyPanelRef.current({ ...current, index: nextIndex });
      }
      return true;
    };

    const accept = (candidate: CompletionCandidate): boolean => {
      const view = viewRef.current;
      if (view === null) return false;
      const text = view.state.doc.toString();
      const prefixInfo: CompletionPrefix | null = getCompletionPrefix(
        text,
        view.state.selection.main.head,
      );
      if (prefixInfo === null) {
        closePanelRef.current();
        return false;
      }
      const template = candidate.insertText === "" ? candidate.label : candidate.insertText;
      const { text: inserted, fields } = instantiateTemplate(template, prefixInfo.from);
      closePanelRef.current();
      const spec: TransactionSpec = {
        changes: { from: prefixInfo.from, to: prefixInfo.to, insert: inserted },
        effects: setParamSession.of(fields.length > 0 ? { fields, active: 0 } : null),
        annotations: appAnnotation.of("accept"),
        scrollIntoView: true,
        userEvent: "input.complete",
      };
      if (fields.length > 0) {
        spec.selection = EditorSelection.single(fields[0]!.from, fields[0]!.to);
      }
      view.dispatch(spec);
      lastAcceptedRef.current = fields.length > 0 ? candidate : null;
      view.focus();
      return true;
    };

    const moveToParam = (direction: -1 | 1): boolean => {
      const view = viewRef.current;
      if (view === null || view.composing) return false;
      const session = view.state.field(paramSessionField);
      if (session === null) return false;

      if (direction === 1 && session.active >= session.fields.length - 1) {
        const last = session.fields[session.fields.length - 1]!;
        closePanelRef.current();
        view.dispatch({
          selection: EditorSelection.cursor(last.to),
          effects: setParamSession.of(null),
          annotations: appAnnotation.of("programmatic"),
          scrollIntoView: true,
        });
        lastAcceptedRef.current = null;
        return true;
      }
      const target = Math.max(
        0,
        Math.min(session.fields.length - 1, session.active + direction),
      );
      if (target === session.active) return true;
      const field = session.fields[target]!;
      closePanelRef.current();
      view.dispatch({
        selection: EditorSelection.single(field.from, field.to),
        effects: setParamSession.of({ fields: session.fields, active: target }),
        annotations: appAnnotation.of("programmatic"),
        scrollIntoView: true,
      });
      return true;
    };

    const onEnter = (view: EditorView): boolean => {
      if (view.composing) return false;
      if (panelRef.current.open) {
        const candidate = panelRef.current.candidates[panelRef.current.index];
        if (candidate !== undefined) {
          accept(candidate);
          return true;
        }
      }
      return false;
    };

    const escape = (): boolean => {
      const view = viewRef.current;
      if (view === null || view.composing) return false;
      if (panelRef.current.open) {
        closePanelRef.current();
        return true;
      }
      const session = view.state.field(paramSessionField);
      if (session !== null) {
        view.dispatch({ effects: setParamSession.of(null) });
        lastAcceptedRef.current = null;
        return true;
      }
      return false;
    };

    const updateListener = EditorView.updateListener.of((update) => {
      if (!update.docChanged && !update.selectionSet) return;

      let kind: AppAnnotationKind | undefined;
      for (const transaction of update.transactions) {
        const annotated = transaction.annotation(appAnnotation);
        if (annotated !== undefined) {
          kind = annotated;
          break;
        }
      }

      if (update.docChanged) {
        const text = update.state.doc.toString();
        if (text !== latestRef.current.value) {
          latestRef.current.onChange(text);
        }
      }

      emitSignature(update.view);
      reportActiveLine(update.view);

      if (kind !== undefined) {
        if (kind !== "accept") closePanelRef.current();
        return;
      }
      refreshCompletion(update.view);
    });

    const domHandlers = EditorView.domEventHandlers({
      focus(_event, view) {
        emitSignature(view);
      },
      blur(_event, _view) {
        if (!mountedRef.current) return;
        closePanelRef.current();
        if (lastHintKeyRef.current !== "") {
          lastHintKeyRef.current = "";
          setHint(null);
        }
      },
    });

    const keymapCommands = keymap.of([
      { key: "Enter", run: onEnter },
      {
        key: "ArrowUp",
        run: () => moveCompletion(-1),
      },
      {
        key: "ArrowDown",
        run: () => moveCompletion(1),
      },
      {
        key: "Tab",
        run: (view) => {
          if (view.composing) return false;
          if (panelRef.current.open) {
            const candidate = panelRef.current.candidates[panelRef.current.index];
            if (candidate !== undefined) accept(candidate);
            return true;
          }
          return moveToParam(1);
        },
        shift: (view) => {
          if (view.composing) return false;
          if (panelRef.current.open) {
            moveCompletion(-1);
            return true;
          }
          return moveToParam(-1);
        },
      },
      { key: "Escape", run: () => escape() },
      ...historyKeymap,
      ...defaultKeymap,
      indentWithTab,
    ]);

    const state = EditorState.create({
      doc: latestRef.current.value,
      extensions: [
        historyExtension(),
        drawSelection(),
        lineNumbers(),
        highlightActiveLine(),
        highlightActiveLineGutter(),
        bracketMatching(),
        EditorView.lineWrapping,
        EditorState.tabSize.of(2),
        paramSessionField,
        docLineClassField,
        sheetSpacerField,
        mobileResultsField,
        keymapCommands,
        compartmentsRef.current.highlight.of(
          buildHighlightExtension(
            latestRef.current.mode,
            latestRef.current.variables,
            latestRef.current.definedFunctions,
          ),
        ),
        compartmentsRef.current.placeholder.of(
          placeholderExtension(DEFAULT_PLACEHOLDER),
        ),
        EditorView.contentAttributes.of({
          "aria-label": "Zym 演算本编辑区",
          autocomplete: "off",
          autocapitalize: "off",
          spellcheck: "false",
        }),
        EditorView.editorAttributes.of({ class: "zym-sheet-cm" }),
        domHandlers,
        updateListener,
      ],
    });

    const view = new EditorView({ state, parent: host });
    viewRef.current = view;
    applyDiagnostics(view);
    refreshCompletionRef.current = () => refreshCompletion(view);
    emitSignatureRef.current = () => emitSignature(view);
    onViewReady?.(view);

    if (autoFocus) {
      view.focus();
      view.dispatch({ selection: EditorSelection.cursor(0) });
    }

    return () => {
      mountedRef.current = false;
      view.destroy();
      viewRef.current = null;
      refreshCompletionRef.current = null;
      emitSignatureRef.current = null;
      insertRawRef.current = () => {};
      insertTextRef.current = () => {};
      focusParamRef.current = () => {};
      onViewReady?.(null);
    };
    // The editor is created once; props are read through latestRef.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── controlled value sync (examples / clear) ─────────────────────────────
  useEffect(() => {
    const view = viewRef.current;
    if (view === null) return;
    const current = view.state.doc.toString();
    if (current === value) return;
    // External replacements (example / clear) start from the top; user edits
    // never reach this branch because App echoes the same string back.
    view.dispatch({
      changes: { from: 0, to: current.length, insert: value },
      selection: EditorSelection.cursor(0),
      effects: setParamSession.of(null),
      annotations: appAnnotation.of("external"),
      scrollIntoView: true,
    });
    closePanelRef.current();
  }, [value]);

  // ── mode / variables: rebuild highlighting, signature and completion ─────
  const variablesKey = variables.join("\u0000");
  const definedFunctionsKey = definedFunctions.join("\u0000");

  useEffect(() => {
    const view = viewRef.current;
    if (view === null) return;
    view.dispatch({
      effects: compartmentsRef.current.highlight.reconfigure(
        buildHighlightExtension(mode, variables, definedFunctions),
      ),
    });
    emitSignatureRef.current?.();
    refreshCompletionRef.current?.();
    // variables / definedFunctions are keyed by their joined strings.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, variablesKey, definedFunctionsKey]);

  // ── diagnostics ──────────────────────────────────────────────────────────
  useEffect(() => {
    const view = viewRef.current;
    if (view === null) return;
    view.dispatch(
      setDiagnostics(view.state, toCmDiagnostics(diagnostics, view.state.doc.length)),
    );
  }, [diagnostics]);

  // ── mobile result widgets ────────────────────────────────────────────────
  const mobileRowsRef = useRef(mobileRows);
  mobileRowsRef.current = mobileRows;
  const mobileKey = mobileRows
    .map((row) => `${row.key}:${row.kind}:${row.html ?? ""}:${row.text ?? ""}`)
    .join("\u0001");
  useLayoutEffect(() => {
    const view = viewRef.current;
    if (view === null) return;
    view.dispatch({ effects: setMobileRows.of(mobileRowsRef.current) });
    // Block-widget heights and wrapped lines must be measured before paint so
    // the line-number gutter does not drift on mobile.
    forceCodeMirrorMeasure(view);
    measureMobileLines();
  }, [mobileKey, measureMobileLines]);

  // Keep the highlighted candidate visible in the list.
  useEffect(() => {
    if (!panel.open) return;
    const list = listRef.current;
    if (list === null) return;
    const top = panel.index * COMPLETION_ROW_HEIGHT;
    const bottom = top + COMPLETION_ROW_HEIGHT;
    if (top < list.scrollTop) list.scrollTop = top;
    else if (bottom > list.scrollTop + list.clientHeight) {
      list.scrollTop = bottom - list.clientHeight;
    }
  }, [panel.open, panel.index]);

  // Keep the mobile line-number gutter in sync with wrapping, results and
  // edits. It is measured from the real `.cm-line` boxes, so it can never
  // drift like CodeMirror's height-map gutter.
  useLayoutEffect(() => {
    if (!mobile) {
      if (mobileLineTopsRef.current.length > 0) {
        mobileLineTopsRef.current = [];
        setMobileLineTops([]);
      }
      return;
    }
    measureMobileLines();
  }, [mobile, value, mobileKey, measureMobileLines]);

  useEffect(() => {
    if (!mobile) return;
    const onResize = () => measureMobileLines();
    window.addEventListener("resize", onResize);
    const host = hostRef.current;
    const observer =
      host !== null && typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => measureMobileLines())
        : null;
    if (observer !== null && host !== null) observer.observe(host);

    // KaTeX widget heights and fonts can settle a frame or two after the
    // results are inserted; re-measure so the custom gutter never lags behind.
    const timers = [0, 80, 240].map((delay) =>
      window.setTimeout(() => measureMobileLines(), delay),
    );
    let cancelled = false;
    void document.fonts?.ready.then(() => {
      if (!cancelled) measureMobileLines();
    });

    return () => {
      cancelled = true;
      for (const timer of timers) window.clearTimeout(timer);
      window.removeEventListener("resize", onResize);
      observer?.disconnect();
    };
  }, [mobile, mobileKey, measureMobileLines]);

  const optionId = (index: number) => `${listboxId}-option-${index}`;

  return (
    <div
      ref={shellRef}
      className="zym-sheet-editor"
      data-mode={mode}
      data-active-line={activeLine}
    >
      <div ref={hostRef} />

      {mobile ? (
        <div className="zym-mobile-gutter" aria-hidden="true">
          {mobileLineTops.map((top, index) => (
            <span
              key={index}
              className="zym-mobile-gutter__num"
              data-active={activeLine === index + 1 ? "true" : undefined}
              style={{ top }}
            >
              {index + 1}
            </span>
          ))}
        </div>
      ) : null}

      {panel.open ? (
        <div
          className="zym-completion"
          style={{ left: panel.left, top: panel.top, width: panel.width }}
        >
          <div ref={listRef} className="zym-completion__list" role="listbox" aria-label="候选">
            <div
              className="zym-completion__highlight"
              style={{ transform: `translateY(${panel.index * COMPLETION_ROW_HEIGHT}px)` }}
              aria-hidden="true"
            />
            {panel.candidates.map((candidate, index) => {
              const course = courseTagDefinition(candidate.course);
              return (
                <div
                  key={`${candidate.kind}:${candidate.label}:${candidate.matchedAlias ?? ""}`}
                  id={optionId(index)}
                  role="option"
                  aria-selected={index === panel.index}
                  className={`zym-completion__row${index === panel.index ? " is-active" : ""}`}
                  title={candidate.detail}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => {
                    const view = viewRef.current;
                    if (view === null) return;
                    const text = view.state.doc.toString();
                    const prefixInfo = getCompletionPrefix(
                      text,
                      view.state.selection.main.head,
                    );
                    if (prefixInfo === null) return;
                    const template =
                      candidate.insertText === "" ? candidate.label : candidate.insertText;
                    const { text: inserted, fields } = instantiateTemplate(
                      template,
                      prefixInfo.from,
                    );
                    closePanelRef.current();
                    view.dispatch({
                      changes: { from: prefixInfo.from, to: prefixInfo.to, insert: inserted },
                      selection:
                        fields.length > 0
                          ? EditorSelection.single(fields[0]!.from, fields[0]!.to)
                          : EditorSelection.cursor(prefixInfo.from + inserted.length),
                      effects: setParamSession.of(
                        fields.length > 0 ? { fields, active: 0 } : null,
                      ),
                      annotations: appAnnotation.of("accept"),
                      scrollIntoView: true,
                      userEvent: "input.complete",
                    });
                    view.focus();
                  }}
                >
                  <span className="zym-completion__label">{candidate.label}</span>
                  <span
                    className={course === null ? "zym-course-tag is-empty" : "zym-course-tag"}
                    data-course={course?.id}
                  >
                    {course?.shortLabel ?? ""}
                  </span>
                  <span className="zym-completion__signature">{candidate.signature}</span>
                  <span className="zym-completion__detail">{candidate.detail}</span>
                </div>
              );
            })}
          </div>
        </div>
      ) : null}

      <SignatureBar
        hint={hint}
        onParamClick={(index) => {
          focusParamRef.current(index);
        }}
      />
    </div>
  );
}

export default LiveSheet;
