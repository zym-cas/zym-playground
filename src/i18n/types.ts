/**
 * i18n 的类型契约。
 *
 * 词条值是纯字符串（可带 `{name}` 插值占位），或按 `Intl.PluralRules`
 * 分类的复数形式对象。目录以扁平 key 存放，key 使用 `命名空间.名称` 的
 * 形式，便于按文件 / 功能搜索。
 */

export type LocaleCode = string;

export interface LocaleDefinition {
  /** BCP 47 标签，如 `zh-CN`、`en-US`。 */
  readonly code: LocaleCode;
  /** 该语言的自称，显示在语言切换器里。 */
  readonly name: string;
  /** 英文名，供日志与未来的设置页使用。 */
  readonly englishName: string;
  /** 书写方向；默认 ltr。 */
  readonly direction?: "ltr" | "rtl";
  /** 额外匹配的标签，如 `zh`、`zh-Hans`。 */
  readonly aliases?: readonly string[];
}

export type MessageParams = Readonly<
  Record<string, string | number | boolean | null | undefined>
>;

/** `Intl.PluralRules` 的分类集合；`other` 必填，其余按语言补充。 */
export type PluralForms = Partial<Record<Intl.LDMLPluralRule, string>> & {
  readonly other: string;
};

export type Message = string | PluralForms;

/**
 * 一个语言的词条表。
 *
 * 允许只覆盖部分 key（值为 `undefined` 的条目等同缺失），便于增量翻译；
 * 未覆盖的 key 自动回退默认语言或调用方给的 fallback。
 */
export type MessageCatalog = Readonly<Record<string, Message | undefined>>;

/**
 * 翻译函数。
 *
 * - `params` 中的 `{name}` 会被替换成对应值；
 * - 含数字 `count` 且词条是 `PluralForms` 时按当前语言的复数规则取词条；
 * - 当前语言、默认语言都缺词条时使用 `fallback`，最后才回退到 key。
 *   `fallback` 让注册表 / 示例这类“内容型”文案可以继续以中文为源，
 *   未来只需在目标语言目录里补同名 key。
 */
export type Translate = (
  key: string,
  params?: MessageParams,
  fallback?: string,
) => string;
