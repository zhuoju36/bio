# P358 结构视口鼠标映射 / 点画结点复用 / 批量删除

> 真机验收脚本：[`p358-acceptance.mjs`](p358-acceptance.mjs)（52 项断言，真实 Chromium + WebGL）
> 批量删除基准：[`p358-benchmark.mjs`](p358-benchmark.mjs)（100 / 1000 构件，旧路径 vs 新路径）
> 验收日志：[`p358-verify-log.txt`](p358-verify-log.txt)
> 基准结果：[`p358-bench.txt`](p358-bench.txt) / [`p358-bench.json`](p358-bench.json)

## 1. 鼠标映射：以 CAD3D 为准（结构视口只有一套）

结构视口原来的 `rhino / sap` 两套 profile 已合并为一套，与
`packages/bio-plugin-cad3d/client/viewport.js` 的 OrbitControls 配置逐项一致：

| 操作 | 结构视口（P358 起 = CAD3D） |
|---|---|
| 左键点击 | 拾取（点空白清空选择） |
| 左键拖拽 | **框选**（左→右窗口 / 右→左交叉） |
| 左键 + Shift / Ctrl(Meta) | 追加 / 切换选择 |
| 滚轮 | 缩放（`zoomSpeed = 0.9`） |
| 中键拖 | 平移 |
| 中键拖 + Shift/Ctrl/Meta | 旋转（OrbitControls 的修饰键互换） |
| 右键拖 | **旋转** |
| 右键拖 + Shift/Ctrl/Meta | **平移**（OrbitControls 的修饰键互换；不再是 Ctrl+右键 dolly） |
| 右键点击（不拖） | 上下文菜单 |
| 单指触摸 / 双指触摸 | 旋转 / 缩放 + 平移 |
| 阻尼 / 旋转、平移速度 | 关 / `1`、`1` |

实现分层（与既有约定一致）：

- `client/pointer-profile.js`：纯映射（`orbitMouseButtons({drawing})`），不 import three；
- `client/controls.js`：纯参数（阻尼、速度、触摸），可单测；
- `client/viewport.js`：只把动作名换成 `THREE.MOUSE.*` / `THREE.TOUCH.*` 并写进
  `controls`；验收读取的是 **controls 实例上的生效值**，不是纯函数的期望值。

**移除旧 SAP 方案**：`rhino/sap` 两套映射是"左键拖=旋转"与"左键拖=框选"的互斥
选择；保留 sap 就意味着在那种设置下左键框选不再可用。产品未上线、无需兼容，
按"统一为 CAD3D 习惯"删掉该设置项。历史脚本 `p36`（SAP 方案验收）属于历史存档，
不随主线运行；本次不再维护它的旧口径。

`controls.test.js` 有一条**源码级对照**：直接读 CAD3D 视口源码，断言
`LEFT:null / MIDDLE:PAN / RIGHT:ROTATE`、`enableDamping=false`、
`screenSpacePanning=true`、`zoomSpeed=0.9` 与结构侧逐项相同；改一边会红。

## 2. 点画框架：端点复用既有结点

**根因**：构件参数对话框把长度预填成 `length.toFixed(3)`（毫米级显示），提交时
**无条件**用这个字符串沿方向重算终点。一个吸附到既有结点的 7.1039… m 端点会被
写成 7.103 m —— 差 0.9 mm，远大于派生结点容差 `NODE_SNAP_TOLERANCE = 1e-6 m`，
于是服务端按 `nodeKey` 对齐时匹配不上，**新建出一个重合结点**，支座也不再落在
同一个分析结点上。

**修法**：

- 新增纯函数 `draw.js:resolveMemberEnd({start,end,length,edited})`：
  用户**没编辑**长度框时原样返回吸附端点；编辑过才沿方向重算；改回原值（浮点噪声内）
  仍按原端点处理；
- 视口用 `input` 事件记 `memberLengthEdited`（程序化 `value=` 不会触发），提交时
  交给上述纯函数；
- 服务端已有的 `reuseEndpoint`（按 1e-6 m `nodeKey` 对齐）保持不变，作为第二道闸门。

**真机证据**（p358 验收 C 段）：夹具支座在 `[0,0,0]`，目标结点 `[6.1234,0,3.6]`；
点画后派生结点数 `3 → 3`、构件 `2 → 3`、新构件端点逐位等于既有坐标、派生结点
id 与既有构件共享（column `[1,2]` / beam `[2,3]` / created `[1,3]`）、支座仍在，
一次 undo 回到画前。

## 3. 批量删除：一次请求 / 常数重建

**根因**：旧 `deleteMembersByIds` 对 N 根构件发 N 次 `GET member-references` +
N 次 `POST /api/struct/members {action:'remove'}`（靠 `historyGroup` 合并撤销）。
每个 POST 都会发一次 `struct/document-changed`，宿主据此广播
`bio:struct-geometry-changed`，视口重拉 `/api/state` 并重建整份模型 —— 1000 根
就是上千次重建。

**修法**：

- 服务端新增 `POST /api/struct/members/batch-remove`（一条 `store.transaction` =
  一步撤销、失败整批回滚）与 `GET /api/struct/member-references?ids=1,2,3`
  （一次读文档拿全引用清单）；
- 客户端 `delete-flow.js` 改成"一次读引用 → 一次确认 → 一次批量删除"，
  失败即整批零写入并提示"整批回滚"；
- `store.refreshGeometry()` 增加**单飞**，新增 `scheduleGeometryRefresh()` 24 ms
  合并窗口：命令自己的显式刷新与 SSE 广播的刷新只读一次 `/api/state`；
- 历史标签补 `批量删除 N 个构件`，撤销栈仍是一步。

**基准**（同一服务、同一份 N 构件文档；旧路径 = N 次读引用 + N 次单根删除）：

| 路径 | N | 耗时 | remove POST | 引用 GET | `/api/state` | 模型重建 |
|---|---:|---:|---:|---:|---:|---:|
| 旧（逐根） | 100 | 7872 ms | 100 | 100 | 59 | 128 |
| 新（批量） | 100 | 1995 ms | 1 | 1 | 1 | 2 |
| 旧（逐根） | 1000 | 119059 ms | 1000 | 1000 | 493 | 1052 |
| 新（批量） | 1000 | 10534 ms | 1 | 1 | 1 | 2 |

耗时包含删除后等待事件处理完的 1.5–2 s；1000 根的行时间主要由服务端
`store.transaction`（级联删除 + 撤销快照）决定，客户端重建已与 N 无关。

> 基准的新路径直接打 `batch-remove` 端点（所以表里「引用 GET」为 0）；真实
> 客户端还会先发 **1 次** `member-references?ids=`（见 p358 验收 P358-37），
> 与 N 无关。

## 4. 验收与回归

- p358 真机验收：**52/52**（含鼠标旋转方向/幅度与 OrbitControls 公式逐位一致、
  点选/框选、结点复用、批量删除 100/1000 的请求与重建计数、0 console error）。
- 回归（全部真机重跑，日志已更新）：
  p235 73/73、p295 54/54、p301 65/65、p312 68/68、p313 74/74、
  p315 73/73、p324 87/87、p338 38/38。
- `pnpm run build`、`pnpm run typecheck`、`pnpm run check:styles`：0 错误。

## 5. 已知取舍 / 风险

- **模型重建是 2 次（几何 + 文档两路）而不是 1 次**：批量删除只发一次
  `document-changed`，但 `/api/state`（几何）与 `/api/struct/state`（文档/支座/
  告警）是两条通道，各触发一次 `rebuildModel`；两者都与 N 无关。验收钉的是
  "≤2 且不随 N 增长"，没有把两条通道合并成一条（合并会牵动工作台/视口边界）。
- **旧 SAP 鼠标方案已删除**：`p36` 历史验收脚本不再适用（历史存档，不随主线运行）。
- **批量删除 1000 根约 10 s**：时间在服务端事务（级联 + 撤销快照），不在网络
  或渲染；要再快需要改撤销模型（增量快照），超出本次"不逐项重建"的范围。
- 验收脚本新增了三个只读探针（`nodeScreenPoint` / `controlsDiagnostics` /
  `modelRebuilds`）供真实浏览器断言，不改变产品行为。
