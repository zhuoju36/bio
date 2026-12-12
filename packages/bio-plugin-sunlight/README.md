# `@building-in-one/bio-plugin-sunlight`

建筑方案日照分析插件（[ADR-0064](../../docs/adr/0064-arch-scheme-sunlight-analysis.md) M1 + M2）。

## 装到哪

**只**通过官方 addon `@building-in-one/bio-bundle-addon-sunlight` 叠加到
`arch-scheme`；`modeling`（纯三维建模）、`cad-only`、`struct`、`bim` 都不装。
`examples/bio-demo-web/src/profile-bundle.test.ts` 用真实 addon 钉住"不泄漏"。

## M1 提供什么

| 贡献 | 位置 |
|---|---|
| 「日照」Ribbon 页签（`order: 95`） | `client/index.js` |
| `sunlight.toggle` / `.now` / `.date` / `.shadow` | `client/index.js` |
| 「日照参数」面板（右栏 `analysis`） | `client/panel.js` |
| 方向光（`castShadow`）+ 太阳轨迹 `LineSegments` + 太阳小球 | `client/scene-provider.js` |
| 太阳位置天文算法（PSA 低精度，±0.1°） | `client/solar-position.js` |
| 一天轨迹采样（单位方向向量） | `client/sun-path.js` |

## M2 提供什么（累计日照）

| 贡献 | 位置 |
|---|---|
| 「累计日照」面板（右栏 `analysis`，时间窗/步长/采样上限/执行/取消/进度/摘要/colorbar） | `client/analysis-panel.js` |
| 三角形 BVH（中位分裂）+ Möller–Trumbore，含暴力参考实现 | `client/analysis/bvh.js` |
| 采样点选取（顶点去重 + 均匀跨步；水平网格模式给 M3 预留） | `client/analysis/sampling.js` |
| 逐点逐时刻累计日照分钟数（epsilon 自遮挡偏移、地平线以下记 0） | `client/analysis/accumulate.js` |
| 时间窗 → 单位太阳方向序列（主线程算，worker 不再算天文） | `client/analysis/sun-samples.js` |
| WebWorker 入口 + `handleMessage` 协议（progress/done/cancel/error） | `client/sunlight-worker.js` |
| 执行器（worker / inline 分块退化，`mode` 如实上报） | `client/analysis/runner.js` |
| 热力云图 `SceneProvider`（自有 `THREE.Points`，顶点色 `sizeAttenuation=false`） | `client/analysis/heatmap-provider.js` |
| 色阶纯函数（蓝→青→绿→黄→红）+ colorbar 刻度/渐变 | `client/analysis/color-scale.js` |

### 一次分析的数据链

```text
viewer-state（城市/日期/真北）+ 面板本地（时间窗/步长/采样上限）
  └─ api.viewport.sceneMesh()（M0 只读快照）
       └─ vertexSamples() → sunVectorsForWindow()（主线程）
            └─ runner：worker（`/plugins/<id>/sunlight-worker.js`）或 inline 分块
                 └─ heatmap.setResult() + colorbar.render() + 结果摘要
```

### M2 的口径（验收按这几条）

- **时间**：窗口 `[start, end)` 按 `stepMinutes` 取离散时刻，`count = (end − start) / step`
  （不整除直接报错）。"8:00–16:00、步长 10" = 48 个时刻 = 480 分钟，所以
  "无遮挡 = 480 分钟"是解析可断言的。
- **太阳高度 ≤ 0 记 0**：方向向量 `z = sin(高度角)`，判定与 `solar-position.js` 同号。
- **射线**：`origin = sample + epsilon·dir`（`epsilon = 1e-6` 世界单位），
  `maxDistance = Infinity`；只按 BVH 判定遮挡，不看采样点法线。
- **单位**：与 `SceneMeshSnapshot.lengthUnit` 相同，不做换算。

## 边界

- 客户端模块是浏览器 ESM：只 import 相对路径、`three`、`@building-in-one/bio-i18n`、
  `@building-in-one/bio-viewport`（`createColorbar`，import map 已映射）；不 import
  `bio-ui`，也不 import `bio-plugin-cad3d`；
- 几何来自 `api.viewport.sceneMesh()` 的**只读三角网格快照**（M0 契约），
  阴影相机用它定 near/far/left/right；发 worker 时 `meshes` **只做结构化克隆**
  （绝不放 Transferable，避免 detach 视口几何）；只有本任务新建的 `minutes`
  走 Transferable；
- 云图是**自有** `THREE.Points`：不改 cad3d 的 geometry/material，采样点几何
  登记到 `context.ownership`，`dispose()`/`clear()` 后 `ownership.size` 归零；
- `api.viewport` 缺席时降级：面板显示「三维视口未就绪」，命令禁用并在 tooltip
  说明原因，累计日照面板禁用执行并常驻可读原因——不假装成功；
- **M2 不做**：规范判定（GB 50180/50033）、报告导出、`sunlight.*` AI 工具（M3）。

## 测试

```bash
pnpm test                                   # 根门禁（含本包 client/test）
node --test packages/bio-plugin-sunlight/client/test/*.test.js
```

M2 的核心验收是**解析对照**（`client/test/accumulate.test.js`）：

| 算例 | 解析值 | 说明 |
|---|---|---|
| 无遮挡水平面（冬至、8:00–16:00、步长 10、北京） | **480 分钟** | 48 时刻 × 10，日出 07:32 / 日落 16:52 覆盖整窗 |
| 同点位上方 1 m 水平平板 | **0 分钟** | 所有向太阳射线先撞平板 |
| 南向立面 + 东侧正交墙 | **220 分钟** | 正午（当地 12:12:33）前被挡；连续解析值 227.45，离散期望 220 |
| 6:00–8:00 窗口 | **20 分钟** | 只有 7:40/7:50 在地平线上，其余时刻记 0 |

`bvh.test.js` 另用 200 条随机射线对比 BVH 与暴力遍历（含退化三角形），
要求逐条 `|Δt| ≤ 1e-9`。
