# `plot` / `bode` JIT 接入审计

审计对象：

- `vendor/zym-wasm/zym_wasm.d.ts`（`wasm-release`，wasm-bindgen 0.2.130，wasm-opt -O3）
- `${ZYM_WASM_DIR:-../zym/crates/zym-wasm}/src/`（只读审计，未修改 `../zym`）

## 1. 实际使用的数值编译 / 批量求值接口

| 接口 | 真实签名 / 用途 |
| --- | --- |
| `compile(outputs, vars, params)` | 把所有曲线融合为一个 `ZymCompiledProgram`；`vars` 是逐点输入，`params` 是逐 sweep 标量 |
| `ZymCompiledProgram.numOutputs / numVars / numParams / numInstructions` | 融合输出与布局元数据 |
| `ZymCompiledProgram.evalReal(varsFlat, nPts, params?)` | 一次性实值求值（本项目用 `compile` + session，不用它做交互） |
| `ZymCompiledProgram.evalComplex(varsInterleaved, nPts, params?)` | 一次性复值求值；用于对照验证 |
| `ZymCompiledProgram.createRealSession(nPts)` | 实值 pinned 会话 → `ZymSweepSession` |
| `ZymCompiledProgram.createComplexSoaSession(nPts)` | 复值 SoA pinned 会话（`bode`） |
| `ZymCompiledProgram.createComplexSession(nPts)` | 复值 AoS pinned 会话（当前 `bode` 使用 SoA） |
| `ZymCompiledProgram.sweepParamGrid(...)` / `emitWasm(...)` | 审计到但当前交互路径不需要 |
| `ZymSweepSession.varView(i)` / `varReView(i)` / `varImView(i)` | 每次现取的输入平面 `Float64Array` 视图 |
| `ZymSweepSession.paramsView()` | pinned 参数标量 |
| `ZymSweepSession.run()` / `runParams()` | 原地重算，不重新编译 |
| `ZymSweepSession.outView()` / `outReView()` / `outImView()` | 输出视图；调用后立即 `slice` 拷出，禁止长期缓存 |
| `ZymSweepSession.jitActive` / `setJitEnabled()` | 微 JIT 状态与开关 |
| `ZymContext.compileBatch()` | 审计到；`compile()` 的多输出融合已满足需求，未使用 |

**选择路径：** `compile()` 多输出融合 + `createRealSession()`（`plot`）/ `createComplexSoaSession()`（`bode`）+
`paramsView` / `run` / `outView` 原地重采样。没有修改 `../zym`。

## 2. `simd128` 状态与体积实测

- 原 `scripts/build-wasm.mjs` **未开启** `simd128`（无 `-C target-feature=+simd128`）。
- 已新增 opt-in：`ZYM_WASM_SIMD=1 npm run build:wasm`；同时给 `wasm-opt` 加 `--enable-simd`。
- 默认仍保持 baseline，避免要求所有浏览器支持 SIMD。

实测（同一 crate / profile / wasm-bindgen / wasm-opt -O3）：

| 构建 | raw wasm | wasm-opt 后 | 相对 baseline |
| --- | ---: | ---: | ---: |
| baseline（默认，含 LICM 修复） | 7,107,162 B | 5,787,235 B | — |
| `ZYM_WASM_SIMD=1`（含 LICM 修复） | 7,200,977 B | 5,904,165 B | **+116,930 B（+2.02%）** |

`ZYM_WASM_SIMD=1` 产物在 Node 中 `initSync` 成功，实值 `sin(x)` 1024 点微 JIT
`jitActive=true`，且修复后的 `1+a*sin(b*x)` 与解释器逐点一致。本机单次测量 `run()` p50
约 0.006 ms（baseline 约 0.026 ms）；该数字只作量级参考。兼容性：WebAssembly SIMD 需要
Chromium 91+ / Firefox 89+ / Safari 16.4+。因此默认仍不启用。

## 3. wasm 微 JIT 的正确性缺陷（已由 zym b950ad2 修复）

上游已于 **2026-12-09** 在 commit `b950ad2`（“fix(jit): key Wasm micro-JIT invariants
by SSA id, not physical slot”）修复。本项目已用修复后的 `../zym` 重新构建
`vendor/zym-wasm/`（当前 zym `f24a176`，wasm 5,787,235 B），并重新启用复频微 JIT；`bode` 的 backend 现在
是 `Zym JIT`。以下保留缺陷的根因记录，便于回归排查。

> 更正：早先记录的“复频输入平面索引偏移”是误判。用 identity 程序 `compile([s], [s], [])`
> 检查过，输入平面在 SoA/AoS/Real 三种 layout 下都逐点对应正确。`1/(1+sRC)` 看似读到
> “最后一个频点”，实际是 JIT 把 `R*C` 算成了 `1`，而 `1/(1+js)` 在 10 Hz 的值恰好
> 等于 `1/(1+jsRC)` 在 10 kHz 的值。

根因在 `crates/zym-jit/src/ir.rs` 与 `crates/zym-jit/src/wasm_codegen.rs` 的交互：

1. `ir.rs::finish()` 按**顺序执行**的 liveness 做物理槽位复用：一个值的 last use 之后，
   它的 slot 可以立即被后续值复用。
2. `wasm_codegen.rs::analyze_invariants()` 按**物理 slot** 记录“是否不变量”，
   `emit_kernel()` 把所有不变量指令**提升到循环前的 prelude**，每个 slot 只有一个
   `inv` local。
3. 提升改变了执行顺序：原本在某个非不变量指令之后才定义的不变量，会提前写进 prelude；
   如果它复用了之前某个不变量值的 slot，就把那个值覆盖了。循环体里仍按
   `plan.s*_inv` 从同一个 `inv` slot 读取“之前的不变量”，实际读到的是后写入的值。

最小复现（实值，n_pts=64，jitActive=true）：

```text
1 + a*sin(b*x)   a=2, b=3, x=2
  解释器/FlatProgram 顺序执行: 1 + 2*sin(6) = 0.44117
  wasm 微 JIT:                1 + 2*sin(4) = -0.51360   // b 被 a 覆盖
```

FlatProgram 槽位（native 审计工具打印）：

```text
0: LoadParam  dst=0  param=b
1: LoadInput  dst=1  x
2: Mul        dst=1  b*x
3: Sin        dst=1  sin(b*x)
4: LoadParam  dst=0  param=a        // b 的 last use 在 2，slot 0 被复用
5: LoadConst  dst=2  1
6: FmaAcc     dst=2  a*sin(b*x) + 1
```

wasm codegen 的 prelude 依次把 `b`、`a` 写入 **同一个 `inv[0]`**；循环体里的
`Mul dst=1 src0=0 src1=1` 读到 `inv[0]=a`，于是算成 `a*x` 而不是 `b*x`。

同样的模式还导致：

- `1 + x*R*C`（R=1000,C=1e-6,x=2）：JIT 得 `1+x=3`，正确值 `1.002`；
  `C*R` 的不变量 slot 被常量 `1` 覆盖。
- `a*sin(w*x)`：`w` 的 slot 被参数 `a` 覆盖，JIT 画出 `a*sin(a*x)`。
- 示例里的导数 `df = a*exp(-b*x)*w*cos(w*x) - a*b*exp(-b*x)*sin(w*x)`：
  `w/a/b/-1` 多个不变量 slot 复用，JIT 与解释器最大偏差约 `1.4`。
- `a*exp(-b*x)*sin(w*x)` 这一条恰好槽位分配安全，JIT 与解释器一致（本次示例的函数曲线正确）；
  但导数曲线不安全。

范围与特性：

- 同时影响 **Real** 与 **Complex** layout；SIMD 与 scalar 两条 kernel 共用 prelude
  （强制 `WebAssembly.Module` 拒绝第一个 SIMD 模块后，scalar fallback 同样复现
  `1+a*sin(b*x)` 的错误）。
- 只在 `n_pts >= 64`、`jitActive=true` 时触发；`setJitEnabled(false)` 或解释器
  (`eval_scalar` / `eval_complex`) 顺序执行是正确的。
- 触发条件不是“复数”，而是任意“不变量 slot 被后续不变量复用、且循环体仍读取旧值”
  的表达式；FMA 只能改变槽位分配，不能保证避开。
- 结论：这是 `zym-jit` wasm codegen 的正确性缺陷，不是输入/输出 layout 偏移。
  **修复后**：不变量按 SSA id 分配 local，prelude 不再按物理 slot 覆盖；上游新增
  `crates/zym-jit/tests/invariant_licm.rs` 与 `crates/zym-wasm/tests/invariant_licm.mjs`
  覆盖上述 repro。本项目在 `src/lang/__tests__/plot.test.ts` 增加了 JIT vs 解释器的
  Real/Complex parity 回归测试，并重新启用 `bode` 的复频微 JIT。

## 4. 采样耗时（Chromium，1024 点）

| 阶段 | `plot`（实值 JIT） | `bode`（复值 JIT） |
| --- | --- | --- |
| 文档求值时的初始采样（含首次 `run`） | 0.8–1.2 ms | 0.5–1.1 ms |
| 拖滑块 / 缩放时的交互重采样 p50 | **0.2 ms** | **0.2 ms** |
| 交互重采样 p90 / max | 0.3 / 0.3–0.5 ms | 0.4 / 0.5–0.7 ms |

交互重采样均在亚毫秒级；初始采样包含会话创建/首次运行，稍高但不属于交互路径。
`scripts/e2e-plot.mjs` 会在真实浏览器中重复采样并对 p50 < 1 ms 做门禁断言。

## 5. 验证记录

- `npx tsc --noEmit`：0 错误
- `npm test`：99 tests / 7 files 通过（含 T01–T14；`plot.test.ts` 覆盖 `plot3d` / `polar` / `contour` 的 64×64、80×80 网格 JIT 精度与滑块重采样）
- `npm run build`：成功
- `node scripts/e2e-plot.mjs`：通过；对齐误差 0 px、`sample-plot` 快通道、
  rAF 合并、Bode tooltip、PNG 导出、`consoleErrors: []`
- `node scripts/e2e-plotly.mjs`：通过；2D 页面零 Plotly 请求、Tier-2 懒加载 chunk、
  3D 相机锁定、polar/contour 渲染、明暗主题、PNG 导出、`consoleErrors: []`
- `node scripts/e2e-smoke.mjs` / `node scripts/e2e-zim-v2.mjs`：7/7 通过
