# P64 验收：模型树三项体验修复（字号 / 顺序 / 缩进）

分支 `feat-tree-polish`（基线 `cb7b20d`）。只改
`packages/bio-plugin-struct-workbench/client/model-tree.js` 的行样式、分组顺序、
缩进与对应测试；虚拟列表、500 条懒加载、选中/删除逻辑均未动。

端口：**5183**
（`PORT=5183 BIO_DATA_DIR=/tmp/bio-p64 node examples/bio-demo-web/server.ts`；
Playwright 缓存 Chromium，脚本 `p64-acceptance.mjs`，1600×1000 @2x）。
脚本 38/38 断言通过、控制台 0 错误；实测值见 `p64-verify-log.txt`。

## 改了什么

| 项 | 之前 | 现在 | 依据 |
|---|---|---|---|
| 树行字号 | 12.5px | **12px** | 功能区小按钮标题 `.bio-shell-ribbon-button.is-small .bio-shell-ribbon-title` 是 12px，此前树行比它大 0.5px |
| `child-header` 子标题 | 11.5px | **11px** | 其余 detail/badge/note 11px、箭头 10px 不变，树内不再有 >12px 的文字 |
| 分组顺序 | 节点→构件→板/墙→截面→材料→… | **材料→截面→节点→构件→板·墙→支座→约束→预应力/索→荷载→施工阶段** | 定义是其余实体的来源；截面要选材料，所以材料在截面之前 |
| 一层缩进（depth 1） | `padding-left: 26px` | **34px** | 原来只比组头多 16px，子行标签落在组头标签左侧，容易和组标题混 |
| 二层缩进（depth 2） | `padding-left: 44px` | **56px** | 层级继续加深；右侧 10px、`gap: 6px`、行高 24px 不变 |

默认展开/折叠规则不变（材料/截面默认展开、构件默认展开、节点默认折叠、
施工阶段有阶段时展开）。文件头注释已同步为新材料/截面顺序。

## 真机实测

**字号**（`getComputedStyle(...).fontSize`）：组头行 **12px**、条目行 **12px**、
功能区小按钮标题 **12px**；扫描树上全部渲染行（17 行）及行内 span（箭头/标签/
细节/徽标/动作），最大字号 **12px**，无一 >12px。

**缩进**（折叠→展开「材料」「截面」后量）：

| 组 | 组头 padding-left | 子行 padding-left | 差值 | 几何差（行左沿+padding） |
|---|---|---|---|---|
| 材料 | 10px | 34px | **24px** | 24.00px（24.0 → 48.0） |
| 截面 | 10px | 34px | **24px** | 24.00px（24.0 → 48.0） |

二层顺带量了荷载组：组头 10px → 子标题（depth 1）34px → 叶子条目（depth 2）
**56px**。左侧箭头/标签均在面板内；`gap: 6px`、省略号、行高 24px 未变。

注：组头比子行多一个 12px 箭头 + 6px gap，所以两项文字的视觉左沿差是 6px；
按契约量的是 padding 与"行左沿 + padding"，两者都是 24px。

**窄面板 180px**（把左栏分隔条拖到最小宽度，`SLOT_SIZE_LIMITS.left.min = 180`）：
`--bio-left-width = 180px`（列宽 183px）下树行仍高 24px、`white-space: nowrap`、
箭头/标签都在树面板内、树无横向溢出（`scrollWidth 151 ≤ clientWidth 151+1`），
长文本走省略号。

## 截图

| 文件 | 内容 |
|---|---|
| `p64-01-tree-order.png` | 左栏：材料/截面在最上面（材料→截面→节点→构件→…） |
| `p64-02-tree-font.png` | 功能区（上）与左栏树（左）同屏，两侧 12px 可对照 |
| `p64-03-tree-indent.png` | 展开后的缩进：材料子行 34px、二层的荷载条目 56px |
| `p64-04-narrow-180.png` | 180px 窄面板：不换行、省略号、无横向溢出 |

## 自动化测试

- `./node_modules/.bin/tsc -b`：通过（exit 0）。
- `node --test packages/bio-plugin-struct-workbench/client/test/*.test.js`：
  **678 pass / 0 fail**（基线 675，新增 3 条行样式测试）。
- `node --test packages/bio-plugin-struct/client/*.test.js`：**439 pass / 0 fail**。
- `pnpm run typecheck`：通过（含 `check-joint-node-wording` 与 20 个 test
  tsconfig 检查）。
- `node scripts/i18n-coverage.mjs`：**1566 / 2604 = 60.1%**（门槛 ≥60.1%）。

新增断言：分组顺序（前两位 `materials`/`sections` + 完整十组）、
`applyRowBox` 的 12px / lineHeight 1.4、depth 0/1/2 的 10/34/56px 与 24px 差值、
子标题 11px、树内所有行字号 ≤12px；`definitions-tree` / `i18n-render` 的顺序
断言同步更新，没有放宽既有断言。

## 遗留 / 注意

- 180px 窄面板下，树顶部摘要行（"共 4 根构件 · 5 个节点 · 2 个支座"）会折成
  两行；这不是树行（`.bio-tree-row` 内），行本身不换行。按任务范围未改摘要行。
- 更窄的观感：180px 是当前分隔条允许的最小值；材料/截面的副标题（"被 N 根
  引用"）在该宽度下会省略，完整内容仍走 `title` 悬停提示。
- 历史验收 `p51-acceptance.mjs` / `p51-acceptance.md` 记录的是旧顺序（"截面/
  材料紧随构件/板墙"）。它们是 p51 时点的历史记录，本次未回写；如要重跑 p51
  脚本，其顺序断言需更新。
