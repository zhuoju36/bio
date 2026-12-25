# P245 SDF UI addon 与独立标签页

> 状态：**完成（2026-11-30）**
> 关联：[p226 SDF 内核](../../../packages/bio-sdf/README.md)、
> [p179 网格文档](p179-mesh-document.md)、[p213 Ribbon 标签页](p213-ribbon-tabs.md)、
> [ADR-0054](../../adr/0054-occt-wasm-first-3d-cad-kernel.md)。
> 验收：`docs/ui-mockups/real/p245-acceptance.mjs`（**75/75**）。

## 1. 交付范围

新增 **SDF 页签**（固定在「网格」之后、「注释」之前），5 组 **19 条命令**：

| 组 | 命令 | 行为 |
|---|---|---|
| 创建 | `cad3d.sdf.sphere` / `.box` / `.cylinder` / `.cone` / `.torus` / `.plane` | 对话框输参数（米），创建客户端 SDF 对象 |
| 组合 | `.union` / `.smooth-union` / `.subtract` / `.intersect` | 选两个 SDF 对象生成新对象；源对象保留 |
| 变换 | `.translate` / `.rotate` / `.scale` / `.offset` | 对选中对象包一层变换，**替换根节点**（不新建对象） |
| 网格 | `.mesh-preview` / `.to-mesh` | 服务端 libfive worker 提近似网格；预览只画，转网格才写文档 |
| 设置 | `.resolution` / `.select-object` / `.delete-object` | 分辨率 + 无界树求解范围 / 切换当前对象 / 删会话对象 |

- 页签顺序：文件 → 编辑 → 视图 → 曲线 → 曲面 → 实体 → 网格 → **SDF** → 注释 → 变换 → 工具；
- 布局仍由 `client/ribbon-layout.js` 统一覆盖：157 条命令（154 CAD + 3 宿主），SDF 页签 `order: 88.5`；
- 状态栏新增「SDF · 未创建 / SDF · <对象名>」，点击打开对象选择对话框。

## 2. 架构与边界

```
SDF 页命令 / 对话框
  └─ geo-sdf-session.js（客户端会话）
       ├─ objects[]：SDF 树（只在当前页面）
       ├─ preview：服务端返回的网格 + 溯源信息
       └─ POST /api/sdf/mesh ── 服务端 libfive Node worker
                                  └─ Dual Contouring → JSON 网格
       └─ geoSession.create({kind:'mesh', …}) ── 文档网格对象（一条 undo）
```

### 2.1 为什么内核在服务端

与 ADR-0054 同一口径：wasm 与 worker 留在内核侧，浏览器只收网格。`bio-sdf`
的 loader 是 Node 实现（`node:fs` / `node:worker_threads`），直接搬到浏览器需要
另一套 fetch/worker 适配；P245 的目标是 UI 链路，所以不复制内核。副作用是
**预览依赖 `/api/sdf/mesh` 可用**：端点 404/503 时命令给出服务端原文，不伪造
网格。

### 2.2 为什么 SDF 树先放客户端会话

文档 schema 加 `sdf` 节点会连带改校验、序列化、undo、AI 工具、3dm 交换、块内
嵌几何；P245 先用最小链路验证「搭树 → 预览 → 落网格」是否好用。因此：

- SDF 树**不在** `/api/geo/*` 里，刷新/切换页面即丢；
- 转成网格对象后才进入文档，才会出现在左栏、可撤销、可导出；
- **后续**若要持久化，把 `objects[].node` 映射成文档字段即可；会话公开方法
  （`addPrimitive` / `addCombine` / `applyTransform` / `preview` / `toMesh`）
  不需要改，服务端 `/api/sdf/mesh` 仍然无状态。

### 2.3 包围盒与分辨率

- 内核只对「内容包围盒 + padding」求值。客户端 `sdfNodeBounds` 对有限树推导
  AABB：基元直接算；`union` 取并、`smoothUnion` 额外外扩 k、`intersect` 取交、
  `subtract` 用被减对象 a、变换按旋转后的八角点重算、`scale`/`offset` 按比例
  与偏移缩放；`plane` 与「含平面的并集」返回无界，退回「设置」里的求解范围
  （默认 ±5 m）；
- `intersect(plane, box)` 仍能推导出有限盒，这是把无限半空间截成实体的推荐用法；
- 分辨率是目标最长轴 cell 数，内核 octree 会向上取整到 2 的幂（返回 `cells` 是
  实际值）。交互预览默认 64；需要更细的网格时在对话框调高（越高越慢）。

## 3. 输出口径（必须说清）

**SDF 的输出是 Dual Contouring 近似三角网格，不是 B-rep。** 见 README 的
「已知边界」：厚度需要 ≥2 cell、非均匀 scale 是近似距离、float32 精度、
单线程 wasm。UI 在以下位置固定写明，避免用户误以为是实体：

- 页签命令的 `hint`（例如「近似网格，不是 B-rep」）；
- 每个 SDF 对话框的提示行；
- 预览/转换成功的通知与状态栏 tooltip；
- 本文件与验收脚本标题。

转成网格对象后它就是一个普通 `kind:'mesh'` 文档对象：可以走既有网格布尔/
减面/修复/测量/导出，但**不会**变成可倒角/抽壳的 B-rep 实体。

## 4. 交互细节

- **非模态对话框**：打开后仍可转视角；同一对话框 id 只开一个；
- **零写入校验**：非数字/零半径/零法向/A=B/分辨率越界/范围 max≤min 都在表单
  内联报错，不发 `POST /api/sdf/mesh`、不写文档；
- **串行**：预览/转网格经会话队列串行，连点按钮不会并发打同一棵树；建树/选择/
  变换是纯本地同步操作；
- **预览失效**：树变化、选对象、改分辨率/求解范围都清掉旧预览与视口网格，避免
  「参数变了画面没变」；
- **转换语义**：有同树/同参数预览就复用，没有就先补一次预览；写文档成功后清掉
  预览（文档网格自己会画，避免两层几何重叠）；SDF 树保留，可再次转换；
- **视口**：预览是独立 Group（绿、半透明、不参与拾取、不随文档 `rebuild` 清理），
  转网格后由文档网格接管；删除/重建视口时从会话重新挂回；
- **删除**：只删客户端 SDF 对象；已转换的文档网格保留（文档自己的 undo 管它）。

## 5. 服务端路由

`POST /api/sdf/mesh`，body 与 `bio-sdf` 的 `validateSdfMeshRequest` 完全一致：

```json
{
  "node": { "op": "sphere", "r": 1 },
  "bounds": { "min": [-1.2, -1.2, -1.2], "max": [1.2, 1.2, 1.2] },
  "resolution": 64
}
```

成功回 `{ok:true, mesh:{positions,indices,normals?}, cells, meshMs, vertexCount,
triangleCount, minFeature, bounds, resolution, padding, key, cached}`。

| 错误码 | HTTP | 触发 |
|---|---|---|
| `sdf-invalid-tree` | 400 | 树/参数不合法（包内校验器第一条问题作 message/field） |
| `sdf-mesh-empty` | 422 | 表面不在盒内，或单独对无限平面求网格 |
| `sdf-mesh-timeout` | 504 | 单次 mesh 超过内核预算（默认 60 s） |
| `sdf-kernel-error` | 503 | wasm/worker 崩溃等非请求错误 |
| `sdf-unavailable` | 503 | worker/wasm 装载失败（HTTP 边界码，懒加载失败不缓存） |
| `sdf-route-not-found` | 404 | 非 `POST /api/sdf/mesh` |

实现：`examples/bio-demo-web/src/sdf-api.ts`（纯函数 + 假内核可单测）、
`server.ts` 只做 cad3d 门禁 / 懒加载 / 读 body / 写 JSON。首次请求才启动
worker，与 OCCT/manifold 内核互不拖累。

## 6. 验证

```
pnpm run build                                   # 0
pnpm run typecheck                               # 0
pnpm run check:styles                            # 新增违规 0
node --test packages/bio-plugin-cad3d/client/test/*.test.js   # 731 pass / 0 fail
node --test examples/bio-demo-web/src/*.test.ts               # 1314 pass / 0 fail
node docs/ui-mockups/real/p245-acceptance.mjs                 # 75/75
node docs/ui-mockups/real/p235-acceptance.mjs                 # 81/81（回归）
node docs/ui-mockups/real/p238-acceptance.mjs                 # 91/91（回归）
```

p245 真机验收覆盖：页签位置/19 命令/5 组、六种基元对话框、非法参数零写入、
四种组合、A=B 拒绝、四种变换（含度→弧度）、分辨率、预览三角数与视口一致、
单独平面 422 原文、plane∩box 预览、改分辨率清预览、转网格/选中/计数/base64、
无预览自动补预览、两条 undo、撤销重做不影响 SDF 树、删除对象、刷新后 SDF 树
清空而文档网格仍在、文档 JSON 不含 SDF 树、0 pageerror / 0 非预期 console /
0 原生 dialog。

截图：`/tmp/p245-01-sdf-tab.png`（页签与命令组）、`p245-02-sdf-tree.png`
（对象选择对话框）、`p245-03-sdf-preview.png`（plane∩box 预览）、
`p245-04-sdf-mesh.png`（转成的文档网格）。

## 7. 偏差 / 限制 / 后续

- **没有独立插件/能力层**：SDF 作为 cad3d 内置能力（与 `docs/bundle.md` 当前
  表态一致），未拆 `bio-plugin-sdf` / bundle layer。页签在 profile 装了 cad3d 时
  出现；未装 cad3d 时整个三维插件不加载，页签自然不存在。
- **SDF 树未进文档 schema**：刷新即丢（验收显式钉住）。后续若要持久化，需要
  ADR/文档 schema 变更（序列化、校验、undo、AI 工具、3dm/块内嵌），本任务不做。
- **没有独立 SDF 树面板**：对象浏览/切换用「选择 SDF 对象…」对话框与状态栏；
  树结构在调试钩子 `__cad3dGeo.sdfState()` 里完整可读。更完整的树面板属于后续 UX。
- **预览不参与 fit / 点选**：预览是只读叠加层，避免抢文档对象的选择；需要看清
  时用「视图 → 适应窗口」（文档对象）或手动缩放。空文档首帧用默认相机。
- **单独平面出不了网格**：内核契约如此（422 `sdf-mesh-empty`）；请与盒求交。
- **分辨率上限 256 / 单线程**：192 以上明显变慢；没有取消按钮，超时由内核
  `sdf-mesh-timeout` 兜底（默认 60 s）。
- **转网格是近似三角网**：不生成 B-rep；无 NURBS/倒角/抽壳语义。需要 B-rep 时
  走既有实体命令（OCCT）。
- **预览/转换不做客户端缓存**：草稿树每次预览都请求内核；会话内 LRU 只在
  `bio-sdf` worker 层，键是 `sdfKey`（同树/同参数会命中 `cached`）。
- **未接 AI 工具**：`cad3d.sdf.*` 目前只有功能区/命令行入口，没有 `cad.sdf_*`
  客户端 AI 工具（P189/P202 的工具表未扩展）。

## 8. 提交

1. `feat(sdf): 新增 /api/sdf/mesh 与 libfive 内核适配（P245）`
2. `feat(sdf): 新增 SDF 工具页、客户端会话与预览/转网格（P245）`
3. `test(p245): SDF UI 真机验收与交付文档`
