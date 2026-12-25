# P303：结构 AI 定义工具、大文档策略与右栏标签页

关联：[P273](p273-ai-context-auto-apply.md)（AI 自动应用/安全边界）、[P282](p282-surface-members.md)（面构件）、[P296](p296-steel-design.md)（钢结构设计）、[ADR-0016](../adr/0016-ai-tool-gateway.md)、[ADR-0044](../adr/0044-ai-tool-manual-on-demand.md)。

## 1. 两个用户报告的 bug

### 1.1 AI 加荷载样式后出现“当前结果不在 loadCases / loadCombinations”假警告

**来源**：视口 `packages/bio-plugin-struct/client/loads.js` 的 `expandCaseLoads()` 把
“当前选择名在文档里找不到”一律写成“当前结果…”。AI 只加了样式、文档还没有工况时，
视口上一份文档留下的 `caseName`（或尚未选择）会得到一条与事实无关的警告。

**修复**：

- 视口 store 增加 `reconcileCaseName()`：文档变化、清结果后，若当前工况/组合既不在
  新文档的 `loadCases` / `loadCombinations`、也不在结果 `cases` / 时程历史里，就把
  选择清成 `null`；有真实结果但名字对不上时保留，让视口如实报告。
- `expandCaseLoads()` 增加 `code`（`document-missing` / `no-selection` /
  `missing-selection`）并改写文案：名字恰好是荷载样式时明确说“是样式、还不是工况，
  请建工况”，不再冒充“当前结果缺引用”。
- 视口对“文档里一条工况/组合都没有且尚未求解”只给中性提示。
- AI 工具 `struct.add_load_pattern` 的输出追加明确下一步：
  “只加样式不会产生可求解的工况：需要参与计算请接着调用 `struct.add_load_case`”。
  本任务选择了**明确提示 + 两个专用工具**，没有新增“样式+工况”原子复合工具
  （见 §5 待决策）。

回归：`packages/bio-plugin-struct/client/loads.test.js`、
`packages/bio-plugin-struct/client/store-open.test.js`。

### 1.2 AI 新建材料/截面后，Ribbon「定义材料/截面」对话框列表不刷新

**来源**：材料/截面对话框只在打开时读一次 `source.definitions()`，不订阅文档事件；
树（`source.document()` + SSE）已经更新，对话框仍是打开那一刻的快照。

**修复**：定义对话框订阅 `struct/document-changed`：

- 无未保存草稿 → 完整 `reload()`，按 id 保持当前选择；
- 有未保存草稿 → 只刷新左侧列表（`reloadListOnly()`），不覆盖右侧正在输入的 E/ν/b/h；
- 关闭时解除订阅。树与对话框的数据都来自服务端同一份 `StructAnalysisService` 文档。

回归：`definitions-dialog.test.js`（材料/截面各一条）。

## 2. 荷载样式 / 工况 / 组合定义 UI

- `load-editor-dialog.js` 的 `openPatternDialog` 改成**左列表 + 右参数**：列表显示全部
  样式与荷载条数，右侧名称/种类/自重系数，支持新建、编辑、删除、行内校验；
  AI 外部写入时刷新列表且不覆盖草稿。
- `combination-dialog.js` 增加同样的左列表 + 新建/删除/编辑，保存/删除后刷新；
  仍保留 `kind`/`category` 两字段与既有校验（线性叠加引用非线性工况仍是 error）。
- `case-dialog.js` 补上「删除工况」按钮（此前只能从工况树右键删除），并订阅文档变更
  刷新左侧列表/样式下拉；删除被引用工况仍由服务端拒绝并保持窗口打开。
- 三个对话框统一 `bio-dialog-split` / `bio-dialog-list-pane` 骨架，不再弹独立小表单。

## 3. 右栏四标签页

- 演示宿主 `examples/bio-demo-web/public/app.js` 给 `createShell` 传
  `slotLayout: { right: 'tabs' }`；标签顺序按分组 order：属性 / 分析 / 结果 / 工作区。
- 面板切换仍遵守“卸载再挂载”的生命周期；为不丢状态：
  - 外壳记住每个 `slot:panel` 的槽位 `scrollTop`，切回时恢复；
  - 属性面板（`properties.js`）与工况树（`case-tree.js`）的 `createUi` 跨挂载复用
    （`panel.js` 的 `keepUi` + `attach`/`detach`），当前标签/展开集合不丢；
  - 选择本身来自 store，切标签不会丢。
- 窄屏：标签栏本来支持横向滚动，整列仍可用 F11 / 状态栏折叠。

> 说明：P308 起 `bio-plugin-steel-design` **不再注册右栏面板**（结果只在 Ribbon
> 打开的对话框里），struct profile 的右栏仍是属性/分析/结果/工作区四个基础标签。

## 4. AI 大文档策略

新增三个只读服务端工具：

| 工具 | 内容 |
|---|---|
| `struct.get_document_sample` | 计数、前 N（默认 10 / 上限 20）个构件/样式/工况/组合/材料/截面样本、字段特征、荷载规模 |
| `struct.get_document_stats` | 按类型分组、构件长度/包围盒、荷载 kind/方向/q 范围、工况/组合缺失引用、材料/截面重复名、issues 按 code 聚合的异常 |
| `struct.query_document` | 集合 + `where`（字段相等 / nameContains）+ `sortBy`/`order` + 分页；只回一页与总数 |

阈值（`get-document.ts` 的 `LARGE_DOCUMENT_LIMITS`）：**构件 > 500 或荷载条目 > 1000**
时 `struct.get_document` 直接拒绝，错误里指名 sample/stats/query。sample/stats/query
不拒绝大文档，它们只回样本/聚合/一页。

系统提示（`packages/bio-plugin-ai/client/prompts/struct-domain.js` §七.8）、
`docs/ai-rules/struct.md`、`docs/ai-tools/*.md` 与 `docs/ai-tools/index.md` 已同步；
`pnpm check:ai-tools` 通过（188 工具 / 14 主题）。

回归：`packages/bio-plugin-struct-tools/src/document-queries.test.ts`、`get-document.test.ts`。

## 5. 验收与回归

- `node docs/ui-mockups/real/p303-acceptance.mjs`：**50/50**（日志 `p303-verify-log.txt`）。
- 回归：p235 72/72、p273 90/90、p282 86/86、p296 111/111。
- `pnpm run build`、`pnpm run typecheck`、`pnpm run check:styles`、`pnpm run check:ai-tools`
  均 0 失败；`pnpm test` 1548 pass / 0 fail（10 skip）。

## 6. 未做 / 需决策

1. **“样式+工况”原子工具**：当前用“明确提示 + 两个工具”满足任务书的“原子创建**或**
   明确提示”。若要求一次调用同时建样式和工况（一步 undo），需要设计复合请求体与
   回滚语义，属于新工具契约，建议单独裁决。
2. **钢结构设计页签**：作为独立插件，它在右栏追加第五个标签。若要求严格四个标签，
   需要把插件面板并入「结果」分组的段内切换（栈式语义）或提供右侧段内下拉；这会
   改变插件注册契约，未在本任务内做。
3. **工况树内部展开状态**已跨标签保留；更细的滚动容器（非槽位 body）若将来需要，
   仍需各面板自己记忆。
