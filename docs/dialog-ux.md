# 对话框 UX 规范（P155）

> 工具链：`bio-ui` 的 `openDialog`（窗口壳）与 `confirmDialog` / `promptDialog` / `alertDialog`（消息框）。
> 验收：`docs/ui-mockups/real/p155-acceptance.mjs`（240/240），截图 `docs/ui-mockups/real/p155-*.png`。

## 尺寸档位（宽四档 + 高度自适应）

| 档位 | 宽度（px） | 用途 |
|---|---|---|
| `compact` | 400 | 消息框、单字段确认、提示 |
| `standard` | 520 | 小型参数表、重命名/克隆 |
| `wide` | 720 | 表单 + 列表、工况/荷载/生成（未给档位时的缺省） |
| `xwide` | 900 | 宽表格、导入/导出、截面定义 |

- **宽度**只有四档；调用方**不再手写散点宽度**。
- **高度 auto**：`min-height:160px`、`max-height:88vh`。短内容包住内容（不再出现
  半屏空白），长内容在 `body` 内滚动、footer 恒定可见（等价 sticky）。
- 只有"必须整窗定高"的特殊窗口才显式传 `height`；新对话框**不要**再按档位写死高度。
- **定义类两栏对话框**（左列表 + 右表单：材料 / 截面 / 荷载样式 / 工况 / 荷载组合 /
  时程函数 / 反应谱 / 质量源 / 连接属性）是定高例外：统一固定 `640px`
  （`DEFINITION_DIALOG_HEIGHT`）。超出时左列表与右表单各自在栏内滚动，
  整个 `body` 不滚动；视口更矮时仍由 `88vh` 上限夹取。
  高度由代码显式传入，**不从 layout store 恢复**：旧的 `720/740/760` 或
  `autoHeight:true` 高度记录一律忽略，记忆只用于恢复位置与宽度。视口变矮时
  窗口临时夹进视口，视口恢复后仍回到 `640px`（期望高度不会被临时夹取值覆盖）。
- 窄屏由 CSS `max-width: 92vw` / `max-height: 88vh` 再夹一次；footer 始终在视口内。
- 位置/尺寸按窗口 `id` 记忆（与布局 store 同一份），拖动/缩放后保持。**优先级**：
  用户手动拖过/显式设置过的尺寸 > 自动高度；记忆里 `autoHeight:true` 的条目只恢复
  位置与宽度，高度继续随内容自适应（否则一次拖动就会把窗口钉死）。固定高度窗口
  因视口变矮被临时夹小时，store 保存的仍是期望高度，视口恢复后回到该高度。

## 内边距

- `--bio-dialog-padding`（= 12px，即 `--bio-space-3`）是 `header` / `body` /
  `errorStrip` / `statusStrip` / `footer` 的**水平**内边距。
- `header` / `footer` 的上下留白用 `--bio-space-2`（8px）。
- 统一内边距的意义是**对齐线**：标题、正文、错误条、页脚按钮的左边缘落在同一条
  竖线上；对话框不得各自写 padding。

## 窗口结构

```
header（主标题 + 可选标题右侧状态标记 + 关闭）
errorStrip（role=alert，默认 hidden）
statusStrip（role=status，默认 hidden）
body（flex:1，可滚动；单内容块撑满）
footer（sticky，44px；取消在左、主操作在右）
```

- body 独立滚动（`padding` 与 header/footer 同一条对齐线），footer 不覆盖内容；
  `body > :only-child` 允许收缩，避免下拉把窗口顶宽。
- 错误条只放“为什么提交不了”的整体错误；字段错误就地显示，**同一错误不重复**。
- `setError(null)` 收起；`setBusy(true)` 禁用 ✕/Esc/遮罩关闭并说明原因。
- 标题栏只显示主标题，不渲染副标题；说明文案放进正文（例如表单上方的 hint）。
  旧插件传入的 `description` / `setDescription` 保留为兼容空操作，不占标题栏高度。

## 键盘 / 焦点

- `Esc` 关栈顶；tooltip（字段「?」说明）打开时 `Esc` 先收起 tooltip、再关窗口；
  `busy` 时拒绝并保持窗口。
- `initialFocus`：`first-field`（表单）、`primary`（确认）、`none`。
- 正文简单单列表单支持 Enter 提交；多行文本、按钮、链接、下拉里的 Enter 不拦。
- 关闭后焦点回到打开它的控件。
- `role=dialog`、`aria-modal`（模态）、`aria-labelledby`。

## 消息框（替代原生 alert/confirm/prompt）

- `confirmDialog` → `Promise<boolean>`；`tone:'danger'` 红色主操作；正文说对象与后果，`detail` 写可撤销性/下一步。
- `promptDialog` → `Promise<string|null>`；label 必填、校验失败就地报错且不关窗；说明与字段在**同一纵向流**（不是左右两栏）。
- `alertDialog` → `Promise<void>`；只放“必须读一眼才能继续”的错误/警告；成功回执用 toast。
- 三者都是 `modal:true`、固定 window id、关闭（✕/Esc/取消）按否/null 结算、关闭后焦点回原控件。
- **禁止**在业务代码里调用 `window.alert/confirm/prompt`（含 `globalThis` 兜底）。纯函数层需要注入 `confirm/prompt`；没有注入时明确报错，不静默落原生。

## 页脚与状态

- 一个 footer 最多一个 primary；取消是 secondary/ghost；危险操作用 danger 变体。
- 提交中：主按钮 disabled + `aria-busy=true`；不要用可点击的“加载中”。
- 长任务（求解日志）用模态，显示进度/日志/取消；禁止伪造百分比。
