/**
 * `@building-in-one/bio-sdf` —— libfive wasm SDF 内核（P226）。
 *
 * 上层只依赖本包的 `SdfNode` / `SdfKernel` / `MeshData` 契约；libfive 的 wasm
 * 模块、MPL 许可与 vendor 产物都关在包内。默认实现走 Node worker（超时可终止），
 * `mode:'inline'` 用于 bench / 单线程脚本 / 测试对照。
 */

import { LibfiveSdfKernel } from './kernel.ts'
import type { LibfiveKernelOptions } from './kernel.ts'
import { SdfWorkerKernel } from './worker-client.ts'
import type { SdfWorkerKernelOptions } from './worker-client.ts'
import { sdfError, type SdfKernel } from './types.ts'

export * from './types.ts'
export {
  SDF_KEY_VERSION,
  canonicalJson,
  formatCanonicalNumber,
  normalizeDirection,
  normalizeSdfNode,
  sdfKey,
} from './canonical.ts'
export { SDF_LIMITS, validateSdfMeshRequest, validateSdfNode } from './validate.ts'
export type { SdfValidationProblem } from './validate.ts'
export { LibfiveSdfKernel, createLibfiveSdfKernel } from './kernel.ts'
export type { LibfiveKernelOptions } from './kernel.ts'
export { SdfWorkerKernel } from './worker-client.ts'
export type { SdfWorkerKernelOptions } from './worker-client.ts'
export { computeSdfVertexNormals } from './mesh-data.ts'

/** 内核执行模式：Node worker（默认）或进程内直接调用 wasm。 */
export type SdfKernelMode = 'worker' | 'inline'

/** `createSdfKernel()` 的参数：worker 与 inline 两套选项合并。 */
export interface CreateSdfKernelOptions
  extends SdfWorkerKernelOptions,
    LibfiveKernelOptions {
  /** 缺省 `'worker'`：Node `worker_threads` + 串行队列。 */
  readonly mode?: SdfKernelMode
}

/**
 * 创建 SDF 内核并完成初始化（装载 wasm / 启动 worker）。
 *
 * 默认 worker 模式下本 Promise 解析时 worker 已就绪；之后每个操作都可能以
 * `SdfKernelError` 拒绝，调用方按 `code` 分支。
 */
export async function createSdfKernel(
  options: CreateSdfKernelOptions = {},
): Promise<SdfKernel> {
  const mode = options.mode ?? 'worker'
  if (mode === 'inline') return LibfiveSdfKernel.create(options)
  if (mode === 'worker') return SdfWorkerKernel.create(options)
  throw sdfError('sdf-kernel-error', `未知内核模式：${String(mode)}`, 'mode')
}
