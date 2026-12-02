# P319 真机验收：模式组件（Tree / Table / CommandDock / PropertyInspector）

> 脚本：`p319-acceptance.mjs`；日志：`p319-verify-log.txt`。
> 设计说明：`docs/design-system-p319-patterns.md`。

## 运行

```bash
pnpm run build
node docs/ui-mockups/real/p319-acceptance.mjs
```

脚本按顺序自起三段隔离的演示服务（独立 `/tmp/p319-acc-*` 数据目录与随机端口）：

| 阶段 | profile | 覆盖 |
|---|---|---|
| ① | `struct` | 门式刚架：模型树**材料组**与其余 9 组同在 `.bio-tree-scroll` 树 body（P336 起不再单独置顶；组头 +/−、`role=button` / `aria-expanded` / Enter·Space、点击组头不误触选择）、属性面板走 PropertyInspector（语义表 + 表头 + 行数）、求解后结果面板摘要表走 Table（列定义 / 排序按钮 / `aria-sort` / 行序变化） |
| ② | `cad-only` | 命令坞壳（结构与既有 `data-role`/类名）、`line` 逐步提示、完成/取消 chips、坐标落图元、未知命令进历史、Esc 收起提示 |
| ③ | 页面内 harness | 真实 Chromium 里 `import('/vendor/bio-ui/index.js')` 实例化四个组件：Tree 行内重命名 / 键盘、Table 排序 / 空态 / 行选择 / sticky、PropertyInspector 可编辑 / 错误、CommandDock 补全 / 提交 / 错误历史 |

## 结果

**70 / 70 PASS**，三段均 **0 非预期 pageerror / console error**。
（cad-only 的 `/api/struct/state` 503 是既有预期探测：该 profile 未装配 struct
插件；脚本单独记为"预期探测"，不影响错误计数。）

关键断言摘录：

- `PASS ① 材料组头在树 body 内（.bio-tree-scroll [data-group-header=materials]）`
- `PASS ① 模型树容器内没有 thead（材料组不在表头行）：0`
- `PASS ① 折叠态只显示 + 符号（不是 ▸/文字）：+`
- `PASS ① 键盘 Enter 展开材料组 / Space 折叠：true / false`
- `PASS ① 点击组头不误触选择（选中行数不变）：0 → 0`
- `PASS ① 属性面板走 PropertyInspector（.bio-ui-inspector）`
- `PASS ① 属性表仍是语义 table（业务定位类名保留）`
- `PASS ① 结构结果表走 Table 原语（.bio-ui-table）`
- `PASS ① 点表头排序：aria-sort=ascending：ascending`
- `PASS ① 排序后行序发生变化`
- `PASS ② 命令坞走 CommandDock 壳（.bio-ui-command-dock）`
- `PASS ② 提示文案「指定起点」`
- `PASS ② 坐标逐步输入落成一条线：63 → 64`
- `PASS ② 未知命令进历史并报错`
- `PASS ③ Tree 行内重命名提交（去掉首尾空白）：[["a","C30 新"]]`
- `PASS ③ Tree 行字号 12px（与模型树一致的密度）`
- `PASS ③ Table 空态 role=status`
- `PASS ③ PropertyInspector 错误 role=alert`
- `PASS ③ CommandDock Tab 补全列出 2 个候选`

## 回归

p235 / p295 / p302 / p312 / p313 / p314 / p316 / p318 全部通过（各自
`*-verify-log.txt`）。p101 未计入：它等待的 `.bio-viewport-hud` 在 P313 之后
已不存在（与本轮改动无关），脚本超时；本轮未改旧验收脚本，属性/结果相关
断言由 p319 与单测覆盖。结果汇总见
`docs/design-system-p319-patterns.md` §5。
