/**
 * Document-level block evaluation for the live sheet.
 *
 * The worker owns one `ZymEnginePort`; every document pass starts from a clean
 * environment (fresh `ZymContext` + fresh `Evaluator`) and walks the blocks
 * top to bottom. That makes the whole sheet deterministic: editing any line
 * re-evaluates every later block against the new bindings, with no stale state
 * carried over from the previous keystroke.
 *
 * Errors are contained per block: a broken line records its diagnostics and the
 * scan keeps going, so every earlier (and independent later) result survives.
 */

import { t } from "../i18n";
import type { ReplMode } from "../lang/ast.ts";
import { analyze } from "../lang/analyzer.ts";
import { splitDocument } from "../lang/docBlocks.ts";
import { Evaluator } from "../lang/evaluator.ts";
import { formatValue } from "../lang/format.ts";
import { parse } from "../lang/parser.ts";
import type { Diagnostic } from "../lang/span.ts";
import type { MetaOutcome, Outcome, PlotInfo, ZymEnginePort } from "../lang/types.ts";

export type DocBlockStatus = "value" | "meta" | "assumption" | "error" | "empty";

export interface DocBlockResult {
  readonly startLine: number;
  readonly endLine: number;
  readonly status: DocBlockStatus;
  /** Canonical LaTeX for value blocks; null otherwise. */
  readonly latex: string | null;
  /** Plain infix text for value blocks; null otherwise. */
  readonly infix: string | null;
  /** One-line Chinese status for meta / assumption blocks. */
  readonly note: string | null;
  /** Assignment target (`eq1 = …`), if any. */
  readonly assignmentName: string | null;
  /** Present when the engine had to leave a result unevaluated. */
  readonly lazyNote: string | null;
  /** Interactive plot payload when the block produced a `plot` / `bode`. */
  readonly plot: PlotInfo | null;
  /** Running step number used by `_n`, or null when the block produced none. */
  readonly stepIndex: number | null;
  /** Diagnostics with spans mapped into whole-document coordinates. */
  readonly diagnostics: readonly Diagnostic[];
  readonly elapsedMs: number;
}

export interface DocumentEvalReport {
  readonly blocks: readonly DocBlockResult[];
  /** Session that owns the resulting environment / history. */
  readonly session: Evaluator;
  /** Mode after the pass (a `mode` block can change it mid-document). */
  readonly mode: ReplMode;
  readonly elapsedMs: number;
}

function now(): number {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

function diagnosticFrom(error: unknown): Diagnostic {
  if (
    error !== null &&
    typeof error === "object" &&
    "diagnostic" in error &&
    typeof (error as { diagnostic: unknown }).diagnostic === "object"
  ) {
    return (error as { diagnostic: Diagnostic }).diagnostic;
  }
  return {
    phase: "engine",
    severity: "error",
    code: "E503",
    span: { start: 0, end: 0 },
    message: t("document.engineRejected"),
    hint: error instanceof Error ? error.message : String(error),
  };
}

function shiftDiagnostic(item: Diagnostic, offset: number): Diagnostic {
  return {
    ...item,
    span: { start: item.span.start + offset, end: item.span.end + offset },
  };
}

function metaNote(meta: MetaOutcome): string {
  switch (meta.kind) {
    case "reset":
      return t("document.meta.reset");
    case "clear":
      return t("document.meta.clear");
    case "vars":
      return t("document.meta.vars");
    case "del": {
      if (meta.removed.length === 0 && meta.missing.length === 0) {
        return t("document.meta.delNothing");
      }
      const removed =
        meta.removed.length > 0
          ? t("document.meta.delRemoved", { names: meta.removed.join(t("common.listSeparator")) })
          : t("document.meta.delNone");
      const missing =
        meta.missing.length > 0
          ? t("document.meta.delMissing", { names: meta.missing.join(t("common.listSeparator")) })
          : "";
      return `${removed}${missing}`;
    }
    case "mode":
      return t("document.meta.mode", {
        mode:
          meta.mode === "circuit" ? t("evaluator.mode.circuit") : t("evaluator.mode.math"),
      });
    case "help":
      return meta.topic
        ? t("document.meta.helpTopic", { topic: meta.topic })
        : t("document.meta.help");
  }
}

function assumptionNote(source: string, unassume: boolean): string {
  const rest = source
    .trim()
    .replace(/^(?:un)?assume\b/u, "")
    .trim();
  if (rest === "") {
    return unassume ? t("document.assumption.unassume") : t("document.assumption.assume");
  }
  return unassume
    ? t("document.assumption.unassumeNamed", { rest })
    : t("document.assumption.assumeNamed", { rest });
}

function phraseSource(source: string): string {
  const single = source.replace(/\s+/gu, " ").trim();
  return single.length > 54 ? `${single.slice(0, 54)}…` : single;
}

function boundNamesOf(session: Evaluator): string[] {
  return [...session.bindings().keys()];
}

function definedFunctionsOf(session: Evaluator): string[] {
  const names: string[] = [];
  for (const value of session.bindings().values()) {
    if (value.kind === "function" && value.name !== undefined) names.push(value.name);
  }
  return names;
}

type OutcomeFields = Pick<
  DocBlockResult,
  "status" | "latex" | "infix" | "note" | "assignmentName" | "lazyNote" | "plot"
>;

function outcomeResult(
  outcome: Outcome,
  port: ZymEnginePort,
  mode: ReplMode,
  source: string,
): OutcomeFields {
  switch (outcome.status) {
    case "value": {
      if (outcome.value.kind === "plot") {
        return {
          status: "value",
          // A plot renders as a canvas card, not as a KaTeX formula.
          latex: null,
          infix: formatValue(outcome.value, port, mode).infix,
          note: null,
          assignmentName: outcome.assignment?.name ?? null,
          lazyNote: null,
          plot: {
            plotId: outcome.value.plotId,
            plotType: outcome.value.plotType,
            varName: outcome.value.varName,
            ...(outcome.value.varNameY === undefined
              ? {}
              : { varNameY: outcome.value.varNameY }),
            domain: outcome.value.domain,
            ...(outcome.value.domainY === undefined ? {} : { domainY: outcome.value.domainY }),
            curves: outcome.value.curves,
            params: outcome.value.params,
            initialData: outcome.value.initialData,
            backendLabel: outcome.value.backendLabel,
            compileMs: outcome.value.compileMs,
            sampleMs: outcome.value.sampleMs,
          },
        };
      }
      const formatted = formatValue(outcome.value, port, mode);
      return {
        status: "value",
        latex: formatted.latex,
        infix: formatted.infix,
        note: null,
        assignmentName: outcome.assignment?.name ?? null,
        lazyNote: formatted.lazyNote ?? null,
        plot: null,
      };
    }
    case "meta":
      return {
        status: "meta",
        latex: null,
        infix: null,
        note: metaNote(outcome.meta),
        assignmentName: null,
        lazyNote: null,
        plot: null,
      };
    case "assumption": {
      const unassume = /^\s*unassume\b/u.test(source);
      const unsupported = outcome.changes.some((change) => change.unsupported.length > 0);
      const honest = unsupported ? t("document.assumption.partial") : "";
      return {
        status: "assumption",
        latex: null,
        infix: null,
        note: `${assumptionNote(source, unassume)}${honest}`,
        assignmentName: null,
        lazyNote: null,
        plot: null,
      };
    }
    case "empty":
      return {
        status: "empty",
        latex: null,
        infix: null,
        note: null,
        assignmentName: null,
        lazyNote: null,
        plot: null,
      };
  }
}

/**
 * Evaluates every block of `source` from a clean session.
 *
 * The caller owns the port; this function rebuilds it (fresh engine context)
 * and replaces the evaluator, so callers must not rely on prior session state.
 */
export function evaluateDocument(
  port: ZymEnginePort,
  source: string,
  mode: ReplMode,
): DocumentEvalReport {
  const started = now();
  port.setMode(mode);
  port.rebuild();
  const session = new Evaluator(port);

  const blocks = splitDocument(source);
  const results: DocBlockResult[] = [];
  let step = 0;
  let index = 0;

  while (index < blocks.length) {
    const block = blocks[index]!;
    index += 1;
    const blockStarted = now();

    if (block.isCommentOrBlank) {
      results.push({
        startLine: block.startLine,
        endLine: block.endLine,
        status: "empty",
        latex: null,
        infix: null,
        note: null,
        assignmentName: null,
        lazyNote: null,
        plot: null,
        stepIndex: null,
        diagnostics: [],
        elapsedMs: 0,
      });
      continue;
    }

    const diagnostics: Diagnostic[] = [];
    let outcome: Outcome | null = null;
    const nextStep = step + 1;

    try {
      const parsed = parse(block.source, session.mode);
      for (const item of parsed.diagnostics) diagnostics.push(shiftDiagnostic(item, block.startOffset));

      let firstError = diagnostics.find((item) => item.severity === "error");
      if (firstError === undefined) {
        const staticDiagnostics = analyze(parsed.program, {
          mode: session.mode,
          boundNames: boundNamesOf(session),
          definedFunctions: definedFunctionsOf(session),
        });
        for (const item of staticDiagnostics) {
          diagnostics.push(shiftDiagnostic(item, block.startOffset));
        }
        firstError = diagnostics.find((item) => item.severity === "error");
      }

      if (firstError === undefined) {
        const report = session.evaluate(parsed.program, nextStep);
        outcome = report.outcome;
      }
    } catch (error) {
      const item = diagnosticFrom(error);
      diagnostics.push(shiftDiagnostic(item, block.startOffset));
    }

    if (outcome === null) {
      const first = diagnostics.find((item) => item.severity === "error");
      results.push({
        startLine: block.startLine,
        endLine: block.endLine,
        status: "error",
        latex: null,
        infix: null,
        note: first?.message ?? t("result.notDone"),
        assignmentName: null,
        lazyNote: null,
        plot: null,
        stepIndex: null,
        diagnostics,
        elapsedMs: now() - blockStarted,
      });
      continue;
    }

    const fields = outcomeResult(outcome, port, session.mode, block.source);
    let stepIndex: number | null = null;
    if (fields.status === "value") {
      step = nextStep;
      stepIndex = step;
    } else if (fields.status === "empty") {
      stepIndex = null;
    }

    results.push({
      startLine: block.startLine,
      endLine: block.endLine,
      ...fields,
      note:
        fields.note ??
        (fields.status === "value" ? null : phraseSource(block.source)),
      stepIndex,
      diagnostics,
      elapsedMs: now() - blockStarted,
    });
  }

  return {
    blocks: results,
    session,
    mode: session.mode,
    elapsedMs: now() - started,
  };
}
