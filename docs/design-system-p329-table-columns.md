# 设计系统 P329：Table 可选列布局（列宽拖拽 / 列显隐 / 多级表头 / 持久化）

> 分支 `feat-p329`，基于 `main@9b9f335f`（P324 虚拟窗口之后）。
> 范围：只给 `Table` 增加**可选**列布局能力，并迁移底栏结果表与钢结构逐站表；
> 不改行数据语义、不改颜色/字号/间距 token 口径。

## 0. 结论

1. **列宽拖拽**：表头分隔线 pointer 拖拽，`minWidth`/`maxWidth` 夹取（缺省
   48–960），双击按**可见单元格内容**自适应；列宽只经 `<col>` 的 CSS 变量
   `--bio-table-col-width` 下发，**没有内联 `width`**（`check:styles` 新增 0）。
2. **列显隐**：表头列菜单（键盘可达）与 API `hiddenColumns` /
   `setHiddenColumns()`；至少保留一列；按 `tableId` 持久化到
   `bio-ui.table.<tableId>`，JSON 带 `version`（当前 `1`）。
3. **多级表头已完成**：`TableColumn.children`、分组列 `colspan`、浅层叶子
   `rowspan`；排序/虚拟窗口/焦点/选择只针对叶子列；隐藏分组 key 会展开成
   叶子列。多级表头**不做粘性**（rowspan 与 sticky 叠加会互相遮挡），单级
   表头仍是粘性表头。
4. **迁移**：底栏「结果表 / 校验问题 / 消息」三张表与钢结构「逐站结果表」
   启用 `resizableColumns` + `tableId`。底栏逐 tab 分别持久化
   （`workbench.tables.results` 等），钢结构为 `steel.station-results`。
5. **回归**：bio-ui 单测全绿（433 / 433，含新增 12 条列布局用例）；p329 真机 **75 / 75**；
   p235 / p302 / p324 回归结果见 §5；`build` / `typecheck` / `check:styles` 0。
6. **焦点修复**：滚动/选中触发的局部重绘会换掉聚焦行，现在先记行键、
   重画后还焦点（P329 真机用例覆盖「隐藏列后焦点仍在 r5000」）。

## 1. 为什么用"填充列"

`table-layout: fixed` + `width: 100%` 时，Chromium 会把"列宽之和小于容器"
的剩余宽度**按比例摊到所有列**。如果只给被拖的那一列写像素宽，其余列会被
一起拉宽甚至压成 0（百分比与 px 混排时尤其明显）。

所以列布局模式在最后多挂一个填充列（`<col>` + `aria-hidden` 的表头/单元格）：

- 它没有数据，只吸收剩余宽度；
- 其余列的显式像素宽因此**精确等于拖拽值**（真机断言 140 → 190 精确）；
- 列宽之和超出容器时，表格横向滚动，填充列被压到 0，其余列不被压扁；
- 表头/行的底部线延伸到容器右缘，不出现"表格缺一块"的观感。

填充列不参与排序、列菜单和读屏列数（`th`/`td` 都是 `aria-hidden`）。

## 2. API

```ts
const view = Table({
  columns: [
    {
      key: 'displacement',
      label: '位移',
      children: [
        { key: 'ux', label: 'Ux', value: (row) => row.ux, width: '120px' },
        { key: 'uy', label: 'Uy', value: (row) => row.uy, minWidth: 64 },
      { key: 'name', label: '名称', value: (row) => row.name, hideable: false },
      ],
    },
    { key: 'case', label: '工况', value: (row) => row.case },
  ],
  rows,
  rowKey: (row) => row.id,
  ariaLabel: '结果表',
  resizableColumns: true,     // 打开列宽拖拽 + colgroup + 列菜单
  columnMenu: true,           // 缺省跟随 resizableColumns
  tableId: 'workbench.tables.results', // 按 id 持久化
  defaultHiddenColumns: ['uy'],
  onHiddenColumnsChange: (keys) => {},
  onColumnWidthsChange: (widths) => {},
})
```

句柄新增：

| 成员 | 说明 |
|---|---|
| `hiddenColumns` | 当前隐藏的叶子列 key（列顺序） |
| `columnWidths` | 当前显式列宽（px） |
| `setHiddenColumns(keys)` | API 设置（至少保留一列） |
| `setColumnWidth(key, width \| null)` | 设置 px / 恢复 `column.width` |
| `resetColumnLayout()` | 清空列宽与隐藏（受控隐藏列不动） |

持久化 store 可注入（`storage`，`getItem/setItem` 同 `localStorage` 形状），
测试用 `createMemoryTableLayoutStore()`。坏 JSON / 版本不符整体忽略，回到
列定义默认值。

## 3. 拖拽与自适应细节

- **拖拽起点**：先把所有可见列冻结成当前渲染像素宽（先量完再写，避免
  逐列写 CSS 变量改变后续列的测量值），再按 `clientX` 增量改目标列。
- **夹取**：`minWidth`/`maxWidth`（缺省 48/960），`aria-valuemin/max/now`
  同步；分隔线 `role="separator"`，方向键 ±8（Shift ±32）、Home 恢复。
- **双击自适应**：把目标列宽临时设 0 强制重排，读表头/可见数据单元格的
  `scrollWidth`（= 内容宽），再夹进 min/max；虚拟窗口只量**可见行**，
  文档与这里都写明（不是"全表内容宽"）。
- **列菜单**：复用 `Menu`（↑/↓/Home/End/Enter/Esc/Tab 契约），项包括
  增加/减少/自适应/重置列宽与全部叶子列的显隐勾选；最后一个可见列以及
  `hideable: false` 的列的勾选项 `aria-disabled`，不能把表隐藏成 0 列。
- **溢出**：列宽之和 > 容器时表宽增长、滚动容器横向滚动；其余列保持
  显式像素宽（真机断言溢出后 `[220, 800, 220]` 无 0）。

## 4. 兼容性

| 能力 | 列布局打开后 |
|---|---|
| 虚拟窗口 | 行窗口算法不变；填充列/隐藏列只改列数，不物化行 |
| 排序 | 叶子列照常；隐藏列仍保留上次排序（没有按钮可取消） |
| 焦点 | 重绘前记 `focusedKey`，行焦点恢复；滚动引起的 tbody 重画也恢复 |
| 选择 | 行键与原始下标语义不变；多选表头复选框跨全部表头行（`rowspan`） |
| 惰性行源 | 列宽/显隐不触发行对象物化 |

## 5. 测试与验收

- `node --test packages/bio-ui/src/*.test.ts`：**433 / 433 全部通过**；新增
  `table-columns.test.ts` 12 条（拖拽/夹取/双击/菜单键盘/隐藏至少一列/
  受控/持久化 schema/坏值/多级表头/虚拟窗口+焦点）。
- p329 真机（`node docs/ui-mockups/real/p329-acceptance.mjs`）**75 / 75**，
  日志 `docs/ui-mockups/real/p329-verify-log.txt`。覆盖：
  - 底栏结果表：6 列 + 填充列、单级表头 sticky、拖拽精确 50px、schema v1、菜单隐藏/显示、
    刷新后列宽/显隐保持、双击自适应后内容不裁切、键盘菜单 +16px 与焦点归还、
    操作后仍是虚拟窗口（3 行窗口）；
  - harness：10k 行虚拟表、无内联 width、溢出无塌列、min/max 夹取、
    双击贴合、API 至少一列、隐藏后焦点仍在 r5000、按 tableId 重建恢复、
    多级表头 colspan/rowspan、叶子列排序/aria-sort、隐藏叶子列 colspan
    回到 1、隐藏分组 key 展开、0 pageerror。
- 回归：p235（底部 dock）、p302（三维 UI 打磨）、p324（虚拟窗口/迁移）见
  交付说明；本文件只记录结论与差异。
- `pnpm run build` / `pnpm run typecheck` / `pnpm run check:styles`：退出码 0，
  样式治理新增违规 0。

## 6. 未做 / 风险（如实）

1. **钢结构逐站表的真机验证被样例阻塞**：portal-frame 的截面是 `rect`
   （实心矩形），钢结构设计首版只接受 H/箱形/圆管，`/api/steel/run` 返回
   400「全部构件被跳过」，结果表没有数据可测。迁移代码已就位（列宽/菜单/
   tableId），但没有伪造一个 H 型钢模型去"过"这条真机断言；底栏结果表
   已完整覆盖真机迁移路径。
2. **多级表头不粘性**：rowspan + sticky 会互相遮挡，单级表头保持粘性。
   如果必须多级粘性，需要改成 thead 级 sticky（浏览器支持差异更大）。
3. **自适应只量可见行**：10 万行虚拟表逐行量宽不可接受；窗口外的更长
   文本可能让双击结果仍略窄（再用列菜单调宽或再次双击）。
4. **列宽没有受控 prop**：只提供 `defaultColumnWidths` / `onColumnWidthsChange`
   与句柄 API；`hiddenColumns` 是受控的（父级写回），列宽走组件内部状态 +
   `tableId` 持久化。若父级需要完全受控列宽，可后续补 `columnWidths` prop
   （`TableUpdate.columnWidths` 已能覆盖当前值）。
5. **表头菜单按钮进入 Tab 序列**：每列一个按钮，列很多时 Tab 次数增加；
   这是"键盘可达"的代价，未做 roving tabindex。
