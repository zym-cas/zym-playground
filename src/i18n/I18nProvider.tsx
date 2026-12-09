/**
 * React 接入层：语言状态、`t()` 与文档级元信息同步。
 *
 * 组件用 `useI18n()` 取得 `t`、当前语言与可用语言。语言变化会触发
 * Provider 重渲染，并同步 `<html lang>`（由 i18n 运行时负责）以及
 * `document.title` / description / Open Graph 元信息。
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";

import {
  createTranslator,
  getAvailableLocales,
  getLocale,
  initI18n,
  setLocale as setGlobalLocale,
  subscribeLocale,
} from "./index";
import type { LocaleCode, LocaleDefinition, Translate } from "./types";

export interface I18nContextValue {
  readonly locale: LocaleCode;
  readonly locales: readonly LocaleDefinition[];
  /** 切换语言；选择会写入 localStorage。未知语言会被忽略。 */
  setLocale(code: string): void;
  readonly t: Translate;
}

const I18nContext = createContext<I18nContextValue | null>(null);

export interface I18nProviderProps {
  readonly children: ReactNode;
}

export function I18nProvider({ children }: I18nProviderProps) {
  // 首次渲染前完成语言检测；initI18n 幂等，main.tsx 也可以提前调用。
  const [locale, setLocaleState] = useState<LocaleCode>(() => initI18n());

  useEffect(() => subscribeLocale(setLocaleState), []);

  const setLocale = useCallback((code: string) => {
    setGlobalLocale(code, { persist: true });
  }, []);

  const t = useMemo(() => createTranslator(locale), [locale]);
  const locales = useMemo(() => getAvailableLocales(), []);

  useEffect(() => {
    applyDocumentMeta(t);
  }, [locale, t]);

  const value = useMemo<I18nContextValue>(
    () => ({ locale, locales, setLocale, t }),
    [locale, locales, setLocale, t],
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  const context = useContext(I18nContext);
  if (context === null) {
    throw new Error("useI18n() must be used inside <I18nProvider>.");
  }
  return context;
}

/** 当前语言；Provider 外调用返回运行时检测到的值。 */
export function useLocale(): LocaleCode {
  return useContext(I18nContext)?.locale ?? getLocale();
}

function applyDocumentMeta(t: Translate): void {
  if (typeof document === "undefined") return;

  document.title = t("meta.title");

  setMeta("description", t("meta.description"));
  setMeta("keywords", t("meta.keywords"), "name");
  setMeta("og:title", t("meta.ogTitle"), "property");
  setMeta("og:description", t("meta.ogDescription"), "property");
}

function setMeta(name: string, content: string, attribute: "name" | "property" = "name"): void {
  const selector = `meta[${attribute}="${name}"]`;
  const element = document.querySelector(selector);
  if (element !== null) element.setAttribute("content", content);
}
