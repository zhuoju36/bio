# `@building-in-one/bio-sdf`

libfive wasm SDF 内核：用 **f-rep（函数表示）** 建树，再用 **Dual Contouring**
提出水密三角网格。产物是与 [`bio-mesh`](../bio-mesh) 同构的 `MeshData`，下游的
减面 / 流形校验 / 导出直接复用，不需要认识 libfive。

> 本包只做**几何内核**：不做 HTTP、UI、文档对象或磁盘缓存。P226 第一版。
>
> 许可：BiO 自己的 TS / `wrapper.cpp` 是 **MIT OR Apache-2.0**；随包分发的
> libfive / Eigen wasm 是 **MPL-2.0**，Boost 是 **BSL-1.0**，Emscripten runtime
> 是 **MIT/UIUC**。详见 [`NOTICE`](NOTICE) 与
> [`vendor/libfive/SOURCE_OFFER.md`](vendor/libfive/SOURCE_OFFER.md)。

## 快速开始

```ts
import { createSdfKernel } from '@building-in-one/bio-sdf'

const kernel = await createSdfKernel() // 默认 Node worker，解析时 wasm 已就绪

const result = await kernel.mesh(
  {
    op: 'smoothUnion',
    k: 0.2,
    children: [
      { op: 'box', size: [2, 2, 2] },
      { op: 'sphere', r: 1.2 },
    ],
  },
  { min: [-1.3, -1.3, -1.3], max: [1.3, 1.3, 1.3] },
  64,   // resolution
  0.02, // padding（米）；省略时默认 1.5 cell
)
console.log(result.triangleCount, result.mesh.positions.length)
await kernel.close()
```

`createSdfKernel()` 默认走 Node `worker_threads`（超时可终止、不卡主线程）；
脚本 / bench 可以用 `createSdfKernel({ mode: 'inline' })`。

## 树（`SdfNode`）

所有基元都位于**局部原点**，位移/旋转/缩放用一元变换包裹：

| op | 字段 | 备注 |
|---|---|---|
| `sphere` | `r` | `r > 0` |
| `box` | `size: [x,y,z]` | 全尺寸（不是半尺寸） |
| `cylinder` | `r`, `h` | 轴为 Z，中心在原点 |
| `cone` | `r1`, `r2`, `h` | 轴为 Z，`r1` 在 `z=-h/2` |
| `torus` | `R`, `r` | 绕 Z 轴 |
| `plane` | `normal`, `offset?` | 无限半空间；**不能单独 mesh** |
| `union` / `intersect` | `children` | `min` / `max` 链 |
| `smoothUnion` | `k > 0`, `children` | 多项式 smin |
| `subtract` | `children: [a,b]` | `max(a,-b)`，恰好两个 |
| `translate` | `by`, `child` | 坐标替换 |
| `rotate` | `euler`（弧度）, `child` | `R = Rz·Ry·Rx` |
| `scale` | `by: number \| [x,y,z]`, `child` | 非均匀时 SDF 是近似距离 |
| `offset` | `amount`, `child` | 正数外扩 |

校验（`validateSdfNode`）不抛异常，返回 `{ path, message }[]`：深度 ≤ 32、
节点数 ≤ 512、参数有限、组合节点子节点数、`smoothUnion.k > 0`、旋转角有限、
`bounds` 有限、`resolution ∈ [64,256]` 整数、`padding ≥ 0`。`path` 同时作为
`SdfKernelError.field`。

## 包围盒、resolution 与 cells

- `bounds` 是**内容**包围盒；内核按 `padding` 外扩。省略 `padding` 时默认
  `1.5 × cell`；显式给 `0` 也会补到至少 **半个实际 cell**（libfive 对贴在
  区域边界的表面会缺面，spike 实测球精确相切时有 24 条 boundary edge）。
- `resolution` 是目标最长轴 cell 数。libfive 把 octree level 取整到 2 的幂，
  所以 `cells` 可能大于请求值（192 → 256；非立方区域短轴 cells 更少）。
  返回值里的 `cells` 是实际值，不要假设等于 `resolution`。
- 192 单线程约 3 s、heap 229 MB；再往上（512 cells）约 10 s+ / ~1 GB，不在
  第一版推荐范围。默认建议 96/128，交互预览 64，导出 192。

## 返回值（`SdfMesh`）

```ts
interface SdfMesh {
  mesh: MeshData            // positions/normals/indices/faceOfTriangle/edges
  cells: number             // 实际每轴 cell 数
  meshMs: number            // wasm 内部计时
  vertexCount: number
  triangleCount: number
  minFeature: number        // 最长边 / resolution，米
  bounds: SdfBounds         // 已含 padding
  resolution: number
  padding: number           // 实际生效值
  key: string               // sdfKey 稳定缓存键（sha256）
  cached: boolean           // 是否命中 worker 内 LRU
}
```

`normals` 是面积加权顶点法线（单位向量，孤立顶点退回 `[0,0,1]`）；
`faceOfTriangle` 全 0（网格没有 B-Rep 面），`edges` 为空。`mesh()` 内部
自建自销句柄；`createTree` 留给需要复用优化树的高级调用方。

缓存键由 `sdfKey(node, bounds, resolution, padding, kernelVersion)` 生成：
对象键排序、数字 9 位有效、`plane.normal` 单位化、`plane.offset` 默认 0、
`scale.by` 数字广播、`kernelVersion` 与 mesher 名参与。worker 内 LRU 容量
默认 8（0 关闭），命中时返回深拷贝，改返回值不会污染缓存。

## 错误码

| code | 触发 |
|---|---|
| `sdf-invalid-tree` | 树/参数不合法；`field` 指向 `node.r`、`resolution`、`padding`、`bounds.max[0]`… |
| `sdf-mesh-empty` | libfive 返回空网格；最常见是无限平面单独 mesh，或表面在 bounds 外 |
| `sdf-mesh-timeout` | 单次 mesh 超过 `meshTimeoutMs`（默认 60 s）；worker 已终止，旧句柄失效 |
| `sdf-kernel-error` | wasm 装载失败、worker 崩溃/OOM、API 误用、内核已关闭；`field` 为 `wasm`/`worker`/`mesh`/`kernel` |

错误是**值**（`SdfKernelError { code, message, field? }`），跨 worker 原样传输；
`isSdfKernelError` 按形状判断，HTTP 层按 `code` 决定 400/422/504/503。

`meshTimeoutMs` 只约束 mesh；`createTree` / `dispose` / `heapBytes` 使用独立的
`operationTimeoutMs`（默认 10 s）。否则把 mesh 预算调小时，超时后的重启探活会被
同一个预算误伤，看起来像内核错误。

## 已知边界

- **无限平面**不能单独出网格：`{op:'plane'}` 直接 mesh 会得到
  `sdf-mesh-empty`；与 box 求交后可用（`intersect(plane, box)`）。
- **薄壁**需要 ≥ 2 个 cell 才可靠：spike 实测 0.02 球壳在 res=128（≈1.2 cell）
  产生非流形边且体积偏小，res=192（≈2.4 cell）才 watertight。封装层不自动
  推断壁厚，调用方要按最小壁厚选 resolution。
- **非均匀 scale** 的 SDF 是近似距离（符号/体积正确），依赖“精确欧氏距离”的
  算法要谨慎。
- **float32**：libfive 内部是 float，建筑尺度（米）足够；< 1e-5 m 的特征不要
  指望。
- **fenv**：wasm 上 `fesetround` 是 no-op，Boost.Interval 的定向舍入不生效；
  实测 watertight 且体积误差 <0.03%，但这是未形式化保证的风险。缓解手段是
  外扩 bounds + golden 用例回归。
- **单线程**：没有 pthread / SharedArrayBuffer，不需要 COOP/COEP；浏览器主线程
  也能跑，只是会阻塞，所以默认走 worker。

## 第一版偏差（P226）

- **只实现 Node `worker_threads`**。浏览器加载器已用 `new URL` 预留资产定位，
  但 `loader.ts` 静态依赖 `node:fs`；浏览器需要另做 fetch/`?url` 适配。
- **不做 HTTP / UI / 文档对象 / 磁盘缓存**；只做内存 LRU（≤8）。
- **不在 CI 重建 wasm**：产物是预编译的，`check:wasm` 校验 SHA-256/体积；
  重建脚本与源码 offer 见 `vendor/libfive/SOURCE_OFFER.md`。
- **未实现 pthread**：单线程 wasm，192 以上分辨率走离线/原生 sidecar 是后续事。

## 开发

```bash
pnpm --filter @building-in-one/bio-sdf run build
pnpm --filter @building-in-one/bio-sdf run typecheck
pnpm --filter @building-in-one/bio-sdf test
pnpm --filter @building-in-one/bio-sdf run check:wasm
pnpm --filter @building-in-one/bio-sdf run bench
```

wasm 版本：`vendor/libfive/dist/libfive_sdf.wasm` 841,166 B
（SHA-256 `dbf902d469ab96c7f13fb5a04d6c3bf3ec0b3f9cba45039a3d2a840092dc7ca4`），
glue 159,261 B。`kernel.version` 形如
`libfive@918387a (MPL-2.0), single-threaded wasm, dual contouring + bio-sdf-wrapper@1`。

MPL-2.0 合规：`vendor/libfive/LICENSE-libfive`（MPL 全文）、`patches/`（5 个
单线程补丁）、`wrapper.cpp`、`sources.txt`、`wasm-manifest.json` 随包分发；
源码获取与重建见 `vendor/libfive/SOURCE_OFFER.md`。不要删除这些文件。
