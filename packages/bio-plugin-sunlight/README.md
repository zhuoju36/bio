# `@building-in-one/bio-plugin-sunlight`

建筑方案日照分析插件（[ADR-0064](../../docs/adr/0064-arch-scheme-sunlight-analysis.md) M1 + M2 + M3）。

## 装到哪

**只**通过官方扩展包 `@building-in-one/bio-bundle-addon-sunlight` 叠加到
`arch-scheme`；`modeling`（纯三维建模）、`cad-only`、`struct`、`bim` 都不装。
`examples/bio-demo-web/src/profile-bundle.test.ts` 用真实扩展包钉住"不泄漏"。

## M1 提供什么

| 贡献 | 位置 |
|---|---|
| 「日照」Ribbon 页签（`order: 95`） | `client/index.js` |
| `sunlight.toggle` / `.now` / `.date` / `.shadow` | `client/index.js` |
| 「日照参数」面板（右栏 `analysis`） | `client/panel.js` |
| 方向光（`castShadow`）+ 太阳轨迹 `LineSegments` + 太阳小球 | `client/scene-provider.js` |
| 太阳位置天文算法（PSA 低精度，±0.1°） | 共享纯库 `@building-in-one/bio-solar`（ADR-0108 M0 下沉） |
| 一天轨迹采样（单位方向向量） | 共享纯库 `@building-in-one/bio-solar` |

## M2 提供什么（累计日照）

| 贡献 | 位置 |
|---|---|
| 「累计日照」面板（右栏 `analysis`，时间窗/步长/采样上限/执行/取消/进度/摘要/colorbar） | `client/analysis-panel.js` |
| 三角形 BVH（中位分裂）+ Möller–Trumbore，含暴力参考实现 | 共享纯库 `@building-in-one/bio-solar` |
| 采样点选取（顶点去重 + 均匀跨步；水平网格模式给 M3 预留） | 共享纯库 `@building-in-one/bio-solar` |
| 逐点逐时刻累计日照分钟数（epsilon 自遮挡偏移、地平线以下记 0） | 共享纯库 `@building-in-one/bio-solar` |
| 时间窗 → 单位太阳方向序列（主线程算，worker 不再算天文） | 共享纯库 `@building-in-one/bio-solar` |
| WebWorker 入口 + `handleMessage` 协议（progress/done/cancel/error） | `client/sunlight-worker.js` |
| 执行器（worker / inline 分块退化，`mode` 如实上报） | `client/analysis/runner.js` |
| 热力云图 `SceneProvider`（M3 默认顶点着色副本网格，回退 `THREE.Points`） | `client/analysis/heatmap-provider.js` |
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

## M3 提供什么（规范判定 + 报告 + AI 工具 + 顶点着色云图）

| 贡献 | 位置 |
|---|---|
| GB 50180-2018 4.0.9 判定（三态：pass/fail/insufficient-data）+ 连续日照 | `client/standards.js` |
| 报告导出（Markdown + 逐点 CSV，同一份 result，不重算） | `client/report.js` |
| 共享执行链（面板与 AI 工具同一条链、同一份 `lastRun`） | `client/analysis-session.js` |
| `sunlight.get_state` / `.set_city` / `.run_analysis` / `.export_report` | `client/tools.js` |
| 顶点着色副本网格（克隆 positions/indices，`MeshBasicMaterial({vertexColors:true})`） | `client/analysis/vertex-colors.js` + `heatmap-provider.js` |
| 逐时刻命中序列（连续日照的合法输入，`recordHits`） | `accumulate.js` / `runner.js` / `sunlight-worker.js` |

### M3 的口径（验收按这几条）

- **判定日/阈值**：Ⅰ/Ⅱ/Ⅲ/Ⅶ 大寒日 ≥2h、Ⅳ 大寒日 ≥3h、Ⅴ/Ⅵ 冬至日 ≥1h；
  老年人居住建筑冬至日 ≥2h 是**单独选项**，不按区划自动套用；
- **边界**：`minutes === threshold` 算达标（≥）；空数据/窗口与标准日不匹配/
  区划与标准日不匹配 → `insufficient-data`，阈值与达标率都是 `null`；
- **时间带**：GB 50180 写"当地真太阳时"，本实现按**当地民用时**（时区偏移）
  执行——这是已声明口径，M1/M2/M3 一致，不在判定层偷偷加减分钟数；
- **云图**：默认 `mesh`（顶点数 > 20 万或没有网格快照时自动 `points`），
  缺值顶点按**最近采样点**填充（不做质心加权，避免把不达标区域涂淡）；
  克隆几何**不修改** cad3d 快照数组；
- **AI 工具**：`run_analysis` 默认等 120 s，超时返回 `status:'running'`
  （不假完成）；`export_report` 只回文本，不写服务器文件。

## 场地联动（ADR-0065 M2）

`arch-scheme` 里若同时装了 `bio-plugin-site`，日照插件在 `apply()` 时读
`api.services.get('site.context.v1')`（发布服务对象 `{get, subscribe}`；服务
晚于日照装配时经 `api.services.subscribe` 延迟 attach）。联动模块是
`client/site-linkage.js`，**不 import** 场地插件实现：

- **默认值，不是强制值**：场地经纬度/真北写进 `viewer-state`，来源标成
  `'site'`；用户改过对应字段后来源变 `'local'`，场地再变不覆盖。面板读数
  「位置来源 / 真北来源 / 场地地形」显示「场地」或「本地」。
- **高程基准**：`terrain.elevation`（或 `heightmap` 在采样点 `[x, y]` 处双线性
  高程）加到**采样点 Z**（`Z += h`），只改交给 ray-cast 的副本；`result.positions`
  （云图/CSV）仍是模型坐标，遮挡体网格不动。场景单位 assumed **mm**（cad3d
  默认），地形 mm 直接相加，不做米/毫米换算。
- **遮挡集合不变**：`contextOccluders` 只用于摘要/报告里的计数（N 个网格，其中
  周边标记 M 个）；射线仍对**全部** `sceneMesh()` 网格求交（保守）。
- **没有 site 服务时行为完全不变**：`site-linkage.test.js` 用同一算例钉住
  "无 site vs 基线"的分钟数逐值一致。

## 边界

- 客户端模块是浏览器 ESM：只 import 相对路径、`three`、`@building-in-one/bio-i18n`、
  `@building-in-one/bio-viewport`（`createColorbar`，import map 已映射）；不 import
  `bio-ui`，也不 import `bio-plugin-cad3d`；
- 几何来自 `api.viewport.sceneMesh()` 的**只读三角网格快照**（M0 契约），
  阴影相机用它定 near/far/left/right；发 worker 时 `meshes` **只做结构化克隆**
  （绝不放 Transferable，避免 detach 视口几何）；只有本任务新建的 `minutes`
  走 Transferable；
- 云图是**自有** three 对象（M3：顶点着色 `THREE.Mesh`，回退 `THREE.Points`）：
  不改 cad3d 的 geometry/material，几何/材质登记到 `context.ownership`，
  `dispose()`/`clear()` 后 `ownership.size` 归零；
- `api.viewport` 缺席时降级：面板显示「三维视口未就绪」，命令禁用并在 tooltip
  说明原因，累计日照面板禁用执行并常驻可读原因——不假装成功；
- **M3 不做**：GB 50033 采光系数/窗地比、4.0.9 的城区常住人口分档、
  "底层窗台面"计算起点；判定结果不替代施工图审查/正式日照分析软件结论。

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
