# ADR-0065：建筑方案场地规划与基准插件（`bio-plugin-site`）

- **状态**：已接受（M0 契约、M1 Ribbon/红线/退距/包络、M2 周边白模/地形/`site.*` 工具均已实施）
- **日期**：2026-12-12
- **影响**：新增插件 `@building-in-one/bio-plugin-site`、新增官方 addon、`examples/bio-demo-web/src/profiles.ts`（仅 `arch-scheme`）、`bio-geo` / `cad3d` 只读几何与角色标记联动、`bio-plugin-sunlight`（ADR-0064）与 `bio-plugin-metrics`（ADR-0067）的上游真源

---

## 背景

建筑方案不是悬浮在无穷空地上的孤立几何。目前 `arch-scheme` 的三维视口仅提供通用世界坐标系（Z 向上）与 CPlane 网格，缺少建筑项目必备的**场地上下文**：
- 用地红线（Site Boundary）、建筑控制线 / 退距线（Setback）、规划控高上限与建筑密度/容积率控制目标；
- 场地真北偏角（True North Angle）、项目所在地经纬度与海拔；
- 场地地形高程网格（等高线 / TIN）与周边现状建筑遮挡白模。

若没有统一的场地基准插件，刚刚规划的 [ADR-0064 日照分析](0064-arch-scheme-sunlight-analysis.md) 只能把经纬度、真北角、周边遮挡体全部自留一份；后续的指标核算（需要净用地面积）与退界校核也会各自重复造轮子。

---

## 决策

### 1. 包与装配定位：仅作为 `arch-scheme` Addon

- 新增独立插件包 `packages/bio-plugin-site`，通过 `@building-in-one/bio-bundle` 的 addon 层仅叠加到 `arch-scheme`；
- 纯三维建模套件 `modeling` 及 `cad-only` / `struct` / `bim` **均不装配**。

### 2. 数据契约：几何归 `ArchDocument`，场地语义归角色绑定

- **不复制几何数据**：用地红线（闭合多段线/曲线）、退界控制线、地形网格与周边遮挡白模仍作为标准三维对象存储在 `cad3d` 的 `ArchDocument` 中，正常参与保存（`.3dm` / 文档快照）、选择、捕捉与撤销；
- **角色标记与项目场地配置**：
  - 场地元数据（项目城市、经纬度、真北偏角、规划限高、规划退界参数、对象角色映射 `siteBoundaryId` / `setbackId` / `terrainId` / `contextBodyIds`）通过 `bio-geo` 既有的文档/对象级 `userStrings` / `userData` 或独立场地配置片段持久保存；
  - 对外暴露只读的 `SiteContext` 服务契约（经宿主 facade 或共享服务发布），向 `bio-plugin-sunlight` 与 `bio-plugin-metrics` 实时推送场地变更事件：
    - `location: { cityName, lat, lng, altitude, trueNorthDeg }`
    - `siteBoundary: { objectId, netArea, polygon2d }`
    - `constraints: { maxHeight, setbackRules, maxFar, maxDensity }`
    - `contextOccluders: readonly ObjectId[]`

### 3. Ribbon 页签与主视口交互

- 通过 `ClientPluginApi` 注册独立 Ribbon 页签「**场地**」（`id: 'site'`，`order: 92`，位于「体块(91)」与「指标(93)」之间）：
  1. **定位与朝向**：城市库选择 / 经纬度编辑、真北罗盘设置（支持视口点击指定北向）；
  2. **红线与退距**：将选中闭合曲线设为用地红线、按方向（东/南/西/北或逐边）输入退距生成建筑控制线、切换三维控高包络半透明参考体；
  3. **地形与周边**：快速导入周边现状白模（简化块体 / 复用仓内 `bio-geo` / GeoJSON 高程拉伸）、创建/平滑场地地形网格、一键切换周边遮挡体显隐或半透明线框。
- 主视口通过 `bio-viewport` `OverlayProvider` / `SceneProvider` 叠加：右上或地面指北针罗盘、半透明规划控高盒体、越界体块实时红色高亮警告。
- **M2 能力边界（不假装）**：周边遮挡体的"显隐开关"只切换本插件叠加的半透明
  线框；`ClientPluginApi` 没有隐藏 cad3d 本体的能力，要隐藏白模本体仍回到
  cad3d 的对象显隐。地形与线框都是参考叠加层，不写 cad3d 几何。

### 4. AI 工具面

通过 `api.tools` 向 `arch-scheme` 注册受控工具：
- `site.get_context`（只读：返回真北、经纬度、用地面积与规划控制限值）
- `site.set_location`（设置城市、经纬度与真北偏角）
- `site.bind_boundary` / `site.generate_setback`（绑定红线并按规则偏置生成退界控制线）
- `site.check_envelope`（只读：检查当前建筑体块是否超出退界线或规划控高）

---

## 理由

1. **单一事实来源（Single Source of Truth）**：经纬度、真北角、用地面积与周边遮挡白模集中在 `bio-plugin-site`，同时服务于日照（ADR-0064）、指标核算（ADR-0067）和体块合规预检，消除跨插件参数漂移。
2. **复用 `cad3d` 原生编辑与撤销**：红线和白模本身就是 `ArchDocument` 曲线/网格，建筑师可以直接用现有的 Gumball、捕捉、移动命令修调红线或周边体块，不制造两套平行几何编辑系统。
3. **无耦合供消费**：下游插件只订阅只读 `SiteContext` 快照与变更事件，不直接 import `bio-plugin-site` 内部实现。

---

## 被否方案

- **把红线/真北参数写进 `bio-plugin-sunlight` 自身设置里**：会导致指标核算插件（`metrics`）还要另建一套红线和用地面积录入，造成用户重复录入，否。
- **在 `bio-plugin-site` 里自建第二份几何存储与渲染**：会导致 `cad3d` 无法捕捉和修改场地红线/周边白模，破坏统一画布体验，否。

---

## 路线图与里程碑

| 阶段 | 目标 | 主要交付 | 验收要点 |
|---|---|---|---|
| **M0（契约与角色模型，✅ 已实施）** | 定义 `SiteContext` 契约与持久字段 | 场地数据结构与校验纯逻辑；`userStrings`/文档配置读写与无损失往返测试 | 变更真北、经纬度与对象映射可正确持久化并向订阅方推送事件 |
| **M1（Ribbon + 定位 + 红线退距，✅ 已实施）** | 打通基础场地工作流 | 「场地」Ribbon 页签（`order: 92`）；城市经纬度/真北罗盘；红线绑定、逐边退界线生成与控高包络预览 | 用户指定闭合曲线为红线并输入退距与控高后，视口显示退界线、控高盒及超界体块高亮 |
| **M2（周边白模 + 地形 + AI 工具，✅ 已实施）** | 补全环境遮挡与 AI 能力 | 周边遮挡体标记/导入、简易等高线地形挂载；接通 `site.*` AI 工具与日照/指标联动验证 | 日照插件可直接读取真实真北与周边遮挡体；AI 可执行退界/控高核查并如实报告 |

---

## 关联

- [ADR-0008：UI 独立成 L5 层，与渲染分离](0008-ui-layer.md)
- [ADR-0012：专业 profile —— 装配层的命名组合](0012-discipline-profiles.md)
- [ADR-0015：客户端插件——界面也归插件](0015-client-side-plugins.md)
- [ADR-0062：3dm 数据级兼容：块/实例、组、用户字符串与用户数据](0062-r5-3dm-blocks-groups-userdata.md)
- [ADR-0064：建筑方案日照分析插件与路线图（`arch-scheme` 专属）](0064-arch-scheme-sunlight-analysis.md)
- [ADR-0067：建筑方案经济技术指标实时核算插件与路线图](0067-arch-scheme-metrics.md)

---

## 实施记录（2026-12-13）

| 里程碑 | 提交 | 关键实测 |
| --- | --- | --- |
| M0 | `f5a3c737` | 新增 `PluginServices`（facade 可选 `api.services`；重复发布抛错/撤销幂等/旧撤销不误删）；`bio-plugin-site` 契约（SiteContext + `userStrings` 持久化 + 角色标记 + shoelace 面积）；addon 只叠 `arch-scheme`。独立探针 10 项全过 |
| M1 | `f7a82e94`、`6bd61702` | 「场地」页签 order 92 + 定位/真北 + 绑红线 + 纯 2D 内偏移退界线（miter/截断/自交检测）+ 控高包络 + 超界高亮；真机 ALL_OK：包络 36 顶点/12 三角形/半透明、baseZ=0/topZ=1000、2 m 体块 heightExcess=1000、净用地 100.00 m²、0 pageerror |
| M2 | `9e68c816` | 周边遮挡体标记 + 自有线框叠加层（`overlayOnly=true`，不隐藏 cad3d 本体）、地形 elevation/heightmap（双线性、越界钳制）、`site.*` 5 个工具（工具面 285→290、主题 17→18）、sunlight 联动（真北/经纬度高程；无 site 时数值逐值 deepEqual）；真机：遮挡体 wireframe/overlayOnly、高程网格 84 顶点 |

能力边界（不粉饰）：显隐只切本插件叠加层；周边白模只能从当前场景标记（无 GeoJSON 导入）；地形不是 TIN/等高线编辑；高程按 mm 与场景单位直接相加（米制场景需换算）；视口点选北向未做（facade 无指针事件）。
