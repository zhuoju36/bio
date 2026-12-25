# P258 S5 曲面控制网 / 分析（能落地部分）

> 状态：**完成（2026-11-30）**。原生控制网（读/显示/极点拖动/SetPole/重建
> 未修剪面）与曲面只读分析（曲率/拔模角/断面/面积体积）落地；无 sidecar
> binary 时命令禁用并显示可读原因，不伪造控制网/网格。
> 关联：[native-occt-k3.md](../../native-occt-k3.md)（K3 控制网契约）、
> [p257-surface-advanced.md](p257-surface-advanced.md)（S4 高级编辑）、
> [p253-mesh-analysis.md](p253-mesh-analysis.md)（网格只读分析口径）、
> [p188-analysis.md](p188-analysis.md)（剖切/斑马线）、
> [roadmap-rhino-parity.md](../../roadmap-rhino-parity.md)（M3/M7）。
> 验收：`docs/ui-mockups/real/p258-acceptance.mjs`（有 binary **77/77**、
> 无 binary **75/75**）；回归 p257 **77/77**、p238 **91/91**、p235 **81/81**；
> 原生 HTTP 集成 **4/4**（真机 sidecar）。

## 1. 交付范围

| 批次 | 能力 | 结果 |
|---|---|---|
| 1 | 曲面断面内核 | `bio-mesh` 新增 `sectionMeshByPlane`：平面与三角网格交线（线段数/总长/闭合环/开放链/共面三角形） |
| 1 | 分析 HTTP | `POST /api/geo/surface/analyze`：曲率/拔模角/断面/统计，**无状态只读**，请求带网格 |
| 1 | 原生控制网 HTTP | `/api/native/surface/*`：status / create / read / pole / untrim / close；无 binary → 503 `geometry-native-unavailable` + 可读原因 |
| 2 | 原生控制网客户端 | `geo-control-net.js`：控制网/未修剪面归一化、线段/极点、能力原因、会话（懒请求、串行、失败原文） |
| 2 | 曲面分析客户端 | `geo-surface-analysis.js`：目标/网格前置、请求体、结果归一化、文案、面板行、覆盖层载荷 |
| 2 | 视口 | 控制网覆盖层（未修剪面 + 控制网 + 极点标记；极点可拖，松手 SetPole）+ 曲面分析覆盖层（曲率/拔模着色、断面线段） |
| 2 | 命令/面板 | 功能区「控制网」4 条 +「分析」5 条；面板「原生控制网」区 + 曲面分析四行入口 |
| 3 | 未落地 | 文档曲面的控制网（wasm 内核没有 B 样条）、批量 SetPole 原子编辑、真正的 untrim（撤销 trim 历史）、控制网写回文档、SubD/QuadRemesh |

## 2. 能力表与 native 依赖（如实）

K1 的 `surfaceControlNet` 仍是 **native-only**：wasm 后端恒 `false`（文档曲面
的内核只表达解析构造），K3 的 `NativeOcctKernel` 从 sidecar 握手推导为 `true`。

| 入口 | 依赖 | 无依赖时 |
|---|---|---|
| 文档曲面（`/api/geo/surface*`） | wasm OCCT | 正常（面积/网格） |
| 曲面分析（`/api/geo/surface/analyze`） | **无内核依赖**（只跑 `bio-mesh` 纯函数） | 正常 |
| 原生控制网（`/api/native/surface/*`） | `BIO_OCCT_NATIVE_BIN` + 握手声明控制网 | 503 + 可读原因；命令禁用；覆盖层空 |

**为什么控制网是独立路由而不是并进 `/api/geo/surface`**：控制网曲面在 sidecar
session 里（`B-spline surface` + `face-N`），不是文档对象；它也不受
`BIO_GEOMETRY_RUNTIME` 影响——文档后端可以是 wasm，控制网仍按需走原生
（ADR-0054「wasm 优先、native 按需」）。因此控制网是**原生临时曲面会话**：
不写文档、不占 undo，关闭命令释放 sidecar 曲面与进程。

无 binary / 握手失败 / 构建未声明控制网时：`GET /api/native/surface/status`
回 200 `{available:false, reason}`；所有 POST 回 503
`geometry-native-unavailable`，message 含 `BIO_OCCT_NATIVE_BIN` 与构建指引。
**没有**空控制网/默认网格的分支。

## 3. 原生控制网契约（`/api/native/surface/*`）

| 方法 + 路径 | 请求 | 响应 |
|---|---|---|
| `GET /status` | — | `{ok, available, reason?, binPath?, occtVersion?}` |
| `POST /api/native/surface` | `{poles, weights?, degreeU?, degreeV?}` | `{ok, controlNet, face}` |
| `POST /read` | `{surfaceId}` | `{ok, controlNet}` |
| `POST /pole` | `{surfaceId, u, v, point}` | `{ok, controlNet, face}` |
| `POST /untrim` | `{surfaceId, tolerance?, tessellation?}` | `{ok, face}` |
| `POST /close` | `{}` | `{ok, closed}` |

- `poles[u][v]` 是 **0 基**下标（与 `GeoSurfaceControlNet` 一致）；两轴至少 2 个
  极点，列数必须一致，坐标必须是有限数；`weights` 同形且 > 0；
- `face` 是未修剪面：`{faceId, faceCount, triangleCount, area, bounds, mesh}`，
  `area` 来自 sidecar 的 GProp 精确积分（不是网格估算）；
- `pole` 一次请求同时回**控制网 + 重建后的面**：两者来自同一次响应，客户端
  不会出现"网新面旧"；
- 内核懒创建（第一次操作才 spawn），进程内复用；`close` 释放 session/进程，
  再次操作重新打开；探针结果缓存到进程结束。

**K3 的 untrim 语义边界**（沿用 [native-occt-k3.md](../../native-occt-k3.md) §4）：
本路由的 `untrim` 是"从未修剪 B 样条曲面按自然参数域重建面并网格化"，**不是**
撤销一次 trim、也不接收 trimmed face/历史。文档层的"恢复修剪"仍是 P244 的
删除 trim 对象路径。UI 文案不把它写成"取消修剪"。

## 4. 曲面分析契约（`/api/geo/surface/analyze`）

请求：`{kind, mesh:{positions,indices}, …}`。**无状态、只读**；网格是客户端
曲面会话里已经 tessellate 好的那一份（与视口画的是同一份），所以曲面分析与
网格分析（`/api/mesh/analyze`）在同一网格上数字必然一致（公式同源 `bio-mesh`）。

| kind | 额外字段 | 结果 |
|---|---|---|
| `curvature` | `curvature: gaussian\|mean`（缺省 gaussian） | 逐顶点值 + min/max/mean + 角亏/边界顶点 |
| `draft` | `direction`（缺省 +Z）、`toleranceDeg`（缺省 0.5） | 逐三角面角度 + 倒扣/竖直/水平计数 |
| `section` | `plane: {origin, normal}`（**必须显式给**） | 线段数组 + 段数/总长/闭合环/开放链/共面三角形 |
| `statistics` | `includeInertia`（缺省 false） | 面积/有向体积/包围盒/面积质心/水密/警告 |

拒绝策略：未知 kind、网格非 3 倍数、索引越界、非有限坐标、零法向、零拉拔
方向一律 **400 `geo-invalid-parameter`**（带 `field`）；`bio-mesh` 纯函数错误
按 `httpStatusOf` 映射（400/422），message 原文透出。

**断面口径**：每条三角形最多一段；共面三角形只计数不产线段；容差随包围盒
对角线 `1e-9` 缩放。圆柱 z=0.5 断面 = 1 个闭合环、周长 = 内接 64 边形周长
（比真圆短，正是离散近似）。

## 5. 客户端

### 5.1 命令（功能区「曲面」页）

| 组 | 命令 id | 作用 |
|---|---|---|
| 控制网 | `cad3d.surface.control-net` | 建/显示控制网曲面（选中四角平面面 → 2×2 精确极点；未选中 → 默认 3×3 / 4 m×2 m） |
| 控制网 | `cad3d.surface.control-pole` | 移动极点…（u/v/x/y/z 对话框 → SetPole） |
| 控制网 | `cad3d.surface.control-net-rebuild` | 重建控制网面（只刷新未修剪面） |
| 控制网 | `cad3d.surface.control-net-off` | 关闭控制网（释放 sidecar 曲面/进程） |
| 分析 | `cad3d.surface.analysis-curvature` | 曲率（高斯；只读覆盖层着色） |
| 分析 | `cad3d.surface.analysis-draft` | 拔模角…（方向/容差对话框） |
| 分析 | `cad3d.surface.analysis-section` | 曲面断面…（当前工作平面 + offset/翻转） |
| 分析 | `cad3d.surface.analysis-stats` | 面积/体积 |
| 分析 | `cad3d.surface.analysis-off` | 关闭分析覆盖层（缓存保留） |

两条路径都**先判能力/前置**：控制网命令在原生不可用时 `enabled()=false`，
`disabledReason` 就是原因；即使被直接调用（命令行/脚本）也只播报原因、不发
请求。分析命令在未选/多选/非曲面/网格未就绪时同理。

### 5.2 交互与显示

- **控制网覆盖层**：未修剪面（半透明双面）+ 控制网线段（青绿）+ 极点标记
  （可拾取的小方块）。极点拖动是**真实鼠标拖拽**：按下 → 沿"过极点、法向为
  相机视线"的平面移动（Shift 约束最大轴）→ 松手提交一次 `SetPole`；拖拽中
  只做本地预览（不写服务端），Esc 取消。
- **曲面分析覆盖层**：曲率（蓝→红逐顶点）、拔模（红=倒扣/橙=拔模不足/
  绿=可脱模）、断面（橙色线段）；统计不画。与网格分析同一套颜色语义。
- **面板**：曲面属性下新增四行（曲率/拔模角/断面/面积体积），未分析时是
  "点击计算"入口，已分析显示内核数字；另设「原生控制网」区（能力/原因/
  曲面/未修剪面/极点/错误）。
- **只读**：分析不产生对象、不占 undo（验收断言历史深度与对象数不变）；
  控制网是原生临时曲面，同样不写文档。

## 6. 实测数字

### 6.1 控制网（真机 sidecar OCCT 7.9.1）

2×2 极点 / 双 1 度（4 m × 2 m 平面四边面）：

- 未修剪面面积 **8 m²**、2 三角形；极点 4 / 控制网线段 4；
- 拖 (1,1) 极点 → 面积 **8 → 9.0124 m²**、三角形 2 → 64；控制网坐标随响应更新；
- 拖动/SetPole 前后文档 undo 深度与对象数不变（不写文档）。

### 6.2 曲面分析

| 夹具 | 分析 | 数字 |
|---|---|---|
| 4 m × 2 m 平面面 | 统计 | 面积 8 m²、体积 0（非闭合）、边界边 4、watertight=false |
| 平面面 +Z 拔模 | 全部 90°（水平 2 面、倒扣 0） |
| 平面面 x=1 断面（Right 工作平面 + offset 1） | 2 段、总长 2 m、开放链 1、闭合环 0 |
| 旋转面（内径 1/外径 2/高 2） | 内核面积 | **18π m² = 56.548667764616276** |
| 旋转面 z=1 断面 | **2 个闭合环**、总长 18.83924（≈6π，离散略短） |
| 旋转面 +Z 拔模 | −90°..+90°、倒扣 108 / 竖直 216 / 水平 216 面 |
| 平面面高斯曲率 | 4 顶点值 0.5890..1.1781 1/m²（开放面片角亏口径；平均曲率全 0） |

## 7. 验证

```bash
./node_modules/.bin/tsc -b
pnpm run typecheck
pnpm run check:styles
node --test packages/bio-mesh/src/*.test.ts          # 含 section 10 条
node --test packages/bio-solid/src/*.test.ts packages/bio-geo/src/*.test.ts packages/bio-geo-model/src/*.test.ts
node --test packages/bio-plugin-cad3d/client/test/*.test.js   # 871
node --test examples/bio-demo-web/src/*.test.ts      # 含 analysis/native-surface 契约
BIO_OCCT_NATIVE_BIN=/tmp/bio-occt-sidecar/bin/bio-occt-sidecar \
  node --test examples/bio-demo-web/src/native-surface-api.integration.test.ts   # 4/4
# 真机验收（两种模式都跑过）
BIO_OCCT_NATIVE_BIN=/tmp/bio-occt-sidecar/bin/bio-occt-sidecar \
  node docs/ui-mockups/real/p258-acceptance.mjs        # 77/77
node docs/ui-mockups/real/p258-acceptance.mjs          # 75/75（无 binary：禁用/503/不伪造）
node docs/ui-mockups/real/p257-acceptance.mjs          # 77/77
node docs/ui-mockups/real/p238-acceptance.mjs          # 91/91
node docs/ui-mockups/real/p235-acceptance.mjs          # 81/81
```

- `tsc -b` 0、`pnpm run typecheck` 0（含 design-token 自检与新增违规 0）、
  `pnpm run check:styles` 0；
- 客户端全量 **871 tests** 0 fail；`bio-mesh` 156、`bio-solid/bio-geo/
  bio-geo-model` 271 全 0 fail；
- 验收日志：`p258-verify-log.txt`（有 binary 77/77）、
  `p258-verify-log-nobinary.txt`（无 binary 75/75）。

## 8. 明确未完成 / 依赖

1. **控制网只对 B 样条曲面有意义**：文档曲面是解析构造（拉伸/旋转/放样/扫掠/
   补丁），wasm 内核没有控制网；把文档曲面"变成"控制网需要内核级 B 样条化
   （NurbsConvert）——本版本不做，UI 只允许把"平面四边面"精确转成 2×2 控制网，
   其余显式拒绝并说明原因；
2. **控制网不写回文档**：原生临时曲面，保存/重开不会留下控制网；
3. **SetPole 单极点语义**：与 K3 协议一致，批量编辑（多极点一次提交）没有
   原子保证，UI 不做；
4. **真正的 untrim**（从已修剪 B-Rep 恢复被裁区域）仍未绑定：K3 只做"从未修剪
   B 样条曲面重建自然参数域面"；
5. **断面/曲率是网格离散近似**：数字随 tessellate 精度变化，不是解析曲率；
   统计的体积只对水密闭合网格代表实体；
6. **控制网极点拖动无 Gumball/数值轴锁**：Shift 只按最大位移轴锁定，未接
   Osnap/工作平面吸附（拖动平面始终平行于屏幕）；
7. 控制网覆盖层不参与文档选择/拾取优先级（极点优先于文档控制点/Gumball，
   但只在命令开启编辑后），不影响既有选择语义。

## 9. 提交

1. `feat(geo)：曲面断面/分析内核与原生控制网 HTTP 服务（P258 S5）`
2. `feat(cad3d)：S5 控制网/极点拖动与曲面分析命令、覆盖层与面板（P258）`
3. `test(p258)：S5 真机验收（77/77+75/75）、原生 HTTP 集成与回归日志`
