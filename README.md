# Zym Playground

**左右实时对照的浏览器演算本**（Soulver / Numi 模式）—— 左边写多行算式，右边逐行实时出
教材级排版的 KaTeX 结果；改任意一行，整页自顶向下联动重算。输入
`eq1 = x + y == 10`、`sol = solve_system([eq1, eq2], [x, y])` 或
`expand_parallel(a || b || c)`，右侧就会在对应行给出公式，点击即可复制 LaTeX。

计算内核是 [Zym](https://github.com/ToddZZF/zym)（纯 Rust 符号计算库）编译出的
WebAssembly，通过 Web Worker 在**你自己的浏览器里**运行：不上传题目、不排队、不限次数。

**在线试用：** <https://zym-cas.github.io/zym-playground/>

---

## 技术栈

- Vite + React 19 + TypeScript（strict）
- Tailwind CSS v4（`src/styles/tokens.css` 里的明快低饱和桌面配色 token）
- CodeMirror 6（多行演算本、输入法式候选框、参数签名浮条、左右行对齐占位）
- KaTeX（同步渲染，零闪烁）
- `motion/react`（抽屉滑出、结果浮现）
- `zym-wasm`（Rust → `wasm32-unknown-unknown`，`wasm-bindgen --target web`）

## 快速开始

**环境要求**

- Node.js **22.12+**（Vite 8 与 Vitest 5 的要求；`npm` 随 Node 一起安装）
- Rust 工具链 + `wasm32-unknown-unknown` target
- `wasm-bindgen` CLI **0.2.130**（必须与 `zym-wasm` 的 crate pin 完全一致）
- 可选：`wasm-opt`（Binaryen），有则自动 `-O3` 压缩，没有则发布未优化版本

```bash
npm install
npm run build:wasm   # 从 ZYM_WASM_DIR 构建 --target web 产物到 vendor/zym-wasm/
npm run dev          # http://localhost:5173
```

> `npm run dev` / `npm run build` / `npm test` 都需要 `vendor/zym-wasm/` 已存在；
> 这个目录是构建产物，不进版本库（原因见下文）。

## npm 脚本

| 命令 | 作用 |
| --- | --- |
| `npm run build:wasm` | `cargo build --profile wasm-release`（回退 `release`）→ `wasm-bindgen --target web` → 可选 `wasm-opt -O3`，输出 `vendor/zym-wasm/` |
| `npm run dev` | Vite 开发服务器（HMR） |
| `npm run build` | `tsc --noEmit` + Vite 生产构建，产物在 `dist/`（纯静态文件） |
| `npm run preview` | 本地预览 `dist/` |
| `npm test` | Vitest（`vitest run`）：词法 / Pratt 解析、静态分析、v2.0 T01–T14 一致性套件、文档块切分 / 整页联动求值与 wasm 产物契约 |
| `npm run typecheck` | 只跑 `tsc --noEmit` |

## wasm 构建：`npm run build:wasm`

`scripts/build-wasm.mjs` 只读取 `$ZYM_WASM_DIR`，**不写入 zym 仓库**，也不会修改它的
`Cargo.lock`：

- `CARGO_TARGET_DIR` 固定为项目内的 `.cargo-target/`（可用 `ZYM_CARGO_TARGET_DIR` 覆盖）；
- cargo 以 `--locked` 运行；
- 产物先在 `.cargo-target/wasm-web-staging/` 里生成并校验，最后整体替换 `vendor/zym-wasm/`；
- 脚本会拒绝把输出写进 `ZYM_WASM_DIR` 内部。

### 覆盖上游路径

`ZYM_WASM_DIR` 默认是 `../zym/crates/zym-wasm`。两种模块都支持覆盖：

```bash
# 构建脚本
ZYM_WASM_DIR=/path/to/zym/crates/zym-wasm npm run build:wasm

# Vite（开发 / 生产构建）也会读取同一个变量
ZYM_WASM_DIR=/path/to/zym/crates/zym-wasm npm run dev
```

解析顺序（见 `vite.config.ts`）：

1. 本项目的 `vendor/zym-wasm/`（`npm run build:wasm` 的产物）；
2. `$ZYM_WASM_DIR/pkg-web/`（如果你已有外部构建好的 web 包）。

### 其他可覆盖变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `ZYM_WASM_DIR` | `../zym/crates/zym-wasm` | `zym-wasm` crate 目录 |
| `ZYM_WASM_OUT_DIR` | `vendor/zym-wasm` | 发布目录 |
| `ZYM_CARGO_TARGET_DIR` | `.cargo-target` | cargo target 目录（项目内） |
| `ZYM_CARGO_PROFILE` | `wasm-release` | OOM 时脚本会自动回退 `release` |
| `ZYM_WASM_BINDGEN` | 自动查找 | 必须是 `0.2.130` |
| `ZYM_WASM_OPT` / `ZYM_SKIP_WASM_OPT=1` | 自动查找 | `none` 或 `1` 可跳过压缩 |
| `ZYM_NO_RUSTC_BOOTSTRAP=1` | 未设置 | 关闭旧 rustc 的 `never_type` 兼容开关 |

`wasm-bindgen` 会在 `$ZYM_WASM_BINDGEN` → `.tools/bin/` → wasm-pack 缓存 → `PATH` 中查找，
并校验版本；版本不一致会直接失败，避免 JS 胶水与 Rust ABI 不匹配。

### 为什么 `vendor/zym-wasm/` 被 gitignore

`vendor/zym-wasm/` 是**生成物**，不是源码：

- 它是与上游 crate、Rust 版本和 `wasm-bindgen` CLI 版本强绑定的二进制；
- `.wasm` 有数 MB，提交进 Git 会让仓库膨胀，也容易和源码不同步；
- 任何时候都可以用同一份 `ZYM_WASM_DIR` 重新生成；构建信息（profile、wasm-bindgen
  版本、压缩前后字节数）写在 `vendor/zym-wasm/build-info.json` 里，便于排查。

因此 CI / 部署环境需要先跑 `npm run build:wasm`（并安装 Rust 工具链），或者由构建流水线
提供等价的预构建步骤。当前产物的 wasm 经 `wasm-opt -O3` 后约 **4.35 MiB**（4.56 MB），
未压缩时约 5.41 MiB（5.67 MB）。

## 目录结构

```text
src/
├── App.tsx                 # 46px 顶栏 + 左右演算本 + 38px 快捷算符条 + localStorage
├── components/             # TopBar / Sheet（左右对齐、拖拽与窄屏结果层）/
│                           # ResultPane / OperatorBar / HelperDrawer 与共享 UI 小工具
├── editor/                 # LiveSheet（CodeMirror 多行文档）、候选框、签名提示、
│                           # alignment（行内边距占位）、measure（同步测量）
├── engine/                 # zymAdapter / Worker / protocol / documentEval / EngineClient
├── lang/                   # 纯语言核：词法、Pratt parser、静态分析、类型归约、
│                           # 运算符分派、求值器、LaTeX 渲染、docBlocks、唯一注册表
└── styles/                 # tokens.css（明快低饱和双主题）/ editor.css / sheet.css
```

视觉 token 以 `src/styles/tokens.css` 为准（`docs/web-design.md` 为改版前的历史设计稿），
语言与运行时契约见 `docs/zym-lang-spec_v2.0.md`。

## 测试

```bash
npm test
```

覆盖：v2.0 Pratt 绑定力与隐式乘法、`E105`–`E107` / `E201`–`E203` / `W201` 静态诊断、
一等方程 / 矩阵 / 字典 / 词法闭包 / `circuit` 模式，以及 §10 的 T01–T14 端到端验收矩阵
（T01–T06 直接驱动真实的 `vendor/zym-wasm`，不是 mock）。

浏览器冒烟（需先 `npm run build` 并启动 `vite preview`）：

```bash
node scripts/e2e-smoke.mjs     # 7 项 UI 冒烟：实时结果 / 积分 / _ / assume / 电路 / 冲突 / 清空
node scripts/e2e-zim-v2.mjs    # v2.0 验收会话：方程组、矩阵、闭包、电路与诊断
```

两个脚本共用 `scripts/sheet-e2e.mjs`——演算本的 DOM 选择器、整页替换输入与
“第 N 行的结果”等待逻辑都集中在那里；UI 改结构时只需更新该文件。

## 部署

`npm run build` 产出纯静态 `dist/`。解压即用，**不需要 `COOP` / `COEP` 响应头**：

- wasm 是单线程构建，不依赖 `SharedArrayBuffer`；
- 胶水代码通过 `fetch` + `WebAssembly.instantiateStreaming` 加载 `.wasm`，由普通静态托管即可；
- 服务器只需要把 `.wasm` 以 `application/wasm` 提供（Cloudflare Pages / Vercel / GitHub Pages 默认如此）。

### Cloudflare Pages

- Build command：`npm run build:wasm && npm run build`
- Output directory：`dist`
- 构建镜像需要 Rust、`wasm32-unknown-unknown` 与 `wasm-bindgen` 0.2.130；若镜像里没有，
  在构建命令前自行安装，或在 CI 中预构建 `vendor/zym-wasm/` 后再执行 `npm run build`。

### Vercel

- Framework preset：Vite
- Build command：`npm run build:wasm && npm run build`
- Output directory：`dist`
- 同样需要在构建环境里准备 Rust / wasm-bindgen（或用预构建产物）。

### GitHub Pages（本仓库自动部署）

推送到 `main` 后，`.github/workflows/deploy-pages.yml` 会自动：

1. 浅克隆 [`zym-cas/zym`](https://github.com/zym-cas/zym)，用 `wasm-bindgen` 0.2.130
   构建 `vendor/zym-wasm/`，再用 Binaryen 的 `wasm-opt -O3` 压缩 wasm；
2. 以 `ZYM_BASE=/zym-playground/` 运行 `npm run build`；
3. 通过 `actions/upload-pages-artifact` → `actions/deploy-pages` 发布 `dist/`。

线上地址：<https://zym-cas.github.io/zym-playground/>。

手动复现时，`vite.config.ts` 会读取 `ZYM_BASE` 设置子路径，先 `npm run build:wasm`
再 `npm run build`，最后把 `dist/` 发布到任意静态托管即可。

子路径部署时，`index.html` 里的图标与资源都由 Vite 按 `base` 重写；wasm 的 `?url`
导入也会自动带上前缀。

## 已知边界

- 规范里 `rank` / `transpose` / `nullspace` / `ask` 四个命令在 `zym-wasm` 侧尚未暴露；
  输入时会在结果卡里收到清晰的「尚未在浏览器引擎中开放」提示，不会伪造结果。
- `solve` 的等式与方程组走 `expr.solve` / `solveSystem`；规范 §4.4 的不等式示例
  （`solve(x^2 < 4, x)`）依赖 `solve_inequality`，而 `zym-wasm` 尚未暴露该入口，
  因此 `!=` / `<` / `<=` / `>` / `>=` 会在运行时明确返回 `not-implemented`，不猜测答案。
- `assume` 目前只有 `positive` / `real` 能真正写入 wasm；其余谓词保留在 REPL 会话层，
  结果卡会诚实标注「部分假设仅在会话层生效」。`even` / `odd` 等互斥谓词在会话层
  按 zym-core 的规则先拒收冲突（例如同时声明 even 与 odd）。
- `factor_list` 按规范返回 `(单位, [(因子, 重数)])`：multiplicity 0 的单位因子单独
  放在第一位，不再渲染成 `(单位)^0`。
- 非初等积分 / 极限按 Zym 的诚实语义保留惰性符号形式，并附一行浅灰说明。

## 隐私

题目、输入与结果都只存在于当前标签页的 Worker 内存里；页面不发送计算请求，也不上传输入。
刷新页面即清空会话。
