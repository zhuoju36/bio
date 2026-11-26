# P2 真机验收：workbench 属性面板 + 底栏表格迁移到 bio-ui 原语

日期：2026-11-26 · 分支 `feat-design-p2` · 基线 `main@ee92e70`

## 范围

只改 `bio-plugin-struct-workbench` 的两个客户端面板与宿主 facade 注入：

| 文件 | 改动 |
|---|---|
| `examples/bio-demo-web/public/app.js` | 从 `/vendor/bio-ui/index.js` 引入 13 个原语，挂到 `api.ui` |
| `client/properties.js` | Section 头 / FormRow 行 / Field+TextInput 编辑 / Checkbox 释放与六自由度 / Select 面行为 / Button 动作 / Card 空态与告警；token 样式经 `injectStylesOnce` 注入 |
| `client/tables.js` | Toolbar+Button 标签/分量选择/定义过滤、Card 空态、token 类；表格主体与虚拟列表**不动** |
| `client/test/primitives-panels.test.js` | 7 条原语契约测试 + 1 条 100k 构件基准 |

不改：文档/派生/适配器/model-tree/case-dialog/definitions、设置页、虚拟列表、表格数据逻辑、面板 API/slot/事件契约。

## 环境

- 端口 5149（迁移后）；迁移前基线用独立 worktree `git worktree add --detach /tmp/bio-before-p101 ee92e70` + 端口 5148。
- `BIO_DATA_DIR=/tmp/p101-data`、`BIO_WORKSPACE_DIR=/tmp/p101-workspace`、`FEMRS_MODULE=.../femrs.js`（脚本每次起服务前清空）。
- 复跑：`node docs/ui-mockups/real/p101-acceptance.mjs`（自起服务、自清理）。

## 截图

| 文件 | 内容 |
|---|---|
| `p101-01-properties.png` | 门式刚架构件 #1：FormRow 行（种类/截面/材料）、β/偏心 Field+TextInput、细分段数、端部释放 12 复选框 |
| `p101-02-properties-multiselect.png` | 框选 2 根：公共值（构件/节点计数、共同截面/材料、细分段数） |
| `p101-03-tables.png` | 求解后的结果表：Toolbar 标签、分量选择按钮、结果列与单位 |
| `p101-04-empty.png` | 求解前的结果表空态 Card（"尚未求解"） |

迁移前基线截图（未入库，仅供对比）：`/tmp/p101-before-0*.png`。

## 布局对比（同一 1600×1000 视口，迁移前 / 后）

| 指标 | 迁移前（5148，ee92e70） | 迁移后（5149） |
|---|---|---|
| 属性面板内容高度（单选构件） | 610 px | **603 px** |
| 属性面板内容高度（多选 2 根） | 481 px | **412 px** |
| 属性面板可视高度 | 240 px（可滚动） | 240 px（可滚动） |
| 底栏表格面板 | x251 y785 1034×148 | **x251 y785 1034×148** |
| 标签条首行 y / 标签高 | 786 / 30 px 级 | 785 / 26 px |

底栏位置与尺寸逐像素一致；属性内容在更紧凑的行高下略短，未出现信息缺失或重叠。

## 验收结果：50/50 通过，控制台 0 error

关键项（完整日志 `p101-verify-log.txt`）：

- 属性面板：`FormRow` 3 行、β/偏心 2 个 `Field`、释放复选框 12 个（未锁定可用）、旧 `.bio-kv` 已从原语路径移除。
- 编辑写文档（真机请求 + 服务端状态回读）：
  - β 30° → `member.beta=0.5235987755982988`；
  - 细分段数 2 → `member.segments=2`；
  - i 端 ry 释放 → `member.releases={i:["ry"]}`；
  - 支座取消 RZ → `preset:"custom", fixed:31`；
  - 局部轴 α=90° → `support.axes.x≈[0,1,0]`，"清除（跟随全局）"删除 `axes`；
  - 面行为 shell→none → `member.surface.behavior="none"`，提示区显示真实派生/契约原文。
- 锁定：释放复选框全部 `disabled` 且 `title` 给出可操作原因；点保存零写请求并给行内原因。
- 多选：显示"已选 2 个"与共同截面/材料；切换回单选正常。
- 底栏：4 个标签均为原语 Button（保留 `data-tab` 与 `bio-table-tab` 兼容类）；结果表空态 Card；求解后结果表有工况/内力；外部编辑文档后显示"结果已过期"（不显示旧数字）；荷载表删除 2→1；消息页出现 `struct/*` 事件；控制台 0 error。
- 求解成功会自动锁模型（既有 `lockAfterSolve` 契约）：脚本按真实路径处理——过期态用服务端编辑端点制造（绕过客户端锁），随后 `run` 已清空，解锁不再弹"删除结果"确认。

## 样式基线

`scripts/design-token-baseline.json` 收紧：

| 范围 | 迁移前 | 迁移后 |
|---|---|---|
| 全仓 | 1295 条（color 756 / inline 523 / selector 14 / styleTag 2） | **1129 条**（638 / 475 / 14 / 2） |
| workbench 包 | 737 | **580**（−157） |
| `properties.js` | 79（color 71 + inline 8） | **0** |
| `tables.js` | 44（color 30 + inline 14） | **3**（虚拟列表动态行高 2 + 数据驱动 `tone` 1，保留并注释） |

新增违规 0；脚本 `--self-test` 通过。两面板的样式改为 `api.injectStylesOnce('bio-workbench.*')` 注入，全部 `var(--bio-*)`，不新增 CSS 文件。

## 性能

- 100k 构件（`sampleLargeDocument(100000)`）：首次选择建索引 43 ms（O(n) 一次），之后选择切换 **均值 < 5 ms**（`primitives-panels.test.js` 断言 <100 ms，日志实测约 1 ms）；派生结点与实体查找按文档快照缓存。
- 属性行原语句柄按 key 跨重绘缓存（只 `update`，节点身份稳定），编辑块每次重建（控制器闭包捕获当次 view，与旧 DOM 行为一致）。
- 10 万行表格：仍只渲染可见行 + overscan；测试断言 `< 60` 行。

## 兼容与遗留

- **旧宿主**（没有 `api.ui`）：整块退回原有 vnode DOM，行为与视觉保持 P1b 之前；单测覆盖（标签仍是旧 div）。
- 未迁移：各类对话框（定义/工况/荷载/求解日志）、模型树、结果面板、表格主体与虚拟滚动——不在本任务所有权内。
- `tables.js` 仍保留 1 条 `style.color`（构件类型 `tone` 是 labels.js 给的运行时颜色，没有有限类名集合）与 2 条动态行高赋值（虚拟列表必需）。
