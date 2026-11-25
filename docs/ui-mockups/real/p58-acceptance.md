# 功能区定义入口统一（P58 / feat-ribbon-definitions）

> 截图是**真实浏览器**（Playwright + 本机 Playwright 缓存里的 Chromium 1234）打开
> 本 worktree 的 `examples/bio-demo-web`（端口 5189，`BIO_DATA_DIR=/tmp/bio-p58`）
> 逐条操作截下来的。脚本 [`p58-acceptance.mjs`](p58-acceptance.mjs)，断言日志
> [`p58-verify-log.txt`](p58-verify-log.txt)。本次 **21/21 条断言通过，控制台 0 错误**。

## 验收对象

1. **定义页**（`define`）成为荷载样式 / 工况 / 组合的唯一定义入口：
   材料 10 / 截面 20（含材料库、截面库）/ 分组骨架 30/31 不动；
   **荷载样式 32**（新分组 `load-style`，词条 `workbench.group.load-style`）；
   **工况 40 / 组合 41 / 生成组合 42**（同组 `cases-combos`，生成组合 `size:'small'`）。
2. **荷载页**（`load`）只剩施加/卸载：`struct.load.apply` 20、`struct.load.remove` 21，
   不再有任何"打开定义对话框"的命令。
3. 删除与定义页重复的 `struct.load.case` / `struct.load.combination` 两条注册；
   全仓无其它代码/快捷键/测试依赖这些 id（见下"删除 id 的证据"）。
4. 分组标题一律用函数（`groupLabel: () => t(...)`），切语言现算，不冻结注册时语言。

## 两页最终按钮清单（实测 DOM，按分组）

### 定义页 `define`（10 个命令 / 5 个分组）

| 分组（`aria-label`） | 按钮（左→右 / 上→下） | 命令 id | order |
|---|---|---|---|
| 材料 | 材料…（1）、材料库… | `struct.define.material`、`struct.define.material-library` | 10 / 11 |
| 截面 | 截面…（2）、截面库… | `struct.define.section`、`struct.define.section-library` | 20 / 21 |
| 分组 | 楼层分组、构件组（骨架占位，小按钮） | `struct.define.floor-group`、`struct.define.member-group` | 30 / 31 |
| **荷载样式** | **荷载样式…** | **`struct.load.style`** | **32** |
| **工况与组合** | **工况…（2）、组合…（1）、生成组合（小按钮）** | **`struct.define.case`、`struct.define.combination`、`struct.load.generate-combinations`** | **40 / 41 / 42** |

生成组合在组内以小按钮样式排在工况/组合右侧（与「建模 → 生成」里
标准层复制/参数化生成的小按钮布局一致；DOM 顺序仍是 40 → 41 → 42）。

### 荷载页 `load`（2 个命令 / 1 个分组）

| 分组（`aria-label`） | 按钮 | 命令 id | order |
|---|---|---|---|
| 施加 | 施加荷载、删除荷载 | `struct.load.apply`、`struct.load.remove` | 20 / 21 |

实测 `load` 面板 `data-command` 集合恰为 `struct.load.apply`、`struct.load.remove`；
没有 `struct.load.style` / `struct.define.case` / `struct.define.combination` /
`struct.load.generate-combinations` / `struct.load.case` / `struct.load.combination`，
按钮标题里也没有「荷载样式 / 工况 / 组合 / 生成组合」。

## 实测流程（5189）

| 操作 | 实测 |
|---|---|
| 打开演示 → 点「定义」 | 分组顺序 材料 / 截面 / 分组 / **荷载样式** / 工况与组合；按钮清单与上表逐项一致 |
| 数定义命令 | `struct.load.style` / `struct.define.case` / `struct.define.combination` / `struct.load.generate-combinations` 各 **1** 个；`struct.load.case`、`struct.load.combination` 均为 **0** |
| 点「荷载」 | 只剩分组「施加」：施加荷载 / 删除荷载 |
| 点定义页「荷载样式…」 | 弹出 `data-dialog-id="struct-workbench.loads.pattern"`、标题「新建荷载样式」、正文含 名称/种类、底部含 保存 |

## 删除 id 的证据

`struct.load.case` / `struct.load.combination` 的唯一注册点在
`packages/bio-plugin-struct-workbench/client/load-commands.js`；删除前全仓检索：

```text
$ grep -rn "struct.load.case\|struct.load.combination" --include='*.js' --include='*.ts' \
    --include='*.mjs' --include='*.html' . | grep -v node_modules
```

命中只有该文件的命令注册与其单元测试断言；`shortcuts.js`、`ribbon-skeleton.js`、
`app.js`、`struct-workbench-bridge.js` 均无命令 id 引用（只有 HTTP 路径
`/api/struct/load-cases` 等，与功能区 id 无关）。删除后：

- 新增「定义入口唯一性」测试遍历 `workbenchClient.apply` 注册的全部命令，
  断言样式/工况/组合各恰好一条且在 `define` 页、`load` 页无定义入口；
- 旧 id 若复活会被该测试与 `struct.load.case/combination` 不存在断言同时抓住。

## 截图

| 文件 | 内容 |
|---|---|
| `p58-01-define-tab.png` | 定义页：材料 / 截面 / 分组 / 荷载样式 / 工况与组合（工况…、组合…、生成组合） |
| `p58-02-load-tab.png` | 荷载页：只剩施加荷载 / 删除荷载，无定义入口 |
| `p58-03-pattern-dialog.png` | 点定义页「荷载样式…」弹出的荷载样式对话框 |

## 验证命令与结果

```text
./node_modules/.bin/tsc -b                                              → exit 0
node --test packages/bio-plugin-struct-workbench/client/test/*.test.js  → 655 pass / 0 fail（基线 653，+2）
node --test packages/bio-plugin-struct/client/*.test.js                 → 418 pass / 0 fail（基线 418）
pnpm run typecheck                                                      → exit 0（见提交说明/终端日志）
node scripts/i18n-coverage.mjs                                          → 59.5%（1547 / 2602，≥ 59.4%）
node docs/ui-mockups/real/p58-acceptance.mjs                            → 21/21 断言通过，控制台 0 错误
```

新增测试 2 条：

- `load-commands.test.js`「定义入口唯一性：样式/工况/组合各一条，且都在 define 页；
  load 页只剩施加/卸载」——整份工作台注册替身 + 重复 id 抛错 + 装配期零通知；
- `i18n-catalog.test.js`「定义页分组词条：workbench.group.load-style 中英都在，
  旧 load-definition 已清理」。

## 遗留项

1. 历史验收脚本 `p45-acceptance.mjs` / 文档 `p40`、`p45` 断言的是重排前的
   「荷载定义」分组（4 条命令）；那是当时布局的快照，本次未回填，重跑旧脚本会红。
2. `examples/bio-demo-web/public/ribbon-skeleton.js` 仍保留「分组」两条骨架占位
   （30/31，本次要求不动），不是定义对话框入口。
3. 本机演示服务启动日志有 `bio-plugin-cad` 装配失败（fiber 未 ACTIVE），
   与本任务的功能区重排无关，未处理。
