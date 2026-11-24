# ADR-0024：工况即分析——每工况分析类型、显式续算与依赖图执行

- **状态**：已接受（CTO 决定；用户明确要求"参考 SAP2000，破坏性重构，不考虑向后兼容"）
- **日期**：2026-11-23
- **影响**：文档 schema（升版，**不做迁移**）、派生层、求解器适配层、编排层、界面、全部测试夹具
- **取代**：ADR-0022（施工阶段）中"阶段序列是唯一的状态传递机制"这一隐含假设；
  施工阶段被重构为"一类工况"而不是独立机制

---

## 背景

现状（重构前）的三个结构性问题：

1. **分析类型是模型级的**（`analysisConfig.type`），整个模型只能有一种分析。
   SAP2000 的做法是**每个工况自带类型**，同一模型里线性/非线性/模态/时程共存。
2. **工况之间没有依赖表达**。实际只有三条硬编码边：组合→工况、屈曲→参考工况、
   非线性→单一参考工况。无法表达"非线性工况 B 继承认 A 的末态刚度与材料状态"。
3. **没有状态机**。一个工况失败 → 整体抛错；无法表达"前置未完成 → Could Not Start"，
   也没有"删结果级联失效下游"。

SAP2000 的对应能力（作为对标基线，见
[Initial Conditions](https://help.csiamerica.com/help/sap2000/26/26.0.0/SAP2000/WebHelp/Menus/Define/Load_Cases/Initial_Conditions.htm)、
[Set Load Cases to Run](https://help.csiamerica.com/help/sap2000/26/26.0.0/SAP2000/WebHelp/Menus/Analyze/Set_Load_Cases_to_Run_and_Run_Analysis.htm)）：

- 工况类型：静力线性 / 静力非线性 / 施工阶段 / 多步静力 / 模态 / 反应谱 /
  时程（线性模态·线性直接·非线性模态 FNA·非线性直接）/ 屈曲 / 移动荷载 / 稳态 / PSD / 超静定；
- 非线性工况的初始条件：**Zero** 或 **Continue from State at End of Nonlinear Case**，
  继承位移、速度、应力、荷载、能量与**非线性变形历史**；续算工况的荷载是**增量**；
- 允许的续算对：非线性静力 ↔ 非线性直接积分可任意串联；FNA 只能接同模态工况的 FNA；
  线性时程永远从零开始；
- 执行靠状态机（Not Run / Could Not Start / Not Finished / Finished）+ 自动执行前置工况 +
  删除结果级联失效下游 + Load Case Tree 可视化；
- 组合只对线性结果有意义，非线性应串联而不是叠加（Envelope 例外）。

## 决策

### 1. 工况是分析单元（schema v4，**不向后兼容**）

```ts
type CaseType =
  | 'linear-static'
  | 'nonlinear-static'
  | 'staged-construction'
  | 'modal'
  | 'response-spectrum'
  | 'buckling'
  | 'time-history'
  // 已声明但 NOT_IMPLEMENTED（显式拒绝，不静默降级）
  | 'moving-load'
  | 'steady-state'
  | 'psd'
  | 'hyperstatic'

interface DocumentLoadCase {
  readonly name: string
  readonly type: CaseType
  /** 施加哪些荷载样式；按系数。缺省 = 空（模态/屈曲可为空） */
  readonly loads?: readonly { readonly pattern: string; readonly factor: number }[]
  /**
   * 初始条件：缺省 = 从零（无应力）。
   * 给出时 = 继承该工况末态（位移/应力/内力/非线性历史），本工况荷载是**增量**。
   */
  readonly continuesFrom?: string
  /** 按类型专属参数（判别联合） */
  readonly spec: CaseSpec
}
```

模型级 `analysisConfig.type` **删除**；模型级只保留与"怎么算"无关的公共设置
（离散化、假设、单位）。`analysisConfig.modal/buckling` 这类"模型级分析参数"一并删除。

**不提供 v3→v4 迁移**：打开旧文档 → 明确报错并说明原因。旧夹具全部改写。

### 2. 依赖图由字段推导，不靠用户排序

边来源：

| 边 | 来源 |
|---|---|
| 续算 | `case.continuesFrom` |
| 组合 | `combination.factors` 的每个工况 |
| 反应谱 | `spec.modalCase` |
| 屈曲 | `spec.referenceCase` |
| 时程（模态法） | `spec.modalCase` |
| 时程（初始状态） | `spec.continuesFrom`（同上） |
| 超静定 | `spec.fromCase` |

执行规则（**纯函数 + 单测**）：

1. Kahn 拓扑排序；**有环 → 显式失败并列出环上的工况名**，不猜顺序；
2. 前置未 `finished` → 本工况状态 `could-not-start`（**不从零偷算**）；
3. 模型变更 → 该模型上所有结果 `not-run`（不做"部分过期"的巧妙判断）；
4. 删除某工况结果 → **级联**把依赖它的结果全部 `not-run`；
5. 同一层无依赖关系的工况允许并行（编排层可选，不强制）。

状态机：

```
not-run ──run──▶ running ──┬─▶ finished
   ▲                        ├─▶ not-finished（未达终态/不收敛）
   │                        └─▶ could-not-start（前置未完成）
   └── 模型变更 / 删结果级联 ──┘
```

### 3. 续算的合法性校验（前置拒绝，不靠运行期兜底）

| 规则 | 处理 |
|---|---|
| 每条续算链的**第一个工况必须从零开始**（无环 + 无悬空引用自然保证） | 校验 |
| 非线性静力 ↔ 非线性直接积分时程：任意串联 | ✅ |
| FNA 只能接**同一模态工况**的 FNA | 校验 `modalCase` 相同 |
| 线性时程：**禁止** `continuesFrom` | error |
| 线性静力：`continuesFrom` **合法**（P4 起）：线性链用「累加荷载 + 每步一次线性求解」，与一次加载到同终态逐位一致 | 允许 |
| 继承类型与被继承工况类型不兼容 | error |

### 4. 组合必须声明组合方式

```ts
interface DocumentLoadCombination {
  readonly name: string
  readonly kind: 'linear-add' | 'envelope' | 'absolute-add' | 'srss'
  readonly factors: Readonly<Record<string, number>>
}
```

- `linear-add` 引用**非线性**工况 → **error**（叠加在物理上无效，不是 warning）；
- `envelope` / `absolute-add` 允许跨任意类型；
- `srss` 仅用于模态/反应谱结果。

### 5. 内核：把"施工阶段"泛化为"工况步"

`femrs` 的 `staged.rs` 已有阶段间状态传递。重构方向：

- 一个 stage ≈ 一个工况步（不激活新构件，只加**增量荷载**、继承状态）；
- **必须继承材料内部变量**（塑性/损伤），只传刚度矩阵是错的；
- 新增内核入口 `solve_case_chain`（或复用 `solve_staged_nonlinear` 的通用化版本）；
  **在它落地前，续算链显式 NOT_IMPLEMENTED，不允许"用静力近似"**。

### 6. 派生版本

文档→IR 映射改变 → 派生 fingerprint 升版：**`default/v27` → `default/v28`**（已随本 ADR 落地，见 `derive.ts` 的 v27→v28 变更条目）。
**证据要求**：结构等价的模型，其 IR 与结果在重构前后必须逐位一致（除 fingerprint 标签）；
不一致的必须逐条列出原因。

## 被否方案

| 方案 | 否决理由 |
|---|---|
| 保留模型级分析类型，只加 `continuesFrom` | 无法表达"SAP 一个模型多种分析"，且续算类型兼容性无法校验 |
| 工况顺序即依赖（列表顺序执行） | 用户复制/粘贴/重排序会静默改变结果；显式字段可校验可渲染成树 |
| 兼容 v3 文档（自动迁移成"全部 linear-static"） | 用户要求不做兼容；且迁移会把"我不知道这是什么"伪装成确定的语义 |
| 只传位移不传材料状态 | 塑性/损伤结果会算错而看起来正常——最危险的一类错误 |
| 用 `warning` 而非 `error` 阻止非线性工况进线性组合 | 叠加在物理上无效，warning 会被忽略 |

## 后果

**正面**

- 与 SAP2000 的心智模型一致：工况是分析单元，类型、依赖、初始条件都显式；
- 依赖图可渲染成树、可校验、可解释"为什么这个工况没结果"；
- 续算链让"先施工后加载""先预应力后使用荷载""先静力后时程"等真实工况成为一等公民。

**负面 / 代价**

- **破坏性**：文档格式升版，旧文件打不开（明确报错）；所有夹具重写；
- 编排层复杂度上升（状态机 + 级联失效 + 前置自动执行）；
- 内核需要"工况步"接口，材料状态传递是高风险区，**必须有对拍**：
  1. 线性：先 50% 再 100% 与一次 100% 逐位一致（相对 1e-12）；
  2. 塑性：两阶段加载到同一终态与单阶段一致；
  3. 负例：线性时程带 `continuesFrom` → 校验期拒绝；环 → 拓扑排序拒绝。

## 实施分期

| 期 | 内容 | 出口判据 |
|---|---|---|
| P1 | schema v4 + 校验 + 依赖图/状态机（纯函数）+ 夹具改写 | 依赖图单测全绿；旧文档显式拒绝 |
| P2 | 求解器适配层按工况分派 + 编排层（前置自动执行、级联失效） | 线性/模态/屈曲/反应谱在新模型下结果与重构前一致 |
| P3 | 界面：工况对话框（按类型）、工况树、状态表、结果选择器按状态过滤 | 用户可在 UI 里建续算链并看到状态 |
| P4 | 内核工况步 + 非线性续算 + 时程续算 + 对拍 | 三个对拍通过，否则不合并 |

## P4 之后的补充限制（2026-11-24）

5. **塑性铰的 θp/β/Wp 未导出到 JS**：内核 `frame3d-plastic` 的铰状态只在 Rust 侧
   `export_stage_state`/`import_stage_state` 内部搬运，wasm 绑定只给逐阶段位移/反力/端力。
   所以「塑性铰状态两阶段与单阶段一致」只能**间接**证明（位移/反力/端弯矩一致 +
   屈服证据：某算例端部挠度是纯弹性的 20.3×，状态若丢失会明显偏向弹性解）。
6. **非线性链各步诊断为空**：内核 staged 入口只给该阶段总迭代数，不给
   `stepIterations` / `residualHistory`。空 = **未知**，不是"无残差"。
7. **分叉的共享前缀会按分支重解**：`A→B` 与 `A→C` 各算一次 A（结果正确，只多花时间）；
   消除需要内核支持状态分叉。
8. **非线性链不接受自重**：非线性静力本身不允许 gravity（IR 校验拦），链上更不适用；
   自重请折算为结点力，或改用线性链（线性链自重可精确累加）。
9. **施工阶段仍只支持"活动集单调增长"**：单元拆除（`deactivates`）仍是 NOT_IMPLEMENTED。

## 关联

- [ADR-0022](0022-construction-stages.md)：施工阶段 → 被重构为"一类工况"
- [ADR-0007](0007-engineering-model-vs-analysis-model.md)：派生分层不变
- [ADR-0017](0017-result-provenance.md)：谱系要求扩展为"工况链"（每个结果记录 `continuesFrom`）

## 已知限制（P2 交付后记录，2026-11-24）

1. **同一模型混排 `linear-static` 与 `nonlinear-static`**：派生层目前按"存在非线性工况"整体派生
   共旋（corotational）单元，线性工况会因共用旋单元被拒绝求解。P2 的依赖图对拍因此改用
   非线性工况 + 独立工况 C。**修法**：派生层按工况分别选择单元族，或在 IR 上标注每工况的单元需求；
   在修好之前，混排场景应当在**校验期**显式拒绝（而不是运行期报"不支持单元"）。
2. **续算链（`continuesFrom`）已实现（P4）**：线性链走「累加荷载 + 每步线性求解」
   （与一次加载到同一终态**逐位一致**）；非线性链复用内核 `solve_staged_nonlinear`，
   材料内部状态由 `export_stage_state` / `import_stage_state` 按 id 跨步搬运。
   仍显式拒绝的组合：线性时程带续算、p-Δ/弧长/位移控制续算、线性↔非线性混链、
   断链/链头带续算。时程续算仍 NOT_IMPLEMENTED（需要瞬态状态跨分析传递）。
3. **`test-support.ts` 的启发式 spec 合成仍被约 330 处数值测试使用**（P2c 待办）：这些测试
   验证的是内核数值（端力/频率/积分），但工况 spec 由适配器合成而非测试显式构造。
   风险是"合成出的 spec 恰好能跑通"掩盖了新语义错误。P2c 要求：数值测试一律显式构造
   `type + spec`；启发式只允许出现在"断言结果是结构而非数值"的迁移类测试里。
4. **`displacement-control`（pushover）**、**模态叠加时程**、**非线性时程**、**具名谱函数引用**
   在 P2 仍显式拒绝（见工况类型矩阵）。
