# P41 三项 UI 性能优化验收证据

> 真实浏览器（Playwright + 本机 Chromium 1234，1600×1000，软件 WebGL）打开
> `examples/bio-demo-web`（端口 5301，本分支代码）测得。脚本见
> [`p41-acceptance.mjs`](p41-acceptance.mjs)，原始数据
> [`p41-measure-before.json`](p41-measure-before.json) /
> [`p41-measure-after.json`](p41-measure-after.json)，控制台错误
> [`p41-console-errors-before.txt`](p41-console-errors-before.txt) /
> [`p41-console-errors-after.txt`](p41-console-errors-after.txt)（两轮均为 **0**）。
>
> **口径**：`Performance.getMetrics()` 的 `ScriptDuration` 差值（秒 → ms）。
> 宿主负载（16 核、load ≈ 20）会放大绝对值，所以 before/after 在同一轮
> 会话里各跑一遍；单次数字只作诊断。before 用 `a8ff767` 的 4 个客户端文件，
> after 用本分支代码；两个阶段使用**同一组 20 个点击坐标**。

## ① 拾取：全量 Raycaster → 屏幕 AABB BVH

| 指标（2250 构件） | 改前 | 改后 |
|---|---:|---:|
| 同一构件连点 20 次 ScriptDuration | 1577.9 ms | **120.3 ms** |
| 折算每次点击 | 78.9 ms | **6.0 ms** |
| 20 个不同位置点击（含树/属性/结果面板重绘） | 2202.4 ms | 1718.8 ms |
| 20 个不同位置选中的构件 id | 20/20 与改后一致 | 20/20 与改前一致 |

- 索引结构：`spatial-index.js`。把线段端点/节点投影到画布像素，按 Morton 码
  排序建**扁平 AABB BVH**（类型化索引数组，叶子 ≤4 项）；查询时按盒子到光标
  的距离剪枝，只对叶子里的少量线段做精确距离。
- 粗筛半径按**离相机最近的构件深度**折算（`2 × WIRE_NODE_PICK_PIXELS ×
  targetDistance / minDepth`，上限 600 px），保证不会把近处构件提前剪掉。
- 精确判定仍是旧语义：`wirePickThresholds()` 的世界阈值 +
  `raycaster.ray.distanceSqToSegment` / `distanceSqToPoint`，并按沿射线距离
  排序。20 个坐标的选中 id 与改前**完全一致**。
- 不同位置点击仍偏慢，是因为一次选择变化会触发**工作台树/表/属性面板**重绘
  （`bio-plugin-struct-workbench/client/**`，本任务禁改、另一代理在改）；
  拾取本身 ~1–2 ms（脚本内计时），不是瓶颈。

## ② 点画吸附：每次 mousemove 重收集 → 缓存 + 屏幕索引

| 指标（2250 构件） | 改前 | 改后 |
|---|---:|---:|
| 点画态 20 次 mousemove ScriptDuration | 1689.3 ms | **187.4 ms** |
| 折算每次移动 | 84.5 ms | **9.4 ms** |

- 候选在**进入绘制态时**用 `createSnapCandidateCache` 收集一次；缓存键是
  `nodes / isolatedNodes / members` 三个数组引用，几何或文档变化即重建。
- 候选屏幕坐标建同一套 BVH；`snapToScreenIndexed` 只对容差内候选重新投影，
  再走与旧 `snapToScreen` 相同的“优先级 → 距离”比较，输出逐位一致
  （`snap-index.test.js`：3000 候选 × 260 个光标位置 `deepEqual`）。

## ③ 视图切换：复用几何，只写 BufferAttribute

| 连续切 5 次视图（弯矩 M_z → 剪力 V_y → 轴力 N → 应力 → 变形） | 改前 | 改后 |
|---|---:|---:|
| 4 构件（portal-frame）总耗时 | 717.1 ms | **84.9 ms**（8.4×） |
| 831 构件总耗时 | 949.8 ms | **475.5 ms**（2.0×） |
| 2250 构件总耗时 | 1032.0 ms | **594.0 ms**（1.7×） |

- 线框模式下变形曲线、振型曲线、内力曲线共用**一个** `LineSegments`，
  变形后结点云图共用**一个** `Points`（`result-reuse.js`）；切换视图只
  `array.set(...)` + `needsUpdate = true`，容量不够才换 `BufferAttribute`，
  three 对象与 `BufferGeometry` 引用不变。
- 正力/应力视图的剩余成本主要是**软件 WebGL 光栅化**（应力视图不画结果线，
  2250 构件仅 9.3 ms；弯矩 2250 根曲线则 ~225 ms）。
- 结果视图标题的 `✓` 前缀改为**就地更新已注册按钮 label**（`refreshInPlace`），
  不再触发 bio-ui `renderAll()` 整条功能区重建；这是 4 构件从 717 ms 降到
  85 ms 的主因。

单测 `result-reuse.test.js` 连续 `apply` 5 次后断言：

```js
assert.equal(batch.line, firstLine)            // LineSegments 同一引用
assert.equal(line.geometry, firstLineGeometry) // BufferGeometry 同一引用
assert.equal(line.geometry.attributes.position.version, round + 1) // attribute 每次更新
```

## ④ HUD

| 改前 | 改后 |
|---|---|
| `原始构架 · 变形（放大 150×，按 \|u\| 着色）· 显示 点线 · 视图 变形 · 工况 恒载` | `原始构架 · 变形（放大 150×，按 \|u\| 着色）` |

截图：[`p41-after-hud.png`](p41-after-hud.png)。

## 截图

- 2250 构件线框（变形）：[`p41-after-2250-deformation.png`](p41-after-2250-deformation.png)
- 2250 构件弯矩：[`p41-after-2250-moment.png`](p41-after-2250-moment.png)
- 2250 构件应力（无 `memberUtilization` 时显示原模型）：[`p41-after-2250-stress.png`](p41-after-2250-stress.png)
- HUD 对比：[`p41-before-hud.png`](p41-before-hud.png) / [`p41-after-hud.png`](p41-after-hud.png)

## 测试与断言

- `node --test packages/bio-plugin-struct/client/*.test.js`：**358 pass**
  （改前 341，新增 17 项：BVH 对拍/性能、吸附缓存、索引吸附逐位一致、
  结果几何引用复用）。
- 未放宽任何既有断言；`tsc -b`、`pnpm run typecheck`、bio-ui 176 项、
  workbench client 480 项、`check-joint-node-wording.mjs` 全部通过。
