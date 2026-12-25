# 设计系统 P2c2：轴网生成 / 荷载组合 / 定义对话框迁移

> 分支 `feat-design-p2c2`，基线 `main@bcb1628`（P2c1：工况/荷载/时程函数/质量源
> 已迁到原语）。范围：**只改 workbench client 的 `generate-dialog.js`、
> `combination-dialog.js`、`definitions-dialog.js`，以及共享的
> `load-editor-dialog.js`（对话框工具箱 + 布局 CSS）与 `time-function-dialog.js`
> 的两行按钮标签调用**。不重写表格/虚拟化/数据流，不改平台对话框 API。

## 0. 结论

1. **三个剩余对话框迁完**：轴网生成、荷载组合、定义（材料 / 截面）的表单字段
   全部走 `Field`/`FormRow` + `TextInput`/`Select`/`Checkbox`/`Number`，按钮走
   `Button`/`IconButton`（含 `variant`/`size`），分组用 `Card`。旧 DOM 类名
   （`.gen-*` / `.combination-*` / `.defs-*`）、`data-param` 与事件名保持不变；
   测试与 p55/p78/p81/p97b/p108/p109 验收脚本按原选择器仍能定位。
2. **硬编码样式清零**：三个文件不再出现裸颜色与内联样式（SVG 预览改
   `currentColor`/类名 + token CSS）。样式基线 **861 → 686（−175）**，
   workbench **334 → 159（−175）**，三个目标文件 **72/18/85 → 0/0/0**；
   `check:styles` 新增 **0**，未新增 `!important`。
3. **共享骨架升级**：`createDialogFrame`（材料/截面/时程函数/质量源共用）的
   列表按钮与 footer 按钮改原语；时程函数 / 质量源只把两行 `textContent` 改成
   `setApplyLabel/setConfirmLabel`，p108 回归 **54 / 54** 通过。
4. **行为零回归**：字段校验、保存/取消、锁定态（服务端 `model-locked` 原样
   显示且不关窗）、被引用删除保护、形状切换/参数重建、轮廓与特性预览全部保留。
5. **真机验收**：新增 `docs/ui-mockups/real/p109-acceptance.mjs`，
   **67 / 67 PASS**，控制台 0 非预期 error，零 `/api/struct/generate` 写请求。

## 1. 迁移清单

| 文件 | 迁移前 | 迁移后 |
|---|---|---|
| `generate-dialog.js`（998 行） | 手写 `el()`/`numberInput()`/`select()`/`check()`；全部行内 `cssText`；SVG 裸色值；footer 原生按钮 | `FormRow`+`TextInput`(number)+`Select`+`Checkbox`+`Card`+`Button`；`gen-*` 类 + token CSS；SVG 用类名（`gen-svg-*`）；单位换算改走 `units.js` 的 `toSISurfaceLoad` |
| `combination-dialog.js`（583 行） | `fieldRow()`/`textInput()`/`select()`/`numberInput()`/`smallButton()`；18 条基线违规 | `FormRow`+`TextInput`+`Select`+`TextInput`(number)+`Button`+`IconButton`（删除分项，danger/sm）；`combination-*` 类 + token CSS |
| `definitions-dialog.js`（1622 行） | 左列表 + 右表单手写 DOM；85 条基线违规；`paintFieldErrors` 写行内红框 | `createDialogFrame` 改原语骨架；材料/截面字段走 `FormRow`+控件；`Card` 分组（物理属性 / 规范身份 / 参数 / 特性）；轮廓 SVG 类名 + token；红框走 `setInvalid`（`aria-invalid`+`is-invalid`） |
| `load-editor-dialog.js`（3104 行） | 对话框工具箱；`actionButton` 等 | 新增 `iconButton()`；新增 P2c2 布局 CSS（`.gen-*` / `.combination-*` / `.defs-*`，全部 `--bio-*` token）；`setSubmitEnabled` 改走句柄 `setDisabled` |
| `time-function-dialog.js` | `frame.applyButton.textContent = …` | `frame.setApplyLabel()/setConfirmLabel()`（原语按钮更新标签不能改元素文本节点） |

### 1.1 兼容性约定

- **类名不改**：`.gen-root/.gen-count/.gen-span-input/.gen-check-input/.gen-svg`、
  `.combination-name/.combination-kind/.combination-category/.combination-add/
  .combination-factor-case-N/.combination-factor-value-N/.combination-ok`、
  `.defs-root/.defs-name/.defs-E/.defs-nu/.defs-density/.defs-param[data-param]/
  .defs-shape/.defs-outline/.defs-preview-body/.defs-apply/.defs-confirm/
  .defs-delete/.defs-footer-error` 全部保留；类名落在**原生控件**上（locator
  `fill/selectOption/isDisabled` 与测试替身 `.value/.dispatch` 的语义不变）。
- **data-* 不改**：`data-param`、`data-action`、`data-role`（SVG）保持。
- **事件名不改**：`input` / `change` / `click`；原语路径由 `TextInput`/`Select`/
  `Checkbox`/`Button` 内部监听转发，旧宿主 fallback 仍是原生监听。
- **没有 `api.ui` 的旧宿主**：`createDialogKit` 退回同构原生控件（`bio-ui-*`
  类名 + token CSS），只失去原语的焦点/无障碍细节，行为一致。

## 2. 原语与 token 使用

| 位置 | 原语 / token |
|---|---|
| 生成：跨数/层数/跨度/层高/标高/恒载 | `FormRow` + 数字 `TextInput`；`--bio-control-*`/`--bio-font-*`/`--bio-space-*` |
| 生成：X/Y 跨与层高动态行 | 数字 `TextInput`（重建时保留 `gen-span-input`/`gen-height-input`） |
| 生成：生成内容 / 缺省定义 | `Card` 分组；`Checkbox`（四项开关）、`Select`（材料/截面） |
| 生成：预览 SVG | 类名 `gen-svg*`；颜色/描边/字号全部 CSS token，无 `fill="#…"` |
| 组合：叠加方式 / 规范类别 / 名称 | `FormRow` + `Select` + `TextInput` |
| 组合：分项行 | `Select`（工况）+ 数字 `TextInput`（系数）+ `IconButton`（删除，danger/sm） |
| 材料：名称/种类/物理属性 | `FormRow` + `TextInput`/`Select`；`Card` 分组 |
| 材料：规范身份 | `Select` 禁用（只读标注，不参与求解） |
| 截面：形状 / 参数 | `Select` + 按 `spec.params` 动态 `FormRow` + 数字 `TextInput` |
| 截面：轮廓/特性预览 | `Card` + SVG 类名（`defs-outline-*`）+ token |
| 三处 footer | `Button`（取消 secondary/sm、应用 secondary/sm、确定 primary/sm） |

## 3. 样式基线

| 范围 | 迁移前（main） | 迁移后 | 变化 |
|---|---|---|---|
| 全仓 | 861（color 526 / inline 319 / selector 14 / tag 2） | **686**（442 / 228 / 14 / 2） | **−175** |
| `bio-plugin-struct-workbench` | 334 | **159** | **−175** |
| `generate-dialog.js` | 72 | **0** | −72 |
| `combination-dialog.js` | 18 | **0** | −18 |
| `definitions-dialog.js` | 85 | **0** | −85 |
| `load-editor-dialog.js` | 40 | 40 | 0（新增 CSS 只用 token） |

`check:styles` 新增违规 **0**；`--self-test` 通过。本分支 **未新增
`!important`**（现有保留项：`bio-ui/src/dialog.ts` 的 footer 覆盖、
`load-editor-dialog.js` 的 `[hidden]` 规则）。

## 4. 测试

| 组 | 结果 |
|---|---|
| `pnpm test` 第 1 组（`packages/*/src/*.test.ts`，含 analysis/model） | **2939 / 2939** |
| 第 2 组（`packages/*/test/*.test.js`） | **289 / 289** |
| 第 3 组（workbench client） | **873 / 873**（864 + 9 新增 P2c2） |
| 第 4 组（demo） | **643 / 643** |
| `pnpm run typecheck` | 通过（25 个 tsconfig + 三个检查脚本） |
| `pnpm run check:styles` | 新增 0 |
| i18n 覆盖率 | **66.4%**（未新增中英混杂硬编码） |

新增 `client/test/primitives-p2c2.test.js`（9 条）钉住：
- 四个窗口确实创建 `Field/FormRow/TextInput/Select/Checkbox/Button/IconButton/Card`
  且正文无内联样式；
- 生成：字段渲染、跨度 0 → `aria-invalid` + 中文提示 + 生成禁用、生成/取消回调、
  锁定态 footer 错误且不关窗；
- 组合：分项行 + 系数、重名/悬空工况就地报错、保存写入、锁定态不关窗；
- 材料：GPa 单位、规范身份只读、E 空校验、保存/取消、被引用删除保护；
- 截面：参数行、轮廓 SVG 类名、缺参校验、保存、被引用删除保护。

既有 `definitions-dialog.test.js` 只改两处断言：红框从 `style.borderColor` 改为
`aria-invalid`；预览错误从 `style.display` 改为 `hidden`（迁移后不再写行内样式）。

## 5. 真机验收

脚本 [`ui-mockups/real/p109-acceptance.mjs`](../../ui-mockups/real/p109-acceptance.mjs)，
日志 [`p109-verify-log.txt`](../../ui-mockups/real/p109-verify-log.txt)：
**67 / 67 PASS**，控制台 **0 非预期 error**，全流程 **0** 次
`POST /api/struct/generate`（只读预演 `preview-generate` 正常发出）。

覆盖：

| # | 场景 | 关键断言 |
|---|---|---|
| 1 | 生成字段/单位 | 3 个 `.gen-count`、5 个跨度、3 个层高、`0.000` 标高、`C30`；单位 `m`/`kN/m²` |
| 2 | 生成联动 | 未勾“面”时恒载禁用，勾选后启用 |
| 3 | 生成校验 | 跨度 0 → `aria-invalid` + “X 向第 1 跨跨度必须为正（米）” + 生成禁用 |
| 4 | 生成取消 | 关闭窗口、零写请求 |
| 5 | 生成锁定 | footer 报“模型已锁定…解锁”、窗口不关、零写请求 |
| 6 | 组合字段 | 4 种叠加方式、5 种规范类别、分项工况 + 系数 1.2 |
| 7 | 组合保存 | 文档写入 `kind=envelope/category=fundamental/factors.P109 工况A=1.2` |
| 8 | 组合校验 | 名称与工况共用索引 → 重名“已被占用”、确定禁用 |
| 9 | 材料字段 | 列表、规范身份只读、`GPa`/`kg/m³` 单位、引用数 |
| 10 | 材料校验/保存 | E 空 → `aria-invalid` + 中文错误 + 禁用；新建 `P109-C40`（GPa→Pa） |
| 11 | 材料删除保护 | C30 被 4 根构件引用 → 拒绝删除、窗口不关 |
| 12 | 截面字段/预览 | 矩形 2 参数、`b/h=0.4`、轮廓 SVG、尺寸 `mm`、特性 `m²/m⁴` |
| 13 | 截面形状切换 | 矩形→H 型钢 6 参数→矩形 |
| 14 | 截面缺参 | 占位“参数不全，暂不预览”、参数错误、确定禁用 |
| 15 | 截面保存/删除保护 | 新建 `P109-截面` 写入；400×400 被引用拒绝删除 |
| 16 | 锁定只读态 | 材料保存被拒（model-locked）、窗口不关、错误可读 |

截图索引：

| 文件 | 内容 |
|---|---|
| `p109-01-generate.png` | 轴网生成：跨数/层高/生成内容 Card + 服务端预演统计 |
| `p109-02-combination.png` | 荷载组合：叠加方式/规范类别/分项行（含 IconButton 删除） |
| `p109-03-material.png` | 材料定义：列表 + 物理属性 Card + 规范身份只读 |
| `p109-04-section.png` | 截面定义：参数 Card + 轮廓/特性预览 Card |
| `p109-05-errors.png` | 截面缺参：占位 + 参数错误 + 确定禁用 |

> 运行端口：默认 5149（`BIO_P109_PORT` 可覆盖）。本次执行时 5149 被另一会话
> 的服务占用，验收用 `BIO_P109_PORT=5169` 跑通；日志里的 URL 因此是 5169。

## 6. 遗留 / 边界

- **生成对话框的“缺省定义” Card 在 560px 高度下需要滚动**：表单列 `overflow:auto`，
  摘要行固定在底部；没有压缩字段或改对话框尺寸（尺寸由平台/既有命令决定）。
- **材料定义 fixture 的 C30 没有 ν**（演示文档本身缺字段），界面上泊松比显示
  空值并给出校验错误；这不是迁移引入的，保存前仍需用户补值。
- **`load-editor-dialog.js` 仍有 40 条历史违规**（`setInvalid`/`fieldRow`/
  `button` 等旧工具，工况/荷载对话框还在用）。P2c2 只新增 token CSS，没有顺手
  改这些共享工具，避免把行为变更混进样式迁移；后续可在 P2c3 统一清掉。
- **组合删除分项没有二次确认**：与迁移前一致（行内 `×` 直接删），未新增交互。
- **旧宿主（无 `api.ui`）** 仍走原生控件 fallback；只验证了同构行为，没有为
  fallback 单独做真机验收（当前 demo 宿主始终注入 `api.ui`）。
