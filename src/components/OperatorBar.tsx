/**
 * 38px math shortcut strip under the sheet.
 *
 * Every button inserts a snippet at the CodeMirror cursor and keeps the caret
 * in the first parameter slot (Tab jumps to the next one). The `||` button is
 * highlighted only in circuit mode, where the operator is meaningful.
 */

import { useI18n } from "../i18n/I18nProvider";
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
  { id: "plot", label: "plot()", template: "plot(${1:sin(x)}, ${2:x}, ${3:-10}, ${4:10})" },
  { id: "bode", label: "bode()", template: "bode(${1:1/(1 + s*R*C)}, ${2:s}, ${3:10}, ${4:1e6}, ${5:{R: 1000, C: 1e-6}})" },
  { id: "plot3d", label: "plot3d()", template: "plot3d(${1:sin(sqrt(x^2 + y^2))}, ${2:x}, ${3:y})" },
  { id: "polar", label: "polar()", template: "polar(${1:1 + a*cos(3*theta)}, ${2:theta}, ${3:0}, ${4:2*pi})" },
  { id: "contour", label: "contour()", template: "contour(${1:x^2 - y^2}, ${2:x}, ${3:y})" },
];

const IS_MAC =
  typeof navigator !== "undefined" && /mac|iphone|ipad/i.test(navigator.userAgent);

export function OperatorBar({ mode, elapsedMs, onInsert, onOpenReference }: OperatorBarProps) {
  const { t } = useI18n();

  return (
    <footer className="zym-operator" aria-label={t("operator.aria")}>
      <div className="mx-auto flex w-full max-w-[1320px] items-center gap-1.5">
        <span className="hidden shrink-0 pr-1 font-ui text-[12px] font-medium text-muted lg:inline">
          {t("operator.caption")}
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
                    ? t("operator.parallelOn")
                    : t("operator.parallelOff")
                  : t("operator.insert", { label: operator.label })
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
            title={t("operator.elapsedTitle")}
          >
            {elapsedMs === null ? "— ms" : `${Math.max(1, Math.round(elapsedMs))} ms`}
          </span>
          <button
            type="button"
            onClick={onOpenReference}
            className="hidden items-center gap-1 font-ui text-[12px] text-muted transition-colors hover:text-ink sm:inline-flex"
            title={t("operator.referenceTitle")}
          >
            <kbd className="rounded-[4px] border border-line bg-editor px-1 py-px font-mono text-[11px] leading-none">
              {IS_MAC ? "⌘" : "Ctrl"}+K
            </kbd>
            {t("operator.reference")}
          </button>
        </span>
      </div>
    </footer>
  );
}

export default OperatorBar;
