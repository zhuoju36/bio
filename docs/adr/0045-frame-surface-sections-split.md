# ADR-0045 框架截面与面截面拆成两个集合——用途由存放位置表达

- 状态：**accepted（2026-11-27，P7.8 任务书；用户裁决：B 方案——物理拆成两类）**
- 关联：ADR-0032（面截面第一版：`SectionDef.kind` 可选、按引用推断——**本 ADR 取代它**）、
  ADR-0017 §六（定义引用 / 单一 `nextId`）、ADR-0019（材料 / 截面库导入即快照）、
  ADR-0028（构件按维度命名）、ADR-0037（DXF 导出图层）、ADR-0042（编组成员）
- 影响包：`bio-struct-analysis`（契约 / 迁移 / 校验）、`bio-struct-model`（store / 派生 /
  生成器）、`examples/bio-demo-web`（定义端点 / 深链 / CSV / DXF 导入 / 演示夹具）、
  `bio-plugin-struct-workbench`（对话框 / 模型树 / 属性 / 批量赋值 / i18n）、
  `bio-plugin-struct`（提取定义）、`bio-plugin-struct-tools`（文档摘要）、
  `bio-plugin-norm-cn`（验算取截面）
- 破坏性变更：`ProjectDocument.sections` 与 `SectionDef` 删除；格式版本 5 → 6。

## 背景

ADR-0032 把"面截面"实现成同一个 `SectionDef` 上的**可选** `kind`：

```jsonc
{ "id": 7, "name": "板 150", "shape": "rect", "params": { "thickness": 0.15 }, "kind": "surface" }
```

`kind` 省略时，用途继续按"谁引用它"推断。这让同一数组里同时装着两类口径完全不同的定义：

- 框架截面：必须能算出 `A/Iu/Iv/J`（形状尺寸或显式 `properties`）；
- 面截面：只需要 `params.thickness`，形状尺寸不参与计算、也不该出现。

两者混放带来一个**编辑期无法拦截**的错误：用户把一条被框架构件引用的截面改成面截面
（或反过来），文档仍然"形状合法"（`shape` 与 `params` 都还在），校验只能靠"谁引用它 +
显式 kind"推断，**直到求解**才在派生层失败；错误位置离编辑动作隔了半张模型的编辑历史。
ADR-0032 自己也把"独立 `AreaSectionDef`"列为被否方案，理由是"两类截面字段集相同"；
实践表明**字段集并不相同**——面截面根本没有形状/特性字段，框架截面没有厚度语义。

## 决策

### D1 文档层两个独立集合，删除 `sections`

```jsonc
{
  "formatVersion": 6,
  "frameSections": [
    { "id": 6, "name": "梁 300×600", "shape": "rect", "params": { "b": 0.3, "h": 0.6 } }
  ],
  "surfaceSections": [
    { "id": 7, "name": "板 150", "params": { "thickness": 0.15 } }
  ]
}
```

- `FrameSectionDef`（`id/name/shape/params/properties?/principalAngle?/outline?/parts?/origin?`）
  保留 ADR-0032 之前框架截面的全部字段；**没有** `thickness`、**没有** `kind`。
- `SurfaceSectionDef`（`id/name/params/origin?`）只有厚度口径；**没有** `shape`、
  `properties`、`principalAngle`、`outline`、`parts`。类型上就不给"填形状尺寸"留位置，
  因为派生不会读它们——静默忽略比报错更坏。
- 旧的单一类型 `SectionDef` 与导出 `SECTION_KINDS` / `isSectionKind` / `sectionKindOf` /
  `isSurfaceSection` 一并删除。工具函数改名/改签名（见 D3），调用方按语义迁移。

**否掉的方案**：保留 `sections` + 必填 `kind`。它只把"可选"变成"必填"，数组里仍然混着
两类口径；任何按索引/位置遍历的代码都还要先分派，编辑端点也仍可能写错类别。

### D2 共享 id 空间

- `nextId` 仍跨全部实体发号；**`sectionId` 在两类截面之间也唯一**。
- 为什么不让两类各自编号：引用字段只有一个数字（`member.sectionId` /
  `taper.stations[].sectionId`），同一个数字若在两类里各指向一条定义，校验器只看 id
  根本分不出用户想指哪一条；而"按构件 kind 去对应集合找"在数据结构本身损坏时
  会得到两个都命中的中间态。
- 删除截面不回退计数器，与其它实体一致；撤销"新建"例外（与既有撤销语义相同）。
- 校验器对**两组合并**查重：`section-duplicate` / `section-id-invalid` 横跨两数组。

### D3 引用解析按构件 kind

| 引用点 | 解析集合 | 悬空/跨类错误码 |
|---|---|---|
| `frame` 构件的 `sectionId` | `frameSections` | `frame-section-missing` |
| `surface` 构件的 `sectionId`（shell/plate/membrane/只导荷） | `surfaceSections` | `surface-section-missing` |
| `taper.stations[].sectionId`（只有变截面框架） | `frameSections` | `frame-section-missing` |
| `solid` 构件的 `sectionId` | 不引用 | 既有 `member-section-ignored`（warning） |

- 引用到**另一类**的 id 与"悬空"是同一个错误：错误文案点名"该 id 是面截面 / 框架截面"
  并给出改法。这正是拆分要暴露的错误——打开文档（编辑期）就报，而不是等求解。
- store 入口守卫与端点也按同一口径拒绝：`setSection` / 新增构件按 `kind` 选集合，
  把面截面 id 赋给框架构件在编辑事务里就失败（`section-not-found` / 可操作错误）。
- 契约工具函数：
  - `sectionCategoryOfMemberKind(kind)` → `'frame' | 'surface' | undefined`；
  - `sectionById(doc, category, id)` / `frameSectionById` / `surfaceSectionById`；
  - `isFrameSectionDefinition` / `isSurfaceSectionDefinition`（运行期窄化）。

**为什么不需要 `kind` 兼容字段**：拆分后用途只有"在哪一个数组里"一个来源，两个来源
必然漂移；文档还在早期、未上线，不做向后兼容（AGENTS §0.1）。

### D4 迁移 v5 → v6（`§4` 定义）

`migrate-document.ts` 新增一步，链在 v4→v5 之后（v4 文档走 `v4 → v5 → v6`）：

1. **来源判据**（按优先级）：
   - 显式 `kind: 'surface'` / `'frame'`；
   - 被框架构件或 taper 桩号引用的 → `frame`；
   - 只被面构件引用的 → `surface`（含只导荷面：它们通常没有厚度，但留在框架集合
     会让构件引用悬空）；
   - 谁都没引用：有合法 `params.thickness` 且缺形状必需尺寸 → `surface`；其余 → `frame`。
2. 拆成两个数组，**id 原样保留**、`nextId` 不动、构件与 taper 的 `sectionId` 不重写；
   写出时删除 `sections`。
3. `FrameSectionDef` 去掉 `kind` 键；`SurfaceSectionDef` 只保留 `{ id, name, params.thickness,
   origin? }`（形状/特性/主轴/轮廓/分区在面口径下不参与计算，迁移丢弃）。
4. 同一条截面**同时**被框架与面引用时（`sectionId` 只能属于一个集合），迁移留在
   `frameSections` 并报 `section-kind-mixed-use`（error）：面那一侧需要单建一条面截面。
5. 迁移 issue 汇总：v4 链式迁移产生两条 `document-migrated`（构件改名、截面拆分），
   合并成一条，两段说明都保留；不逐条刷屏。
6. v5 不再幂等：读 `4 | 5 | 6`、写 6；`migrateProjectDocument(document)` 对 v6 原样返回。

迁移不丢实体、不改 id；`inputHash` 是否变化取决于派生输入（纯拆分不改变已引用截面的
计算口径）。

### D5 面截面校验口径

- `SurfaceSectionDef.params` 唯一有语义的键是 `thickness`（`SHELL_THICKNESS_PARAM`）；
- 被**参与刚度**的面（`behavior != 'none'`）引用时必须给正厚度（`section-thickness-missing`
  / `section-thickness-invalid`）；只导荷面不派生单元，不要求厚度；
- 多余参数键（`b/h/shape` 残留）报 `section-params-unknown`（warning）并指路"新建框架截面"；
- 框架截面里出现 `thickness` 同样报 `section-params-unknown`（warning），提示改用面截面。

### D6 端点与界面

- 定义端点拆两个资源：`POST /api/struct/definitions/frame-section` /
  `/surface-section`。请求体同形（`action/id/section`），**类别由资源决定**，不再写 `kind`；
  更新只在对应集合里找 id（找不到 = `section-not-found`），编辑期不能跨类。
- 快照 `GET /api/struct/definitions` 返回 `frameSections` / `surfaceSections` 两个数组，
  使用计数也拆 `frameSections` / `surfaceSections`。
- UI：
  - 「定义」页两个入口：框架截面… / 面截面…；窗口内没有类别切换；
  - 模型树在材料之后列「框架截面」「面截面」两组，计数、引用数、引用列表与过滤选中
    各自独立；不改标题行布局与默认折叠逻辑；
  - 构件属性 / 底栏构件表的截面列按构件 kind 取标签（框架 `b×h`、面 `t=… mm`）；
  - 按组赋值：目标截面先按 id 在两集合里定位，再按构件 kind 过滤；混合编组里落在
    另一类上的成员逐个报告（`面构件不能引用框架截面…`），不写非法引用；
  - 面厚度就地编辑走 surface 资源；只发送 `name + params.thickness`。
- DXF 导出：`section` 图层模式沿用 `FRAME-<id>` / `SURFACE-<id>`（**不改名**：kind 已经
  在图层名里，且拆分前后都是按构件 kind 决定前缀）。
- CSV 模型表新增「截面类别」列（框架 / 面），截面名仍按引用解析。

### D7 生成器与库

- 规则框架生成器：柱 / 梁 → `frameSections`，楼板 → `surfaceSections`；按名字复用只查
  对应集合（同名但属于另一类的定义不复活）。
- 截面库导入只产出**框架截面**（库条目是形状 + 特性，`sectionFromLibrary` 不变）；
  面截面只能通过定义端点 / 生成器创建。

## 后果

- **正面**：编辑期不可能混用；校验/派生/端点/界面共用同一套"按 kind 选集合"口径；
  模型树能分别回答"框架截面被几根梁柱用、面截面被几块板用"。
- **代价**：`sectionId` 跨类唯一意味着"同一条截面两用"（历史墙/板与框架共用一条定义）
  在 v6 里不存在——要么拆成两条，要么保留框架那条、面构件新建一条面截面。迁移会报
  `section-kind-mixed-use` 点名。
- **明确不做**：不拆材料（材料仍然一条）；不引入截面族 / 参数化模板；不改 DXF 图层命名；
  不动模型树标题行 / 折叠逻辑（另一分支在同一区域工作）。

## 被否方案

1. **保留 `sections` + 必填 `kind`**：数组仍混两类口径，见 D1。
2. **`sections` + 两个子数组（`sections.frame/surface`）**：仍然是一个数组字段，
   校验与派生都要先解包；文档层没有"两类定义不同形状"的类型表达。
3. **按引用位置自动迁移成两条截面（复制 + 新 id）**：会改 `sectionId` 与 `nextId`，
   旧结果里的 `member:12` 语义被悄悄换掉；宁可报 error 让用户决定。
4. **两类截面各自编号**：见 D2，引用字段只有一个数字。

## 验证

- 迁移单测：v5 混合 `sections` → v6 两数组、id 与 `nextId` 不变、重复/悬空校验；
  v4 → v5 → v6 链式；纯拆分前后 IR 与 `inputHash` 对拍（`migrate-hash.test.ts`）。
- 全仓：`pnpm run build`、`pnpm test`（3281 / 289 / 566 / 1137 / 778，0 fail / 0 skip）；
  `pnpm run typecheck`；`pnpm run check:styles` 新增违规 0。
- 真机验收：`docs/ui-mockups/real/p128-acceptance.mjs`（旧 v5 夹具自动迁移、树两组计数、
  构件下拉按类过滤、跨类赋值 4xx、删除保护、DXF `FRAME-*` / `SURFACE-*` 图层）。
