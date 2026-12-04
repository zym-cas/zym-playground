/**
 * 展示组件的 props 契约。
 * 写组件的人只看这里，写 App 的人也只按这里传参。
 */

import type {
  CourseSection,
  DrawerTab,
  RegistryEntry,
  VarsSnapshot,
} from "../types";

/** 右侧滑出抽屉：语法速查 + 变量与假设表。 */
export interface HelperDrawerProps {
  /** 是否展开。 */
  open: boolean;
  /** 当前页签。 */
  activeTab: DrawerTab;
  /** 点击页签。 */
  onTabChange(tab: DrawerTab): void;
  /** 关闭抽屉（遮罩 / Esc）。 */
  onClose(): void;
  /** 课程分组，已含排序后的条目。 */
  sections: readonly CourseSection[];
  /** 当前整页文档的变量与假设快照。 */
  vars: VarsSnapshot;
  /** 点击条目：插入到左侧编辑器光标处。 */
  onInsertEntry(entry: RegistryEntry): void;
  /** 窄屏全屏模式。 */
  compact?: boolean;
}
