# 结构设计 ADR 落地路线图

> 状态：**执行中**（2026-11-20 起）
> 依据：[ADR-0017](adr/0017-struct-core-and-specializations.md)（三层数据与编排）、
> [ADR-0018](adr/0018-norm-checks-as-plugins.md)（规范验算插件）、
> [ADR-0019](adr/0019-material-and-section-libraries.md)（材料/截面库）
> 协作规则见 [AGENTS.md](../AGENTS.md)。本文件只写**做完了没有**与**谁在做**。

---

## 0. "完成"的判据

一个 ADR 只有同时满足下面四条才算完成，否则只能是"部分落地"：

1. **契约存在**：ADR 里写的类型/服务/注册表在代码里有对应物，且有中文注释解释"为什么"；
2. **有实现**：至少一条真实链路跑通，不是只有接口；
3. **有测试**：覆盖 ADR 里的**决策点**（不是行覆盖），且断言能真的失败；
4. **有引用**：文档（数据清单/README/ADR 关联）指向实际代码，不指向计划。

---

## 1. 任务清单与状态

图例：✅ 完成 · 🔍 审计中 · 🔨 进行中 · ⏳ 待开工 · ⛔ 被依赖阻塞

| ID | 任务 | 覆盖 ADR | 分支 | 状态 |
|---|---|---|---|---|
| T1 | 文档层契约：`ProjectDocument`/`Group`/特化注册表/指标注册表/文档校验器 | 0017 §二§三§五§六§七§八§九 | `feat/struct-contract` | ✅ 已合并（`2628b21`，两轮审计 + CTO 定向复核） |
| T2 | IR 线荷载 + 端部释放 + hash 规范化 | 0017 §一（inputHash 绑定） | `feat/struct-ir-loads` | ✅ 已合并（`3c484a5`） |
| T3 | **测试类型检查修复**（`exclude` 继承缺陷 + 清理类型错误 + `defineTool` 的 `const P`） | 质量门（非 ADR） | `fix/test-typecheck` | ✅ 已合并（`c418ae3`）；**余两个包**待下一轮 |
| T4 | 存储层：`StructModelStore` ↔ `ProjectDocument` 往返、截面/材料引用、分组 CRUD、`nextId` 持久化 | 0017 §一§六 | `feat/struct-store` | ✅ 已合并（审计 2 high 修订后） |
| T4b | **派生补齐 IR 全域** + 自重接通（density 全链路） | 0017 §一 | `feat/struct-derive-ir` | ✅ 已合并（复审 1 blocker 修订后） |
| T4c | femrs 适配层接受显式截面特性 `A/Iu/Iv/J`（与 `b/h` 二选一，绝不混用） | 0017 §六 | `feat/struct-props` | ✅ 已合并 |
| T5 | 求解器注册表（纯契约，`pick` 显式失败） | 0017 §十 | `feat/struct-solvers` | ✅ 已合并（`200e1a7`）· femrs 服务化留给 T6 |
| T6 | 编排 workbench：`ctx.structAnalysis` + 三个注册表（solvers / specializations / metrics），**不含 UI** | 0017 §十 | `feat/struct-workbench` | ✅ 已合并（审计 pass + 注册表统一） |
| T7a | 多高层特化：`bio-plugin-struct-multistory`（`storey` 分组种类 + 层指标） | 0017 §四 | `feat/struct-multistory` | ✅ 已合并（含指标契约扩 IR） |
| T7b | 装配迁移：profile/demo 改用 workbench + multistory；v1 文档升级接线 | 0017 §四 · 0020 §五 | `feat/struct-assembly` | ✅ 已合并 |
| T7c | 旧 `bio-plugin-struct` 收窄为**图纸提取**插件：删除 `derive`/`solve`（包名保留，README 说明职责） | 0017 §四 | `feat/struct-extract-only` | ✅ 已合并 |
| T6b | workbench 的槽位声明拆出独立类型入口，避免能力插件 type-import 整个插件入口 | 0017 §十 | — | ⏳ 开发者体验，非阻塞 |
| T4d | 构件 / 支座 的编辑 API（`addMember/updateMember/removeMember` + 支座 CRUD，34 例测试） | 0017 §十 | `feat/struct-edit` | ✅ 已合并 |
| T4e | 编辑后一致性提示：`edit/open` 后跑文档校验，`document-changed` 载荷带 `issues` | 0017 §十 · 0018 §七 | `feat/struct-edit-guard` | ✅ 已合并 |
| T4f | 编辑校验的**规模门限**（实测 1000 构件约 23–32 ms 均值、尾部 61 ms；4000 构件约 101 ms） | — | — | ⏳ 待模型变大再优化 |
| T7 | 多高层特化（已拆为 T7a + T7b） | 0017 §四 | — | 见下 |
| T8 | 材料/截面库：注册表契约 + `ctx.structLibraries` + 内置 `gb-cn` 库 + 导入即快照 | 0019 全部 | `feat/struct-libraries` | ✅ 已合并 |
| T9 | 规范验算：`CheckSpec`/`CheckResult`/`summarizeChecks` + `ctx.structChecks` + `bio-plugin-norm-cn`（GB 50011 5.5.1 层间位移角） | 0018 全部 | `feat/struct-checks` | ✅ 已合并 |
| T10 | workbench 界面客户端：模型树 / 属性 / 荷载三级 / 结果（85 例测试，**未经真人视觉验收**） | 0017 §十（UI 半边） | `feat/struct-workbench-ui` | ✅ 已合并 |
| T10b | 界面接线：client 清单项 + `/api/struct/state` + SSE 事件桥 + 客户端测试进 `pnpm test` | 0017 §十 | `feat/struct-ui-wiring` | ✅ 已合并（视觉仍未经真人验收） |
| T11 | 结构工具表：`struct.run` / `struct.check` / `struct.query_result` | 0016 + 0017 §十 | `feat/struct-tools` | ✅ 已合并 |

---

## 2. 波次

并行只在**文件所有权不重叠**时才成立。每波结束必须：审计 pass → CTO 全仓验证 → 合并 → 清理 worktree。

### 波 1（进行中）
- T1 修订完成 → 审计
- T2 审计中
- **两者都 pass 后合并**；`index.ts` 的 export 行冲突由 CTO 解决

### 波 2（合并后立刻）
```
T3  测试类型检查修复      ← 优先级最高，它是后续所有验证的前提
T4  存储层               ← 关键路径，后面一切都依赖它
T5  求解器注册表
```
T3 与 T4/T5 不重叠（T3 只动 `tsconfig.test.json` 与测试文件；T4/T5 动实现）。
但 **T3 会碰 T1/T2 刚写过的测试文件**，所以必须排在合并之后。

### 波 3
```
T6  编排（依赖 T4/T5 的接口）
T7  多高层特化（依赖 T4 的分组）
T8  材料/截面库（依赖 T4 的导入命令 + T1 的 origin）
T9  规范验算契约（只依赖 T1，可与上三者并行）
```

### 波 4
```
T10 界面      T11 工具表
```

---

## 3. 每波的固定流程

```
CTO 定接口 → 派开发（worktree + 分支 + 文件所有权）
          → 开发自验（tsc -b + 测试，贴真实输出）
          → 独立审计（不继承开发上下文；临时改坏实现验证测试真能失败）
          → needs_revision 退回原代理 → 再审计
          → CTO 全仓验证 + 看 diff + 处理冲突 + 合并
          → 清理 worktree + 更新数据清单的「现状」列
```

---

## 4. 已知障碍

| 障碍 | 影响 | 处理 |
|---|---|---|
| `tsconfig.test.json` 的 `exclude` 继承，**测试文件从不被类型检查** | 所有测试里的编译期断言都是假的 | T3 修；修之前禁止在测试里写 `@ts-expect-error` |
| 无浏览器（`browser_navigate` 报 No Chrome） | UI 只能做到"模块可加载 + 纯逻辑有测试" | T10 的验收含"人工在浏览器里过一遍清单" |
| femrs 只导出位移/反力/质量，**没有单元端力** | 结构分析的核心产出（内力）缺失，T9 的验算没有输入 | 需要 femrs 补 `elementForces`，排在 T6 之后单开 |
| femrs 的 `hinge` 只释放 ry+rz；同结点部分释放会报错 | 真实铰接节点需要拆结点 + node-tie，IR 没有 | 显式失败（已实现），等 IR 扩展 |
| `bio-host/tsconfig.json` 缺 `bio-settings` 引用 | 冷构建首跑报 TS2307 | ✅ T3 已修 |
| **`bio-struct-analysis` 与 `bio-struct-solver-femrs` 的测试仍未进类型检查** | T3 只覆盖了 10 个包 | 下一轮补（两包的 `tsconfig.test.json` 加 `exclude: []`） |
| **`bio-plugin-struct` 零测试**（179 行，`test` 脚本空跑） | 该包在 T7 会被改写成 `bio-struct-multistory` | T7 补测试 |
| `derive.ts` 的坐标量化与契约包的 `nodeKey` 是两份实现 | 边界上可能不一致 | T4 把 derive 切到 `nodeKey`，并补 `DEFAULT_RULES.nodeTolerance === NODE_SNAP_TOLERANCE` 断言 |

---

## 5. ADR 完成度（当前）

| ADR | 契约 | 实现 | 测试 | 状态 |
|---|---|---|---|---|
| 0017 三层数据与特化 | 🔨 T1 | 🔨 T1/T4 | 🔨 T1/T2 | 部分 |
| 0018 规范验算插件 | ⛔ T9 | ⛔ | ⛔ | 契约缺 `CheckSpec`/`CheckResult` |
| 0019 材料/截面库 | 🔨 T1（`origin`） | ⛔ T8 | ⛔ | 部分 |
| 0016 LLM 调用方 | ✅ | ✅（工具契约/桥/AI 插件/确认闸门） | ✅ | 余项：MCP 生成、`pre-execute` 瀑布、会话预算（非结构域必需） |

| T12 | 截面形状族：10 种形状（rect/circle/ring/h/box/tee/channel/angle/zed/polygon）+ `SectionShapeRegistry` + `principalAngle` | 0017 §六 | `feat/struct-shapes` | ✅ 已合并（派生指纹 v6） |
| T13 | **主轴转角的安全闸**：适配层遇到 `principalAngle ≠ 0` 显式拒绝（现在会静默按几何轴取惯性矩） | 0017 §六 | — | ⏳ 安全项，优先 |
| T14 | 圆角修正：`h`/`channel`/`tee`/`angle` 增加可选 `r`，缩小与 GB 规格表 2–5% 的系统偏差 | 0019 | — | ⏳ |
| T15 | 复合材料截面（期 1）：`SectionDef.parts` + 换算截面（钢管混凝土/钢骨混凝土） | 0019 | — | ⏳ 需契约演进 |
| T16 | 派生指纹 v5→v6 已做；`principalAngle` 在适配层的**完整**应用（需内核支持任意截面轴） | 0017 §六 | — | ⏳ 等内核 |
| T17 | 时程结果保留策略：按工况选择「每一步 / 仅最后一步」（SAP Results Saved 同类）；峰值始终保留，策略不进 inputHash | 0026 | — | ⏳ 设计已记录（[time-history-result-retention.md](time-history-result-retention.md)） |

---

## 6. 求解后端路线图（规划）

本地求解（wasm → 桌面原生 sidecar）与远程求解（任务式服务）已单独规划：
见 [roadmap-solve-backends.md](roadmap-solve-backends.md)。
建议在 P5.2b 与工程质量之后启动；里程碑 L1/L2（本地大模型）、R0/R1（远程可用）、
L3/R2/R3（规模与运维）、R4（混合路由），验收 p140–p142。

---

## 7. 远期功能（未排期）

- **只拉 / 只压单元**：非线性分析中按轴力方向门控刚度，只做只拉/只压，不做任意轴力限值。
  2026-11-28 记录为远期计划，暂不实施；语义、工作清单、风险与前置条件见
  [future-axial-gap.md](future-axial-gap.md)。

---

## 8. 下一版本已确认需求

- **非线性末态切线模态**：模态工况可使用已收敛非线性工况的末态切线刚度作为自振分析刚度；
  2027-01-02 确认下一版本支持。不得复用 `continuesFrom`；语义、风险、当前缺口与验收草案见
  [modal-end-state-stiffness.md](modal-end-state-stiffness.md)。
