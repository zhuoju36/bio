# P7 面截面交付说明——手动定义 / 显示 / 就地改厚度

> **已被 P7.8 取代**：面截面不再是 `SectionDef.kind` 的可选标记，而是独立集合
> `surfaceSections`（[ADR-0045](../../adr/0045-frame-surface-sections-split.md)，
> [P7.8 交付说明](p7.8-section-split-delivery.md)）。本文保留为历史交付记录；
> 其中"厚度口径 / 材料在构件上 / 树表显示 t=… mm"仍然成立，"kind 可选 +
> 按引用推断"的设计已删除。

- 分支：`feat-surface-sections`（基于 `feat-p5.1-ui` 的 `e935e9a`；已合并 main `2cb0b0e`）
- ADR：[ADR-0032](../../adr/0032-surface-sections.md)
- 验收脚本：`docs/ui-mockups/real/p112-acceptance.mjs`（74 项检查，PASS）
- 验收截图：`docs/ui-mockups/real/p112-01…05*.png`
- 验收日志：`docs/ui-mockups/real/p112-verify-log.txt`

## 1. 缺口与修复对照

| 缺口 | 修复 | 位置 |
|---|---|---|
| 数据层支持面截面，但**没有权威字段**说明"这是面截面" | `SectionDef.kind?: 'frame' \| 'surface'`（`undefined` = 旧文档，按引用推断；只在显式给出时写文档） | `bio-struct-analysis/src/document.ts` |
| 校验只按"被谁引用"推断，框架引用面截面时只报"缺 b/h" | `section-kind-invalid`、`section-kind-surface-used-by-frame`；面截面无条件要求 `thickness` | `validate-document.ts` |
| 派生层没有兜底 | 框架引用 `kind:'surface'` 时 fail-closed（错误码与校验一致） | `bio-struct-model/src/derive.ts` |
| 生成器新建的 `面 150` 没有 `kind`，复用条件只看 thickness | 新建写 `kind:'surface'`；复用允许 `surface` 或无 kind 的旧截面，`frame` 同名显式失败 | `generate-frame.ts` |
| 服务端无条件遍历形状必填参数，`{thickness}` 面截面建不出来 | `kind:'surface'` 只校验厚度；update 保留未提交的 `kind`；kind 互转校验 | `examples/bio-demo-web/src/definitions.ts` |
| 定义对话框只能编框架截面；旧 thickness-only 截面无法保存 | 顶部"截面类型"；面截面形态只显示厚度（mm→m）与名称；旧厚度截面自动进入面截面形态 | `client/definitions-model.js`、`definitions-dialog.js` |
| 树 / 表 / 属性看不出厚度 | `sectionLabel` 统一 `t=150 mm` / `名称 · t=150 mm`；属性面板新增厚度行 + 就地编辑 | `client/labels.js`、`model-tree.js`、`tables.js`、`properties.js` |

## 2. 契约口径（实现事实）

### `kind`

- `frame`：形状尺寸（或 `properties`）自算 `A/Iu/Iv/J`。
- `surface`：只要求 `params.thickness > 0`；形状尺寸**不要求、不参与计算**
  （给了也不报错，对话框隐藏）。`shape` 仍必填（契约要求），对话框固定写 `rect`。
- 省略：旧文档，用途继续按引用推断——旧文档校验结论、序列化与 `inputHash` 逐位不变。
- 非法值：`section-kind-invalid`（error），不静默当成"未标注"。

### 校验码

| 码 | 级别 | 触发 |
|---|---|---|
| `section-kind-invalid` | error | `kind` 不是 `frame` / `surface` |
| `section-kind-surface-used-by-frame` | error | 框架构件引用 `kind:'surface'`（点名截面与构件） |
| `section-thickness-missing` | error | 面截面（显式 kind 或被结构面引用）缺 `params.thickness`；面引用无 thickness 的框架截面沿用此码 |
| `section-thickness-invalid` | error | `params.thickness ≤ 0` / 非有限 |
| `section-params-missing` | error | 框架截面缺形状必填参数（面截面不再触发） |

### 服务端

- `POST /api/struct/definitions/section`：`section.kind` 可选。
- create：不提交 `kind` → 文档里没有该键。
- update：**未提交 `kind` 保留原值**（与 `thickness` 保留同一语义）；提供时校验：
  面 → 框架需形状尺寸（`section-param-missing`，字段 `section.params.b|h`），
  框架 → 面需 `thickness`（`section-param-missing`，字段 `section.params.thickness`）。
- 错误码 / 字段定位沿用 `section-*` / `section.params.*`。
- 面截面在没有 `b/h` 时**不调** `compute()`：形状公式对面截面没有意义，缺 b/h 会直接抛错。

## 3. 界面

- **定义对话框**：`截面类型`（框架截面 / 面截面）。
  - 框架：既有形状 / 参数流程不变；保存不写 `kind`。
  - 面：隐藏形状与形状参数、隐藏轮廓预览；厚度（mm 输入，文档存 m）；
    名称默认 `面 <t mm>`（自动名随厚度同步，自定义名不动）；材料仍在构件上选。
  - 编辑旧"只带 thickness 的截面"：自动进入面截面形态，可保存（保存后补显式 `kind`）。
- **模型树「截面」组**：面截面行显示 `t=200 mm`（自定义名：`屋面 · t=200 mm`），
  与框架截面行同一套行样式 / 引用计数 / 点击过滤（`definitionFilter`）。
- **构件表**：面构件截面列显示 `t=… mm`（面构件引用框架截面时也显示其厚度，
  因为面只用厚度算刚度）。
- **属性面板**：面构件新增"厚度"行（首屏高频项）。引用的截面是面截面时可就地编辑
  （mm→m，走 definitions update）；引用框架截面时显示 `—` 并说明去定义对话框改；
  锁定态禁用并写明解锁路径（不静默灰掉）。
- i18n：新增 `workbench.properties.thickness*` 中英成对；术语"面截面 / 厚度"。
- 样式：`bio-ui` 原语 + `--bio-*` tokens；`check:styles` 新增 0。

## 4. 验证

| 命令 | 结果 |
|---|---|
测试在**合并 main（2cb0b0e：P5.1 UI / P6.1 DXF / P8 视图隐藏）之后**的结果上跑：

| 命令 | 结果 |
|---|---|
| `pnpm run build` | 通过 |
| `pnpm test` | src **3033**（合并基线 3022，本任务 +11）/ test **289** / workbench **932**（合并基线 907，本任务 +25）/ demo **668**（合并基线 661，本任务 +7）；全 **0 fail / 0 skipped** |
| `node --test packages/bio-plugin-struct/client/*.test.js` | **553**，0 失败（P8 视口用例，与本任务无交叉） |
| `pnpm run typecheck` | 通过（含 21 个 test tsconfig、joint-node 措辞、design-token 自检） |
| `pnpm run check:styles` | 新增违规 **0** |
| `node docs/ui-mockups/real/p112-acceptance.mjs` | **74/74 PASS** |

### 验收覆盖（p112，真机 Playwright + 真 femrs）

1. 定义对话框新建"面截面 200"：类型切换 / 隐藏形状 / 厚度 mm / 默认名 / 保存写
   `kind:'surface'`；模型树截面组显示 `t=200 mm`，点击可按定义过滤（过滤条显示
   `截面 t=200 mm（1 根）`）。
2. 轴网生成楼板：`面 150` 显式写 `kind:'surface'`（`params` 只有 `thickness`），
   树显示 `t=150 mm`。
3. 属性面板把面截面从 150 改为 250 mm：树 / 表 / 属性三处同步；
   文档 `params.thickness = 0.25`。
4. 真机求解（真 femrs）：4 m × 4 m 方板（2×2 壳单元，三铰角 + 集中力），
   δ150 = 0.011416 m、δ250 = 0.002481 m，
   **δ150/δ250 = 4.602110 ≈ (250/150)³ = 4.629630，偏差 0.594%**（容差 2%）。
   偏差来自 MITC4 的横向剪切刚度（∝ t，不随 t³ 缩放）与铰接约束项，是物理事实而非噪声。
5. 锁定态：求解成功后模型自动锁定（P104 既有行为），厚度输入禁用并写明解锁路径；
   绕过禁用点「应用」被拒且文档未被改写；解锁后恢复可编辑。

## 5. 已知边界 / 遗留风险

- **面截面形状参数**：给了也不参与计算；对话框隐藏它们，服务端接受（只校验正值），
  校验器只报"不参与计算"的既有 warning 口径（不额外加错）。
- **旧文档的"标记升级"**：在属性面板/对话框编辑旧 thickness-only 截面时，保存会补
  `kind:'surface'`——这是服务端"未提交 = 保留"拿不到 kind 时的必要写法；
  只读打开 / 校验 / 派生不会改写文档。
- **跨分支共享文件**（与 `feat-p5.1-ui` / p6-dxf 合并时注意）：
  - `packages/bio-struct-analysis/src/document.ts`（新增 `SECTION_KINDS` 等，插入在
    `SectionDef` 前）
  - `packages/bio-struct-analysis/src/validate-document.ts`（截面用途集合 + 截面循环）
  - `packages/bio-struct-model/src/{derive.ts,generate-frame.ts}`
  - `examples/bio-demo-web/src/definitions.ts`（`validateSectionParams` 签名 + 截面端点）
  - `packages/bio-plugin-struct-workbench/client/{definitions-model,definitions-dialog,labels,properties}.js`
  - `packages/bio-plugin-struct-workbench/client/messages.js`（新增词条）
- **不做**：面截面独立实体、分层壳 / 配筋层、板材料在截面上、面截面库条目
  （库目前只有框架截面；导入面截面不在本期）。

## 6. 测试清单

| 层 | 文件 | 覆盖 |
|---|---|---|
| 契约 / 校验 | `bio-struct-analysis/src/validate-document.test.ts` | surface 合法 / 缺厚度 / 非法 kind / 框架引用 surface / 面引用 frame（有、无 thickness）/ 旧文档逐位不变 |
| 派生 | `bio-struct-model/src/derive-sections.test.ts` | 框架引用 surface fail-closed（带 b/h 也不偷算）/ 面截面壳 props 只有厚度 |
| 生成器 | `bio-struct-model/src/generate-frame.test.ts` | 新建写 `kind:'surface'` / 旧 `面 150` 复用 / `kind:'frame'` 同名失败 |
| 服务端 | `examples/bio-demo-web/src/definitions.test.ts` | create 面截面 / 不写 kind / 缺厚度 / 非法 kind / update 保留 kind / kind 互转 / 保留参数 |
| 客户端数据层 | `client/test/surface-sections.test.js` | sectionLabel 三种形态 / 旧文档推断 / 框架带厚度 / 草稿推断 / 面校验 / 树行 / 构件表 / 属性行与编辑数据 / 锁定态 / 渲染（输入与原因） |
| 对话框 | `client/test/definitions-dialog.test.js` | 类型切换 / 默认名 / 厚度校验 / 旧 thickness-only 编辑保存 / 面→框架显式写 kind / 框架不写 kind |
