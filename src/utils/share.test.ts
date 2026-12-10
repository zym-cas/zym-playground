/**
 * 分享链接编解码的轻量单测：不启动浏览器、不加载 wasm，
 * 只覆盖载荷格式、压缩/未压缩两条路径以及损坏输入的兜底行为。
 */

import { afterEach, describe, expect, it, vi } from "vitest";

import { decodeShareHash, encodeShareUrl } from "./share";

/** 从 encodeShareUrl 的返回值里取出 `#s=` 之后的 token。 */
function tokenOf(url: string): string {
  const index = url.indexOf("#s=");
  return index < 0 ? "" : url.slice(index + 3);
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("share encode/decode", () => {
  it("短文本走未压缩的 0. 分支，并在数学模式下往返", async () => {
    const url = await encodeShareUrl("math", "1+1");

    // 压缩对极短载荷只会增加开销，编码器应自动选未压缩格式。
    expect(tokenOf(url).startsWith("0.")).toBe(true);
    await expect(decodeShareHash(`#s=${tokenOf(url)}`)).resolves.toEqual({
      mode: "math",
      text: "1+1",
    });
  });

  it("长重复文本走 deflate-raw 的 1. 分支，并在电路模式下往返", async () => {
    const text = "R1 || R2 => 2Ω\n".repeat(200);
    const url = await encodeShareUrl("circuit", text);

    expect(tokenOf(url).startsWith("1.")).toBe(true);
    await expect(decodeShareHash(`#s=${tokenOf(url)}`)).resolves.toEqual({
      mode: "circuit",
      text,
    });
  });

  it("保留中文、换行、引号与 emoji，空文本也能往返", async () => {
    const cases = [
      { mode: "math" as const, text: "设 f(x) = x² + 1\n求 f(2) = 5 ✓" },
      { mode: "circuit" as const, text: "并联：R1 || R2\n\"引号\" 与 emoji 🔌" },
      { mode: "math" as const, text: "" },
    ];

    for (const item of cases) {
      const url = await encodeShareUrl(item.mode, item.text);
      await expect(decodeShareHash(new URL(url, "https://example.test/").hash)).resolves.toEqual(
        item,
      );
    }
  });

  it("拼出 current origin + pathname 的绝对链接", async () => {
    vi.stubGlobal("location", {
      origin: "https://zym.example",
      pathname: "/playground/index.html",
    });

    const url = await encodeShareUrl("math", "x=1");
    expect(url.startsWith("https://zym.example/playground/index.html#s=")).toBe(true);
  });

  it("对损坏或非分享 hash 一律返回 null", async () => {
    const broken = [
      "",
      "#",
      "#s=",
      "#s=1.",
      "#s=0.",
      "#s=2.bWF0aA",
      "#s=0.%%%%",
      "#s=1.not-a-deflate-stream",
      "https://example.test/#other=1",
    ];

    for (const hash of broken) {
      await expect(decodeShareHash(hash)).resolves.toBeNull();
    }
  });

  it("压缩载荷被截断时返回 null 而不是抛异常", async () => {
    const url = await encodeShareUrl("math", "很长的推导 ".repeat(300));
    const token = tokenOf(url);
    expect(token.startsWith("1.")).toBe(true);

    const truncated = `#s=${token.slice(0, 10)}`;
    await expect(decodeShareHash(truncated)).resolves.toBeNull();
  });

  it("正文首行不是 m/c 时返回 null", async () => {
    // "x\nhello" 是合法 base64url 载荷，但模式字符无效。
    const raw = new TextEncoder().encode("x\nhello");
    const binary = String.fromCharCode(...raw);
    const token = btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/u, "");

    await expect(decodeShareHash(`#s=0.${token}`)).resolves.toBeNull();
  });
});
