/**
 * AutoRemesher wasm 的**部署侧装载器**（P288 / M4c）。
 *
 * 为什么不在 `@building-in-one/bio-mesh` 里直接 `require`/`fs`：网格包要保持零运行时
 * 依赖、浏览器可用；wasm 产物也**不入库**。所以装载与路径发现放在 demo 服务端，
 * 由 `server.ts` 注入 `/api/mesh/quadremesh`。
 *
 * 查找顺序（与 p288 验收脚本同一口径）：
 *  1. `BIO_QUADREMESH_WASM`：目录，或 `autoremesher.js` 文件路径；
 *  2. `/tmp/p260-quad-wasm`（P260 探针构建脚本的默认输出）。
 *
 * 产物需要：
 *  - `autoremesher.js`（Emscripten 工厂，`EXPORT_ES6=0` 的 CJS 形态）；
 *  - `autoremesher.wasm`（同目录）。
 *
 * 找不到时 `get()` 返回 `null`（**禁用**，不伪造后端）；HTTP 层据此回
 * `503 mesh-unavailable`，命令/对话框原样显示原因。构建方法：
 *
 * ```bash
 * source ~/dev/emsdk/emsdk_env.sh
 * packages/bio-mesh/probe/build-wasm.sh
 * ```
 *
 * 许可证：AutoRemesher 1.2.0（pinned commit `4a49f82`，MIT）；自建 binding 与
 * `tbb_shim`/`patches` 见 `packages/bio-mesh/probe/`。wasm 产物随部署分发，
 * 不进仓库。
 */

import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'

import {
  AUTOREMESHER_WASM_BACKEND,
  createAutoRemesherQuadBackend,
} from '@building-in-one/bio-mesh'
import type {
  AutoRemesherQuadRemeshBackend,
  AutoRemesherWasmModule,
} from '@building-in-one/bio-mesh'

/** 一个 wasm 产物目录（两个文件都在才算完整）。 */
export interface QuadRemeshWasmArtifact {
  readonly dir: string
  readonly jsPath: string
  readonly wasmPath: string
}

/** 默认回退目录：P260 探针构建脚本的输出（产物不入库）。 */
export const DEFAULT_QUADREMESH_WASM_DIR = '/tmp/p260-quad-wasm'

/**
 * 解析 wasm 产物；`BIO_QUADREMESH_WASM` 可指向目录或 js 文件。
 *
 * 不做网络/构建动作：找不到就返回 `null`，由调用方决定禁用与提示。
 */
export function resolveQuadRemeshWasmArtifact(
  env: NodeJS.ProcessEnv = process.env,
): QuadRemeshWasmArtifact | null {
  // 显式关闭（部署不想启用四边形重网格，或验收要验证禁用路径）：
  // 不影响其它网格命令，也不去猜产物路径。
  if (env['BIO_QUADREMESH_WASM_DISABLE'] === '1') return null
  const candidates: string[] = []
  const configured = env['BIO_QUADREMESH_WASM']
  if (typeof configured === 'string' && configured.trim() !== '') {
    const value = resolve(configured.trim())
    candidates.push(value.endsWith('.js') ? dirname(value) : value)
  }
  candidates.push(DEFAULT_QUADREMESH_WASM_DIR)
  for (const dir of candidates) {
    const jsPath = join(dir, 'autoremesher.js')
    const wasmPath = join(dir, 'autoremesher.wasm')
    if (existsSync(jsPath) && existsSync(wasmPath)) return { dir, jsPath, wasmPath }
  }
  return null
}

/** wasm 后端提供者：成功缓存实例；找不到产物时不缓存失败（补构建后无需重启）。 */
export interface QuadRemeshBackendProvider {
  /** 已装载后端；找不到产物返回 `null`（明确禁用）。 */
  get(): Promise<AutoRemesherQuadRemeshBackend | null>
  /** 最近一次不可用的原因（`get()` 返回 null 时有值）。 */
  unavailableReason(): string | null
  /** 产物信息（诊断/面板显示；找不到时为 null）。 */
  artifact(): QuadRemeshWasmArtifact | null
}

/** 装载参数（测试可注入；默认读环境与真实 fs）。 */
export interface CreateQuadRemeshBackendProviderOptions {
  readonly env?: NodeJS.ProcessEnv
  /** 工厂注入（测试用）；缺省走 `createRequire` 加载产物。 */
  readonly loadModule?: (artifact: QuadRemeshWasmArtifact) => Promise<AutoRemesherWasmModule>
}

function defaultLoadModule(
  artifact: QuadRemeshWasmArtifact,
): Promise<AutoRemesherWasmModule> {
  const require = createRequire(import.meta.url)
  const factory: unknown = require(artifact.jsPath)
  if (typeof factory !== 'function') {
    throw new Error(`${artifact.jsPath} 没有导出 Emscripten 工厂函数`)
  }
  return (factory as () => Promise<AutoRemesherWasmModule>)()
}

/** 创建 wasm 后端提供者（懒加载：第一次四边形重网格请求才装载）。 */
export function createQuadRemeshBackendProvider(
  options: CreateQuadRemeshBackendProviderOptions = {},
): QuadRemeshBackendProvider {
  const env = options.env ?? process.env
  const loadModule = options.loadModule ?? defaultLoadModule
  let backend: AutoRemesherQuadRemeshBackend | null = null
  let pending: Promise<AutoRemesherQuadRemeshBackend | null> | null = null
  let reason: string | null = null

  function artifactNow(): QuadRemeshWasmArtifact | null {
    return resolveQuadRemeshWasmArtifact(env)
  }

  async function load(): Promise<AutoRemesherQuadRemeshBackend | null> {
    const artifact = artifactNow()
    if (artifact === null) {
      reason =
        `未找到 AutoRemesher wasm（BIO_QUADREMESH_WASM 或 ${DEFAULT_QUADREMESH_WASM_DIR}）：` +
        '四边形重网格已禁用。构建：source ~/dev/emsdk/emsdk_env.sh && ' +
        'packages/bio-mesh/probe/build-wasm.sh'
      return null
    }
    try {
      const module = await loadModule(artifact)
      backend = createAutoRemesherQuadBackend({ module })
      reason = null
      return backend
    } catch (error) {
      backend = null
      reason = `AutoRemesher wasm 装载失败（${artifact.dir}）：${
        error instanceof Error ? error.message : String(error)
      }`
      return null
    }
  }

  return {
    get(): Promise<AutoRemesherQuadRemeshBackend | null> {
      if (backend !== null) return Promise.resolve(backend)
      if (pending === null) {
        const attempt = load().finally(() => {
          // 成功由 backend 缓存；失败不缓存，修好产物后下一次请求可重试。
          if (pending === attempt) pending = null
        })
        pending = attempt
      }
      return pending
    },
    unavailableReason(): string | null {
      return reason
    },
    artifact(): QuadRemeshWasmArtifact | null {
      return artifactNow()
    },
  }
}

/** 后端标识（诊断显示；与 binding 自报一致）。 */
export const QUADREMESH_BACKEND_ID = AUTOREMESHER_WASM_BACKEND
