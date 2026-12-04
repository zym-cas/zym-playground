/**
 * 38px math shortcut strip under the sheet.
 *
 * Every button inserts a snippet at the CodeMirror cursor and keeps the caret
 * in the first parameter slot (Tab jumps to the next one). The `||` button is
 * highlighted only in circuit mode, where the operator is meaningful.
 */

import type { ReplMode } from "../lang/ast.ts";

export interface OperatorBarProps {
  mode: ReplMode;
  elapsedMs: number | null;
  onInsert(template: string): void;
  onOpenReference(): void;
}

interface Operator {
  readonly id: string;
  readonly label: string;
  readonly template: string;
  readonly circuit?: boolean;
}

const OPERATORS: readonly Operator[] = [
  { id: "pi", label: "π", template: "pi" },
  { id: "sqrt", label: "√", template: "sqrt(${1:})" },
  { id: "pow", label: "^", template: "^" },
  { id: "eq", label: "==", template: "==" },
  { id: "parallel", label: "||", template: "||", circuit: true },
  { id: "diff", label: "diff( , x)", template: "diff(${1:}, ${2:x})" },
  { id: "integrate", label: "integrate( , x)", template: "integrate(${1:}, ${2:x})" },
  { id: "solve", label: "solve( , x)", template: "solve(${1:}, ${2:x})" },
  { id: "matrix", label: "[[ , ], [ , ]]", template: "[[${1:a}, ${2:b}], [${3:c}, ${4:d}]]" },
];

const IS_MAC =
  typeof navigator !== "undefined" && /mac|iphone|ipad/i.test(navigator.userAgent);

export function OperatorBar({ mode, elapsedMs, onInsert, onOpenReference }: OperatorBarProps) {
  return (
    <footer className="zym-operator" aria-label="快捷算符">
      <div className="mx-auto flex w-full max-w-[1320px] items-center gap-1.5">
        <span className="hidden shrink-0 pr-1 font-ui text-[12px] font-medium text-muted lg:inline">
          快捷算符
        </span>

        {OPERATORS.map((operator, index) => (
          <span key={operator.id} className="contents">
            {index === 5 ? <span className="zym-op-divider" aria-hidden /> : null}
            <button
              type="button"
              className="zym-op-btn"
              data-circuit={operator.circuit === true}
              data-mode-active={mode === "circuit"}
              title={
                operator.circuit === true
                  ? mode === "circuit"
                    ? "并联运算符 R1 || R2"
                    : "并联运算符（切到电路模式后生效）"
                  : `插入 ${operator.label}`
              }
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => onInsert(operator.template)}
            >
              {operator.label}
            </button>
          </span>
        ))}

        <span className="ml-auto flex shrink-0 items-center gap-3 pl-3">
          <span
            className="font-mono text-[12px] tabular-nums text-muted"
            title="当前整页文档的总求值耗时"
          >
            {elapsedMs === null ? "— ms" : `${Math.max(1, Math.round(elapsedMs))} ms`}
          </span>
          <button
            type="button"
            onClick={onOpenReference}
            className="hidden items-center gap-1 font-ui text-[12px] text-muted transition-colors hover:text-ink sm:inline-flex"
            title="打开语法速查"
          >
            <kbd className="rounded-[4px] border border-line bg-editor px-1 py-px font-mono text-[11px] leading-none">
              {IS_MAC ? "⌘" : "Ctrl"}+K
            </kbd>
            速查
          </button>
        </span>
      </div>
    </footer>
  );
}

export default OperatorBar;
