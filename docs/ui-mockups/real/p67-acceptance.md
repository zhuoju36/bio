# P67 验收：移除左栏模型树标题下的摘要行

分支 `feat-tree-no-summary`（基线 `7034a5c`）。只改
`packages/bio-plugin-struct-workbench/client/model-tree.js` 的摘要渲染/数据、
`messages.js` 中只为摘要使用的 5 组词条，以及对应测试；树的分组、折叠、
虚拟列表、多选高亮与 `tables.js` 均未动。

端口：**5180**
（`PORT=5180 BIO_DATA_DIR=/tmp/bio-p67 node examples/bio-demo-web/server.ts`；
Playwright 缓存 Chromium，脚本 `p67-acceptance.mjs`，1600×1000 @2x）。
脚本 **16/16** 断言通过、控制台 0 错误；实测值见 `p67-verify-log.txt`。

## 改了什么

| 项 | 之前 | 现在 |
|---|---|---|
| 树头部 | 「模型」标题下渲染一行 `共 4 根构件 · 5 个节点 · 2 个支座 · …` | 标题下直接是分组（材料/截面/…），**没有摘要行** |
| 数据 | `buildModelTree` 构造 `summaryParts` 并返回 `summary`（空树分支 `summary: ''`） | 不再构造、不再返回 `summary` |
| 词条 | `workbench.tree.summary-members/nodes/supports/stages`、`stage-summary`（中英各 5 条） | 删除（共 **10 条**：5 key × 2 语言） |
| 保留 | `summary-selection` / `summary-selection-nodes` | **保留**：`tables.js` 的构件表 note 仍在用 |
| 多选规模 | 树、属性、底栏各说一遍 | 树不再说；视口 HUD / 属性面板 / 底栏构件表 note 照常显示 |

## 为什么保留的两个词条不能删

`packages/bio-plugin-struct-workbench/client/tables.js:638-650` 仍在拼
「已选 N 根构件 / N 个节点」：

```js
t('workbench.tree.summary-selection', { members: selectedMemberCount }) +
  (selectedNodeCount > 0
    ? t('workbench.tree.summary-selection-nodes', { count: selectedNodeCount })
    : '')
```

所以只删摘要专用的 5 组词条。删完后 `node --test
packages/bio-plugin-struct/client/*.test.js`（含 tables 的 selection 断言）
仍 **439 pass / 0 fail**。

## 真机实测

**默认演示（截图 01）**：「模型」`h3` 的直接兄弟节点是
`DIV.bio-tree-scroll`（分组滚动区），不是摘要 `<p>`；树文本不含
`共 N 根构件` / `已选`；第一个分组是「材料」、第二个「截面」；
底部「文档里没有分组（楼层/跨由特化插件解释…）」提示仍在（没有顺手删别的行）。

**多选 3 根构件（截图 02）**：通过仓库既有的
`bio:struct-select-request` 反向通道选中构件 1/2/3（与树里点截面行
"选中引用它的全部构件"同一条事件路径）。之后：

- 树文本仍不含 `已选` / `共 N 根构件`；
- 树仍只高亮主选中一行：`梁 #3 · B2`（`.is-selected[data-item-kind="member"]`
  只有 1 行，`data-item-id="3"`）；
- 视口 HUD：`原始构架变形（放大 150×，按 |u| 着色） · 已选 3 个构件`；
- 底栏构件表 note：`已选 3 根构件；表格高亮主选中一行。`；
- 属性面板：`已选 3 个（3 构件 / 0 节点）`。

即：被删的只是树里那一行，多选本身与其它面板的计数都不受影响。

## 截图

| 文件 | 内容 |
|---|---|
| `p67-01-tree-no-summary.png` | 左栏：「模型」标题下直接是材料/截面分组，无摘要行 |
| `p67-02-tree-after-selection.png` | 多选 3 根后：树仍无摘要，梁 #3 高亮，HUD/底栏计数仍在 |

## 自动化测试

- `./node_modules/.bin/tsc -b`：通过（exit 0）。
- `node --test packages/bio-plugin-struct-workbench/client/test/*.test.js`：
  **679 pass / 0 fail**（基线 678；新增 1 条防回归用例）。
- `node --test packages/bio-plugin-struct/client/*.test.js`：**439 pass / 0 fail**。
- `pnpm run typecheck`：通过（含 `check-joint-node-wording` 与 20 个 test
  tsconfig 检查）。
- `node scripts/i18n-coverage.mjs`：**1583 / 2621 = 60.4%**（基线
  **1588 / 2621 = 60.5%**）。降的 5 条正好是本次删掉的 5 个中文词条；
  分母不变，未误删其它词条。

测试改动（不放宽，随功能删除/改写）：

- `i18n-render.test.js`：删掉 tree summary 的英文断言；保留 loads 与
  case-tree 的断言（case-tree 的 summary 是另一棵树，未动）。
- `multi-selection.test.js`：tree 的两条断言改为渲染层——`vnodeText(renderModelTree(...))`
  不含 `共 N 根构件` / `已选`，且 `'summary' in tree === false`；
  保留"树只高亮主选中一行"的选区断言。
- `model-tree.test.js`：新增「标题下没有摘要行（summary 字段已删除）」用例，
  同时钉住空树分支没有 `summary`，并断言渲染层不出现摘要文本。

## 遗留 / 注意

- 选区规模现在只在**视口 HUD、属性面板、底栏构件表 note** 显示；树里不再有
  "已选 N"。
- 演示环境仍有一条既有告警：`bio-plugin-cad` 装配失败（fiber 未进入 ACTIVE），
  与本次改动无关；验收脚本控制台错误为 0。
- 历史验收 `p64-acceptance.md` 的「遗留」曾记录"180px 窄面板下摘要行会折成
  两行，按任务范围未改摘要行"；本次已把摘要行整体删除，该注意项自然消失
  （历史文档保持原样，不回写）。
