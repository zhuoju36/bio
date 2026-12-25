# P240 网格子对象 M0：顶点 / 边 / 面选择 + 面板统计 + 命令会话

> 状态：**完成（M0）**
> 关联：[p200-selection2.md](p200-selection2.md)、[p180-solid-mesh-api.md](p180-solid-mesh-api.md)、[roadmap-rhino-parity.md](../../roadmap-rhino-parity.md) M5/M7。
> 验收：`docs/ui-mockups/real/p240-acceptance.mjs`（69/69，0 pageerror / 0 非预期 console error / 0 原生 dialog）。

## 1. 子对象三档

- `cad3d.select.subobject` 仍是子对象模式开关；档位由命令会话
  `mesh.select-mode vertex|edge|face` 切换（别名 `msm`，`v/e/f`）。
- 顶点：Raycaster 命中网格表面后，在命中三角形的三个顶点里取屏幕距离最近者
  （12 px 收口），避免透视下取到背面顶点；边：先看命中三角形的三条边，再退回
  全局最近边（10 px 收口）；面：沿用 P200 的 triangleIndex + `faceOfTriangle` 映射。
- 多选：无修饰点击替换；Ctrl/⌘ 切换；Shift 只加不减；点唯一已选项仍按 P200
  语义取消。框选在子对象模式下走屏幕矩形内顶点 / 边中心 / 面重心（窗口语义；
  右→左交叉模式额外接受端点/边穿过矩形）。
- Esc 先清空子对象选择、再清主选择，并且**不再冒泡**到 AI 面板的“Esc 收起
  dock”（P240 实测修复）。
- 子对象模式隐藏 Gumball：Gumball 会盖住网格表面并抢走顶点/边的点击，而本批
  只选择/高亮、不做子对象变换。
- 隐藏/锁定/过滤器排除的网格不参与子对象选择；子对象模式下点曲线/曲面仍走
  普通对象选择，互不影响。

## 2. 面板统计（`geo-mesh-topology.js`）

纯函数、零依赖，与 `bio-mesh` 的 `countBoundaryEdges/countNonManifoldEdges`
同口径：

| 项 | 口径 |
|---|---|
| 顶点 / 三角 | 文档字段优先，解码结果兜底 |
| 边 | 去重无向边（首次出现顺序稳定，供 edgeIndex 持久化） |
| 边界边 | 只被 1 个三角形使用 |
| 非流形边 | 被 3 个及以上三角形使用 |
| 体积 / 面积 | 客户端离散值兜底；内核 `measure` 就绪后优先内核值 |
| 包围盒 | `meshBoundsOf`；内核 measure 的 bounds 优先 |

「边界边 / 非流形边」两行在计数 > 0 时可点击，视口用独立高亮层画出对应边
（boundary 青绿 / nonManifold 橙色），只读、不改几何；计数 0 时保留纯文本与
解释 title。

## 3. 命令会话与 M1 预留

- `mesh.select-mode` 不带参数时显示当前档位，并通过 dock `setPrompt` 给出
  「顶点 / 边 / 面」可点击选项（点选项写入完整命令，回车执行）；带参数时直接
  切档并打开子对象模式。
- `mesh.select-mode vertex` 等命令走 `geo-commandoptions.js` 的命令族解析，
  `?mesh.select-mode` 有 usage / 选项说明。
- M1 Weld/清理预留：`collectMeshEditTarget(selections)`（调试钩子
  `meshEditSelection()`）把当前子选择整理成按对象分组的
  `{vertexIndices, edgeIndices, triangleIndices}`；边选择同时保存
  `edgeIndex` 与两端点。M1 只需消费这份只读数据，选择层不判断可焊/可清理性。

## 4. 实测（p240 69/69）

- 造 3 个网格：闭合立方体、开口四边形（4 条边界边）、三个三角形共享一条边
  （1 条非流形边）；另造直线 / 闭合折线 + 平面曲面验证互不影响。
- 面板统计、内核 measure、三档真实鼠标点击、Shift 追加、Ctrl 切换、Esc 清空、
  真实鼠标框选（8 顶点 / 18 边 / 12 面）、状态栏计数、过滤器、隐藏/锁定、
  边界边/非流形边点击高亮、M1 索引全部通过。
- 回归：p232 67/67、p235 81/81；p169 在基线 `767916f7` 上实测 33/36（失败项
  是 v4 文档 / v3 曲线坐标 / 新平面曲面入口的旧断言，仓库里的 p169 日志停留在
  v2 时期、未随契约更新），本批未改其契约。p236 目录下不存在验收脚本。

## 5. 限制

- 只选择/高亮，不做子对象移动/删除/焊接；M1 再消费 `meshEditSelection()`。
- 边拾取用“最近线段”而非屏幕空间逐边投影，极细长三角形/极端透视下仍可能
  选到相邻边；12/10 px 收口保证不会在空白处乱选。
- 面选择仍是三角形序号（有 `faceOfTriangle` 时映射 B-Rep 面号），不是真正的
  B-Rep 面拓扑。
