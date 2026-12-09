import { afterEach, describe, expect, it } from "vitest";

import {
  createTranslator,
  matchLocale,
  registerLocale,
  resetI18nForTests,
  setLocale,
  t,
  translateFor,
} from "..";
import { analyze } from "../../lang/analyzer";
import { parse } from "../../lang/parser";

afterEach(() => {
  resetI18nForTests();
});

describe("i18n runtime", () => {
  it("returns the bundled zh-CN copy", () => {
    expect(t("topbar.math")).toBe("数学");
    expect(t("result.lineAria", { line: 3 })).toBe("第 3 行的结果");
  });

  it("interpolates missing or null parameters predictably", () => {
    expect(t("result.lineAria", { line: 7 })).toContain("7");
    expect(t("result.lineAria")).toContain("{line}");
    expect(t("result.lineAria", { line: null })).toBe("第  行的结果");
  });

  it("falls back to the key, then to an explicit fallback", () => {
    expect(t("missing.key")).toBe("missing.key");
    expect(t("missing.key", undefined, "回退文案")).toBe("回退文案");
    expect(t("registry.diff.summary", undefined, "中文源文")).toBe("中文源文");
  });

  it("matches locale aliases and base languages", () => {
    expect(matchLocale("zh")).toBe("zh-CN");
    expect(matchLocale("zh_CN")).toBe("zh-CN");
    expect(matchLocale("zh-TW")).toBe("zh-CN");
    expect(matchLocale("zh-Hans-CN")).toBe("zh-CN");
    expect(matchLocale("en-US")).toBeNull();
    expect(setLocale("xx-XX")).toBe(false);
  });

  it("registers a new locale, falls back per key, and supports plurals", () => {
    const dispose = registerLocale(
      {
        code: "en-X",
        name: "Test English",
        englishName: "Test English",
        aliases: ["tlh"],
      },
      {
        "topbar.math": "Math",
        "result.lineAria": "Result on line {line}",
        "plural.items": {
          one: "{count} item",
          other: "{count} items",
        },
      },
    );

    try {
      expect(setLocale("tlh")).toBe(true);
      expect(t("topbar.math")).toBe("Math");
      // Missing in en-X: falls back to the default zh-CN catalog.
      expect(t("topbar.circuit")).toBe("电路");
      expect(createTranslator("en-X")("result.lineAria", { line: 2 })).toBe(
        "Result on line 2",
      );
      expect(t("plural.items", { count: 1 })).toBe("1 item");
      expect(t("plural.items", { count: 2 })).toBe("2 items");
    } finally {
      dispose();
    }

    expect(t("topbar.math")).toBe("数学");
  });

  it("keeps translateFor independent from the global locale", () => {
    expect(translateFor("zh-CN", "topbar.math")).toBe("数学");
  });

  it("localizes interpreter diagnostics through the global locale", () => {
    const dispose = registerLocale(
      { code: "en-Y", name: "Test English", englishName: "Test English" },
      {
        "analyzer.kind.builtinFunction": "built-in function",
        "analyzer.cannotAssign": "{name} is a {kind} and cannot be assigned",
        "analyzer.cannotAssignHint": "Use backticks to escape the name.",
      },
    );

    try {
      expect(setLocale("en-Y")).toBe(true);
      const parsed = parse("sin = 1", "math");
      const diagnostics = analyze(parsed.program, { mode: "math" });
      expect(diagnostics[0]?.message).toBe(
        "sin is a built-in function and cannot be assigned",
      );
    } finally {
      dispose();
    }
  });
});
