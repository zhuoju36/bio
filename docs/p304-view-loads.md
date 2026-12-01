# P304：结构视图「荷载显示 / 还原视图 / 实体截面 / 窄屏」四项改进

> 范围：结构工作台的**视图与荷载显示层**。不改求解、不改文档格式、不改任何
> 命令的既有语义；点线模式的大模型性能契约（10 万构件不建实体几何）原样保留。

## 1. 荷载页「显示荷载」组（视图页总开关移除）

用户裁决：**视图页不再有「显示荷载」总开关**，改为荷载页一个独立组
「显示荷载」：

| 按钮 | 类型 | 作用 |
|---|---|---|
| 显示点荷载 | 独立开关 | `kind: 'nodal'` 的荷载符号 + 数值标签 |
| 显示框架荷载 | 独立开关 | `kind: 'line'`（含自重箭头） |
| 显示面荷载 | 独立开关 | `kind: 'surface'` |
| 选择工况：恒载 | 下拉 | 文档 `loadCases`（组合随后）；写 `store.caseName` |
| 方向：全部方向 | 下拉 | `all` 当前荷载方向 / 重力 / 全局轴 / 局部轴 |

### 状态与持久化

- store 新增 `showPointLoads` / `showFrameLoads` / `showSurfaceLoads` /
  `loadDirectionFilter`；`showLoads` 保留为**只读聚合视图**（任一分类开启），
  设置页的总开关一次写三个分类，旧命令/旧测试不破。
- `persist.js` 写这四个字段；旧偏好只有 `showLoads` 时**迁移**成三个分类同值，
  刷新页面不丢。
- 方向过滤白名单在 `loads.js`（`LOAD_DIRECTION_FILTERS`），store 与命令共用。

### 过滤口径

`loads.js` 的纯函数是唯一口径（视口 / 单测 / 命令三处共用）：

- `loadDisplayCategory(load)`：`nodal → point`、`line → frame`、
  `surface → surface`、`temperature → null`（温度以约束应变参与求解，不画箭头）；
- `loadDisplayDirectionClass(load)`：线/面按显式 `direction` 分类；
  **结点荷载没有方向名**，按合力分量归类——纯向下（无水平、无力矩）算重力，
  其余有平动分量算全局轴（结点荷载是全局坐标），只有力矩算"无平动方向"
  （`all` 下仍画，指定方向时排除）；
- `loadDisplayAllowed(load, filters)`：分类开关全为并列条件（不是"任一开关
  就全画"），再叠加方向过滤。被关掉的荷载**连同一个数值标签一起隐藏**，
  不出现"没有箭头、只剩一串数字"的半截状态。

工况显示层另有 `store.loadDisplayCaseName()`：显式 `caseName` 优先，否则回落
文档第一条工况——未求解时 `caseName` 是 `null`，开关打开就该看到荷载；但**不
写回** `caseName`（回退是显示默认值，不是"用户选了工况"，结果视图仍按无结果
处理）。打开任一荷载开关时若还没有当前工况，命令会把第一条工况写进 store，
避免"开关亮着、画布空白"。

## 2. 视图页「还原视图」（大按钮 / F4）

- 命令 `struct.view.reset`，`size: 'large'`，tooltip 带 **F4**；视口键盘
  `F4` 与按钮走同一实现（`viewportCommands.resetView()`），不与 `F`（缩放到
  全部）、`M`、`W`、`1/2/3`、`H`、`Shift+H`、`Shift+A` 冲突。
- 清什么（`store.resetViewExtras()` **一次 emit**，避免逐项重建 N 次）：
  - 结果视图 → `none`（变形 / 内力图 / 云图 / 振型 / 屈曲 / 时程一起离场）；
  - 点 / 框架 / 面三个荷载开关全关，自重箭头关，信息标签关；
  - 原始构形叠加关、变形着色回 `|u|`、框架应力分量回默认；
  - 隐藏构件集合清空（回到"整栋结构都可见"）；
  - 振型阶次 / 结果步回 1。
- **不清什么**：求解结果本身（`solution` / `modal` / `buckling` /
  `timeHistories`）是模型数据，不是附加显示；**选择不动**（`selectedMembers`
  / `selection`）；方向过滤是显示偏好，reset 不重置；支座 / 网格 / 着色方式
  也不动。
- 相机按"还原视图"语义 **fit all**：`viewportCommands.resetView()` 先清状态，
  再 `fitToView('all', true)`；回执「已还原视图：只剩原始结构」。
- 视口未挂载 / 没有模型时回执「没有可还原的模型」，不假装成功。

## 3. 实体模式真实截面（P290 路径加固）

### 结论（如实记录）

在 `main@a9874d3a` 上实测：H / 箱 / 圆截面的实体路径**已经在画真实轮廓**
（p290 验收 67/67；本任务夹具中 H 12 点 / 箱 8 点含 1 孔 / 圆 32 点，beta 与
i/j 偏移都生效）。没有复现"仍画外接矩形"的退化，本轮**不是**推倒重写，而是
补上会导致退化的边界 + 把验收从"store/轮廓元数据"升级到**真实 Mesh 几何**。

### 修复：截面解析逐级回退

`viewport.js` 的 `sectionOfMember` 原来只认"派生 `sectionId`，否则文档
`sectionId`"，两者都取不到时直接降级成矩形。现在按可信度回退：

1. 派生单元 `sectionId`（`/api/state` 传输投影）；
2. 文档构件 `sectionId`（权威来源）；
3. **截面名**（`member.section` / 文档构件 `section`）：S2K / DXF 导入或旧
   文档可能只按名字引用截面。**只有唯一命中**时才采用（同名多条不猜，继续
   降级并报告）；
4. 都没有 → 矩形兜底 + 画布提示（原行为）。

这样"派生 id 失效 / 缺 id、但文档里有 H 截面"不再被画成外接盒；beta（派生
`bDir/hDir` 已含 beta，缺 `bDir` 时按文档 `beta` 转一次）与 i/j 端部偏移
（`sectionEndFlags` 只让首末段吃整根刚臂）路径未改。

### 验收探针：真实顶点

`solidDiagnostics()` 的每条记录新增：

- `geometry.xyPoints`：Mesh 顶点在**截面平面（局部 x/y）**上的去重点集
  （1e-6 m 取整）。这是"不是外接矩形"的直接证据——外接矩形只有 4 个点，
  H 12、圆 32、箱形外+内 8；
- `geometry.bounds`：几何局部包围盒（截面宽高，不是杆长）。

p304 验收逐形状断言这两个字段，而不是只读 `profile.pointCount`。

## 4. 窄屏 / 触屏：选项卡条横滚 + 折叠按钮贴右缘

实测旧样式在 560px 下：选项卡条 `overflow: hidden`，最后一个「工具」页签被
裁到视口外、折叠按钮被挤出屏幕（"看不见 = 不存在"）。修复（`bio-ui`
`RIBBON_STYLES`）：

- `.bio-shell-ribbon-tabs` 改为 `overflow-x: auto` + 细滚动条 +
  `overscroll-behavior-x: contain`：页签放不下时**选项卡条自己横滚**，不再裁掉；
- 折叠按钮 `position: sticky; right: 0` + 不透明底色：横滚时钉在右缘，仍是
  常驻控件（不用绝对定位，避免脱离 flex 流盖住最后一个页签）；
- 按钮 `touch-action: manipulation` + `-webkit-touch-callout: none`：触屏
  长按不再弹 callout / 双击缩放，同时不阻断横向滚动；
- 内容区原有 `bio-scroll-x`（整条按钮组横滚）+ 组内列优先换列不变：5 个
  「显示荷载」按钮在 900px / 520px 下都能滚到并点击。

## 5. 测试与验收

```bash
pnpm run build
pnpm run typecheck
pnpm run check:styles
node docs/ui-mockups/real/p304-acceptance.mjs
```

### 单元测试

- `packages/bio-plugin-struct/client/load-display-commands.test.js`（13 条）：
  分类/方向纯函数、三个开关独立、工况下拉写 store + 广播、方向白名单、
  下拉禁用原因、中英文案；
- `packages/bio-plugin-struct/client/view-reset.test.js`（4 条）：荷载三开关
  独立 / 同值不 emit、方向白名单、`loadDisplayCaseName` 回退、`resetViewExtras`
  一次 emit 清附加显示且**不动选择 / 结果数据**；
- `view-commands.test.js`（38 条）：视图页不再有 `struct.view.loads`、新增
  `struct.view.reset`（大按钮 / F4 / 调用视口 `resetView`）；
- `display.test.js`：旧 `showLoads` 偏好迁移成三个分类、新的分开关优先、
  方向过滤坏值回落；
- `bio-ui/src/ribbon.test.ts`（+2 条）：选项卡条横滚样式、折叠按钮 sticky、
  按钮 touch-action / callout。
- 全量：struct client **750/750**、bio-ui **343/343**、workbench client
  **1111/1111**；`build` / `typecheck` / `check:styles` 全 0（新增违规 0）。

### 真机验收（p304）

`p304-acceptance.mjs` 自起演示服务（端口 5450，隔离 `/tmp/p304-*`），夹具含
H（beta=30°）/ 箱 / 圆 / 矩形 + 一块面构件、6 条荷载样式、恒载/风载两条工况。

**94 / 94 PASS，0 pageerror / 0 console error**，覆盖：

- 视图页无总开关、有新大按钮；「显示荷载」组名与 5 条命令；
- 三个开关逐个点：`loadDiagnostics().drawn` 的点/框架/面符号数独立变化；
- 方向过滤：恒载重力（点荷载含水平分量被排除）→ 风载局部轴（框架+面）→
  全局轴（只剩结点力）→ 全部；工况下拉写 store 并广播；
- 刷新持久化：三个开关 + 方向过滤 reload 后仍在；
- 实体：H/箱/圆/矩形真实几何点集 12/8/32/4、包围盒 0.2×0.4 / 0.3×0.5 /
  0.4×0.4、箱形 1 孔、beta 宽高向、i/j 偏移端点；**派生 sectionId 失效 →
  回退文档 sectionId、文档 sectionId 也失效 → 回退截面名**，两种情况下 H 仍是
  12 点轮廓（不是外接盒）；
- 还原视图（大按钮 + F4）：resultView=none、三开关/标签/自重/原始构形关、
  隐藏清空、选择保留、方向过滤保留、相机 fit all（距离 + target 到包围盒中心）；
- 窄屏：900px 五个按钮可达可点；520px 选项卡条横滚到「工具」、折叠按钮在
  视口内、还原视图与显示面荷载都能滚到；触屏 touch-action / user-select /
  callout 规则；
- 0 pageerror / 0 console error。

截图（运行时生成，不入库）：`/tmp/p304-01-load-display.png`、
`p304-02-reset.png`、`p304-03-solid-sections.png`、`p304-04-narrow.png`。

### 回归

`p235` 72/72、`p282` 86/86、`p290` 67/67、`p296` 111/111 全 PASS，
日志已刷新到各 `*-verify-log.txt`。

## 6. 边界与待决策

- **荷载工况与结果工况是同一个 `caseName`**：在荷载页切工况会同时切结果视图
  的当前工况（与结果页「工况」下拉是同一份状态，两个下拉不会分叉）。若将来
  需要"只预览某工况荷载、不动结果"，需要新增独立的 `loadPreviewCase` 状态并
  明确两者优先级——本轮未做，因为会增加第二个"当前工况"概念。
- **方向过滤对结点荷载是派生口径**（按全局力分量归类），不是内核字段；
  只有力矩的结点荷载在指定方向下会被排除（`all` 下仍画）。
- **`temperature` 荷载没有箭头**：以约束应变参与求解，不进入三分类。
- **还原视图清隐藏构件 / 信息标签**是按"回到原始结构"的语义做的裁决；若用户
  希望保留隐藏集合，需要改成"只清结果层+荷载"。
- **实体模式仍是每根构件一个 Mesh**（不合并 InstancedMesh）；点线模式才是
  10 万构件的默认路径。P290 的分段常截面 / `composite` 降级等既有边界不变。
- **触屏只验证了 CSS 行为**（Chromium 桌面 + 窄视口 + computed style），没有
  在真实触屏硬件上做长按手势测试。
- 窄屏下品牌字标与页签一起横滚（不固定）；折叠按钮固定。若要求品牌固定，
  需要把选项卡条拆成"固定区 + 滚动区"两段结构。
- 历史存档脚本 `p60` / `p139` 仍断言已被删除的 `struct.view.loads` 命令；
  它们不在回归清单、按 README 的"历史存档不随主线维护"，本轮未改。
  当前行为的验收以 `p304-acceptance.mjs` 为准。
