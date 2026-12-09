/**
 * Module Worker that owns the ZymContext, environment and history.
 *
 * Four-stage pipeline inside the Worker:
 *   lexer → parser → static analyzer → evaluator (via ZymAdapter).
 * No regular-expression statement splitting or source-string reconstruction.
 */

import buildInfo from "../../vendor/zym-wasm/build-info.json";
import type {
  DocumentAssumptionSnapshot,
  EngineInfo,
  EvalDocumentResponse,
  EvalLineResponse,
  InitRequest,
  MainToWorkerMessage,
  ReadyResponse,
  ReplayResponse,
  RequestErrorResponse,
  ResetResponse,
  SamplePlotRequest,
  SamplePlotResponse,
  SetModeResponse,
  SnapshotResponse,
  VarSnapshotEntry,
  VarsSnapshot,
  WireOutcome,
  WireValue,
  WorkerToMainMessage,
} from "./protocol.ts";
import { PROTOCOL_VERSION } from "./protocol.ts";
import { ZymAdapter } from "./zymAdapter.ts";
import { evaluateDocument } from "./documentEval.ts";
import { loadZymWasm } from "./zymWasm.ts";
import { parse } from "../lang/parser.ts";
import { analyze } from "../lang/analyzer.ts";
import { Evaluator } from "../lang/evaluator.ts";
import { formatValue } from "../lang/format.ts";
import { setLocale as setI18nLocale, t } from "../i18n";
import type { Diagnostic } from "../lang/span.ts";
import type { ReplMode } from "../lang/ast.ts";
import type { PlotSamplePayload, ZymValue } from "../lang/types.ts";

interface WorkerScope {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  addEventListener(
    type: "message",
    listener: (event: MessageEvent<MainToWorkerMessage>) => void,
  ): void;
}

const scope = self as unknown as WorkerScope;

let adapter: ZymAdapter | null = null;
let evaluator: Evaluator | null = null;
let engineInfo: EngineInfo | null = null;
let varsRevision = 0;

function post(message: WorkerToMainMessage): void {
  scope.postMessage(message);
}

function now(): number {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

function readEngineInfo(): EngineInfo {
  const info = buildInfo as {
    crate?: unknown;
    profile?: unknown;
    wasmBindgen?: unknown;
    builtAt?: unknown;
    wasmBytes?: unknown;
  };
  return {
    crate: typeof info.crate === "string" ? info.crate : "zym-wasm",
    profile: typeof info.profile === "string" ? info.profile : "wasm-release",
    wasmBindgen: typeof info.wasmBindgen === "string" ? info.wasmBindgen : "0.2.130",
    ...(typeof info.builtAt === "string" ? { builtAt: info.builtAt } : {}),
    ...(typeof info.wasmBytes === "number" ? { wasmBytes: info.wasmBytes } : {}),
  };
}

function diagnostic(
  phase: Diagnostic["phase"],
  code: string,
  message: string,
  hint?: string,
): Diagnostic {
  return {
    phase,
    severity: code.startsWith("W") ? "warning" : "error",
    code,
    span: { start: 0, end: 0 },
    message,
    ...(hint === undefined ? {} : { hint }),
  };
}

function requestError(requestId: number, error: Diagnostic): RequestErrorResponse {
  return { type: "request-error", requestId, error };
}

function fatal(error: unknown): void {
  const detail = error instanceof Error ? error.message : String(error);
  post({
    type: "fatal",
    error: diagnostic(
      "engine",
      "E503",
      t("worker.fatal"),
      detail,
    ),
  });
}

/** Serializes one runtime value into structured-clone-safe data. */
function wireValue(value: ZymValue, port: ZymAdapter, mode: ReplMode): WireValue {
  const formatted = formatValue(value, port, mode);
  const base = {
    kind: value.kind,
    latex: formatted.latex,
    infix: formatted.infix,
    shape: formatted.shape,
    ...(formatted.lazyNote === undefined ? {} : { lazyNote: formatted.lazyNote }),
  };

  switch (value.kind) {
    case "symbol":
      return { ...base, name: value.name };
    case "equation":
    case "inequality":
    case "expr":
      return base;
    case "matrix":
      return { ...base, rows: value.rows, cols: value.cols };
    case "list":
      return { ...base, items: value.items.map((item) => wireValue(item, port, mode)) };
    case "dict":
      return {
        ...base,
        entries: value.entries.map((entry) => ({
          key: wireValue(entry.key, port, mode),
          val: wireValue(entry.val, port, mode),
        })),
      };
    case "function":
      return { ...base, ...(value.name === undefined ? {} : { name: value.name }) };
    case "bool":
      return { ...base, value: value.value };
    case "string":
      return { ...base, value: value.value };
    case "unit":
      return base;
    case "plot":
      return { ...base, name: value.varName };
  }
}

/** Zero-copy buffers for every payload layout. */
function plotTransferables(payload: PlotSamplePayload | null): Transferable[] {
  if (payload === null) return [];
  switch (payload.plotType) {
    case "cartesian":
    case "bode":
      return [
        payload.x.buffer as ArrayBuffer,
        ...payload.curves.map((curve) => curve.buffer as ArrayBuffer),
        ...(payload.plotType === "bode"
          ? payload.phase.map((phase) => phase.buffer as ArrayBuffer)
          : []),
      ];
    case "surface3d":
    case "contour":
      return [
        payload.xs.buffer as ArrayBuffer,
        payload.ys.buffer as ArrayBuffer,
        payload.zFlat.buffer as ArrayBuffer,
      ];
    case "polar":
      return [
        payload.theta.buffer as ArrayBuffer,
        ...payload.rs.map((curve) => curve.buffer as ArrayBuffer),
      ];
  }
}

function diagnosticOf(error: unknown): Diagnostic {
  if (
    error !== null &&
    typeof error === "object" &&
    "diagnostic" in error &&
    typeof (error as { diagnostic: Diagnostic }).diagnostic === "object"
  ) {
    return (error as { diagnostic: Diagnostic }).diagnostic;
  }
  return diagnostic(
    "engine",
    "E503",
    t("worker.plotSampleFailed"),
    error instanceof Error ? error.message : String(error),
  );
}

function snapshot(port: ZymAdapter, session: Evaluator): VarsSnapshot {
  varsRevision += 1;
  const entries: VarSnapshotEntry[] = [];
  const seen = new Set<string>();

  for (const [name, value] of session.bindings()) {
    seen.add(name);
    const formatted = formatValue(value, port, session.mode);
    entries.push({
      name,
      latex: formatted.latex,
      infix: formatted.infix,
      bound: true,
      assumptions: port.assumptionsFor(name),
      ...(value.kind === "function" ? { isFunction: true } : {}),
    });
  }

  // Assumption-only symbols (no binding yet).
  for (const name of port.assumptionNames()) {
    if (seen.has(name)) continue;
    entries.push({
      name,
      latex: name,
      infix: name,
      bound: false,
      assumptions: port.assumptionsFor(name),
    });
  }

  entries.sort((left, right) => left.name.localeCompare(right.name));
  return {
    revision: varsRevision,
    mode: session.mode,
    entries,
    historyDepth: session.historyDepth(),
  };
}

function wireOutcome(report: ReturnType<Evaluator["evaluate"]>, port: ZymAdapter, mode: ReplMode): WireOutcome {
  const outcome = report.outcome;
  switch (outcome.status) {
    case "value":
      return {
        status: "value",
        value: wireValue(outcome.value, port, mode),
        assignment:
          outcome.assignment === null
            ? null
            : {
                name: outcome.assignment.name,
                value: wireValue(outcome.assignment.value, port, mode),
                replaced: outcome.assignment.replaced,
              },
      };
    case "assumption":
      return {
        status: "assumption",
        changes: outcome.changes,
        note: outcome.unit.note ?? t("worker.note.assumption"),
      };
    case "meta":
      return {
        status: "meta",
        meta: outcome.meta,
        note: outcome.unit.note ?? t("worker.note.meta"),
      };
    case "empty":
      return { status: "empty" };
  }
}

/** Parses, statically analyzes and evaluates one line. */
function evaluateLine(
  line: string,
  seq: number,
): { outcome: WireOutcome; adapter: ZymAdapter; evaluator: Evaluator; elapsedMs: number } {
  if (adapter === null || evaluator === null) throw new Error("engine not initialized");
  const start = now();
  const parsed = parse(line, evaluator.mode);
  if (parsed.diagnostics.length > 0) {
    return {
      outcome: { status: "error", error: parsed.diagnostics[0]! },
      adapter,
      evaluator,
      elapsedMs: now() - start,
    };
  }

  const boundNames = [...evaluator.bindings().keys()];
  const definedFunctions = [...evaluator.bindings().values()]
    .filter((value) => value.kind === "function" && value.name !== undefined)
    .map((value) => (value as { name: string }).name);
  const staticDiagnostics = analyze(parsed.program, {
    mode: evaluator.mode,
    boundNames,
    definedFunctions,
  });
  const firstError = staticDiagnostics.find((item) => item.severity === "error");
  if (firstError !== undefined) {
    return {
      outcome: { status: "error", error: firstError },
      adapter,
      evaluator,
      elapsedMs: now() - start,
    };
  }

  try {
    const report = evaluator.evaluate(parsed.program, seq);
    return {
      outcome: wireOutcome(report, adapter, evaluator.mode),
      adapter,
      evaluator,
      elapsedMs: now() - start,
    };
  } catch (error) {
    const item =
      error !== null && typeof error === "object" && "diagnostic" in error
        ? (error as { diagnostic: Diagnostic }).diagnostic
        : diagnostic(
            "engine",
            "E503",
            t("worker.evaluationRejected"),
            error instanceof Error ? error.message : String(error),
          );
    return {
      outcome: { status: "error", error: item },
      adapter,
      evaluator,
      elapsedMs: now() - start,
    };
  }
}

async function handleInit(message: InitRequest): Promise<void> {
  setI18nLocale(message.locale ?? "zh-CN");
  if (message.protocolVersion !== PROTOCOL_VERSION) {
    post(
      requestError(
        message.requestId,
        diagnostic(
          "syntax",
          "E104",
          t("worker.protocolMismatch", {
            host: message.protocolVersion,
            worker: PROTOCOL_VERSION,
          }),
        ),
      ),
    );
    return;
  }

  try {
    const zym = await loadZymWasm(message.wasmUrl);
    engineInfo = readEngineInfo();
    adapter = new ZymAdapter(zym, message.mode);
    evaluator = new Evaluator(adapter);
    const response: ReadyResponse = {
      type: "ready",
      requestId: message.requestId,
      info: engineInfo,
      mode: adapter.mode,
      vars: snapshot(adapter, evaluator),
    };
    post(response);
  } catch (error) {
    fatal(error);
  }
}

function handleEval(
  requestId: number,
  line: string,
  seq: number,
): EvalLineResponse | RequestErrorResponse {
  if (adapter === null || evaluator === null) {
    return requestError(requestId, diagnostic("engine", "E503", t("worker.notInitialized")));
  }
  const result = evaluateLine(line, seq);
  return {
    type: "eval",
    requestId,
    line,
    seq,
    outcome: result.outcome,
    vars: snapshot(result.adapter, result.evaluator),
    mode: result.evaluator.mode,
    elapsedMs: result.elapsedMs,
  };
}

/**
 * Whole-sheet evaluation. Each pass starts from a rebuilt engine context, so
 * the result only depends on the current source text and mode.
 */
function handleEvalDocument(
  requestId: number,
  source: string,
  mode: ReplMode,
): EvalDocumentResponse | RequestErrorResponse {
  if (adapter === null) {
    return requestError(requestId, diagnostic("engine", "E503", t("worker.notInitialized")));
  }
  try {
    const report = evaluateDocument(adapter, source, mode);
    // Keep the single-line REPL session in sync with the fresh document pass.
    evaluator = report.session;
    const assumptions: DocumentAssumptionSnapshot[] = adapter
      .assumptionNames()
      .map((symbol) => ({ symbol, predicates: [...adapter!.assumptionsFor(symbol)] }));
    return {
      type: "eval-document",
      requestId,
      blocks: report.blocks,
      vars: snapshot(adapter, report.session),
      assumptions,
      mode: report.mode,
      elapsedMs: report.elapsedMs,
    };
  } catch (error) {
    return requestError(
      requestId,
      diagnostic(
        "engine",
        "E503",
        t("worker.documentFailed"),
        error instanceof Error ? error.message : String(error),
      ),
    );
  }
}

function handleSetMode(requestId: number, mode: ReplMode): SetModeResponse | RequestErrorResponse {
  if (adapter === null || evaluator === null) {
    return requestError(requestId, diagnostic("engine", "E503", t("worker.notInitialized")));
  }
  adapter.setMode(mode);
  return {
    type: "set-mode",
    requestId,
    mode,
    vars: snapshot(adapter, evaluator),
  };
}

function handleReset(requestId: number, mode: ReplMode): ResetResponse | RequestErrorResponse {
  if (adapter === null || evaluator === null) {
    return requestError(requestId, diagnostic("engine", "E503", t("worker.notInitialized")));
  }
  const start = now();
  adapter.setMode(mode);
  evaluator.reset();
  return {
    type: "reset",
    requestId,
    mode,
    vars: snapshot(adapter, evaluator),
    elapsedMs: now() - start,
  };
}

/** Zero-recompile resample of a compiled plot; never touches the document. */
function handleSamplePlot(request: SamplePlotRequest): SamplePlotResponse {
  if (adapter === null) {
    return {
      type: "sample-plot",
      requestId: request.requestId,
      payload: null,
      error: diagnostic("engine", "E503", t("worker.notInitialized")),
    };
  }
  try {
    return {
      type: "sample-plot",
      requestId: request.requestId,
      payload: adapter.samplePlot({
        plotId: request.plotId,
        domain: request.domain,
        params: request.params,
        ...(request.points === undefined ? {} : { points: request.points }),
      }),
      error: null,
    };
  } catch (error) {
    return {
      type: "sample-plot",
      requestId: request.requestId,
      payload: null,
      error: diagnosticOf(error),
    };
  }
}

function handleSnapshot(requestId: number): SnapshotResponse | RequestErrorResponse {
  if (adapter === null || evaluator === null) {
    return requestError(requestId, diagnostic("engine", "E503", t("worker.notInitialized")));
  }
  return { type: "snapshot", requestId, vars: snapshot(adapter, evaluator) };
}

function handleReplay(
  requestId: number,
  mode: ReplMode,
  steps: ReplayRequestSteps,
  _upToSeq: number,
): ReplayResponse | RequestErrorResponse {
  if (adapter === null || evaluator === null) {
    return requestError(requestId, diagnostic("engine", "E503", t("worker.notInitialized")));
  }
  const start = now();
  let replayed = 0;
  for (const step of steps) {
    adapter.setMode(step.mode);
    const result = evaluateLine(step.line, step.seq);
    if (result.outcome.status === "error") {
      return {
        type: "replay",
        requestId,
        replayed,
        failedAtSeq: step.seq,
        error: result.outcome.error,
        vars: snapshot(adapter, evaluator),
        elapsedMs: now() - start,
      };
    }
    replayed += 1;
  }
  adapter.setMode(mode);
  return {
    type: "replay",
    requestId,
    replayed,
    failedAtSeq: null,
    error: null,
    vars: snapshot(adapter, evaluator),
    elapsedMs: now() - start,
  };
}

type ReplayRequestSteps = readonly {
  line: string;
  mode: ReplMode;
  seq: number;
}[];

scope.addEventListener("message", (event) => {
  const message = event.data;
  try {
    switch (message.type) {
      case "init":
        void handleInit(message);
        return;
      case "set-locale":
        setI18nLocale(message.locale);
        return;
      case "eval":
        post(handleEval(message.requestId, message.line, message.seq));
        return;
      case "eval-document":
        post(handleEvalDocument(message.requestId, message.source, message.mode));
        return;
      case "set-mode":
        post(handleSetMode(message.requestId, message.mode));
        return;
      case "reset":
        post(handleReset(message.requestId, message.mode));
        return;
      case "snapshot":
        post(handleSnapshot(message.requestId));
        return;
      case "replay":
        post(handleReplay(message.requestId, message.mode, message.steps, message.upToSeq));
        return;
      case "sample-plot": {
        const response = handleSamplePlot(message);
        scope.postMessage(response, plotTransferables(response.payload));
        return;
      }
      default:
        post(
          requestError(
            (message as { requestId?: number }).requestId ?? 0,
            diagnostic("syntax", "E104", t("worker.unknownRequest")),
          ),
        );
    }
  } catch (error) {
    fatal(error);
  }
});

