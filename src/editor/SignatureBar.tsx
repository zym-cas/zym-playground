/**
 * 括号内输入参数时，输入框上方的轻量签名提示条。
 *
 * 只负责展示与点击；activeParam 由 LiveSheet 根据光标位置计算，
 * 点击参数名时把 index 交给 LiveSheet 的 focusParam(index)。
 */

import { Fragment } from "react";

import { courseShortLabel, paramHint } from "../i18n/content";
import { useI18n } from "../i18n/I18nProvider";
import { REGISTRY_INDEX, type RegistryParam } from "../lang/registry";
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
  const { t } = useI18n();
  if (hint === null) return null;

  const course = courseTagDefinition(hint.course);
  const active =
    hint.activeParam >= 0 && hint.activeParam < hint.params.length
      ? hint.params[hint.activeParam]
      : undefined;
  const entry = REGISTRY_INDEX.get(hint.name);
  const activeHint =
    active === undefined
      ? undefined
      : entry !== undefined && hint.signatureIndex !== undefined
        ? paramHint(entry, hint.signatureIndex, hint.activeParam)
        : active.hint;

  return (
    <div
      className={`zym-signature${compact ? " is-compact" : ""}`}
      data-course={course?.id}
      title={hint.display}
      role="group"
      aria-label={t("signature.aria", { name: hint.name })}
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
              title={
                entry !== undefined && hint.signatureIndex !== undefined
                  ? paramHint(entry, hint.signatureIndex, index)
                  : param.hint
              }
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
          {courseShortLabel(course)}
        </span>
      ) : null}

      {!compact && activeHint !== undefined ? (
        <span className="zym-signature__hint">{activeHint}</span>
      ) : null}
    </div>
  );
}

export default SignatureBar;
