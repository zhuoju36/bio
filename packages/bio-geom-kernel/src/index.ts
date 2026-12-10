/**
 * `@building-in-one/bio-geom-kernel` —— geom-rs 后端适配（P316）。
 *
 * 分层：
 * - `@building-in-one/bio-solid`：`SolidKernel` 契约与能力表（跨后端）；
 * - `@building-in-one/bio-geom`：中性 B-Rep 与 `geom-sidecar` 的 Node 发现；
 * - 本包：把 `geom-sidecar --model` 的 NDJSON 会话适配成 `SolidKernel`。
 *
 * 只从 Node 导入（spawn 进程 / 读 `/proc`）：不进浏览器包。上层（demo 服务端）
 * 通过 `GeomRustKernelFactory` 注入，不直接 import 本包的任何传输细节。
 *
 * ```ts
 * import { GeomRustKernelFactory } from '@building-in-one/bio-geom-kernel'
 *
 * const kernel = await new GeomRustKernelFactory().create()
 * const box = await kernel.create({ kind: 'box', size: [1, 1, 1] })
 * const { mesh } = await kernel.tessellate(box.bodyId)
 * await kernel.close()
 * ```
 */

export { GeomModelSession } from './session.ts'
export type {
  GeomModelRequestOptions,
  GeomModelResponse,
  GeomModelSessionOptions,
} from './session.ts'
export { GEOM_SIDECAR_BIN_ENV, GeomRustKernel, GeomRustKernelFactory } from './kernel.ts'
export type {
  GeomKernelBodyKind,
  GeomKernelCreateBodySpec,
  GeomRustKernelOptions,
} from './kernel.ts'
