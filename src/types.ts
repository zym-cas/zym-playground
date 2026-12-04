/**
 * 界面层共享视图模型。
 *
 * 只放页面骨架 / 抽屉会用到的小结构；公式与求值结果类型来自
 * `engine/documentEval.ts`，不在这里重复定义。
 */

import type { CourseTagDefinition, RegistryEntry } from "./lang/registry";

export type { ReplMode } from "./lang/ast";
export type { Diagnostic, DiagnosticSeverity } from "./lang/span";
export type { VarSnapshotEntry, VarsSnapshot } from "./engine/protocol";
export type { CourseTag, RegistryEntry } from "./lang/registry";

// ─────────────────────────────────────────────────────────────────────────────
// 抽屉
// ─────────────────────────────────────────────────────────────────────────────

/** 抽屉的两个页签。 */
export type DrawerTab = "courses" | "vars";

export interface DrawerTabDefinition {
  readonly id: DrawerTab;
  readonly label: string;
}

export const DRAWER_TABS: readonly DrawerTabDefinition[] = [
  { id: "courses", label: "函数与命令" },
  { id: "vars", label: "变量与假设" },
];

/** 帮助抽屉里的一个课程分组。 */
export interface CourseSection extends CourseTagDefinition {
  /** 该课程下的条目，已按 popularity 降序、同权重按 name 排序。 */
  readonly entries: readonly RegistryEntry[];
}
