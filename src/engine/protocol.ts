/**
 * Main-thread ⇄ Worker protocol (v2).
 *
 * Every cross-thread object is plain structured-clone data. Wasm handles never
 * leave the Worker; values are summarized into `WireValue` with canonical
 * LaTeX + infix text. Diagnostics use the exact same `Diagnostic` shape as the
 * linter and evaluator, including UTF-16 `span`.
 */

import type { ReplMode } from "../lang/ast.ts";
import type { Diagnostic } from "../lang/span.ts";
import type { MetaOutcome, PlotSamplePayload, ValueKind } from "../lang/types.ts";
import type { ValueShape } from "../lang/format.ts";
import type { DocBlockResult } from "./documentEval.ts";

export const PROTOCOL_VERSION = 2;

export type RequestId = number;
export type PreviewRevision = number;

export interface EngineInfo {
  readonly crate: string;
  readonly profile: string;
  readonly wasmBindgen: string;
  readonly builtAt?: string;
  readonly wasmBytes?: number;
}

/** Structured, serializable value summary. */
export interface WireValue {
  readonly kind: ValueKind;
  readonly latex: string;
  readonly infix: string;
  readonly shape: ValueShape;
  readonly lazyNote?: string;
  /** symbol / function name. */
  readonly name?: string;
  /** bool / string payload (bool uses null for Unknown). */
  readonly value?: string | boolean | null;
  /** list items. */
  readonly items?: readonly WireValue[];
  /** dict entries. */
  readonly entries?: readonly { key: WireValue; val: WireValue }[];
  readonly rows?: number;
  readonly cols?: number;
}

export interface WireAssignment {
  readonly name: string;
  readonly value: WireValue;
  readonly replaced: boolean;
}

export interface WireAssumptionChange {
  readonly symbol: string;
  readonly predicates: readonly string[];
  readonly applied: boolean;
  readonly unsupported: readonly string[];
}

export type WireOutcome =
  | {
      readonly status: "value";
      readonly value: WireValue;
      readonly assignment: WireAssignment | null;
    }
  | {
      readonly status: "assumption";
      readonly changes: readonly WireAssumptionChange[];
      readonly note: string;
    }
  | {
      readonly status: "meta";
      readonly meta: MetaOutcome;
      readonly note: string;
    }
  | { readonly status: "empty" }
  | { readonly status: "error"; readonly error: Diagnostic };

export interface VarSnapshotEntry {
  readonly name: string;
  readonly latex: string;
  readonly infix: string;
  readonly bound: boolean;
  readonly assumptions: readonly string[];
  readonly isFunction?: boolean;
}

export interface VarsSnapshot {
  readonly revision: number;
  readonly mode: ReplMode;
  readonly entries: readonly VarSnapshotEntry[];
  readonly historyDepth: number;
}

// ─────────────────────────────────────────────────────────────────────────────
// Messages
// ─────────────────────────────────────────────────────────────────────────────

export interface InitRequest {
  readonly type: "init";
  readonly requestId: RequestId;
  readonly protocolVersion: number;
  readonly mode: ReplMode;
  /** BCP 47 locale used for every diagnostic/note produced in the Worker. */
  readonly locale?: string;
  readonly wasmUrl?: string;
}

export interface ReadyResponse {
  readonly type: "ready";
  readonly requestId: RequestId;
  readonly info: EngineInfo;
  readonly mode: ReplMode;
  readonly vars: VarsSnapshot;
}

export interface EvalLineRequest {
  readonly type: "eval";
  readonly requestId: RequestId;
  readonly line: string;
  readonly seq: number;
}

export interface EvalLineResponse {
  readonly type: "eval";
  readonly requestId: RequestId;
  readonly line: string;
  readonly seq: number;
  readonly outcome: WireOutcome;
  readonly vars: VarsSnapshot;
  readonly mode: ReplMode;
  readonly elapsedMs: number;
}

/**
 * Evaluates a whole multi-line sheet. The Worker splits the source into
 * blocks, starts from a clean environment and returns one result per block.
 */
export interface EvalDocumentRequest {
  readonly type: "eval-document";
  readonly requestId: RequestId;
  readonly source: string;
  readonly mode: ReplMode;
}

export interface DocumentAssumptionSnapshot {
  readonly symbol: string;
  readonly predicates: readonly string[];
}

export interface EvalDocumentResponse {
  readonly type: "eval-document";
  readonly requestId: RequestId;
  readonly blocks: readonly DocBlockResult[];
  readonly vars: VarsSnapshot;
  readonly assumptions: readonly DocumentAssumptionSnapshot[];
  readonly mode: ReplMode;
  readonly elapsedMs: number;
}

export interface ResetRequest {
  readonly type: "reset";
  readonly requestId: RequestId;
  readonly mode: ReplMode;
}

export interface ResetResponse {
  readonly type: "reset";
  readonly requestId: RequestId;
  readonly mode: ReplMode;
  readonly vars: VarsSnapshot;
  readonly elapsedMs: number;
}

export interface SetModeRequest {
  readonly type: "set-mode";
  readonly requestId: RequestId;
  readonly mode: ReplMode;
}

export interface SetModeResponse {
  readonly type: "set-mode";
  readonly requestId: RequestId;
  readonly mode: ReplMode;
  readonly vars: VarsSnapshot;
}

export interface SnapshotRequest {
  readonly type: "snapshot";
  readonly requestId: RequestId;
}

export interface SnapshotResponse {
  readonly type: "snapshot";
  readonly requestId: RequestId;
  readonly vars: VarsSnapshot;
}

/**
 * Fire-and-forget language switch. The next evaluation (and every diagnostic
 * produced afterwards) uses the new locale. No response is sent.
 */
export interface SetLocaleRequest {
  readonly type: "set-locale";
  readonly locale: string;
}

export type ReplayStepKind = "expr" | "assignment" | "fn" | "assume" | "unassume" | "del" | "mode";

export interface ReplayStep {
  readonly line: string;
  readonly mode: ReplMode;
  readonly seq: number;
  readonly kind: ReplayStepKind;
}

export interface ReplayRequest {
  readonly type: "replay";
  readonly requestId: RequestId;
  readonly mode: ReplMode;
  readonly steps: readonly ReplayStep[];
  readonly upToSeq: number;
}

export interface ReplayResponse {
  readonly type: "replay";
  readonly requestId: RequestId;
  readonly replayed: number;
  readonly failedAtSeq: number | null;
  readonly error: Diagnostic | null;
  readonly vars: VarsSnapshot;
  readonly elapsedMs: number;
}

/**
 * Interaction fast path for a compiled plot. It never triggers a document
 * evaluation: the Worker only rewrites pinned parameter scalars and the input
 * plane, then runs the already-compiled kernel.
 */
export interface SamplePlotRequest {
  readonly type: "sample-plot";
  readonly requestId: RequestId;
  readonly plotId: string;
  readonly domain: readonly [number, number];
  readonly params: Readonly<Record<string, number>>;
  readonly points?: number;
}

export interface SamplePlotResponse {
  readonly type: "sample-plot";
  readonly requestId: RequestId;
  readonly payload: PlotSamplePayload | null;
  readonly error: Diagnostic | null;
}

export interface RequestErrorResponse {
  readonly type: "request-error";
  readonly requestId: RequestId;
  readonly error: Diagnostic;
}

export interface WorkerFatalError {
  readonly type: "fatal";
  readonly error: Diagnostic;
}

export type MainToWorkerMessage =
  | InitRequest
  | EvalLineRequest
  | EvalDocumentRequest
  | ResetRequest
  | SetModeRequest
  | SnapshotRequest
  | ReplayRequest
  | SamplePlotRequest
  | SetLocaleRequest;

export type WorkerToMainMessage =
  | ReadyResponse
  | EvalLineResponse
  | EvalDocumentResponse
  | ResetResponse
  | SetModeResponse
  | SnapshotResponse
  | ReplayResponse
  | SamplePlotResponse
  | RequestErrorResponse
  | WorkerFatalError;
