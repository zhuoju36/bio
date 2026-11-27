# ADR-0032 面截面：`SectionDef.kind` 与"厚度在截面上、材料在构件上"

- 状态：**已被 [ADR-0045](0045-frame-surface-sections-split.md) 取代（2026-11-27，P7.8）**——
  面截面不再与框架截面共用 `SectionDef` + 可选 `kind`，而是独立集合 `surfaceSections`；
  本文其余内容保留为历史决策记录（厚度口径、材料在构件上仍成立）。
- 关联：ADR-0017（定义引用）、ADR-0019（材料 / 截面库，导入即快照）、
  ADR-0025（三角形壳）、ADR-0028（构件按维度命名）、ADR-0029（板 / 膜）、
  ADR-0030（实体单元）
- 交付包：`bio-struct-analysis`（契约 / 校验）、`bio-struct-model`（派生 / 生成器）、
  `examples/bio-demo-web`（定义编辑端点）、`bio-plugin-struct-workbench`（对话框 /
  模型树 / 构件表 / 属性面板）

## 背景

壳单元只用**厚度**：膜刚度 `E·t`、弯曲刚度 `E·t³/(12(1−ν²))`。它不用形状的
`b/h`，也不用 `A/Iu/Iv/J`。数据层早已按这个口径工作：

- `SectionDef.params` 里 `thickness`（米）是**附加在形状参数表之外的契约键**
  （`SHELL_THICKNESS_PARAM`）；
- 被面构件引用的截面**不要求形状尺寸**，一个只被面引用的截面可以只有
  `{ thickness }`（`validate-document.ts` 按"谁引用它"推断）；
- 参数化生成器会自动建面截面：`面 150`、`{ shape:'rect', params:{ thickness: 0.15 } }`，
  同厚复用、同名不同厚报错（`generate-frame.ts` 的 `planSlabSection`）。

缺口全在**手动入口与显示**：

1. 定义对话框只有框架形状清单，`thickness` 只是"保留不编辑"的附加键；
   对 `shape:'rect'` 只带 `thickness` 的截面，因为 `b/h` 必填而**无法保存**；
2. 服务端 `definitions.ts` 无条件遍历形状必填参数，面截面通过 API 也建不出来；
3. 属性面板没有厚度行；构件表 / 模型树对无 `b/h` 的截面回退到名字
   （`sectionLabel`），面截面显示成名字或"矩形"，看不出厚度；
4. 没有任何权威字段能回答"这个截面是面截面还是框架截面"——只靠引用推断，
   一个还没被引用的面截面无法与"缺尺寸的框架截面"区分。

## 决策

### D1 `SectionDef.kind?: 'frame' | 'surface'`，可选，`undefined` = 旧文档

- **显式标注优先于推断**：`kind: 'surface'` 的截面按面口径校验（只要求
  `params.thickness`，不要求形状尺寸）；`kind: 'frame'` 按框架口径
  （形状尺寸或 `properties`）；`undefined` **继续按引用推断**（既有行为逐位不变）。
- **只在显式给出时写文档**：序列化 / `inputHash` 不为这次改动产生任何差异。
  旧文档（没有 `kind`）保持逐位不变——新增可选字段不允许"打开再保存就多一个键"。
- **非法值报 error**（`section-kind-invalid`），不静默当成"未标注"：拼错的
  `Surface` 如果不报，用户会以为标注生效了。
- 面截面无论当前有没有被引用都要求厚度（`section-thickness-missing`）：
  刚建好、还没挂到构件上时就该看到"还差什么"，而不是等挂上去才炸。
- 框架构件引用 `kind:'surface'` → **error**（`section-kind-surface-used-by-frame`），
  点名截面与构件、给出两条改法。派生层同样 fail-closed（错误码同名）：即使该截面
  残留 `b/h`，也不按框架截面偷算——用户显式标了 surface，静默按形状算等于忽略这个标注。
- 面构件引用 `kind:'frame'`：有 `thickness` 允许（历史兼容，`thickness` 本来就是
  给面用的附加键）；没有 `thickness` 沿用原有的 `section-thickness-missing`。

### D2 不引入独立的 `AreaSectionDef`

面截面与框架截面共用 `SectionDef`，靠 `kind` 区分，而不是新建一类实体：

- 两者共享"定义引用"语义（`member.sectionId`）、库导入（ADR-0019 导入即快照）、
  重命名 / 引用计数 / 删除保护 / 撤销栈。拆成两张表会让这些机制各写两遍；
- 一个截面在过渡期**可能同时被面与框架引用**（历史文档），共用一条定义才能让
  校验器给出"同一截面两种用途各自可算/不可算"的精确诊断；
- 生成器的 `面 150` 与手建框架截面必须能按同一套"按名复用"逻辑处理。

独立 `AreaSectionDef` 只有在面截面需要**独立字段集**（厚度 + 材料分层 + 配筋层）
时才值得引入；那是 Post-P7 的板配筋/分层壳问题，届时再走 RFC，不在本期预支复杂度。

### D3 厚度在截面上，材料在构件上

- **厚度进截面**（`SectionDef.params.thickness`）：厚度是截面属性，同一厚度会被
  多块板/墙复用；放进构件会让"改一个厚度定义"变成逐构件编辑。
- **材料留在构件**（`DocumentMember.materialId`）：截面定义不绑定材料——同一个
  截面可以被钢 / 混凝土 / 组合材料的构件引用（ADR-0017 §六的既有决策）。
- 属性面板的就地编辑因此走 `POST /api/struct/definitions/section`（**改定义**，
  可撤销、发文档事件、与求解互斥），而不是构件编辑端点。UI 文案明确写"改厚度会
  让引用同一截面的面一起变"。

### D4 界面：显式类型 + 厚度显示

- 定义对话框顶部加"截面类型：框架截面 / 面截面"。面截面形态隐藏形状与形状参数，
  只显示**厚度**（mm 输入 → 文档存 m）与名称；名称默认 `面 <t mm>`（可改）。
  保存写 `{ kind:'surface', shape:'rect', params:{ thickness } }`；框架形态**不写**
  `kind`（旧文档逐位不变）。
- 编辑旧"只带 thickness 的截面"时自动进入面截面形态（可保存）——这是缺口 1 的修复。
- `sectionLabel`：面截面显示 `t=150 mm`；名字不是自动名（`面 150`）时显示
  `名称 · t=150 mm`；框架截面保持 `300×600`。模型树"截面"组、构件表截面列、
  属性面板三处共用这一份标签。
- 属性面板：面构件新增**厚度**行（首屏高频项）。引用面截面时可就地编辑
  （mm→m，走 definitions update）；引用框架截面时显示 `—` 并**说明**去定义对话框改；
  锁定态禁用并给出解锁路径（不静默灰掉）。

## 被否方案

| 方案 | 否决理由 |
|---|---|
| 面截面单独一类实体（`AreaSectionDef`） | 复制定义引用 / 库导入 / 撤销 / 删除保护的全部机制；历史"同截面两用"无法表达（见 D2） |
| 用 `shape: 'plate'` 之类的新形状表示面截面 | 形状注册表管"截面几何公式"，厚度不是形状；会污染 `SectionShapeSpec.params` 的单一来源，且框架截面也能带厚度 |
| 按 `params.thickness` 是否存在推断面截面（无 `kind`） | 框架截面可以带 `thickness`（给引用它的面用）；仅凭参数无法区分"面截面"与"框架截面 + 厚度"，而标注必须能表达"这是面截面" |
| 把厚度放到构件上（`DocumentMember.thickness`） | 同一层 18 块板会变成 18 份副本；改厚度无法一处生效，且违反"截面引用化"（ADR-0017 §六） |
| 面→框架自动转换 / 静默忽略形状尺寸 | 静默转换会让"这是面截面"的标注消失；形状尺寸给了也不参与计算时必须写清楚（本期口径：**不报错、不参与计算**，对话框隐藏它们） |

## 后果

- **旧文档零影响**：`kind` 可选且只在显式给出时写；旧文档的校验结论、序列化与
  `inputHash` 逐位不变。旧"只带 thickness 的截面"继续按面截面工作，并且现在可以
  在对话框里编辑（保存后补上显式 `kind:'surface'`）。
- **一处"标记升级"是有意的**：在属性面板/对话框里编辑旧面截面会显式写入
  `kind:'surface'`（否则服务端按"未提交 = 保留"拿不到 kind，会退回框架口径要求
  `b/h`）。这是"用户编辑了它"的可追溯变化，不是静默改写。
- **派生与校验同码**：`section-kind-surface-used-by-frame` 同时出现在文档校验
  （error，打开文档即报）与派生（fail-closed）里，消息可直接照做。
- **新术语**：面截面 / 厚度（不是"板厚""壳厚"——厚度属于面截面，与构件角色无关）。
  中英词条成对（`workbench.properties.thickness*`）。
- 生成器新建 `面 150` 写 `kind:'surface'`；复用条件允许 `kind:'surface'` 或
  "无 kind 但带合法 thickness"的旧截面，`kind:'frame'` 的同名截面显式失败。
- 存量生成结果（旧 `面 150` 无 `kind`）不需要迁移：按引用推断仍然成立；
  重新生成时按名复用，不会补写 `kind`（旧文档保持原样）。

## 关联

- `packages/bio-struct-analysis/src/document.ts`（`SECTION_KINDS` /
  `isSectionKind` / `sectionKindOf` / `isSurfaceSection` / `SHELL_THICKNESS_PARAM`）
- `packages/bio-struct-analysis/src/validate-document.ts`（`section-kind-*`）
- `packages/bio-struct-model/src/derive.ts`（`section-kind-surface-used-by-frame`）
- `packages/bio-struct-model/src/generate-frame.ts`（`planSlabSection`）
- `examples/bio-demo-web/src/definitions.ts`（`kind` 的创建 / 保留 / 互转校验）
- `packages/bio-plugin-struct-workbench/client/{definitions-model,definitions-dialog,labels,properties,tables,model-tree}.js`
- 验收：`docs/ui-mockups/real/p112-acceptance.mjs`（74 项检查，截图 p112-01…05）
