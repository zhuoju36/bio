# P331：钢 / 混凝土 D/C 云图进三维视口

> 分支 `fix-dc-cloud-3d`（基于 main `f254fd8a`）。用户反馈：钢结构设计与混凝土
> 设计的「D/C 云图」按钮仍然只打开二维投影对话框，没有切到三维结果视图。
> 本任务补齐**基础侧公开的结果视图切换 API**、**混凝土 provider**，并把专业
> 插件的云图/运行入口接到服务端设计状态上（无结果/过期时禁用）。

## 1. 现状与目标

P326 已经有通用结果云图注册表（`bio-plugin-struct/client/result-color.js`）和
三维 `resultColor` 视图，基础「结果」页也会按 provider 动态生成按钮。但：

- 钢插件 Ribbon 的 `steel.cloud` 仍走 `showResults(api, 'cloud')`；
- 混凝土插件只探测 `api.resultColorProviders`（宿主没有这个键），`concrete.dc`
  provider 从未真正注册；
- 专业插件拿不到"切到三维结果视图"的公开入口（不能 import 基础 store）。

目标：两个专业插件的「D/C 云图」优先切三维 `resultColor`，旧宿主/不可用时才
回退原对话框；同时「运行验算」「D/C 云图」按服务端设计状态禁用。

## 2. 基础侧：`api.structResultView`（不暴露 store）

`bio-plugin-struct/client/result-view-api.js` 提供纯逻辑，`client/index.js` 在
`apply()` 里把实例挂到宿主 facade：

```js
api.structResultView = {
  open(providerId) { … }, // 校验 provider 已注册 → setResultColorProvider + setResultView('resultColor') → boolean
  list() { … },           // [{ id, label, group, unit }]，按功能区顺序
}
```

约束：

- **只暴露两个动作**，不暴露 store/视口；专业插件不需要知道内部状态。
- `open` 只认已注册 provider；未注册/坏参数/切换异常返回 `false` 且不改状态。
- `installStructResultViewApi` 只在键仍归自己时删除；重复卸载安全。
- 基础包仍不 import 任何专业插件；禁用专业插件后 provider 注销（P326 已有
  订阅逻辑会清掉当前选择并让「结果云图」按钮/组消失）。

## 3. 钢 / 混凝土客户端

### 3.1 云图按钮

`steel.cloud` / `concrete.cloud` → `switchToCloudView(api, providerId)`：

- `api.structResultView.open(id) === true` → 三维视口着色，平台 toast
  「已切换三维 D/C 云图」；
- 旧宿主没有该 API / provider 未注册 / 调用抛错 → 返回 `false`，调用方打开
  原来的结果对话框（旧宿主兼容）。对话框里的「D/C 云图」页签保留。
- 分支逻辑在 `client/cloud-view.js`，Node 单测钉住（不依赖 DOM）。

### 3.2 混凝土 provider

`packages/bio-plugin-concrete-design/client/result-color.js` 注册
`concrete.dc`：

- 只读 `GET /api/concrete/state`；`resultStale` / 无结果 / 读取失败 → `null`；
- 复用 `logic.js` 的 `memberGoverningRows`，**每构件控制 D/C** 进 `values`；
  `details` 带控制组合/站/判据/条文；
- `get(context)` 逐项比对 `documentGuid` 与求解 `inputHash`，任一不同 → `null`；
- 事件 `bio:concrete-changed` / `bio:struct-solved` / `bio:document-replaced`
  重拉；拉取失败清空缓存；
- Node 解析桥 `bio-plugin-struct/result-color.js` 把浏览器公开模块转回
  `packages/bio-plugin-struct/client/result-color.js`（与钢插件同一约定）。

### 3.3 运行验算 / 云图禁用态

两个插件共用同构的 `client/command-state.js`：

- 服务端 `GET /api/{steel,concrete}/state` 新增 `analysisReady`：
  `analysis.result()` 存在（工作台已做 inputHash 过期判定）。
- 「运行验算」`enabled = analysisReady === true`；否则 tooltip
  「请先完成结构求解」。
- 「D/C 云图」`enabled = result != null && resultStale !== true`；否则
  「请先运行验算」或「验算结果已过期，请重新运行验算」。
- 缓存监听求解/文档替换/设计参数变化/验算完成事件，重拉后
  `api.shell.ribbon.refresh()`，禁用态实时更新；读取失败退回禁用（不拿未知
  状态放行）。
- **运行验算直接开始**：不再自动打开结果对话框。成功由既有 `run*Design`
  给摘要 toast，失败给错误 toast；明细从「结果表」入口看。

### 3.4 混凝土结果也按设计参数过期

P327 首版只按 `inputHash` 判过期，改保护层/配筋率/D-C 限值/设计组不会让旧结果
失效。P331 给混凝土补上与钢同构的 `designKey`（sidecar 三层参数 + 文档材料/
截面/构件），参数变化后 `result = null`、`resultStale = true`，云图随即禁用。

## 4. 测试与验收

单测（`node --test`）：

- `bio-plugin-struct/client/result-view-api.test.js`：open 先选后切、未注册/
  坏参数/异常不改状态、list 纯数据、facade 挂载/卸载；
- `bio-plugin-concrete-design/client/result-color.test.js`：D/C 包络、details、
  跳过坏值、无结果/过期 null、documentGuid/inputHash 比对、失败清空、事件去重、
  注册表注销；
- 两个插件的 `command-state.test.js` / `cloud-view.test.js`：禁用文案、事件重拉、
  旧宿主回退分支；
- 服务测试补 `analysisReady` / 参数变化过期断言。

真机验收 `docs/ui-mockups/real/p331-acceptance.mjs`（80 断言，日志
`p331-verify-log.txt`，截图 `p331-01-steel-cloud.png` / `p331-02-concrete-cloud.png`）：

1. 基础包（src + client）无 steel/concrete import；两个 provider 注册；
2. 未求解：两个「运行验算」禁用，两个「D/C 云图」禁用（文案可读）；
3. 求解后：运行验算可用、云图仍禁用；
4. 运行验算：直接开始、无结果对话框、成功 toast；云图变可用；
5. 点云图：三维 `resultColor`、provider 命中、色条标题/范围、1 个线框批次、
   无对话框；
6. 改设计参数：结果过期 → 云图重新禁用（提示过期）→ 重跑恢复；
7. 混凝土同口径（含 `concrete.dc` 三维云图）；
8. 禁用混凝土/钢插件：provider、页签、命令消失，基础视口正常；重新启用恢复；
9. 0 pageerror / 0 console error。

回归（真机）：

| 回归 | 结果 | 备注 |
|---|---|---|
| p331 | 80/80 PASS | 本任务 |
| p326 | 84/84 PASS | 补「禁用钢后混凝土 provider 仍在」断言 |
| p327 | 127/127 PASS（0.1.10 重跑） | 运行不再弹对话框；云图改三维；旧云图页签仍验证 |
| p296 | 125/125 PASS | 运行不再弹框；运行后手动开结果表；按 P324/P329 虚拟表 `aria-rowcount` 断言 |
| p315 | 73/73 PASS | 运行不再弹框；结果表选择器改用平台表格 |
| p313 | 71/71 PASS | 未改 |
| p235 | 73/73 PASS | 未改 |

`pnpm run build` / `pnpm run typecheck` / `pnpm run check:styles` /
`pnpm run check:ai-tools` 均为 0。

## 5. 已知限制 / 风险

- 三维云图仍**按构件**取控制 D/C，不按站/单元渐变；面/体块不参与。
- 旧宿主（没有 `api.structResultView`）只能回退对话框；P331 没有模拟旧宿主的
  真机回归，回退分支由 `cloud-view.test.js` 单测覆盖。
- 节点按「运行验算只读最近一次求解」的既有约束：`analysisReady` 只看
  `analysis.result()`，不覆盖"有结果但设计参数不适用"的其它拒绝原因（服务端
  `run` 仍会返回可操作错误）。
- 参数变化的过期判定依赖插件在参数写盘后派发的 `bio:{steel,concrete}-changed`
  （既有对话框/API 已覆盖）；绕过插件直接改 sidecar 文件不会触发前端刷新，
  但下次读 state 仍会按 `designKey` 判定过期。
- p296/p315 的改动包含 P331 之外的既有测试漂移修正（对话框壳/虚拟表），已在
  验收脚本中如实注明。
