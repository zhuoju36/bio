# 设计系统 P0：样式治理（token / 注入器 / 检查脚本 / 基线）

> 分支 `feat-design-p0`，基线 `main@73cf5ab`。
> 范围：**只做机制与基线**，不引入 React/Vue/Tailwind、不加 CSS 构建器、不重写 UI。
> 本文同时是 P1（原语层）的输入：§7 给出原语清单与迁移顺序。

## 0. 结论

P0 交付四件事：

1. **token 单一来源**：新增 `packages/bio-ui/src/tokens.ts`，40 个颜色 + 9 档间距 +
   6 档字号 + 3 档控件高 + 3 档圆角 + 2 档动效；既有 15 个 `--bio-*` 色值**逐字不变**。
2. **统一样式注入器**：新增 `injectStylesOnce(id, css, { doc })`，按 id 幂等、引用计数、
   SSR 安全；迁移 shell / ribbon / dialog / AI / files / workspace-roots 六个注入点。
3. **样式检查脚本**：`scripts/check-design-tokens.mjs` + `scripts/design-token-baseline.json`，
   默认只报**基线外新增**；P0 首次基线 1343 条历史违规（color 799 / inline 528 /
   global 14 / styleTag 2）。
4. **审计与迁移建议**：本文 §6/§7；改前后截图在
   [`docs/ui-mockups/real/p0-main.png`](ui-mockups/real/p0-main.png) 等。

验证结果：`pnpm run build`、`pnpm run typecheck`、`pnpm test` 通过；
`pnpm run check:styles` 基线外 0 新增；i18n 64.64%（≥ 64.6%）。

## 1. Token 命名与取值

### 1.1 文件与 API

| 导出 | 用途 |
|---|---|
| `designTokens()` | 纯函数，返回 `{ colors, space, font, control, radius, duration }`，测试/原语用 |
| `tokensCss(selector = '.bio-root')` | 生成 `--bio-*: value;` 声明块，供 `styles.ts` 拼接 |
| `COLOR_TOKEN_NAMES` 等 `*_TOKEN_NAMES` | 稳定 token 名单（测试/脚本可遍历） |
| `DesignTokens` / `ColorTokenName` 等类型 | 类型约束 |

`SHELL_STYLES` 的开头现在是 `${tokensCss()}`，`.bio-root` 的其余规则只写
`var(--bio-*)`；`styles.ts` 里 36 处硬编码色值已全部替换（注释里的
`rgb(239,239,239)` 是解释文字，不是样式值）。**新增颜色请只改 tokens.ts**。

### 1.2 颜色（40 个）

既有色板（15 个，值与 P0 前完全一致）：

| 变量 | 值 | 用途 |
|---|---|---|
| `--bio-bg` | `#10151c` | 窗口底 |
| `--bio-panel` | `#161d26` | 面板底 |
| `--bio-line` | `#26313d` | 分隔线/描边 |
| `--bio-text` | `#d8e2ec` | 正文 |
| `--bio-muted` | `#7d8b9a` | 次要文字 |
| `--bio-accent` | `#4cc2ff` | 主强调 |
| `--bio-accent-dim` | `#1d4a63` | 强调暗部 |
| `--bio-warn` | `#ffb454` | 警告 |
| `--bio-error` | `#ff6b6b` | 错误 |
| `--bio-ok` | `#5dd39e` | 成功 |
| `--bio-row` | `#141b23` | 表格行 |
| `--bio-row-alt` | `#121820` | 表格隔行 |
| `--bio-sel` | `#17384a` | 选中 |
| `--bio-field` | `#0d1218` | 输入底 |
| `--bio-bar` | `#0f1620` | AI 条底 |

新增交互/层叠语义（6 个）：

| 变量 | 值 | 用途 |
|---|---|---|
| `--bio-hover` | `#121922` | 悬停底 |
| `--bio-active` | `#17384a` | 按下/当前项（与 sel 同值，语义分开） |
| `--bio-focus-ring` | `rgba(76, 194, 255, 0.35)` | 实心按钮/控件焦点环 |
| `--bio-focus-ring-soft` | `rgba(76, 194, 255, 0.28)` | 输入框 2px 外圈 |
| `--bio-overlay` | `rgba(8, 11, 15, 0.62)` | 设置遮罩 |
| `--bio-disabled` | `#4a5663` | 禁用前景（P1 控件统一后启用；现有控件仍用 opacity） |

由既有 `styles.ts` 抽出的派生色（19 个，值不变、只是集中管理）：
`accent-border` `#2a6a8c`、`on-accent` `#0b1117`、`accent-text` `#bfe6ff`、
`accent-text-strong` `#dff3ff`、`surface` `#131a22`、`card` `#111821`、
`control-bg` `#121922`、`text-dim` `#a9b8c6`、`error-text` `#ffd7d7`、
`warn-border` `#4a3a1c`、`line-hover` `#3a4b5c`、`table-line` `#1b232d`、
`toast-bg` `#1a222c`、`row-hover` `#18222d`、`panel-hover` `#141c25`、
`chip-bg` `#131c26`、`status-bg` `#0c1117`、`shadow` `rgba(0,0,0,0.35)`、
`shadow-strong` `rgba(0,0,0,0.5)`。

### 1.3 间距、字号、控件高、圆角、动效

| 族 | 变量 | 值 |
|---|---|---|
| 间距 | `--bio-space-0..8` | `0 / 4 / 8 / 12 / 16 / 24 / 32 / 40 / 48px` |
| 字号 | `--bio-font-xs/sm/md/lg/xl/xxl` | `11 / 12 / 12.5 / 14 / 16 / 20px` |
| 控件高 | `--bio-control-sm/md/lg` | `26 / 30 / 32px` |
| 圆角 | `--bio-radius-sm/md/lg` | `1 / 2 / 2px`（只允许 ≤2px；圆形/胶囊例外见 `ui-design-spec.md` §2.3） |
| 对话框内边距 | `--bio-dialog-padding` | `12px`（= `--bio-space-3`；`dialog.ts` 统一样式用） |
| 动效 | `--bio-dur-fast/base` | `120 / 180ms` |

两点口径说明：

- **`space-0` 是 0px**，4px 从 `space-1` 开始。任务书给的 4/8/12/16/24/32/40
  落在 `space-1..7`，`space-8`=48 补一档大分区。把 4px 叫 `space-0` 会让
  `gap: 0` 没有名字，不符合 4/8 点栅格惯例。
- **20px 字号叫 `--bio-font-xxl`**：任务书列了 6 个值（11/12/12.5/14/16/20）
  但只给了 5 个名字，20px 单独一档。P1 原语按名字取，不再写 `19px` 这种魔法数。

## 2. 统一样式注入器

### 2.1 API

```ts
import { injectStylesOnce } from '@building-in-one/bio-ui'

const dispose = injectStylesOnce(
  'bio-ui.shell',          // 文档内唯一 id（建议带命名空间）
  SHELL_STYLES,
  { doc },                 // 可选；缺省用全局 document
)

// 销毁时
dispose?.()
```

契约：

| 行为 | 语义 |
|---|---|
| 幂等 | `document.getElementById(id)` 已存在时**不重复插入** |
| 不覆盖 | 已存在内容原样保留；新传入的 css 被忽略 |
| 引用计数 | 同 id 后续调用只加计数；计数归零才移除。两个外壳共用一份样式时，先销毁的不会删掉后者的样式 |
| 外部元素 | 同 id 但**不是本注入器插入**的元素（没有 `__bioStyleRefCount` 标记）不接管，返回 `undefined`，不覆盖/不移除 |
| SSR/无 DOM | 没有 `document` 时返回 `undefined`，不抛异常 |
| 非法参数 | 空 id / 非字符串 css 抛 `TypeError`（编程错误不静默） |
| 卸载 | 返回的 `dispose()` 可重复调用 |

### 2.2 已迁移的注入点

| 文件 | 迁移后 id | 备注 |
|---|---|---|
| `packages/bio-ui/src/shell.ts` | `bio-ui.shell` | `destroy()` 调 dispose |
| `packages/bio-ui/src/ribbon.ts` | `bio-ui.ribbon` | `destroy()` 调 dispose |
| `packages/bio-ui/src/dialog.ts` | `bio-ui.dialog` | `teardownLayer()` 调 dispose |
| `packages/bio-plugin-ai/client/panel.js` | `bio-plugin-ai.assistant` | 宿主 facade 提供时走注入器；否则退回面板自己的 `<style>` |
| `packages/bio-plugin-files/client/file-panel.js` | `bio-plugin-files.workspace` | 同上 |
| `examples/bio-demo-web/public/workspace-roots.js` | `bio-demo.workspace-roots` | 由 `app.js` 传 `injectStylesOnce`（模块被 Node 测试直接 import，不能写浏览器绝对路径） |

客户端插件不直接 `import '@building-in-one/bio-ui'`（浏览器模块只认相对路径 + facade，
见 `client/index.js` 注释）。因此 `examples/bio-demo-web/public/app.js` 的 facade
上新增了 `injectStylesOnce`，插件通过 `api.injectStylesOnce` 使用。

**仍留 fallback 的两处**（AI / files）是有意的兼容路径：宿主没有 facade 时面板
仍能独立工作；它们进基线，不是"新代码可以继续写"的许可。检查脚本的
`styleTag` 规则会拦住新增的裸 `createElement('style')` / `el('style')`。

CAD / workbench 没有统一 `<style>` 注入点（它们用 `style.cssText` 逐元素写内联），
本轮不迁：这些属于 P1 原语/面板 CSS 的工作，按 §6 的基线清理，不假装已经解决。

## 3. 检查脚本

### 3.1 命令

```bash
pnpm run check:styles                  # 只报基线外新增；有新增 error 时 exit 1
pnpm run check:styles:update-baseline  # 更新基线（清理完历史违规后收紧）
pnpm run report:styles                 # Top 违规文件，P1/P2 排期用
node scripts/check-design-tokens.mjs --self-test   # 规则自检（不依赖仓库文件）
node scripts/check-design-tokens.mjs --json        # 机器可读
node scripts/check-design-tokens.mjs --strict      # 全局选择器警告也失败
```

`pnpm run typecheck` 已串入 `node scripts/check-design-tokens.mjs --self-test`，
CI 不需要额外接线；`check:styles` 也会先跑同一套规则自检。

### 3.2 扫描范围

- `packages/<包>/src/**`、`packages/<包>/client/**`；
- `examples/bio-demo-web/public/**`；
- 扩展名 `.ts/.tsx/.js/.jsx/.mjs/.cjs/.css/.html`；
- 跳过 `dist/`、`node_modules/`、`test/`、`*.test.*`、`*.spec.*`。

### 3.3 规则与级别

| 规则 | 级别 | 命中 |
|---|---|---|
| `color` | error | 非白名单文件里的 `#rrggbb` / `#rgb` / `rgb(...)` / `hsl(...)` |
| `inlineStyle` | error | 非白名单文件里的 `.style.cssText =` / `.style.xxx =`（忽略 `==`） |
| `globalSelector` | warn | CSS 里没有 `bio-` 前缀的裸元素 / `*` 选择器（`@keyframes` 的 `from/to` 不误报） |
| `styleTag` | error | 裸 `createElement('style')` / `el('style')` |

注释会按等长空白屏蔽（保留行号）；`//` 行注释不会误伤 `https://`。

### 3.4 基线策略

`scripts/design-token-baseline.json`（24 KB）按
`文件 → 规则 → { total, fingerprints }` 记录，例如：

```json
"packages/bio-ui/src/dialog.ts": {
  "color": { "total": 18, "fingerprints": { "#0b1117": 2, "#121922": 3 } },
  "inlineStyle": { "total": 4, "fingerprints": { "style.display": 4 } }
}
```

- 指纹是**归一化后的文本**（颜色 `#2a6a8c`、内联 `style.display`、选择器 `div`），
  **不含行号**：重构/加注释导致行号漂移不会产生假新增。
- 判定：同一 `文件+规则+指纹` 的前 N 条算历史，第 N+1 条起算新增。
  代价是"删掉一条旧 `style.display`、又新增一条同指纹"不算新增——这正是
  "同类写法没有恶化"的口径。
- 基线文件**必须提交**；缺失时脚本按"全部是新增"处理并 exit 1，同时提示
  运行 `pnpm run check:styles:update-baseline`。

### 3.5 P0 首次基线（2026-11-26）

扫描 255 个文件，共 **1343** 条历史违规：

| 规则 | 数量 |
|---|---|
| 裸颜色 `color` | **799** |
| 内联样式 `inlineStyle` | **528** |
| 全局选择器 `globalSelector` | **14**（`bench.html` / `index.html` / `manual-check.html` 的 `html`、`body`、`button` 等） |
| 裸 `<style>` `styleTag` | **2**（AI / files 的 fallback） |

按包：

| 包 | 违规数 |
|---|---|
| `bio-plugin-struct-workbench` | 737 |
| `bio-plugin-struct` | 289 |
| `bio-demo-web` | 113 |
| `bio-plugin-ai` | 73 |
| `bio-ui` | 57 |
| `bio-plugin-cad` | 49 |
| `bio-plugin-files` | 25 |

Top 10 文件（完整榜用 `pnpm run report:styles`）：

| 文件 | 违规 |
|---|---|
| `packages/bio-plugin-struct/client/viewport.js` | 191 |
| `packages/bio-plugin-struct-workbench/client/case-dialog.js` | 126 |
| `packages/bio-plugin-struct-workbench/client/definitions-dialog.js` | 85 |
| `packages/bio-plugin-struct-workbench/client/model-tree.js` | 81 |
| `packages/bio-plugin-struct-workbench/client/properties.js` | 79 |
| `packages/bio-plugin-ai/client/styles.js` | 72 |
| `packages/bio-plugin-struct-workbench/client/generate-dialog.js` | 72 |
| `packages/bio-plugin-struct-workbench/client/load-editor-dialog.js` | 68 |
| `packages/bio-plugin-struct/client/prompt.js` | 52 |
| `packages/bio-plugin-struct-workbench/client/solve-dialog.js` | 48 |

> 这些数字是"待迁移量"，不是"P0 没做完"：P0 的验收是基线外 0 新增。

## 4. 白名单与理由

### 4.1 颜色白名单

| 文件 | 理由 |
|---|---|
| `packages/bio-ui/src/tokens.ts` | token 定义处，天然包含色值 |
| `packages/bio-ui/src/styles.ts` | 外壳样式宿主；P0 后已无硬编码值，仍保留白名单，避免为了"检查通过"把实验色藏到别处 |

### 4.2 内联样式白名单（只放几何/画布/虚拟列表/拖拽尺寸）

| 文件 | 理由 |
|---|---|
| `packages/bio-plugin-cad/client/viewport.js` | CAD 画布/HUD 的尺寸与绝对定位，依赖 canvas 像素 |
| `packages/bio-plugin-cad/client/context-menu.js` | 右键菜单弹层坐标（随鼠标） |
| `packages/bio-plugin-struct-workbench/client/virtual-list.js` | 虚拟列表行高/偏移，随滚动每帧变化 |
| `examples/bio-demo-web/public/bench.js` | bench 画布 renderer 尺寸 |

带调色值的内联样式**不在**白名单：例如 `model-tree.js`、`struct/client/viewport.js`
既有几何又有颜色，进基线由 P1 清理，而不是整文件放行。

### 4.3 样式注入白名单

| 文件 | 理由 |
|---|---|
| `packages/bio-ui/src/inject-styles.ts` | 注入器本身必须创建 `<style>`；这是唯一的合法入口 |

## 5. 验证记录

| 命令 | 结果 |
|---|---|
| `pnpm run build`（`tsc -b`） | 通过 |
| `pnpm run typecheck` | 通过（含 `check-design-tokens`） |
| `pnpm test` | src **2798**（pass 2775 / skip 23，含新增 14 例）、test **277**、workbench **800**、demo **573**，全 pass |
| `pnpm run check:styles` | 255 文件 / 1343 历史 / **新增 0** |
| `node scripts/i18n-coverage.mjs --check --threshold=0.645` | **64.64%**（1870 / 2893），与 P95 基线一致 |
| Playwright 1440×900 | 主界面 + 设置「显示 / AI / 根目录」；控制台 0 error |

### 视觉对比

改前（P95 视觉改版合并进 `main@73cf5ab` 后的验收图）：

- [`p95-settings-display.png`](ui-mockups/real/p95-settings-display.png)
- [`p95-settings-ai.png`](ui-mockups/real/p95-settings-ai.png)

改后（本分支实拍）：

- [`p0-main.png`](ui-mockups/real/p0-main.png)
- [`p0-settings-display.png`](ui-mockups/real/p0-settings-display.png)
- [`p0-settings-ai.png`](ui-mockups/real/p0-settings-ai.png)
- [`p0-settings-roots.png`](ui-mockups/real/p0-settings-roots.png)

设置页「显示 / AI」与 P95 图做过 PIL 逐像素比对：**面板内**差异分别 3 / 8 像素
（抗锯齿），面板外差异集中在背景右栏的工作区路径文本；面板尺寸、颜色、间距
无视觉回退。主界面左树/画布/右栏/底栏/AI 条/状态栏配色与密度不变。运行时读取
的 token 实测：`--bio-bg=#10151c`、`--bio-panel=#161d26`、`--bio-space-2=8px`、
`--bio-font-md=12.5px`、`--bio-control-lg=32px`、`--bio-radius-md=2px`、
`--bio-dialog-padding=12px`、`--bio-dur-fast=120ms`。

## 6. 现状审计：哪些文件必须迁移

按"一个面板/一类控件"归并（数字来自基线，迁移后应下降）：

### 6.1 必须迁到原语/面板 CSS 的文件

| 优先级 | 文件/组 | 主要问题 |
|---|---|---|
| P1-1 | `bio-plugin-struct-workbench/client/case-dialog.js`（126）、`definitions-dialog.js`（85）、`generate-dialog.js`（72）、`load-editor-dialog.js`（68）、`solve-dialog.js`（48）、`combination-dialog.js`（18） | 对话框表单大量 `style.cssText` + 裸 hex；对应 Field/Button/Dialog 原语 |
| P1-2 | `bio-plugin-struct-workbench/client/properties.js`（79）、`model-tree.js`（81）、`tables.js`（44） | 属性表/树/表格的派生色与行内布局；对应 Field/Table/Tree 原语 |
| P1-3 | `bio-plugin-struct/client/viewport.js`（191）、`prompt.js`（52）、`deformation-scale.js`（24）、`bio-plugin-cad/client/viewport/paint.js`（23） | 视口 HUD/色标/提示条的裸色；对应 Viewport HUD 与 colorbar token |
| P1-4 | `bio-plugin-ai/client/styles.js`（72）、`bio-plugin-files/client/file-panel.js`（25） | 仍是整段模板 CSS + 裸 hex；对应 Card/Chip/Button 原语 |
| P1-5 | `bio-ui/src/dialog.ts`（22）、`ribbon.ts`（22）、`styles.ts` 以外的外壳样式 | 对话框/功能区的裸 hex 与内联显隐；对应 Dialog/Button/Tabs 原语 |

### 6.2 高风险内联文件（P1 优先看）

- `bio-plugin-struct-workbench/client/model-tree.js`：行样式 + 选中/悬停色混在
  `style.*` 里，改主题时最容易漏。
- `bio-plugin-struct/client/viewport.js`：HUD/色标/toast 的颜色与几何混写，
  单文件 191 条。
- `bio-plugin-struct-workbench/client/case-dialog.js`：表单、列表、导入区都用
  `cssText`，是"控件不一致"的主要来源。
- `bio-plugin-ai/client/styles.js`：虽然已迁注入器，但 72 条裸色仍是
  面板换主题的阻力。

### 6.3 可以继续用内联的（白名单）

见 §4.2。新增几何内联时，把文件加进 `INLINE_STYLE_WHITELIST` 并写明理由；
**带颜色的内联不要加白名单**，应该进 token。

## 7. P1 原语清单与迁移顺序

P0 不写原语；以下是基于审计的最小顺序（每步都配套"允许新增违规=0"）：

1. **Field / Label / Hint / Input / Select / Checkbox**（先做，覆盖面最大）
   - 消费 `--bio-control-*`、`--bio-space-*`、`--bio-font-*`、`--bio-focus-ring-soft`；
   - 首批迁移：workbench 的 case/definitions/generate/load-editor/solve 对话框、
     settings 的 config form。
2. **Button / IconButton**（次大）
   - 26/30/32 三档、`is-primary/is-danger`、focus-visible；
   - 迁移：所有对话框 footer、设置页、toolbar。
3. **Card / Section / FormRow**
   - 迁移：设置页 4 个分区、workbench 右栏各段的 section head/body。
4. **Table / Tree / VirtualList**
   - 先把 `tables.js` / `model-tree.js` 的行样式收进类，再补列宽/tabular-nums 约定。
5. **Tabs / Segmented / Chip / Badge**
   - 外壳标签、状态 chip、AI 上下文 chip 统一。
6. **Dialog shell 的 body/footer/表单容器**
   - 用 1–3 拼装，删除各对话框自己的 `SMALL_BUTTON_STYLE` / `FIELD_STYLE` 等常量。
7. **Viewport HUD / Colorbar**
   - 单独一层：HUD 位置用几何 token（或 CSS 变量），数值/色标用颜色 token；
   - `struct/viewport.js` 与 CAD 视口共用。

迁移顺序理由：先做**出现次数最多、最容易复用**的 Field/Button，再往容器和
表格走；视口放最后，因为它和 canvas 绘制耦合，改动风险最高。

## 8. 遗留与已知限制

- **基线不是"清零"**：1343 条历史违规仍在。P1 每清理完一个面板就执行
  `pnpm run check:styles:update-baseline`，基线会单调收紧。
- **`globalSelector` 目前是 warn**：历史 `html/body` 在 demo 的 HTML 文件里，
  暂时不阻塞；P1 把 HTML 内联样式收进 `.bio-*` 后可用 `--strict`。
- **AI / files 的 fallback**：宿主没有 `injectStylesOnce` 时仍会创建 `<style>`；
  这是兼容路径，已进基线。等所有宿主都升级后可删除，脚本会把新的裸用法拦下。
- **`styles.ts` 的派生色与 token 同值**：例如 `--bio-active` 与 `--bio-sel` 都是
  `#17384a`，语义分开是为了 P1 能单独调按下态，不是重复定义。
- **未做**：P1 原语、CSS 管线、主题切换、深色/浅色双主题。P0 只保证"新增不恶化"。

## 9. 基线更新流程（P1 必读）

1. 清理一批违规（优先按 §7 的原语迁移）。
2. `pnpm run check:styles` 确认只剩历史违规（新增 0）。
3. `pnpm run check:styles:update-baseline` 写回基线；检查 diff 是否只减少、不增加。
4. 提交基线文件与代码在同一个提交；**不要**手改 `design-token-baseline.json`。
5. 如果新增了合法的几何内联/颜色白名单，在 §4 表格与脚本常量里同时加理由。
