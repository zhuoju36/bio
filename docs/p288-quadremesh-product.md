# P288 网格 M4c：QuadRemesh 最小可用产品（targetEdgeLength 契约）

> 状态：**完成最小可用产品（2026-11-30）**。用户决策：保留 QuadRemesh，契约改为
> `targetEdgeLength`、不承诺目标面数；单用户。P260 的质量探针数据保留不变，
> 但“不注册 `mesh.quadremesh`”的阻塞结论已被本期的产品决策取代。
> 关联：[p260-quadremesh-spike.md](p260-quadremesh-spike.md)（探针与实测数据）、
> [p252-quadremesh-decision.md](p252-quadremesh-decision.md)（M4a 选型）、
> [p250-mesh-boolean.md](p250-mesh-boolean.md)、[p193-remesh.md](p193-remesh.md)、
> [p179-mesh-document.md](p179-mesh-document.md)（网格文档对象）。
> 验收：`docs/ui-mockups/real/p288-acceptance.mjs`（**61 断言**；无 wasm 时
> 30 断言 + 4 条明确 SKIP），日志 `p288-verify-log.txt` / `p288-verify-log-no-wasm.txt`。

## 1. 结论（TL;DR）

1. **QuadRemesh 已产品化**：`mesh.quadremesh` 命令 + 参数对话框 + 命令行
   `mesh.quadremesh [preview|apply|cancel|edge <m>|hint <n>]` + AI 工具
   `cad.mesh_quadremesh`，全部走同一条“预览 → 应用”会话（应用一条 undo）。
2. **契约是目标边长**：`targetEdgeLength`（米）必填；可选 `targetQuadCount`
   只回显对照（`hintDeviation`），**不参与规划、不承诺**。P260 的
   “目标面数偏差 30–47%”不再作为失败判据。
3. **自建 wasm 后端保留全部 3–6 边面**：不再丢非四边面，闭合构件
   `boundaryEdges = 0`（本期立方体 576 个四边形、墙板 1009/1013 四边形）。
   wasm 产物**不入库**，通过 `BIO_QUADREMESH_WASM` 或 `/tmp/p260-quad-wasm`
   装载；找不到时 `/api/mesh/quadremesh` 回 `503 mesh-unavailable`，命令/对话
   框显示禁用原因，不伪造结果。
4. **四边拓扑元数据落地文档**：`GeoMeshDef.quad`（可选）存 `faceOffsets` /
   `faceVertices` 的 base64 与计数；三角渲染、选择、IO **一行不改**。应用时
   与三角化显示网格一起一条 undo 写入；移动/旋转/缩放/复制会带着拓扑走；
   其它几何编辑（焊接/平滑/重网格等）改了几何就丢弃过期拓扑。
5. **质量报告是报告，不是拒绝条件**：四边覆盖率、奇异点、边界/非流形边、
   面积/体积偏差、耗时、提示面数偏差全部回给 UI/HTTP/AI；只有“超大输入 /
   超目标预算 / 预估耗时 / 预估内存”和“实测超时/0 面/结构不合法”会拒绝。
6. **实测（本机，单线程 wasm）**：单位立方体目标 0.1 m → 576 四边、覆盖率
   100%、体积 −0.69%、面积 −4.61%、冷 366 ms / 热 139–184 ms；
   4×3×0.2 带窗洞墙板目标 0.12 m → 1009/1013 四边、覆盖率 99.61%、
   边界 0 / 非流形 0、体积 +1.50%、592–639 ms。
7. **验收**：p288 61/61（真实 wasm）；强制无 wasm 路径 30/30（4 条 SKIP，
   验证 503 与 UI 禁用）；回归 p246（64/64）、p250（76/76）、p235（72/72）全过；
   build / typecheck / check:styles / check:ai-tools 0。

## 2. 实现范围

### 2.1 后端（`@building-in-one/bio-mesh`）

| 文件 | 内容 |
|---|---|
| `src/quad-autoremesher.ts` | `AutoRemesherWasmModule` 注入式后端；闸门常量/预估；调 wasm；实测超时/空结果/结构不合法拒绝；质量报告 |
| `src/quad-quality.ts` | 质量报告（复用 P260 的 `measureQuadProbe` 口径）+ 参考线 + 直白警告 |
| `src/quad.ts` | 既有 `QuadMeshData` / `planQuadRemesh` / `quadMeshStats` / `triangulateQuadMesh`（本期未改契约） |
| `probe/bindings.cpp` + `probe/build-wasm.sh` | P260 已有的自建 binding（保留全部面）；本期未改，产物仍放 `/tmp` |

后端契约要点：

- 输入是**三角** `MeshData`，输出 `QuadMeshData`（3–6 边面全保留）；
- `targetTriangleCount = 2 × targetQuadCount`（上游 CLI 口径），
  `modelType = hard-surface`；
- 先 `planQuadRemesh`（网格/参数校验），再闸门，再调 wasm；
- 返回 `{quadMesh, stats, backend, targetQuadCount, targetEdgeLength, warnings, quality}`；
- `elapsedMs` 超过 `maxDurationMs` 时**丢弃结果**并抛 `mesh-operation-failed`。

闸门（`DEFAULT_QUAD_REMESH_LIMITS`，可按部署覆盖）：

| 闸门 | 默认 | 依据 |
|---|---:|---|
| `maxInputTriangles` | 200,000 | 单线程 wasm 保守上限；16 MB 文档网格也接近上限 |
| `maxTargetQuads` | 20,000 | 单线程下 20k 四边 ≈ 42 s（P260 2.12 ms/四边），先挡 |
| `maxDurationMs` | 20,000 | P260 性能门槛；预估与实测各判一次 |
| `maxEstimatedBytes` | 512 MB | P260 内存门槛；128 MB wasm + 6.6 KB/目标四边 |
| 预估斜率 | 2.12 ms / 6,600 B 每目标四边 | P260 实测外推 |

拒绝是**显式错误**（422 `mesh-operation-failed`，message 带数字与“请放大目标
边长”），不是“降采样后假装达标”。

### 2.2 HTTP（`/api/mesh/quadremesh`）

`examples/bio-demo-web/src/mesh-api.ts`、`quadremesh-wasm.ts`、`server.ts`：

- `POST /api/mesh/quadremesh`：`{meshId, targetEdgeLength, targetQuadCount?}`；
- 服务端读内核三角网格 → 后端重网格 → 三角化显示网格 → `kernel.createMesh`
  （返回新 `meshId`）→ 响应带 `info` / `quad` / `quality` / `stats`；
- `quad` 是两份小端 base64 + 计数；`quality` 是完整质量报告；
- `stats.hintTargetQuadCount` / `hintDeviation` 只在调用方给了提示面数时出现；
- 校验：`targetEdgeLength` 必填正有限数、`targetQuadCount` ≥1 整数、`meshId` 存在；
- wasm 装载：`BIO_QUADREMESH_WASM`（目录或 `autoremesher.js`）→
  `/tmp/p260-quad-wasm`；`BIO_QUADREMESH_WASM_DISABLE=1` 显式禁用；
- 未找到/装载失败 → `503 mesh-unavailable`，message 带构建方法；
- 只在**校验通过后**才装载 wasm；失败不缓存，补构建后无需重启。

### 2.3 文档层（`@building-in-one/bio-geo` / `@building-in-one/bio-geo-model`）

`GeoMeshDef.quad?: GeoMeshQuadDef`（P288）：

```ts
interface GeoMeshQuadDef {
  faceOffsetsBase64: string   // Uint32 小端；首 0、单调、末 = faceVertices 长度
  faceVerticesBase64: string  // Uint32 小端；每面 3–6 角
  faceCount: number
  quadCount: number
}
```

- **三角渲染不变**：视口/选择/OBJ/STL/PLY 仍只读 `indices`；`quad` 只做附属
  元数据（质量核对、导出 n-gon 的原料、后续编辑参考）；
- 校验（`validateMeshQuadObject`）：base64 可解、4 字节对齐、偏移单调、
  每面 3–6 角、索引 < vertexCount、计数与实际一致、计入 16 MB 上限；
- 写闸门语义：`quad` 键存在 = 替换/删除；省略时**几何没变才保留**，
  `positions`/`indices` 变了就丢弃（避免旧拓扑指向错顶点）；
- 移动/旋转/缩放（`geo-transform` 的 update patch）与复制（batch create）
  会带着 `quad` 走；块展开复制 quad；其它编辑（焊接/平滑/重网格/减面…）丢弃；
- 撤销快照/保存重开/块定义深拷贝都保留 `quad`。

`POST /api/geo/update` 的 mesh patch 白名单新增 `quad`
（`{faceOffsetsBase64, faceVerticesBase64}`，计数由服务端从字节重算）；
`POST /api/geo/objects` 也接受可选 `quad`（复制网格时用）。

### 2.4 客户端（`bio-plugin-cad3d`）

- 命令：`cad3d.geo.mesh-quadremesh`（功能区“网格/编辑”组，图标区分三角重建）；
- 命令行：`mesh.quadremesh [preview|apply|cancel|edge <m>|hint <n>]`
  （`?mesh.quadremesh` 有完整帮助）；
- 对话框：`openMeshQuadRemeshDialog`（目标边长默认按表面积估算 ≈1000 个四边形，
  再按包围盒对角线夹住；提示面数可留空）；
- 会话：`MESH_EDIT_OPS` 增加 `quadremesh`，走同一 `previewEdit`/`applyEdit`：
  预览不写文档（pending 快照只含质量标量），应用一次 `update` 写三角网格 +
  `quad`（一条 undo）；服务端缺 `quad` 视为坏响应；
- dock 提示行/通知显示质量摘要（覆盖率/奇异点/边界/体积/面积/耗时/首条警告）；
- 视口半透明预览复用 P246 的 `setMeshEditPreview`。

### 2.5 AI 工具

`cad.mesh_quadremesh`（`impact: reversible`，required `objectId` +
`targetEdgeLength`）：直接应用一条 undo，只回标量（四边/面数、覆盖率、
边界/非流形边、面积/体积偏差、耗时、warnings、`hintDeviation`），不回
`checks`/逐面数组。手册 `docs/ai-tools/cad-mesh.md` 与 `index.md` 已同步，
`check:ai-tools` 通过（170 个工具 / 13 主题）。

## 3. 质量与性能实测

单线程 wasm；产物 `autoremesher.wasm` **745,017 B**，
sha256 `5f7d626e16a7bfbfc7ad669be169052fd0ed41fc42fd9e7c528b3a7acc713329`
（与 P260 同一构建，不入库）。

| 夹具 | 输入 | 目标边长 | 预估目标四边 | 实际四边 / 总面 | 覆盖率 | 边界边 | 非流形 | 体积偏差 | 面积偏差 | 耗时 |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 单位立方体 | 12 tri | 0.10 m | 600 | 576 / 576 | 100.00% | 0 | 0 | −0.69% | −4.61% | 冷 366 ms / 热 139–184 ms |
| 带窗洞墙板 | 48 tri（4×3×0.2，洞 1.6×1.4） | 0.12 m | 1,633 | 1,009 / 1,013 | 99.61% | 0 | 0 | +1.50% | — | 592–639 ms |

读法：

- 立方体的“面积 −4.61%”是尖角被圆化的可见后果（P260 已记录），体积靠相对面
  平衡仍在 1% 内；报告如实回给用户，不藏。
- 墙板的“实际四边 62% 于估算目标”再次证明**面数不是合同**：契约只承诺
  目标边长与四边主导，本期验收只对覆盖率/水密/体积/不丢面设参考。
- 报告里立方体“内部奇异点 8/8”是数学事实（四边立方体 8 个角都是 3 价），
  不是后端缺陷；UI 用“奇异点 8/578”展示。

## 4. 验收与复现

```bash
# 0) 构建 TypeScript（验收脚本 import dist；服务端运行 TS）
pnpm run build

# 1) 真实 wasm（已构建时直接用；没有就跳过并验证禁用）
node packages/bio-mesh/probe/build-wasm.sh        # 需要 emsdk + 网络，产物 /tmp
node docs/ui-mockups/real/p288-acceptance.mjs     # 61/61 PASS
BIO_P288_FORCE_NO_WASM=1 BIO_P288_LOG=/tmp/p288-no-wasm.log \
  node docs/ui-mockups/real/p288-acceptance.mjs  # 30/30 PASS，4 SKIP

# 2) 回归
node docs/ui-mockups/real/p246-acceptance.mjs     # 64/64
node docs/ui-mockups/real/p250-acceptance.mjs     # 76/76
node docs/ui-mockups/real/p235-acceptance.mjs     # 72/72

# 3) 静态检查
pnpm run build && pnpm run typecheck && pnpm run check:styles && pnpm run check:ai-tools
pnpm test                                         # 全量单测（含 bio-mesh/geo/store/client）
```

p288 断言覆盖：API 真实 wasm（立方体 + 墙板）、quad 布局自洽、提示面数对照、
参数/未知 id/禁用/闸门错误、命令帮助、对话框默认值/空值校验/预览/应用/undo、
文档 `quad` 持久化、命令行 preview/cancel/闸门失败、AI 工具成功/失败零写入、
0 pageerror / 0 非预期 console / 0 原生 dialog、截图。

## 5. 已知限制 / 未完成（如实）

1. **单线程 wasm 阻塞事件循环**：重网格在 Node 主线程同步执行（典型 0.1–0.7 s；
   闸门上限 20 s 时会阻塞）。没有搬进 worker，也没有“取消正在跑的重网格”。
   100k 四边在 P260 就外推 ≈212 s，本期用 `maxTargetQuads = 20k` 直接拒绝。
2. **质量不设自动拒绝**：四边覆盖率 <90%、体积 >2% 等只进 warnings/报告。
   这是本期产品决策（契约不承诺面数），不是“质量已达标”；P260 的开放边界改写
   7.23%、粗目标缩体积等失败仍然存在。
3. **预览应用依赖文档签名**：预览后几何被改过会拒绝应用并要求重新预览
   （复用 P246 的 `definitionHash` 机制）；这条路径不是本期新增测试重点。
4. **变换/复制的 quad 保留**靠“顶点顺序不变”的前提；块展开同理。若将来有
   重排顶点的编辑（合并/拆分顶点等），必须显式丢弃或重映射 `quad`。
5. **AI 工具只走“直接应用”**（一条 undo），不暴露预览；预览/应用是命令与
   对话框的交互。需要先看质量报告时用 UI 命令。
6. **未测**：真实部署下的内存 RSS（只有预估闸门）、多用户并发、UV/材质/guide
   curves/SubD、100k 四边的完整跑（已被闸门拒绝）。
7. **wasm 产物不入库**：部署必须自行构建/分发并用 `BIO_QUADREMESH_WASM`
   指向产物；未生成 `THIRD_PARTY_LICENSES` 增量（P260 §10 的许可说明仍适用，
   AutoRemesher 1.2.0 MIT / Eigen MPL2 / meshoptimizer MIT / isotropicremesher MIT）。

## 6. 许可证与供应链

- AutoRemesher 1.2.0（pinned commit `4a49f82`，MIT）wasm；自建 binding（MIT）
  与 `tbb_shim`/`patches` 来自 P260 目录（liriliri/wasm-builds，MIT）。
- wasm 产物（745 KB）**不提交**；本机 sha256 见 §3，仅用于复现/比对。
- 新增运行期依赖：无（`@building-in-one/bio-mesh` 仍零依赖；wasm 由部署侧注入）。

## 7. 本期提交

1. `feat(mesh)：AutoRemesher wasm 四边重网格后端与质量报告（P288）`
   —— `quad-autoremesher.ts` + `quad-quality.ts` + 单测 + index 导出；
2. `feat(mesh)：quadremesh 文档层拓扑元数据与 HTTP 路由（P288）`
   —— `bio-geo`（类型/校验/编解码/克隆/块展开）+ store + geo-api + `/api/mesh/quadremesh` + wasm 装载；
3. `feat(cad3d)：mesh.quadremesh 命令/对话框/预览应用 + AI 工具（P288）`
   —— 客户端会话/命令/对话框/功能区 + `cad.mesh_quadremesh` + 手册/index；
4. `test(p288)：四边重网格真机验收与回归（≥25 断言）`
   —— `p288-acceptance.mjs` + 两份 verify log + 本文件。

不 push、不 merge。
