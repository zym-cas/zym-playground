/**
 * Source spans and the single structured diagnostic model used by every
 * interpreter stage (lexer → parser → analyzer → evaluator → engine).
 *
 * Spans are UTF-16 code-unit offsets, exactly what CodeMirror 6 uses, so the
 * same object can feed the linter and the KaTeX preview without conversion.
 */

/** Half-open UTF-16 range `[start, end)`. */
export interface Span {
  readonly start: number;
  readonly end: number;
}

/** Every stage a diagnostic can originate from. */
export type DiagnosticPhase =
  | "syntax"
  | "static"
  | "type"
  | "domain"
  | "engine";

/** Error or warning (warnings drive yellow squiggles). */
export type DiagnosticSeverity = "error" | "warning";

/** The only error shape the interpreter and worker ever emit. */
export interface Diagnostic {
  readonly phase: DiagnosticPhase;
  readonly severity: DiagnosticSeverity;
  readonly code: string;
  readonly span: Span;
  /** Student-facing message in the active UI locale. */
  readonly message: string;
  /** Optional actionable hint shown under the message. */
  readonly hint?: string;
  /**
   * Marks a transport-level failure that is worth retrying (timeout / worker
   * interruption). Language-independent, so recovery never greps the message.
   */
  readonly transient?: boolean;
}

/** A diagnostic plus a thrown-error carrier used inside the evaluator. */
export class DiagnosticError extends Error {
  readonly diagnostic: Diagnostic;

  constructor(diagnostic: Diagnostic) {
    super(diagnostic.message);
    this.name = "DiagnosticError";
    this.diagnostic = diagnostic;
  }
}

/** Creates a diagnostic with consistent defaults. */
export function diagnostic(
  phase: DiagnosticPhase,
  code: string,
  span: Span,
  message: string,
  hint?: string,
): Diagnostic {
  return {
    phase,
    severity: code.startsWith("W") ? "warning" : "error",
    code,
    span,
    message,
    ...(hint === undefined ? {} : { hint }),
  };
}

/** Builds and throws a diagnostic. */
export function fail(
  phase: DiagnosticPhase,
  code: string,
  span: Span,
  message: string,
  hint?: string,
): never {
  throw new DiagnosticError(diagnostic(phase, code, span, message, hint));
}

/** Joins two spans into the smallest span covering both. */
export function joinSpan(left: Span, right: Span): Span {
  return { start: Math.min(left.start, right.start), end: Math.max(left.end, right.end) };
}

/** A zero-width span at an offset (used for missing operands). */
export function emptySpan(at: number): Span {
  return { start: at, end: at };
}

/** Clamps a span to a document length. */
export function clampSpan(span: Span, length: number): Span {
  const start = Math.max(0, Math.min(span.start, length));
  const end = Math.max(start, Math.min(span.end, length));
  return { start, end };
}
