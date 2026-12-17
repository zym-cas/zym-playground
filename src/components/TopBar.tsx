/**
 * 46px workbench bar.
 *
 * Left: sharp Zym mark + wordmark, compact 数学 / 电路 switch.
 * Right: 示例 menu, 分享, 语法速查, 变量(n), theme toggle, 清空.
 * No status pill, no decorative all-caps subtitle — only a quiet
 * "正在加载引擎…" that disappears the moment the Worker is ready.
 */

import {
  BookOpenText,
  ChevronDown,
  Eraser,
  Home,
  Languages,
  Layers,
  Moon,
  Share2,
  Sigma,
  Sun,
  Variable,
  Zap,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { SHEET_EXAMPLES } from "../examples.ts";
import { exampleDescription, exampleTitle } from "../i18n/content";
import { useI18n } from "../i18n/I18nProvider";
import { encodeShareUrl } from "../utils/share.ts";
import type { ReplMode } from "../lang/ast.ts";
import type { DrawerTab } from "../types.ts";

export interface TopBarProps {
  mode: ReplMode;
  onModeChange(mode: ReplMode): void;
  theme: "light" | "dark";
  onThemeChange(theme: "light" | "dark"): void;
  onGoHome(): void;
  engineReady: boolean;
  variableCount: number;
  activeDrawer: DrawerTab | null;
  onToggleDrawer(tab: DrawerTab | null): void;
  onPickExample(id: string): void;
  onClear(): void;
  /** 左侧笔记的完整文本，分享时编码进 URL Hash。 */
  docText: string;
}

function ZymMark() {
  return (
    <span className="zym-brand-mark" aria-hidden>
      <svg viewBox="0 0 24 24" width="14" height="14" fill="none">
        <path
          d="M6.5 6.2h11L6.5 17.8h11"
          stroke="currentColor"
          strokeWidth="2.2"
          strokeLinecap="square"
          strokeLinejoin="miter"
        />
      </svg>
    </span>
  );
}

export function TopBar({
  mode,
  onModeChange,
  theme,
  onThemeChange,
  onGoHome,
  engineReady,
  variableCount,
  activeDrawer,
  onToggleDrawer,
  onPickExample,
  onClear,
  docText,
}: TopBarProps) {
  const { t, locale, locales, setLocale } = useI18n();
  const [examplesOpen, setExamplesOpen] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [copied, setCopied] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);

  const handleShare = useCallback(async () => {
    try {
      const url = await encodeShareUrl(mode, docText);
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      // 剪贴板被拒绝（非安全上下文 / 用户禁用）时保持按钮原样。
    }
  }, [mode, docText]);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1500);
    return () => window.clearTimeout(timer);
  }, [copied]);

  useEffect(() => {
    if (!examplesOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (menuRef.current?.contains(target) || buttonRef.current?.contains(target)) return;
      setExamplesOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setExamplesOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [examplesOpen]);

  useEffect(() => {
    if (!confirmClear) return;
    const timer = window.setTimeout(() => setConfirmClear(false), 3200);
    return () => window.clearTimeout(timer);
  }, [confirmClear]);

  return (
    <header className="zym-chrome">
      <div className="mx-auto flex w-full max-w-[1320px] items-center gap-2">
        <button
          type="button"
          className="zym-brand-btn"
          title={t("topbar.homeTitle")}
          onClick={onGoHome}
        >
          <ZymMark />
          <span className="zym-brand-word">Zym</span>
        </button>

        <button
          type="button"
          className="zym-tool-btn"
          title={t("topbar.homeTitle")}
          onClick={onGoHome}
        >
          <Home aria-hidden />
          <span className="hidden lg:inline">{t("topbar.home")}</span>
        </button>

        <span className="mx-1 hidden h-5 w-px bg-line sm:block" aria-hidden />

        <div className="zym-mode-switch" role="group" aria-label={t("topbar.modeGroup")}>
          <button
            type="button"
            data-active={mode === "math"}
            data-mode="math"
            aria-pressed={mode === "math"}
            title={t("topbar.mathTitle")}
            onClick={() => onModeChange("math")}
          >
            <Sigma aria-hidden />
            {t("topbar.math")}
          </button>
          <button
            type="button"
            data-active={mode === "circuit"}
            data-mode="circuit"
            aria-pressed={mode === "circuit"}
            title={t("topbar.circuitTitle")}
            onClick={() => onModeChange("circuit")}
          >
            <Zap aria-hidden />
            {t("topbar.circuit")}
          </button>
        </div>

        <div className="ml-auto flex min-w-0 items-center gap-1">
          {!engineReady ? (
            <span className="mr-1 hidden whitespace-nowrap text-[12px] text-muted md:inline">
              {t("topbar.loading")}
            </span>
          ) : null}

          <div className="relative">
            <button
              ref={buttonRef}
              type="button"
              className="zym-tool-btn"
              aria-haspopup="menu"
              aria-expanded={examplesOpen}
              data-active={examplesOpen}
              onClick={() => setExamplesOpen((value) => !value)}
              title={t("topbar.examplesTitle")}
            >
              <Layers aria-hidden />
              <span className="hidden sm:inline">{t("topbar.examples")}</span>
              <ChevronDown
                className="hidden sm:inline"
                aria-hidden
                style={{ width: 12, height: 12 }}
              />
            </button>

            {examplesOpen ? (
              <div ref={menuRef} className="zym-menu" role="menu" aria-label={t("topbar.examplesMenu")}>
                {SHEET_EXAMPLES.map((example) => (
                  <button
                    key={example.id}
                    type="button"
                    role="menuitem"
                    className="zym-menu__item"
                    onClick={() => {
                      setExamplesOpen(false);
                      onPickExample(example.id);
                    }}
                  >
                    <span className="zym-menu__title">{exampleTitle(example)}</span>
                    <span className="zym-menu__desc">{exampleDescription(example)}</span>
                  </button>
                ))}
              </div>
            ) : null}
          </div>

          <button
            type="button"
            className="zym-tool-btn"
            data-active={activeDrawer === "courses"}
            aria-pressed={activeDrawer === "courses"}
            title={t("topbar.referenceTitle")}
            onClick={() => onToggleDrawer(activeDrawer === "courses" ? null : "courses")}
          >
            <BookOpenText aria-hidden />
            <span className="hidden md:inline">{t("topbar.reference")}</span>
          </button>

          <button
            type="button"
            className="zym-tool-btn"
            data-active={activeDrawer === "vars"}
            aria-pressed={activeDrawer === "vars"}
            title={t("topbar.variablesTitle")}
            onClick={() => onToggleDrawer(activeDrawer === "vars" ? null : "vars")}
          >
            <Variable aria-hidden />
            <span className="tabular-nums">{t("topbar.variables", { count: variableCount })}</span>
          </button>

          {locales.length > 1 ? (
            <span className="zym-tool-btn zym-locale" title={t("topbar.languageTitle")}>
              <Languages aria-hidden />
              <select
                value={locale}
                aria-label={t("topbar.language")}
                onChange={(event) => setLocale(event.target.value)}
              >
                {locales.map((item) => (
                  <option key={item.code} value={item.code}>
                    {item.name}
                  </option>
                ))}
              </select>
            </span>
          ) : null}

          <button
            type="button"
            className="zym-tool-btn"
            data-active={copied}
            aria-live="polite"
            title={t("topbar.shareTitle")}
            onClick={() => void handleShare()}
          >
            <Share2 aria-hidden />
            <span className={copied ? undefined : "hidden sm:inline"}>
              {copied ? t("topbar.shareCopied") : t("topbar.share")}
            </span>
          </button>

          <span className="mx-1 hidden h-5 w-px bg-line sm:block" aria-hidden />

          <button
            type="button"
            className="zym-tool-btn"
            aria-label={theme === "light" ? t("topbar.themeToDark") : t("topbar.themeToLight")}
            title={theme === "light" ? t("topbar.themeToDark") : t("topbar.themeToLight")}
            onClick={() => onThemeChange(theme === "light" ? "dark" : "light")}
          >
            {theme === "light" ? <Moon aria-hidden /> : <Sun aria-hidden />}
          </button>

          <button
            type="button"
            className="zym-tool-btn"
            data-active={confirmClear}
            title={confirmClear ? t("topbar.clearConfirmTitle") : t("topbar.clearTitle")}
            onClick={() => {
              if (confirmClear) {
                setConfirmClear(false);
                onClear();
                return;
              }
              setConfirmClear(true);
            }}
          >
            <Eraser aria-hidden />
            <span className={confirmClear ? "text-danger" : "hidden sm:inline"}>
              {confirmClear ? t("topbar.clearConfirm") : t("topbar.clear")}
            </span>
          </button>
        </div>
      </div>
    </header>
  );
}

export default TopBar;
