/**
 * Main-thread EngineClient.
 *
 * Responsibilities:
 *   - own the Worker lifecycle and request correlation;
 *   - serialise evalLine calls;
 *   - enforce the 1.5 s soft timeout (terminate + rebuild + replay);
 *   - expose a *local, synchronous* preview path driven by lexer/parser/astLatex.
 */

import { getLocale, t } from "../i18n";
import type { Diagnostic } from "../lang/span.ts";
import type { ReplMode } from "../lang/ast.ts";
import type { PlotSamplePayload } from "../lang/types.ts";
import { parse } from "../lang/parser.ts";
import { programLatex } from "../lang/astLatex.ts";
import type {
  EngineClient,
  EngineClientOptions,
  EngineClientStatus,
  EngineStatusListener,
  EvalDocumentOptions,
  EvalDocumentResult,
  EvalLineOptions,
  EvalLineResult,
  PreviewOptions,
  PreviewResult,
  ResetResult,
  SamplePlotOptions,
  SetModeResult,
} from "./clientTypes.ts";
import type {
  EngineInfo,
  EvalDocumentResponse,
  EvalLineResponse,
  InitRequest,
  MainToWorkerMessage,
  ReadyResponse,
  ReplayResponse,
  ReplayStep,
  ResetResponse,
  SetModeResponse,
  VarsSnapshot,
  WorkerToMainMessage,
} from "./protocol.ts";
import { PROTOCOL_VERSION } from "./protocol.ts";

const DEFAULT_EVAL_TIMEOUT_MS = 1500;
const DEFAULT_BOOT_TIMEOUT_MS = 15000;

function transportDiagnostic(code: string, message: string, hint?: string): Diagnostic {
  return {
    phase: "engine",
    severity: "error",
    code,
    span: { start: 0, end: 0 },
    message,
    ...(hint === undefined ? {} : { hint }),
  };
}

function emptyVars(mode: ReplMode): VarsSnapshot {
  return { revision: 0, mode, entries: [], historyDepth: 0 };
}

interface Pending {
  readonly resolve: (message: WorkerToMainMessage) => void;
  readonly reject: (error: Diagnostic) => void;
  readonly timer: number | null;
}

export function createEngineClient(options: EngineClientOptions = {}): EngineClient {
  return new WorkerEngineClient(options);
}

class WorkerEngineClient implements EngineClient {
  private readonly options: EngineClientOptions;
  private worker: Worker | null = null;
  private readonly listeners = new Set<EngineStatusListener>();
  private readonly pending = new Map<number, Pending>();
  private nextRequestId = 1;
  private status: EngineClientStatus;
  private startPromise: Promise<void> | null = null;
  private readyResolve: (() => void) | null = null;
  private readyReject: ((error: Diagnostic) => void) | null = null;
  private evalChain: Promise<unknown> = Promise.resolve();
  private replaySteps: ReplayStep[] = [];
  private disposed = false;
  private seq = 0;
  /** Locale sent with every fresh Worker; updated by `setLocale()`. */
  private locale = getLocale();

  constructor(options: EngineClientOptions) {
    this.options = options;
    this.status = {
      lifecycle: "idle",
      busy: false,
      mode: "math",
      info: null,
      error: null,
      replay: null,
    };
  }

  // ── lifecycle ────────────────────────────────────────────────────────────

  start(): Promise<void> {
    if (this.disposed) return Promise.reject(this.fail("E503", t("client.closed")));
    if (this.startPromise !== null) return this.startPromise;

    this.startPromise = new Promise<void>((resolve, reject) => {
      this.readyResolve = resolve;
      this.readyReject = reject;
      this.spawnWorker();
    });
    return this.startPromise;
  }

  private spawnWorker(): void {
    const worker = this.options.createWorker?.() ?? createDefaultWorker();
    this.worker = worker;
    this.update({ lifecycle: "booting", error: null });

    worker.addEventListener("message", (event: MessageEvent<WorkerToMainMessage>) => {
      if (this.worker !== worker) return;
      this.onMessage(event.data);
    });
    worker.addEventListener("error", (event) => {
      if (this.worker !== worker) return;
      const error = transportDiagnostic(
        "E503",
        t("client.workerCrashed"),
        event.message || t("client.workerCrashedHint"),
      );
      this.update({ lifecycle: "error", error });
      this.rejectAll(error);
    });
    worker.addEventListener("messageerror", () => {
      if (this.worker !== worker) return;
      const error = transportDiagnostic("E503", t("client.messageNotDeserializable"));
      this.update({ lifecycle: "error", error });
      this.rejectAll(error);
    });

    const request: InitRequest = {
      type: "init",
      requestId: this.nextRequestId++,
      protocolVersion: PROTOCOL_VERSION,
      mode: this.status.mode,
      locale: this.locale,
      ...(this.options.wasmUrl === undefined ? {} : { wasmUrl: this.options.wasmUrl }),
    };
    this.send(request);
    const timer = window.setTimeout(() => {
      this.readyReject?.(
        transportDiagnostic(
          "E503",
          t("client.bootTimeout"),
          t("client.bootTimeoutHint"),
        ),
      );
    }, this.options.bootTimeoutMs ?? DEFAULT_BOOT_TIMEOUT_MS);
    this.pending.set(request.requestId, {
      resolve: () => window.clearTimeout(timer),
      reject: (error) => {
        window.clearTimeout(timer);
        this.readyReject?.(error);
      },
      timer,
    });
  }

  ready(): Promise<EngineInfo> {
    return this.start().then(
      () =>
        this.status.info ??
        Promise.reject(transportDiagnostic("E503", t("client.infoNotReady"))),
    );
  }

  private onMessage(message: WorkerToMainMessage): void {
    switch (message.type) {
      case "ready": {
        const ready = message as ReadyResponse;
        this.update({
          lifecycle: "ready",
          info: ready.info,
          mode: ready.mode,
          error: null,
        });
        this.readyResolve?.();
        this.readyResolve = null;
        this.readyReject = null;
        this.settle(message.requestId, message);
        return;
      }
      case "fatal": {
        this.update({ lifecycle: "error", error: message.error });
        this.rejectAll(message.error);
        return;
      }
      case "request-error": {
        this.settle(message.requestId, message);
        if (this.readyReject !== null) {
          const reject = this.readyReject;
          this.readyReject = null;
          this.readyResolve = null;
          reject(message.error);
        }
        return;
      }
      default:
        this.settle(message.requestId, message);
    }
  }

  private settle(requestId: number, message: WorkerToMainMessage): void {
    const pending = this.pending.get(requestId);
    if (pending === undefined) return;
    this.pending.delete(requestId);
    if (pending.timer !== null) window.clearTimeout(pending.timer);
    pending.resolve(message);
  }

  private rejectAll(error: Diagnostic): void {
    for (const [requestId, pending] of this.pending) {
      this.pending.delete(requestId);
      if (pending.timer !== null) window.clearTimeout(pending.timer);
      pending.reject(error);
    }
  }

  private send(message: MainToWorkerMessage): void {
    this.worker?.postMessage(message);
  }

  private request(
    message: Exclude<MainToWorkerMessage, { type: "set-locale" }>,
    timeoutMs: number | null,
  ): Promise<WorkerToMainMessage> {
    return new Promise((resolve, reject) => {
      const timer =
        timeoutMs === null
          ? null
          : window.setTimeout(() => {
              this.pending.delete(message.requestId);
              reject({
                ...transportDiagnostic(
                  "E503",
                  t("client.timeout", { seconds: (timeoutMs / 1000).toFixed(1) }),
                  t("client.timeoutHint"),
                ),
                transient: true,
              });
            }, timeoutMs);
      this.pending.set(message.requestId, { resolve, reject, timer });
      this.send(message);
    });
  }

  private update(patch: Partial<EngineClientStatus>): void {
    this.status = { ...this.status, ...patch };
    for (const listener of this.listeners) listener(this.status);
  }

  subscribe(listener: EngineStatusListener): () => void {
    this.listeners.add(listener);
    listener(this.status);
    return () => this.listeners.delete(listener);
  }

  getVars(): Promise<VarsSnapshot> {
    return this.start()
      .then(async () => {
        const message = await this.request(
          { type: "snapshot", requestId: this.nextRequestId++ },
          null,
        );
        if (message.type === "snapshot") return message.vars;
        throw this.errorOf(message);
      });
  }

  // ── eval ─────────────────────────────────────────────────────────────────

  evalLine(line: string, options: EvalLineOptions = {}): Promise<EvalLineResult> {
    const run = async (): Promise<EvalLineResult> => {
      await this.start();
      if (this.disposed) throw this.fail("E503", t("client.closed"));
      const seq = options.seq ?? this.seq + 1;
      this.seq = Math.max(this.seq, seq);
      this.update({ busy: true, error: null });
      const timeoutMs = options.timeoutMs ?? this.options.evalTimeoutMs ?? DEFAULT_EVAL_TIMEOUT_MS;

      try {
        const requestId = this.nextRequestId++;
        const message = await this.request(
          { type: "eval", requestId, line, seq },
          timeoutMs,
        );
        if (message.type === "request-error") throw message.error;
        if (message.type !== "eval") {
          throw transportDiagnostic("E503", t("client.unexpectedMessage"));
        }
        const response: EvalLineResponse = message;

        this.update({ busy: false, mode: response.mode, error: null });
        this.remember(line, seq, response);
        return {
          line: response.line,
          seq: response.seq,
          outcome: response.outcome,
          vars: response.vars,
          mode: response.mode,
          elapsedMs: response.elapsedMs,
        };
      } catch (error) {
        const diagnostic = isDiagnostic(error)
          ? error
          : transportDiagnostic("E503", t("client.evalFailed"), String(error));
        this.update({ busy: false, error: diagnostic });
        if (diagnostic.transient === true) {
          await this.recover();
        }
        throw diagnostic;
      }
    };

    const chained = this.evalChain.then(run, run);
    this.evalChain = chained.catch(() => undefined);
    return chained;
  }

  /** Keeps replayable state changes in execution order. */
  private remember(line: string, seq: number, response: EvalLineResponse): void {    const outcome = response.outcome;
    if (outcome.status === "empty") return;
    if (outcome.status === "error") return;

    if (outcome.status === "meta") {
      if (outcome.meta.kind === "reset") {
        this.replaySteps = [];
        this.seq = 0;
        return;
      }
      if (outcome.meta.kind === "clear") {
        // `clear` drops history slots but keeps variables/assumptions/mode.
        this.replaySteps = this.replaySteps.filter((step) => step.kind !== "expr");
        return;
      }
      if (outcome.meta.kind === "del") {
        this.replaySteps.push({ line, mode: response.mode, seq, kind: "del" });
        return;
      }
      if (outcome.meta.kind === "mode") {
        this.replaySteps.push({ line, mode: response.mode, seq, kind: "mode" });
        return;
      }
      return;
    }
    if (outcome.status === "assumption") {
      const kind = /^\s*unassume\b/.test(line) ? "unassume" : "assume";
      this.replaySteps.push({ line, mode: response.mode, seq, kind });
      return;
    }
    const kind =
      outcome.assignment !== null
        ? "assignment"
        : outcome.value.kind === "function"
          ? "fn"
          : "expr";
    this.replaySteps.push({ line, mode: response.mode, seq, kind });
  }

  // ── document eval ────────────────────────────────────────────────────────

  /**
   * Whole-sheet evaluation. Requests are serialised with `evalLine`; a soft
   * timeout rebuilds the Worker and retries the same source exactly once.
   */
  evalDocument(
    source: string,
    mode: ReplMode,
    options: EvalDocumentOptions = {},
  ): Promise<EvalDocumentResult> {
    const run = async (): Promise<EvalDocumentResult> => {
      await this.start();
      if (this.disposed) throw this.fail("E503", t("client.closed"));

      const timeoutMs = options.timeoutMs ?? this.options.evalTimeoutMs ?? DEFAULT_EVAL_TIMEOUT_MS;
      this.update({ busy: true, error: null });

      for (let attempt = 0; ; attempt += 1) {
        try {
          const message = await this.request(
            {
              type: "eval-document",
              requestId: this.nextRequestId++,
              source,
              mode,
            },
            timeoutMs,
          );
          if (message.type === "request-error") throw message.error;
          if (message.type !== "eval-document") {
            throw transportDiagnostic("E503", t("client.unexpectedMessage"));
          }
          const response: EvalDocumentResponse = message;
          this.update({ busy: false, mode: response.mode, error: null });
          return {
            blocks: response.blocks,
            vars: response.vars,
            assumptions: response.assumptions,
            mode: response.mode,
            elapsedMs: response.elapsedMs,
          };
        } catch (error) {
          const diagnostic = isDiagnostic(error)
            ? error
            : transportDiagnostic("E503", t("client.documentFailed"), String(error));
          const timedOut = diagnostic.transient === true;
          if (timedOut && attempt === 0 && !this.disposed) {
            await this.recover();
            this.update({ busy: true, error: null });
            continue;
          }
          this.update({ busy: false, error: diagnostic });
          throw diagnostic;
        }
      }
    };

    const chained = this.evalChain.then(run, run);
    this.evalChain = chained.catch(() => undefined);
    return chained;
  }

  // ── plot fast channel ────────────────────────────────────────────────────

  samplePlot(plotId: string, options: SamplePlotOptions): Promise<PlotSamplePayload> {
    return this.start().then(async () => {
      if (this.disposed) throw this.fail("E503", t("client.closed"));
      const message = await this.request(
        {
          type: "sample-plot",
          requestId: this.nextRequestId++,
          plotId,
          domain: options.domain,
          params: options.params,
          ...(options.points === undefined ? {} : { points: options.points }),
        },
        this.options.evalTimeoutMs ?? DEFAULT_EVAL_TIMEOUT_MS,
      );
      if (message.type === "request-error") throw message.error;
      if (message.type !== "sample-plot") {
        throw transportDiagnostic("E503", t("client.unexpectedMessage"));
      }
      if (message.error !== null) throw message.error;
      if (message.payload === null) {
        throw transportDiagnostic("E503", t("client.unexpectedMessage"));
      }
      return message.payload;
    });
  }

  // ── recovery ─────────────────────────────────────────────────────────────

  private async recover(): Promise<void> {
    if (this.disposed) return;
    const mode = this.status.mode;
    const steps = [...this.replaySteps];
    this.update({ lifecycle: "recovering", replay: { replayed: 0, total: steps.length } });

    const old = this.worker;
    this.worker = null;
    old?.terminate();
    this.rejectAll(transportDiagnostic("E503", t("client.rebuilt")));

    const init = new Promise<void>((resolve, reject) => {
      this.readyResolve = resolve;
      this.readyReject = reject;
    });
    this.startPromise = init;
    this.status = { ...this.status, mode };
    this.spawnWorker();
    await init.catch(() => {
      this.startPromise = null;
    });

    if (steps.length > 0) {
      const message = await this.request(
        {
          type: "replay",
          requestId: this.nextRequestId++,
          mode,
          steps,
          upToSeq: steps[steps.length - 1]!.seq,
        },
        null,
      );
      const replay = message as ReplayResponse;
      if (replay.type === "replay" && replay.failedAtSeq !== null) {
        this.update({
          lifecycle: "error",
          replay: null,
          error:
            replay.error ??
            transportDiagnostic("E503", t("client.replayFailed", { step: replay.failedAtSeq })),
        });
        return;
      }
      if (replay.type === "replay") {
        this.update({
          lifecycle: "ready",
          replay: { replayed: replay.replayed, total: steps.length },
        });
      }
    } else {
      this.update({ lifecycle: "ready", replay: null });
    }
    // Keep the progress visible for one tick; the next eval clears it.
  }

  reset(mode?: ReplMode): Promise<ResetResult> {
    return this.start().then(async () => {
      const target = mode ?? this.status.mode;
      const message = await this.request(
        { type: "reset", requestId: this.nextRequestId++, mode: target },
        null,
      );
      if (message.type === "request-error") throw message.error;
      if (message.type !== "reset") {
        throw transportDiagnostic("E503", t("client.unexpectedMessage"));
      }
      const response: ResetResponse = message;
      this.replaySteps = [];
      this.seq = 0;
      this.update({ lifecycle: "ready", mode: response.mode, error: null, replay: null });
      return { mode: response.mode, vars: response.vars, elapsedMs: response.elapsedMs };
    });
  }

  setMode(mode: ReplMode): Promise<SetModeResult> {
    return this.start().then(async () => {
      const message = await this.request(
        { type: "set-mode", requestId: this.nextRequestId++, mode },
        null,
      );
      if (message.type === "request-error") throw message.error;
      if (message.type !== "set-mode") {
        throw transportDiagnostic("E503", t("client.unexpectedMessage"));
      }
      const response: SetModeResponse = message;
      this.update({ mode: response.mode });
      return { mode: response.mode, vars: response.vars };
    });
  }

  setLocale(locale: string): void {
    if (this.locale === locale) return;
    this.locale = locale;
    // If the Worker has not spawned yet the init request will carry it.
    this.send({ type: "set-locale", locale });
  }

  // ── local preview ────────────────────────────────────────────────────────

  async preview(line: string, options: PreviewOptions = {}): Promise<PreviewResult> {
    const revision = options.revision ?? 0;
    const start = typeof performance !== "undefined" ? performance.now() : Date.now();
    if (line.trim() === "") {
      return { latex: null, note: null, evaluable: false, revision, elapsedMs: 0 };
    }
    const parsed = parse(line, this.status.mode);
    const firstError = parsed.diagnostics.find((item) => item.severity === "error");
    const latex = parsed.program.statements.length === 0 ? null : programLatex(parsed.program);
    return {
      latex,
      note: firstError?.message ?? null,
      evaluable: firstError === undefined,
      revision,
      elapsedMs: (typeof performance !== "undefined" ? performance.now() : Date.now()) - start,
    };
  }

  dispose(): void {
    this.disposed = true;
    this.worker?.terminate();
    this.worker = null;
    this.rejectAll(transportDiagnostic("E503", t("client.closed")));
    this.update({ lifecycle: "disposed", busy: false });
    this.listeners.clear();
  }

  private fail(code: string, message: string): Diagnostic {
    return transportDiagnostic(code, message);
  }

  private errorOf(message: WorkerToMainMessage): Diagnostic {
    return message.type === "request-error"
      ? message.error
      : transportDiagnostic("E503", t("client.unexpectedMessage"));
  }
}

function isDiagnostic(value: unknown): value is Diagnostic {
  return (
    typeof value === "object" &&
    value !== null &&
    "code" in value &&
    "span" in value &&
    "message" in value
  );
}

function createDefaultWorker(): Worker {
  return new Worker(new URL("./zym.worker.ts", import.meta.url), {
    type: "module",
  });
}

// Keep emptyVars referenced for future no-worker fallback paths.
export const __emptyVars = emptyVars;
