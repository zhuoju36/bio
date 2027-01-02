# ADR-0099：结构文档 v10 版本门、唯一白名单 v9→v10 迁移与工字型不等翼缘

- **状态**：已接受（实施中；D4 已于 2027-01-02 修订，成员级 `stiffness` 兼容输入已移除）
- **日期**：2026-12-31
- **影响**：
  - `bio-struct-analysis`：`FORMAT_VERSION` 9 → **10**；`IShapePart` 新增下翼缘字段；校验、截面库、纤维截面、迁移纯函数；
  - `bio-struct-model`：截面特性派生（形心 / `A/Iv/Iw/J` / 剪切面积）、`taper` 插值、`StructModelStore` 版本门；
  - `examples/bio-demo-web`：项目打开 / 保存版本门、S2K 导入导出、首次保存前的 v9 备份；
  - `bio-plugin-struct*` / AI 工具 / 截面库 / 设计插件：I 截面的输入、显示、校验与规范验算；
  - 本文只做格式与兼容性决策，**不改变局部轴与符号约定**：`FORMAT_VERSION_COORDINATE = 6`、`CONVENTIONS = 'bio/v2'` 保持不变。
- **关联**：[ADR-0021](0021-sign-conventions.md)（v9 版本门与 `bio/v2`）、
  [ADR-0053](0053-s2k-import.md)（S2K 导入）、[ADR-0055](0055-s2k-export.md)（S2K 导出）、
  [ADR-0056](0056-struct-document-v7-joints-first.md)（v7 无迁移硬切）、
  [ADR-0059](0059-section-material-composition-v8.md)（v8 材料 / 截面 parts）、
  [ADR-0060](0060-brep-kernel-openNURBS-storage.md)（v9 几何）、
  [ADR-0077](0077-general-surface-load-transfer.md)（可选字段不升级的先例）、
  [ADR-0096](0096-bridge-design-suite-architecture.md)（桥梁插件边界与 v9 可选字段原则）、
  [ADR-0100](0100-link-properties-local-axes-and-s2k-contract.md)（Link 属性库同批进入 v10）、
  [ADR-0102](0102-s2k-link-roundtrip-and-acceptance.md)（S2K Link 与不等翼缘验收）。
- **共享契约**：[`docs/plans/struct-link-suite-v10-implementation.md`](../plans/struct-link-suite-v10-implementation.md)
- **历史计划**：[`docs/plans/struct-v10-asymmetric-i-section.md`](../plans/struct-v10-asymmetric-i-section.md)

---

## 背景

v9 结构文档（代码里的持久化类型名仍是历史遗留的 `ProjectDocumentV8`）中，框架截面的工字型 part 只有一组翼缘尺寸：

```ts
interface IShapePart {
  shape: 'I'
  height: number
  flangeWidth: number      // 同时代表上、下翼缘
  webThickness: number
  flangeThickness: number  // 同时代表上、下翼缘
}
```

这带来三个已经确认的保真缺口：

1. SAP2000 的 `I/Wide Flange` 行同时有上翼缘 `t2/tf` 与下翼缘 `t2b/tfb`，v9 导入只读 `t2/tf`，下翼缘差异被静默丢弃；
2. SD Section 的 `TopWidth/BotWidth/TopThick/BotThick` 只能取平均后按等翼缘处理，并仅给近似 warning；
3. 文档中无法表达上宽下窄、上窄下宽、上下厚度不同的工字截面，UI / AI / 截面库 / 设计插件也没有对应字段。

同时，本轮 v10 还承载 Link 能力套件：Link 属性库（`linkProperties`）、Link 构件的属性引用、局部轴、落地 Link 与 1 节点 Link 需要新字段（[ADR-0100](0100-link-properties-local-axes-and-s2k-contract.md)）。这两组契约都必须通过文件版本门表达，不能作为 v9 的可选字段偷偷写入：旧 v9 程序会**静默忽略**新增的下翼缘字段或 Link 属性，把不等翼缘当等翼缘、把非线性 Link 当普通线性弹簧继续计算——这是比“打不开”更坏的失败模式。

历史上 v7→v8、v8→v9 采用“硬切 + 不迁移”（[ADR-0056](0056-struct-document-v7-joints-first.md)、[ADR-0059](0059-section-material-composition-v8.md)、[ADR-0060](0060-brep-kernel-openNURBS-storage.md)）。v9→v10 与它们有一处本质不同：v9 的 I part 只有等翼缘一种解释，**补齐上下相等是唯一、确定且无损的迁移**；Link 的旧 `stiffness` 六对角刚度也能唯一改写为一条线性 `linkPropertyId`。因此本次批准一个范围极窄的迁移例外，而不是恢复通用迁移链。

---

## 决策

### D1 版本门：只接受 v10 或经白名单迁移的 v9

- `FORMAT_VERSION` 从 `9` 升到 **`10`**；`FORMAT_VERSION_COORDINATE` 保持 `6`，`CONVENTIONS` 保持 `'bio/v2'`。
- 打开入口按以下唯一顺序处理：
  1. `formatVersion === 10`：直接按 v10 严格校验；
  2. `formatVersion === 9`：先应用唯一迁移纯函数，再按 v10 严格校验；
  3. `formatVersion <= 8`、非数字或未知版本：仍报 `format-version-unsupported`，不尝试跨多版本迁移。
- 所有打开入口（项目打开、工作台 store、HTTP API、S2K / 文件导入的候选文档、桌面端）必须走**同一个版本门**；不允许任何入口自行判断版本、自行改字段后跳过迁移，也不允许只读路径展示未经迁移的 v9 内容。
- v10 程序不写 v9；保存一律落 v10。旧 v9 程序打开 v10 文件时由自身的版本门拒绝（消息说明只支持 v9），不得静默读取后忽略新字段。

### D2 迁移纯函数：一处实现、确定性改写、可重复执行

- v9→v10 迁移必须是**纯函数**，集中实现于 `bio-struct-analysis` 并对外导出（契约建议位置为 `packages/bio-struct-analysis/src/upgrade-v10.ts`，由 `index.ts` 导出；最终文件位置可按实现调整，但**只能有一份实现**）。
- 迁移只做以下确定性改写，不重算几何、不四舍五入、不改 id、不改数组顺序、不重排顶层字段：

  1. `formatVersion: 10`；
  2. 遍历 `frameSections[].parts[]`：对 `shape === 'I'` 的 part 补
     `bottomFlangeWidth = flangeWidth`、`bottomFlangeThickness = flangeThickness`；已有下翼缘字段时不覆盖；
  3. 对所有满足「`kind === 'link'` 且没有 `linkPropertyId`、有 `stiffness`」的构件：
     - 生成一条 `type: 'linear'` 的 `linkProperties` 条目；
     - `id = 'linkprop-<memberId>'`，`name = 'Link <memberId>'`；
     - `directions` 中 `U1,U2,U3,R1,R2,R3` 依次取 `stiffness[0..5]` 作为 `effectiveStiffness`；
     - 给构件写 `linkPropertyId` 并**删除构件上的 `stiffness`**；
     - 若文档已有 `linkProperties` 则合并；id 冲突时使用 `linkprop-<memberId>-2`、`-3` 等确定性后缀，不改变已有条目；
  4. 其余字段、id、数组顺序原样保留。

- 历史数据中的内联六刚度都在**迁移入口**处理，不只限于 `formatVersion: 9`：早期 v10 程序也曾在界面里写出成员级 `stiffness`，打开时同样会转换为 `linkProperties` 的 `linear` 条目、写 `linkPropertyId` 并删除 `stiffness`；已有 `linkPropertyId` 时只删除遗留的 `stiffness`。无法转换的非法数据原样留给当前 v10 校验器拒绝，不猜补、不丢字段。这是历史数据迁移，不是当前 v10 的输入兼容分支。
- 迁移**不修数据**：v9 中缺失 / 非正 / 非法形状的 I 尺寸不会在迁移阶段被补成合法值，交由 v10 校验器报出问题。
- 迁移对已是 v10 的文档是幂等的（再次调用不改变文档）；对 v9 的合法文档重复应用结果一致。
- 迁移只在内存中进行；用户保存时才以 v10 落盘。v9 源文件在保存前保持不动。

### D3 首次保存前的只读备份

- 当保存路径首次把一份**由 v9 迁移而来的文档**写成 v10 时，在原子替换 `project.json` 之前，于同目录保留只读备份 `project.v9.bak.json`。
- 备份规则：
  - 备份内容为迁移前的 v9 原文（逐字节），不是内存中的迁移结果；
  - 已存在同名备份时**不覆盖**（保留最早那份）；
  - 备份文件设为只读；**备份失败或目标路径不可写时 fail-closed：返回可操作错误、不继续写 v10**（`project.json` 保持原样，不能静默丢弃备份或假装保存成功）；已存在的旧备份永不覆盖；
  - 备份是本地恢复辅助，不进入结果缓存、不参与 `inputHash`、不写进 `project.json`。
- 迁移本身不负责备份；备份由保存路径实施，避免“打开了但没保存”时产生无意义的副本。

### D4 `link.stiffness` 兼容简写（历史记录，已废止）

> 以下为 2026-12-31 原决策，已于 2027-01-02 被本节之后的修订替代，仅保留历史背景。

- v10 规范写盘使用 `linkPropertyId` + 顶层 `linkProperties`；手写文档 / 测试输入仍可使用构件的 `stiffness: SixDof` 六对角线性简写。
- 兼容规则：
  - 仅当构件**没有** `linkPropertyId` 时，`stiffness` 才被解释为线性 Link 的六对角有效刚度；
  - 校验器与派生器同时接受两种输入形式；同一构件上两字段并存时，以 `linkPropertyId` 为准，`stiffness` 作为陈旧简写被忽略，并给 warning（不升为硬错误，避免破坏并行实现的兼容输入）；
  - 迁移与规范写盘永远产生 `linkPropertyId` + `linkProperties`，不再写 `stiffness`；
  - 若 `linkPropertyId` 指向不存在的属性，是硬校验错误，不能回退到 `stiffness`。
- **契约歧义记录**：共享契约同时写了“当且仅当没有 `linkPropertyId`”与“两字段并存时优先 `linkPropertyId`”。本文按后者落盘（并存时优先属性引用 + warning）；最终以实现与测试为准，若实现选择把并存作为硬错误，应在实施记录中回写本 ADR。

### D4 修订（2027-01-02）：移除成员级 `stiffness` 兼容输入

- **当前 v10 契约**：每个 Link 构件都必须有**非空且存在于 `linkProperties`** 的 `linkPropertyId`。构件级 `stiffness` 不属于当前 v10 字段，手写文档、测试夹具、AI 工具、HTTP API 和 S2K 导出都不再接受“六刚度简写”。
- 校验器对 Link 构件报告：
  - 缺少 `linkPropertyId`：`member-link-property-required`；
  - 构件上出现 `stiffness`：`member-link-stiffness-not-applicable`。
  两者都是 `error`，不会降级为 warning。`member-link-property-stiffness-ignored` 警告以及当前 v10 的 `member-stiffness-invalid` / `member-stiffness-negative` / `member-stiffness-all-zero` 分支均已不存在；不再有“手写 / 测试输入可用六刚度简写”的说法。
- `/api/struct/links` 的 Link 创建 / 更新同样要求 `linkPropertyId` 并拒绝 `stiffness`；AI 工具 `struct.add_link` / `struct.update_link` 与之一致。`struct.update_link` 的 `clear` 枚举不再含 `stiffness` 或 `linkPropertyId`（唯一属性引用不能清除）。
- 线性 Link 的六个刚度分量只写在 `linkProperties` 的 `directions` 中（`effectiveStiffness`）；需要非线性、耦合、质量或局部轴时使用对应属性字段（[ADR-0100](0100-link-properties-local-axes-and-s2k-contract.md)）。
- **历史数据迁移仍保留**：v9→v10 迁移会把旧连接的六刚度转换为 `linear` 连接属性；迁移入口加载早期 v10 内联连接时也会做同样的转换（见 D2）。转换后的文档必须满足当前 v10 契约（`linkPropertyId` 引用存在）。这只是历史数据迁移，不构成当前 v10 的输入兼容。
- **v6 只读投影**：`toV6View` 等只读投影为了输出旧格式，仍可能写出旧的成员级 `stiffness`；它只是历史视图，不是当前 v10 输入，也不能回灌为 v10 的兼容写法。
- **S2K**：导入始终写 `linkPropertyId`；导出不再为“只有旧 `stiffness` 的连接”合成 `linear` 属性。`linkPropertyId` 缺失或不可导出的 Link 按现有错误 / 跳过语义处理，不内联导出（[ADR-0102](0102-s2k-link-roundtrip-and-acceptance.md)）。
- 本节替代原 D4 的全部兼容规则；原“并存时忽略 `stiffness` 并给 warning”的口径同时废止。

### D5 对 ADR-0021 / ADR-0056“无迁移”条款的修订

本 ADR 明确修订两处旧条款，但**只开 v9→v10 一个口子**：

- [ADR-0021](0021-sign-conventions.md) 的“不考虑向下兼容，既有旧模型不提供迁移”继续适用于：
  - v8 及更早文件——继续拒绝；
  - `bio/v1` 符号约定——继续拒绝；
  - v9→v10 是唯一白名单例外：只迁移上面 D2 列出的两类确定性字段改写，不改变、不重开 `bio/v1` 兼容分支，不迁移 v8 或更早。
- [ADR-0056](0056-struct-document-v7-joints-first.md) 的“不保留 v6 兼容层、打开时不做数据迁移”继续成立：v4/v5/v6 仍拒绝，v6 迁移层不恢复；v9→v10 是 v7 硬切之后新增的、独立的单向升级，不是恢复旧迁移链。
- 版本门仍是硬门：除 v9 / v10 外的版本不进入迁移；任何“以后再补 v8 迁移”的想法都不在本次范围内。
- ADR-0021 中的 `FORMAT_VERSION = 9` 由本 ADR 更新为 `10`；`CONVENTIONS = 'bio/v2'` 不变。

### D6 工字型不等翼缘的 v10 契约

- `IShapePart` 新增两个**必填**字段：
  - `bottomFlangeWidth`（下翼缘宽，对应 SAP `t2b`）；
  - `bottomFlangeThickness`（下翼缘厚，对应 SAP `tfb`）；
  - 现有 `flangeWidth` / `flangeThickness` 明确为**上翼缘**（对应 SAP `t2` / `tf`）。
- 采用“显式必填”而不是“缺省 = 上翼缘”：v10 必须能区分“明确等翼缘”与“字段丢失”。新建等翼缘截面时，UI / 构造辅助函数可以预填 `bottom = top`，但落盘仍是六个字段。
- 几何约束（校验器、截面库、UI、S2K、设计插件共用同一组）：
  - 六个尺寸均为有限正数；
  - `flangeWidth >= webThickness`、`bottomFlangeWidth >= webThickness`；
  - `height - flangeThickness - bottomFlangeThickness > 0`（腹板净高为正，上下翼缘不重叠）。
- 上下翼缘命名与截面局部轴方向一致；导出 / 镜像 / 旋转后不得把上下翼缘反置。

### D7 派生、纤维、变截面、S2K、UI/AI 与设计插件的影响

| 链路 | v10 行为 |
|---|---|
| 截面特性 | 形心按真实上下翼缘与腹板的面积一次矩计算，形心偏移进入 `centroidOffset`；`A/Iv/Iw/J`、剪切面积、宽高包络按真实六尺寸计算。上下相等时与 v9 逐位一致。 |
| 纤维截面 | 上下翼缘带分别使用各自宽度 / 厚度与形心；纤维离散结果与解析值对拍。 |
| 组合截面 / 偏移 | I part 的真实形心参与组合形心与偏置合成。 |
| `taper` | 上下翼缘宽厚都参与插值；形状不一致时的回退继续显式 warning。 |
| S2K 导入 | 读 `t2b/tfb`；两列都缺时按等翼缘兼容 + info warning；只缺一列 / 数值非法按畸形行告警；SD Section 单 I 形状读 `TopWidth/BotWidth/TopThick/BotThick` 保真。详见 [ADR-0102](0102-s2k-link-roundtrip-and-acceptance.md)。 |
| S2K 导出 | `t2/tf` 写 `flangeWidth/flangeThickness`，`t2b/tfb` 写真实下翼缘；不再用“下翼缘 = 上翼缘”临时修复。 |
| UI / AI | I 模板增加下翼缘宽 / 厚输入，默认跟随上翼缘，可取消联动；摘要、轮廓、属性、截面库、`struct.add_section` / `update_section` schema 与上下文说明同步。 |
| 设计插件 | 能按真实上下翼缘计算的项读取对应翼缘（截面分类、受压翼缘宽厚比、惯性矩、塑性模量等）；暂不支持的项返回明确 `skipped` / 不支持原因，**不得静默按上翼缘计算**。规范库 / 型钢库的等翼缘规格构造时补 `bottom = top`，不等翼缘规格直接写真实值。 |

### D8 Link 属性库与 v10 的合并

- 本轮 v10 同时纳入 Link 属性库与 Link 构件字段（`linkProperties`、`linkPropertyId`、`linkAxes`、`linkGround`、`beta` 等），其数据契约、局部轴、非线性与 S2K 映射分别由 [ADR-0100](0100-link-properties-local-axes-and-s2k-contract.md)、[ADR-0101](0101-nonlinear-link-and-nonlinear-time-history.md)、[ADR-0102](0102-s2k-link-roundtrip-and-acceptance.md) 决定。
- 因此 v10 版本号不是“只有下翼缘”的版本号；所有 v10 读写方必须同时接受上述 Link 字段，不能因为只实现了 I 截面就拒绝 Link 字段。
- `linkProperties` 是可选顶层字段；没有 Link 属性的文档仍可打开。字段缺省不代表“有默认 Link”，而是没有属性库条目。

---

## 被否方案

1. **保持 v9，仅追加下翼缘可选字段。** 旧 v9 程序会静默忽略新字段，把不等翼缘当等翼缘继续算；这正是本次要消灭的失败模式。版本号必须升。
2. **v10 中下翼缘缺省时默认等于上翼缘。** 无法区分“用户明确等翼缘”和“字段丢失 / 旧数据未迁移”；校验器会永远放行残缺文档。选择显式必填。
3. **为 v8 及更早版本也提供迁移链。** v8 之前字段语义发生过变化，补不出唯一无损解释；会重新打开 v6 / v7 迁移层，扩大回归面。只保留 v9→v10 白名单。
4. **各入口各自实现版本判断和字段改写。** demo、API、工作台、导入候选、桌面端容易漂移；一处漏迁移就会产生“能打开但少字段”的半套 v10。必须单点纯函数。
5. **迁移时顺手重算截面几何 / 四舍五入 / 重排 id。** 会破坏无损与可重复性，且让旧模型结果漂移；迁移只做字段改写。
6. **首次保存时用迁移结果覆盖原文件而不备份。** 迁移出错或用户尚未验证时失去唯一 v9 原件；必须保留 `project.v9.bak.json`。
7. **把 `flangeWidth/flangeThickness` 改名为 `topFlangeWidth/topFlangeThickness`。** 语义更对称，但会把机械改动扩散到所有现有调用点；本次保留旧名并在类型注释 / UI / 文档中明确其为上翼缘。
8. **设计插件继续默认按上翼缘计算并仅给 warning。** 不等翼缘的下翼缘可能控制受压 / 受拉验算，静默取上翼缘会给出偏危险的结论；必须按真实几何计算或显式 `skipped`。
9. **SD Section 继续取上下翼缘平均值。** 与“无损保真”目标矛盾；单 I 形状应直接生成不等翼缘 I part，多形状 / 旋转再走等效特性并显式 warning。

---

## 后果与风险

- **正向**：v10 能无损表达工字型不等翼缘；v9 存量项目自动升级且保留备份；Link 能力套件有正式文件版本承载，旧程序不会静默忽略。
- **代价 / 风险**：
  1. 格式化升级是单点风险：迁移函数、版本门、所有打开入口必须同批落地并有测试守卫；v9 中畸形 I 尺寸在迁移后才由校验器报出。
  2. `project.v9.bak.json` 增加每个项目的磁盘占用；只保留一份，不随每次保存更新。
  3. 设计插件 / 截面库 / AI schema 需要全面检查“默认按上翼缘”的旧假设，不能只改文档层。
  4. 成员级 `link.stiffness` 兼容输入已于 2027-01-02 移除；历史 v9 / 早期 v10 数据仍依赖迁移入口一次性转换，迁移失败会由当前 v10 校验器明确拒绝。
  5. 旧 v9 程序不能打开 v10 文件；不提供降级写回。
- **回滚**：v10 一旦写盘，v9 程序无法读取；回滚方式是把备份 `project.v9.bak.json` 恢复为 `project.json` 并回退到 v9 程序。不得把 v10 字段后移植到 v9 文件。
- **验收**：
  - v9 等翼缘 I 打开成功，迁移后 `bottom* = top*`；再次迁移不变；v9 文件不写盘、保存后写 v10；
  - v8 / 非数字版本继续拒绝；v9 程序打开 v10 文件明确拒绝；
  - 所有打开入口走同一迁移路径；
  - 对称 I 的 `A/Iv/Iw/J` 与 v9 逐位一致；三组不等翼缘样例与独立手算一致；
  - 非法输入（任一尺寸 ≤ 0、缺字段、腹板净高 ≤ 0、翼缘宽 < 腹板厚）在校验器报出；
  - S2K 六尺寸 round-trip、SD 单 I 保真与旧文件兼容见 ADR-0102。

---

## 关联

- 数据契约与字段：[`struct-persistence-schema.md`](../struct-persistence-schema.md)
- Link 属性库 / 局部轴 / S2K：[ADR-0100](0100-link-properties-local-axes-and-s2k-contract.md)、[ADR-0102](0102-s2k-link-roundtrip-and-acceptance.md)
- 非线性 Link 与时程：[ADR-0101](0101-nonlinear-link-and-nonlinear-time-history.md)
- 被修订的版本门 / 硬切条款：[ADR-0021](0021-sign-conventions.md)、[ADR-0056](0056-struct-document-v7-joints-first.md)
- v8 / v9 历史：[ADR-0059](0059-section-material-composition-v8.md)、[ADR-0060](0060-brep-kernel-openNURBS-storage.md)
- S2K 导入导出：[ADR-0053](0053-s2k-import.md)、[ADR-0055](0055-s2k-export.md)
