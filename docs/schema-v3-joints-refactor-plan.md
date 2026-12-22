# 文档模型 v7（joints 一等实体）重构计划

> **历史计划**：本文记录 v7 重构；当前文档格式已是 **v9**。字段级现行 schema 见
> [结构持久化存储 Schema 说明](struct-persistence-schema.md)。
> 状态：**Phase 0–7c 已完成**（2026-12-04，集成分支 `afd4ac16`；各阶段 commit 见 §11.1）。
> Phase 5–6 已并入 Phase 7（对外切换与清理）。决策与删除面见
> [ADR-0056](adr/0056-struct-document-v7-joints-first.md)；本文档保留计划、
> 逐阶段执行映射与遗留清单，字段级现状以 ADR-0056 为准。
> 目标：把结构文档模型从"坐标内联"改为"节点（joints）一等实体 + 构件只存拓扑与属性"（formatVersion 6 → 7），
> 同时把"分析模型生成 + 映射表"固化为求解期契约。
> 明确不含：NURBS 自由曲线/曲面与等几何分析（长期路线，本计划只预留扩展点）。

## 1. 为什么做

现状的坐标内联模型在四个地方已经露出结构性问题（均为代码事实，不是偏好）：

1. 显示结点要靠客户端 `deriveNodes` 镜像（`bio-plugin-struct-workbench/client/nodes.js`），因为文档里没有结点实体；
2. 支座/节点荷载只能锚 `{ kind: 'member-end', member, end }`，`document.ts` 注释自认"语义等价于引入 joint 实体，成本低一个量级"；
3. 编组的结点引用必须把坐标按 1 µm **量化后存进 `Group.nodeRefs`**（否则 `0.30000000000000004` 与 `0.3` 会被当成两个点）；
4. 结果按派生出的结点/单元编号绑定，所以"显示编号 == IR 编号"需要靠两份实现 + 对拍保证。

改成 joints 一等实体后，以上四条同时消失，并且给将来 NURBS/等几何留下干净的扩展点。

## 2. 影响面（实测）

### 2.1 代码规模

| 文件 | 行数 |
|---|---|
| `packages/bio-struct-analysis/src/document.ts`（契约类型） | 4 672 |
| `packages/bio-struct-analysis/src/validate-document.ts`（校验） | 8 756 |
| `packages/bio-struct-model/src/store.ts`（编辑仓库） | 10 065 |
| `examples/bio-demo-web/src/struct-edit.ts`（HTTP 请求层） | 6 181 |
| `packages/bio-plugin-struct-workbench/src/workbench.ts`（工作台服务） | 3 332 |

### 2.2 读/写几何字段的文件（非测试）

`grep -rl "\.points|corners|vertices|nodeRefs|member-end"`：

| 包 | 文件数 |
|---|---|
| `bio-plugin-struct-workbench/client` | 21 |
| `examples/bio-demo-web/src` | 23 |
| `bio-plugin-struct/client` | 16 |
| `bio-struct-analysis/src` | 12 |
| `bio-struct-model/src` | 3 |
| `bio-plugin-struct-workbench/src` | 1 |
| `bio-plugin-struct-tools/src` | 2 |
| **合计** | **78** |

### 2.3 测试与验收

- 结构域测试文件：**346** 个，其中 **158** 个直接构造/断言几何（`points/corners/vertices`）。
- 真机验收脚本：`docs/ui-mockups/real/*.mjs` 共 **268** 个，其中 **113** 个访问 `/api/state`、`/api/struct/state` 或 `/api/struct/members`，**38** 个直接断言 `points`。
- 全量 `node --test`：10 604 tests / 10 587 pass（2026-12-03 基线）。

### 2.4 受影响的对外面

| 面 | 影响 |
|---|---|
| `POST /api/struct/members`（create/update/remove/translate） | 入参 `points` → 应支持 `joints`（保留坐标入参做吸附适配） |
| `POST /api/struct/members/batch-update`、`batch-patch`、`batch-remove` | 保持不变，但内部按 joint 操作 |
| `GET /api/state` | `nodes`/`members` 改为由 joints 生成；`projectDocument` 结构变化 |
| `GET /api/struct/state` | 快照新增 `joints`；`memberToElements` 保留 |
| 求解/结果 | IR 结点 id = joint id（1:1）；细分内部结点用独立命名空间 + 映射 |
| S2K 导出 / DXF 导入导出 / 3DM | S2K 天然有 joint 表（更简单）；DXF 需吸附建 joint |
| AI 工具（结构类） | 凡接受/返回构件几何的工具 schema 变化（保留坐标入参适配） |
| 文档持久化 | `formatVersion` 升级；旧文档自动迁移 |

## 3. 目标 schema（v7）

```ts
ProjectDocument {
  formatVersion: 7
  joints: { id, coords: [x,y,z], name? }[]      // 唯一几何来源
  members: [
    { id, kind:'frame',   joints:[i,j], sectionId, materialId,
      beta?, offsets?, releases?, segments?, taper? },
    { id, kind:'surface', joints:[a,b,c]|[a,b,c,d], surfaceSectionId, behavior?, thickness? },
    { id, kind:'solid',   joints: 4|6|8, materialId },
    { id, kind:'link',    joints:[i,j], stiffness, nonlinear? }
  ]
  supports:  { id, joint, preset, axes? }[]
  patterns:  { id, name, loads: Load[] }[]      // nodal→joint；line/surface/...→member
  loadCases / loadCombinations / stages
  groups:    { memberIds, jointIds, linkIds }[]
  // isolatedNodes 取消：无构件引用的 joint 即孤立结点
}
```

删除的字段：`members[].points / corners / vertices`、`supports[].target`（`member-end`）、
`Group.nodeRefs`、`isolatedNodes`、时程荷载的 `node` 回退字段。

### 3.1 构件内连接点（T 形 / 中段交点）

**决定：不把被穿过的构件拆成两根**。文档层仍是**一根完整构件**，只在构件上记录"内部连接点"：

```ts
{ id, kind:'frame', joints:[i,j], interiorJoints?: jointId[], ... }
```

- `joints:[i,j]` 是两端连接点（工程对象的身份不变）；
- `interiorJoints` 是落在该构件直线段内部的连接点（T 形接头、中段交叉点），**按沿杆顺序**保存；
- 派生时把每个内部连接点投影成参数 t、排序去重，再将构件切成 `k+1` 个单元 —— 这正是现有 `member.segments` 已经在做的事（一根构件 → 多个单元、`memberToElements` 一对多），只是切分位置由"等分"变成"指定点"。

好处（与"拆成两根构件"对比）：
- **工程语义**：截面赋值、构件级结果包络、钢结构/混凝土设计验算、构件级荷载都作用在"一根构件"上；拆开会把一根梁变成两根，设计对象和结果都碎了；
- **id 稳定**：T 形连接/断开不改变构件 id、不产生 id 水位上涨、不影响编组/结果缓存/AI 引用；
- **用户可见**：画布上仍是一根线 + 一个结点，符合 SAP2000 的 frame object + auto-mesh at joints；
- 派生侧零新增成本：一对多映射已存在。

约束（必须校验）：
- 内部连接点必须落在构件直线段上（叉积/距离容差内），否则报 `member-interior-joint-not-on-member`；
- 移动构件端点或内部连接点后要重新校验（偏离直线 → 拒绝，或将来升级为折线/曲线构件）；
- 删除内部连接点 = 断开该 T 形连接（一步撤销；若该 joint 仍被其它构件引用则保留）；
- 载荷：构件级线荷载按单元长度/形函数分配到各单元；构件级结果按 `memberToElements` 聚合回构件（已在做）。

保留但语义收紧：`nextId` 同时覆盖 joints 与构件/支座/连接/组（或分两个水位线，见 §7）。

## 4. 求解期契约（分析层）

```
solve(document):
  joints → analysisNodes（id 相同）
  frame 构件按 taper/segments 细分 → 内部分析结点（id 命名空间 `an:<n>`，不是文档 joint）
  surface/solid 网格化 → 边界结点沿用 joint id，内部结点 `an:<n>`
  产出 maps:
    memberToElements / elementToMember
    surfaceToElements
    jointToAnalysisNodes: Map<jointId, { nodeId, weight }[]>   // 荷载/支座摊派
    loadAnchors: 每个荷载 → 网格结点集
  结果按 analysisNode/element id 存；显示用 maps 回绑到 joint/member
```

关键不变量：**文档 joint id 与结果结点 id 一致**（细分内部结点除外），因此结果展示不再需要"派生编号 == 投影编号"的对拍。

## 5. 分阶段计划（每阶段独立合并、可回滚）

### Phase 0 — 性能基线（无 schema 变更）
- 统一派生缓存（按文档 revision，消除"一次编辑派生 3–4 次"）。
- `/api/state` 去掉重复坐标（members 只带 nodeIds）+ gzip。
- **Gate**：计数断言（一次编辑只派生一次）；100k 模型 `/api/state` ≤0.4 s（服务端）+ 传输 ≤3 MB。

### Phase 1 — 契约层 v7 + 迁移 + 只读适配器
- `document.ts` 增加 v7 类型；`validate-document.ts` 增加 v7 规则（引用完整性、零长、面退化、体块顶点数）。
- `migrateV6ToV7(document)`：坐标 → joints（1 µm 合并，**按 v6 派生时的结点顺序分配 id**，保证与旧编号一致）；
  `member+end` → joint id；`Group.nodeRefs` → joint id；`isolatedNodes` → 无构件 joints；`nextId` 重算。
- 只读适配器 `toV6View(documentV7)`：把 v7 投影回旧形状，供**尚未迁移**的代码与验收脚本使用（标 `@deprecated`）。
- 打开旧文档自动迁移（v4 / v5 / v6 / v7）；保存只写 v7（demo 磁盘落盘已切，见 §11.2）；
  **P36 修订**：迁移层已删除，打开只接受 v7（v4 / v5 / v6 显式拒绝）；
  v4|v5|v6 只在打开时迁移一次，**不保留一个版本周期的只读兼容**（§7.0 的用户裁决）。
- **Gate**：迁移对拍——同一 v6 文档迁移后，重新派生出的 IR `fingerprint`、结点数、单元数、荷载/支座数量与 v6 派生完全一致；全量测试通过。

### Phase 2 — 模型层（StructModelStore）
- 结点操作：`addJoint / updateJoint / moveJoint / removeJoint / joinJoints / splitJoint`（引用完整性守卫 + 引用清单 + 一步撤销）。
- 构件 CRUD 改收 `joints`；坐标入参保留（内部按容差吸附到 joint，写入口显式记录吸附结果）。
- 事务/批量原语（`removeMembers`、`updateMemberPatches`、`addMembers`）适配 joints；undo 快照结构同步。
- **Gate**：store 全量测试 + 迁移对拍 + 编辑性能（10 万构件改 1 根 <100 ms）。

### Phase 3 — 派生层
- `derive` 从 joints 直接建分析结点，取消容差合并；按 `member.interiorJoints` 的 t 排序切分单元（与 `segments` 等分叠加），细分产生 `an:<n>`；产出 §4 的映射表。
- 结果哈希（`inputHash`/`fingerprint`）口径保持"对同一物理模型稳定"。
- **Gate**：同一模型的 v6/v7 派生 IR 逐字段一致（对拍工具）；femrs 数值基准回归（静力/模态/屈曲/施工阶段）。

### Phase 4 — 服务与客户端
- `/api/state` 由 joints 生成 nodes/members；响应**先保持旧形状**（内部用 joints，外部仍回 `nodes/members`），减少客户端改动。
- 视口/面板/拾取改用 joint id 内部表示；`deriveNodes` 镜像退役（或降级为投影）。
- **Gate**：画布/树/属性/表格/框选回归；113 个结构验收脚本不改也通过（依赖 Phase 1 的 v6 视图 + 旧响应形状）。

### Phase 5（已并入 Phase 7）— AI 工具与验收脚本
- 结构类 AI 工具 schema：新增 joint 引用（`jointIds`），旧 `points` 入参保留适配；手册重新生成（`pnpm run docs:ai-tools`）。
- 验收脚本更新：优先补 joint 断言，移除对 `points` 的重复断言；新增"迁移后旧项目仍可打开"用例。
- **Gate**：`check:ai-tools`、AI 工具测试、38 个断言 points 的脚本全部更新并通过。

### Phase 6（已并入 Phase 7）— 清理与文档
- 删除 `toV6View` 适配器、`member+end` 锚点、`Group.nodeRefs`、`isolatedNodes` 遗留分支。
- 新增 ADR（v7 决策、锚点模型、分析层映射契约）；更新 `AGENTS.md` 相关段落。
- **Gate**：全量测试 + 全量验收 + 文档格式往返（v7 保存/重开）。

## 6. 风险与对策

| 风险 | 对策 |
|---|---|
| 编号漂移（结果绑错构件） | 迁移时按 v6 派生顺序分配 joint id；Phase 1/3 各做一次全量对拍（fingerprint + 逐结点坐标） |
| 引用完整性漏洞 | 所有写入集中在 store 守卫；校验器兜底；每个操作配"悬空引用"测试 |
| 迁移把本应分开的点合并 | 迁移报告列出合并组数与样本；提供 `--no-merge` 只读模式供复核 |
| 113 个验收脚本大面积失败 | Phase 1 提供 v6 只读视图 + Phase 4 保持响应形状，脚本改动集中在 Phase 5 |
| 并行分支冲突 | 重构期间冻结 struct 域其它改动，或按阶段开短分支 + 每日 rebase |
| 编辑期数组复制开销 | 复用 P2/P3 的批量原语；joints/members 数组按需复制，避免逐根 `replaceById` |
| AI 工具契约破坏 | 保留坐标入参适配层，schema 只增不改；手册与测试同步 |

## 7.0 已拍板的决策（2026-12-03）

1. **id 水位线**：joints 与几何实体**各用各的** `nextId`（两个独立水位线）。
2. **面/体块顶点顺序**：沿用现有 `corners` / `vertices` 顺序，不新增绕向规则。
3. **锚点类型**：类型里**预留** `{ kind: 'member', t }` 联合分支（实现只支持 joint，NURBS 时再启用）。
4. **`member-end` 锚点**：迁移完成后**彻底删除**，不留只读遗留分支。
5. **Phase 3 同期做**元素细分与映射表。

**对外形状**：整个文档模型改造期间 \`/api/state\`、\`/api/struct/state\`、编辑端点、AI 工具
**保持现有形状**；对外接口用 joints 简化的"更简洁形态"放到 Phase 7（文档改造全部完成后）再做。

**兼容策略更新（2026-12-03，用户裁决）**：项目未上线，**不需要向后兼容**。
- Phase 7 采用**硬切**：`/api/state`、`/api/struct/state`、编辑端点、AI 工具一次性切到 v7/joints，
  不保留 v6 双字段、不保留 `toV6View`、不保留 `member-end` / `Group.nodeRefs` / `isolatedNodes`；
- 新文档只写 `formatVersion: 7`；
- 唯一保留的是**数据迁移** `migrateV6ToV7`（打开旧 v6 文档时自动升级，属数据转换而非兼容层）；
- 113 个结构验收脚本与 AI 工具手册同批更新，不做兼容层过渡。

## 7.1 待定决策（历史记录，已由 §7.0 回答）

1. **id 水位线**：joints 与几何实体共用 `nextId`，还是各自一个？（影响迁移与 S2K 导出）
2. **面/体块的 joint 顺序**：是否显式规定绕向/顶点顺序，还是沿用现有 corners/vertices 顺序（推荐后者，迁移零成本）。
3. **是否保留 "member + 参数锚点"**：现在用不到（直线构件），但 NURBS 会需要 `{kind:'member', t}`；建议 Phase 1 就在类型里留联合分支，但实现只支持 joint。
4. **旧的 `member-end` 锚点**：迁移后彻底删除（推荐），还是保留只读一个版本周期？
5. **是否同期做"分析层拆分"（元素细分 + 映射表）**：Phase 3 建议一起做，否则结果绑定仍要临时编号。

## 8. 工作量估算（不含 NURBS）

| 阶段 | 估算 |
|---|---|
| Phase 0 性能基线 | 1–2 人日 |
| Phase 1 契约 + 迁移 + 适配器 | 3–4 |
| Phase 2 模型层 | 4–6 |
| Phase 3 派生层 | 4–6 |
| Phase 4 服务/客户端 | 3–5 |
| Phase 5 AI 工具 + 验收脚本 | 3–4 |
| Phase 6 清理 + ADR | 1–2 |
| **合计** | **≈19–29 人日** |

## 8.1 新增 Phase 7：对外接口简化（文档改造完成后）

Phase 0–4 完成后，v7 已是内部唯一格式（读路径也直吃 v7）。本阶段一次性切换对外形状并清理：

- \`/api/state\` 的 \`members\` 去掉重复的 \`from/to\`（坐标只随 \`nodes\` 下发一次），响应体积可降约 10 MB/100k；
- 编辑端点与 AI 工具直接接受/返回 \`joints\` / \`jointIds\`（坐标入参保留为兼容捷径）；
- S2K 导出直接用 joints 表；DXF 导入的吸附报告进入响应；
- 验收脚本与手册同步更新。

此阶段才允许破坏旧响应形状（需版本化端点或一次性升级说明）。

## 9. 成功判据

- 迁移对拍：v6 文档迁移后 fingerprint/结点/单元/求解结果逐字段一致；
- 编辑：10 万构件改 1 根 <100 ms；删/改 1000 根 ≤ 一次派生（约 2 s）；
- 显示：打开模型**零 IR 派生**，`/api/state` ≤0.4 s（100k），传输 ≤3 MB（gzip）；
- 346 个结构测试与 113 个结构验收脚本全部通过；
- v7 保存/重开往返稳定；旧 v4–v6 文档打开时**一次性迁移到 v7**（不保留只读兼容周期）。

## 10. 本计划不做

- NURBS / 等几何（只留 `geometry` 层与 `member.geometryId` 扩展点，不实现）；
- 跨会话持久 joint 身份之外的实体变更；
- 一次性大爆炸迁移（必须按阶段合并，每阶段可独立回滚）。
  **注**：阶段级回滚只适用于合并过程中；v7 硬切最终落地后整体不可回滚
  （文档格式 / 结果绑定 / 导出编号都已按 v7 生成，见 ADR-0056「回滚不可行性」）。

## 11. 执行结果（2026-12-04）

### 11.1 阶段 → commit

| 阶段 | 内容 | 合并 / 关键提交 |
|---|---|---|
| Phase 0 | 派生结果按文档 revision 缓存、校验结论按 revision 缓存 | `a6edbc5f`（perf-p4phase0）、`ba3eace5`（perf-p6phase0b）、`774f555e`（派生缓存上限） |
| Phase 1 | v7 契约 + `migrateV6ToV7` + v6 只读视图 | `654fedf9`（feat-p5phase1，`88d5184a`） |
| Phase 2 | `StructModelStore` v7 内部表示（joints 一等实体） | `bc8c223c`（feat-p7phase2，`32f0cd6a`） |
| Phase 3 | 派生直吃 v7 joints、`an:<n>` 内部结点 + 映射表 | `4f053d4f`（feat-p8phase3，`c5a921ad`）、`32c874ed`（fix-p8phase3，`13ba934a`） |
| Phase 4 | 只读派生出口直接消费 v7，读路径不再投影 | `b4efedbb`（perf-p9phase4，`35833520`） |
| Phase 7a | `/api/state` 坐标只随 nodes 下发 + 客户端补水 | `c1a93fb8`（perf-p10phase7a，`5a8f832a`） |
| Phase 7b | 显示路径硬切 v7、退役 `deriveNodes` 镜像 | `84525542`（feat-p11phase7b，`b9167d09` + `a75d28c5`）、`2a05efd2`（typecheck 门禁） |
| Phase 7c-4 | 删除 v6 编辑视图（`snapshot` / `toV7PreservingJoints` / HTTP v7-only / viewport joints / `check:no-v6`） | `4fee4b96`（feat-p21c4；WIP `8fb7639b`） |
| Phase 7c（其余） | 编辑面 / 端点 / 面应变 / 变换复制 / 校验补齐 / S2K·DXF 直切 | `8424d0c3`（feat-p17edit）、`91915d3c`（feat-p18c2）、`1e1394b3`（feat-p19strain）、`949660f2`（feat-p20c3）、`49541a36`（fix-p22validate，`043d3763` / `e370c374`）、`afd4ac16`（feat-p23s2k，`7f174ba0` + `4839d489`） |

> 旧文档打开迁移的两处缺陷已修复（任务书给出 `77d26bce` / `a7545db8`）；本 worktree
> 的 git 对象库检索不到这两个短哈希（可能来自另一环境 / rebase 前），阶段归属以
> 集成分支的合并提交为准。

### 11.2 遗留（v7 已完成之外的已知边界）

| # | 遗留 | 现状 / 退出条件 |
|---|---|---|
| 1 | `legacy-view` 只读投影 | **已删除**（P30）：`bio-struct-analysis/src/legacy-v6-view.ts` 与 `./legacy-view` 子路径移除；投影实现只在 `migrate-document.ts`（与坐标形状构造核心同文件），经 `test-only` 暴露给校验 / 测试对拍。`check-no-v6` 白名单只剩构造 / 校验 / 测试夹具 / 模板输入等真实边界 |
| 1a | `bio-plugin-struct-workbench/src/workbench.ts` 的内部设计路径 | **已迁 v7**（P30）：`runChecks` 的 `CheckContext.document`、组合生成、塑性铰提案 / 回填直接吃 `store.documentV7()`；打开路径校验走 `validateDocumentForOpen(store.documentV7())`（投影只在校验边界） |
| 1b | `examples/bio-demo-web/src/model.ts` / `workspace-projects.ts` | 已迁 v7：工作区 `document` 字段、磁盘 `project.json` 只写 v7；提交的模板输入仍以构件端锚点描述支座，装配时由 `documentV7FromV6Shape` 落成 joint |
| 1c | AI 只读工具与 demo 只读索引 | **已迁 v7**（P28/P29）：`bio-plugin-struct-tools` 与 demo 只读索引直接消费 `documentV7()`；`struct.list_joints` 返回 joint id |
| 1d | DXF 导出 | 已直切 v7（`documentV7()`）；S2K 导入 / 导出与 DXF **导入**同样是 v7 |
| 1e | 时间序列荷载锚点 | `DocumentTimeSeriesLoad.target` 仍是 `{member, end}`（稳定的构件端锚点，不是派生结点号）；v7 尚无 joint 版本，属唯一保留的 `member-end` 语义 |
| 1f | v4–v6 打开 / 迁移层 | **已删除**（P36）：`migrateProjectDocument` / `migrateV6ToV7` / `migrateLegacyResponseSpectra` / `migratedFrom` 全链移除；打开只接受 v7（v4 / v5 / v6 显式报 `format-version-unsupported`），legacy 内联谱由 v7 校验器报 `case-spectrum-legacy-unsupported`。`documentV7FromV6Shape` 降为"最小模型构造 / 测试夹具"的坐标形状构造核心 |
| 2 | 验收脚本 | `docs/ui-mockups/real/` 下仍有一批按 v6 字段（`points` / `formatVersion`）断言的脚本（任务书口径 **49 个**）在另一分支统一更新；本分支不改验收脚本 |
| 3 | `docs/` 历史文档 | `p*.md` 交付说明、`docs/acceptance/*`、`docs/ui-mockups/real/*.md` 是**当时的**记录；其中涉及 v6 文档字段的已在文件头标注「历史记录（v6 口径）」（验收目录另见 `docs/acceptance/README.md`），其余 `points` 是 DXF / 曲线几何，与文档模型无关。现行契约见 ADR-0056 与 `docs/struct-data-inventory.md` |
| 4 | 源码注释 | 少量 v6 注释（如 `struct-edit.ts` 头部的「文档层没有结点实体」）仍在；不属于产品行为，按"代码为准"在后续清理，不在本计划范围 |

### 11.3 历史文档标注规则

- **现行契约**：`docs/ai-tools/*`、`docs/struct-*`、`docs/solid-elements.md`、
  `docs/sap2000-parity.md`、本计划 §11 按 v7 改写；`docs/architecture/geometry-transform-design.md`
  保留为历史设计记录（文件头已标注）。
- **历史记录**（`p*.md` 交付说明、`docs/acceptance/*`、`docs/ui-mockups/real/*`
  验收与截图说明）：保留当时字段，文件头加「历史记录（v6 口径）」标注；不得据此
  实现新代码。
- **术语**：本文正文写于 v6 期，沿用当时"结点 = joint"的措辞；现行规范是
  **节点 = joint**（文档实体）、**结点 = node**（派生有限元结点），见 ADR-0056 D5。
  新增内容一律按现行规范写。
- 代码 / 文档冲突时**以代码为准**并登记到本表；不要用文档反推代码应该是什么。
