/**
 * “内容型”文案的本地化入口。
 *
 * 注册表说明、参数提示、示例源码以原文件中的中文为源；目标语言目录只需
 * 提供同名 key 即可覆盖，未提供时自动回退到中文。这样新增语言时不必复制
 * 相同的长文本，也不会让两处中文各自漂移。
 */

import type { RegistryEntry } from "../lang/registry";
import type { CourseTagDefinition } from "../lang/registry";
import type { SheetExample } from "../examples";
import { t } from "./index";

export function courseLabel(course: CourseTagDefinition): string {
  return t(`course.${course.id}.label`, undefined, course.label);
}

export function courseShortLabel(course: CourseTagDefinition): string {
  return t(`course.${course.id}.shortLabel`, undefined, course.shortLabel);
}

export function entrySummary(entry: RegistryEntry): string {
  return t(`registry.${entry.name}.summary`, undefined, entry.summary);
}

export function signatureSummary(
  entry: RegistryEntry,
  signatureIndex: number,
): string | undefined {
  const signature = entry.signatures[signatureIndex];
  if (signature === undefined) return undefined;
  return t(
    `registry.${entry.name}.signature.${signatureIndex}.summary`,
    undefined,
    signature.summary,
  );
}

/** 参数提示；`signatureIndex` 用于区分同名重载里的同名参数。 */
export function paramHint(
  entry: RegistryEntry,
  signatureIndex: number,
  paramIndex: number,
): string {
  const param = entry.signatures[signatureIndex]?.params[paramIndex];
  if (param === undefined) return "";
  return t(
    `registry.${entry.name}.signature.${signatureIndex}.param.${param.name}.hint`,
    undefined,
    param.hint,
  );
}

export function entryLimitations(entry: RegistryEntry): readonly string[] {
  if (entry.limitations === undefined) return [];
  return entry.limitations.map((limitation, index) =>
    t(`registry.${entry.name}.limitation.${index}`, undefined, limitation),
  );
}

export function entryEngineNote(entry: RegistryEntry): string | undefined {
  if (entry.engineNote === undefined) return undefined;
  return t(`registry.${entry.name}.engineNote`, undefined, entry.engineNote);
}

export function exampleTitle(example: SheetExample): string {
  return t(`example.${example.id}.title`, undefined, example.title);
}

export function exampleDescription(example: SheetExample): string {
  return t(`example.${example.id}.description`, undefined, example.description);
}

export function exampleSource(example: SheetExample): string {
  return t(`example.${example.id}.source`, undefined, example.source);
}

export function starterSheet(source: string): string {
  return t("example.starter.source", undefined, source);
}
