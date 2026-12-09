# 绘图渲染器插件

绘图拆成三层：

1. **计算**：`src/engine/zymAdapter.ts` 在 Worker 内用 Zym JIT 编译 `vars + params`，采样
   `PlotSamplePayload`；主线程永远不碰表达式或 Wasm 句柄。
2. **外壳**：`src/components/plot/PlotCard.tsx` 负责图例、参数滑块、`samplePlot` 的 rAF
   合并、重置/导出、微指标和 `ResizeObserver` 对齐。
3. **渲染器**：`src/components/plot/rendererRegistry.ts` 把 `PlotType` 映射到
   `RendererComponent`。

## 新增 `smith` / `nyquist` / `vector_field`

1. 在 `src/lang/types.ts` 扩展 `PlotType` 与对应的 `PlotSamplePayload`（尽量用
   `Float64Array` / 扁平行主序网格）。
2. 在 `src/lang/registry.ts` 加命令与签名；在 `zymAdapter.ts` 里编译并实现 `samplePlot`
   分支（复用 `createPlotValue`、参数提取与 `writePlotParams`）。
3. 新建 `src/components/plot/renderers/PlotlyXxxRenderer.tsx`，实现
   `RendererProps`（`plot`、`data`、`width`、`domain`、`resetToken`、`dark`），
   通过 `PlotlyHost` 调 `Plotly.react`，并在 `layout`/`scene`/`polar` 中设置
   `uirevision = \`${plotId}:${resetToken}\``，滑块更新即可保留用户视角。
4. 在 `rendererRegistry.ts` 注册一行；Tier-1 Canvas 渲染器不需要 Plotly。
5. 为 `plotSamplePayload` 的新 transfer 字段在 `src/engine/zym.worker.ts` 的
   `plotTransferables` 中登记（`Float64Array.buffer`）。

`RendererProps` 契约见 `src/components/plot/types.ts`；Tier-1 渲染器可以调用
`onDomain` 触发重采样，Tier-2 渲染器自己管理 Plotly 的相机/坐标轴缩放。
