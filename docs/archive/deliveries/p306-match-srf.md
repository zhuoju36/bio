# P306 MatchSrf：原生曲面匹配（G0/G1/G2）

> 状态：**完成（2026-12-01）**。`surfaceMatch` 从 native-only 能力表项变成
> **原生实际绑定**：sidecar 的 `matchSurface` 用 OCCT 7.9.1 的 B 样条控制网
> 直接做**精确边界匹配**（复制目标边界整行极点），G0 位置 / G1 切向 / G2 曲率
> 都可用 `GeomAPI_ProjectPointOnSurf` 与 `GeomLProp_SLProps` **实测**验证；
> HTTP、Node 客户端、`cad3d.surface.match` 命令与 AI 工具 `cad.match_surface`
> 全部走同一条链路。旧占位 id `cad3d.surface.match-srf` 保留为**始终禁用**的
> 兼容入口（p257 验收仍按它断言 native 阻塞）。
> 关联：[p257-surface-advanced.md](p257-surface-advanced.md)、
> [p274-network-surface.md](p274-network-surface.md)、
> [native-occt-sidecar.md](../../native-occt-sidecar.md)。

## 1. 为什么能"精确"而不是拟合

一条未修剪 B 样条曲面的自然边界就是一条等参曲线，而**沿边方向的那一整行
极点正是这条边界曲线的控制点**。两侧沿边次数与极点数目相同时，clamped 均匀
节点向量逐项相同，于是：

| 连续级别 | 做法 | 为什么精确 |
|---|---|---|
| G0 | 复制目标边界**整行**极点 | 两条边界等参曲线控制点/节点完全相同 ⇒ 逐点重合 |
| G1 | 再复制目标**跨边界第二行** | 源面跨边界一阶导数与目标完全相同 ⇒ 切平面逐点一致 |
| G2 | 再复制**第三行** | 二阶导数一致 ⇒ 主曲率一致（法向可能反向，见 §5） |

达到"可精确匹配"的前提（都是可判定的规格条件，不满足就**明确拒绝**）：

1. 两侧都是**非有理**（无 `weights`）控制网；
2. 沿边方向次数相同、极点数目相同（G0/G1/G2 都要求）；
3. 跨边界方向次数相同、极点数目相同（G1/G2）；
4. 跨边界至少 3 个极点（G2 需要第三行）。

不满足时的错误原文带**具体规格**，例如：
`无法精确匹配边界：v1 沿 U 方向为 3 个极点 / 2 度，v0 沿 U 方向为 4 个极点 /
3 度；精确 G0 要求沿边次数与极点数目都相同（本实现不做升阶/节点插入）。`

**不做最小二乘/投影拟合**：那会得到"看起来贴合、实际有缝"的面。投影/曲率
API 在实现里只用于**验证**（实测偏差），不用来造几何。

## 2. 支持范围（明确）

| 输入 | 支持 | 说明 |
|---|---|---|
| 文档 `nurbs-surface`（P293 控制网面） | ✅ | 唯一可写的载体：匹配只改极点，行列/次数不变 |
| 参数曲面（拉伸/旋转/放样/扫掠/补面/修剪/连接/偏移/壳） | ❌ 显式拒绝 | 没有可改的控制网；拒绝理由指向本表 |
| `polysurface`（B-Rep 快照） | ❌ 显式拒绝 | 同上 |
| 有理（加权）NURBS | ❌ 显式拒绝 | 权值改变极点与边界控制点的对应关系 |
| 任意裁剪边 | ❌ 不在本期 | 只有四条自然等参边（`u0/u1/v0/v1`）；裁剪边没有整行极点可复制 |
| 升阶 / 节点插入后再匹配 | ❌ 不在本期 | 会改变极点数量，与文档级 clamped 均匀节点契约冲突（明确报错，不静默） |

## 3. 协议 / HTTP / 客户端

### 3.1 sidecar `matchSurface`

```json
{
  "sessionId": "session-1",
  "source": { "poles": [[[0,0,0],[0,1,0]],[[1,0,0],[1,1,0]]], "degreeU": 1, "degreeV": 1 },
  "target": { "poles": [[[0,1,0],[0,2,0]],[[1,1,0],[1,2,0]]], "degreeU": 1, "degreeV": 1 },
  "sourceSide": "v0",
  "targetSide": "v1",
  "continuity": "G1",
  "samples": 33,
  "deflection": 0.01
}
```

- `sourceSide`/`targetSide`：`u0`/`u1`/`v0`/`v1`，四张自然边界等参曲线；
- `continuity`：`G0`/`G1`/`G2`；
- 方向映射：按**端点距离**自动选同向 / 反向，结果里 `orientation` 为
  `forward`/`reversed`（第二/三行用同一映射）；
- 返回：`shapeId, brepBase64, byteLength, faceCount, edgeCount, vertexCount,
  solid:false, valid, area, bounds, mesh, topology, surfaceType:'bspline',
  degreeU, degreeV, poles, sourceSide, targetSide, continuity, orientation,
  changed, matchedEdge, targetEdge, deviation`；
- `deviation`：`samples, maxPosition, maxNormalAngleDeg, maxCurvatureDelta,
  positionTolerance, angleToleranceDeg, curvatureTolerance`。sidecar 在返回前
  按内部容差（1e-6 m / 1e-3° / 1e-4 1/m）判定，超出即报 422，**不返回"匹配了
  但有缝"的面**；
- 握手新增 `capabilities.matchSurface`（加法项，协议版本仍为 1；旧 sidecar
  缺省 false）。

### 3.2 HTTP `POST /api/native/surface/match`

请求体与 sidecar 同形（去掉 `sessionId`）。成功 200：

```json
{ "ok": true, "snapshot": { "brepBase64": "…", "poles": [[…]],
  "deviation": { "maxPosition": 4.9e-16, "maxNormalAngleDeg": 0, … },
  "sourceSide": "v1", "targetSide": "v0", "continuity": "G1",
  "orientation": "forward", "changed": true, … } }
```

`GET /api/native/surface/status` 新增 `surfaceMatch`（sidecar 实际声明
`matchSurface` 才 true）。无 binary / 握手失败 / 旧构建时：

- status：200 + `available:false` + 原因原文（含 `BIO_OCCT_NATIVE_BIN`）；
- `POST /match`：503 `geometry-native-unavailable`；
- 参数形态错误（含 `weights`、非法边、非法连续级别）：400
  `native-surface-invalid` + `field`；
- 几何规格不匹配/无法精确匹配：422 `solid-operation-failed`，message 是
  sidecar 的可操作原文，**不返回快照**。

### 3.3 Node 客户端

```ts
const kernel = await NativeOcctKernel.open(transport)
kernel.capabilities.surfaceMatch            // 来自握手 matchSurface
const result = await kernel.matchSurface({ source, target, sourceSide: 'v1',
  targetSide: 'v0', continuity: 'G1' })
result.poles          // 匹配后的源控制网（行列/次数不变）
result.deviation      // 实测缝隙/法向夹角/主曲率差
result.orientation    // forward | reversed
```

`NativeOcctSidecar.matchSurface(sessionId, spec)` 是传输层方法；
`NativeOcctKernel.matchSurface(spec)` 是内核扩展方法。旧 sidecar 未声明能力时
客户端在发请求前报 `sidecar-capability-missing` / `solid-kernel-unavailable`。

### 3.4 命令 `cad3d.surface.match`

- 选中**恰好 2 个** `nurbs-surface` → 命令可用（能力来自原生 status，不要求
  wasm 内核）；**第一个选中 = 被修改的源面，第二个 = 目标面**；
- 对话框选连续级别（G0/G1/G2）、源边、目标边、是否保留目标面；边默认值按
  两侧边界极点端点+中点距离自动建议（只是默认值，最终由 sidecar 判定）；
- 成功：只改源面极点（一条 undo，标签「更新 NURBS 曲面」），toast 报告实测
  偏差与"目标面保留/已删除"；`keepTarget=false` 时用**一条脚本事务**同时删
  目标对象（受引用保护，被引用则 422、整条事务零写入）；
- 失败：toast 原文，文档零写入（不建残对象、不半改）；
- 无 binary：按钮禁用，`disabledReason` 带 `surfaceMatch` 与 native 原文，
  不发请求、不伪造匹配；
- **兼容旧 id**：`cad3d.surface.match-srf`（P257 占位命令）保持始终禁用并
  指向新入口，p257/p238 的旧断言不破。

## 4. 实测数字（真机 OCCT 7.9.1）

`packages/bio-occt-native/src/native.integration.test.ts`（binary 存在时）
与 `docs/ui-mockups/real/p306-acceptance.mjs`：

| 用例 | 实测 |
|---|---|
| G0（源面 v1 → 目标 v0，反向映射） | 最大缝隙 **4.97e-16 m**；法向夹角 63.43°（G0 只对齐位置，如实报告） |
| G1（同规格） | 缝隙 4.97e-16 m；法向夹角 **0°** |
| G2（同规格） | 缝隙 4.97e-16 m；法向 0°；主曲率差 **8.9e-16 1/m** |
| 源/目标边界本就一致 | `changed:false`，不写文档、不产生 undo |
| 沿边规格不同（3 极点/2 度 vs 4 极点/3 度） | 422 `无法精确匹配边界：…极点…` |
| G1 跨边界规格不同 | 422 `无法精确做到 G1：…跨边界…` |
| G2 跨边界只有 2 个极点 | 422 `无法精确做到 G2：…没有第三行极点可复制…` |
| 文档命令 G0/G1 | 极点落文档、undo/redo 恢复、toast 带实测偏差 |
| `keepTarget=false` | 同一条 undo 改源面 + 删目标面；undo 一并恢复 |
| 无 native | 命令禁用（title 带 `surfaceMatch`/native）、`POST /match` 503、文档零写入 |

## 5. 为什么 G2 要"法向反向后交换主曲率"

匹配把源面的跨边界导数接到目标上时，两者的**切平面**一致，但法向可能相反
（由目标边界的方向决定）。主曲率是几何不变量：法向整体反向时所有主曲率取反、
且最大/最小角色互换。因此实测比较必须分情况：

- `dot(n_src, n_tgt) >= 0`：比较 `(max, min)` 同名值；
- `dot < 0`：比较 `src.max ↔ -tgt.min`、`src.min ↔ -tgt.max`。

不做这个处理会把"法向相反但曲率完全一致"误判成曲率不连续（P306 实现时实测
踩过：同一组数据反向映射通过、正向映射报 0.954 1/m 假失败）。

## 6. 已知限制（如实）

- **只做同规格精确匹配**：不做升阶、节点插入、最小二乘拟合；极点数量/次数
  不同直接拒绝。需要匹配不同规格时，先自行重建控制网到相同规格。
- **只有四条自然等参边**：任意裁剪边、接缝边不在本期。
- **G2 仅"跨边界同规格且 ≥3 行"可精确做到**，否则拒绝；不提供"近似 G2"。
- **不移动目标面**：`keepTarget=false` 是"删除目标对象"，不是"平均两张面"。
- **不改文档的是服务端**：HTTP 只返回快照；写 `nurbs-surface` 由客户端命令在
  成功后才做（一条 undo）。
- **只支持未修剪面**：`polysurface` / 修剪面 / 参数曲面需要在 P293 的 NURBS
  控制网上重建后才能匹配。

## 7. 验证

```bash
# 1) 重建 sidecar（OCCT 7.9.1 最小构建见 native/occt-sidecar/README.md）
native/occt-sidecar/scripts/build-sidecar.sh \
  --build-dir /tmp/bio-occt-sidecar-build-p306 --prefix /tmp/bio-occt-sidecar-p306

# 2) 单测 + 真机
node --test packages/bio-occt-native/src/protocol.test.ts
node --test packages/bio-occt-native/src/client.test.ts
node --test packages/bio-occt-native/src/kernel.test.ts
BIO_OCCT_NATIVE_BIN=/tmp/bio-occt-sidecar-p306/bin/bio-occt-sidecar \
  node --test packages/bio-occt-native/src/native.integration.test.ts
node --test examples/bio-demo-web/src/native-surface-api.test.ts
node --test packages/bio-plugin-cad3d/client/test/*.test.js

# 3) 真机验收（native / 无 native 两种模式都跑）
BIO_OCCT_NATIVE_BIN=/tmp/bio-occt-sidecar-p306/bin/bio-occt-sidecar \
  node docs/ui-mockups/real/p306-acceptance.mjs
BIO_OCCT_NATIVE_BIN= node docs/ui-mockups/real/p306-acceptance.mjs

# 4) 回归
node docs/ui-mockups/real/p257-acceptance.mjs
node docs/ui-mockups/real/p290-acceptance.mjs
node docs/ui-mockups/real/p293-acceptance.mjs
node docs/ui-mockups/real/p296-acceptance.mjs
node docs/ui-mockups/real/p235-acceptance.mjs
```

验收日志写 `docs/ui-mockups/real/p306-verify-log.txt`。

## 8. 验收记录（2026-12-01，本机）

| 项目 | 结果 |
|---|---|
| `node --test packages/bio-occt-native/src/{protocol,client,kernel}.test.ts` + capabilities | **97/97** |
| 真机 `native.integration.test.ts` + `kernel.integration.test.ts` | **35/35**（binary 存在） |
| `examples/bio-demo-web/src/native-surface-api.test.ts` + `solid-native.test.ts` | **47/47**（1 skip 为既有条件跳过） |
| `packages/bio-plugin-cad3d/client/test/*.test.js` | **1138/1138** |
| `pnpm run typecheck` | 通过（0 error） |
| `pnpm run check:styles` | 新增违规 **0** |
| `pnpm run check:ai-tools` | 通过（189 工具 / 14 主题） |
| `p306-acceptance.mjs`（native） | **59/59 PASS** |
| `p306-acceptance.mjs`（无 native） | **19/19 PASS** |
| 回归 p257 | **77/77** |
| 回归 p290 | **67/67** |
| 回归 p293（`BIO_GEOMETRY_RUNTIME=wasm` + native sidecar） | **61/61** |
| 回归 p296 | **111/111** |
| 回归 p235 | **73/73** |

> p293 的 native 模式需要 `BIO_GEOMETRY_RUNTIME=wasm`：demo 的 `/api/solid/*` 服务层
> 在"选中原生后端"时仍会主动退出（K3 body 内核未接线），这与 P306 无关；文档后端
> 保持 wasm、原生只接 `/api/native/surface/*`，与 P274 的验收口径一致。
