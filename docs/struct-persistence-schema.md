# BiO 结构持久化存储 Schema 说明

> 状态：当前实现说明（v10 实施中），不是 ADR，也不是机器可读 JSON Schema。字段或校验行为以源码、
> `validateProjectDocument` 和发布时的 ADR 为准。
>
> 编写基线：`bio` main @ `b195a7e06`（2026-12-22 基线，2026-12-31 按 v10 实施契约更新）。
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
> v10：[ADR-0099 版本门与迁移](adr/0099-document-v10-and-migration.md)、
> [ADR-0100 Link 契约](adr/0100-link-properties-local-axes-and-s2k-contract.md)、
> [ADR-0101 非线性 Link 与时程](adr/0101-nonlinear-link-and-nonlinear-time-history.md)、
> [ADR-0102 S2K Link 验收](adr/0102-s2k-link-roundtrip-and-acceptance.md)、
> [v10 实施契约](plans/struct-link-suite-v10-implementation.md)。

## 1. 范围与结论

当前已实现的**结构持久化**分成三类，不是一份文件：

| 存储对象 | 位置 | 内容 | 当前形态 |
|---|---|---|---|
| 结构工程文档 | 项目目录的 `project.json` | **唯一真相**：几何、材料、截面、Link 属性、支座、荷载、工况、组合、分析设置、轴线等 | JSON，当前 `formatVersion: 10` |
| 求解结果缓存 | `<BIO_DATA_DIR>/struct-results/`（可由 `BIO_RESULTS_DIR` 覆盖） | 一次成功求解的 `AnalysisRun`，按 `guid + inputHash` 定位 | gzip 包封的 Node `v8` 二进制，不是 JSON |
| 参照底图 sidecar | 项目目录的 `references.json` 和 `references-files/` | 只读 DXF/DWG 参照的清单、来源、变换、显隐等 | JSON，sidecar `version: 1` |

本文所说的“结构文档”特指当前落盘的 **v10 `ProjectDocument`**。

需要注意的边界：

- 求解结果**不写进 `project.json`**（ADR-0017）；结果文件也不是用户长期资产，长期保存请使用导出功能。
- `.dsp` zip 容器、`disciplines/struct/model.json`、`history/`、`blobs/` 是
  [ARCHITECTURE.md §7](ARCHITECTURE.md) 中的规划形态，截至本文件基线尚未落地，不是当前的磁盘格式。
- 工作区设置、配置（Profile）、UI 布局、`femrs.lock.json`、原生几何格式、CSV/S2K/导出文件不在本文范围。
- 本文给的是“人类可读规范”；不是 JSON Schema 生成器输入。深层可选字段以源码类型为准。

## 2. 结构工程文档：`project.json`

### 2.1 文件与版本

- 一个磁盘项目目录放一个 `project.json`；项目发现规则是目录中存在普通文件 `project.json`。
- 文件内容就是一个 JSON 对象，顶层即结构文档，没有额外 wrapper。
- 保存采用同目录临时文件 + `rename` 的原子替换；保存只覆盖当前项目的 `project.json`。
- **打开只接受 `formatVersion: 10`（v10），或经唯一白名单迁移的 `formatVersion: 9`**。
  v9 在内存中经纯函数 `upgradeV9ToV10` 迁移后按 v10 校验，保存时写 v10；v8 及更早版本、
  非数字 / 未知版本直接拒绝（`format-version-unsupported`），不提供跨多版本迁移；`bio/v1`
  符号约定也拒绝，当前约定是 `bio/v2`。这是 ADR-0099 对 ADR-0021/0056 的唯一例外
  （仅 v9→v10），其“v8 及更早不迁移 / 不恢复 v6 迁移链”的口径不变。
- **所有打开入口走同一版本门**（项目打开、工作台 store、API、S2K / 文件导入候选、桌面端），
  不允许旁路迁移或只读展示未经迁移的 v9 内容。
- 首次把 v9 项目保存为 v10 前，保存路径在同目录保留只读备份 `project.v9.bak.json`
  （已存在则不覆盖）；迁移本身不写盘，备份由保存路径实施。
- 当前代码里磁盘文档的类型名仍叫 `ProjectDocumentV8`（历史命名），但它的
  `formatVersion` 已经是 `10`（`FORMAT_VERSION = 10`）；请不要用类型名判断文件版本。
  `FORMAT_VERSION_COORDINATE = 6` 是内部坐标中间形状，不是可打开的文件版本。
- `units` 当前固定为 `'SI'`。

相关实现：[document.ts](../packages/bio-struct-analysis/src/document.ts)、
[validate-document.ts](../packages/bio-struct-analysis/src/validate-document.ts)、
[workspace-projects.ts](../examples/bio-demo-web/src/workspace-projects.ts)。

### 2.2 顶层字段

`?` 表示可选，缺省语义见字段说明。数组字段当前均按“空数组即无该项”处理。

| 字段 | 类型 | 必填 | 说明 |
|---|---|---:|---|
| `formatVersion` | `10` | 是 | 文档格式版本；打开版本门只认 10 或经白名单迁移的 9。 |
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
| `linkProperties` | `LinkPropertyDef[]` | 否 | v10 新增 Link 属性库；缺省 = 没有 Link 属性（旧文档仍可打开）；`id` / `name` 唯一，字符串 id 不占 `nextId`。 |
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
- `linkProperties[]` 也使用字符串 id（如 `linkprop-12`），在属性库内唯一，**不占用数字水位线**；
  构件通过 `linkPropertyId` 引用它。属性 `name` 同样唯一。
- 关系字段都按引用类型区分：`members[].joints` 引用 joint id；
  `SectionPart.materialId` / `SolidSection.materialId` / `CableSection.materialId`
  引用 material id；`patterns[].loads[].joint` 或 `.member` 引用对应实体。
- 工况与组合**不占数字 id**：它们是“分析计划”，身份就是名字。组合的
  `factors` 也是 `工况名 → 系数`；改名等价于换一条工况，相关引用会显式悬空。
- 构件不存坐标；几何只从 `joints` 读取。成员的 `joints` 数组有顺序意义：
  - `frame`：2 个端点（i → j）；
  - `surface`：3 或 4 个角点，按周边顺序；
  - `solid`：4 或 8 个顶点，4 个为 tet4、8 个为 hex8；
  - `link`：2 个端点（i → j），或 1 个端点 + `linkGround: true`（i 端落地，j 端为地）；
    1 节点只允许 `linkGround === true`。零长 Link 用两个不同 joint id、相同坐标表达，
    **派生与导入导出不得合并这两个身份**。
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
| `mass` | `SixDof` | 否 | 结点附加集中质量 `[mX,mY,mZ,rX,rY,rZ]`（kg / kg·m²）；6 个有限非负数、至少一个非零；对全部模态 / 时程 / 反应谱工况生效。 |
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
`linkPropertyId?`（v10，只对 link，引用 `linkProperties`）、
`prestrain?`（只对 cable）、`groupIds?`、`taper?`、`taperSegments?`、`segments?`、
`beta?`（v10 对 link 生效；弧度，绕局部 1 轴）、`linkAxes?`（只对 link，`{x,y}` 非零且不平行）、
`linkGround?`（只对 link，1 节点落地）、`offsets?`、`releases?`、`plasticHinge?`。

约束要点：

- `frame`/`surface`/`solid`/`cable` 必须引用相容的截面族；`link` 不使用截面，改用
  非空且存在于 `linkProperties` 的 `linkPropertyId`。
- Link 的 `joints` 长度只能是 2，或 1（仅当 `linkGround === true`）；1 节点但 `linkGround` 不为 true
  是校验错误。2 节点 Link 给 `linkGround` 也是校验错误。
- Link 缺少 `linkPropertyId` 报 `member-link-property-required`，构件上出现成员级 `stiffness`
  报 `member-link-stiffness-not-applicable`（均为 error）。当前 v10 不再有内联六刚度兼容输入；
  `linkPropertyId` 悬空仍是硬错误，不能回退到 `stiffness`。
- 构件没有 `materialId`；材料经截面 parts 或 solid/cable 截面的 `materialId` 间接引用。
- 两端释放导致机构、变截面参数非法、端部偏移/塑性铰参数越界等，由校验器在派生之前报告。

#### Link 属性库（v10）

```ts
type LinkPropertyType =
  | 'linear' | 'coupled-linear'
  | 'multi-linear-elastic' | 'multi-linear-plastic'
  | 'gap' | 'hook' | 'damper' | 'plastic-wen'
  | 'rubber-isolator' | 'high-damping-rubber-isolator'
  | 'friction-isolator' | 'tc-friction-isolator'
```

`LinkPropertyDef` 关键字段：

| 字段 | 类型 | 说明 |
|---|---|---|
| `id` / `name` | `string` | 属性 id / 显示名；均唯一。S2K 导入时 `name` 保留 `LinkProp`。 |
| `type` | `LinkPropertyType` | 上述 12 种之一。 |
| `mass` / `weight` | `number` | 平动质量（kg）/ 自重（N）；缺省 0。 |
| `rotInertia` | `[number, number, number]` | 转动惯量（kg·m²）；缺省 `[0,0,0]`。 |
| `defLength` / `defArea` | `number` | 剪切变形参考长度（m）/ 参考面积（m²）。 |
| `pDelta` | `[number, number, number, number]` | `[PDM2I, PDM2J, PDM3I, PDM3J]`，SAP 四项；I/J 两端可不同。 |
| `directions` | `Partial<Record<'U1'..'R3', LinkDirectionalProps>>` | 每个局部自由度的方向属性。 |
| `coupledStiffness` / `coupledDamping` | `number[36]` | `coupled-linear` 的 6×6 对称矩阵，行主序、局部系。 |
| `frequencyDependent` | `LinkFrequencyDependentProps` | 频变属性（稳态 / 频域）；`frequencies`（Hz，严格升序）+ 每频率 36 元 `stiffness` / `damping`。 |

`LinkDirectionalProps` 关键字段：`fixed?`（相对变形约束）、`effectiveStiffness`（线性分析代表值，
必填）、`effectiveDamping?`、`nonlinear?`、`stiffness?`、`damping?`、`dampingExponent?`、
`curve?`、`hysteresis?`、`opening?`、`yieldStrength?`、`postYieldStiffnessRatio?`、
`yieldExponent?`、`stiffnessDegradation?`、`strengthDegradation?`、`radius?`、
`frictionCoefficientSlow/Fast?`、`rateParameter?`、`uplift?`、`upliftClearance?`、
`tensionStiffness?`、`tensionYieldStrength?`。逐字段含义与约束见
[ADR-0100](adr/0100-link-properties-local-axes-and-s2k-contract.md) D3；
`fixed` 用约束实现，不是巨刚度。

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

工字型 part（`shape: 'I'`）在 v10 中为六个尺寸：

| 字段 | 含义 | 单位 | 对应 SAP |
|---|---|---|---|
| `height` | 截面总高 | m | `t3` |
| `flangeWidth` | **上翼缘**宽 | m | `t2` |
| `flangeThickness` | **上翼缘**厚 | m | `tf` |
| `webThickness` | 腹板厚 | m | `tw` |
| `bottomFlangeWidth` | **下翼缘**宽（v10 必填） | m | `t2b` |
| `bottomFlangeThickness` | **下翼缘**厚（v10 必填） | m | `tfb` |

几何约束（校验器 / 截面库 / UI / S2K 共用）：六个尺寸均为有限正数；
`flangeWidth >= webThickness`、`bottomFlangeWidth >= webThickness`；
`height - flangeThickness - bottomFlangeThickness > 0`。形心、`A/Iv/Iw/J`、剪切面积、
宽高包络、纤维、`taper` 插值与组合截面均按真实上下翼缘计算；上下相等时与 v9 逐位一致。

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
  - `massSources[]`：`id`、`name`、`selfWeight?`、`loadPatterns?`；
  - `responseSpectra[]`：`id`、`name`、`points`、`damping`、`unit`、`interpolation?`、`description?`。

这些库的 id 仍按数字实体使用主水位线；同样删除不复用。

### 2.5 S2K 字段对照（v10）

| 文档字段 / 对象 | S2K 表 | 列 / 键 | 方向 |
|---|---|---|---|
| I part `height` / `flangeWidth` / `flangeThickness` / `webThickness` | `FRAME SECTION PROPERTIES 01 - GENERAL`（`Shape="I/Wide Flange"`） | `t3` / `t2` / `tf` / `tw` | 读 / 写 |
| I part `bottomFlangeWidth` / `bottomFlangeThickness` | 同上 | `t2b` / `tfb` | 读 / 写（真实上下翼缘；两列都缺按等翼缘兼容 + info warning） |
| Link 构件连通 / 名称 | `CONNECTIVITY - LINK` | `Link`、`JointI/JointJ`（1 节点用 `Joint`）、`Length`、`CentroidX/Y/Z`、`GUID` | 读 / 写 |
| Link 构件 → 属性 | `LINK PROPERTY ASSIGNMENTS` | `Link`、`LinkType`、`LinkJoints`、`LinkProp`、`LinkFDProp`、`PropMod` | 读 / 写 |
| `linkProperties[].name` / `type` | `LINK PROPERTY DEFINITIONS 01 - GENERAL` | `Link`、`LinkType` | 读 / 写 |
| `linkProperties[].mass` / `weight` / `rotInertia` / `defLength` / `defArea` | 同上 | `Mass`、`Weight`、`RotInert1/2/3`、`DefLength`、`DefArea` | 读 / 写 |
| `linkProperties[].pDelta` | 同上 | `PDM2I`、`PDM2J`、`PDM3I`、`PDM3J` | 读 / 写（四项，I/J 可不同） |
| `directions[*].effectiveStiffness` / `effectiveDamping` / `fixed` | `LINK PROPERTY DEFINITIONS 02 - LINEAR` | `DOF`、`Fixed`、`TransKE` / `RotKE`、`TransCE` / `RotCE` | 读 / 写 |
| `coupledStiffness` / `coupledDamping` | 同上 | `DOF=U1U2` 等对子行、对应 `TransKE/TransCE` | 读 / 写 |
| `directions[*].stiffness` / 线性的 `damping` / `dampingExponent` 等 | `... 03 - MULTILINEAR` / `04 - DAMPER` / `05 - GAP` / `06 - HOOK` / `07 - RUBBER ISOLATOR` / `08 - SLIDING ISOLATOR` / `09 - PLASTIC (WEN)` / `10 - PLASTIC (KINEMATIC)` | 类型专属列（`TransK`、`TransC`、`CExp`、`curve`、`opening`、`radius`、`Fy` 等） | 读 / 写 |
| `directions[*].nonlinear` 与非线性参数 | 同上 | `NonLinear`、类型专属参数 | 读 / 写 |
| `beta` | `LINK LOCAL AXES ASSIGNMENTS 1 - TYPICAL` | `Angle`（度 ↔ 弧度）、`AdvanceAxes` | 读 / 写 |
| `linkAxes` | `LINK LOCAL AXES ASSIGNMENTS 2 - ADVANCED` | 高级轴参考向量（列名以真实 SAP 导行为准） | 读 / 写（未知时保留可确定的 `beta` + warning） |
| `linkGround` / 1 节点 Link | `LINK PROPERTY ASSIGNMENTS` + `CONNECTIVITY - LINK` | `LinkJoints=SingleJoint`（导入兼容 `OneJoint`）/ `TwoJoint` + 单 `Joint`；`LinkGround` 由 `joints.length` / 表形态表达 | 读 / 写（导出先写 `SingleJoint`，以目标 SAP 版本真实导出为准） |
| `frequencyDependent` | `LINK FREQUENCY DEPENDENT PROPERTIES 01 - GENERAL` / `02 - DETAILS` | `Frequency`、`DOF`、每频率 6×6 `TransK/RotK` / `TransC/RotC` | 读 / 写（稳态 / 频域） |

完整逐列映射、`LinkType` 对应、未知字段与 fail-closed 错误码、round-trip 验收见
[ADR-0100](adr/0100-link-properties-local-axes-and-s2k-contract.md) /
[ADR-0102](adr/0102-s2k-link-roundtrip-and-acceptance.md)。

S2K 导入始终写 `linkPropertyId`；导出只为可导出的 `linkPropertyId` 写属性定义，不再为
只有旧 `stiffness` 的连接合成 `linear` 属性，也不内联导出；`linkPropertyId` 缺失 /
不可导出按现有错误 / 跳过语义处理。

### 2.6 v9 → v10 迁移（唯一白名单）

迁移是 `bio-struct-analysis` 的**纯函数**、集中一处、所有打开入口共用（[ADR-0099](adr/0099-document-v10-and-migration.md)）：

1. `formatVersion` 写为 `10`；
2. 所有 `shape: 'I'` 的框架截面 part 补 `bottomFlangeWidth = flangeWidth`、
   `bottomFlangeThickness = flangeThickness`（已有则不改）；
3. 所有 `kind: 'link'` 且没有 `linkPropertyId`、有 `stiffness` 的构件：生成一条 `type: 'linear'`
   的 `linkProperties` 条目（`id = 'linkprop-<memberId>'`，`name = 'Link <memberId>'`，
   `directions` 的 `U1..R3` 依次取六个刚度作为 `effectiveStiffness`），给构件写 `linkPropertyId`
   并删除 `stiffness`；已有属性库则合并，id 冲突用 `linkprop-<memberId>-2` 等确定性后缀；
4. 其余字段、id、数组顺序原样保留。

约束：

- 不重算几何、不四舍五入、不重排 id / 数组、不一致时只做上面列出的确定性改写；
- 对已是 v10 的文档幂等；对合法 v9 文档重复应用结果一致；
- v9 中缺失 / 非正 / 畸形的 I 尺寸不在迁移阶段修复，由 v10 校验器报错；
- 只在内存中迁移，保存时才写 v10；保存路径首次写 v10 前保留只读备份 `project.v9.bak.json`
  （已存在不覆盖）；
- 当前 v10 **不接受**成员级 `link.stiffness`：每个 Link 都必须有非空且存在于
  `linkProperties` 的 `linkPropertyId`（缺失报 `member-link-property-required`；出现
  `stiffness` 报 `member-link-stiffness-not-applicable`）。不再有“手写 / 测试可用六刚度简写”
  或“并存时忽略 `stiffness` 并给 warning”的规则。
- 历史数据迁移仍保留：v9→v10 迁移会把旧连接的六刚度转换为 `linear` 属性定义；迁移入口
  加载早期 v10 内联连接时也做同样转换（能转换的生成 `linear` 属性、写 `linkPropertyId`、
  删除 `stiffness`；已有 `linkPropertyId` 时只删除遗留 `stiffness`）。这属于历史数据迁移，
  不是当前 v10 输入兼容；v6 只读投影为了输出旧格式仍可能写 `stiffness`，那只是历史视图。

### 2.7 校验和版本演进

- 打开路径以 `FORMAT_VERSION` 为硬门：只接受 **v10**，或经唯一白名单迁移的 **v9**；
  没有 v8→v10 或更早的迁移逻辑。需要恢复旧模型时，应按 ADR 的迁移要求重建文档，
  而不是把旧文件改个版本号。
- 打开校验除字段形状外还检查引用完整性、id 唯一性、截面/材料引用、支座/约束、
  工况/组合、分析参数、轴线几何等；任何 `error` 都拒绝整份文档。
- 文档版本和结果文件版本是两套版本：
  - `project.json` 的 `formatVersion` 当前为 10（v9 兼容窗口由上述迁移提供）；
  - 结果缓存的包封 `formatVersion` 当前为 1，另有 `nodeMajor`（§4）。
- 历史版本见 ADR-0056（v7）、ADR-0059（v8）、ADR-0060（v9）、ADR-0099（v10 版本门与迁移）。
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
  落盘版本是 **v10**；以 `FORMAT_VERSION` 和本文为准。
- [ARCHITECTURE.md §7.1](ARCHITECTURE.md) 记录实现：项目目录里的
  `project.json`（当前 v10）+ 结果缓存 + 参照 sidecar；若该处仍写 v9，属版本描述滞后，
  以本文为准。§7.2 的 `.dsp` zip 容器
  （`disciplines/`、`history/`、`blobs/`）是规划布局，尚未落地。
- [struct-data-inventory.md](struct-data-inventory.md) 顶层需按 v10 同步，§2 的
  逐字段表保留了 v7/v8 演进记录；当前字段以本文与 ADR-0099 / ADR-0100 为准。
- 历史 ADR、验收档案、P7 交付记录和
  [schema-v3-joints-refactor-plan.md](schema-v3-joints-refactor-plan.md) 会继续
  出现 v6 / v7 / v8 / v9 版本号，它们是当时语义的记录；当前格式看本文、ADR-0059 /
  ADR-0060 / ADR-0099 与代码。

## 6. 权威实现来源

- 文档类型与常量：[document.ts](../packages/bio-struct-analysis/src/document.ts)
  (`FORMAT_VERSION`, `ProjectDocumentV8`, `Joint`, `DocumentMemberV8` 等)
- v9→v10 迁移：[`upgrade-v10.ts`](../packages/bio-struct-analysis/src/upgrade-v10.ts)
  （契约建议位置；以 `bio-struct-analysis` 的单一导出纯函数为准）
- 打开校验：[validate-document.ts](../packages/bio-struct-analysis/src/validate-document.ts)
- 项目读写与发现：[workspace-projects.ts](../examples/bio-demo-web/src/workspace-projects.ts)
- 结果文件包封：[result-store.ts](../examples/bio-demo-web/src/result-store.ts)、
  [result-persistence.ts](../examples/bio-demo-web/src/result-persistence.ts)
- 结果类型：[services.ts](../packages/bio-plugin-struct-workbench/src/services.ts)、
  [solver.ts](../packages/bio-struct-analysis/src/solver.ts)
- 参照 sidecar：[struct-reference-store.ts](../examples/bio-demo-web/src/struct-reference-store.ts)
- v10 Link 契约与 S2K：[`docs/plans/struct-link-suite-v10-implementation.md`](plans/struct-link-suite-v10-implementation.md)、
  [ADR-0099](adr/0099-document-v10-and-migration.md)、[ADR-0100](adr/0100-link-properties-local-axes-and-s2k-contract.md)、
  [ADR-0101](adr/0101-nonlinear-link-and-nonlinear-time-history.md)、[ADR-0102](adr/0102-s2k-link-roundtrip-and-acceptance.md)
- 历史决策与语义：[ADR 索引](adr/README.md)
