# P243 主题系统 T0–T3（仅 DOM UI）

状态：已实现并通过真机验收。范围只覆盖 DOM UI（左/右/顶/底栏、Ribbon、面板、
对话框、状态栏）；**不改 3D/Canvas**——`bio-plugin-cad3d` 与 `bio-plugin-struct`
视口的场景背景、材质、渲染代码一行未动。

## 1. 分层（T0–T3）

| 层 | 内容 | 落点 |
|---|---|---|
| T0 | token 拆 base / dark / light；生成 `:root` + `.bio-root[data-theme]` CSS | `packages/bio-ui/src/tokens.ts` |
| T1 | 主题服务：解析偏好、写 `data-theme`、持久化、matchMedia | `packages/bio-ui/src/theme.ts` |
| T2 | 主界面覆盖：外壳/功能区/面板/底栏/状态栏/对话框/原语全部走 token；AI 面板主表面迁到 token | `styles.ts`、`ribbon.ts`、`dock.ts`、`dialog.ts`、`primitives-styles.ts`、`bio-plugin-ai/client/styles.js` |
| T3 | 设置分区 + 命令入口 + 无首屏闪烁 + 真机验收 | `shell.ts`、`app.js`、`index.html`、`p243-acceptance.mjs` |

## 2. Token：base + dark/light

- **base**（不随主题变）：间距、字号、控件高、圆角、动效。`BASE_TOKENS` 导出，
  仍由 `tokensCss()` 生成。
- **dark / light**：45 个颜色 token 名完全一致，只是值不同。深色的 15 个历史
  色值逐字未变（P0 契约）；浅色是新增的一整套语义值。
- API：
  - `designTokens(theme = 'dark')`：默认深色，旧调用方不变；
  - `tokensCss(selector, theme = 'dark')`：单主题块（测试/独立宿主）；
  - `themeCss()`：主题系统入口，输出
    `:root`（深色 + base）、`:root[data-theme="light"]`、
    `.bio-root`（深色 + base）、`.bio-root[data-theme="light"]`。
- 为什么同时写 `:root` 与 `.bio-root`：挂到 `<body>` 的浮层（功能区下拉菜单、
  toast）不是外壳根的后代，只能继承 `:root`；外壳根自己的 `data-theme` 覆盖
  则让嵌入子树（多外壳/测试宿主）不依赖 `<html>`。

## 3. 主题服务

`createThemeService()` 是纯 DOM 服务，不插入样式：

- `preference`：`dark | light | system`，持久化 key `bio-ui.theme.v1`；
- `resolved`：`system` 按 `matchMedia('(prefers-color-scheme: dark)')` 解析；
- `set()` / `cycle()`：切换并写存储；非法值抛 `TypeError`；同偏好重复设置不写、
  不通知（设置页失焦不制造噪音）；
- `subscribe()`：外壳用它刷新功能区「主题」下拉的文字；
- `dispose()`：摘 matchMedia 监听（外壳销毁时调用）。

启动时 `createShell()` 第一行构造服务并立即应用：`<html>` 与外壳根同时写
`data-theme`。`color-scheme` 由 `themeCss()` 按 `data-theme` 声明，原生
select 弹层/日期选择器才会跟着深/浅。

## 4. 无首屏闪烁

分两段保证：

1. `examples/bio-demo-web/public/index.html` 的 `<head>` 里有一段**同步**脚本，
   在模块加载前读 `localStorage`（或 `prefers-color-scheme`）写
   `<html data-theme>`；页面底色用系统色 `Canvas`（跟随 `color-scheme`），
   不写死主题色；
2. `createThemeService()` 在 `createShell()` 内重复应用同一偏好，幂等。

验收脚本钉住：boot script 位于 `<style>` 与 `<body>` 之前；浅色偏好刷新后
`<body>` 计算底色为浅色（不是深色闪烁背景）。

## 5. 入口

- **设置**：`shell` 自带 `bio.theme` 分区（界面分组，顺序 20），下拉
  「深色 / 浅色 / 跟随系统」，切换即时生效并持久化。设置由平台注册，宿主
  不需要重复接。
- **命令**：演示宿主在文件 → 系统组注册 `bio.file.theme` 下拉命令（order 101），
  三项与设置同源，按钮文字显示当前选中值；`shell.theme` 暴露给任何宿主
  做自己的入口。

## 6. 插件面板

- 外壳、功能区、dock、对话框、原语原本就只写 `var(--bio-*)`，换色板即换肤；
- AI 面板（`bio-plugin-ai/client/styles.js`）把所有**裸表面色**迁到 token
  （抽屉底、提案卡、证据区、按钮、工具 chip、确认条等），剩下的十六进制只
  存在于 `var(--bio-x, #fallback)` 的兜底位；
- 其它插件仍有历史裸色（`check:styles` 基线承接），但主要表面/文字/描边若用
  了 token 会跟随主题；未迁移的裸色只影响该块的深浅一致性，不阻塞主题系统。

## 7. 验收

```bash
pnpm run build
pnpm run typecheck
pnpm run check:styles
node docs/ui-mockups/real/p243-acceptance.mjs
```

`p243-acceptance.mjs` 自起演示服务（端口 5293，arch-scheme），53 条断言覆盖：

- 默认深色（`data-theme`、`color-scheme`、左/右/顶/底/状态栏计算色）；
- 设置分区的三选项与浅色切换（各表面亮度显著变化、写 localStorage）；
- 法律声明对话框在浅色下变浅；
- **3D 不变**：对 `.bio-cad3d-canvas` 截图像素求均值，深/浅主题下都仍是
  深色场景且均值差 < 20；
- 命令入口三项、回显当前值、切换生效并持久化；
- 刷新保持；boot script 顺序（首屏不闪）；
- 跟随系统：运行时 `emulateMedia` 切换 + 刷新后仍跟随；
- AI 会话抽屉在浅色下是浅色（插件面板走 token）；
- 0 pageerror / 0 非预期 console error / 0 原生 dialog。

日志：`docs/ui-mockups/real/p243-verify-log.txt`（PASS 53/53）。

回归：

| 脚本 | 结果 | 说明 |
|---|---|---|
| `p225` | PASS 62/62 | 免责声明/对话框/AI 合规，主题切换不影响 |
| `p235` | PASS 81/81 | 底部 dock 命令/AI |
| `p227` | 91/97（6 条失败） | **与主题无关的既有基线漂移**：同一份脚本在干净 main（`c22e51cd`，未含本主题改动）上复跑得到完全相同的 6 条失败——P241 块实例功能在左栏加了「块」页签、夹具对象数从 13 变 14；不是本分支引入。 |

主题相关的失败为 0：三份脚本的 `pageerror` / 非预期 console error / 原生
dialog 断言全部通过。

## 8. 已知限制

- 3D 视口保持固定深色场景：这是任务要求（不改 Canvas），不是漏做；
- 插件里未迁移的裸色（基线中的历史样式）不会自动变浅，后续按
  `check:styles` 基线逐块清理；
- 主题只有 light/dark 两套解析值；不支持任意自定义色板（token 表预留了
  `THEME_COLORS` 结构，后续可扩展）。
