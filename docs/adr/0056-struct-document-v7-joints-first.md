# ADR-0056 结构文档模型 v7：joint 一等实体与 joints-first 硬切

- 状态：**accepted（2026-12-04，P25 任务书；用户裁决：未上线，不做向后兼容）**
- 关联：[ADR-0017](0017-struct-core-and-specializations.md)（三层数据 / 文档层 / 分析层）、
  [ADR-0042](0042-group-members-links-and-nodes.md)（v6 编组按坐标引用节点——本 ADR 取代其节点成员形状）、
  [ADR-0043](0043-geometry-move-tools-and-struct-prompt.md)（v6 几何移动按坐标簇——本 ADR 取代其锚点形状）、
  [ADR-0047](0047-geometry-transform-tools.md)（v6 变换重写 `points/corners/vertices`——本 ADR 取代）、
  [ADR-0053](0053-s2k-import.md) / [ADR-0055](0055-s2k-export.md)（S2K 导入导出的 P23 修订）、
  [ADR-0044](0044-ai-tool-manual-on-demand.md)（AI 工具手册的生成与校验）
- 设计：[docs/schema-v3-joints-refactor-plan.md](../schema-v3-joints-refactor-plan.md)（Phase 0–7c 执行记录）
- 影响包：`bio-struct-analysis`（v7 契约 / 校验 / 坐标形状构造 / 只读投影）、
  `bio-struct-model`（`StructModelStore` / 派生 / 生成器 / 变换）、
  `bio-plugin-struct-workbench`（服务面 / 显示 / 编辑 / 设计验算消费者）、
  `bio-plugin-struct`（视口与选择）、`bio-plugin-struct-tools`（AI 只读摘要）、
  `bio-struct-from-draft`（DXF 提取）、
  `examples/bio-demo-web`（HTTP 编辑端点 / 状态下发 / S2K / DXF / 工作区磁盘格式）
- 破坏性变更：`ProjectDocument` 格式版本 **6 → 7**；v6 编辑视图、v6 字段与旧 HTTP 编辑入口删除；
  **不保留 v6 兼容层，也不再保留打开时的数据迁移**——v4 / v5 / v6 文件不再支持读取。

## 背景

v6 文档模型把几何**内联在构件上**：frame 写 `points`（两个端点），surface 写 `corners`
（3 / 4 个角点），solid 写 `vertices`（4 / 8 个顶点），Link / 刚性连接写 `positions`，
孤立点写 `isolatedNodes`；支座与结点荷载只能锚 `{kind:'member-end', member, end}`。
"节点"没有持久身份，是派生时按 1 µm 容差把坐标合并出来的**簇**。

这套模型在四个地方已经露出结构性问题（均为代码事实，详见设计文档 §1）：

1. 显示节点要靠客户端 `deriveNodes` 镜像，文档里没有节点实体；
2. 支座 / 结点荷载的 `member-end` 锚点在"多根构件共享端点"时必须先规范化到某一个
   `member/end`，语义上是给"节点"打的补丁；
3. 编组的节点引用只能把坐标按 1 µm **量化后存进 `Group.nodeRefs`**——几何一改就可能悬空
   （`group-node-ref-dangling` 只能报 warning）；
4. 结果按派生出的结点 / 单元编号绑定，"显示编号 == IR 编号"要靠两份实现 + 对拍保证。

Phase 0–7c 已把文档模型硬切到 **v7 joints-first**。本 ADR 固化这次决策、删除面、
格式策略与回滚边界；字段级细节见设计文档 §3 与 `bio-struct-analysis/src/document.ts`
的 `ProjectDocumentV7` 注释，不在本 ADR 重复。

## 决策

### D1 唯一几何来源：`joints[]` + 独立水位线 `nextJointId`

```ts
ProjectDocumentV7 {
  formatVersion: 7
  nextId: number                 // 构件 / 支座 / 连接 / 组 / 截面 / 材料 / 荷载样式
  nextJointId: number            // 只给 joint 发号
  joints: { id, coords: [x,y,z], name? }[]
  members: {
    id, kind: 'frame' | 'surface' | 'solid' | 'link',
    joints: number[],            // 有序；frame 2 / surface 3|4 / solid 4|6|8 / link 2
    interiorJoints?: number[],   // frame 的内部连接点（T 形 / 中段交点），按沿杆顺序
    surface?, sectionId?, materialId?, stiffness?, groupIds?, taper?, taperSegments?,
    segments?, beta?, offsets?, releases?, plasticHinge?
  }[]
  supports: { id, joint, preset, fixed?, springs?, settlement?, axes? }[]
  groups: { id, kind, name, parentId?, order?, membership?, jointIds?, attributes }[]
  rigidLinks?: { id, name?, master, slave, dofs? }[]   // master/slave 都是 joint id
  patterns: { id, name, kind, selfWeightMultiplier?, loads: LoadV7[] }[]
  // 其余（frameSections / surfaceSections / materials / loadCases / loadCombinations /
  // analysisConfig / massSources / responseSpectra / timeFunctions）沿用 v6 语义
}
```

- **构件只存拓扑与属性，不存坐标**；坐标只在 `joints[].coords` 出现一次。
- **`nextJointId` 与 `nextId` 分开**：增删 / 移动几何不应消耗构件编号；两者合用会让
  "移动一个节点"推高构件编号，外部引用与结果绑定无谓变化（设计文档 §7.0 D1）。
- **面的角点顺序沿用 v6 `corners` 顺序，不新增绕向规则**；solid 的 joint 顺序即内核
  结点顺序（`tet4` / `hex8`）。
- **Link 并入 `members`（`kind:'link'`）**：几何统一收进 joints 后，Link 与其它构件
  只剩"拓扑 + 属性"这一共同形态；`stiffness` 是它独有的属性字段。
- **孤立节点不再有独立数组**：没有被任何构件 / Link / 刚性连接 / 编组引用的 joint
  就是孤立节点。`isolatedNodes` 删除，避免"坐标锚点"与"joint 实体"两套身份。

### D2 删除的 API / 字段（编辑 / 显示路径不留 v6 分支，只保留一个只读投影）

| 面 | 删除项 | 现状 |
|---|---|---|
| 文档字段 | `members[].points / corners / vertices` | → `members[].joints`（坐标改从 `joints[]` 查） |
| 文档字段 | `supports[].target`（`{kind:'member-end', member, end}`） | → `supports[].joint` |
| 文档字段 | `groups[].nodeRefs`（按坐标） | → `groups[].jointIds`（joint id，去重升序） |
| 文档字段 | `isolatedNodes` | 删除：无引用 joint 即孤立节点 |
| 文档字段 | `links[]` 顶层数组 | 并入 `members[kind:'link']` |
| 文档字段 | 刚性连接的 `positions` | → `master` / `slave`（joint id） |
| 模型仓库 | `StructModelStore.snapshot()`（v6 编辑视图） | 删除；`documentV7()` 是唯一文档出口 |
| 模型仓库 | `toV7PreservingJoints`（v6 → v7 编辑换算） | 删除；编辑方法只接受 v7 形状 |
| 分析包主出口 | `toV6View` | 从主出口删除；`legacy-view` 子路径已删除，只保留 `test-only`（校验 / 测试对拍） |
| HTTP | `POST /api/struct/nodes`、`POST /api/struct/restraints` | 删除；建点走 `/api/struct/joints`，支座走 `/api/struct/supports` |
| HTTP | 编辑路径的旧字段 | 显式 4xx `legacy-v6-edit-removed`（update 的 `points/corners/vertices`、`nodeRefs`、`member-end`、刚性连接 `positions`）；不再静默换算。**例外**：成员 `create` 仍接受坐标（`points` / `corners`）作为"建点捷径"，服务端吸附成 joint 后落库，响应回带 `joints` |
| 显示 | 客户端 `deriveNodes` 镜像 | 退役；`/api/state.projectDocument` 与 `/api/struct/state.document` 直接下发 v7 |

配套新增：`/api/struct/joints`（GET / POST / join / split / PATCH / DELETE）、
`supports[].joint`、编组 `jointIds`、构件 `interiorJoints`；AI 写工具接受 / 返回
joint id（`joints` / `joint` / `jointIds` / `masterJoint` / `slaveJoint`）。

**未删除的 `member-end`**：时间序列荷载的 `DocumentTimeSeriesLoad.target = {member, end}`
仍是**稳定构件端锚点**（不是派生的结点号），v7 里尚无 joint 版本。它是本 ADR 之后
唯一的 `member-end` 语义，构造 / 编辑时逐条换算成 joint，不能继续扩用。

### D3 格式策略：只读 v7，v4–v6 不再支持

- **打开只接受 v7**（`formatVersion: 7`）。v4 / v5 / v6 文件由
  `assertOpenable` / `normalizeOpenDocument` 显式报 `format-version-unsupported`，
  消息说明本程序只支持 v7、需要把旧文档重建或导出为 v7；**没有"打开时自动迁移"**。
- **迁移层已删除**：`migrateProjectDocument`（v4→v5→v6）、`migrateV6ToV7`（打开入口）、
  `migrateLegacyResponseSpectra`（工况内联谱 → 命名谱）与响应里的 `migratedFrom` 位都
  不存在了。旧格式的处置只有"重建 / 外部导出"，不提供产品内转换。
- **坐标形状构造核心保留**：`documentV7FromV6Shape` 只服务最小模型新建
  （`normalizeDocumentV7`）与测试夹具——它把内存里补齐的 **v6 形状**落成 joints，
  不是文件兼容层。`FORMAT_VERSION`（= 6）只作为这个中间形状与 v6 内容校验器的版本号。
- **legacy 内联谱被拒绝**：v7 文档带 `spec.spectrum` 时由 v7 校验器报
  `case-spectrum-legacy-unsupported`（可操作错误码），不再静默迁移为命名谱；工况
  只能按 `spec.spectrumId` 引用 `responseSpectra[]`。
- **新建 / 编辑**：只产出 v7。`StructModelStore.documentV7()` 是唯一文档出口；
  `StructModelStore.from` / `open` 只接收 v7（构造器接收不含 `formatVersion` 的最小
  工程模型并直接构造 v7）。
- **保存**：只写 v7。demo 新建项目与 `POST /api/workspace/save` 都直接写 v7
  `project.json`（`workspace-projects.ts`），落盘形状恒为 `formatVersion: 7` +
  `joints[]` / `nextJointId`。
- **不提供降级**：没有 v7 → v6 的写回实现。`toV6View` 只是打开校验边界与测试用的
  只读投影，不能当文件格式用。

### D4 只读兼容边界：已删除

原先按 v6 形状读几何的只读消费者已全部迁到 v7（本 ADR 的后续任务，P30）：

- **设计验算**：`bio-plugin-steel-design` / `bio-plugin-concrete-design` 直接消费
  `ProjectDocumentV7`，构件几何经 `members[].joints` + `joints[].coords` 在插件内做一次
  局部适配；
- **规范验算 / 组合 / 塑性铰**：`bio-plugin-norm-cn` 与 `bio-plugin-struct-multistory`
  的指标、验算、组合生成与容量提案都改吃 v7；
- **工作台**：`runChecks` / `generateCombinations` / `plasticHingeProposals` /
  `fillPlasticHinges` 直接把 `store.documentV7()` 交给插件，不再投影；
- **打开路径校验**：`validateDocumentForOpen` / `validateForAnalysis` 是唯一仍在
  包内使用 `toV6View` 的地方——它是**校验边界**（v7 校验器之外，荷载 / 工况 / 组合 /
  定义级规则仍只有 v6 实现），投影只在校验时发生，不进入编辑 / 派生 / 显示路径。

`packages/bio-struct-analysis/src/legacy-v6-view.ts` 与 `./legacy-view` 子路径已删除；
投影实现只留在 `migrate-document.ts`（坐标形状构造核心同文件），并仅经 `test-only`
子路径暴露给测试。`scripts/check-no-v6.mjs` 的剩余白名单因此只含**真实边界**
（坐标形状构造 / 校验 / 测试夹具 / 模板输入），每条都写明了理由。

### D5 术语

用户可见的"节点" = joint（v7 文档实体，有持久 id）；有限元 / 结果里的"结点" = node
（派生产物）。v7 文档与工具输出不得再把 joint 说成"坐标簇 / 不是实体"。源码注释里
残留的 v6 说法按"代码为准"逐步清理，文档一律按 v7 口径写。

## 理由

1. **四条结构性问题同时消失**：文档里有节点实体后，显示不再需要镜像；支座 / 荷载锚
   joint id；编组节点成员是 id 集合；IR 结点 id 与文档 joint id 1:1（细分内部结点
   用 `an:<n>` 独立命名空间），结果绑定不再依赖两份编号实现对拍。
2. **未上线，兼容层是纯成本**：没有已发布客户端 / 磁盘项目需要养 v6 双字段。保留
   `snapshot()` / `toV6View` 的公共出口只会让新代码继续写 v6，制造两套真相
   （AGENTS §0.2 / §0.3：不为未完成的复杂度拆掉能跑的东西，也不做预防性兼容）。
3. **一次性硬切比"双写一周期"可验证**：迁移对拍 + 全量测试 + `check:no-v6` 守卫
   把"还有谁在写 v6"变成可执行的失败，而不是靠时间表。
4. **兼容边界必须是临时的**：`legacy-view` 曾经是唯一收口（一个文件、一个子路径、
   带 `@deprecated` 与白名单）；所有只读消费者迁到 v7 后它已删除，收口完成。
   投影实现只剩在校验边界与 `test-only` 里，不再是产品导出。

## 被否方案

| 方案 | 否决理由 |
|---|---|
| 保留 v6 双字段（`points` 与 `joints` 并存）一个版本周期 | 未上线，没有外部消费者需要过渡；双字段必然漂移（谁是真几何、校验按哪份），且让"编辑只写 v7"变成口号 |
| 保留公共 `toV6View` / `snapshot()` 出口 | 公共出口 = 默认合法路径；新代码会继续投影回 v6，硬切永远收不了口 |
| 版本化 HTTP 端点（`/api/v6/...`）并存 | 没有已部署客户端；两套端点要双份测试与双份 bug |
| v6 → v7 增量惰性迁移（读到哪迁到哪） | 仓库内会长期同时存在两种文档，派生 / 哈希 / 撤销都要分支；一次性迁移的失败面更小、可回滚点更清楚 |
| 保留 `isolatedNodes` 与 `joints` 两套节点身份 | 同一坐标会有两个身份，删点 / 移动 / 编组必须选一个；这正是要消灭的歧义 |
| 用坐标作为 joint 的稳定键（不引入 id） | 坐标一改身份就变；编号量化后仍会因浮点 / 合并顺序漂移（v6 的根因） |

## 后果

**正面**

- 文档更小、更可 diff：坐标只出现一次；构件只存 topology + 属性。
- 编辑语义确定：移动节点 = 移动 joint，所有引用一起走；删节点有引用清单与 409/领域错误。
- 结果绑定简化：joint id 与 IR node id 一致，减少一类"编号对不上"的缺陷。
- AI / HTTP / 导入导出有同一套 id 语义；旧字段被显式拒绝而不是静默换算。

**负面 / 风险**

- 迁移是单点风险：v6 文档若有畸形几何（重合点、零长构件、非共面四角面），迁移必须
  报问题并继续，不能崩；对拍（fingerprint / 计数 / 坐标）是唯一可信的验收。
- 回滚不可行（见下）；只能前向修复或丢弃切换后产生的文档。
- 设计 / 规范 / 多高层插件与工作台已迁 v7；产品响应不再下发 v6 文档。
- 文档 / 验收脚本 / 手册需要同批更新；`docs/ui-mockups/real/` 下仍有一批按 v6 形状
  断言的验收脚本由另一分支统一更新（任务书口径 49 个），本分支不改脚本。

### 回滚不可行性

- v7 文档写 `formatVersion: 7`；切换前的读盘版本门只接受 v4 / v5 / v6，会**拒绝打开**。
- 没有 v7 → v6 的写回实现：`toV6View` 是只读投影，投影丢失 `interiorJoints`、joint 身份
  与 `nextJointId`，不能作为文件格式往返。
- 即使把代码回退到切换前，切换后保存的文档、结果缓存（按 joint id / `inputHash`）、
  S2K 导出的 joint 编号都已按 v7 生成，回退后无法无损复原。
- 因此本决策的"回滚"只有两种：**前向修复**，或在未上线阶段**丢弃切换后产生的文档**
  并回到切换前提交。不提供产品级降级路径。

## 格式 / 采用检查表

1. `pnpm run build` + `pnpm test`：v7 契约 / store / 派生 / 端点 / AI 工具全量通过。
2. `pnpm run check:no-v6`：产品代码没有重新引入 v6 编辑视图；白名单只允许已登记的
   只读边界。
3. 旧格式拒绝：v4 / v5 / v6 文件打开时得到可操作的 `format-version-unsupported`；
   带 legacy 内联谱的 v7 文档得到 `case-spectrum-legacy-unsupported`。
4. 打开 v7 → 编辑 → 保存 → 重开：落盘恒为 v7（`joints[]` / `nextJointId`），
   往返不丢字段、不需要任何迁移。
5. S2K 导入导出 round-trip：joint 编号、构件 connectivity、支座 / 结点荷载 / 编组
   按 v7 joints 往返（ADR-0053 / ADR-0055 的 P23 修订）。
6. `pnpm run check:ai-tools`：手册与工具注册表一致；`docs/ai-tools` 不再描述 v6 字段
   为现行契约。

## 关联

- 设计与执行记录：[`docs/schema-v3-joints-refactor-plan.md`](../schema-v3-joints-refactor-plan.md)
- 被取代的锚点 / 编组形状：[ADR-0042](0042-group-members-links-and-nodes.md)、
  [ADR-0043](0043-geometry-move-tools-and-struct-prompt.md)、
  [ADR-0047](0047-geometry-transform-tools.md)（保留为当时的决策记录）
- 后续（不在本 ADR 范围）：时间序列荷载锚点改 joint。只读消费者迁 v7、删除
  `legacy-view`、AI 只读工具直读 v7、磁盘 `project.json` 只写 v7 均已完成。

## 2026-12-31 修订：v9→v10 唯一白名单迁移

- 本文的 v7 硬切结论不变：v4 / v5 / v6 文件仍拒绝，v6 兼容层与 v6 迁移层不恢复。
- [ADR-0099](0099-document-v10-and-migration.md) 新增 **v9→v10 单向无损迁移**作为唯一白名单例外；
  它是 v7 硬切之后的独立升级，不是恢复旧的 v6→v7 迁移链。v8 及更早仍按版本门拒绝。
