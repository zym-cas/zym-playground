/**
 * 46px workbench bar.
 *
 * Left: sharp Zym mark + wordmark, compact 数学 / 电路 switch.
 * Right: 示例 menu, 语法速查, 变量(n), theme toggle, 清空.
 * No status pill, no decorative all-caps subtitle — only a quiet
 * "正在加载引擎…" that disappears the moment the Worker is ready.
 */

import {
  BookOpenText,
  ChevronDown,
  Eraser,
  Layers,
  Moon,
  Sigma,
  Sun,
  Variable,
  Zap,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { SHEET_EXAMPLES } from "../examples.ts";
import type { ReplMode } from "../lang/ast.ts";
import type { DrawerTab } from "../types.ts";

export interface TopBarProps {
  mode: ReplMode;
  onModeChange(mode: ReplMode): void;
  theme: "light" | "dark";
  onThemeChange(theme: "light" | "dark"): void;
  engineReady: boolean;
  variableCount: number;
  activeDrawer: DrawerTab | null;
  onToggleDrawer(tab: DrawerTab | null): void;
  onPickExample(id: string): void;
  onClear(): void;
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
  engineReady,
  variableCount,
  activeDrawer,
  onToggleDrawer,
  onPickExample,
  onClear,
}: TopBarProps) {
  const [examplesOpen, setExamplesOpen] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);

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
        <div className="flex flex-none items-center gap-2 pr-1">
          <ZymMark />
          <span className="zym-brand-word">Zym</span>
        </div>

        <span className="mx-1 hidden h-5 w-px bg-line sm:block" aria-hidden />

        <div className="zym-mode-switch" role="group" aria-label="演算模式">
          <button
            type="button"
            data-active={mode === "math"}
            data-mode="math"
            aria-pressed={mode === "math"}
            title="i 为虚数单位，|| 为逻辑或"
            onClick={() => onModeChange("math")}
          >
            <Sigma aria-hidden />
            数学
          </button>
          <button
            type="button"
            data-active={mode === "circuit"}
            data-mode="circuit"
            aria-pressed={mode === "circuit"}
            title="|| 启用为并联运算符，i 释放为电流符号"
            onClick={() => onModeChange("circuit")}
          >
            <Zap aria-hidden />
            电路
          </button>
        </div>

        <div className="ml-auto flex min-w-0 items-center gap-1">
          {!engineReady ? (
            <span className="mr-1 hidden whitespace-nowrap text-[12px] text-muted md:inline">
              正在加载引擎…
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
              title="载入一份多行演算示例"
            >
              <Layers aria-hidden />
              <span className="hidden sm:inline">示例</span>
              <ChevronDown
                className="hidden sm:inline"
                aria-hidden
                style={{ width: 12, height: 12 }}
              />
            </button>

            {examplesOpen ? (
              <div ref={menuRef} className="zym-menu" role="menu" aria-label="示例演算本">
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
                    <span className="zym-menu__title">{example.title}</span>
                    <span className="zym-menu__desc">{example.description}</span>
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
            title="语法速查 · Ctrl/⌘+K"
            onClick={() => onToggleDrawer(activeDrawer === "courses" ? null : "courses")}
          >
            <BookOpenText aria-hidden />
            <span className="hidden md:inline">语法速查</span>
          </button>

          <button
            type="button"
            className="zym-tool-btn"
            data-active={activeDrawer === "vars"}
            aria-pressed={activeDrawer === "vars"}
            title="当前文档的变量与假设"
            onClick={() => onToggleDrawer(activeDrawer === "vars" ? null : "vars")}
          >
            <Variable aria-hidden />
            <span className="tabular-nums">变量({variableCount})</span>
          </button>

          <span className="mx-1 hidden h-5 w-px bg-line sm:block" aria-hidden />

          <button
            type="button"
            className="zym-tool-btn"
            aria-label={theme === "light" ? "切换到暗色模式" : "切换到浅色模式"}
            title={theme === "light" ? "切换到暗色模式" : "切换到浅色模式"}
            onClick={() => onThemeChange(theme === "light" ? "dark" : "light")}
          >
            {theme === "light" ? <Moon aria-hidden /> : <Sun aria-hidden />}
          </button>

          <button
            type="button"
            className="zym-tool-btn"
            data-active={confirmClear}
            title={confirmClear ? "再次点击确认清空整张演算纸" : "清空整张演算纸"}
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
              {confirmClear ? "确认清空" : "清空"}
            </span>
          </button>
        </div>
      </div>
    </header>
  );
}

export default TopBar;
