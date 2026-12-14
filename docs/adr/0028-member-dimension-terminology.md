# ADR-0028：构件按维度统一命名——框架 / 面 / 体块

- **状态**：**实施中（P1 已完成，2026-11-26；2026-12-15 核对：P2/P3/P6 未做，P4/P5 后由 ADR-0029/0030/0041/0046 落地）**
- **日期**：2026-11-25（2026-11-26 修订：用户对 P1 分叉逐条拍板）
- **裁决记录**：2026-11-25 用户裁决：概念记录在案，实施延后；2026-11-26 用户裁决：P1 立即实施，并对下方"P1 实施修正"逐条拍板。
- **影响**：`bio-struct-analysis`（文档 schema / 校验 / 格式版本门）、`bio-struct-model`（派生规则与默认映射）、`bio-struct-solver-femrs`（适配层能力）、结构插件与工作台 UI（建模命令 / 模型树 / 构件表 / 属性面板 / 对话框 / i18n）、演示算例、测试夹具、`docs/` 权威文档；多高层特化插件是梁/柱/支撑/墙概念的承接方。

> **实施状态（2026-11-26）**：**P1 已完成**（schema + v4→v5 迁移 + 派生 fail-closed + norm-cn 按释放模式切换 + 全量字面量替换）。P2–P6 仍待启动；下文 §八 的 P1 条目保留为当时的计划记录，实际实施与计划的差异见下方「P1 实施修正」。

## P1 实施修正（2026-11-26 用户裁决，覆盖 §三 / §八 P1 的旧方案）

| # | 旧方案 | **实际实施（以此为准）** |
|---|---|---|
| 1 | `MEMBER_KINDS` 含 `beam/column/...`，迁移保留旧值 | `MEMBER_KINDS = ['frame', 'surface', 'solid']`；7 个旧 kind **全部移除，不保留别名**；唯一入口是 `migrateProjectDocument` |
| 2 | 给 `frame` 增加 `frame.behavior: 'frame' \| 'truss'`（开放问题 1） | **不新增**。"只受轴力"用两端释放 `ry` + `rz` 表达（T4 已落地的 releases 链路） |
| 3 | `SURFACE_BEHAVIORS = ['shell','plate','membrane']`，`load-only` 是独立 `DocumentMember.behavior` | `SURFACE_BEHAVIORS = ['shell','plate','membrane','none']`，缺省 `shell`；`none` 取代旧的 `behavior: 'load-only'`；`DocumentMember.behavior` 字段**删除** |
| 4 | 角色元数据 `specializations.multistory.role` 同批回填 | **不回填、不保留角色数据**（用户裁决 5）；旧文档迁移后梁/柱/墙/板角色不可恢复 |
| 5 | brace/truss **拒绝迁移**（等只受轴力表达） | brace/truss **自动迁移**为 `frame` + 两端 `ry`+`rz` 释放（保留只受轴力语义；会改变 IR / `inputHash`，迁移 issue 点名） |
| 6 | norm-cn 从 kind 切到 role | norm-cn **按释放模式**区分：两端释放 `ry`+`rz` → 只做轴力/稳定类（当前无该条文，显式 `skipped` + 原因）；其余 frame → 抗弯；`surface`/`solid` → 不在本插件范围，显式记录跳过原因 |
| 7 | 模型级 `analysisConfig.discretization.segmentsPerMember` 保留 | **已从 v5 删除**：构件细分将来是**构件级**设置（后续任务实现）。v4 文档迁移时丢弃并 warning，不复制到所有构件；`shellTargetSize` 保留 |
| 8 | `foundation` 归类为建议 | `foundation → solid`（P1 fail-closed，`solid-not-implemented`） |

**P1 迁移映射（最终值）**

| 旧 `kind` | 新 `kind` | 附加 | IR / `inputHash` |
|---|---|---|---|
| `beam` / `column` | `frame` | — | **不变**（同一 `frame3d` / props / 单元编号） |
| `brace` / `truss` | `frame` | 两端 `ry`+`rz` 释放 | **改变**：`releases` 进入 IR，旧结果必须重算 |
| `wall` / `slab` | `surface` | `surface.behavior` 缺省 `shell`；旧 `behavior:'load-only'` → `behavior:'none'` | **不变**（同一 `shell4`；`none` 本来就不派生单元） |
| `foundation` | `solid` | — | 迁移前后都 fail-closed（`solid-not-implemented`） |

**哈希结论**

- 纯改名（beam/column/wall/slab）的 `hashAnalysisModel` **不变**：仓库里钉住哈希字面量的测试（`2eb7d811` / `497674b6` / `faa7f9ac`）在改名后仍通过——那些值由改名**之前**的代码算出；
- `brace` / `truss` 是**语义补充**：迁移后 `releases` 进 IR，`inputHash` 必然改变，旧结果按新输入失效（迁移 issue 明说）；
- `DEFAULT_RULES.fingerprint` 保持 **`default/v28`**（IR 形状没有新增字段，纯改名不升版本）；
- `formatVersion` 不属于 IR，**不参与** `inputHash`。

**版本与入口**

- `FORMAT_VERSION = 5`；`READABLE_FORMAT_VERSIONS = [4, 5]`；**读 4 | 5、写 5**；
- 迁移函数在契约包（`bio-struct-analysis/src/migrate-document.ts`）；
- 两个加载入口同批接：演示 `examples/bio-demo-web/src/document.ts` 的 `loadProjectDocument`，工作台 `StructModelStore.#openWith`（`Workbench.open` 的唯一入口）；
- 校验器只接受 v5；v4 由加载入口迁移后再校验（迁移只有一个实现）。

**已知遗留**

- `plate` / `membrane` / `solid` 在 P1 fail-closed（错误码分别为 `surface-behavior-plate-not-implemented` / `surface-behavior-membrane-not-implemented` / `solid-not-implemented`）；
- brace/truss 迁移后的框架在非线性 / 施工阶段仍 fail-closed（释放本身在共旋 / 阶段单元没有入口，沿用 T4 的 `member-release-in-nonlinear`）；
- 构件级细分设置（原 `segmentsPerMember` 的替代）**留待后续任务**；P1 不新增字段、不实现派生，避免"有字段但不生效"的假功能；
- P2 UI 重设计、P3 验收脚本/截图迁移未做。

---

## 背景

### 1. 用户裁决（逐字引用）

> 通用结构设计里没有梁柱概念。构件分三维度：**一维构件统一叫「框架」**（派生为 femrs 的三次梁单元 frame3d）；**二维构件统一叫「面」**（按具体刚度设置派生为壳/板/膜）；**三维构件叫「体块」**（派生为 femrs 三维单元）。**梁、柱、支撑、墙是多高层结构概念**，以后在相关特化插件里实现。

这条裁决把"几何维度"与"行业角色"彻底分开：**维度是通用的，角色是特化的**。

### 2. 现状：`kind` 同时承担了维度与角色

`packages/bio-struct-analysis/src/document.ts:123` 的构件种类是 7 个**行业角色**：

```ts
export const MEMBER_KINDS = ['beam', 'column', 'brace', 'wall', 'slab', 'foundation', 'truss'] as const
```

它们同时被当作"几何维度"使用（`document.ts:141` 的 `SHELL_MEMBER_KINDS = ['wall', 'slab']` 决定要不要四个角点、要不要壳厚），又被当作"分析意图"使用（`derive.ts:1429` 的 `beam/column → frame3d`、`wall/slab → shell4`、其余显式失败）。结果：

| 旧 kind | 实际几何 | 默认派生 | 问题 |
|---|---|---|---|
| `beam` / `column` | 一维 | `frame3d` | 二者派生结果**完全相同**，区别只是行业叫法 |
| `brace` / `truss` | 一维 | **显式失败** | "只受轴力"是单元行为，不是维度；失败信息里自己承认"何时用只受轴力的杆件是工程判断"（`derive.ts:1445-1471`） |
| `wall` / `slab` | 二维 | `shell4` | 二者都派生同一种壳；"墙/板"是角色 |
| `foundation` | 三维（独立基础/承台）或二维（筏板） | **显式失败** | 一个 kind 混了两种几何 |

这已经产生了可见的后果：`examples/bio-demo-web/src/model.ts:748` 注释写明"为什么全部用 `kind: 'beam'`"——大跨度网架是只受轴力的杆系，但 `brace`/`truss` 会显式失败，只能假装成梁；`model.ts:856` 的 9800 根杆全部是 `beam`。**kind 没有表达维度，反而迫使模型说谎。**

### 3. 与 ADR-0017 的关系

ADR-0017 已经把"楼层"逐出通用层（§三、被否方案"`Storey` 进通用文档层"），并在 §四的演进修正里写下一句判据：

> 它现有的全部配置项（梁截面、梁标高、柱高、轴网算不算梁）都是多高层建筑假设，留在通用名字下会持续误导。

本 ADR 把同一条判据从"分组/配置项"推进到"构件种类"：**梁/柱/支撑/墙/板是行业角色，不是通用维度**。ADR-0017 §四"特化不参与派生"的边界不变——角色只影响指标、验算与界面，不改变单元类型。

### 4. 术语现状（`docs/terminology.md` 与代码不一致）

`docs/terminology.md` §2 目前把 `beam / column / wall / slab` 当作通用结构术语；`docs/struct-model-layers.md:10-18` 把"梁、墙、柱"放在工程模型层。这两处都需要在 P1 改成"维度 + 特化角色"的两层表述（见 §七 影响面）。

---

## 决策

### 一、术语表

| 维度 | 中文（唯一通用名） | 英文标识符 | 派生目标（femrs） | 出现在通用层？ |
|---|---|---|---|---|
| 一维 | **框架** | `frame` | `frame3d`（两结点、每结点 6 自由度；横向位移三次 Hermite 插值，刚度按 Timoshenko 剪切修正） | 是 |
| 二维 | **面** | `surface` | 按刚度行为：`shell` → `shell4`（Q4 膜 + MITC4 弯）；`plate` → 纯板（未接通）；`membrane` → 纯膜（未接通） | 是 |
| 三维 | **体块** | `solid` | `hex8` / `tet4`（内核已有，适配层未接线） | 是 |

**"构件"总称的保留规则**：

- **保留** `构件`（英文 `member` / `DocumentMember`）作为**几何总称与 API 标识符**：跨维度的句子、数量统计、包名、类型名继续使用。例如"已选 12 个构件""文档里没有构件"是合法的。
- **禁止**把"构件"用作：`MemberKind` 的枚举值、模型树分组标题、构件表"类型"列的值、属性面板"类型"行的值、建模命令名、类型选择对话框的选项。
- 判断方法：**能在界面上选中的那个实体，按维度叫框架/面/体块；一句话同时指代多种维度时才用"构件"。**

**禁用词（通用层）**：`beam` / `column` / `brace` / `wall` / `slab` / `foundation` / `truss` 与中文"梁/柱/支撑/墙/板/桁架/基础"不得出现在：

1. `MemberKind` 的值与派生规则的 `case` 分支；
2. 通用 UI 标签、模型树分组、构件表类型列、属性面板；
3. 通用 i18n 词条（`packages/bio-plugin-struct/client/messages.js`、`packages/bio-plugin-struct-workbench/client/messages.js` 的通用键）；
4. 通用层错误信息中的"请把 kind 改成 beam / column"这类**行动指引**。

**允许出现的位置**：

- 多高层特化插件（`bio-plugin-struct-multistory`）及其词条、文档；
- 历史 ADR、验收日志、`docs/ui-mockups/` 的历史脚本（不改写历史）；
- 术语解释性文字（例如本文的映射表），但必须同时给出新名；
- `plate` / `membrane` / `shell` 作为**刚度行为名**出现——它们描述的是单元刚度构成，不是结构角色，属于通用层合法词汇。

> **"框架"的歧义边界**：中文"框架"在工程上还可指**结构体系**（框架结构、门式刚架、规则框架）。本 ADR 的"框架"只指**一维构件**。体系名一律写"框架结构/刚架"（如演示算例"门式刚架""两层框架（三阶段）"），**界面不得用裸"框架"指结构体系**；同理"生成框架"（`generate-frame.ts`）指规则框架体系生成器，属多高层特化待迁移内容（见 §六）。

### 二、数据模型

#### 2.1 目标形状

```ts
export const MEMBER_KINDS = ['frame', 'surface', 'solid'] as const
export type MemberKind = (typeof MEMBER_KINDS)[number]

/** 只对 surface 有意义的刚度行为；缺省 = shell。 */
export const SURFACE_BEHAVIORS = ['shell', 'plate', 'membrane'] as const
export type SurfaceBehavior = (typeof SURFACE_BEHAVIORS)[number]

export interface DocumentMember {
  readonly kind: MemberKind
  /**
   * 二维构件的刚度行为。缺省 shell；只允许出现在 kind === 'surface' 上。
   * 用嵌套对象而不是扁平的 behavior：见 2.2 的命名冲突。
   */
  readonly surface?: {
    readonly behavior?: SurfaceBehavior
  }
  /** 既有字段：构件是否参与刚度（structural / load-only），语义不变。 */
  readonly behavior?: MemberBehavior
  // …其余字段不变
}
```

- `SHELL_MEMBER_KINDS` 改名 `SURFACE_KINDS = ['surface']`，`isShellMemberKind()` 改名 `isSurfaceKind()`；
- `SHELL_THICKNESS_PARAM = 'thickness'` 保留：壳、板、膜都需要厚度；
- `isSurfaceKind(kind)` 的语义从"是否墙/板"变成"是否需要四角点与面刚度"——它不再回答"哪种角色"。

#### 2.2 命名冲突（必须显式处理）

现有 `DocumentMember.behavior`（`document.ts:180`、`document.ts:381`）已经是 `'structural' | 'load-only'`，控制**是否参与刚度 / 是否只导荷**。如果按字面把面的刚度行为也命名为扁平的 `behavior`，同一个字段会同时要求 `shell|plate|membrane` 与 `structural|load-only` 两套取值，**类型上不成立**。

**采用方案**：`surface.behavior` 嵌套（推荐）。理由：

1. 现有 `behavior` 语义稳定、使用面广（校验 `validate-document.ts:2546`、派生 `derive.ts:474`、UI 虚面展示），改名会无谓扩散；
2. `surface.behavior` 让"这个字段只对面有意义"在类型上可见，校验器也少一条"对框架报错"的分支；
3. 与"维度 → 行为"的概念层级一致：`kind=surface`，其 `behavior` 是壳/板/膜。

> 这是对用户原话"`surface` 增加刚度行为（`behavior: …`）"的**落位方式**解释，不是否定行为集合。若用户要求扁平字段，则必须先把现有 `behavior` 改名（如 `loadBehavior`），见开放问题 3。

#### 2.3 字段适用矩阵

| 字段 | `frame` | `surface` | `solid`（P5 前） |
|---|---|---|---|
| `points` | 恰好 2 个端点 | 2 个对角角点 | P5 再定（体块几何见 §五） |
| `corners`（4 点） | 忽略 → warning `member-corners-ignored` | 必需（壳/板/膜/虚面都要四边） | 忽略 → warning |
| `surface.behavior` | error `member-surface-behavior-not-applicable` | 可选，缺省 `shell` | error |
| `behavior: 'load-only'` | error（现有 `member-behavior-not-applicable`） | 允许（虚面；与 `surface.behavior` 互斥，见下） | error |
| `taper` | 允许（现有梁/柱语义原样保留） | error | error |
| `beta` / `offsets` | 允许 | error | error |
| `plasticHinge` | 允许 | error | error |
| `sectionId` / `materialId` | 必需（现有规则） | 必需（含 `params.thickness`） | P5：E/ν/ρ |
| `solid` 几何 | — | — | P5 新增字段（见 §五） |

**`load-only` 与 `surface.behavior` 的组合**：`load-only` 不派生单元，`surface.behavior` 无意义。规定为 **error**（`member-surface-behavior-ignored-by-load-only`），理由与现有 `taper + sectionId` 的 warning 不同：那里是"结果仍然正确、只是引用没生效"；这里若静默，用户会以为"这块板按膜算"，实际它连单元都没有——**不能让人误以为一个不存在的刚度行为生效了**。

#### 2.4 旧 kind → 新 kind 映射

| 旧 `kind` | 新 `kind` | 附加 | 迁移策略 | 依据 |
|---|---|---|---|---|
| `beam` | `frame` | 可选多高层角色 `beam` | 自动迁移 | 一维几何；派生不变 |
| `column` | `frame` | 可选多高层角色 `column` | 自动迁移 | 同上；与 `beam` 派生完全相同 |
| `brace` | `frame` | 需要"只受轴力"表达 | **P1 拒绝自动迁移**（见 §四） | 直接变 `frame` 会被派生成 `frame3d`，从"显式失败"变成"静默按梁算" |
| `truss` | `frame` | 同上 | **P1 拒绝自动迁移** | 同上；网架/桁架恰恰是只受轴力的杆系 |
| `wall` | `surface` | `behavior` 缺省 `shell` | 自动迁移 | 二维几何；派生不变 |
| `slab` | `surface` | `behavior` 缺省 `shell`；旧 `load-only` 原样保留 | 自动迁移 | 二维几何；派生不变 |
| `foundation` | `solid` | — | 自动迁移，**派生仍 fail-closed** | 独立基础/承台是三维体块；筏板/条基本来就该建成 `surface`。迁移后与迁移前一样算不了，不会产生错误结果 |
| 未知值 | 原样保留 | — | 不猜 | 由校验器报 `member-kind-unknown`，由用户/程序版本解释 |

`foundation` 的归类是**建议**，不是用户原话（用户只点了梁/柱/支撑/墙）。理由：`foundation` 同时混了"独立基础（三维）"和"筏板（二维）"，按几何拆开后，三维归 `solid`、二维归 `surface` 是唯一自洽的划分；若归 `surface`，迁移会把它偷偷变成壳（当前是显式失败），是**比迁移失败更危险的静默变好**。见开放问题 2。

**`solid` 在 P1 只是 fail-closed 占位**：校验器不要求体块几何（`corners`/`points` 之外没有新字段），派生一律 `solid-not-implemented`；几何字段与 `dofs=3` 在 P5 才引入。这样 `foundation → solid` 的迁移既保留了"当前算不了"的事实，又不会在 P1 造出一堆没人验证的几何约束。

### 三、版本与迁移

#### 3.1 结论：升到 `formatVersion = 5`，读 4|5，写 5

`document.ts:51` 当前 `FORMAT_VERSION = 4`，`validate-document.ts:1630` 用**严格相等**拒绝其它版本。本次变更必须升版，理由：

1. **版本号是唯一区分信号**。`kind` 的值集合变了，同一份 JSON 在 v4 与 v5 下语义不同。保持 4 会让旧文档得到 `member-kind-unknown`（校验器把它当坏数据），却没有任何代码路径知道"这是旧版，可以机械映射"。
2. **迁移是机械且安全的**（`beam/column→frame`、`wall/slab→surface` 的 IR 逐位不变），与 v3→v4"工况即分析"那次**语义猜测**不同；ADR-0024 拒绝迁移的理由（"把旧文档静默当成 v4 会伪装出确定的语义"）在这里不成立——映射表是穷举的、可验证的。
3. 项目虽未上线、不要求向后兼容，但演示算例、验收脚本、用户手头文档都在磁盘上；一次可验证的机械迁移比"全部重画"成本低，也避免"为了不改数据而让通用层继续叫 beam"。

**策略**：

- `FORMAT_VERSION = 5`；
- 读：接受 `4` 与 `5`；`< 4` 或 `> 5` 一律 `format-version-unsupported`（消息中写清支持的版本区间与迁移入口）；
- **旧 kind 不作为 schema 的直接兼容输入**：`MemberKind` 类型、`validateProjectDocument`、派生规则只认新值；旧值唯一的入口是 `migrateProjectDocument`（v4 文档先迁移再校验）。不允许在契约包里写 `'beam' as MemberKind` 之类的旁路，也不允许校验器"宽容地"把旧 kind 当新 kind；
- 写：**只写 5**，输出中不允许出现旧 kind（加一条 grep 式测试，见 P1 验收）。

#### 3.2 迁移函数

放在契约包（必须能同时被工作台与演示加载器复用，不能依赖插件）：

```ts
/** 支持的读取版本；写入版本恒为 FORMAT_VERSION。 */
export const READABLE_FORMAT_VERSIONS = [4, 5] as const

export interface MigratedDocument {
  readonly document: ProjectDocument   // formatVersion 已改为 5
  readonly from: 4 | 5
  /** 迁移期间发现的问题：汇总型 info/warning，不逐构件刷屏。 */
  readonly issues: readonly DocumentIssue[]
}

/**
 * 把 v4 文档机械迁移到 v5。纯函数：不读文件、不写文件、不改调用方对象。
 * 不可迁移时抛带稳定前缀的错误（不是返回半个文档）。
 */
export function migrateProjectDocument(raw: unknown): MigratedDocument
```

**调用点（两处，缺一不可）**：

1. 演示/服务端加载器 `examples/bio-demo-web/src/document.ts:63` 的版本门；
2. 工作台打开路径：`StructModelStore.open` 之前——即任何把 JSON 变成 `ProjectDocument` 的入口（目前是 `examples/bio-demo-web/src/struct-open.ts:157` 与文件面板的导入路径）。

`validateProjectDocument` **不做迁移**：它只校验"已经是当前版本"的文档；收到 v4 时报 `format-version-unsupported` 并提示先调用 `migrateProjectDocument`。这样"迁移"只有一个实现，"校验"保持纯只读。

**迁移内容**：

- `formatVersion: 4 → 5`；
- 按 §2.4 改写每个构件的 `kind`；
- `wall`/`slab` 的 `behavior: 'load-only'` 原样保留；
- 生成**一条汇总 info**（`document-migrated`）：`{ from: 4, to: 5, kinds: { beam: 12, column: 8, wall: 2, slab: 1, foundation: 1 } }`，而不是每个构件一条（网架 9800 根会淹掉问题面板）；
- 含 `brace`/`truss` 时抛 `member-kind-migration-unsupported`，消息列出前若干个构件 id 并说明原因与下一步（等 `frame` 的只受轴力表达落地，或手工确认按梁柱计算后删掉该字段）；
- `foundation` 迁移为 `solid` 并给 warning `member-kind-foundation-to-solid`：**说明派生仍会失败**（`solid-not-implemented`），不制造"迁移成功就能算"的错觉；
- 未知 kind：原样保留，交给校验器的 `member-kind-unknown`（不在迁移里猜）。

**角色回填（P1 的可选但推荐部分）**：迁移把 `beam/column/brace/wall/slab` 写成 `specializations.multistory.role`（`specializations` 在构件上是"按特化 id 索引的对象"，与文档级 `ProjectDocument.specializations: string[]` 同名是有意的：一个是"声明装了哪些特化"，一个是"这个构件在特化里的数据"）。若文档原来没有声明 `multistory`，迁移**同时**把 `'multistory'` 加进 `doc.specializations` 并给 warning，否则角色数据没有归属。代价：未安装该特化的 profile 打开这份文档时，要按 ADR-0017 §五**显式提示缺插件**（仍可只读打开）。这一步是保住"梁/柱/板"信息、让规范验算不静默跳过的前提；若 P1 不做角色回填，就必须接受"迁移后梁柱角色不可恢复"并在发布说明里写明。

#### 3.3 哈希与结果失效

- `hashAnalysisModel` 只哈希**分析模型 IR**（`bio-struct-analysis/src/solver.ts:1509-1511`），不含 `formatVersion`、不含构件 `kind`；
- `beam/column→frame`、`wall/slab→surface` 的默认派生**逐位相同**（同一 `frame3d` / `shell4`、同一 props、同一单元编号），因此迁移前后 `inputHash` **相等**，已存结果**继续有效**，不需要清缓存；
- `DEFAULT_RULES.fingerprint` 当前是 `default/v28`（`derive.ts:1629`）。P1 **不升**：IR 没有变。只有 P4/P5 真正让 `plate`/`membrane`/`solid` 产出新 IR 时才升（届时旧结果自然因 `inputHash` 变化而过期）；
- 测试要证明这一点：对同一 v4 文档，`hashAnalysisModel(derive(v4)) === hashAnalysisModel(derive(v5))`（见 P1 验收）。

#### 3.4 必须同步升级的版本门 / 夹具

| 位置 | 现状 | 动作 |
|---|---|---|
| `bio-struct-analysis/src/document.ts:51` | `FORMAT_VERSION = 4` | 改 5 |
| `bio-struct-analysis/src/validate-document.ts:1630` | 严格 `!==` 拒绝 | 改为 `!READABLE_FORMAT_VERSIONS.includes(...)`；v4 提示走迁移 |
| `examples/bio-demo-web/src/document.ts:63` | 版本门，只认 `FORMAT_VERSION` | 接 `migrateProjectDocument`，保留 `migratedFrom` 响应位 |
| `examples/bio-demo-web/src/struct-open.ts:157` | `raw as unknown as ProjectDocument` | 迁移后再断言 |
| `bio-plugin-struct-workbench/src/workbench.ts:309` | `open` 走校验器 | 同上（迁移在进 store 之前） |
| `bio-plugin-struct-workbench/client/file-commands.js` | 打开失败消息拼接 | 补"旧版将自动迁移 / 不可迁移"文案 |
| `bio-struct-solver-femrs/src/link-regression.integration.test.ts:88` | 硬编码 `formatVersion: 4` | 改 `FORMAT_VERSION`（或显式作为 v4 迁移用例） |
| **59 个夹具文件**含 `formatVersion` | 45 个文件 / 51 处用 `FORMAT_VERSION`；18 处硬编码数字（2×4、1×2、9×3、2×1、4×99） | 用 `FORMAT_VERSION` 的自动跟随；硬编码负例（3/99 等）保留（仍应拒绝） |

统计命令与结果：

```bash
git grep -l "formatVersion:" -- packages examples | grep -v node_modules | wc -l   # 59
git grep -c "formatVersion: FORMAT_VERSION" -- packages examples | grep -v node_modules | wc -l  # 45 行
git grep -n "formatVersion: [0-9]" -- packages examples | grep -v node_modules    # 17 行（含负例）
```

#### 3.5 迁移测试（P1 必做）

1. **旧 v4 文档可读且 kind 被规范化**：构造含全部 7 种 kind 的 v4 夹具（brace/truss 单独一个用例）→ 迁移 → 断言 `formatVersion === 5`、kind 映射逐条正确、`wall/slab` 的 `load-only` 保留；
2. **迁移后通过校验**：`validateProjectDocument(migrated.document).ok === true`（brace/truss/foundation 按各自策略）；
3. **物理不变**：`beam/column/wall/slab` 四类文档迁移前后 `inputHash` 相等；
4. **拒绝策略**：含 `brace`/`truss` 抛 `member-kind-migration-unsupported`；v6 抛 `format-version-unsupported`；未知 kind 保留并由校验器报 `member-kind-unknown`；
5. **写出即新 kind**：迁移后 `JSON.stringify` 中不出现 `"kind":"beam"` 等旧值（正则断言）；
6. **幂等**：对 v5 文档再迁移 → 原样返回、不重复加 warning。

### 四、派生映射与能力矩阵

#### 4.1 映射

| 维度 | `kind` | 行为 | 派生单元 | 状态 |
|---|---|---|---|---|
| 一维 | `frame` | — | `frame3d`（线性）；`nonlinear-static`/`arc-length` 下 `frame3d-corotational`；带 `plasticHinge` 时 `frame3d-plastic` | **已具备** |
| 二维 | `surface` | `shell`（缺省） | `shell4`（线性）；几何非线性下 `shell4-corotational` | **已具备**（现有 `wall/slab` 映射原样保留） |
| 二维 | `surface` | `plate` | 纯板弯曲（无膜） | **fail-closed**（内核无纯板单元） |
| 二维 | `surface` | `membrane` | 纯膜（无弯曲） | **fail-closed**（内核 `quad4/tri3` 是全局 XY 平面应力，不能表示任意空间朝向） |
| 二维 | `surface` | `behavior: 'load-only'` | 不派生单元，面荷载按导荷规则折算成周边框架线荷载 | **已具备**（现有虚面能力） |
| 三维 | `solid` | — | `hex8` / `tet4` | **fail-closed**（内核有、适配层未接、文档无体块几何） |

#### 4.2 fail-closed 文案与错误码

派生层沿用现有约定：`throw new Error('稳定前缀: 可操作的中文说明')`。P1 新增三个前缀（`bp-struct-model/src/derive.ts` 的 `elementTypeFor` / `propsFor`）：

- `surface-behavior-plate-not-implemented: 构件 {id} 是面，刚度行为 plate（只有板弯曲、没有膜刚度）。femrs 没有纯板单元——shell4 同时含膜与弯；关掉膜会留下无刚度的面内自由度。请改用 behavior=shell，或等 P4 接通。`
- `surface-behavior-membrane-not-implemented: 构件 {id} 是面，刚度行为 membrane（只有膜、没有弯曲）。内核 quad4/tri3 是全局 XY 平面应力单元（2 自由度/结点、平面内定位），不能表示倾斜面上的膜；按它算会静默错。请改用 behavior=shell，或等 P4 的定向膜单元。`
- `solid-not-implemented: 构件 {id} 是体块（solid）。femrs 有 hex8/tet4，但文档层还没有体块几何、适配层未接线，且 AnalysisModel.dofs 是全模型统一值——框架（6 自由度/结点）与体块（3 平动）混用需要结点自由度映射。请等 P5，或改用面/框架。`

同时，`validate-document.ts` 需要在**文档层**先拦"根本不该出现"的组合（`surface.behavior` 用在非 surface、`load-only` 与 `surface.behavior` 同时给），不要等派生才报。

#### 4.3 要真正支持需要的内核 / 适配层工作

**plate（P4）**

- 内核：给 `Shell4` 一个"关掉膜刚度"的构造选项（或新增 `Plate4`：MITC4 弯曲 + 无膜），并明确面内 3 自由度的处理（不能留下零刚度的面内 DOF，否则整体刚度奇异；需要钻孔/面内约束策略）；
- 适配层：`addShell4` 新参数或新入口；IR 的 `props` 增加行为标记（仍走同一个 `shell4` 类型还是新类型，P4 决策）；端力口径保持全局 24 分量；
- 派生：只允许法向压力与弯矩类结果；面内牵引应显式拒绝；
- 验收：悬臂板端部挠度对解析解；纯弯状态下膜应力为 0。

**membrane（P4）**

- 内核：**定向**膜单元——`quad4/tri3` 的刚度是全局 X–Y 平面内的 `[0,1]` 自由度，没有空间旋转；直接接线只能用于水平面，斜屋面/墙会静默错。需要给平面单元加局部坐标系变换（三个平动自由度投影到面板平面），或实现 `Shell4` 的"关掉弯曲"版本（保留 6 自由度与钻孔弹簧，工程上更稳）；
- 适配层：新类型声明、`FEMRS_SUPPORTED_TYPES`、面荷载（只允许面内牵引；法向压力必须拒绝，否则膜会靠零弯曲刚度"扛"压力，结果无意义）、端力口径；
- 派生：法向压力 + membrane → 显式失败，并提示改用 shell 或壳+膜组合；
- 验收：单轴拉伸的膜应力等于 `P/(t·w)`；倾斜面板（法向不沿 Z）与整体旋转 45° 的等价模型位移一致。

**solid（P5）**

- 文档几何：`corners`（4 点）表达不了体块，需要新增（P5 决策）：`vertices`（hex8 用 8 点、tet4 用 4 点）+ 明确的点序约定；或"两个四边形 + 拉伸"的参数化；
- 自由度：`AnalysisModel.dofs` 是全模型统一（`bio-struct-analysis/src/model.ts:957`），体块只用 3 个平动。**纯体块模型**可令 `dofs = 3`；**框架 + 体块混合**需要结点自由度映射，当前不存在——P5 建议混合模型显式失败，不做"给体块结点补转动弹簧"的近似；
- 适配层：`addHex8` / `addTet4` 接线、`FEMRS_SUPPORTED_TYPES`、props（E/ν/密度）、自重与质量、端力（内核默认实现返回全局分量，`bases` 要标对）；
- 结果：内核 `Element` trait 没有应力恢复接口（只有端力/自重/质量），体块应力显示是 P5 的额外工作；
- 验收：单轴压缩立方体（hex8）位移 `u = P·L/(E·A)`；四面体网格加密收敛；纯体块模型无零刚度自由度。

### 五、UI / 词条规则

#### 5.1 界面名词对照

| 位置 | 现状 | 新文案 / 规则 |
|---|---|---|
| 建模页命令 `struct.model.member` | 标题「构件」（`model-commands.js:57-59`、`messages.js:70`） | 标题「框架」；**P2 保留命令 id**（验收脚本按 id 断言），P3 与脚本一起改 `struct.model.frame` |
| 构件参数对话框类型下拉 | 梁 / 柱两项（`viewport.js:3489-3491`），默认按几何猜柱/梁（`viewport.js:3554`） | 下拉**只保留一项「框架」**（两点绘制只能造一维），或直接隐藏类型行；不再猜"柱" |
| 模型树分组 | `members`「构件」、`slabs`「板 / 墙」（`model-tree.js:592-620`、`messages.js:210-211`） | `frames`「框架」、`surfaces`「面」、新增 `solids`「体块」（空组显示"文档里没有体块"） |
| 构件表"类型"列 | `MEMBER_KIND_LABELS` 7 项（`labels.js:18-26`） | 3 项：框架 / 面 / 体块；面的非缺省行为加后缀：`面（板）`、`面（膜）`、`面（虚面）`，缺省 `shell` 只显示"面" |
| 属性面板"类型"行 | 7 项 `MEMBER_KIND_LABELS`（`properties.js:59-67`） | 同上；面增加一行"面行为：壳/板/膜"（`workbench.surfaceBehavior`） |
| 删除流程 | `delete-shell`「删除板/墙」、`delete-kind.shell`「板/墙」（`viewport.js` 菜单、`messages.js:225/251`） | `delete-surface`「删除面」、`delete-kind.surface`「面」 |
| 荷载可施加性 | 线荷载：`beam/column/brace`；面荷载：`isShellKind`（`load-editor-dialog.js:132-133`） | 线荷载：`frame`；面荷载：`surface`；体块：P5 前显式拒绝并说明 |
| 结果/表提示 | "构件是板/墙"（`tables.js`、`messages.js:648-649/725`） | "构件是面/体块" |
| 配色 | `beam`/`column`/`plate` 三色（`scene.js` palette） | 按维度三色：frame / surface / solid；梁柱分色移到多高层特化（可选） |
| 生成器对话框 | 「柱 / 梁 / 楼板」`workbench.generate.*`（`messages.js:1016-1022`） | 该生成器是规则框架体系生成器，属多高层特化：P6 迁移；P2 前**保留其梁/柱文案**，但对话框标题标注「多高层 · 生成框架」，避免被当成通用构件入口 |

#### 5.2 i18n key 规则

新命名空间（通用层）：

```text
struct.member.kind.frame           框架
struct.member.kind.surface         面
struct.member.kind.solid           体块
struct.member.surfaceBehavior.shell     壳
struct.member.surfaceBehavior.plate     板
struct.member.surfaceBehavior.membrane  膜
struct.member.surfaceBehavior.loadOnly  虚面（只导荷）
```

规则：

1. **kind 值 → key 值一一对应**，key 不带行业角色后缀；`struct.member.kind.*` 只允许 frame/surface/solid 三个；
2. 面行为单独命名空间 `struct.member.surfaceBehavior.*`，不与 kind 混用；
3. 模型树 `workbench.tree.frames / surfaces / solids`（替换 `members / slabs`；`empty-members → empty-frames`，`empty-slabs → empty-surfaces`，新增 `empty-solids`；stage 版本同步）；
4. 删除旧键：`workbench.beam/column/brace/wall/slab/foundation/truss`（7×2 语言）、`struct.viewport.member.kind-beam/column`、`struct.viewport.delete-kind.shell`、`struct.viewport.menu.delete-shell`；旧键不得以"兼容别名"保留（留着就会被继续用）；
5. **单位与诊断码不翻译**：`m`/`mm`/`N`/`Pa`、`frame3d`/`shell4`/`hex8`/`tet4`、错误码 `member-kind-unknown` 等保持英文；中文只写"人话解释 + 怎么修"；
6. 英文（en-US）逐条 `// needs-review`，与现有约定一致。

**必须改的词条**（zh 值中含梁/柱/墙/板/支撑/桁架/基础）：

```bash
grep -E "^    '[^']+': ['\"].*(梁|柱|墙|板|支撑|桁架|基础)" <catalog> | grep -vc 'needs-review'
# packages/bio-plugin-struct/client/messages.js          → 11
# packages/bio-plugin-struct-workbench/client/messages.js → 24
# examples/bio-demo-web/public/ribbon-skeleton.js         → 6
```

其中与构件维度**直接相关**的是 kind/分组/删除/荷载/属性类（约 20 条），其余是"刚性楼板假定""楼板 + 恒载"等体系/荷载语句——后者要么随生成器一同迁入多高层（P6），要么改成"楼面"（如"刚性楼面假定"），不保留"楼板"作为通用构件名。

### 六、多高层特化：梁 / 柱 / 支撑 / 墙 / 板去哪了

**不进通用 `kind`**，按 ADR-0017 §三用"分组 + 特化查询"或"构件级命名空间元数据"表达。两种存储方案对比：

| 方案 | 形状 | 优点 | 缺点 |
|---|---|---|---|
| A. 成员级命名空间元数据（推荐） | `DocumentMember.specializations?: { multistory: { role: 'beam'\|'column'\|'brace'\|'wall'\|'slab'\|'other' } }` | 与构件同生命周期、撤销/复制/删除自动跟随；一个构件一个角色 | 需要给通用 `DocumentMember` 加一个可选字段（不是 `kind`，但仍是 schema 变更）；读取方必须知道命名空间 |
| B. 独立映射表（分组或文档级） | 文档级 `memberRoles: { [memberId]: role }` 或一个 `member-role` 分组 | 不给成员加字段 | 需要额外维护引用完整性；删除构件要同步清理；撤销/复制要两条命令；"构件是什么"被拆成两处真相 |
| C. 纯几何推断 | 竖向=柱、水平=梁、斜=支撑 | 零存储 | 斜梁 vs 支撑、墙 vs 板无法靠几何区分；"看起来对、实际按错角色验算"——不可接受 |

**推荐 A**，约束：

- 键必须是文档 `specializations` 里声明过的特化 id；未声明的命名空间在校验时报 warning（不阻断只读打开）；
- `role` 枚举由 `bio-plugin-struct-multistory` 定义并解释，通用层不解释其取值（只校验是 JSON）；
- **角色不参与派生**：`DEFAULT_RULES` 不读 `specializations`。支撑（`role: 'brace'`）要不要用只受轴力单元，是单元行为问题（开放问题 1），不是角色问题；
- 规范验算（`bio-plugin-norm-cn`）读角色而不是 `kind`：`gb50017 bending-strength` 选 `role === 'beam'`，`plastic-hinge` 选 `role ∈ {beam, column}`；没有角色元数据时**显式 skipped** 并说明"需要多高层特化提供构件角色"，不得把缺角色当成"没有梁"而静默通过；
- 迁移期（P1）必须**同批**把 `norm-cn` 的 `membersOfKind(doc, 'beam')`（`strength-checks.ts:127`、`645`）切换为角色查询，否则所有抗弯验算会从"算"变成"跳"——这是静默降级，违反 AGENTS §7；
- 图纸提取（`bio-struct-from-draft/src/extract.ts` 的 `beams/columns` 规则）与 `generate-frame.ts`（轴网 + 层高、`wants.beams/columns/slabs`）**本质上都是多高层假设**（ADR-0017 §四的原话判据）。P6 把它们迁入 `bio-plugin-struct-multistory`；在迁移前，P1 只改它们**写出的 kind**（`beam/column→frame`、`slab→surface`），不改变用户可见的"梁/柱"输入选项。

### 七、影响面清单

统计口径（全部在仓库根执行，`node_modules` 不计；"命中行"含注释与测试）：

```bash
# ① 英文关键词（beam/column/brace/wall/slab/foundation/truss，含复数）
git grep -n -E "\b(beams?|columns?|braces?|walls?|slabs?|foundations?|truss(es)?)\b" -- <layer>
# ② kind 关键位置（kind 比较/赋值、对象键、引号字面量、常量与判定函数）
git grep -n -E "kind\s*(===|!==|:|=)\s*['\"]?(beam|column|brace|wall|slab|foundation|truss)\b|'(beam|column|brace|wall|slab|foundation|truss)'|(^|[^A-Za-z0-9_])(beam|column|brace|wall|slab|foundation|truss)\s*:|isShellMemberKind|SHELL_MEMBER_KINDS|MEMBER_KINDS|MEMBER_KIND_LABELS|isShellKind" -- <layer>
# ③ 引号字面量 "'beam'"…"'truss'"（生产 / 测试）
```

| 层 | ① 文件 / 行 / 出现 | ② 生产侧行（kind 关键位置） | ③ 生产引号字面量（文件/行/处） | ③ 测试引号字面量（文件/行/处） | 判定 |
|---|---|---|---|---|---|
| 契约与校验 `bio-struct-analysis` | 11 / 65 / 81 | 23 | 2 / 10 / 13 | 5 / 20 / 20 | **通用层必须改** |
| 派生 `bio-struct-model` | 13 / 256 / 299 | 22 | 2 / 18 / 23 | 10 / 132 / 134 | **通用层必须改** |
| 适配层 `bio-struct-solver-femrs` | 12 / 46 / 47 | 0 | 0 | 9 / 22 / 22 | 只增能力（P4/P5）；kind 无关 |
| 编排 `bio-struct-orchestrator` | 0 / 0 / 0 | 0 | 0 | 0 | 无 |
| 结构工具插件 `struct-tools` | 3 / 12 / 12 | 0 | 0 | 2 / 10 / 10 | 测试夹具改 |
| 多高层插件 `multistory` | 4 / 45 / 45 | 1 | 1 / 1 / 1 | 3 / 43 / 43 | **保留并扩角色**；`storey.ts:230` 的 `foundation` 判断改 `solid` |
| 规范插件 `norm-cn` | 10 / 54 / 58 | 6 | 2 / 4 / 6 | 8 / 21 / 21 | **必须改**（kind→role，否则验算静默跳过） |
| 图纸提取 `from-draft` | 3 / 50 / 64 | 7 | 1 / 7 / 7 | 2 / 9 / 9 | P1 改输出 kind；P6 迁入多高层 |
| 库插件 `library-cn` | 1 / 3 / 3 | 0 | 0 | 1 / 3 / 3 | 测试夹具改 |
| 结构插件 UI `struct` | 18 / 98 / 136 | 20 | 5 / 16 / 22 | 8 / 26 / 27 | **通用 UI 必须改** |
| 工作台 UI `workbench` | 33 / 299 / 371 | 40 | 3 / 3 / 7（另含未加引号的对象键，已在 ② 计） | 14 / 57 / 61 | **通用 UI 必须改** |
| 演示 `bio-demo-web` | 19 / 140 / 164 | 51 | 4 / 41 / 46 | 6 / 27 / 27 | 5 个算例全改 |
| 文档 `docs/` | 43 / 228 / 282 | — | 4 / 11 / 11（`docs/ui-mockups/*.mjs`） | — | 只改"权威现状"文档，历史 ADR/日志不改 |

合计：**关键词命中 170 个文件 / 1296 行 / 1562 处**（英文词形粗筛，含 `table column`、CSS `column` 等同形词，只能用来找文件）；**kind 关键位置生产侧 170 行 / 25 个文件**；**引号字面量 500 处（生产 125 / 测试 375）**，测试分布在 68 个文件。

代表性文件与行锚（"通用层必须改"）：

| 文件:行 | 内容 | 处理 |
|---|---|---|
| `bio-struct-analysis/src/document.ts:51` | `FORMAT_VERSION = 4` | → 5 |
| `bio-struct-analysis/src/document.ts:123-133` | `MEMBER_KINDS` 7 值 | → `frame/surface/solid` |
| `bio-struct-analysis/src/document.ts:141-146` | `SHELL_MEMBER_KINDS` / `isShellMemberKind` | → `SURFACE_KINDS` / `isSurfaceKind` |
| `bio-struct-analysis/src/document.ts:180` | `MEMBER_BEHAVIORS` | 保留（语义不变） |
| `bio-struct-analysis/src/document.ts:315` | `DocumentMember.kind` | 类型改 |
| `bio-struct-analysis/src/document.ts:381` | `DocumentMember.behavior` | 保留；新增 `surface.behavior` |
| `bio-struct-analysis/src/validate-document.ts:1630` | 版本严格相等 | 接受 4/5 |
| `bio-struct-analysis/src/validate-document.ts:2530` | `member-kind-unknown` | 保留，值集合变 |
| `bio-struct-analysis/src/validate-document.ts:2556-2590` | `load-only` / `taper` 适用性 | 改为 `frame`/`surface` 判据 |
| `bio-struct-analysis/src/validate-document.ts:2177/2849/2880/2993` | `isShellMemberKind` 四处 | → `isSurfaceKind` |
| `bio-struct-model/src/derive.ts:474` | `load-only` 只对板/墙 | 改"只对 surface" |
| `bio-struct-model/src/derive.ts:974` | `taper` 只对梁/柱 | 改"只对 frame" |
| `bio-struct-model/src/derive.ts:1429-1471` | `elementTypeFor` 的 7 分支 | 3 分支 + 行为分支 + 3 个 fail-closed |
| `bio-struct-model/src/derive.ts:2026` | 塑性铰只对梁/柱 | 改"只对 frame" |
| `bio-struct-model/src/derive.ts:4016` | 导荷候选只取梁/柱 | 改"frame 且非虚面" |
| `bio-struct-model/src/derive.ts:7140` | `isSupportedByDefaultRules` | 按新 kind/行为重写 |
| `bio-struct-model/src/generate-frame.ts:794/1068-1123` | 生成 `column/beam/slab` | 改为 `frame/surface`；文件本身 P6 迁移 |
| `bio-struct-solver-femrs/src/solver.ts:142-151` | `FEMRS_SUPPORTED_TYPES` | P4/P5 增 `plate/membrane/hex8/tet4`（P1 不改） |
| `bio-plugin-struct-workbench/client/labels.js:18-26` | 7 项 kind 标签 | 3 项 + 面行为 |
| `bio-plugin-struct-workbench/client/labels.js:78-79` | `isShellKind` | → `isSurfaceKind` |
| `bio-plugin-struct-workbench/client/model-tree.js:309/592-620` | 树分组 members/slabs | frames/surfaces/solids |
| `bio-plugin-struct-workbench/client/tables.js:311/555/622` | 类型列 | 新标签；面行为后缀 |
| `bio-plugin-struct-workbench/client/properties.js:53-67/761/1275/1404` | 面板类型与壳判定 | 新标签 + 面行为行 |
| `bio-plugin-struct-workbench/client/load-editor-dialog.js:132-133/270-271` | 线/面荷载适用性 | frame/surface |
| `bio-plugin-struct-workbench/client/case-dialog.js:561` | 构件标签 | 新标签 |
| `bio-plugin-struct/client/model-commands.js:57-59` | 建模命令「构件」 | 「框架」 |
| `bio-plugin-struct/client/viewport.js:1156/1200-1205/1639/3489-3491/3554/3614` | 壳判定、配色、类型下拉、默认猜柱 | frame 单一类型；三维度配色 |
| `bio-plugin-struct/client/loads.js:355` | 跳过板/墙 | 跳过 surface |
| `bio-plugin-struct/client/selection-actions.js:107` | 选中板/墙 | 选中 surface |
| `bio-plugin-struct/client/wire.js:169` | 按柱/梁分线型 | 按维度 |
| `examples/bio-demo-web/src/model.ts:118/227-304/413/450/566/748/856` | 5 个算例 | `frame/surface`；网架可用 `frame`（仍派生 frame3d） |
| `examples/bio-demo-web/src/bench.ts:274/556-557/657` | 性能基准按梁/柱统计与配色 | 按 frame 统计；配色按维度 |
| `examples/bio-demo-web/src/struct-edit.ts:171` | `DRAWABLE_MEMBER_KINDS = ['beam','column','truss']` | `['frame']` |
| `examples/bio-demo-web/server.ts:972-973` | 统计 beams/columns | 统计 frames |
| `examples/bio-demo-web/src/document.ts:63` | 版本门 | 接迁移 |
| `bio-plugin-norm-cn/src/strength-checks.ts:127/127-129/296/645-648` | 按 kind 选梁/柱 | 按角色；缺角色 skipped + 原因 |
| `bio-plugin-norm-cn/src/capacity-proposals.ts:126/170` | `HINGE_MEMBER_KINDS=['beam','column']` | 按角色 |
| `bio-plugin-struct-multistory/src/storey.ts:230` | `kind === 'foundation'` 跳过 | `solid`（或角色） |
| `bio-struct-from-draft/src/extract.ts:50-60/207/226-258` | `beams/columns` 规则与输出 | P1 输出 frame；P6 迁入多高层 |
| `docs/terminology.md` §2 | 梁/柱/墙/板 当作通用术语 | P1 改成"维度 + 特化角色" |
| `docs/struct-model-layers.md:10-18/50-55/76-80/115-118/184` | 物理构件层示例 | P1 同步 |
| `docs/struct-data-inventory.md:43-44` | 构件/构件种类现状 | P1 同步（现状列） |
| `docs/struct-plugins.md:29/157` | 构件清单与 IFC 映射 | P1 标注"角色" |

### 八、分阶段实施计划（全部待启动）

> 每阶段开始前都必须重新获得用户裁决；下表是将来实施的顺序与验收判据，不是已排期任务。

#### P1 —— schema + 迁移 + 派生 fail-closed（待启动）

**前置（阻断项）**：

1. 角色元数据的最小实现（§六 方案 A）与本阶段**同批**落地；否则 `norm-cn` 的抗弯验算会静默跳过，旧文档的梁/柱信息在迁移后不可恢复；
2. `migrateProjectDocument` 与两个加载入口同批改，不允许"校验器认 v4、加载器不迁移"的中间态。

**编译期现实（会改变本阶段的工作量）**：`MemberKind` 是**编译期联合类型**，所有构造文档的代码（契约测试、派生测试、演示 5 个算例、各插件夹具）在改类型后都会立刻报错或在校验时得到 `member-kind-unknown`。因此 **P1 不可能只改契约包**——它必须同批完成"生产字面量机械替换"（只改 `kind` 值，不改断言与文案）。真正留给 P2/P3 的是 UI 文案与验收脚本/统计口径。本阶段因此是最大的一笔，建议**按包分批**执行、每包 `tsc -b` + 该包测试后再进下一包，而不是最后一次性跑全仓。

**范围**：

- `MEMBER_KINDS` / `surface.behavior` / `SURFACE_KINDS` / `isSurfaceKind`；
- `DocumentMember.specializations`（可选、命名空间、只校验声明过的 id）；
- 校验矩阵（§2.3）与两条文档层错误码（`member-surface-behavior-not-applicable`、`member-surface-behavior-ignored-by-load-only`）+ 三个派生 fail-closed 前缀；
- 派生 `elementTypeFor` / `propsFor`：`frame→frame3d`、`surface(shell)→shell4`、其余 fail-closed；
- `formatVersion = 5` + 迁移函数 + 两处加载入口；
- `norm-cn` 从 kind 切到 `role`（同批）；
- 演示/测试中**构造文档的字面量**机械替换（`beam/column→frame`、`wall/slab→surface`）；
- `DEFAULT_RULES.fingerprint` **保持 v28**（IR 未变）。

**验收判据**：

```bash
./node_modules/.bin/tsc -b
node --test packages/bio-struct-analysis/src/*.test.ts
node --test packages/bio-struct-model/src/*.test.ts
node --test packages/bio-plugin-norm-cn/src/*.test.ts
node --test examples/bio-demo-web/src/*.test.ts
./node_modules/.bin/tsc --noEmit -p packages/bio-struct-model/tsconfig.test.json
```

- 新增迁移测试 6 条全绿（§3.5），其中"旧 v4 文档可读且 kind 被规范化"是硬要求；
- `hashAnalysisModel` 等价性测试（v4 vs v5 的 IR）通过；
- `git grep -n "'beam'\|'column'\|'wall'\|'slab'" -- packages/*/src | grep -v test` 只允许出现在迁移函数/映射表/测试夹具；
- 演示"门式刚架"算例可打开、可求解，位移与迁移前一致（同一 `inputHash`）；
- 全仓 `tsc -b` + 上列测试全绿后才提交（不允许留红）。

#### P2 —— UI / 词条（待启动）

**范围**：建模命令、构件对话框、模型树（frames/surfaces/solids）、类型列、属性面板（类型 + 面行为）、删除/荷载提示、配色、i18n 新键与旧键删除。

**验收判据**：

```bash
node --test packages/bio-plugin-struct/client/*.test.js
node --test packages/bio-plugin-struct-workbench/client/test/*.test.js
node scripts/check-joint-node-wording.mjs
node scripts/check-term-dimension-wording.mjs   # P2 新增的 lint（见术语清单 §lint）
./node_modules/.bin/tsc --noEmit -p packages/bio-plugin-struct-workbench/tsconfig.test.json
```

- 模型树只剩"框架 / 面 / 体块"三个构件组；类型列不再出现"梁/柱/板/墙"；
- 建模对话框不再出现类型二选一；
- 通用 i18n 中 zh 值不再命中"梁|柱|墙|板|支撑|桁架|基础"（P6 待迁移的生成器词条进白名单并标注理由）；
- 命令 id 暂不变，验收脚本仍可跑。

#### P3 —— 演示 / 测试夹具（待启动）

**范围**：5 个演示算例、`server.ts` 统计、`bench.ts`、`struct-edit.ts`、68 个含 kind 字面量的测试文件、`docs/ui-mockups/*.mjs` 验收脚本。

**验收判据**：

```bash
node --test examples/bio-demo-web/src/*.test.ts
node --test packages/*/src/*.test.ts
node --test packages/bio-plugin-struct-workbench/client/test/*.test.js
```

- `git grep -o -E "'(beam|column|brace|wall|slab|foundation|truss)'" -- packages examples` 结果为 **0**（迁移/映射测试里的字符串用变量拼接或白名单文件，不进默认 grep 集）；
- 5 个算例全部可打开、可求解；大跨度网架仍用 `frame`（派生 frame3d），性能基准数值不因改名变化（只允许测试名/文案变化）；
- 结果哈希与迁移前一致。

#### P4 —— 面的 `plate` / `membrane` 行为（待启动，依赖 femrs 内核）

**范围**：内核纯板选项/定向膜单元（跨仓）、适配层接线、IR 元素类型与荷载分量、派生映射、结果口径与验收解析解。

**验收判据**：

```bash
# femrs 侧（独立仓）
cargo test -p fem-core plate membrane
# BiO 侧
./node_modules/.bin/tsc -b
node --test packages/bio-struct-model/src/*.test.ts
node --test packages/bio-struct-solver-femrs/src/*.test.ts
```

- 悬臂板挠度对解析解（相对误差 < 1e-9）；单轴膜应力对 `P/(t·w)`；
- 倾斜面（法向不沿 Z）与整体旋转 45° 的等价模型位移一致（抓"只接线没转向"）；
- `plate` 上面内牵引、`membrane` 上法向压力均显式拒绝；
- `DEFAULT_RULES.fingerprint` 升版（IR 新增单元类型/行为），旧结果按新 `inputHash` 自然过期。

#### P5 —— 体块（待启动，依赖 femrs 与文档几何决策）

**范围**：体块几何字段（`vertices`/点序）、`dofs = 3` 的纯体块模型、适配层 `hex8/tet4`、自重/质量/端力、混合模型显式失败、应力显示（内核接口若缺则列为明确限制）。

**验收判据**：

```bash
./node_modules/.bin/tsc -b
node --test packages/bio-struct-analysis/src/*.test.ts
node --test packages/bio-struct-model/src/*.test.ts
node --test packages/bio-struct-solver-femrs/src/*.test.ts
```

- 单轴压缩立方体位移 `u = P·L/(E·A)`（hex8，相对误差 < 1e-9）；
- 纯体块模型无零刚度自由度（求解器不报奇异）；
- 框架 + 体块混合模型报 `solid-frame-mix-not-supported`（显式，不近似）；
- 体块无几何时 `solid-geometry-missing`（文档层，error）。

#### P6 —— 多高层特化（待启动）

**范围**：`role` 元数据的编辑/显示、`storey` 指标与层间位移角按角色区分、`generate-frame` 与工程图纸提取迁入 `bio-plugin-struct-multistory`、支撑（只受轴力）表达（若开放问题 1 选 `frame.behavior`，也在本阶段落）、规范验算按角色取对象、中文"梁/柱/支撑/墙/板"词条迁入特化目录。

**验收判据**：

```bash
./node_modules/.bin/tsc -b
node --test packages/bio-plugin-struct-multistory/src/*.test.ts
node --test packages/bio-plugin-norm-cn/src/*.test.ts
node --test examples/bio-demo-web/src/*.test.ts
```

- 通用目录 i18n 中不再有梁/柱/支撑/墙/板（生成器随迁）；
- 多高层算例：梁/柱角色由特化提供，`gb50017 bending-strength` 选梁、`plastic-hinge` 选梁/柱，缺角色时 `skipped` + 原因；
- 楼层指标与迁移前一致（同一几何、同一容差）。

### 九、被否方案

| 方案 | 否决理由 |
|---|---|
| 保留 `beam/column` 作为通用 kind，只把 `wall/slab` 改成 `surface` | 只解决一半：`kind` 仍把多高层角色当通用事实；桥梁的"梁"（girder）、塔架的"杆"没有对应值；每个特化都要往通用枚举里加词，通用层被行业习惯持续绑架（与 ADR-0017 拒绝 `Storey` 进通用层同一条理由） |
| 只改 UI 文案，schema 仍写 `beam/column` | 两套真相：插件、LLM 工具、导入导出、外部文档仍必须理解多高层词汇；"通用层没有梁柱"只停留在界面，数据里还在；且新特化（桥梁）无法用统一维度表达 |
| 一次性大爆炸迁移（schema + UI + 演示 + 测试同一笔） | 68 个测试文件 / 375 处字面量 / 5 个演示算例，任何一步失败都无法定位是"改名错"还是"能力没接"；P4/P5 未实现时界面只能展示不支持的类型，用户无法区分"暂不支持"与"改名改坏了" |
| 保持 `formatVersion = 4`、双读旧值 | 同一版本号两种语义；校验器无法区分"旧文档"与"坏文档"，迁移没有触发点；写入端若继续吐旧值，改名永远不收敛 |
| 把 `slab/wall` 保留为 `surface` 的子 kind | 等于把多高层词汇重新塞回通用层，与本裁决直接冲突；`wall`/`slab` 都派生同一种壳，子 kind 只会制造无意义的枚举 |
| `plate`/`membrane` 直接映射到已有 `quad4/tri3` | 内核 `quad4/tri3` 是**全局 X–Y 平面**应力单元（2 自由度/结点、按全局 x/y 定位，`fem-core/src/element/continuum.rs:1-14`），没有空间旋转；倾斜的墙/板按它算会静默得到错误刚度。必须等定向单元 |
| 为体块结点补转动弹簧，硬凑 6 自由度 | 近似没有物理依据，且会把"体块算不了"伪装成"能算"；正确做法是纯体块 `dofs=3`、混用显式失败 |
| 迁移时把 `brace/truss` 直接改成 `frame` | 旧行为是显式失败（正确），新行为会按 `frame3d` 算（多出不存在弯矩）——把"报错"变成"看起来正常的错"，比不迁移更危险 |

### 十、后果

**正面**：

- 通用层的 `kind` 只表达几何维度，特化可以自由定义角色，不再改通用枚举；
- 网架/桁架不必再"假装成 beam"；迁移后至少是诚实的 `frame`（是否能按只受轴力算，见开放问题 1）；
- 壳/板/膜成为同一"面"的刚度行为，新增组合（如只导荷虚面）有统一落点；
- UI 名词从 7 个减到 3 个，模型树/类型列/属性面板一致。

**负面 / 风险**：

- 迁移是**有损**的：`beam/column` 的角色信息只有在 P1 同批落角色元数据时才保住；否则规范验算与多高层指标失去依据；
- `brace/truss` 在 P1 被阻断迁移：含它们的旧文档打不开，需要等只受轴力表达（或手工改）；
- 演示/测试改动面大（68 个测试文件含 375 处字面量、演示 5 个算例），一次性做完容易"测试全红"；必须按 P1→P2→P3 分层，每层保持可构建；
- "框架"与"框架结构/刚架"的中文歧义需要 lint 持续看守（见术语清单）。

### 十一、开放问题（需用户裁决，最多 3 条）

1. **一维只受轴力构件怎么表达？** 旧 `brace`/`truss` 迁成 `frame` 后，默认派生会按 `frame3d` 算弯（旧行为是显式失败）。建议给 `frame` 增加与 `surface.behavior` 对称的 `frame.behavior: 'frame' | 'truss'`（只影响单元映射，不是结构角色），迁移时 `brace/truss → behavior:'truss'` 并继续 fail-closed 直到适配层接通 `truss`。若不同意，P1 只能阻断含 `brace/truss` 的旧文档。
2. **`foundation` 与 `slab` 的归类。** 本文建议：`foundation → solid`（独立基础/承台）、`slab → surface` 且在多高层角色里保留 `slab`（楼板），否则楼面导荷/刚性楼板假定失去对象。需要确认：`foundation` 是否也应以角色形式留在多高层特化（而不是通用 `solid` 就够）。
3. **`surface` 刚度行为的字段落位与默认值。** 本文建议 `surface: { behavior?: 'shell'|'plate'|'membrane' }`，缺省 `shell`（不写进文档）。若要求用户原话的扁平 `behavior`，必须先把现有 `behavior`（`structural/load-only`）改名为 `loadBehavior`；两者只能选一个。

### 关联

- [ADR-0017](0017-struct-core-and-specializations.md)：三层数据、通用分组 + 特化插件、"特化不参与派生"
- [ADR-0018](0018-norm-checks-as-plugins.md)：规范验算独立成插件；缺数据必须 `skipped` + 原因
- [ADR-0024](0024-load-cases-as-analysis.md)：v3→v4 破坏性变更与"不迁移"的先例（本文的机械迁移与之不同）
- [ADR-0027](0027-node-local-axes.md)：另一处"schema 增字段 + 适配层能力检测 + fail-closed"的完整先例
- `docs/terminology.md`：术语权威表（P1 同步）
- `docs/struct-data-inventory.md`：构件/构件种类现状列（P1 同步）
- `docs/terminology-inventory.md`：本次 grep 统计与逐文件清单
- `docs/terminology-migration-checklist.md`：可执行迁移清单
