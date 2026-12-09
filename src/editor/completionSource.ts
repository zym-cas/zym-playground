/**
 * 输入法式候选框的纯逻辑层。
 *
 * 依据：
 *   - src/editor/props.ts：CompletionSource / CompletionCandidate / CompletionQuery
 *   - src/lang/registry.ts：候选排序（popularity 降序、同权重按 name 字典序）、
 *     签名与参数位顺序、别名、课程标签
 *   - docs/web-design.md §3：候选框只展示「名字 + 课程小标签 + 参数签名 + 中文说明」
 *   - docs/zym_REPL_syntax_v1.0.md §2/§3：行级语句、调用、列表与矩阵的括号嵌套
 *
 * 本文件不依赖 React / CodeMirror，输出全是纯数据；LiveSheet 负责渲染与键盘交互。
 */

import {
  COURSE_TAGS,
  REGISTRY,
  REGISTRY_INDEX,
  type CourseTag,
  type CourseTagDefinition,
  type RegistryEntry,
  type RegistryParam,
} from "../lang/registry";
import { entrySummary } from "../i18n/content";
import { t } from "../i18n";
import type { ReplMode } from "../lang/ast";

/** Editor-local half-open range (kept for the completion popup geometry). */
interface SourceSpan {
  from: number;
  to: number;
}
import type {
  CompletionCandidate,
  CompletionConfig,
  CompletionQuery,
  CompletionSource,
  SignatureHint,
} from "./props";

/** 候选框默认最多展示 8 条（与 editor.css 的可见行数一致）。 */
export const DEFAULT_COMPLETION_LIMIT = 8;

/** 当前光标前的标识符前缀。 */
export interface CompletionPrefix {
  /** 前缀文本；空串表示处于参数位开头。 */
  prefix: string;
  /** 前缀起点（UTF-16 偏移）。 */
  from: number;
  /** 前缀终点，即光标位置。 */
  to: number;
}

/** 光标所在调用的上下文，供签名提示条与 Tab 参数跳转复用。 */
export interface CallContext {
  /** 被调用名。 */
  name: string;
  /** 注册表条目；用户自定义函数为 null。 */
  entry: RegistryEntry | null;
  /** 左括号偏移。 */
  open: number;
  /** 右括号偏移；未闭合时为 null。 */
  close: number | null;
  /** 光标处于第几个参数位（0-based，按顶层逗号计数）。 */
  paramIndex: number;
  /** 顶层实参区间；未闭合时最后一段延伸到文本末尾。 */
  args: readonly SourceSpan[];
}

// ─────────────────────────────────────────────────────────────────────────────
// 基础扫描
// ─────────────────────────────────────────────────────────────────────────────

/** 把注释与字符串替换为空格，保留换行与长度，供「自由符号」扫描使用。 */
function maskNonCode(text: string): string {
  let out = "";
  let inString = false;
  let inComment = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (inComment) {
      if (ch === "\n") {
        inComment = false;
        out += "\n";
      } else {
        out += " ";
      }
      continue;
    }
    if (inString) {
      if (ch === "\\" && i + 1 < text.length) {
        out += "  ";
        i += 1;
      } else if (ch === '"') {
        inString = false;
        out += " ";
      } else {
        out += ch === "\n" ? "\n" : " ";
      }
      continue;
    }
    if (ch === "#") {
      inComment = true;
      out += " ";
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += " ";
      continue;
    }
    out += ch;
  }
  return out;
}

/** 光标是否落在注释或字符串内部。 */
function isInCommentOrString(text: string, pos: number): boolean {
  let inString = false;
  let inComment = false;
  for (let i = 0; i < pos && i < text.length; i += 1) {
    const ch = text[i]!;
    if (inComment) {
      if (ch === "\n") inComment = false;
      continue;
    }
    if (inString) {
      if (ch === "\\") {
        i += 1;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === "#") {
      inComment = true;
    } else if (ch === '"') {
      inString = true;
    }
  }
  return inString || inComment;
}

/**
 * 取光标前的标识符前缀。
 *
 * 返回 null 的场合：注释 / 字符串内、光标处于单词中间（右侧仍是标识符字符）、
 * 正在输入小数。参数位开头返回空串，供「推荐变量 / 自由符号」使用。
 */
export function getCompletionPrefix(text: string, pos: number): CompletionPrefix | null {
  const clamped = Math.max(0, Math.min(pos, text.length));
  if (isInCommentOrString(text, clamped)) return null;

  const next = text[clamped];
  if (next !== undefined && /[\p{L}\p{N}_]/u.test(next)) return null;

  const lineStart = text.lastIndexOf("\n", Math.max(0, clamped - 1)) + 1;
  const before = text.slice(lineStart, clamped);
  if (/(?:^|[^\p{L}\p{N}_])\d+\.$/u.test(before)) return null;

  const match = /[\p{L}_][\p{L}\p{N}_]*$/u.exec(before);
  if (match) {
    return { prefix: match[0], from: clamped - match[0].length, to: clamped };
  }

  const previous = clamped > 0 ? text[clamped - 1] : "";
  if (previous !== "" && /[\p{L}\p{N}_.]/u.test(previous)) return null;
  return { prefix: "", from: clamped, to: clamped };
}

/** 若 `index` 紧邻一个标识符前缀，返回该标识符；否则返回 null。 */
function identifierBefore(text: string, index: number): string | null {
  let end = index;
  while (end > 0 && /\s/u.test(text[end - 1]!)) end -= 1;
  let start = end;
  while (start > 0 && /[\p{L}\p{N}_]/u.test(text[start - 1]!)) start -= 1;
  if (start === end) return null;

  const name = text.slice(start, end);
  if (!/^[\p{L}_]/u.test(name)) return null;
  if (/^_(?:\d+)?$/.test(name)) return null;
  return name;
}

/** 统计顶层逗号数量（跳过嵌套括号、字符串与注释）。 */
function countTopLevelCommas(text: string, from: number, to: number): number {
  let depth = 0;
  let count = 0;
  let inString = false;
  let inComment = false;

  for (let i = from; i < to; i += 1) {
    const ch = text[i]!;
    if (inComment) {
      if (ch === "\n") inComment = false;
      continue;
    }
    if (inString) {
      if (ch === "\\") i += 1;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === "#") {
      inComment = true;
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === "(" || ch === "[" || ch === "{") {
      depth += 1;
    } else if (ch === ")" || ch === "]" || ch === "}") {
      depth = Math.max(0, depth - 1);
    } else if (ch === "," && depth === 0) {
      count += 1;
    }
  }
  return count;
}

/** 去掉区间两端空白。 */
function trimSpan(text: string, from: number, to: number): SourceSpan {
  let start = from;
  let end = to;
  while (start < end && /\s/u.test(text[start]!)) start += 1;
  while (end > start && /\s/u.test(text[end - 1]!)) end -= 1;
  return { from: start, to: end };
}

/** 按顶层逗号切分实参区间。 */
function splitTopLevelArgs(text: string, from: number, to: number): SourceSpan[] {
  const spans: SourceSpan[] = [];
  let start = from;
  let depth = 0;
  let inString = false;
  let inComment = false;

  const push = (end: number) => {
    spans.push(trimSpan(text, start, end));
  };

  for (let i = from; i < to; i += 1) {
    const ch = text[i]!;
    if (inComment) {
      if (ch === "\n") inComment = false;
      continue;
    }
    if (inString) {
      if (ch === "\\") i += 1;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === "#") {
      inComment = true;
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === "(" || ch === "[" || ch === "{") {
      depth += 1;
    } else if (ch === ")" || ch === "]" || ch === "}") {
      depth = Math.max(0, depth - 1);
    } else if (ch === "," && depth === 0) {
      push(i);
      start = i + 1;
    }
  }
  push(to);
  return spans;
}

// ─────────────────────────────────────────────────────────────────────────────
// 调用上下文与签名
// ─────────────────────────────────────────────────────────────────────────────

interface Frame {
  ch: string;
  pos: number;
  close: number | null;
}

/**
 * 找到光标所在的最内层「带标识符的调用括号」。
 *
 * - 括号内的分组括号（如 `diff((x + 1), x)`）不会截断调用上下文；
 * - 用户自定义函数 `f(...)` 同样算调用，只是 entry 为 null。
 */
export function findCallContext(text: string, pos: number): CallContext | null {
  if (pos < 0 || pos > text.length) return null;

  const frames: Frame[] = [];
  const stack: Frame[] = [];
  let inString = false;
  let inComment = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (inComment) {
      if (ch === "\n") inComment = false;
      continue;
    }
    if (inString) {
      if (ch === "\\") i += 1;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === "#") {
      inComment = true;
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === "(" || ch === "[" || ch === "{") {
      const frame: Frame = { ch, pos: i, close: null };
      frames.push(frame);
      stack.push(frame);
      continue;
    }
    if (ch === ")" || ch === "]" || ch === "}") {
      const want = ch === ")" ? "(" : ch === "]" ? "[" : "{";
      if (stack.length > 0 && stack[stack.length - 1]!.ch === want) {
        const frame = stack.pop()!;
        frame.close = i;
      }
    }
  }

  let best: Frame | null = null;
  for (const frame of frames) {
    if (frame.ch !== "(") continue;
    if (!(frame.pos < pos && (frame.close === null || pos <= frame.close))) continue;
    if (identifierBefore(text, frame.pos) === null) continue;
    best = frame;
  }
  if (best === null) return null;

  const name = identifierBefore(text, best.pos)!;
  const close = best.close;
  const end = close === null ? text.length : close;
  const args = splitTopLevelArgs(text, best.pos + 1, end);
  return {
    name,
    entry: REGISTRY_INDEX.get(name) ?? null,
    open: best.pos,
    close,
    paramIndex: countTopLevelCommas(text, best.pos + 1, Math.min(pos, end)),
    args,
  };
}

/** 光标是否位于某个调用的实参列表中（用于候选排序与变量推荐）。 */
export function isInsideCallArgs(text: string, pos: number): boolean {
  return findCallContext(text, pos) !== null;
}

/**
 * 计算签名提示条需要的高亮参数位。
 *
 * 重载选择规则：优先选择「参数个数刚好容纳当前实参个数」的最短签名；
 * 实参超出所有签名时退回最后一个签名（可重复参数会停在高亮的最后一格）。
 */
export function buildSignatureHint(
  text: string,
  pos: number,
  mode: ReplMode,
): SignatureHint | null {
  const context = findCallContext(text, pos);
  if (context === null || context.entry === null) return null;
  const entry = context.entry;
  if (entry.usage !== "call") return null;
  if (entry.releasedInMode === mode) return null;

  const signatures = entry.signatures.filter((signature) => signature.params.length > 0);
  if (signatures.length === 0) return null;

  const argCount = context.paramIndex + 1;
  const fitting = signatures.filter((signature) => signature.params.length >= argCount);
  const signature =
    fitting.length > 0
      ? fitting.reduce((best, current) =>
          current.params.length < best.params.length ? current : best,
        )
      : signatures[signatures.length - 1]!;

  const activeParam = Math.min(context.paramIndex, signature.params.length - 1);
  return {
    name: entry.name,
    display: signature.display,
    params: signature.params,
    signatureIndex: entry.signatures.indexOf(signature),
    activeParam: Math.max(0, activeParam),
    course: entry.courses[0] ?? null,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 候选构造
// ─────────────────────────────────────────────────────────────────────────────

const COURSE_INDEX: ReadonlyMap<CourseTag, CourseTagDefinition> = new Map(
  COURSE_TAGS.map((course) => [course.id, course] as const),
);

/** 课程标签定义（短标签 / 色调）；未知或 null 返回 null。 */
export function courseTagDefinition(course: CourseTag | null): CourseTagDefinition | null {
  return course === null ? null : (COURSE_INDEX.get(course) ?? null);
}

/** 把 `${1:default}` 风格占位转换成候选上屏模板。 */
function snippetField(index: number, param: RegistryParam): string {
  // Optional arguments insert their *value*: `xmin=-10` would be invalid
  // ZymLang inside a positional call. Dictionary slots start as `{}` so the
  // inserted call parses before the user fills anything in.
  const fallback =
    param.defaultText ??
    (param.type === "DictExpr" ? "{}" : param.name);
  return `\${${index + 1}:${fallback}}`;
}

/**
 * 构造候选上屏模板（CodeMirror snippet 语法）。
 * 变量 / 常量与无参命令直接上屏名字；参数位按注册表顺序生成可 Tab 跳转的占位。
 */
export function buildInsertTemplate(entry: RegistryEntry): {
  insertText: string;
  paramCount: number;
} {
  const signature = entry.signatures[0];
  if (signature === undefined || signature.params.length === 0 || entry.usage === "constant") {
    return { insertText: entry.name, paramCount: 0 };
  }
  if (entry.usage === "call") {
    const fields = signature.params.map((param, index) => snippetField(index, param));
    return {
      insertText: `${entry.name}(${fields.join(", ")})`,
      paramCount: signature.params.length,
    };
  }
  const first = signature.params[0];
  if (first === undefined) return { insertText: entry.name, paramCount: 0 };
  return { insertText: `${entry.name} ${snippetField(0, first)}`, paramCount: 1 };
}

/** 扫描文本中的自由符号（排除保留字、已定义变量与用户函数）。 */
function collectFreeSymbols(
  text: string,
  variables: readonly string[],
  definedFunctions: readonly string[],
  mode: ReplMode,
): string[] {
  const masked = maskNonCode(text);
  const variableSet = new Set(variables);
  const functionSet = new Set(definedFunctions);
  const seen = new Set<string>();
  const symbols: string[] = [];

  for (const match of masked.matchAll(/[\p{L}_][\p{L}\p{N}_]*/gu)) {
    const name = match[0];
    if (/^_(?:\d+)?$/.test(name)) continue;
    const entry = REGISTRY_INDEX.get(name);
    if (entry !== undefined && entry.releasedInMode !== mode) continue;
    if (variableSet.has(name) || functionSet.has(name) || seen.has(name)) continue;
    seen.add(name);
    symbols.push(name);
  }
  return symbols;
}

function compareLabels(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * 创建候选源。
 *
 * 排序：weight 降序；同权重按 label 字典序。注册表条目的 weight 取 popularity；
 * 参数位内变量 / 自由符号会提权，保证 `diff(x^2, ` 这类位置优先给出 `x`。
 */
export function createCompletionSource(config: CompletionConfig = {}): CompletionSource {
  const includeVariables = config.includeVariables !== false;
  const matchAliases = config.matchAliases !== false;
  const limit =
    config.limit === undefined
      ? DEFAULT_COMPLETION_LIMIT
      : Math.max(0, Math.floor(config.limit));

  return (query: CompletionQuery): readonly CompletionCandidate[] => {
    if (config.disabled) return [];

    const prefixInfo = getCompletionPrefix(query.line, query.pos);
    if (prefixInfo === null) return [];
    const { prefix } = prefixInfo;
    if (prefix === "" && !query.insideCallArgs) return [];

    const lower = prefix.toLowerCase();
    const candidates: CompletionCandidate[] = [];
    const seen = new Set<string>();
    const push = (candidate: CompletionCandidate) => {
      const key = `${candidate.kind}:${candidate.label}`;
      if (seen.has(key)) return;
      seen.add(key);
      candidates.push(candidate);
    };

    if (prefix !== "") {
      for (const entry of REGISTRY) {
        if (entry.releasedInMode === query.mode) continue;

        const canonicalMatch = entry.name.toLowerCase().startsWith(lower);
        let matchedAlias: string | null = null;
        if (!canonicalMatch && matchAliases) {
          matchedAlias =
            entry.aliases.find((alias) => alias.toLowerCase().startsWith(lower)) ?? null;
        }
        if (!canonicalMatch && matchedAlias === null) continue;

        const template = buildInsertTemplate(entry);
        // 常量 / 无参命令已经完整输入时再上屏没有意义，直接收起候选。
        if (entry.name === prefix && template.paramCount === 0) continue;
        let weight = entry.popularity;
        if (query.insideCallArgs && entry.usage !== "call") weight -= 35;
        if (matchedAlias !== null) weight -= 4;

        push({
          label: entry.name,
          kind: entry.namespace,
          detail: entrySummary(entry),
          signature: entry.signatures[0]?.display ?? "",
          course: entry.courses[0] ?? null,
          weight,
          matchedAlias,
          insertText: template.insertText,
          paramCount: template.paramCount,
        });
      }
    }

    if (prefix.startsWith("_") || (prefix === "" && query.insideCallArgs)) {
      if ("_".startsWith(prefix)) {
        push({
          label: "_",
          kind: "variable",
          detail: t("editor.completion.recentOutput"),
          signature: "",
          course: null,
          weight: 125,
          matchedAlias: null,
          insertText: "_",
          paramCount: 0,
        });
      }
    }

    for (const name of query.definedFunctions) {
      if (!name.toLowerCase().startsWith(lower)) continue;
      if (prefix !== "" && name === prefix) continue;
      push({
        label: name,
        kind: "function",
        detail: t("editor.completion.userFunction"),
        signature: `${name}(...)`,
        course: null,
        weight: query.insideCallArgs ? 122 : 102,
        matchedAlias: null,
        insertText: `${name}()`,
        paramCount: 1,
      });
    }

    if (includeVariables) {
      for (const name of query.variables) {
        if (!name.toLowerCase().startsWith(lower)) continue;
        if (prefix !== "" && name === prefix) continue;
        push({
          label: name,
          kind: "variable",
          detail: t("editor.completion.definedVariable"),
          signature: "",
          course: null,
          weight: query.insideCallArgs ? 118 : 98,
          matchedAlias: null,
          insertText: name,
          paramCount: 0,
        });
      }
    }

    if (query.insideCallArgs) {
      const symbols = collectFreeSymbols(
        query.line,
        query.variables,
        query.definedFunctions,
        query.mode,
      );
      for (const name of symbols) {
        if (!name.toLowerCase().startsWith(lower)) continue;
        if (prefix !== "" && name === prefix) continue;
        push({
          label: name,
          kind: "symbol",
          detail: t("editor.completion.freeSymbol"),
          signature: "",
          course: null,
          weight: 108,
          matchedAlias: null,
          insertText: name,
          paramCount: 0,
        });
      }
    }

    candidates.sort(
      (a, b) => b.weight - a.weight || compareLabels(a.label, b.label),
    );
    return candidates.slice(0, limit);
  };
}

/** 默认候选源（无额外配置）。 */
export const defaultCompletionSource: CompletionSource = createCompletionSource();

/** 便于按名字导入的别名。 */
export const completionSource: CompletionSource = defaultCompletionSource;

export default defaultCompletionSource;
