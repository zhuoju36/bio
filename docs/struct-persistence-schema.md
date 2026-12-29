# BiO 结构持久化存储 Schema 说明

> 状态：当前实现说明，不是 ADR，也不是机器可读 JSON Schema。字段或校验行为以源码、
> `validateProjectDocument` 和发布时的 ADR 为准。
>
> 编写基线：`bio` main @ `9ef4670e`（2026-12-22）。
>
> 相关文档：[结果持久化](result-persistence.md)、[结构数据清单](struct-data-inventory.md)、
> [ADR-0017 结构三层数据](adr/0017-struct-core-and-specializations.md)、
> [ADR-0056 文档 v7](adr/0056-struct-document-v7-joints-first.md)、
> [ADR-0059 文档 v8](adr/0059-section-material-composition-v8.md)、
> [ADR-0060 文档 v9 几何](adr/0060-brep-kernel-openNURBS-storage.md)、
> [ADR-0021 符号约定](adr/0021-sign-conventions.md)、
> [ADR-0072 参照底图](adr/0072-struct-reference-underlay.md)、
> [ADR-0074 结果视图](adr/0074-struct-result-unified-deformation-view.md)、
> [ADR-0075 反应谱包络](adr/0075-response-spectrum-envelope-and-modal-forces.md)。

## 1. 范围与结论

当前已实现的**结构持久化**分成三类，不是一份文件：

| 存储对象 | 位置 | 内容 | 当前形态 |
|---|---|---|---|
| 结构工程文档 | 项目目录的 `project.json` | **唯一真相**：几何、材料、截面、支座、荷载、工况、组合、分析设置、轴线等 | JSON，当前 `formatVersion: 9` |
| 求解结果缓存 | `<BIO_DATA_DIR>/struct-results/`（可由 `BIO_RESULTS_DIR` 覆盖） | 一次成功求解的 `AnalysisRun`，按 `guid + inputHash` 定位 | gzip 包封的 Node `v8` 二进制，不是 JSON |
| 参照底图 sidecar | 项目目录的 `references.json` 和 `references-files/` | 只读 DXF/DWG 参照的清单、来源、变换、显隐等 | JSON，sidecar `version: 1` |

本文所说的“结构文档”特指当前落盘的 **v9 `ProjectDocument`**。

需要注意的边界：

- 求解结果**不写进 `project.json`**（ADR-0017）；结果文件也不是用户长期资产，长期保存请使用导出功能。
- `.dsp` zip 容器、`disciplines/struct/model.json`、`history/`、`blobs/` 是
  [ARCHITECTURE.md §7](ARCHITECTURE.md) 中的规划形态，截至本文件基线尚未落地，不是当前的磁盘格式。
- 工作区配置、profile、UI 布局、`femrs.lock.json`、原生几何格式、CSV/S2K/导出文件不在本文范围。
- 本文给的是“人类可读规范”；不是 JSON Schema 生成器输入。深层可选字段以源码类型为准。

## 2. 结构工程文档：`project.json`

### 2.1 文件与版本

- 一个磁盘项目目录放一个 `project.json`；项目发现规则是目录中存在普通文件 `project.json`。
- 文件内容就是一个 JSON 对象，顶层即结构文档，没有额外 wrapper。
- 保存采用同目录临时文件 + `rename` 的原子替换；保存只覆盖当前项目的 `project.json`。
- **打开只接受 `formatVersion: 9`**。v8 及更早版本直接拒绝，不提供迁移；`bio/v1`
  符号约定也拒绝，当前约定是 `bio/v2`。这是 ADR-0021 的硬切策略。
- 当前代码里磁盘文档的类型名仍叫 `ProjectDocumentV8`（历史命名），但它的
  `formatVersion` 已经是 `9`（`FORMAT_VERSION = 9`）；请不要用类型名判断文件版本。
  `FORMAT_VERSION_COORDINATE = 6` 是内部坐标中间形状，不是可打开的文件版本。
- `units` 当前固定为 `'SI'`。

相关实现：[document.ts](../packages/bio-struct-analysis/src/document.ts)、
[validate-document.ts](../packages/bio-struct-analysis/src/validate-document.ts)、
[workspace-projects.ts](../examples/bio-demo-web/src/workspace-projects.ts)。

### 2.2 顶层字段

`?` 表示可选，缺省语义见字段说明。数组字段当前均按“空数组即无该项”处理。

| 字段 | 类型 | 必填 | 说明 |
|---|---|---:|---|
| `formatVersion` | `9` | 是 | 文档格式版本；打开版本门只认 9。 |
| `guid` | `string` | 是 | 文档 GUID；结果的 `guid` 也用它绑定项目。 |
| `name` | `string` | 是 | 文档名。 |
| `units` | `'SI'` | 是 | 当前固定 SI。 |
| `conventions` | `string` | 是 | 当前 `'bio/v2'`（SAP2000 u/v/w 局部轴体系）；旧约定不被当前计算接受。 |
| `specializations` | `string[]` | 是 | 本项目用到的特化插件 id；缺插件时只读降级，不丢数据。 |
| `codes` | `string[]` | 是 | 本项目采用的规范 id；可多规范并存。 |
| `nextId` | `number` | 是 | 数字 id 的高水位线；见 §2.3。 |
| `nextJointId` | `number` | 是 | 结点数字 id 的独立高水位线。 |
| `joints` | `Joint[]` | 是 | 一等的几何结点；支座和结点局部轴挂在这里。 |
| `members` | `Member[]` | 是 | 构件；只引用 `joints` 和截面，不存坐标。 |
| `frameSections` | `FrameSection[]` | 是 | 框架截面（`family: 'frame'`）。 |
| `surfaceSections` | `SurfaceSection[]` | 是 | 面截面（`family: 'surface'`）。 |
| `solidSections` | `SolidSection[]` | 是 | 体块截面（`family: 'solid'`），仅携带材料引用。 |
| `cableSections` | `CableSection[]` | 是 | 索截面（`family: 'cable'`）。 |
| `materials` | `StructMaterial[]` | 是 | 材料定义（弹性、设计强度、本构等）。 |
| `groups` | `Group[]` | 是 | 通用分组；成员语义由 `membership` 决定。 |
| `rigidLinks` | `RigidLink[]` | 否 | 刚接/刚性连接；缺省 = 没有。 |
| `patterns` | `LoadPattern[]` | 是 | 荷载样式（施加载荷的复用组）。 |
| `timeFunctions` | `TimeFunction[]` | 否 | 命名时程波；缺省 = 没有。 |
| `massSources` | `MassSourceDef[]` | 否 | 命名质量源；缺省 = 仅材料密度质量。 |
| `responseSpectra` | `ResponseSpectrumDef[]` | 否 | 命名反应谱库；缺省 = 没有。 |
| `loadCases` | `LoadCase[]` | 是 | 工况；按名字引用，不占 digit id。 |
| `loadCombinations` | `LoadCombination[]` | 是 | 荷载组合；按名字索引。 |
| `analysisConfig` | `AnalysisConfig` | 是 | 模型级离散化与分析假定；各工况的求解参数在各自 `spec` 内。 |
| `axes` | `StructAxis[]` | 否 | 一等轴线对象；缺省 = 无轴线；不参与派生/求解。 |
| `nextAxisId` | `number` | 否 | 轴线高水位线；缺省由现有 axis 的最大 id + 1 推导。 |

当前顶层**没有**这些旧字段：`supports`（支座是 `joints[].support`）、
`isolatedNodes`（未被任何构件引用的 joint 即孤立结点）、`links`（Link 是
`members[].kind === 'link'`）、构件级 `materialId`（材料由截面承载）。

### 2.3 标识、引用与水位线

- `nextId` 给数字 id 实体发号：构件、分组、刚性连接、荷载样式、时程函数、
  质量源、反应谱等。删除不回退水位线，删除过的数字 id 不会再发给别的实体。
- `nextJointId` 独立给 `joints[].id` 发号；`nextAxisId` 独立给 `axes[].id` 发号。
- 截面（`frameSections` / `surfaceSections` / `solidSections` / `cableSections`）
  和材料使用**字符串 id**（如 `sec-1`、`mat-1`）。四类截面共享一个 id 空间，
  `member.sectionId` 只有一个字符串，同一个值不能同时指向两族截面。
- 关系字段都按引用类型区分：`members[].joints` 引用 joint id；
  `SectionPart.materialId` / `SolidSection.materialId` / `CableSection.materialId`
  引用 material id；`patterns[].loads[].joint` 或 `.member` 引用对应实体。
- 工况与组合**不占数字 id**：它们是“分析计划”，身份就是名字。组合的
  `factors` 也是 `工况名 → 系数`；改名等价于换一条工况，相关引用会显式悬空。
- 构件不存坐标；几何只从 `joints` 读取。成员的 `joints` 数组有顺序意义：
  - `frame`：2 个端点（i → j）；
  - `surface`：3 或 4 个角点，按周边顺序；
  - `solid`：4 或 8 个顶点，4 个为 tet4、8 个为 hex8；
  - `link`：2 个端点（master → slave）；
  - `cable`：2 个端点（i → j）。

### 2.4 关键嵌套结构

#### Joint

```json
{ "id": 1, "coords": [0, 0, 0], "support": { "preset": "fixed" } }
```

| 字段 | 类型 | 必填 | 说明 |
|---|---|---:|---|
| `id` | `number` | 是 | 结点编号；与 `nextJointId` 对应。 |
| `coords` | `[number, number, number]` | 是 | 世界坐标（m）。 |
| `name` | `string` | 否 | 仅显示/溯源。 |
| `csys` | `LocalAxes` | 否 | 结点局部坐标系；同时决定该结点支座/荷载/强制位移分量的方向；缺省 = 全局轴。 |
| `support` | `JointSupport` | 否 | 支座属性；缺省 = 自由结点。 |

`JointSupport` 字段：`preset`（`fixed` / `pinned` / `roller` / `spring` / `one-way` / `custom`）、
`fixed?`（0–63 的 6 位固定掩码，`custom` 必填）、`springs?`（6 分量刚度）、
`settlement?`（6 分量沉降）。局部轴下这些分量按结点 `csys` 解释。

#### Member

```json
{
  "id": 5,
  "kind": "frame",
  "name": "K-1",
  "joints": [1, 2],
  "sectionId": "sec-1",
  "groupIds": [3],
  "segments": 4
}
```

字段：`id`、`kind`（`frame` / `surface` / `solid` / `link` / `cable`）、`name?`、
`joints`、`interiorJoints?`（只对 frame 有意义，按 i→j 严格递增）、
`surface?`（只对 surface，当前含 `behavior?`）、`sectionId?`、
`stiffness?`（只对 link，6 分量对角刚度）、`prestrain?`（只对 cable）、
`groupIds?`、`taper?`、`taperSegments?`、`segments?`、`beta?`、`offsets?`、
`releases?`、`plasticHinge?`。

约束要点：

- `frame`/`surface`/`solid`/`cable` 必须引用相容的截面族；`link` 不使用截面。
- 构件没有 `materialId`；材料经截面 parts 或 solid/cable 截面的 `materialId` 间接引用。
- 两端释放导致机构、变截面参数非法、端部偏移/塑性铰参数越界等，由校验器在派生之前报告。

#### 截面

| 类型 | 关键字段 |
|---|---|
| `FrameSection` | `id`, `name`, `family: 'frame'`, `kind: 'uniform' \| 'composite'`, `parts[]`, `composite?`, `origin?` |
| `SurfaceSection` | `id`, `name`, `family: 'surface'`, `kind: 'uniform'`, `parts[]`, `thickness`, `prestrainX?`, `prestrainY?` |
| `SolidSection` | `id`, `name`, `family: 'solid'`, `materialId` |
| `CableSection` | `id`, `name`, `family: 'cable'`, `materialId`, `area` |

`parts[]` 是判别联合（按 `shape` 区分矩形、圆、管、工字、T、槽、角、Z、箱、
通用形状、钢筋层等）；每个 part 带 `id`、`role`、`materialId`。截面特性（A、I、J
等）是**派生值**，不是文档真值；加载/保存时由 parts 重新计算。

#### StructMaterial

字段：`id`、`name`、`kind`（`concrete` / `steel` / `rebar` / `aluminum` / `timber` / `other`）、
`grade?`、`elastic: { E, nu, density, alpha? }`、`design?`（fc/ft/fy/fu 及各材料强度）、
`constitutive?`、`color?`、`origin?`。`elastic.E` 为 kPa，`density` 为 kN/m³；
设计强度字段供规范验算使用，弹性求解不读它们。

#### Group 与 RigidLink

- `Group`：`id`、`kind`（自由字符串）、`name`、`parentId?`、`order?`、
  `membership?`（`resolved` 缺省，或 `explicit`）、`jointIds?`（显式结点成员）、
  `attributes`（任意 JSON 值）。
  - `explicit` 组的构件成员存于 `members[].groupIds`；`jointIds` 是结点成员例外。
  - `resolved` 组的成员由声明该 `kind` 的特化按几何/属性规则计算，不写入文档。
- `RigidLink`：`id`、`name?`、`master`（joint id）、`slave`（joint id）、`dofs?`（6 位自由度掩码）。

#### 荷载样式、工况与组合

- `LoadPattern`：`id`、`name`、`kind`（`dead` / `live` / `wind` / `snow` /
  `seismic` / `temperature` / `prestress` / `moving`）、`selfWeightMultiplier?`、`loads[]`。
  - `loads` 是判别联合：`nodal`、`line`、`surface`、`face-pressure`、`temperature`、
    `strain`、`displacement`；不同 `kind` 有不同字段，锚点分别引用 joint 或 member。
  - `temperature` / `strain` 可选 `ignored: true`（缺省 = false）：显式忽略该条荷载，
    不参与工况派生，文档校验给 warning；忽略荷载不再禁用设计页签（[ADR-0087](adr/0087-ignored-temperature-strain-loads.md)、[ADR-0091](adr/0091-ignored-loads-do-not-block-design.md)）。
  - 目标能力不匹配（只导荷面无温度 / 面应变、共旋壳 / 板膜、纯板均匀升温等）在派生期
    自动跳过并产生 `temperature-load-auto-ignored` / `strain-load-auto-ignored` warning；
    **不写 `ignored`、不改变文件格式**（[ADR-0089](adr/0089-auto-ignore-incompatible-temperature-strain-loads.md)）。
  - `prestress` / `moving` 目前只有声明、没有求解机制：校验器会在需要分析时显式拒绝。
- `LoadCase`：`name`、`type`、`loads?`（`{ pattern, factor }[]`）、`continuesFrom?`、
  `spec`（按 `type` 判别的专属参数）。
  - 当前 `type` 列表：`linear-static`、`nonlinear-static`、`staged-construction`、`modal`、
    `response-spectrum`、`buckling`、`time-history`，以及只允许保存、分析时显式拒绝的
    `moving-load`、`steady-state`、`psd`、`hyperstatic`。
  - 模型级旧的 `analysisConfig.type` 已删除；每条工况自带分析类型和参数。
- `LoadCombination`：`name`、`kind`（`linear-add` / `envelope` / `absolute-add` / `srss`）、
  `category?`（`fundamental` / `characteristic` / `frequent` / `quasi-permanent` / `other`）、
  `responseSpectrumRule?`（`linear-sum-abs` / `srss` / `srss-0.85`，缺省 = `linear-sum-abs`）、
  `factors`（`工况名 → 系数`，至少一项）。RSA 目前只能进入 `linear-add`；组合级规则只对含 RSA
  的 `linear-add` 有效，`srss` / `srss-0.85` 要求每个 RSA 来源只含一个方向，`srss-0.85` 还要求
  恰好两个来源分别为 X 与 Y、且两个方向使用同一基准系数；`factors` 是**未折减**的方向幅值，
  0.85 由规则自身施加（不要预乘 0.85）。来源方向由文档 `spec.directions` 决定，运行时还会
  核对结果 `byDirection` / `directionalFactors` 一致，不一致时显式拒绝；`srss` / `srss-0.85`
  缺少方向信息的旧结果也需重新求解 RSA 工况（缺省 L1 不要求方向元数据）。
  该字段与 `category` 一样进 IR 与 `inputHash`。

#### AnalysisConfig、轴线和可选库

- `analysisConfig`：`discretization`（当前字段为 `shellTargetSize?`）、
  `assumptions: { rigidDiaphragm, planeSection, slabInplaneStiffness }`。
  模型级只保留与具体分析类型无关、会影响派生几何的设置。
- `axes[]`：`id`、`name?`、`curve`（`GeoCurveShape`）、`visible?`。轴线是定位参照，
  不参与派生/求解/规范验算，也不进 `inputHash`。
- 可选库：
  - `timeFunctions[]`：`id`、`name`、`kind`、`a?`、`b?`、`c?`、`points?`、`note?`；
  - `massSources[]`：`id`、`name`、`selfWeight?`、`loadPatterns?`、`addedMasses?`；
  - `responseSpectra[]`：`id`、`name`、`points`、`damping`、`unit`、`interpolation?`、`description?`。

这些库的 id 仍按数字实体使用主水位线；同样删除不复用。

### 2.5 校验和版本演进

- 打开路径以 `FORMAT_VERSION` 为硬门：只接受 **v9**。没有 v8→v9 或更早的迁移逻辑。
  需要恢复旧模型时，应按 ADR 的迁移要求重建文档，而不是把旧文件改个版本号。
- 打开校验除字段形状外还检查引用完整性、id 唯一性、截面/材料引用、支座/约束、
  工况/组合、分析参数、轴线几何等；任何 `error` 都拒绝整份文档。
- 文档版本和结果文件版本是两套版本：
  - `project.json` 的 `formatVersion` 当前为 9；
  - 结果缓存的包封 `formatVersion` 当前为 1，另有 `nodeMajor`（§4）。
- 历史版本见 ADR-0056（v7）、ADR-0059（v8）、ADR-0060（v9）。
- 代码里还保留了 v6 的 `ProjectDocument` 类型（坐标形状构造/只读投影用）；
  **那不是当前可打开的文件格式**。

## 3. 求解结果缓存

结果持久化的完整生命周期、合并规则和 GC 见 [result-persistence.md](result-persistence.md)。
这里补充其二进制包封和数据结构读数。

### 3.1 路径与包封

| 项 | 规范 |
|---|---|
| 路径 | `<BIO_DATA_DIR>/struct-results/<guidSafe>/<inputHash>.bin.gz`；`BIO_RESULTS_DIR` 可覆盖结果根 |
| `guidSafe` | 只保留 `[A-Za-z0-9._-]`，其余字符逐个替换为 `_` |
| 压缩 | gzip，整个文件压缩 |
| 解压后的结构 | `"BIORS1\n" + JSON.stringify(header) + "\n" + v8.serialize(run)` |
| 包封版本 | header `formatVersion: 1` |
| Node 兼容 | header `nodeMajor` 必须等于当前进程的 Node 主版本；否则按坏文件处理 |
| 正文类型 | Node `v8.serialize` 序列化的 `AnalysisRun`；**不是 JSON**，不能直接手改 |

header 示例（实际文件是 gzip 二进制）：

```json
{
  "formatVersion": 1,
  "nodeMajor": "24",
  "savedAt": "2026-12-22T02:00:00.000Z",
  "guid": "1ydcPvT2L0tfHBu7$1_Ghd",
  "inputHash": "…"
}
```

读取时校验：魔数、header JSON、包封版本、`nodeMajor`、header 里的 `guid` /
`inputHash` 与请求一致、正文 `v8.deserialize` 成功，以及正文中的 `inputHash` 与请求一致。
失败的缓存会被删除并告警，不抛异常；文件不存在是正常状态。

### 3.2 `AnalysisRun`（正文根对象）

| 字段 | 类型 | 说明 |
|---|---|---|
| `solverId` | `string` | 实际使用的求解器 id。 |
| `inputHash` | `string` | 工况输入（不含 `combinations`）的哈希；用于判断结果相对当前文档是否过期。按需模式下与 `result.provenance.inputHash` 同值。 |
| `dofs` | `number` | 每个结点的自由度数（2 / 3 / 6）；解释扁平结果数组时必需。 |
| `analysisType?` | `AnalysisType` | 本次分析类型；缺省视为 `linear`。 |
| `derivedFingerprint` | `string` | 派生规则指纹；规则变化即使 IR 不变也能识别。 |
| `result` | `SolveResult` | 求解器原始结果（含 provenance）。见 §3.3。 |
| `elapsedMs` | `number` | 本次解析/校验/求解耗时。 |
| `ranAt` | `string` | ISO-8601 完成时间。 |
| `caseName?` | `string` | 只解了某一条工况时记录其名字；完整求解缺省。 |
| `combinationsDeferred?` | `boolean` | `true` = 求解只产工况，组合待查看 / 验算时按当前定义按需合成；此时 `result.combinations` 通常为空。 |
| `skippedCombinations?` | 数组 | 非叠加分析（模态 / 屈曲 / 时程 / 非线性 / P-Δ / 弧长法）不适用的组合及原因；缺省 = 没有跳过项。 |
| `warnings?` | `string[]` | 结果可用但前提被突破的非致命警告；缺省 = 没有警告。 |

结果缓存按工况合并；合并后顶层字段（如 `solverId`、`elapsedMs`、`ranAt`、
`result.provenance`）取最近一次求解，`cases` / `combinations` / `statuses` / `problems`
按名字 union。因此持久化文件里的 `AnalysisRun` 可能包含多次求解拼出的工况集合，
但每个结果条目的 `provenance` 仍指向产生它的那次运行。正常按需路径不把组合写入
文件；只有显式调用 `POST /api/struct/combinations/recompute` 才会写回组合，下一次
`run()` / `adoptRun()` 载入工作台时仍会按当前模型裁剪回工况视图。

### 3.3 `SolveResult`

| 字段 | 类型 | 说明 |
|---|---|---|
| `cases` | `Record<string, CaseOutcome>` | **对象**（不是数组），键是工况名；每条带判别 `kind`。 |
| `combinations` | `Record<string, CaseResult \| EnvelopeCaseResult>` | 键是组合名；RSA 组合给包络结果。按需模式下求解结果为空，查看时由工作台合成。 |
| `provenance` | `Provenance` | 实际求解器、内核版本、后端、输入哈希等。 |
| `statuses` | `Record<string, CaseStatus>` | 每条工况的状态：`not-run` / `running` / `finished` / `not-finished` / `could-not-start`。 |
| `problems` | `Record<string, CaseProblem>` | 对未完成/未启动工况给出机器可读 `code` 和人读 `message`。 |

`CaseOutcome.kind` 当前包含：`static`、`modal`、`buckling`、`time-history`、
`response-spectrum`、`nonlinear`、`p-delta`、`arc-length`、`staged`。
各类型载荷不同，例如 `static` 下是 `result: CaseResult`，`modal` 下是 `modal`，
`nonlinear` 同时带 `result` 和 `nonlinear` 诊断。

`CaseResult` 的可选数组字段包括 `displacements`、`reactions`、`springForces`、`mass`、
`localEndForces`、`elementEndDisplacements`、`globalEndForces` 等；它们使用
`Float64Array`（以及按单元分组的端力结构）。**字段缺省表示“求解器没有导出此量”，
不等于该量全为零**。完整字段与口径见 [solver.ts](../packages/bio-struct-analysis/src/solver.ts)。

含反应谱源的 `linear-add` 组合用 `EnvelopeCaseResult`：`kind: 'envelope'`，
带平铺的 `min` / `max` / `governing` 三个 `CaseResult`、`sources` 和 `omissions`。
普通（静力-only）组合仍是 `CaseResult`。

`Provenance` 当前字段：`solverId`、`solverVersion`、`kernelVersion?`、`backend?`
（`wasm` / `native` / `remote`）、`backendFallback?`（`{ from: 'native', reason }`）、
`inputHash`、`derivationFingerprint?`、`elementTypes`、`residual?`、`codeHash?`、`timestamp`。
其中 `backend` 记录实际执行内核；WASM 和原生 sidecar 走同一个结果 schema。

### 3.4 合并、配额与限制

- 结果文件不是文档；修改输入只会让对应 `inputHash` 过期，旧 hash 文件保留供撤销恢复，
  交由 GC/配额淘汰。
- 每次写入是“读旧 → 合并 → 原子写回”，而不是按工况写多个文件；清空结果先删文件再清内存。
- 默认每个 `guid` 保留最近 3 个 `inputHash`，全部结果合计上限 512 MiB；可用
  `BIO_RESULTS_KEEP_HASHES`、`BIO_RESULTS_MAX_BYTES` 覆盖。
- 浏览器 IndexedDB 缓存尚未实现；服务端磁盘是权威。
- 施工阶段结果（`StagedAnalysisRun`）暂不持久化，重启后需要重算。
- 结果文件跨 Node 大版本失效，也不是跨语言/长期归档格式；需要交付时使用导出端点。
- `ADR-0074` / `ADR-0075` 改变结果形状时，旧结果缺字段应提示重算，不能用补零伪装。

## 4. 参照底图 sidecar

结构项目目录还可能有只读参照文件，独立于 `project.json`：

- `references.json`：`{ "version": 1, "references": [ReferenceRecord, ...] }`。
  读取时只接受 `version: 1`。
- `references-files/`：bind 模式下复制的参照文件；`source.path` 保存相对路径。
- 每个 `ReferenceRecord` 字段：`id`、`name`、`format`（`dxf` / `dwg`）、`source`
  （`mode: 'link' | 'bind'`, `path`）、`visible`、`color`、`colorMode?`、
  `layers?`、`availableLayers?`、`transform`（`unitScale`、`origin`、`rotation`）、`createdAt`。
- 参照不写 `project.json`、不改文档版本、不参与派生/求解/`inputHash`；内存工作台
  只保留会话级参照，响应中标 `persistent: false`。
- sidecar 和绑定文件同样使用临时文件 + rename 原子写。设计与边界见
  [ADR-0072](adr/0072-struct-reference-underlay.md)，实现见
  [struct-reference-store.ts](../examples/bio-demo-web/src/struct-reference-store.ts)。

## 5. 命名与历史文档说明

以下是为了让读者不踩坑，不是新的设计决策：

- 当前代码类型仍名 `ProjectDocumentV8`（部分源码注释也保留 v8 措辞），但校验与
  落盘版本是 **v9**；以 `FORMAT_VERSION` 和本文为准。
- [ARCHITECTURE.md §7.1](ARCHITECTURE.md) 记录当前实现：项目目录里的
  `project.json` v9 + 结果缓存 + 参照 sidecar；§7.2 的 `.dsp` zip 容器
  （`disciplines/`、`history/`、`blobs/`）是规划布局，尚未落地。
- [struct-data-inventory.md](struct-data-inventory.md) 顶层已对齐 v9，但 §2 的
  逐字段表保留了 v7/v8 演进记录；当前字段以本文为准。
- 历史 ADR、验收档案、P7 交付记录和
  [schema-v3-joints-refactor-plan.md](schema-v3-joints-refactor-plan.md) 会继续
  出现 v6 / v7 / v8 版本号，它们是当时语义的记录；当前格式看本文、ADR-0059 /
  ADR-0060 与代码。

## 6. 权威实现来源

- 文档类型与常量：[document.ts](../packages/bio-struct-analysis/src/document.ts)
  (`FORMAT_VERSION`, `ProjectDocumentV8`, `Joint`, `DocumentMemberV8` 等)
- 打开校验：[validate-document.ts](../packages/bio-struct-analysis/src/validate-document.ts)
- 项目读写与发现：[workspace-projects.ts](../examples/bio-demo-web/src/workspace-projects.ts)
- 结果文件包封：[result-store.ts](../examples/bio-demo-web/src/result-store.ts)、
  [result-persistence.ts](../examples/bio-demo-web/src/result-persistence.ts)
- 结果类型：[services.ts](../packages/bio-plugin-struct-workbench/src/services.ts)、
  [solver.ts](../packages/bio-struct-analysis/src/solver.ts)
- 参照 sidecar：[struct-reference-store.ts](../examples/bio-demo-web/src/struct-reference-store.ts)
- 历史决策与语义：[ADR 索引](adr/README.md)
