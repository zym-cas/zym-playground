/**
 * 编辑器模块的 props / 回调契约。
 *
 * 覆盖 SignatureBar（签名提示条）与 completionSource（输入法式候选框的
 * 数据形状）。实现分别放在 editor/SignatureBar.tsx、editor/completionSource.ts。
 */

import type { CourseTag, RegistryParam } from "../lang/registry";
import type { ReplMode } from "../lang/ast";

// ─────────────────────────────────────────────────────────────────────────────
// 签名提示条
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 当前光标处可用的签名提示。
 * activeParam 由编辑器根据光标位置计算；SignatureBar 只负责高亮第几个参数。
 */
export interface SignatureHint {
  /** 规范名，如 "diff"。 */
  name: string;
  /** 展示串，如 "diff(expr, x, n=1)"。 */
  display: string;
  /** 参数列表；顺序即 Tab 跳转顺序。 */
  params: readonly RegistryParam[];
  /** 选中签名在注册表 `signatures` 中的下标；未知函数为 undefined。 */
  signatureIndex?: number;
  /** 当前参数位（0-based）；-1 表示光标在括号外。 */
  activeParam: number;
  /** 课程标签，用于签名条着色；无课程为 null。 */
  course: CourseTag | null;
}

/** 括号内输入参数时，输入框上方的轻量签名提示条。 */
export interface SignatureBarProps {
  /** 当前签名；null 时整条隐藏。 */
  hint: SignatureHint | null;
  /** 点击某个参数名，把光标跳到对应参数位。 */
  onParamClick(index: number): void;
  /** 窄屏下只显示签名、不显示说明。 */
  compact?: boolean;
}

// ─────────────────────────────────────────────────────────────────────────────
// 候选框
// ─────────────────────────────────────────────────────────────────────────────

/** 候选条目类别。 */
export type CompletionKind = "command" | "function" | "constant" | "variable" | "symbol";

/**
 * 候选框的一行。
 * 展示顺序固定为：label + 课程小标签 + signature + detail。
 */
export interface CompletionCandidate {
  /** 上屏主文本（规范名或变量名）。 */
  label: string;
  /** 类别，决定图标 / 小标签。 */
  kind: CompletionKind;
  /** 简短中文说明（候选框第三列）。 */
  detail: string;
  /** 参数签名，如 "diff(expr, x, n=1)"；变量 / 常量为空串。 */
  signature: string;
  /** 课程小标签；命令 / 函数 / 常量可为 null。 */
  course: CourseTag | null;
  /** 常用度权重，降序排序；同权重按 label 字典序。 */
  weight: number;
  /** 通过别名命中时记录别名（如 ln、arctan）；否则 null。 */
  matchedAlias: string | null;
  /**
   * 上屏模板，CodeMirror snippet 语法：`diff(${1:expr}, ${2:x}, ${3:n=1})`。
   * 省略参数时也必须保留至少一个可跳转占位。
   */
  insertText: string;
  /** 参数位数量，供 Tab 参数跳转。 */
  paramCount: number;
}

/** 候选框的查询输入。 */
export interface CompletionQuery {
  /** 当前整行文本。 */
  line: string;
  /** 光标偏移（UTF-16）。 */
  pos: number;
  /** 当前模式。 */
  mode: ReplMode;
  /** 已定义变量名（参数位自由符号推荐）。 */
  variables: readonly string[];
  /**
   * 真正的用户自定义函数名。
   *
   * 规范没有函数定义语法，App 不传任何名字；保留该字段是为了以后真有
   * 函数定义时，候选框能把它们和普通变量区分开。
   */
  definedFunctions: readonly string[];
  /** 光标是否位于某个调用的实参列表内。 */
  insideCallArgs: boolean;
}

/** 候选框回调。 */
export interface CompletionCallbacks {
  /** 候选上屏。 */
  onAccept?(candidate: CompletionCandidate): void;
  /** Tab / 光标进入第 index 个参数位（0-based）。 */
  onParamFocus?(candidate: CompletionCandidate, index: number): void;
  /** 候选框关闭（Esc / 失焦）。 */
  onClose?(): void;
}

/** completionSource 的配置。 */
export interface CompletionConfig {
  /** 是否推荐已定义变量（默认 true）。 */
  includeVariables?: boolean;
  /** 是否按别名匹配（默认 true）。 */
  matchAliases?: boolean;
  /** 最多候选数（默认 8）。 */
  limit?: number;
  /** 运行中是否暂停候选（默认 false）。 */
  disabled?: boolean;
  /** 回调。 */
  callbacks?: CompletionCallbacks;
}

/** completionSource 的纯函数签名；返回空数组表示不弹框。 */
export type CompletionSource = (query: CompletionQuery) => readonly CompletionCandidate[];
