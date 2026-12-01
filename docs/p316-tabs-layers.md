# P316：标签页统一 + 图层行内编辑

基线：`main b86e0fc8`，分支 `feat-tabs-layers`。本文记录实现口径、验收与限制。

## 1. 标签页统一

### 1.1 单一组件

`packages/bio-ui/src/styles.ts` 只保留一份标签按钮度量：

| 指标 | 值 |
|---|---|
| 高度 | `28px` |
| 字号 | `var(--bio-font-md)`（12.5px） |
| 横向内边距 | `0 var(--bio-space-3)`（0 12px） |
| 圆角 | `0` |
| 下划线 | `2px solid transparent`；激活为 `var(--bio-accent)` |
| 激活文字色 | `var(--bio-accent-text-strong)` |
| 标签条间距 | `2px` |

- 按钮统一用 `.bio-tab`（不再有 `.bio-tab-base`）；
- 标签条统一用 `.bio-tab-bar`，各模块只保留自己的底色/边框/滚动/宽度约束；
- 深浅色只由 token 决定，没有第二套色值。

### 1.2 调用点

| 位置 | 类名 |
|---|---|
| 功能区 | `.bio-tab-bar.bio-shell-ribbon-tabs` + `.bio-tab.bio-shell-ribbon-tab` |
| 右栏槽位 | `.bio-tab-bar.bio-slot-tabs` + `.bio-tab` |
| 左栏活动栏 | `.bio-tab-bar.bio-left-activity` + `.bio-tab.bio-left-tab` |
| 底栏 dock | `.bio-tab-bar.bio-dock-tabs` + `.bio-tab.bio-dock-tab` |
| 三维项目浏览器 | `.bio-tab-bar.bio-browser-tabs` + `.bio-tab.bio-browser-tab` |
| 二维布局页签 | `.bio-tab-bar.bio-cad-space-strip` + `.bio-tab.bio-cad-space-tab` |
| 结构属性子页签 | `.bio-tab-bar.bio-properties-tabs` + `.bio-tab.bio-properties-tab` |
| 结构底栏结果表页签 | `.bio-tab-bar.bio-tables-tabbar` + `.bio-tab.bio-tables-tab` |
| 钢结构结果页签 | `.bio-tab-bar.bio-steel-tabs` + `.bio-tab.bio-steel-tab` |

`p312-acceptance.mjs` 的类名断言同步从 `.bio-tab-base` 改为 `.bio-tab`（这是 P316 有意收口的契约变化）。

## 2. 图层行内编辑

### 2.1 三维（`bio-plugin-cad3d`）

- 双击图层名 / 行内 ✎ → 输入框；`Enter` 或 `blur` 提交，`Esc` 取消；
- 空名、重名（不区分大小写）、超长/控制字符 → 行下原地提示，**不发写请求、不写文档**；
- 色块 → 行内色板（6 个 token 预设 + 自定义 `input[type=color]`），不是模态对话框；
- eye / 锁定 / ◎ 当前层按既有字段直接写 `updateLayer`；
- 编辑提交/外部 emit 不整体重绘；滚动位置、模型树收起状态、选择集在编辑前后保持；
- 删除图层仍走原有确认对话框。

### 2.2 二维（`bio-plugin-cad`）

- 双击图层名 → 行内输入；`Enter`/`blur` 提交、`Esc` 取消；
- 空名/重名/超长 → 原地提示，不调 `renameLayer`；
- 重命名同步图元归属、隐藏集合、当前层、显示色与 `drawing.layers`（对象数不变）；
- 色块 → 行内色板；颜色写视口的会话级 `layerColors`，只影响本会话绘制；
- eye / ◎ 当前层；点击图层名仍按 P314 契约切换当前层；
- 编辑期间外部 emit 不整体重绘；滚动位置与选择集保持。

## 3. 限制（如实报告）

1. **二维图层颜色不持久化**：`bio-draft` 的图纸契约只有 `layers: string[]`（DXF 后端不保留图层色），因此颜色是会话级显示覆盖，打开/保存/导出后不会写回文件。要持久化需先扩图纸契约与 DXF 往返，不在 P316 范围。
2. **二维没有锁定/打印字段**：`DraftEntity`/图层表没有 `locked`/`printable`，本次不伪造。三维有 `locked`，没有 `printable`。
3. **二维删除图层**：现有二维面板没有删除入口（不是 P316 新增）；三维删除仍保留确认对话框。
4. 二维「单击图层名 = 设为当前图层」保留（P314 验收契约）；重命名用双击。

## 4. 验收

- `node docs/ui-mockups/real/p316-acceptance.mjs`：**155/155 PASS**（日志 `p316-verify-log.txt`；截图 `/tmp/p316-*.png`）。
- 回归：
  - p235：73/73；
  - p302：64/64（断言同步到 P313 后的 11 页签 / 管理页四组，原脚本自 P313 起已过期）；
  - p312：68/68（类名断言更新为 `.bio-tab`）；
  - p313：71/71；
  - p314：143/143。
- `pnpm run build`、`pnpm run typecheck`、`pnpm run check:styles`：0。
