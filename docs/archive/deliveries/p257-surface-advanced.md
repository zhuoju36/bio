# P257 S4 高级曲面编辑（能落地部分）

> 状态：**完成（2026-11-30）**。OffsetSrf / Shell / Flip / EdgeSrf 落地；
> NetworkSrf 由 P274 原生 sidecar 落地；BlendSrf / FilletSrf 只登记能力表与
> API 契约，明确 native 阻塞，不伪造结果。**MatchSrf 已由 P306 原生落地**
> （见 [p306-match-srf.md](p306-match-srf.md)，新入口 `cad3d.surface.match`；
> 本页的 `cad3d.surface.match-srf` 占位命令保持始终禁用）。
> 关联：[p172-surfaces.md](p172-surfaces.md)、[p244-surface-trim.md](p244-surface-trim.md)、
> [native-occt-k3.md](../../native-occt-k3.md)、[roadmap-rhino-parity.md](../../roadmap-rhino-parity.md)。
> 验收：`docs/ui-mockups/real/p257-acceptance.mjs`（**77/77**）；回归 p238 **91/91**、
> p244 **56/56**、p235 **81/81**；内核集成 15/15。

## 1. 交付范围（分批）

| 批次 | 能力 | 结果 |
|---|---|---|
| 1 | `OffsetSrf` | `cad3d.surface.offset-srf` 写 `offset-surface` 文档历史对象（source + distance），预览失败零写入、一条 undo |
| 1 | `Shell` | `cad3d.surface.shell` 写 `shell-surface` 文档历史对象（source + thickness），把面/壳加厚为实体 |
| 2 | `Rebuild` | `cad3d.surface.rebuild` 重放选中曲面的内核 B-Rep/网格；是维护/显示命令，不写文档、不产生 undo |
| 2 | 接缝 | `cad3d.surface.seam` 检查接缝边数量（同一张面内出现两次的边）；只报告事实，**不调整**接缝 |
| 2 | 方向翻转 | `cad3d.surface.flip` 把 `options.flipped` 取反；面积/坐标不变，一条 update/undo，链尾追加 `flip` |
| 3 | `EdgeSrf` | `cad3d.surface.edge-srf` 用 2–4 条开放边建 `patch-surface`：2 条直纹面，3–4 条边界约束填充面 |
| 3 | `NetworkSrf` | P274 由原生 sidecar 落地（`networkSurface` / `surfaceNetwork`）；本批 P257 只登记能力表 |
| 3 | `BlendSrf` / `FilletSrf` / `MatchSrf` | 不在本批落地：能力表 `surfaceBlend` / `surfaceFillet` / `surfaceMatch` native-only，命令始终禁用 |

## 2. 文档契约

新增两个曲面历史 kind（`sf-`、共用 `counters.surface`）：

```ts
{ kind: 'offset-surface', id, layerId, source: 'sf-1', distance: 0.5, options?, style? }
{ kind: 'shell-surface',  id, layerId, source: 'sf-1', thickness: 0.1, options?, style? }
```

- `source` 必须是曲面（不得自引用/成环）；`distance` 非零有限数，`thickness` > 0；
- 历史由引用推导；删除保护/`refsOf`/`documentBounds` 与 `trimmed/joined` 同口径；
- `options.flipped` 是**表示层**方向标志，平面面也补了 `options`（S4 起），
  所有曲面都能用一条 update 翻转；
- `patch-surface` 的边界从“恰好 4 条”放宽成 **2–4 条**，为 EdgeSrf 提供文档载体；
  既有四边补面命令仍要求 4 条（p238 回归口径不变）。

## 3. 内核契约

`GeoBrepChainStep` 新增三种弹 1 压 1 的步骤：

```ts
{ type: 'offset', distance: number }   // BRepOffsetAPI_MakeOffsetShape.PerformByJoin
{ type: 'shell', thickness: number }   // MakeThickSolidBySimple（面/壳 → 实体）
{ type: 'flip' }                       // TopoDS_Shape.Reverse()
```

- 链尾必须是 `trim/sew/offset/shell/flip`；只有基础曲面的对象仍走 `/api/geo/surface`；
- `GeoSurfaceSpec.patch` 接受 2–4 条边界：2 条走 `BRepOffsetAPI_ThruSections`
  （直纹面），3–4 条走 `BRepOffsetAPI_MakeFilling`；
- `GeoSurfaceTessellation.seamCount` 新增可选字段：同一张 face 内出现两次的边数；
  `HTTP /api/geo/surface/tessellate`、`/api/solid/brep/tessellate` 都带出该值。

## 4. 实测数字（真机 wasm）

内核集成测试 `examples/bio-demo-web/src/solid-surface-edit-kernel.integration.test.ts`：

| 操作 | 实测 |
|---|---|
| 4×2 平面 offset +0.5 | 面积 **8**、bounds z **0.5**、1 面、valid；-0.5 → z = -0.5 |
| 4×2 平面 shell 0.1 | 体积 **0.8**、面积 **17.2**、6 面、valid |
| 4×2 平面 flip | 面积 **8**、bounds 不变，网格法向 z 全部 **-1** |
| EdgeSrf 2 条 4 m 平行线 | 面积 **8**、1 面、valid |
| EdgeSrf 3 条三角形边 | 面积 **8**、1 面、valid |
| EdgeSrf 4 条方形边 | 面积 **8**、1 面、valid |
| 整圆旋转面（r=1..2、h=2） | 面积 **56.548667764616276**、seamCount **2** |
| 平面 seamCount | **0** |

`/api/geo/surface-spec` 对 `offset-surface` 返回 `steps: [surface, offset]`；
`options.flipped=true` 时追加 `flip`；`shell-surface` 返回 `[surface, shell]`。
曲面会话按既有 `brep/chain` 路径重放，显示/面积与 `trimmed/joined` 同一条链。

## 5. 能力表（native-only / wasm 限制）

| 能力项 | wasm | native | 说明 |
|---|---|---|---|
| `brep`（偏移/壳/缝合/修剪） | ✅ | 规划中 | `offset-surface` / `shell-surface` 走它 |
| `surfaceBlend`（BlendSrf） | ❌ | native-only | 命令始终禁用 |
| `surfaceFillet`（FilletSrf） | ❌ | native-only | 命令始终禁用 |
| `surfaceMatch`（MatchSrf） | ❌ | ✅（P306） | 握手 `matchSurface`；新入口 `cad3d.surface.match` |
| `surfaceNetwork`（NetworkSrf） | ❌ | ✅（P274） | 原生 sidecar 绑定 `networkSurface` 后可用 |
| `surfaceControlNet` / `trimHistory` / `untrim` | ❌ | native-only | K3 只绑定控制网/untrim 的有限语义 |

四条高级命令的 `disabledReason` 直接复述能力表结论（例如“需要原生 OCCT 能力
surfaceBlend（当前 wasm 后端为 false）”），**不伪造结果**，也不在 wasm 上做近似。

## 6. 已知限制（如实）

- **接缝只检测不调整**：调整闭合面接缝需要 NURBS 控制网；K3 的
  `surfaceControlNet` 是 native-only，wasm 没有该能力。本批不发明“旋转参数域”的
  近似算法。
- **Rebuild 不是 NURBS 升阶/降阶**：它按当前文档定义重放内核 B-Rep/网格，用于
  修复瞬时失败或强制刷新显示；不改变控制点数量/次数。真正的 Rebuild 需要
  `surfaceControlNet`，等 native。
- **NetworkSrf 已在 P274 由原生 sidecar 落地**（2–4 条曲线的 B 样条面）；
  BlendSrf / FilletSrf / MatchSrf 仍未落地：只做能力表/API 契约与命令禁用原因，
  避免“设了但没生效”的假承诺。
- **Shell 对已有的闭合实体仍应使用 `cad3d.brep.shell`**：`shell-surface` 的语义
  是“面/壳加厚”，实测对单张面得到 6 面实体；不做实体挖空。
- **EdgeSrf 只接受开放边**：闭合曲线请用「平面面」或「按曲线修剪」；2 条边界
  走直纹面，3–4 条走填充面，不承诺 G1/G2 连续。
- **偏移距离过大/自交**由内核如实报 422，不返回近似面；命令先预览后写文档，
  失败时来源曲面与文档都不变。

## 7. 验证

```bash
./node_modules/.bin/tsc -b
pnpm run typecheck
pnpm run check:styles
node --test packages/bio-solid/src/*.test.ts
node --test packages/bio-geo-model/src/*.test.ts
node --test packages/bio-plugin-cad3d/client/test/*.test.js
node --test examples/bio-demo-web/src/solid-surface-edit-kernel.integration.test.ts
node docs/ui-mockups/real/p257-acceptance.mjs
node docs/ui-mockups/real/p238-acceptance.mjs   # 回归
node docs/ui-mockups/real/p244-acceptance.mjs   # 回归
node docs/ui-mockups/real/p235-acceptance.mjs   # 回归（若存在）
```

## 8. 实测验收

- `node docs/ui-mockups/real/p257-acceptance.mjs` → **77/77 PASS**
  （偏移/shell/翻转/EdgeSrf 2-3-4 边/重建/接缝、能力阻塞、undo/redo、0 pageerror、
  0 非预期 console error、0 原生 dialog；截图 `/tmp/p257-*.png`）；
- `node docs/ui-mockups/real/p238-acceptance.mjs` → **91/91**（patch 仍要求 4 条，
  旧口径不变）；
- `node docs/ui-mockups/real/p244-acceptance.mjs` → **56/56**；
- `node docs/ui-mockups/real/p235-acceptance.mjs` → **81/81**；
- `node --test examples/bio-demo-web/src/solid-surface-edit-kernel.integration.test.ts`
  → **15/15**（真机 wasm，含 S4 五条新用例）；
- 客户端 827 tests 全 0 fail；bio-solid / bio-geo / bio-geo-model 相关测试 0 fail；
- `tsc -b` 0、`pnpm run typecheck` 0、`pnpm run check:styles` 新增违规 0。

## 9. 提交

- `feat(geo)：offset-shell 文档历史与内核链步骤（P257 S4）`
- `feat(cad3d)：S4 高级曲面编辑命令/对话框/能力阻塞（P257）`
- `test(p257)：S4 真机验收、内核数字与 p238/p244 回归`
- `docs(p257)：S4 交付说明与能力表`
