# P71 验收：右栏属性/分析段各只留一个面板

- 分支：`feat-right-panels`
- 基线：`bd7e532`
- 工作目录：`/home/zhuoju36/software-automation/bio-wt/panels`
- 验收时间：2026-11-25
- 演示地址：`http://127.0.0.1:5176/`（Playwright Chromium，真机）

## 1. 目标

右栏是 `stack` 布局：按 `group` 聚段，**组内面板数 > 1 时**段标题行才出现
`.bio-stack-section-select` 下拉。任务要求每个段只保留一个面板，让下拉**自然消失**，
不改 `bio-ui` 的 stack 逻辑：

| 段 | 保留 | 移除 |
|---|---|---|
| 属性（`properties`） | 工作台 `propertiesPanel` | `bio-plugin-struct` 的 `membersPanel`（「构件与截面」） |
| 分析（`analysis`） | `caseTreePanel`（工况树） | `struct-workbench` 的 `loadsPanel`（「荷载」样式→工况→组合） |
| 结果（`results`） | `resultsPanel` | —（本来只有 1 个） |
| 工作区（`files`） | 文件面板 | —（单面板） |

## 2. 注销与删除清单

### 注册处（已删除的行号按基线 `bd7e532`）

| 文件 | 基线行 | 动作 |
|---|---|---|
| `packages/bio-plugin-struct/client/index.js` | 57（import）、71（`registerPanel`） | 删除 import 与注册 |
| `packages/bio-plugin-struct/client/panel-meta.js` | 45–55（`membersPanelMeta`） | 删除该导出，只留 `viewportPanelMeta` |
| `packages/bio-plugin-struct-workbench/client/index.js` | 46（import）、479（`registerPanel`） | 删除 import 与注册，保留 480 行的 `resultsPanel` |

### 死代码（grep 确认只被注册处/自身测试引用）

| 文件 | 行数 | 依据 |
|---|---|---|
| `packages/bio-plugin-struct/client/members.js` | 153 | 只被 `index.js` import 与 `panels.test.js` 引用 |
| `packages/bio-plugin-struct-workbench/client/loads.js` | 755 | 只被 `index.js` import、`test/loads.test.js` 与 `i18n-render.test.js` 引用 |
| `packages/bio-plugin-struct-workbench/client/test/loads.test.js` | 401 | 随 `loads.js` 一并删除 |
| `packages/bio-plugin-struct-workbench/client/load-editor-dialog.js` | 16（函数） | `summarizeLoadForDialog` 的唯一调用方是 `loads.js`，删除后成死代码 |

删除后复查（应为空）：

```bash
grep -rn "membersPanel\|members\.js" --include=*.js --include=*.ts packages examples   # 仅剩 panels.test 的“不存在”断言
grep -rn "loadsPanel\|createLoadsPanel" --include=*.js packages examples               # 无输出
grep -rn "workbench/client/loads.js" --include=*.js packages examples                  # 无输出
```

`packages/bio-plugin-struct/client/loads.js` **是另一个文件**（结果视图 `RESULT_VIEWS` /
`sectionForcesFromTuple` 的唯一口径），仍被 store / viewport / settings 使用，**未删除**。

### 别名与文案

- `examples/bio-demo-web/public/app.js`：`TAB_ALIASES` 删除 `members`、`loads` 两条
  （基线 653、660 行）。旧链接 `?tab=members` / `?tab=loads` 解析成不带点的短名，
  打开失败时**静默退回默认布局**，不再弹「没有面板」。
- `bio-plugin-struct/client/messages.js`：删除 `struct.panel.members` 中英词条。
- `bio-plugin-struct-workbench/client/messages.js`：删除旧右栏荷载面板专属的 49×2 条
  中英词条；更新底栏荷载表/删除命令里指向「右栏分析段」的过时文案。
- 文档/注释同步：两个包的 `README`、`profiles.ts` 面板清单、`MANUAL-CHECK.md`、
  `load-editor-dialog.js` / `load-commands.js` / `tables.js` 中指向已删面板的说明。

## 3. 右栏最终清单（真机 DOM）

```
stack=true
properties(属性)  ← propertiesPanel（.bio-properties）
analysis(分析)    ← caseTreePanel（.bio-case-tree）
results(结果)     ← resultsPanel（.bio-results）
files(工作区)     ← files 插件（.bio-files）
```

4 段的 `.bio-stack-section-select` 数量均为 **0**，
`.bio-stack-section-selector` 的 `style.display` 均为 **none**
（即外壳在组内 1 个面板时根本不创建 `<select>`，见 `bio-ui/src/shell.ts` 的 `syncSelector`）。

段标题不再是被面板名替换的「构件与截面」/「荷载」，而是组名「属性」/「分析」。

## 4. 验证结果

| 检查 | 实际值 |
|---|---|
| `./node_modules/.bin/tsc -b` | 通过（无输出） |
| `pnpm test` | 退出码 0；4 套共 **3823** 例：2548（2525 pass / 23 skipped）+ 259 + 658 + 358，**fail 0** |
| `node --test packages/bio-plugin-struct/client/*.test.js` | **445** 例，pass 445，fail 0 |
| `node --test packages/bio-plugin-struct-workbench/client/test/*.test.js` | **658** 例，pass 658，fail 0 |
| `node --test examples/bio-demo-web/src/*.test.ts` | **358** 例，pass 358，fail 0 |
| `pnpm run typecheck` | 退出码 0（wording / tsconfig 检查 + 22 个 `--noEmit` 工程） |
| `node scripts/i18n-coverage.mjs` | **60.8%**（1554/约 2556，catalog 1497；基线 60.4%） |
| p71 真机验收 | 26 项检查全 PASS，控制台 0 错误 |

新增回归：`packages/bio-plugin-struct-workbench/client/test/panels.test.js`
「右栏 properties/analysis 组各只有一个面板（段标题不出现下拉）」；同文件把注册数
6→5。`packages/bio-plugin-struct/client/panels.test.js` 改为断言本插件**零右栏面板**、
`membersPanelMeta` 已移除。

### i18n 覆盖率说明

删除两块面板源码后，覆盖率一度从基线 60.4% 降到 **60.0%**：被删文件含 59 条中文字面量
（45 条已收录），分母同步缩小。为保持门禁，本轮把荷载对话框里仍可见的 18 条文案接入
catalog（中英成对，沿用 `workbench.loads.*`），并删除因面板移除而失去调用方的
`summarizeLoadForDialog`；最终 **60.8%**。

## 5. 真机截图

- `docs/ui-mockups/real/p71-01-right-panels.png`：整页，右栏四段可见
- `docs/ui-mockups/real/p71-02-no-dropdown.png`：属性/分析段标题特写（标题行只有折叠箭头，无下拉）
- `docs/ui-mockups/real/p71-verify-log.txt`：26 项 PASS 明细
- 脚本：`docs/ui-mockups/real/p71-acceptance.mjs`

```
PORT=5176 FEMRS_MODULE=/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js \
  node examples/bio-demo-web/server.ts
node docs/ui-mockups/real/p71-acceptance.mjs
```

## 6. 遗留 / 如实说明

1. **功能入口随面板移除，未在别处补**（用户明确要求）：
   - 「构件与截面」原本独有的“逐构件改截面 → 重新派生并求解”入口消失；截面定义仍可在
     功能区「定义 → 截面…」编辑，但**逐构件改截面覆写的入口不再存在**。
   - 「荷载」面板原本的逐条荷载编辑入口消失；新建/删除仍可走功能区
     「荷载 → 施加荷载」与底栏「荷载表」，样式/工况/组合仍可走功能区「定义」对话框。
     需要修改一条既有荷载的参数时，只能删除后用「施加荷载」重加（UI 文案已如实说明）。
2. 验收环境里 `bio-plugin-cad` 装配失败（缺少 draft-io wasm），与本次改动无关
   （基线同样缺该构建物）；右栏四段与结构功能全部正常。
3. 「工作区」面板由文件插件最后动态加载，真机里晚于结构面板出现；验收脚本等待
   `[data-section="files"]` 后再断言。
