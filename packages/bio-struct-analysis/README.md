# @building-in-one/bio-struct-analysis

结构域的**分析模型 IR 契约**。

> ⚠️ 本包**只**含求解语义。梁、墙、柱、洞口、轴网、层**不得**出现在这里——
> 那些属于**工程模型**（L2 专业模型），通过派生规则映射过来。
> 见 [ADR-0007](../../docs/adr/0007-engineering-model-vs-analysis-model.md)。

---

## 为什么需要它

组合式架构下，模型插件与求解器插件必须靠**契约**协作，不能互相引用
（换求解器要能只重新派生 IR，而不是重建整个工程模型）。

这个契约就是本包。它是结构域的"窄腰"：

```
结构模型插件                          求解器插件
（工程模型：梁柱板、洞口、轴网）        （femrs / YJK / 自研）
        │                                    ▲
        │ 派生规则                            │ 消费
        ▼                                    │
   AnalysisModel  ────────────────────────────►
   （结点 / 单元 / 约束 / 工况 / 组合）
```

---

## 内容

| 模块 | 内容 |
|---|---|
| `model.ts` | `AnalysisModel` 及其组成部分的类型定义 |
| `element-types.ts` | `ElementTypeRegistry`、`checkTypeSupport` |
| `validate.ts` | `validateAnalysisModel` —— 求解前的自洽性检查 |

---

## 文档格式 v8（ADR-0059）

当前**唯一可打开**的文档格式是 `formatVersion = 8`（`FORMAT_VERSION_V8`）。
v7 及更早文件**直接拒绝**（`format-version-unsupported`），不提供迁移。

| 集合 | 类型 | 口径 |
|---|---|---|
| `materials[]` | `StructMaterial` | 材料的唯一存放处：`kind` / `elastic{E,nu,density,alpha?}` / `design?` / `constitutive?` |
| `frameSections[]` | `FrameSection` | `parts[]` 组合；`uniform` 恰好 1 个 part，`composite` ≥2 个 + `composite.type`（SRC / CFST） |
| `surfaceSections[]` | `SurfaceSection` | 恰好 1 个 `rect` / `circle` part，`thickness` 与几何一致 |
| `members[]` | `DocumentMemberV8` | 只引用 `sectionId?: string`；**没有 `materialId`** |

截面 part 的几何即形状（`rect` / `circle` / `circle-tube` / `rect-tube` / `I` /
`tee` / `channel` / `angle` / `zed` / `box` / `rebar-layer`），材料由 part 的
`materialId` 引用。`role` 与材料 `kind` 必须兼容
（`concrete`→concrete，`steel`/`tube`→steel，`rebar`→rebar）。

T / 槽钢 / 角钢 / Z 形的字段口径（米，与 v7 `SectionShapeSpec` 一致）：

| part | 字段 | 形状公式参数 |
|---|---|---|
| `tee` | `height / flangeWidth / webThickness / flangeThickness` | `h / bf / tw / tf` |
| `channel` | 同上 | `h / b / tw / tf` |
| `angle` | `legA / legB / thickness` | `a / b / t` |
| `zed` | 同 `channel` | `h / b / tw / tf` |

几何约束：`tee` 的 `tf < h`；`channel` / `zed` 的 `2·tf < h` 且
`flangeWidth ≥ webThickness`；`angle` 的 `thickness ≤ legA, legB`。违反任一条
都是 `part-geometry-invalid`（壁厚交叠会让腹板净高为 0 / 负）。

`polygon`（v7 自定义轮廓）在 v8 **明确不支持**：校验报
`part-polygon-unsupported`，规范 / 设计插件同样给出可读拒绝，绝不静默按矩形或
箱形处理。

---

## 单元类型注册表

**模型声明"我需要什么"，求解器声明"我支持什么"**，两者一比就知道能不能算：

```ts
// 求解器插件
const registry = new ElementTypeRegistry()
registry.register({ id: 'frame3d', nodeCount: 2, loadComponents: 6 })
registry.register({ id: 'truss3d', nodeCount: 2, loadComponents: 3 })

// 模型产出后
const report = checkTypeSupport(model, registry)
if (!report.ok) {
  throw new Error(`求解器不支持这些单元类型: ${report.missing.join(', ')}`)
}
```

这把"这个模型能不能用那个求解器算"变成**机器可判定**的问题——
换求解器时先跑这个检查，而不是建完模才发现算不了。

---

## 模型校验

求解前必须成立的条件在这里显式拦下。悬空引用、重复 id、自由度越界、
单元类型未登记……在求解器里会变成更难懂的崩溃或**静默错误**。

```ts
const report = validateAnalysisModel(model, registry)
if (!report.ok) {
  for (const issue of report.issues) {
    console.error(`${issue.code}: ${issue.message}`)
  }
}
```

错误码是**稳定的机器可读标识**，便于 CI 门禁与自动化处理。

---

## 本包做出的三个决定

### 1. 只给 TypeScript 类型 + 运行时校验器，不给 JSON Schema

原待决问题 S1 的答案是**先不做 JSON Schema**。

理由：运行时校验器（`validateAnalysisModel`）**本身就是可执行规格**，
而且它能校验 JSON Schema 校验不了的东西（悬空引用、自由度越界、类型支持性）。
JSON Schema 只能表达结构，不能表达引用完整性。

代价：非 TypeScript 的求解器插件拿不到机器可读的 schema。
等真的出现非 TS 消费者时再补，届时从类型定义生成，比手写两份更可靠。

### 2. 单元类型注册表放在**契约包**里（原 S2）

理由：模型插件与求解器插件**都要**用它——
模型要知道自己的单元类型登记了没有，求解器要登记自己支持哪些。
放在任何一侧都会让另一侧依赖它，注册表因此落到契约包。

### 3. 自由度**全模型统一**（已知限制）

`AnalysisModel.dofs` 是模型级的，每结点自由度都一样。

这与 femrs 当前的 `ndf` 一致，能覆盖绝大多数结构分析场景。
但它**无法**表达"同一模型里既有 3 自由度杆件又有 6 自由度梁柱"的混合情形。

> 待扩展：届时需要引入结点自由度映射（每个结点记录自己的 DOF 集合），
> 求解器侧也要相应支持。这是本契约的一次 major 级演进。

---

## 术语

依 [terminology](../../docs/terminology.md)：

| 本包中的概念 | 中文 | 说明 |
|---|---|---|
| `AnalysisNode` | **结点** | 求解点，携带坐标与自由度 |
| `AnalysisElement` | **单元** | 离散化单元 |
| `Restraint` | 约束 | 自由度约束 |

注意：**本包里的"结点"不是工程上的"节点"**——后者（构件交汇的物理区域，
强节点/弱节点）属于工程模型，不在这里。
