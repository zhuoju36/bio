# P213 Ribbon 标签页重排（三维 CAD）

> 状态：**核心实现完成（2026-11-29）**
> 关联：[p212-group-views.md](p212-group-views.md)、[roadmap-rhino-parity.md](../../roadmap-rhino-parity.md)。
> 验收脚本：由后续代理统一迁移/新增 `docs/ui-mockups/real/p213-acceptance.mjs`（本任务不改）。

## 1. 结果

功能区从「文件 / 建模 / 视图 / 工具」重排为固定 10 页：

| 顺序 | id | 名称 | 命令数 | 组（顺序） |
|---|---|---|---|---|
| 1 | `file` | 文件 | 10 | 文件（4）、三维交换（4）、系统（2） |
| 2 | `edit` | 编辑 | 36 | 选择（7）、剪贴板（4）、修改（5）、编组（3）、历史（2）、控制点（5）、捕捉（4）、图层（6） |
| 3 | `view` | 视图 | 20 | 视图（5）、命名视图（3）、显示分析（3）、工作平面（9） |
| 4 | `curve` | 曲线 | 16 | 创建（8）、编辑（8） |
| 5 | `surface` | 曲面 | 8 | 创建（6）、编辑（2） |
| 6 | `solid` | 实体 | 11 | 创建（2）、B-rep 编辑（6）、结果（2）、清理（1） |
| 7 | `mesh` | 网格 | 7 | 交换（2）、编辑（4）、查看（1） |
| 8 | `annotate` | 注释 | 0 | 空态（无按钮） |
| 9 | `transform` | 变换 | 7 | 变换（4）、镜像/阵列（2）、点（1） |
| 10 | `tools` | 工具 | 2 | 自动化（2） |
| | | **合计** | **117** | 114 条 CAD 命令 + 3 条宿主命令 |

- `model` 页不再有 CAD 命令（`applyCadRibbonLayout` 后无 `tab: 'model'`），平台仍保留
  该页签给 struct profile，cad 类 profile 下没有命令因此不渲染。
- 「控制点」只在编辑页；「图层」在编辑页；AI 工具/运行脚本只在工具页——均无跨页重复。

## 2. 实现

### 2.1 布局表（cad3d）

新增 `packages/bio-plugin-cad3d/client/ribbon-layout.js`：

- `CAD_RIBBON_TABS`：新增 7 个页签（`edit/curve/surface/solid/mesh/annotate/transform`），
  `order` 为 15 / 85–90，插进平台页签（文件 10 / 视图 80 / 工具 1000）的空隙；
- `RIBBON_LAYOUT`：`id → {tab, group, groupLabel, order}`，共 117 条（含 3 条宿主命令，
  只参与校验）；组基址按声明顺序递推，组内 +10；
- `applyCadRibbonLayout(commands)`：注册前覆盖布局字段并**强校验**——漏命令、多命令、
  重复 id、把宿主命令交给插件注册都会抛错，不会静默丢按钮；
- 各 `*-commands.js` 的 `tab/group/order` 保留为历史默认值（旧单测不回归），
  布局以本表为准。

`index.js` 在注册命令前：

1. `applyCadRibbonLayout([...15 张命令表])`；
2. `api.registerRibbonTab(CAD_RIBBON_TABS)`（先于命令注册，命令注册会立即求值页签可见性）；
3. 再逐条 `registerRibbonCommand`。

宿主命令（`bio.file.new-project` / `bio.profile.switch` / `bio.file.settings`）仍在
`examples/bio-demo-web/public/app.js` 注册，group 已符合「文件 / 系统」，
无需改动；布局表里以 `host: true` 对照，保证 117 这个总数可核。

### 2.2 空态（bio-ui）

`RibbonTabSpec` 新增可选 `empty: { title?, hint? }`：

- 声明 `empty` 的页签即使零命令也可见；
- 面板渲染 `.bio-shell-ribbon-empty`（`role="note"`，带 `data-tab`）＋标题/说明，
  **不放禁用假按钮**；
- `keepEmpty` 语义不变（平台「工具」仍可为空面板），两者互不替代。

CAD「注释」页只声明：

```js
empty: {
  title: '暂无标注命令',
  hint: '标注功能待接入：尺寸 / 文字 / 引线 / 标高 / 剖切符号 / 测量',
}
```

### 2.3 页签顺序（bio-ui）

`PLATFORM_RIBBON_TABS` 补固定 `order` 槽位：文件 10、建模 20、定义 30、
节点 31、框架 32、面 33、体块 34、连接 35、指定 40、荷载 50、分析 60、
结果 70、视图 80、工具 1000；初始页签读取 `rawTab.order`（此前被忽略）。
P349 起「指定」页的按钮拆到五个对象页签，`assign` 的 40 槽位保留为空页签
（struct profile 下无命令、不挂 DOM）。CAD / arch profile 没有对象页签命令，
同样不会多出五格；CAD 自己的 `surface` / `solid`（单数）与对象页签
`surfaces` / `solids`（复数）id 不冲突。

## 3. 测试与验证

| 检查 | 结果 |
|---|---|
| `pnpm run build` | 0 |
| `node --test packages/bio-plugin-cad3d/client/test/*.test.js` | 598 pass / 0 fail（新增 6 条布局契约） |
| `node --test packages/bio-ui/src/*.test.ts` | 319 pass / 0 fail（新增 2 条：空态、槽位） |
| `pnpm run typecheck` | 0 |
| `pnpm run check:styles` | 新增违规 0 |
| 本地真机冒烟（arch-scheme，1600×1000） | 10 页签可切换；117 个按钮；117 个唯一 id；注释页 0 按钮 + 空态文案；分组顺序与上表一致 |

新增 `client/test/ribbon-layout.test.js` 钉住：页签顺序、每页分组标题/顺序、
每组命令集合、117 唯一、114 条 CAD 全覆盖、注释空态、漏/多/重复/宿主命令抛错。

## 4. 偏差与限制

- 组内顺序尽量沿用命令表原 `order`：曲线「创建」组保留 `nurbs` 在 `spline` 之前
  （原 order 65 < 70）；其余组按产品清单顺序。
- 117 中的 3 条宿主命令不由 CAD 插件注册；布局表只做对照，app.js 仍是它们的
  唯一注册点（若 app.js 改分组，需要同步本表，否则测试会暴露）。
- 命令表文件里的 `tab/group` 历史默认值未删（避免大范围改旧单测）；新增命令必须
  同时登记布局表，否则注册时抛「Ribbon 布局缺少命令」。
- 注释页只有空态说明，尚无尺寸/文字/引线等命令（用户已确认）。
