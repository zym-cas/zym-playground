/**
 * 括号内输入参数时，输入框上方的轻量签名提示条。
 *
 * 只负责展示与点击；activeParam 由 LiveSheet 根据光标位置计算，
 * 点击参数名时把 index 交给 LiveSheet 的 focusParam(index)。
 */

import { Fragment } from "react";

import type { RegistryParam } from "../lang/registry";
import { courseTagDefinition } from "./completionSource";
import type { SignatureBarProps } from "./props";

import "../styles/editor.css";

/** 参数展示文本：可选带默认值、可重复加省略号。 */
function paramLabel(param: RegistryParam): string {
  const prefix = param.variadic ? "..." : "";
  if (param.optional && param.defaultText !== undefined) {
    return `${prefix}${param.name}=${param.defaultText}`;
  }
  return `${prefix}${param.name}`;
}

/** 顶部轻量签名提示条；hint 为 null 时不渲染。 */
export function SignatureBar({ hint, onParamClick, compact = false }: SignatureBarProps) {
  if (hint === null) return null;

  const course = courseTagDefinition(hint.course);
  const active =
    hint.activeParam >= 0 && hint.activeParam < hint.params.length
      ? hint.params[hint.activeParam]
      : undefined;

  return (
    <div
      className={`zym-signature${compact ? " is-compact" : ""}`}
      data-course={course?.id}
      title={hint.display}
      role="group"
      aria-label={`${hint.name} 的签名`}
    >
      <span className="zym-signature__name">{hint.name}</span>
      <span className="zym-signature__paren" aria-hidden="true">
        (
      </span>
      <span className="zym-signature__params">
        {hint.params.map((param, index) => (
          <Fragment key={`${param.name}-${index}`}>
            {index > 0 ? (
              <span className="zym-signature__comma" aria-hidden="true">
                ,{" "}
              </span>
            ) : null}
            <button
              type="button"
              className={`zym-signature__param${index === hint.activeParam ? " is-active" : ""}`}
              title={param.hint}
              aria-current={index === hint.activeParam ? "true" : undefined}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => onParamClick(index)}
            >
              {paramLabel(param)}
            </button>
          </Fragment>
        ))}
      </span>
      <span className="zym-signature__paren" aria-hidden="true">
        )
      </span>

      {course !== null ? (
        <span className="zym-course-tag" data-course={course.id}>
          {course.shortLabel}
        </span>
      ) : null}

      {!compact && active !== undefined ? (
        <span className="zym-signature__hint">{active.hint}</span>
      ) : null}
    </div>
  );
}

export default SignatureBar;
