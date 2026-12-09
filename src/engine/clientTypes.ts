/**
 * EngineClient contract. UI code depends only on this interface; it never sees
 * wasm handles or Worker messages.
 */

import type { ReplMode } from "../lang/ast.ts";
import type { Diagnostic } from "../lang/span.ts";
import type { PlotSamplePayload } from "../lang/types.ts";
import type {
  DocumentAssumptionSnapshot,
  EngineInfo,
  PreviewRevision,
  VarsSnapshot,
  WireOutcome,
} from "./protocol.ts";
import type { DocBlockResult } from "./documentEval.ts";

export type EngineLifecycle = "idle" | "booting" | "ready" | "recovering" | "error" | "disposed";

export interface ReplayProgress {
  readonly replayed: number;
  readonly total: number;
}

export interface EngineClientStatus {
  readonly lifecycle: EngineLifecycle;
  readonly busy: boolean;
  readonly mode: ReplMode;
  readonly info: EngineInfo | null;
  readonly error: Diagnostic | null;
  readonly replay: ReplayProgress | null;
}

export type EngineStatusListener = (status: EngineClientStatus) => void;

export interface EngineClientOptions {
  readonly wasmUrl?: string;
  readonly evalTimeoutMs?: number;
  readonly previewTimeoutMs?: number;
  readonly bootTimeoutMs?: number;
  readonly createWorker?: () => Worker;
}

export interface EvalLineOptions {
  readonly seq?: number;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}

export interface PreviewOptions {
  readonly revision?: PreviewRevision;
  readonly signal?: AbortSignal;
}

export interface EvalLineResult {
  readonly line: string;
  readonly seq: number;
  readonly outcome: WireOutcome;
  readonly vars: VarsSnapshot;
  readonly mode: ReplMode;
  readonly elapsedMs: number;
}

export interface EvalDocumentOptions {
  readonly timeoutMs?: number;
}

/** One interaction-frame resample request for a compiled plot. */
export interface SamplePlotOptions {
  readonly domain: readonly [number, number];
  readonly params: Readonly<Record<string, number>>;
  readonly points?: number;
  readonly signal?: AbortSignal;
}

export interface EvalDocumentResult {
  readonly blocks: readonly DocBlockResult[];
  readonly vars: VarsSnapshot;
  readonly assumptions: readonly DocumentAssumptionSnapshot[];
  readonly mode: ReplMode;
  readonly elapsedMs: number;
}

export interface PreviewResult {
  readonly latex: string | null;
  readonly note: string | null;
  readonly evaluable: boolean;
  readonly revision: PreviewRevision;
  readonly elapsedMs: number;
}

export interface ResetResult {
  readonly mode: ReplMode;
  readonly vars: VarsSnapshot;
  readonly elapsedMs: number;
}

export interface SetModeResult {
  readonly mode: ReplMode;
  readonly vars: VarsSnapshot;
}

export interface EngineClient {
  start(): Promise<void>;
  ready(): Promise<EngineInfo>;
  evalLine(line: string, options?: EvalLineOptions): Promise<EvalLineResult>;
  /** Evaluates a whole sheet from a clean environment. */
  evalDocument(
    source: string,
    mode: ReplMode,
    options?: EvalDocumentOptions,
  ): Promise<EvalDocumentResult>;
  /**
   * Resamples one live plot through the JIT fast channel. This never triggers
   * a document evaluation and is safe to call every animation frame.
   */
  samplePlot(plotId: string, options: SamplePlotOptions): Promise<PlotSamplePayload>;
  /** Pure local preview; never touches the Worker. */
  preview(line: string, options?: PreviewOptions): Promise<PreviewResult>;
  reset(mode?: ReplMode): Promise<ResetResult>;
  setMode(mode?: ReplMode): Promise<SetModeResult>;
  /** Switches the Worker-side diagnostic locale (fire-and-forget). */
  setLocale(locale: string): void;
  getVars(): Promise<VarsSnapshot>;
  subscribe(listener: EngineStatusListener): () => void;
  dispose(): void;
}

export type { EngineInfo, VarsSnapshot, WireOutcome, Diagnostic };
