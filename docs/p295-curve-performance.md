# P295：10 万曲线的显示 / 拾取性能

> 分支 `feat-curve-performance`，基线 `d82fa6a3`（main）。本文件只记录**实测**
> 与本轮真正落地的东西；未做到的写在「未达标 / 边界」一节，不用文字补数。
>
> 真机基准：`docs/ui-mockups/real/p295-benchmark.mjs` + `/bench-curves.html`；
> 结果 JSON：`p295-bench-baseline.json` / `p295-bench-after.json`；
> 真机验收：`p295-acceptance.mjs`（53/53 PASS，日志 `p295-verify-log.txt`）。

## 1. 问题

`geo-viewport` 原来**每条曲线**建一个 `BufferGeometry` + `Material` +
`Line`/`LineSegments`，并各自进 `pickables`：

- 10 万条 line/polyline（实测 280 748 段）→ **97 413 次 draw call**（部分被视锥
  剔除）、97 413 份几何；
- 任何会话变更（选择、锁定、隐藏、控制点拖动）都 `clearOverlay()` 整层重建；
- `rebuild()` 里还对整份文档预生成一遍捕捉候选（10 万曲线即一次全量采样）；
- 一次拾取要遍历 97 413 个对象的包围球 + 逐段测距。

## 2. 基准（同页同夹具，只换覆盖层源码）

`bench-curves.html` 直接 import 产品同一份 `createGeoViewportOverlay`，用真实
`WebGLRenderer` 画页面内合成的确定性文档；会话是桩，所以测的就是覆盖层
（`buildDrawData` + 几何构建 + 拾取 + 重建），不含产品外壳/网络。

对照组用 `git worktree add /tmp/p295-base d82fa6a3`，基准脚本以静态服务把
`/plugins/bio-plugin-cad3d/*` 指向基线 checkout（`P295_BASELINE_REPO`），
页面、夹具、浏览器参数完全相同。

### 场景 1：10 万条 line/polyline

| 指标 | 基线 `d82fa6a3` | 本分支 | 变化 |
|---|---|---|---|
| 曲线 / 段 | 100 000 / 280 748 | 100 000 / 280 748 | 同夹具 |
| 覆盖层 rebuild | 3 937 ms | 1 024 ms | **−74%** |
| draw call（单帧） | 97 413 | **10** | **−99.99%** |
| frame CPU（`renderer.render` 中位数） | 673.3 ms | **0.40 ms** | **−99.94%** |
| 拾取 `pickAt()` 中位数 | 23.65 ms | **4.25 ms** | **−82%** |
| 选中变化（响应耗时） | 21 702 ms | **0.10 ms** | **−99.999%** |
| 场景可绘制对象 | 100 002（Line + LineSegments） | **10**（LineSegments） | — |
| JS heap 增量 | 668.2 MB | **120.3 MB** | −82% |
| 相机变化后重建 | 否 | 否（`fullRebuildCount` 不变） | 保持 |

### 场景 2：5 000 条圆/弧/样条（采样缓存 + LOD）

| 指标 | 基线 | 本分支 |
|---|---|---|
| 覆盖层 rebuild | 375.5 ms | **172 ms** |
| 实际绘制的段数 | 59 398 | **32 294**（LOD 收缩） |
| draw call | 4 872 | **10** |
| frame CPU | 39.7 ms | **0.20 ms** |
| 拾取 | 0.90 ms | **0.75 ms** |
| 选中变化 | 246.1 ms | **<0.1 ms**（计时分辨率内） |

### 关于 FPS（不伪造）

同一台机器上本分支的 `requestAnimationFrame` 窗口是 0.7–3 帧/秒，基线是
1–2 帧/秒——**这个数在本机没有参考价值**：基准跑在 headless Chromium +
SwiftShader（软件光栅），280 748 条线段的光栅化本身就是秒级，而且负载来自
GPU 侧、不在 `renderer.render()` 的 CPU 时间里。所以报告只把
**frame CPU（draw call/状态提交开销）** 当作帧成本口径；真实 GPU 上的 FPS
本轮**没有测到**，不写结论。基准 JSON 里仍保留 `fps`/`fpsFrames` 原始值，
供复现者核对。

## 3. 实现

### 3.1 合批（`client/geo-curve-batch.js`）

- **每段 2 顶点**的扁平布局（共享顶点也复制），第 i 段占顶点 2i/2i+1，
  所以 `Raycaster` 的 `index >> 1` 能 O(1) 反查分块内的 `segment → record`；
- 颜色进**顶点色**：普通/选中/锁定不再靠三份几何，而是一条
  `LineSegments` 的顶点色不同；锁定态按 `color*opacity + background*(1-opacity)`
  预混（画布是固定深色底），避免为逐顶点 alpha 写自定义 shader；
- **空间分块**：按包围盒中心递归二分，最多 8 块；每块一个 `LineSegments`，
  three 的视锥剔除按块工作，draw call 固定为“块数”；
- **拾取代理**：每块再切成 64 段的代理，代理共享同一份顶点数组、只设
  `drawRange` + 手工包围球，不进场景（不产生 draw call），只给
  `Raycaster` 当宽相；一次点击只精测射线穿过的少数代理，而不是整份文档；
- 记录表保留 `id/kind/locked/baseColor`：选中变化只重写受影响记录的顶点色
  （`updateSelection`），**不重建几何、不重建材质**。

### 3.2 视口接入（`client/geo-viewport.js`）

- 阈值：曲线 < 256 条、点 < 128 个时继续走**原有逐对象路径**——小夹具真机
  验收与基线行为逐像素一致；达到阈值才合批；
- `rebuild(snapshot, {force})`：文档引用相同 → **快路径**只刷选择/控制点/
  子对象/Gumball/标注尺寸；文档变化但几何指纹相同（只改锁定/颜色/图层名）
  → 复用分块几何，只 `syncStyles` 重刷颜色；几何变了才重建缓冲；
- 选中着色：合批对象走顶点色，逐对象路径（网格/曲面/块/注释标签）就地改
  材质颜色/透明度/点尺寸；逐面顶点色的多重曲面回退整层重建（数量极少）；
- Gumball 拖拽预览：合批对象没有独立 `Object3D`，改为把受影响对象的段按
  变换矩阵**原位写回位置属性**，松手/取消恢复原始段；
- 文档点合批：普通/选中/锁定用同一份 `Points` + 顶点色（选中靠颜色区分，
  点尺寸统一 7 px；锁定仍灰且点不中）；点拾取同样走 `index → record` 反查；
- 注释：大文档里**引线进合批几何**，文字标签仍是逐 Sprite（一张文字一张
  纹理，无法合批）；小文档保持逐对象。

### 3.3 采样缓存 / LOD / 子像素剔除（`client/geo-model.js`）

- `buildDrawData(document, { curveCache, curveMaxSegments, curveCull })`；
  圆/弧/椭圆/样条/NURBS/trimmed/offset 的采样按 **id + 几何指纹 + 段数**
  缓存（上限 20 000 条），颜色/锁定/图层变化不再让采样失效；
- LOD：按曲线世界半径折算屏幕直径，每 ~6 px 一段，8–64 段（基线固定 64）；
- 子像素剔除：投影直径 < 0.5 px 的**采样曲线**不画；
- 只对“文档对象数 ≥ 256”的文档启用 LOD/剔除，小文档保持 64 段基线口径；
- `rebuild()` 不再预生成整份捕捉候选，改为指针移动时按位置惰性计算
  （`snapProbe`/`updateSnapIndicator` 原有逻辑，口径不变）。

## 4. 行为保持（验收）

`p295-acceptance.mjs` 真机 54/54：

- 小文档 3 条曲线仍 `batched=false`（逐对象路径）；
- 1003 条曲线 → 4 块、60 个拾取代理、单帧 draw call **16**（含网格/坐标轴等
  固定开销）；
- 选中只重写 1 条/2 条记录的顶点色，`fullRebuildCount` 不变；
- 框选（1003 条）、Gumball（中心 + 三轴）、端点捕捉、点选 id 反查仍工作；
- 锁定图层：`planReused=true`（不重建几何），点选返回 `{locked:true}`；
- 隐藏/显示/撤销：可见曲线数 1003↔1002，撤销后恢复；
- 300 个文档点 → 2 个 `Points`，点选仍按“点 > 线”优先级命中；
- 相机变化 `fullRebuildCount` 不变、分块数不变；
- 0 pageerror / 0 非预期 console error / 0 原生 dialog，含“订阅者异常”告警为 0。

## 5. 未达标 / 边界（如实）

1. **真实 GPU 的 FPS 没有测到**：headless 只有 SwiftShader，`fps` 数字不可用；
   本轮以 draw call + frame CPU 作为“帧成本”证据（见 §2）。
2. **相机变化不重算 LOD/剔除**：LOD 在重建时按当时相机计算；缩放后不再
   重采样（这是“相机变化不重建几何”的代价）。极端缩放后请触发一次文档
   变更/重绘才会得到新 LOD。
3. **隐藏/锁定仍会重建合批缓冲**：几何指纹相同（只改锁定/颜色）时复用；
   可见集合变化（隐藏/显示）需要把段从缓冲里拿掉，会重建分块缓冲——但
   **逐对象几何不再重建**，且不再重采样曲线（采样缓存命中）。
4. **锁定透明度是深色底预混**：与原先 `transparent:true, opacity:0.45` 在
   深色画布上的观感一致；如果将来支持浅色/透明画布，需要改回逐顶点 alpha
   或单独材质分桶。
5. **点尺寸统一 7 px**：选中点只靠橙色区分，不再放大到 11 px（合批后单
   `Points` 无法逐点改 size）；锁定点也不再缩小到 5 px。
6. **注释文字仍逐 Sprite**：文字内容不同，无法合批；大文档的引线已合批。
7. **Raycaster 仍是 three 的默认实现**：拾取从 23.65 ms 降到 4.25 ms 靠的是
   分块代理宽相；一次点击 4 ms 在大模型上仍可感知，后续可换空间网格/BVH。

## 6. 回归与门禁

- `pnpm run build`：0；
- `pnpm run typecheck`：0；
- `pnpm run check:styles`：0；
- `packages/bio-plugin-cad3d` 客户端单测：1063/1063；
- 真机回归：p235 / p236 / p289 / p292 / p294（见交付日志，逐条记录 pass 数）。

## 7. 复现

```bash
# 构建
pnpm run build

# 基准（本分支）
P295_LABEL=after node docs/ui-mockups/real/p295-benchmark.mjs

# 基准（基线对照，只换覆盖层源码）
git worktree add /tmp/p295-base d82fa6a3
P295_LABEL=baseline P295_BASELINE_REPO=/tmp/p295-base \
  node docs/ui-mockups/real/p295-benchmark.mjs

# 真机验收
node docs/ui-mockups/real/p295-acceptance.mjs
```

`/bench-curves.html` 不是产品界面；无 WebGL 时页面返回 `skipped:no-webgl`，
验收脚本对 draw call 一项显式 SKIP，不伪造数字。
