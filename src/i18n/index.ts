/**
 * 轻量 i18n 运行时。
 *
 * 设计目标：
 *   - 不引入第三方依赖，主线程与 Worker 共用同一套 `t()`；
 *   - 语言目录可增量注册，缺失词条自动回退到默认语言（zh-CN）；
 *   - 支持 `{name}` 插值与 `Intl.PluralRules` 复数形式；
 *   - 语言选择写入 localStorage，首次访问按 URL `?lang=` → 已存值 →
 *     浏览器语言 → 默认语言的顺序检测。
 *
 * Worker 没有 localStorage / document，因此所有 DOM 访问都做了守卫；
 * Worker 侧通过引擎协议显式 `setLocale()` 同步主线程的语言。
 */

import type {
  LocaleCode,
  LocaleDefinition,
  Message,
  MessageCatalog,
  MessageParams,
  Translate,
} from "./types";
import { zhCN } from "./locales/zh-CN";

export type {
  LocaleCode,
  LocaleDefinition,
  Message,
  MessageCatalog,
  MessageParams,
  Translate,
} from "./types";

export const DEFAULT_LOCALE = "zh-CN";
export const LOCALE_STORAGE_KEY = "zym-locale";
export const LOCALE_QUERY_KEY = "lang";

const catalogs = new Map<LocaleCode, MessageCatalog>();
const definitions = new Map<LocaleCode, LocaleDefinition>();
const listeners = new Set<(locale: LocaleCode) => void>();
const pluralRules = new Map<LocaleCode, Intl.PluralRules>();

let currentLocale: LocaleCode = DEFAULT_LOCALE;
let initialized = false;

/**
 * 注册一个语言；同 code 重复注册会覆盖目录。
 *
 * @returns 取消注册函数（测试与热插拔语言包使用）；当前语言若被移除会回退到默认语言。
 */
export function registerLocale(
  definition: LocaleDefinition,
  catalog: MessageCatalog,
): () => void {
  definitions.set(definition.code, definition);
  catalogs.set(definition.code, catalog);
  pluralRules.delete(definition.code);
  return () => {
    definitions.delete(definition.code);
    catalogs.delete(definition.code);
    pluralRules.delete(definition.code);
    if (currentLocale === definition.code) {
      currentLocale = DEFAULT_LOCALE;
      applyDocumentLocale();
      for (const listener of listeners) listener(currentLocale);
    }
  };
}

registerLocale(
  {
    code: "zh-CN",
    name: "简体中文",
    englishName: "Simplified Chinese",
    aliases: ["zh", "zh-Hans"],
  },
  zhCN,
);

/** 已注册语言，按定义顺序；语言切换器直接消费。 */
export function getAvailableLocales(): readonly LocaleDefinition[] {
  return [...definitions.values()];
}

export function getLocaleDefinition(code: LocaleCode): LocaleDefinition | undefined {
  return definitions.get(code);
}

export function getLocale(): LocaleCode {
  return currentLocale;
}

/**
 * 把任意标签解析成已注册语言。
 *
 * 支持大小写 / `_` 差异、显式别名与逐级去子标签（`zh-CN-x-private` → `zh-CN`），
 * 最后按主语言前缀匹配（`zh-TW` → 已注册的 `zh-CN`）。无法匹配返回 null。
 */
export function matchLocale(tag: string | null | undefined): LocaleCode | null {
  if (tag === null || tag === undefined) return null;
  const normalized = normalizeTag(tag);
  if (normalized === "") return null;

  const exact = findByTag(normalized);
  if (exact !== null) return exact;

  // 逐级去掉子标签，处理 `zh-CN-x-private` / `en-US-POSIX` 这类值。
  const parts = normalized.split("-");
  while (parts.length > 1) {
    parts.pop();
    const candidate = findByTag(parts.join("-"));
    if (candidate !== null) return candidate;
  }

  // 主语言前缀：浏览器偏好 `zh-TW` 而项目只提供 `zh-CN` 时仍然可读。
  const base = normalized.split("-")[0]!;
  for (const definition of definitions.values()) {
    if (normalizeTag(definition.code).split("-")[0] === base) return definition.code;
    if (definition.aliases?.some((alias) => normalizeTag(alias).split("-")[0] === base)) {
      return definition.code;
    }
  }
  return null;
}

function findByTag(normalized: string): LocaleCode | null {
  for (const definition of definitions.values()) {
    if (normalizeTag(definition.code) === normalized) return definition.code;
    if (definition.aliases?.some((alias) => normalizeTag(alias) === normalized)) {
      return definition.code;
    }
  }
  return null;
}

function normalizeTag(tag: string): string {
  return tag.trim().replace(/_/g, "-").toLowerCase();
}

/** 首次访问时的语言检测；不写 localStorage。 */
export function detectLocale(): LocaleCode {
  const fromQuery = readQueryLocale();
  if (fromQuery !== null) return fromQuery;

  const stored = matchLocale(readStorage(LOCALE_STORAGE_KEY));
  if (stored !== null) return stored;

  const languages =
    typeof navigator !== "undefined"
      ? (navigator.languages ?? [navigator.language])
      : [];
  for (const language of languages) {
    const matched = matchLocale(language);
    if (matched !== null) return matched;
  }
  return DEFAULT_LOCALE;
}

/**
 * 应用启动时调用一次：检测语言并同步到 `<html lang>` / `dir`。
 * 之后的语言切换走 `setLocale()`。
 */
export function initI18n(): LocaleCode {
  if (initialized) return currentLocale;
  initialized = true;
  const detected = detectLocale();
  currentLocale = detected;
  applyDocumentLocale();
  return detected;
}

/**
 * 切换语言。
 *
 * @param persist 是否为用户主动选择（写入 localStorage）；启动检测传 false。
 * @returns 标签是否被识别为已注册语言。
 */
export function setLocale(
  code: string,
  options: { readonly persist?: boolean } = {},
): boolean {
  const resolved = matchLocale(code);
  if (resolved === null) return false;

  const changed = resolved !== currentLocale;
  currentLocale = resolved;
  applyDocumentLocale();

  if (options.persist === true) writeStorage(LOCALE_STORAGE_KEY, resolved);
  if (changed) {
    for (const listener of listeners) listener(resolved);
  }
  return true;
}

/** 订阅语言变化；返回取消订阅函数。 */
export function subscribeLocale(listener: (locale: LocaleCode) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** 当前的全局翻译函数（主线程 / Worker 通用）。 */
export const t: Translate = (key, params, fallback) =>
  translateFor(currentLocale, key, params, fallback);

/** 生成绑定到指定语言的翻译函数，供 React 组件在重渲染后使用。 */
export function createTranslator(locale: LocaleCode): Translate {
  return (key, params, fallback) => translateFor(locale, key, params, fallback);
}

/** 翻译核心：当前语言 → 默认语言 → 显式 fallback → key。 */
export function translateFor(
  locale: LocaleCode,
  key: string,
  params?: MessageParams,
  fallback?: string,
): string {
  const message =
    lookup(locale, key) ??
    (locale === DEFAULT_LOCALE ? undefined : lookup(DEFAULT_LOCALE, key));

  if (message === undefined) return interpolate(fallback ?? key, params);
  if (typeof message === "string") return interpolate(message, params);

  const count = params?.count;
  const form = selectPlural(locale, typeof count === "number" ? count : 1);
  return interpolate(message[form] ?? message.other, params);
}

function lookup(locale: LocaleCode, key: string): Message | undefined {
  const catalog = catalogs.get(locale);
  if (catalog === undefined) return undefined;
  return Object.prototype.hasOwnProperty.call(catalog, key) ? catalog[key] : undefined;
}

function selectPlural(locale: LocaleCode, count: number): Intl.LDMLPluralRule {
  try {
    let rules = pluralRules.get(locale);
    if (rules === undefined) {
      rules = new Intl.PluralRules(locale);
      pluralRules.set(locale, rules);
    }
    return rules.select(count);
  } catch {
    return count === 1 ? "one" : "other";
  }
}

function interpolate(template: string, params?: MessageParams): string {
  if (params === undefined || !template.includes("{")) return template;
  return template.replace(/\{(\w+)\}/g, (match, name: string) => {
    if (!Object.prototype.hasOwnProperty.call(params, name)) return match;
    const value = params[name];
    return value === null || value === undefined ? "" : String(value);
  });
}

function applyDocumentLocale(): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  const definition = definitions.get(currentLocale);
  root.lang = currentLocale;
  root.dir = definition?.direction ?? "ltr";
}

function readQueryLocale(): LocaleCode | null {
  if (typeof window === "undefined") return null;
  try {
    const params = new URLSearchParams(window.location.search);
    return matchLocale(params.get(LOCALE_QUERY_KEY));
  } catch {
    return null;
  }
}

function readStorage(key: string): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // 隐私模式 / 配额不足：只在内存中生效。
  }
}

/** 仅供测试：恢复默认语言与初始化状态。 */
export function resetI18nForTests(): void {
  currentLocale = DEFAULT_LOCALE;
  initialized = false;
  listeners.clear();
  applyDocumentLocale();
}
