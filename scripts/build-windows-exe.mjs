#!/usr/bin/env node
/**
 * 把 dist/ 的静态产物嵌入一个纯 Go 启动器，交叉编译成单个 Windows exe。
 *
 * 产物：dist-windows/ZymPlayground.exe
 * 运行时只在 127.0.0.1 上起一个临时静态服务，并用默认浏览器打开页面；
 * exe 旁边不需要任何附属文件。
 *
 * 用法：
 *   npm run build:win
 *   # 或跳过前端构建、直接打包当前 dist/
 *   node scripts/build-windows-exe.mjs
 *
 * 可选环境变量：
 *   GO                  go 可执行文件（默认 go）
 *   GOARCH_WIN          目标架构（默认 amd64）
 *   ZYM_KEEP_WEBROOT=1  保留暂存的 packaging/windows-launcher/webroot/
 */

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, mkdir, readFile, rm, stat } from "node:fs/promises";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const LAUNCHER_DIR = path.join(ROOT, "packaging", "windows-launcher");
const WEBROOT_DIR = path.join(LAUNCHER_DIR, "webroot");
const DIST_DIR = path.join(ROOT, "dist");
const OUT_DIR = path.join(ROOT, "dist-windows");
const GOARCH_WIN = process.env.GOARCH_WIN ?? "amd64";
const OUT_FILE = path.join(OUT_DIR, "ZymPlayground.exe");

function fail(message) {
  throw new Error(message);
}

async function main() {
  const pkg = JSON.parse(await readFile(path.join(ROOT, "package.json"), "utf8"));

  try {
    await stat(path.join(DIST_DIR, "index.html"));
  } catch {
    fail("dist/index.html 不存在。请先运行 npm run build。");
  }

  const assets = await readFile(path.join(DIST_DIR, "index.html"), "utf8");
  if (!assets.includes('id="root"')) {
    fail("dist/index.html 看起来不是 Vite 生产产物。请重新运行 npm run build。");
  }

  await rm(WEBROOT_DIR, { recursive: true, force: true });
  await mkdir(WEBROOT_DIR, { recursive: true });
  await cp(DIST_DIR, WEBROOT_DIR, { recursive: true });

  await rm(OUT_DIR, { recursive: true, force: true });
  await mkdir(OUT_DIR, { recursive: true });

  const ldflags = [
    "-s",
    "-w",
    "-H=windowsgui",
    `-X main.version=${pkg.version ?? "dev"}`,
  ].join(" ");

  const args = [
    "build",
    "-trimpath",
    "-buildvcs=false",
    "-ldflags",
    ldflags,
    "-o",
    OUT_FILE,
    ".",
  ];

  console.log(`[exe] go build → ${path.relative(ROOT, OUT_FILE)} (windows/${GOARCH_WIN})`);
  execFileSync(process.env.GO ?? "go", args, {
    cwd: LAUNCHER_DIR,
    env: {
      ...process.env,
      GOOS: "windows",
      GOARCH: GOARCH_WIN,
      CGO_ENABLED: "0",
    },
    stdio: "inherit",
  });

  const info = await stat(OUT_FILE);
  const digest = createHash("sha256")
    .update(await readFile(OUT_FILE))
    .digest("hex");
  const mib = (info.size / 1024 / 1024).toFixed(2);

  console.log(`[exe] 完成：${path.relative(ROOT, OUT_FILE)}`);
  console.log(`[exe] 大小：${mib} MiB`);
  console.log(`[exe] SHA-256：${digest}`);

  if (process.env.ZYM_KEEP_WEBROOT !== "1") {
    await rm(WEBROOT_DIR, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(`[exe] 构建失败：${error.message}`);
  process.exitCode = 1;
});
