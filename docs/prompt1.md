# Task: 构建 Zym Playground 宣传与交互体验网页（Vite + React 19 + CodeMirror 6 + KaTeX + zym-wasm）

请在本项目目录中从零搭建 **Zym Playground** 前端网页：一款面向广大学生的、简洁亲和、具设计感与物理微动效的纯浏览器符号计算 REPL 与轻量化宣传页，底层通过 Web Worker 接入 `zym-wasm`。

---

## 0. 必读规范与环境审计（写代码前先执行）

1. **先完整阅读项目内的两份规范文档**（如不在根目录，请先定位其路径并通读）：
   - `zym-REPL-syntax_v1.0.md`：REPL 词法、四类命名空间与冲突标红规则、行级 EBNF、运算符优先级、内置命令全表、求值语义与边界约定。
   - `web-design.md`：暖白点阵演算纸视觉体系、配色与 CSS Tokens、单栏居中布局、课程化助手抽屉、物理弹簧微动效与 Bento 宣传区设计。
   - **严格遵循这两份文档的全部约定，不要擅自改回极客黑底终端风格，也不要发明文档之外的冲突语法。**

2. **审计 `zym-wasm` 源码与产物（禁止猜测导出签名）**：
   - 使用可配置路径变量：`ZYM_WASM_DIR="${ZYM_WASM_DIR:-../zym/crates/zym-wasm}"`（在文档、脚本和 `vite.config.ts` 中均支持通过 `ZYM_WASM_DIR` 覆盖前缀）。
   - 检查 `$ZYM_WASM_DIR/src/{lib,context,expr,matrix,error}.rs` 以及已有构建产物中的 `.d.ts`，逐一核实 `ZymContext`、`ZymExpr`、`ZymMatrix`、`ZymIntMatrix` 的真实 JS/TS 方法名、参数顺序与返回类型。
   - 检查 `$ZYM_WASM_DIR` 下是否存在面向浏览器的 `--target web` 产物（查看 `package.json` 或胶水代码，注意不要误把 `--target nodejs` 的产物直接打包进浏览器！）。
   - 如果缺少 `--target web` 产物，请在不破坏 `$ZYM_WASM_DIR` 原有文件的前提下，编写脚本 `scripts/build-wasm.mjs`（或 `npm run build:wasm`），从 `$ZYM_WASM_DIR` 构建 `--target web`（`release` 模式）并输出到本项目本地目录 `./vendor/zym-wasm/`（同时将 `./vendor/zym-wasm/` 加入 `.gitignore`，并在 README 中写明构建命令）。
   - **严禁修改 `../zym` 中的核心引擎源码**；若核对时发现某个规范里的次要命令在 `zym-wasm` 尚未暴露，请在 `zymAdapter.ts` 中优雅降级并返回清晰提示，在最终报告中单独列出缺失清单供我确认，不要静默造假结果。

---

## 1. 技术栈与配置约束

- **框架与样式**：Vite + React 19 + TypeScript + Tailwind CSS v4 + `lucide-react`
- **动效**：`motion`（`motion/react`，用于模式切换 `layoutId` 弹性滑块、结果卡片 `<AnimatePresence>` 浮现、抽屉滑入、冲突轻晃）
- **编辑器**：CodeMirror 6（按需引入 `@codemirror/state`, `@codemirror/view`, `@codemirror/commands`, `@codemirror/autocomplete`, `@codemirror/lint`, `@codemirror/language`）
- **公式渲染**：`katex`（纯同步渲染，确保输入实时预览零闪烁）
- **测试**：`vitest`（用于 REPL 解析器、标红器与注册表单元测试）
- **`vite.config.ts` 要求**：
  - 读取 `process.env.ZYM_WASM_DIR`（默认 `../zym/crates/zym-wasm`），优先解析本地 `./vendor/zym-wasm`（或 `$ZYM_WASM_DIR/pkg-web`），配置 `worker: { format: "es" }`、`optimizeDeps: { exclude: ["zym-wasm"] }` 以及必要的 `server.fs.allow`。
  - 确保最终 `npm run build` 产出纯静态文件，不依赖 `COOP`/`COEP` 响应头，可直接部署到 Cloudflare Pages / Vercel / GitHub Pages。

---

## 2. 推荐目录结构

```text
.
├── index.html
├── package.json
├── vite.config.ts
├── scripts/
│   └── build-wasm.mjs              # 从 ZYM_WASM_DIR 构建 --target web 到 ./vendor/zym-wasm
├── vendor/zym-wasm/                # 构建产物（gitignore）
└── src/
    ├── main.tsx
    ├── App.tsx                     # 顶栏 + 居中单栏暖白演算纸 + 底部 Bento 宣传区
    ├── styles/
    │   ├── tokens.css              # web-design.md 全部 Design Tokens、点阵纸、数学/电路换肤与关键帧
    │   └── editor.css              # 覆写 CodeMirror 6 默认外观与悬浮白卡候选框样式
    ├── repl/
    │   ├── registry.ts             # 【唯一真源】按 zym-REPL-syntax_v1.0.md 定义命令/函数/常量/课程标签/中文释义/别名
    │   ├── parser.ts               # 行级语句切分、注释剥离、括号配对续行判断、meta/assume/assign/列表矩阵/嵌套调用 AST
    │   ├── linter.ts               # 四类命名空间实时冲突校验（红线报错 + x(...) 隐式乘黄线提示）
    │   └── __tests__/              # parser / linter / registry 单元测试
    ├── engine/
    │   ├── protocol.ts             # 主线程 <-> Worker 类型安全消息协议
    │   ├── zymAdapter.ts           # 薄适配层：严格对接审计到的 zym-wasm 真实 API
    │   ├── zym.worker.ts           # 持久化 ZymContext + vars 环境表 + preview 快通道 + evalLine 通道
    │   └── workerClient.ts         # Promise 调度、1.5s 超时取消（terminate + 静默重放有效历史恢复环境）
    ├── editor/
    │   ├── ReplInput.tsx           # CodeMirror 6 封装：去行号、智能续行、↑/↓ 翻历史（不与候选框冲突）
    │   ├── completionSource.ts     # 输入法式候选框：前缀/别名匹配 + 已定义变量 + 参数位自由符号推荐 + Tab 参数跳转
    │   └── SignatureBar.tsx        # 括号内输入参数时的顶部轻量签名提示条（高亮当前参数位）
    └── components/
        ├── TopBar.tsx              # Logo + 引擎就绪呼吸灯 + 数学/电路 layoutId 弹性滑块 + 抽屉触发胶囊
        ├── HistoryCard.tsx         # 只读历史演算卡（序号、输入串、拉回按钮、KaTeX 大公式、复制 LaTeX、快捷操作胶囊）
        ├── LivePreview.tsx         # 输入框下方的无抖动展开实时 KaTeX 预览区（grid-template-rows 过渡）
        ├── EmptyState.tsx          # 零压迫欢迎语 + 5 枚可点击“自动打字演示”示例胶囊
        ├── HelperDrawer.tsx        # 右侧磨砂玻璃滑出抽屉：按课程分组速查（高数/线代/方程与化简/电路）+ 当前变量与假设表
        └── BentoShowcase.tsx       # 首屏下方的 3 张极简宣传卡片与克制页脚

```

---

## 3. 核心交互与语义红线（逐项落实）

1. **REPL 求值语义（严格对齐 `zym-REPL-syntax_v1.0.md`）**：
* 免声明符号；支持 `_` 与 `_1` / `_2` / ... 历史引用（只读）；支持 `=` 赋值与 `==` 方程区分。
* 支持 `reset` / `clear` / `vars` / `del` / `mode math|circuit` / `help` / `assume` / `unassume`。
* 及早绑定（Eager Binding）：`f = x^2 + 1` 后再 `x = 3` 不反向改 `f`；`x = x + 1` 合法；当绑定变量进入求导/积分/极限等绑定变量位时给出友好中文报错。
* 输入纯表达式只做规范化，不擅自触发昂贵的 `expand`/`factor`；非初等积分/极限诚实展示惰性 LaTeX 并附浅灰说明。
* **安全遵循 `zym-wasm` 所有权规范**：所有二元操作保证不意外释放/置空仍在 `vars` 中的 `ZymExpr` 句柄；切换模式或 `reset` 时正确释放旧对象/重建 `ZymContext`。


2. **输入法式候选框 + 冲突标红 + 双 KaTeX**：
* 输入 `s` 时立即弹出圆角白卡候选框，按常用度排序，显示函数名 + 柔和课程小标签 + 参数签名 + 简短中文说明；支持 `↑`/`↓` 选词、`Tab`/`Enter` 上屏并定位到第一个参数位、`Tab` 在参数间跳转。
* 保留字赋值（`sin = 1`、`pi = 3`、`diff = x`）与裸函数名（`sin * x`）实时标红并配友好中文 Tooltip；`x(y+1)`（`x` 非已知函数）实时标黄提醒改写 `x * (y+1)`。
* 存在红线冲突仍按回车时，输入框触发 `gentleNudge` 轻量水平微晃，并在下方滑出浅粉提示条。
* 输入态防抖 `60ms` 走 Worker `preview` 快通道渲染浅灰 KaTeX；回车求值后新结果卡执行 `resultBloom` 浮现动效，提供醒目的 `复制 LaTeX` 按钮（点击变绿 `✓ 已复制`）与快捷追问胶囊（点击自动填入并执行如 `factor(_2)`）。


3. **视觉与动效（严格对齐 `web-design.md`）**：
* 默认暖白点阵演算纸 `#FAF9F6`，主体单栏居中 `max-width: 780px`；首屏即算，无白屏 Loading（Wasm 在后台 Worker 静默初始化，顶栏小灯指示就绪状态）。
* 历史记录严格只读，每条历史卡提供“拉回输入行”按钮复制到最底部输入框修改重算。
* 数学模式（靛蓝 `#4F46E5`）与电路模式（暖橙 `#F97316`）一键切换，整页主题色与 `mode circuit`（开启 `||` 并联与释放 `i`）同步联动。



---

## 4. 验证与交付门禁

完成后请逐项运行并汇报结果：

1. `npm run build:wasm`（确认 `--target web` 成功生成且未破坏 `$ZYM_WASM_DIR` 原有文件）；
2. `npm test`（`vitest` 覆盖 `parser.ts`、`linter.ts`、`registry.ts` 核心用例：赋值/方程区分、冲突标红、隐式乘黄线、括号续行、嵌套调用与矩阵字面量）；
3. `npx tsc --noEmit`（**0 类型错误**）；
4. `npm run build`（**0 构建错误**，汇报产物体积与 `.wasm` gzip/raw 大小）；
5. 启动本地 dev/preview 服务进行端到端冒烟验证（至少验证：实时预览、`integrate(x*sin(x), x)`、`diff(_, x)`、`assume x > 0` + `refine(sqrt(x^2))`、电路模式 `fold_parallel(R1*R2/(R1+R2))`、冲突标红轻晃、`reset` 清空会话），汇报真实运行结果与任何 `zym-wasm` API 缺口清单。
