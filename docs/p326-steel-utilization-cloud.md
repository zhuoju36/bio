# P326：钢构件 D/C 应力比三维云图（通用结果云图）

> 分支 `feat-steel-utilization-cloud`（基于 main `e812d8e1`）。目标：把钢构件
> 设计结果的 **包络最大 D/C** 在三维视口里按数值着色成云图，像位移结果一样
> 带色条/图例/切换/悬停/选中值，同时保持**基础结构包与钢结构插件解耦**。

## 1. 为什么不是"基础视口读 /api/steel"

如果基础视口直接读钢结构接口：

- 禁用钢插件后基础包要么 404、要么留一个永远没有数据的入口；
- 基础结构包无法在没有钢结构的工程/部署里独立发布；
- 以后混凝土、木结构、组合结构都要再改一次基础视口。

所以依赖方向是**反的**：钢插件向基础侧注册一个通用 provider，基础视口只认
通用契约。禁用钢插件 → 客户端模块不加载 → provider 消失 → 基础视口回到
普通构件色（真机验收 P326-08 已覆盖）。

```
bio-plugin-steel-design/client/result-color.js
        │  registerResultColorProvider({ id, label, get(context) })
        ▼
bio-plugin-struct/client/result-color.js  ← 基础视口 / 功能区命令注册器
        │  {min, max, values:Map<memberId,number>, legend, visible, details?}
        ▼
bio-plugin-struct/client/viewport.js     ← 顶点色 / 色条 / 悬停 / 选中
```

跨插件只 import **基础公开客户端模块** `../bio-plugin-struct/result-color.js`
（浏览器里解析到同一个 `/plugins/bio-plugin-struct/result-color.js`，与
`units.js` 是同一个模块实例 = 同一个注册表）。基础 6 个包的 `src/` 与
`client/` 都不 import 钢插件（验收脚本扫描，含 client 目录）。

## 2. 基础侧：`client/result-color.js`（公开 API）

| 导出 | 作用 |
|---|---|
| `registerResultColorProvider(provider)` | 注册，返回幂等注销函数；id 重复/契约不合法抛错 |
| `listResultColorProviders()` / `getResultColorProvider(id)` | 按 `order` + 注册顺序列出 / 按 id 取 |
| `subscribeResultColorProviders(listener)` | 注册/注销/数据通知；视口据此重画 |
| `notifyResultColorProvidersChanged(id)` | provider 数据变了（异步拉取完成/清空）；版本 +1 |
| `resultColorRevision(id)` | provider 数据版本（视口云图签名用，避免每次 sync 重画） |
| `resolveResultColorPayload(provider, context)` | `provider.get(context)` → 归一化 payload；异常按 null |
| `normalizeResultColorPayload(raw)` / `createResultColorPayload(input)` | 归一化 / provider 一次建好后原样复用 |
| `resultColorColor(value, payload)` | 数值 → 线性 RGB（通用视图沿用位移/内力色阶；`palette: 'utilization'` 走固定 0–1 绿→黄→红色阶） |
| `utilizationColor(value)` / `utilizationTone(value)` / `utilizationTicks()` | **D/C 统一工程口径**（P337）：0 绿、0.5 黄、1 红、>1 夹到红；表格/图表三态；固定刻度 0/0.5/1 |

provider 契约：

```js
{
  id: 'steel-utilization',
  label: '钢结构 D/C 利用率',       // 字符串或 () => string
  group: '钢结构',                  // 可选
  unit: 'D/C',                      // 可选，提示用
  order: 40,                        // 可选，功能区排序
  emptyHint: '…',                   // 可选，没有结果时的可操作提示
  get(context) {                    // 同步；context = {documentGuid, inputHash, caseName}
    return {
      // P337：D/C 固定 0–1（>1 只夹颜色，数值仍真实）；palette 选专用色阶。
      min: 0, max: 1, palette: 'utilization',
      values: new Map([[3, 0.8672], [4, 0.2044]]),
      legend: { title: '…', ticks: ['0.0000', '0.5000', '1.0000'], note: '…' },
      visible: true,
      details: new Map([[3, { combination: '基本组合', station: 0, checkId: '…' }]]),
    } // 或 null（没有结果 / 已过期）
  },
  formatValue(value) { return value.toFixed(4) }, // 可选，悬停/选中显示
}
```

归一化口径：`values` 接受 Map / 普通对象 / `{memberId,value}[]`；非有限值、
非正整数 id 跳过（**不当 0**）；空结果 → `null`；`min/max` 有限则采用（反了
交换），否则按 values 自适应；`max <= min` → `degenerate`；`palette` 只认
`'utilization'`（未知值回落通用色阶）；`legend.ticks` 由 provider 按**小到大**
给（基础侧翻成色条的上→下），缺省按 3 档现算。D/C provider 必须给
`min:0,max:1,palette:'utilization'`——P337 起不允许再按本次最大 D/C 自适应。

## 3. 基础侧：视口叠加

`RESULT_VIEWS` 新增 `resultColor`（与变形/内力/框架应力/云图/振型同一份
白名单，天然互斥）。功能区「结果 → 结果云图」组按注册表**动态**生成按钮
（`struct.result.color.<providerId>`）；没有 provider 时组和按钮都不存在。

- **着色**：把 provider 的 `values` 当作构件级标量，复用既有 `wire.js` 的云图
  顶点色通道（一个 `LineSegments` 批次）与实体模式的 `paintUtilization`；
  色阶范围就是 payload 的 `min/max`；D/C provider 传 `palette:'utilization'`
  时走**固定 0–1 绿→黄→红**色阶（通用视图仍是蓝→绿→黄→红），`>1` 由
  `utilizationColor` 夹到红端。
- **色条**：provider 的 `legend.title/ticks/note` 进右缘竖直色条；缺少 ticks
  时用 `formatReadout` 现算 3 档。退化范围不画云图、给出说明，不用中性色
  冒充"按值着色"。
- **悬停/选中**：悬停复用左下角读数第二行显示 `构件 #n · 钢结构 D/C 利用率
  0.8672 · 基本组合 · 站 0 · 条文`；选中时同一信息进左下角提示区。
- **过期/无结果**：每个 `sync` 只问一次 provider；`null` / `visible:false` /
  退化范围都会**清空**云图与色条，`get` 抛异常也按 null（坏插件不能把旧
  云图留在画面上）。
- **退出恢复**：切到其它结果视图或「还原视图」时清空 `cloudValues` 并就地
  重写顶点色（不重建几何），构件回到默认色。
- **性能**：点线模式整场仍是 **1 个构件批次**，provider 数据变化只重写
  `Float32Array` 顶点色；色图签名 = 值范围 + 来源 + provider 数据版本 +
  求解 inputHash，静态数据下不会每次 `sync` 白重画。真机 1281 根构件从点击
  到云图就绪 753 ms（P326-09）。
- **生命周期**：provider 注销时（插件禁用/重载）基础侧清掉当前选择并回到
  原始模型；功能区下一次 `sync` 注销对应按钮。

## 4. 钢插件：`client/result-color.js`

- 注册 `steel-utilization` provider，`get` 返回每根构件的**包络最大
  `governing.dc`**（控制组合/控制站/条文进 `details`）。
- **过期判定**：同时比对 `documentGuid` 与求解 `inputHash`；服务端
  `result === null` / `resultStale` 也返回 null。换文档、重新求解、改材料后
  都不会拿旧 D/C 着色（真机验收 P326-07）。
- 异步数据只在注册时与 `bio:steel-changed` / `bio:struct-solved` /
  `bio:struct-set-case` / `bio:document-replaced` 事件到达时拉取；拉取失败
  **清空**缓存而不是保留旧值。
- 首版**按构件、不按站/单元**；面/体块不在一维框架验算范围内，没有值，
  基础视口保留原色并提示「面/体块不参与按构件的结果云图」。
- 色阶固定 `[0, 1]`（P337 用户口径：0 绿 / 0.5 黄 / 1 红，>1 夹到红；绝对
  位置比 min–max 拉伸更有工程意义）；刻度固定 0/0.5/1，真实最大 D/C 只进
  脚注与数值显示，不参与色阶范围。

## 5. 测试与验收

单测（Node，无 three / DOM）：

- `packages/bio-plugin-struct/client/result-color.test.js`：注册/注销/重复 id/
  订阅/数据版本；Map/对象/数组归一化与坏值过滤；范围（显式/交换/自适应/
  退化）；legend/visible/details；provider 抛异常；颜色映射边界与 NaN；
  `createResultColorPayload` 原样复用（不重复建 Map）。
- `packages/bio-plugin-steel-design/client/result-color.test.js`：D/C 包络、
  details、跳过面/坏值、无结果/过期 null、documentGuid/inputHash 比对、
  失败清空、事件去重、注册表注销。
- `packages/bio-plugin-struct/client/loads.test.js`：`RESULT_VIEWS` /
  `hasResultOverlay` 覆盖 `resultColor`。

真机验收：`docs/ui-mockups/real/p326-acceptance.mjs`（82 断言，日志
`p326-verify-log.txt`，截图 `p326-01…05`）：

1. 基础 6 包（src + client）无 steel-design import；provider 注册；
2. 结果页动态出现「结果云图」组与钢 D/C 按钮；未验算不画假云图；
3. 求解 + 验算后 3 根构件按 D/C 着色（顶点色互不相同）、色条标题/最大 D/C、
   1 个线框批次、悬停读数、选中值；
4. 与位移视图互斥切换；「还原视图」后顶点色恢复**按类型默认色**（P334 起
   原始结构视图按类型上色，不再是单一灰蓝）；
5. 改材料 E → 第二次求解 → 钢结果过期 → 不拿旧值着色；重新验算恢复；
6. 禁用钢插件 → 页签/命令/provider 全部消失、基础视口正常；重新启用恢复；
7. 1281 根钢构件：753 ms 出云图、1 个批次、颜色分层、色条可见；0 pageerror /
   0 console error。

回归：p235 / p273 / p296 / p313 / p315（日志见报告）。

## 6. 已知限制（如实记录）

- **实体模式**沿用既有应力云图路径：`paintUtilization` 为每根构件克隆一份
  几何（不共享截面几何），10000 构件时请用点线模式（默认）——点线路径才是
  "一个批次 + 就地改色"的性能契约。
- 首版 provider 只有钢结构 D/C 一个；混凝土/组合结构可复用同一 API。
- 色条刻度由 provider 给（D/C 4 位小数）；不同 provider 的量纲不同时不能
  横向比较数值，只共享"低→高"的色阶语义。
- D/C 云图不参与**面/体块**（钢结构设计只验算一维框架构件）。
- 没有做"按站渐变"：`values` 是构件级标量，首版按构件着色。
- 禁用插件后视图回到原始模型（不保留一个没有数据源的空云图）。

## 7. 回归结果（本分支真机）

| 回归 | 结果 | 说明 |
|---|---|---|
| p235 | 73/73 PASS | 底栏 dock / 命令 / AI 自动应用（arch-scheme，假模型） |
| p273 | 91/92（1 FAIL） | 唯一失败是既有「KV-Cache 优化」断言，与本功能无关（未改 AI 上下文） |
| p313 | 71/71 PASS | 结构设计 12 项 Ribbon / 视口 / 右栏改进 |
| p296 | 原始脚本在「首选项对话框」超时 | **既有测试漂移**：P318（`fafdd71c`，早于 main `e812d8e1`）已把钢插件对话框迁到平台 `.bio-dialog` 壳，脚本仍在等 `.bio-steel-dialog/.bio-steel-foot/.bio-steel-close`；按 P318 选择器打补丁后 **114/114 PASS** |
| p315 | 原始脚本在「运行后结果对话框」超时 | 同一原因（等 `.bio-steel-mask/.bio-steel-close`）；按 P318 选择器打补丁后 **72/72 PASS** |

p296/p315 的既有 verify-log 提交于 21:23，P318 对话框壳迁移提交于 21:33，本分支
未改 `bio-plugin-steel-design/client/ui.js` / `dialogs.js` / `bio-ui/dialog-shell.ts`，
因此这两个失败与 P326 无关。本报告不修改它们的验收脚本（避免把既有漂移混进本
功能提交）。

另外：本分支 `pnpm run build`、`pnpm run typecheck`、`pnpm run check:styles`
均为 0（typecheck 里含 brand / 节点措辞 / 测试 tsconfig / 原生打包 / 设计 token
自检）。
