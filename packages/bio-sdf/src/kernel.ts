/**
 * 进程内 libfive SDF 内核（Node）。
 *
 * 这是**最小的执行层**：校验 → 建树（`Tree::optimized`）→ Dual Contouring →
 * 转 `bio-mesh` 的 `MeshData`。它不依赖 worker，给 bench、单线程脚本和需要
 * 直接控制生命周期的地方用；默认的 `createSdfKernel()` 走 `worker-client.ts`，
 * 因为 192 分辨率单线程要 ~3 s，放主线程会卡住事件循环。
 *
 * ## 包围盒必须外扩
 *
 * libfive 的 DC 对"表面正好贴在区域边界"的体素会判成边界，结果是缺面
 * （spike 实测球 `[-1,1]³` 精确相切时 24 条 boundary edge）。所以这里在调用方
 * 给的 padding 之上强制至少外扩 **半个 cell**；省略 padding 时默认 1.5 个 cell
 * （spike 的推荐值）。返回的 `bounds`/`padding` 都是实际生效值，缓存键也用它。
 *
 * ## 句柄
 *
 * `mesh(node, …)` 内部自建自销，不把句柄暴露给调用方；`createTree` 是给需要
 * 复用同一棵优化树的高级调用方留的口子。句柄只在当前 wasm 实例有效，worker
 * 重启后全部失效（这是真实语义，不假装旧句柄还在）。
 */

import type { LibfiveMesh, LibfiveModule } from './loader.ts'
import { loadLibfive } from './loader.ts'
import { sdfKey } from './canonical.ts'
import { buildSdfMeshData } from './mesh-data.ts'
import { validateSdfMeshRequest, validateSdfNode } from './validate.ts'
import {
  sdfError,
  sdfErrorFromUnknown,
  type SdfBounds,
  type SdfKernel,
  type SdfMesh,
  type SdfNode,
  type Vec3,
} from './types.ts'

/** 省略 padding 时的默认值：1.5 个 cell。 */
const DEFAULT_PADDING_CELLS = 1.5

/**
 * 内部强制的最小白边：半个 cell。
 *
 * libfive 的 `minFeature = 外扩后最长边 / resolution`，而 cell 尺寸按外扩后的
 * 区域算；所以"半个 cell"要用 `0.5·L/(resolution−1)` 才严格 ≥ 实际 cell 的一半
 * （直接 `0.5·L/resolution` 会差 1/res 量级，128 以上可忽略，64 时会刚好差一点）。
 */
const MIN_PADDING_CELLS = 0.5

/** 缓存默认容量；任务契约要求 ≤ 8。 */
const DEFAULT_CACHE_SIZE = 8

/** 缓存容量硬上限。 */
const MAX_CACHE_SIZE = 8

/** 内核实现标识（写进缓存键；换 wrapper 行为必须改这个版本）。 */
const WRAPPER_VERSION = 'bio-sdf-wrapper@1'

/** `LibfiveSdfKernel` 构造参数。 */
export interface LibfiveKernelOptions {
  /** 覆盖 Emscripten glue 的 URL。 */
  readonly moduleUrl?: URL | string
  /** 覆盖 `.wasm` 的 URL。 */
  readonly wasmUrl?: URL | string
  /** 覆盖 `.wasm` 的本地路径（优先于 `wasmUrl`）。 */
  readonly wasmPath?: string
  /** 直接给 wasm 二进制；给了就不再读磁盘。 */
  readonly wasmBinary?: Uint8Array
  /**
   * worker 内 LRU 容量（0 = 关闭，默认 8，上限 8）。
   *
   * 缓存的是**深拷贝**后的 `MeshData`：调用方修改返回值不会污染缓存，命中时
   * 也会再拷贝一份。高分辨率大网格建议调到 0/1 控制内存。
   */
  readonly cacheSize?: number
}

/**
 * libfive wasm 的进程内实现。
 *
 * 一个实例一份 wasm 线性内存；**非线程安全**，所有调用必须串行。默认 worker
 * 实现通过"单 worker + 一条队列"保证这一点。
 */
export class LibfiveSdfKernel implements SdfKernel {
  readonly version: string
  readonly #wasm: LibfiveModule
  readonly #cacheSize: number
  readonly #cache = new Map<string, SdfMesh>()
  readonly #handles = new Set<number>()
  #closed = false

  private constructor(wasm: LibfiveModule, cacheSize: number) {
    this.#wasm = wasm
    this.#cacheSize = cacheSize
    this.version = `${wasm.version()} + ${WRAPPER_VERSION}`
  }

  /** 装载 wasm 并构造内核。 */
  static async create(options: LibfiveKernelOptions = {}): Promise<LibfiveSdfKernel> {
    const wasm = await loadLibfive(options)
    return new LibfiveSdfKernel(wasm, resolveCacheSize(options.cacheSize))
  }

  async createTree(node: SdfNode): Promise<number> {
    this.#assertOpen()
    return this.#createHandle(node)
  }

  async mesh(
    node: SdfNode,
    bounds: SdfBounds,
    resolution: number,
    padding?: number,
  ): Promise<SdfMesh> {
    this.#assertOpen()
    const issues = validateSdfMeshRequest({ node, bounds, resolution, padding })
    const first = issues[0]
    if (first !== undefined) {
      throw sdfError('sdf-invalid-tree', `${first.path}：${first.message}`, first.path)
    }

    const longest = Math.max(
      bounds.max[0] - bounds.min[0],
      bounds.max[1] - bounds.min[1],
      bounds.max[2] - bounds.min[2],
    )
    const minFeature = longest / resolution
    // 调用方省略时用推荐值；显式给 0 也补到半个 cell，否则 libfive 会缺面。
    const requested = padding ?? DEFAULT_PADDING_CELLS * minFeature
    // 半 cell 阈值用 resolution−1 修正，保证外扩后仍 ≥ 半个实际 cell。
    const minPadding =
      (MIN_PADDING_CELLS * longest) / Math.max(1, resolution - 1)
    const effective = Math.max(requested, minPadding)
    const paddedBounds = expandBounds(bounds, effective)
    const key = sdfKey(node, bounds, resolution, effective, this.version)

    const cached = this.#readCache(key)
    if (cached !== null) return cached

    const handle = this.#createHandle(node)
    let raw: LibfiveMesh | null
    try {
      raw = this.#wasm.mesh(
        handle,
        paddedBounds.min[0],
        paddedBounds.min[1],
        paddedBounds.min[2],
        paddedBounds.max[0],
        paddedBounds.max[1],
        paddedBounds.max[2],
        resolution,
      )
    } catch (error) {
      throw sdfErrorFromUnknown(error, 'sdf-kernel-error', 'libfive 提网格时抛出异常', 'mesh')
    } finally {
      this.#disposeHandle(handle)
    }

    if (raw === null) {
      const detail = this.#wasm.lastError()
      if (detail.toLowerCase().includes('no mesh')) {
        throw sdfError(
          'sdf-mesh-empty',
          detail === ''
            ? 'libfive 没有返回网格：表面可能落在包围盒外，或无限平面没有与盒求交。'
            : detail,
          'bounds',
        )
      }
      throw sdfError(
        'sdf-kernel-error',
        detail === '' ? 'libfive 提网格失败' : detail,
        'mesh',
      )
    }

    const triangleCount = Math.floor(raw.indices.length / 3)
    const vertexCount = Math.floor(raw.positions.length / 3)
    if (
      !Number.isFinite(raw.cells) ||
      raw.cells <= 0 ||
      !Number.isFinite(raw.minFeature) ||
      !Number.isFinite(raw.meshMs)
    ) {
      throw sdfError('sdf-kernel-error', 'libfive 返回了非法元数据（cells/minFeature/meshMs）', 'mesh')
    }

    const result: SdfMesh = {
      mesh: buildSdfMeshData(raw.positions, raw.indices),
      cells: raw.cells,
      meshMs: raw.meshMs,
      vertexCount,
      triangleCount,
      minFeature: raw.minFeature,
      bounds: paddedBounds,
      resolution,
      padding: effective,
      key,
      cached: false,
    }
    this.#writeCache(key, result)
    return result
  }

  async dispose(handle: number): Promise<void> {
    this.#assertOpen()
    if (!Number.isInteger(handle) || handle <= 0) return
    this.#disposeHandle(handle)
  }

  async heapBytes(): Promise<number> {
    this.#assertOpen()
    return this.#wasm.heapBytes()
  }

  async close(): Promise<void> {
    if (this.#closed) return
    this.#closed = true
    for (const handle of this.#handles) this.#wasm.dispose(handle)
    this.#handles.clear()
    this.#cache.clear()
  }

  /** 建树；校验失败或 wrapper 拒绝都归一到 `sdf-invalid-tree`。 */
  #createHandle(node: SdfNode): number {
    const issues = validateSdfNode(node)
    const first = issues[0]
    if (first !== undefined) {
      throw sdfError('sdf-invalid-tree', `${first.path}：${first.message}`, first.path)
    }
    let handle: number
    try {
      handle = this.#wasm.createTree(JSON.stringify(node))
    } catch (error) {
      throw sdfErrorFromUnknown(error, 'sdf-kernel-error', '向 libfive 传递 SDF 树失败', 'node')
    }
    if (!Number.isInteger(handle) || handle <= 0) {
      const detail = this.#wasm.lastError()
      throw sdfError(
        'sdf-invalid-tree',
        detail === '' ? 'libfive 拒绝建树（未给出原因）' : detail,
        'node',
      )
    }
    this.#handles.add(handle)
    return handle
  }

  #disposeHandle(handle: number): void {
    if (!this.#handles.delete(handle)) return
    try {
      this.#wasm.dispose(handle)
    } catch {
      // 释放失败没有补救手段；句柄已从集合移除，后续不会再用。
    }
  }

  #assertOpen(): void {
    if (this.#closed) {
      throw sdfError(
        'sdf-kernel-error',
        'SDF 内核已关闭；请创建新的内核实例（worker 实现会重新装载 wasm）。',
        'kernel',
      )
    }
  }

  /** LRU：命中后移到队尾，返回深拷贝（调用方改网格不影响缓存）。 */
  #readCache(key: string): SdfMesh | null {
    const hit = this.#cache.get(key)
    if (hit === undefined) return null
    this.#cache.delete(key)
    this.#cache.set(key, hit)
    return cloneSdfMesh(hit, true)
  }

  /** 写入前深拷贝；超容量淘汰最久未用的条目。 */
  #writeCache(key: string, result: SdfMesh): void {
    if (this.#cacheSize === 0) return
    this.#cache.set(key, cloneSdfMesh(result, false))
    while (this.#cache.size > this.#cacheSize) {
      const oldest = this.#cache.keys().next().value
      if (oldest === undefined) break
      this.#cache.delete(oldest)
    }
  }
}

/** 便捷入口：装载 wasm 并返回进程内内核。 */
export async function createLibfiveSdfKernel(
  options: LibfiveKernelOptions = {},
): Promise<LibfiveSdfKernel> {
  return LibfiveSdfKernel.create(options)
}

/** 把 cacheSize 收敛到 0..8 的整数；非法值按 0 处理（缓存是加速项，不该让构造失败）。 */
function resolveCacheSize(value: number | undefined): number {
  if (value === undefined) return DEFAULT_CACHE_SIZE
  if (!Number.isFinite(value) || value <= 0) return 0
  return Math.min(MAX_CACHE_SIZE, Math.floor(value))
}

/** 各轴外扩 `padding`（米）。 */
function expandBounds(bounds: SdfBounds, padding: number): SdfBounds {
  const min: Vec3 = [
    bounds.min[0] - padding,
    bounds.min[1] - padding,
    bounds.min[2] - padding,
  ]
  const max: Vec3 = [
    bounds.max[0] + padding,
    bounds.max[1] + padding,
    bounds.max[2] + padding,
  ]
  return { min, max }
}

/** 深拷贝一份结果（含 `MeshData` 的四个 TypedArray）。 */
function cloneSdfMesh(source: SdfMesh, cached: boolean): SdfMesh {
  return {
    mesh: {
      positions: new Float32Array(source.mesh.positions),
      normals: new Float32Array(source.mesh.normals),
      indices: new Uint32Array(source.mesh.indices),
      faceOfTriangle: new Uint32Array(source.mesh.faceOfTriangle),
      edges: [],
    },
    cells: source.cells,
    meshMs: source.meshMs,
    vertexCount: source.vertexCount,
    triangleCount: source.triangleCount,
    minFeature: source.minFeature,
    bounds: source.bounds,
    resolution: source.resolution,
    padding: source.padding,
    key: source.key,
    cached,
  }
}
