# 设计系统 P1a：`bio-ui` 组件原语 + UI-kit 预览页

> 分支 `feat-design-p1a`，基线 `main@8c8cb11`。
> 范围：**只做原语与预览页**（`packages/bio-ui` + demo 静态页）。不做 P1b 的
> 设置页/属性面板/底栏迁移，不改业务插件，不引入 React/Vue/Tailwind，不新增
> CSS 文件或依赖。
>
> P1a 的输入是 [`design-system-p0.md`](design-system-p0.md) §7 的原语清单；
> 本文是该清单里"P1 第一步"的落地记录。

## 0. 结论

P1a 交付四件事：

1. **13 个纯 DOM 原语**（`packages/bio-ui/src/primitives.ts`）：
   `Button` / `IconButton` / `Field` / `TextInput` / `Select` / `Checkbox` /
   `Switch` / `Card` / `Section` / `StatusChip` / `FormRow` / `Toolbar` / `Spacer`。
   统一句柄 `{ element, update(patch), destroy() }`，`doc` 可注入。
2. **一份 token 样式**（`primitives-styles.ts`，`PRIMITIVES_STYLES`）：
   颜色/间距/字号/控件高/圆角/动效全部 `var(--bio-*)`；类名只用 `bio-ui-*`。
   不新增 `.css` 文件，不污染既有 `bio-*`。
3. **UI-kit 预览页**（`examples/bio-demo-web/public/ui-kit.html` + `ui-kit.js`）：
   通过 `/vendor/bio-ui/index.js` 使用构建产物；所有原语的变体/状态都摆出来，
   可点击/输入/切换；4 张 1440×900 截图与真机验收脚本。
4. **测试与门禁**：27 条原语单测 + 46 项真机断言；`tsc -b`、`pnpm test`、
   `pnpm run typecheck` 通过；`pnpm run check:styles` 基线外 **0 新增**。

## 1. 原语 API

### 1.1 共同契约

```ts
const handle = Button({ label: '保存', variant: 'primary', onClick: save })
parent.append(handle.element)
handle.update({ loading: true, disabled: true })
handle.destroy()
```

| 项 | 语义 |
|---|---|
| `element` | 可插入任意容器的根节点；除组合容器外就是原生控件（`button`/`select`/`input`） |
| `update(patch)` | **部分更新**：只改传入字段，不重建根节点；`element` 引用稳定 |
| `destroy()` | 移除 DOM、解绑本原语监听、释放样式引用；幂等（重复调用安全） |
| `options.doc` | 第二个参数；Node 测试传替身文档，浏览器缺省用全局 `document` |
| `className` | 可选附加类；只允许调用方命名空间，`bio-ui-*` token 会被忽略（结构类不能被它删掉）；`update` 只换自己上次贡献的 token |

`update` 中显式传 `undefined` = "不改"；需要清空的可选文案/图标/回调传 `null`
（各 `*Update` 类型里声明为 `string | null | undefined`）。这是
`exactOptionalPropertyTypes` 下对"部分更新"最诚实的表达，也避免调用方为了
清空字段而重建组件。

### 1.2 清单与签名

```ts
// 文本按钮：variant 缺省 secondary，size 缺省 md
Button(props: ButtonProps, options?: PrimitiveOptions): ButtonHandle
// 纯图标按钮：ariaLabel 必填；variant 缺省 ghost
IconButton(props: IconButtonProps, options?: PrimitiveOptions): IconButtonHandle

// 纵向字段容器：label 置顶，hint/error 在下，负责 label for 与 aria-describedby
Field(props: FieldProps, options?: PrimitiveOptions): FieldHandle
// 文本/密码/数字输入；根节点是 .bio-ui-input 容器，input 是内部 <input>
TextInput(props: TextInputProps, options?: PrimitiveOptions): TextInputHandle
// 原生 <select>，options: { value, label, disabled? }[]
Select(props: SelectProps, options?: PrimitiveOptions): SelectHandle
// 自定义 16×16 复选框，label 包住 input
Checkbox(props: CheckboxProps, options?: PrimitiveOptions): CheckboxHandle
// role="switch" + aria-checked；点击自行翻转后回调
Switch(props: SwitchProps, options?: PrimitiveOptions): SwitchHandle

// 卡片：title/description/actions 可缺省，body 由调用方填
Card(props: CardProps, options?: PrimitiveOptions): CardHandle
// 分区：标题 + 描述 + 内容
Section(props: SectionProps, options?: PrimitiveOptions): SectionHandle
// 状态 chip：tone = ok | warn | error | info | muted
StatusChip(props: StatusChipProps, options?: PrimitiveOptions): StatusChipHandle
// 行式表单项：label+hint 在左、控件右对齐（设置页）
FormRow(props: FormRowProps, options?: PrimitiveOptions): FormRowHandle
// 横向命令区 + 弹性占位
Toolbar(props: ToolbarProps, options?: PrimitiveOptions): ToolbarHandle
Spacer(props?: SpacerProps, options?: PrimitiveOptions): SpacerHandle
```

主要属性（完整类型见 `primitives.ts` 的 `*Props`）：

| 原语 | 关键属性 | 事件 |
|---|---|---|
| `Button` / `IconButton` | `label` / `icon` + `ariaLabel`、`variant`、`size`、`disabled`、`loading`、`type`、`title` | `onClick` |
| `Field` | `label`、`hint`、`error`、`required`、`htmlFor`、`control`/`children` | — |
| `TextInput` | `type`（text/password/number）、`value`、`placeholder`、`invalid`、`disabled`、`readOnly`、`reveal`、`autocomplete`、`ariaLabel` | `onInput(value)`、`onChange(value)` |
| `Select` | `options`、`value`、`placeholder`、`disabled`、`invalid` | `onChange(value)` |
| `Checkbox` | `checked`、`label`、`disabled` | `onChange(checked)` |
| `Switch` | `checked`、`label`、`disabled`、`ariaLabel` | `onChange(checked)` |
| `Card` | `title`、`description`、`actions`、`children`、`padding: none\|sm\|md` | — |
| `Section` | `title`、`description`、`children` | — |
| `StatusChip` | `text`、`tone`、`icon`、`title` | — |
| `FormRow` | `label`、`hint`、`htmlFor`、`control`/`children`、`required`、`disabled` | — |
| `Toolbar` | `ariaLabel`、`align: start\|end`、`children` | — |

### 1.3 更新语义（P1b 依赖的稳定点）

- **节点身份稳定**：`Button.update({label})` 只改文字节点的 `textContent`；
  `TextInput.update(...)` 不换内部 `<input>`；测试用引用/节点身份断言锁住这一点。
- **Options 重建条件**：只有 `Select.update({ options })` 传入**新数组引用**才重建
  `<option>`；只改 `value` 不重建（测试锁住）。
- **回调可替换/清空**：`update({ onClick })` 换回调（Button 始终只有一个 click
  监听），`onClick: null` 清空；TextInput/Select/Checkbox/Switch 同理。
- **loading = disabled + `aria-busy="true"`**：加载中的按钮不可点；回调层面也
  再挡一次（替身/程序 `dispatch('click')` 绕过原生 disabled 时同样不触发）。
- **Switch 自翻转**：点击先更新 `aria-checked` 再 `onChange(next)`，所以它能
  单独使用；受控父组件回写同值 `checked` 是幂等的。
- **destroy 清理**：解绑 element 上的监听、移除 DOM、释放 `injectStylesOnce`
  引用；同文档多个原语共用一份 `<style id="bio-ui.primitives">`。

### 1.4 无障碍

| 项 | 实现 |
|---|---|
| Field 关联 | `label[for]` 指向控件（`htmlFor` > 控件自带 id > 自动生成）；控件是 `TextInput` / `Checkbox` 这类组合容器时，自动向下找内部原生 `<input>`/`<select>`，hint/error 也写到它上面 |
| 换控件 | 旧控件的 `aria-describedby` 会被清掉，不留悬挂引用（测试锁住） |
| 图标按钮 | `ariaLabel` 必填且非空白，空字符串抛 `TypeError`；图标 `aria-hidden` |
| 按钮加载 | `aria-busy="true"` + 原生 `disabled`；spinner `aria-hidden` |
| 输入校验 | `aria-invalid="true"`（`invalid` 时设置，恢复时移除） |
| Checkbox | `<label>` 包裹 input，点文字即可切换；16×16 自定义外观用 `appearance: none` |
| Switch | 原生 `<button role="switch">`，`aria-checked` 由状态同步；Space/Enter 原生可用 |
| 焦点 | 所有可聚焦控件 `:focus-visible { box-shadow: 0 0 0 2px var(--bio-focus-ring*) }` |

## 2. Token 使用

**颜色只出现在 `var(--bio-*)` 里**：`primitives-styles.ts` 不含任何 hex/rgb/hsl
（`check:styles` 的 color 规则实际扫描过）。主要映射：

| 用途 | token |
|---|---|
| 面板/卡片/控件底 | `--bio-panel`、`--bio-card`、`--bio-control-bg`、`--bio-field` |
| 描边/悬停描边 | `--bio-line`、`--bio-line-hover`、`--bio-accent-border` |
| 文字 | `--bio-text`、`--bio-muted`、`--bio-text-dim`、`--bio-error-text` |
| 语义色 | `--bio-accent`、`--bio-accent-dim`、`--bio-ok`、`--bio-warn`、`--bio-error` |
| 焦点环 | `--bio-focus-ring`、`--bio-focus-ring-soft` |
| 间距 | `--bio-space-1..5`（控件内外边距、gap） |
| 字号 | `--bio-font-xs/sm/md/lg` |
| 控件高 | `--bio-control-sm/md/lg`（按钮尺寸、输入/下拉高度） |
| 圆角 | `--bio-radius-sm/md/lg` |
| 动效 | `--bio-dur-fast`（hover/勾选/开关的 transition） |

`PRIMITIVES_STYLES` 由 `injectStylesOnce('bio-ui.primitives', …)` 注入；UI-kit
页面另外用 `tokensCss()` 把 token 声明注入 `.bio-root`，**页面不抄色值**。

## 3. UI-kit 预览页

- 文件：[`ui-kit.html`](../../examples/bio-demo-web/public/ui-kit.html) +
  [`ui-kit.js`](../../examples/bio-demo-web/public/ui-kit.js)；
- 地址：产品演示服务下 `/ui-kit.html`（默认端口 5199），不依赖 profile/API；
- 导入：`/vendor/bio-ui/index.js`（服务端下发 `packages/bio-ui/dist`），
  importmap 映射 `@building-in-one/bio-core` / `@building-in-one/bio-i18n`；
- 区块：按钮 → 字段与输入 → 卡片/状态/命令区 → 深色组合示例 → 事件日志；
- 覆盖状态：normal / hover / focus / disabled / loading / error / invalid /
  selected（checkbox 勾选、switch 开、select 有值、chip 5 tone）；
- 交互证据：每次真实交互写一行事件日志，页面暴露只读
  `window.__BIO_UI_KIT__`（`logCount()`、`tokenVariables()`）给验收脚本。

截图（1440×900，`docs/ui-mockups/real/`）：

| 文件 | 内容 |
|---|---|
| `p97-01-ui-kit-buttons.png` | 4 变体/3 尺寸/disabled/loading/icon + 键盘焦点环 + hover |
| `p97-02-ui-kit-fields.png` | Field hint/error/required、TextInput/密码 reveal、invalid、Select、Checkbox、Switch、disabled |
| `p97-03-ui-kit-cards-chips.png` | Card actions/body、Section+FormRow、5 种 StatusChip、Toolbar+Spacer |
| `p97-04-ui-kit-dark.png` | 通栏深色组合示例（Card/FormRow/Field/StatusChip/Toolbar）+ 事件日志 |

真机验收：[`p97-acceptance.mjs`](../../ui-mockups/real/p97-acceptance.mjs)
（自起最小静态服务，端口 5197，**46 / 46 通过**，控制台 0 error、0 个 4xx/5xx，
证据 [`p97-verify-log.txt`](../../ui-mockups/real/p97-verify-log.txt)）。断言包括：
token 实际值、disabled/loading 不回调、loading 结束后恢复、password reveal、
校验态切换、Select/Checkbox/Switch、Card/Toolbar/组合示例、Tab 焦点与焦点环。

复跑：

```bash
node docs/ui-mockups/real/p97-acceptance.mjs      # 自起静态服务（5197）
pnpm --filter @building-in-one/bio-example-demo-web start # 或产品演示服务（5199）
```

产品演示服务下也已实测（`PORT=5198 BIO_DATA_DIR=/tmp/... node server.ts`）：
`/ui-kit.html` 200、`/ui-kit.js` 200、`/vendor/bio-ui/index.js` 200；页面 5 个区块、
29 个按钮、9 个输入控件、10 个 chip，token 为 `#10151c / #4cc2ff / 30px`，
console 0 error。

## 4. 测试与门禁

### 4.1 单测

`packages/bio-ui/src/primitives.test.ts`（27 条）覆盖决策点：

- Button：点击回调、disabled/loading 不触发、`aria-busy`、变体/尺寸切换、
  `update` 节点身份、destroy 解绑、原生 button 不重复绑定 keydown；
- IconButton：`ariaLabel`/`icon` 必填抛错、aria-label 同步；
- Field：`label[for]`、hint/error 的 `aria-describedby`、换控件清旧引用、
  自动生成 id、required 星号显隐；
- TextInput：input/change 值、password reveal、invalid/disabled、不重建 input、
  destroy 解绑；
- Select：options/placeholder/disabled option、change、value-only 不重建；
- Checkbox / Switch：勾选与翻转、disabled、role/aria；
- Card / Section / StatusChip / FormRow / Toolbar / Spacer：结构类名、tone 切换、
  关联与描述、align/children 替换；
- 组合控件（TextInput 作为 Field control）的 label/描述落到内部 input；
- `className` 只加调用方类名，不能注入/删除 `bio-ui-*` 结构类；
- 样式：同文档只注入一个 `bio-ui.primitives`；无 DOM 时抛可操作错误。

### 4.2 命令与结果

见文末"验证记录"（本次提交前实际跑过）。

## 5. 遗留与 P1b 迁移建议

**未做（P1a 可选清单）**：

- `Tabs`：需要键盘左右键 roving tabindex 与面板关联，比按钮/字段复杂；
  当前外壳标签 `.bio-tab` 仍在用，等 P1b 迁移标签栏时一起做更划算。
- `Badge`：与 `StatusChip` 视觉高度重叠，先观察设置页/表格里是否真的需要
  第二个组件，避免造两个语义相同的 chip。
- `EmptyState`：空态文案与插图属于内容层决定，P1b 做属性/结果面板空态时
  再补，避免现在猜 API。

**P1b 建议顺序**（与 P0 §7 一致，按复用面从大到小）：

1. **设置页行**：`bio-settings-row` → `FormRow`，`bio-config-field` → `Field`，
   复选框/开关换 `Checkbox`/`Switch`；这一块最独立、回归成本最低。
2. **config-form.ts**：`renderConfigForm` 的 label/hint/error 与 secret toggle
   直接用 `Field` + `TextInput(reveal)`；保留 schema 派生逻辑不动。
3. **对话框**：footer 按钮换 `Button`/`IconButton`；`DIALOG_STYLES` 本轮
   **刻意没动**（机制层窗口几何与 P1a 无关），P1b 只替换按钮/表单部分，
   不要把对话框壳也重写。
4. **workbench 面板**：README 里记录的 737 条历史违规大部分在这里；
   先收行样式，再逐面板替换，不要一次性大改。
5. **状态 chip**：求解状态/配置状态换成 `StatusChip` 时保留现有文案来源
   （`t()`），只换渲染。

**API 稳定性承诺**：P1b 直接复用本文 §1 的签名与 §1.3 的更新语义；若必须
改字段，先在此文档记录原因，并同步更新 27 条单测，避免"迁移时才发现 API 不够"。

## 6. 文件清单

| 文件 | 说明 |
|---|---|
| `packages/bio-ui/src/primitives.ts` | 13 个原语 + 类型 |
| `packages/bio-ui/src/primitives-styles.ts` | `PRIMITIVES_STYLES`（只有 token） |
| `packages/bio-ui/src/primitives.test.ts` | 27 条单测（含 DOM 替身） |
| `packages/bio-ui/src/index.ts` | 导出原语/样式/类型 |
| `examples/bio-demo-web/public/ui-kit.html` | 预览页壳与页面布局 CSS（只用 token） |
| `examples/bio-demo-web/public/ui-kit.js` | 预览页装配与交互日志 |
| `docs/ui-mockups/real/p97-acceptance.mjs` | 真机验收（46 项） |
| `docs/ui-mockups/real/p97-*.png` | 4 张 1440×900 截图 |
| `docs/ui-mockups/real/p97-verify-log.txt` | 验收输出 |

## 7. 验证记录

> 下列输出为本次提交前实际运行结果（不是引用子代理报告）。

- `./node_modules/.bin/tsc -b` → 通过（无输出）。
- `node --test packages/bio-ui/src/primitives.test.ts` → **27 / 27 通过**。
- `node docs/ui-mockups/real/p97-acceptance.mjs` → **46 / 46 通过**，
  console 0 error / pageerror 0 / 4xx·5xx 0 / 失败请求 0。
- `pnpm run check:styles` → 扫描 259 个文件；基线外**新增 0**（color 799 /
  inlineStyle 528 / globalSelector 14 / styleTag 2，与 P0 基线一致）。
- `pnpm test` → **src 2825（P1a 前 2798 + 新增 27）/ test 289 /
  workbench 800 / demo 573**，四段 fail 均为 0（`pnpm test` 退出码 0）。
- `pnpm run typecheck` → 通过（`check-joint-node-wording`、`check-test-tsconfigs`、
  `check-design-tokens --self-test` 与 22 个 tsconfig 全部通过）。
