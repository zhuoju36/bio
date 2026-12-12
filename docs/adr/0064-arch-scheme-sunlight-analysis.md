# ADR-0064：建筑方案日照分析插件与路线图（`arch-scheme` 专属）

- **状态**：已接受并**已实施**（M0–M3 全部落地；2026-12-12）
- **日期**：2026-12-12
- **影响**：新增插件 `@building-in-one/bio-plugin-sunlight`、新增官方 addon bundle、`examples/bio-demo-web/src/profiles.ts`（`arch-scheme` 与 `modeling` 拆分装配）、`bio-plugin-cad3d` 场景网格只读导出契约、`bio-viewport` Overlay/Colorbar 复用、AI 客户端工具面

---

## 背景

`arch-scheme`（「建筑方案」）当前由 `@building-in-one/bio-bundle-arch-scheme` 组合 `bio-plugin-ai`、`bio-plugin-command`、`bio-plugin-viewport` 与 `bio-plugin-cad3d`，具备三维体块建模与对话能力，但尚无建筑方案阶段最核心的日照采光评估能力。

同时，`examples/bio-demo-web/src/profiles.ts` 中 `MODELING_PROFILE`（「三维建模」）当前直接浅拷贝复用 `ARCH_SCHEME_PROFILE`，并在注释中明确约定两者边界：“纯三维建模不含建筑专业语义，将来按需通过 addon 区分”。因此新增日照分析时必须避免将其混入纯三维建模套件。

此外，遵循平台既有架构约束：
- 客户端插件只依赖宿主 facade（`ClientPluginApi`），禁止直接 `import` `bio-ui` 或耦合其它专业插件内部实现（[ADR-0008](0008-ui-layer.md)、[ADR-0015](0015-client-side-plugins.md)）；
- `bio-plugin-cad3d` 已通过 `createViewportHost` 托管主三维视口并在 `ribbon-layout.js` 中于「变换(90)」与「工具(1000)」之间预留了页签 `order` 空间。

---

## 决策

### 1. 装配策略：仅挂载到建筑方案（`arch-scheme`）

- 新增独立插件包 `packages/bio-plugin-sunlight`，作为 **official addon bundle** 仅叠加到 `arch-scheme` profile（通过 `composeBundles({ base: ARCH_SCHEME_BUNDLE, addons: [...] })` 或专属专业装配层实现）。
- `modeling`（「三维建模」）、`cad-only`、`struct` 与 `bim` **均不装配**日照插件，确保纯三维建模工作台保持工具纯粹性。

### 2. 插件交互与 Ribbon 布局

- 插件通过 `ClientPluginApi` 注册独立 Ribbon 页签「**日照**」（`id: 'sunlight'`，`order: 95`，位于「变换(90)」之后、「工具(1000)」之前），包含四个功能分组：
  1. **场地与气象**：城市/经纬度选择、真北偏角、计算日（大寒日 / 冬至日 / 夏至日 / 春秋分 / 自定义日期）、有效时间窗与时间步长；
  2. **分析对象**：采光分析面/窗/采样网格选取、采样密度设置、遮挡体块集控制（默认全场景可见几何参与遮挡）；
  3. **实时阴影模拟**：时刻滑块与日照轨迹动画、太阳轨迹球（Sun Path）显隐切换；
  4. **累计日照与报告**：有效日照时长计算、等时线/热力云图显隐、规范达标检查（如 GB 50180 / GB 50033）、CSV/HTML 报告导出。
- 配套通过 `api.registerPanel` 注册右侧/底部参数与结果汇总面板，弹窗交互复用 `api.ui` 原语。

### 3. 主三维视口融合与零耦合几何桥接

- **不另建独立三维视口**：日照分析结果直接叠加渲染在 `cad3d` 当前主三维视口中，通过 `bio-viewport` 统一的 `SceneProvider` / `OverlayProvider` 契约挂载：
  - 太阳轨迹弧线与方位向量指示（`THREE.Group`）；
  - 单时刻实时阴影方向光（`DirectionalLight` + `castShadow`）；
  - 分析面/网格的日照时长顶点着色云图与复用 `bio-viewport` `colorbar` / `legend` 组件。
- **只读几何桥接**：由 `bio-plugin-cad3d` 经宿主 facade 或事件通道向外暴露当前可见几何的只读三角网格快照（顶点位置/法向/索引、`bodyId`/`faceId` 与变更通知），`bio-plugin-sunlight` 不直接依赖 `bio-plugin-cad3d` 源码。

### 4. 计算核心两阶段演进路线

- **阶段 1（纯前端 WebWorker + 三角网格 BVH）**：
  - 采用纯 TypeScript 天文算法（SPA / PSA）计算任意经纬度与真北偏角下的太阳矢量；
  - 在 WebWorker 中基于场景只读三角网格快照构建 BVH，批量发射阴影射线统计逐采样点有效日照时长，主线程实时滑块拖动利用 Three.js 阴影贴图实现零延迟预览。
- **阶段 2（高精度 / 超大规模场景加速，按需演进）**：
  - 面对超大规模城市组团或需精确 B-Rep 曲面求交时，可在计算适配器之后平滑接入 Rust WASM 批量 BVH 求交或 `bio-geom-kernel` 既有的 `body.raycast` / `shape.raycast` 能力，上层 UI 与文档状态保持不变。

### 5. AI 助手能力接入

- 在 `bio-plugin-sunlight` 内通过 `api.tools` 注册受控分析工具（如 `sunlight.configure`、`sunlight.set_time`、`sunlight.run_analysis`），供 `arch-scheme` 内的 AI 助手（见 [ADR-0016](0016-llm-as-caller.md)、`bio-plugin-ai`）调用并回报日照达标情况。

---

## 理由

1. **精准隔离专业边界**：使用 addon 层挂接 `arch-scheme` 而不修改 `MODELING_PROFILE`，落实 [ADR-0012](0012-discipline-profiles.md) 与 `bio-bundle-arch-scheme` 的既定装配原则。
2. **避免双视口割裂**：建筑师推敲体块与查看日照必须在同一视口实时联动；通过只读网格快照 + `SceneProvider` 桥接，既能同屏叠加太阳光影与云图，又守住跨插件解耦红线。
3. **交付风险可控**：阶段 1 在浏览器 WebWorker 内即可完成全部天文与 BVH 阴影求交，不依赖后端协议或侧车升级，先交付完整用户体验再按规模需求演进后端/WASM 加速。

---

## 被否方案

- **在 `bio-plugin-cad3d` 内部直接硬编码日照功能**：会把建筑规范参数、气象城市库、报告导出与三维 CAD 核心命令表耦合在一起，违背组合式插件架构，也会污染 `modeling` 套件，否。
- **日照插件自带第二个独立的 Three.js 视口（类似 `bim` 独立工作台）**：方案推敲时每次改体块都要切工作台或重新导入快照，体验割裂，否。
- **第一版即强制走服务端 Sidecar 逐点 RPC 射线求交**：单次累计日照需发射数万至数十万条射线，高频跨进程通信延迟高且缺乏局部交互实时感，先做本地 Worker BVH 更合理。

---

## 路线图与里程碑

| 阶段 | 目标 | 主要交付 | 验收要点 |
|---|---|---|---|
| **M0（前置契约，✅ 已实施）** | 打通主视口与网格快照桥接 | `cad3d` 只读三角网格快照导出接口；主视口允许外部注册太阳光/云图 `SceneProvider` 与 `colorbar`；`arch-scheme` 与 `modeling` 拆开 addon 装配层 | `arch-scheme` 可在外部读取可见体块三角网格；`modeling` 不受影响 |
| **M1（骨架 + Ribbon + 实时阴影，✅ 已实施）** | 搭建 `bio-plugin-sunlight` 与即时日照预览 | 包脚手架；「日照」Ribbon 页签（`order: 95`）；太阳位置天文算法；太阳轨迹球、真北偏角与实时时刻阴影滑块 | `arch-scheme` 下出现「日照」页签；拖动时刻/日期滑块主视口阴影与太阳方位连续同步更新 |
| **M2（Worker BVH 累计日照云图，✅ 已实施）** | 交付核心日照时长分析能力 | WebWorker 三角网格 BVH 构建与阴影射线求交；采样点/采样面选取；主视口顶点着色热力云图、`colorbar` 图例与结果汇总面板 | 典型单体/组团模型计算大寒日/冬至日日照时长，理论对照算例（无遮挡平板、正交立面遮挡）与解析值一致且不阻塞 UI |
| **M3（规范判定 + 报告 + AI 工具，✅ 已实施）** | 完善建筑专业闭环 | 城市经纬度/典型规范日预设与达标率高亮；CSV/HTML 日照分析报告导出；注册 `sunlight.*` 客户端 AI 工具及对应领域提示词手册 | 支持导出一份完整日照报告；AI 可按指令配置计算日、执行分析并准确汇总不达标区域 |

---

## 后果

- `examples/bio-demo-web/src/profiles.ts` 实施时需确认 `MODELING_PROFILE` 与 `ARCH_SCHEME_PROFILE` 的 layers 分流逻辑，避免 `modeling` 意外装配 `bio-plugin-sunlight`。
- `bio-plugin-cad3d` 需补充轻量化只读三角网格导出与模型变更事件通知，新增维护界面需配合回归测试锁住。
- 若阶段 1 引入第三方 BVH 或天文计算库（如 `three-mesh-bvh` 等），需按 [ADR-0004](0004-license-constraints.md) 提前核验开源许可证兼容性（MIT/Apache-2.0）。

---

## 关联

- [ADR-0004：依赖许可证红线——禁用 xeokit](0004-license-constraints.md)
- [ADR-0008：UI 独立成 L5 层，与渲染分离](0008-ui-layer.md)
- [ADR-0012：专业 profile —— 装配层的命名组合](0012-discipline-profiles.md)
- [ADR-0015：客户端插件——界面也归插件](0015-client-side-plugins.md)
- [ADR-0016：LLM 是一等调用方，不是一等层](0016-llm-as-caller.md)
- [ADR-0054：三维 CAD 内核采用 OCCT wasm 优先、原生按需](0054-occt-wasm-first-3d-cad-kernel.md)

---

## 实施记录（2026-12-12）

| 里程碑 | 提交 | 关键实测 |
| --- | --- | --- |
| M0 | `62ea0cc4` | `scene-mesh` 只读快照契约（零 import）+ `viewport-service`（先注册后 attach / 原子回滚 / detach 幂等）；cad3d 按 body 导出、隐藏不导出；`MODELING_PROFILE` 改显式 layers |
| M1 | `a341234c`、`2e360511`、`3690f930` | 「日照」页签 order 95、太阳光/轨迹/参数面板；天文算法对 NREL SPA 偏差 0.004°/0.0002°；真机验收 ALL_OK（阴影相机 near=30001/far=190001、拖滑块光位变化）；空场景不画轨迹并说明原因 |
| M2 | `881cb81d`、`0dc048a1` | BVH vs 暴力 0 不一致；解析对照：无遮挡 480 min、顶板遮挡 0、正交立面 220 min（1 步长内）；20k 三角形建树 72.4 ms、每千射线 3.29 ms；真机验收 ALL_OK（平均 315/最小 160/最大 360 min、colorbar 0–6 h） |
| M3 | `b18abc44` | GB 50180 4.0.9 判定（Ⅱ区 120 min / Ⅳ区 180 min / Ⅴ区冬至 60 min / 老年人 120 min 单独选项），边界与数据不足口径经独立探针验证；报告 Markdown+CSV 与屏幕摘要同源；`sunlight.*` 4 个工具（工具面 281→285）；云图改顶点着色副本网格（真机 `mode=mesh, vertices=24`） |

顺带修复：`b77ccff3` 修复并行提交 `b789cb78` 写入对象字面量的语法错误（cad3d 客户端模块整体加载失败、测试却全绿），并新增 400+ 客户端模块语法守卫；`bio-geom-kernel` 对 `--frame`（BIOF，geom-rs main 尚未实现）给出独立诊断并在真机测试中按能力 skip。
