# P301：三维 CAD 交互/性能修复（选择高亮、框选、删除、DXF、等分、实体、SDF、跨平面捕捉）

> 分支 `fix-cad3d-interaction`，基线 `a9874d3a`（main）。本文件只记录**实测**与
> 本轮真正落地的改动；没复现/没修的部分写在「未复现 / 边界」一节，不用文字补数。
>
> 真机验收：`p301-acceptance.mjs`（65/65 PASS，日志 `p301-verify-log.txt`）；
> 交互基准：`p301-benchmark.mjs`（同页同夹具，只换覆盖层源码）。

## 1. 问题来源

P295 把视口渲染从「每条曲线一个 three 对象」改成合批后，**帧成本**降下来了，
但选择/框选/删除仍然慢，且大文档里点选后要等很久才看到高亮。用户侧 7 个 bug：

1. 框选、取消选择很慢；删除后刷新也慢；
2. 选中对象没有高亮，取消后高亮不消失；
3. UI 导入 DXF 报 `/api/geo/import-dxf` 不存在；
4. 定数等分报「未知的曲线内核操作：divide」；
5. 无法选中实体（solid）；
6. SDF 对象没有显示、也不可选中；
7. 设置工作平面后，捕捉不到不在该平面上的曲线端点/点对象。

## 2. 度量口径（不伪造 FPS）

`p301-benchmark.mjs` 与 P295 基准**共用** `/bench-curves.html` 与确定性夹具，
只把覆盖层源码在「基线 checkout / 本分支」之间切换。新增交互场景测：

- `selectOne/clearOne`：会话选中变化 → 覆盖层响应（同步墙钟）；
- `selectAll/clearAll`：1000/10000/100000 全选/清空；
- `detect*`：只跑框选命中检测、不写回选择；
- `框选*`：框选检测 + 把命中 id 写回会话（产品真实链路）；
- `deleteOne/restoreOne`：文档引用变化 → 覆盖层稳定（真实删除/恢复）；
- `rebuild`/`fullRebuildCount`：全量重建次数。

没有测真实 GPU FPS；本机 headless Chromium 只有 SwiftShader，FPS 数字没有参考
价值。报告只写覆盖层/交互的 CPU 墙钟与重建次数。

## 3. 基准结果（100 000 曲线，280 748 段）

同页同夹具，基线 `a9874d3a` vs 本分支：

| 指标 | 基线 | 本分支 | 变化 |
|---|---|---|---|
| rebuild | 1220 ms | 1111 ms | 基本持平（框选索引构建摊进重建） |
| 单选 / 取消 | <0.1 ms | <0.1 ms | 保持（只改顶点色/材质） |
| 全选 / 清空 | 116 / 79 ms | 144 / 71 ms | 同一量级（覆盖层顶点色写入） |
| 框选检测（局部 48 px） | 484 ms | **239 ms** | −51% |
| 框选（局部，含写回选择） | 532 ms | **185 ms** | −65% |
| 框选检测（半屏） | 305 ms | **195 ms** | −36% |
| 框选检测（全屏） | 142 ms | **27 ms** | −81% |
| 框选（全屏，含写回选择） | 156 ms | 120 ms | −23% |
| **删除 1 条** | **485 ms** | **28 ms** | **−94%** |
| 恢复（undo） | 533 ms | 708 ms | 变慢：恢复必须全量重建（正确性优先） |

1000 / 10000 曲线同样有收益（删除 10 ms/46 ms → 0.8 ms/2.3 ms；框选局部
9.7 ms/55.6 ms → 9.2 ms/26.4 ms），完整数字见
`p301-bench-after.json` / `p301-bench-baseline.json`。

**产品级**（真实命令/面板/功能区，不只是覆盖层）全选 10 000 对象：
基线 29.1 s → 本分支 0.18 s（同一页面、同一夹具实测）。根因不是合批，而是
`findObject` 每查一次都线性扫 `document.objects`：功能区 100 条命令各自
`selectedObjects(state)`，10 000 选择 = O(n²)。

产品级 100 000 曲线（真实页面，本分支）：

| 操作 | 耗时 | 结果 |
|---|---|---|
| 单选 / 取消 | 171 / 116 ms | 选中 1 条，`lastSelectionUpdates=1`、无全量重建 |
| 全选 100 000 | 1.41 s | 选中 100 000（旧实现按 O(n²) 推算为分钟级） |
| 清空选择 | 200 ms | 选中 0 |
| 框选（局部 48 px） | 161 ms | 命中 12 条 |
| 删除 1 条 | 973 ms（含 HTTP + 100 000 对象文档序列化） | `dirtyUpdateCount+1`、`fullRebuildCount` 不变、拾取代理 1568 不变 |

## 4. 修复

### 4.1 选择：对象 id 索引（`client/geo-model.js`）

`findObject(document, id)` 对 ≥64 对象的文档按 `document.objects` 数组建
`Map<id, object>`（WeakMap 缓存，数组替换自动失效；长度变化重建）。客户端文档
是**整体替换**的只读数据，缓存与 `findObject` 语义一致（重复 id 保留第一个，
与原 `Array.find` 相同）。

同时把热点直接 `objects.find` 换成 `findObject`：`geo-session.isSelectable`、
`geo-commands.selectedObject(s)`、`geo-block-commands.selectedObjects`、
`geo-filter`、`geo-browser`、`geo-panel` 的选中摘要。

`geo-browser` 另加选择快路径：文档/页签/搜索/筛选都没变时只更新行的
`is-selected`，不重建整棵模型树。

### 4.2 框选：批量投影索引（`client/geo-select.js` + `geo-viewport.js`）

文档重建时按**文档顺序**建 `boxIndex`：曲线直接引用合批计划里的扁平坐标
（不重新采样、不复制），点用位置，曲面/网格/块/注释用一次 `objectOutline`。
框选只在索引上投影：

- 局部框：只投影/判定索引条目，不再对 10 万条曲线逐条 `sampleCurveObject`
  并分配轮廓；
- 交叉选择在第一个“点在框内”处提前命中，剩余点只验 `clipW > 0`（保持旧实现
  “相机后方点整条跳过”的语义，不把跨界对象误选进来）；
- 屏幕坐标写进复用 `Float64Array`，避免每点一个临时对象把 GC 拖成主成本；
- 小文档（<256 曲线 / <128 点）仍走原来的 `selectInRect`，行为逐像素一致。

删除对象时同步从 `boxIndex` 移除，避免框到已删 id。

### 4.3 删除：只脏更新受影响分块（`geo-session` + `geo-curve-batch` + `viewport`）

- `geoSession` 在成功删除后给快照一个 `lastMutation = {kind:'delete', ids}`；
  `load/undo/update/脚本（混合 op）` 都会把它清空。纯删除脚本也带提示。
- 视口看到删除提示且被删对象都在合批几何里时，走
  `applyIncrementalDelete`：把记录标 `removed`、段压成零长度并涂背景色，
  只上传受影响分块的 `position/color`；同时更新渲染摘要、框选索引、Gumball。
- 拾取（`resolveBatchIntersection`）与选中（`updateSelection/syncStyles`）跳过
  `removed` 记录，所以删掉的对象不可见也不可选。
- 注释/块/曲面/网格有独立 three 对象，仍走整层重建（正确性优先）。
- **修复跨文档陈旧合批代理**：切到小文档/空文档时原来只 `clearOverlay()`，
  `curveBatch` 的拾取代理还留在内存，`pickAt` 会把它们并进射线目标，导致空
  文档里点出旧 `cv-1`。现在小文档分支显式 `disposeBatches()`。

### 4.4 SDF：显示、fit、可选中（`geo-sdf-dialogs` + `geo-viewport` + `index`）

- 建/组合/变换 SDF 后**自动预览**；失败把内核原文 warn 出来（例如单独平面
  不能出网格），不伪造几何。
- 预览网格参与「缩放全图」（`addBoundsProvider`），在别的视图建的 SDF 按
  fit 也能找到。
- 预览网格进入 `pickAt`：userData 记 `bioSdfObjectId`，命中返回
  `{kind:'sdf'}`；`handleGeoPick` 直接选中 SDF 会话对象并清掉旧文档选择。
  选中时预览材质换 `colors.selected`；`sdfPreviewInfo()` 增加 `selected`。
- 拾取优先级：点 > 线 > 面 > 网格/SDF；文档曲线压过 SDF 预览，符合“看得见
  的线在前面”的直觉。

### 4.5 DXF 503/404 文案（`geo-session`）

- 最新代码 + arch-scheme 上 `/api/geo/import-dxf` 正常（有效 DXF 200、坏文件
  400、无 wasm 503 `dxf-module-missing`）。复测 5199 的 `geo-disabled` 是
  profile/旧进程问题，不是路由缺失。
- 客户端对旧服务端 404（`geo-unknown-route`）的 DXF 端点换成可操作说明：
  “服务端没有 /api/geo/import-dxf（可能仍是 P294 之前的旧版本）…请重启演示服务”；
  503 的 draft wasm 文案原样透出（含 `DXF_MODULE` 配置步骤），不再显示
  “接口不存在”。

### 4.6 等分（P298/P301）

`client/geo-curve-session.js` 的 `GEO_CURVE_ENDPOINTS.divide` →
`POST /api/geo/curve/divide` → `resolveGeoCurveRoute('divide')` →
`dispatchGeoCurveAction('divide')` → `kernel.divideGeoCurve` → worker
`divideGeoCurve` 全链路在最新代码上已一致；实测 UI 定数等分 4 段落 4 个点。
新增一条**跨层契约测试**（`examples/bio-demo-web/src/geo-api.test.ts`）：端点
字符串、路由 action、dispatch 到内核方法必须同名；任何一处改名都会失败。

## 5. 未复现 / 边界（如实）

1. **「选中没有高亮 / 取消不消失」在本环境未能复现**：小文档逐对象路径（点/
   线/圆/面/网格）与 10000 曲线合批路径都用 `objectVisual()` 读过材质/顶点色：
   选中变为 `#ffb454`、取消恢复基色；SDF/实体高亮见 4.4/验收。最可能的用户
   体感来自两处：10 000 对象全选要等 29 s（已修到 0.18 s），以及 SDF 预览
   当时根本不进拾取/不跟选中态（已修）。如果用户在其它机器仍能复现，请附
   `batchInfo()`/`objectVisual(id)` 输出。
2. **实体（solid）无法选中在本环境未复现**：wasm 后端、arch-scheme、
   `solidSession.create('box')` → `pickBodyAt` 命中 body-1 → 单击
   `brepState().selectedBodyIds` 为 `['body-1']` → Esc 清空；验收脚本每次真机
   跑一遍。STEP 导入/多体/显示模式未覆盖所有组合；如仍在用户环境失败，请附
   `brepState()`、`viewport.brepObjectCount()` 与 `pickBodyAt(x,y)` 结果。
3. **跨平面捕捉未复现**：设 Front 工作平面后，屏幕候选仍是全类型；实测能捕捉
   `y=5` 的点与 `y=5,z=2` 的曲线端点，落点保留世界坐标（只有空白处落点用
   CPlane 投影）。代码里没有按 CPlane 过滤捕捉候选的路径，因此本轮不改行为，
   只把它写进真机验收（⑨）。
4. **框选框大小影响**：局部框（稀疏区域）收益约 2–3 倍；全屏交叉框因为命中
   很快，基线本来就便宜，收益小。索引构建摊进 rebuild，重建时间基本持平。
5. **undo 恢复变慢**：恢复必须重建全部合批几何（不能把删掉的段“猜”回来），
   10 万曲线 0.7 s 级；这是正确性优先的取舍。
6. **5199 需要人工重启/切 profile**：本次复测时 5199 跑的是 `struct` profile
   （`/api/geo/*` 全部 `geo-disabled`），不是 arch-scheme；DXF/等分的旧报错
   来自旧服务端进程。合并后需重启 5199 并在 UI 切到「建筑方案/三维建模」再测。

## 6. 验收与回归

- `p301-acceptance.mjs`：**65/65 PASS**（高亮、10000 全选/框选/删除、DXF
  200/400/503、UI 503 toast、divide、实体拾取、SDF 显示/fit/选中/转网格、
  跨平面捕捉、0 pageerror）。
- `packages/bio-plugin-cad3d` 客户端单测：1130/1130。
- `examples/bio-demo-web` 的 `geo-api.test.ts`：80/80（含新增 divide 契约）。
- 真机回归：p235 72/72、p236 70/70、p289 105/105、p295 54/54、p297 126/126、
  p298 84/84、p136 39/39。
- `pnpm run build` / `pnpm run typecheck` / `pnpm run check:styles`：见交付记录
  （0）。

## 7. 复现

```bash
pnpm run build

# 交互基准（1000/10000/100000，选择/框选/删除）
node docs/ui-mockups/real/p301-benchmark.mjs                 # after
P301_LABEL=baseline P301_BASELINE_REPO=/tmp/p301-base \
  node docs/ui-mockups/real/p301-benchmark.mjs               # 基线 a9874d3a

# 真机验收（65 断言；自起 2 个服务：有/无 DXF wasm）
node docs/ui-mockups/real/p301-acceptance.mjs
```
