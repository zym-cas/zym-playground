/**
 * 极简分享链接编解码（零外部依赖）。
 *
 * 载荷是一段纯字符串：`"m\n" + text`（数学模式）或 `"c\n" + text`（电路模式）。
 * 序列化后放进 URL Hash：`#s=<标志>.<base64url>`。
 *
 *   标志 `1` —— 原始 UTF-8 字节经 `deflate-raw` 压缩；
 *   标志 `0` —— 未压缩（环境不支持 `CompressionStream`，或压缩后反而更长）。
 *
 * Base64URL 去掉了 `=` 填充，并换掉 `+/`，可以直接放进 URL 而不必再转义。
 * 解码侧对任何异常（截断、非法字符、解压失败、UTF-8 损坏）都返回 `null`，
 * 绝不向调用方抛异常。
 */

export type ShareMode = "math" | "circuit";

export interface SharePayload {
  readonly mode: ShareMode;
  readonly text: string;
}

/** Hash 中的固定前缀；链接形如 `https://host/path#s=1.xxx`。 */
const HASH_PREFIX = "#s=";

/** 载荷首行的模式字符。 */
const MODE_TAG: Readonly<Record<ShareMode, string>> = {
  math: "m",
  circuit: "c",
};

function supportsTransformStreams(): boolean {
  return (
    typeof CompressionStream === "function" &&
    typeof DecompressionStream === "function"
  );
}

/** Uint8Array → 无填充 Base64URL。分块拼接，避免大文档撑爆调用栈。 */
function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const chunk = bytes.subarray(offset, offset + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/u, "");
}

/** 无填充 Base64URL → Uint8Array；非法输入由 `atob` 抛错，交给调用方捕获。 */
function fromBase64Url(token: string): Uint8Array {
  if (token.length === 0 || !/^[A-Za-z0-9_-]+$/u.test(token)) {
    throw new Error("invalid base64url payload");
  }
  const base64 = token.replace(/-/g, "+").replace(/_/g, "/");
  const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

/** 用 Web Streams 把字节过一遍压缩 / 解压变换。 */
async function runTransform(
  bytes: Uint8Array,
  transform: CompressionStream | DecompressionStream,
): Promise<Uint8Array> {
  // 复制成独立缓冲区，避免把 SharedArrayBuffer 视图交给 Blob。
  const stream = new Blob([new Uint8Array(bytes)]).stream().pipeThrough(transform);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function deflateRaw(bytes: Uint8Array): Promise<Uint8Array> {
  return runTransform(bytes, new CompressionStream("deflate-raw"));
}

function inflateRaw(bytes: Uint8Array): Promise<Uint8Array> {
  return runTransform(bytes, new DecompressionStream("deflate-raw"));
}

/**
 * 把整页笔记编码为可复制的绝对链接。
 *
 * 返回 `${location.origin}${location.pathname}#s=${token}`；在没有 `location`
 * 的环境（如单元测试）里退化为只有 Hash 的相对形式。
 */
export async function encodeShareUrl(mode: ShareMode, text: string): Promise<string> {
  const payload = `${MODE_TAG[mode]}\n${text}`;
  const raw = new TextEncoder().encode(payload);

  let compressed: Uint8Array | null = null;
  if (supportsTransformStreams()) {
    try {
      compressed = await deflateRaw(raw);
    } catch {
      // 某些旧引擎声明了 CompressionStream 却不认 deflate-raw：直接降级。
      compressed = null;
    }
  }

  const token =
    compressed !== null && compressed.length < raw.length
      ? `1.${toBase64Url(compressed)}`
      : `0.${toBase64Url(raw)}`;

  const base =
    typeof location === "undefined" ? "" : `${location.origin}${location.pathname}`;
  return `${base}${HASH_PREFIX}${token}`;
}

/**
 * 从 URL Hash 还原模式与笔记文本；不是有效分享链接时返回 `null`。
 *
 * 接受 `#s=...` 或包含它的完整 URL，便于测试与直接粘贴链接。
 */
export async function decodeShareHash(hash: string): Promise<SharePayload | null> {
  try {
    const start = hash.indexOf(HASH_PREFIX);
    if (start < 0) return null;

    const token = hash.slice(start + HASH_PREFIX.length);
    const dot = token.indexOf(".");
    if (dot <= 0) return null;

    const flag = token.slice(0, dot);
    const body = token.slice(dot + 1);
    if (body.length === 0) return null;

    const bytes = fromBase64Url(body);
    let raw: Uint8Array;
    if (flag === "1") {
      if (!supportsTransformStreams()) return null;
      raw = await inflateRaw(bytes);
    } else if (flag === "0") {
      raw = bytes;
    } else {
      return null;
    }

    const payload = new TextDecoder("utf-8", { fatal: true }).decode(raw);
    if (payload.startsWith("m\n")) return { mode: "math", text: payload.slice(2) };
    if (payload.startsWith("c\n")) return { mode: "circuit", text: payload.slice(2) };
    return null;
  } catch {
    // 截断、非法字符、解压失败、非法 UTF-8 —— 一律视为无效链接。
    return null;
  }
}
