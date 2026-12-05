/**
 * 中性 B-Rep 的**显示三角化客户端**（M2-B）。
 *
 * 三个层次分开，谁都不替别人做决定：
 *  1. 缓存键（`brepTessellationKey`）：Breps 的规范化 JSON（`serializeBrepLine`
 *     的字段顺序固定）+ 三角化参数 → 一个短哈希。文档写回/撤销会整份替换
 *     对象引用，所以缓存不能按对象引用建键；只按几何内容 + 参数。
 *  2. 内存 LRU（`createTessellationCache`）：显示网格是**缓存**，不是文档真值；
 *     条目/字节双上限，命中的条目移到队尾。磁盘缓存留 M3。
 *  3. HTTP 客户端（`tessellateBrep` / `tessellateBreps`）：浏览器走服务端
 *     `/api/geo/brep/tessellate`（bio-geom 本身不做 wasm 求值）。批量返回
 *     **逐 Brep 结果**——一个坏 Brep 不会让整批失败。
 *
 * 本模块不依赖 DOM、three、Node 内置模块；`fetch` 可注入（单测/自定义传输），
 * 未注入时用 `globalThis.fetch`。三角化求值在服务端 `geom-sidecar`，这里只
 * 描述请求/响应形状。
 */

import { serializeBrepLine } from './document.ts'
import type { BioGeomBrep } from './types.ts'

/** 网格行格式号（与 geom-rs `bio-geom-mesh` v1 一致）。 */
export const BIO_GEOM_MESH_FORMAT = 'bio-geom-mesh'
/** 网格行版本（升级时 geom-rs 与本包一起改）。 */
export const BIO_GEOM_MESH_VERSION = 1

/** 显示三角化的缺省参数（与服务端路由同口径）。 */
export const DEFAULT_TESSELLATE_DEFLECTION = 0.01
export const DEFAULT_TESSELLATE_ANGLE = 0.35
/** 显示网格三角形预算：单 Brep 200k，避免远端大曲面把响应撑到几百 MB。 */
export const DEFAULT_TESSELLATE_MAX_TRIANGLES = 200_000

/**
 * 显示 LOD 档位（M3）：`coarse` 先出形，`fine` 近处/选中再细化。
 *
 * 两档是**同一套三角化参数**的两个预设，不是两种算法：客户端先发 coarse 把
 * bbox 换成低模，相机靠近/选中后再对同一 Brep 发 fine 覆盖。服务端只按参数
 * 求值/缓存，不知道档位语义。
 */
export const BREP_TESSELLATION_TIERS = ['coarse', 'fine'] as const

/** LOD 档位联合。 */
export type BrepTessellationTier = (typeof BREP_TESSELLATION_TIERS)[number]

/**
 * 粗档缺省：200 Brep 先出可辨认的形。
 *
 * 真机（SwiftShader + 206 MiB / 200 Brep）实测：deflection 0.1 时整批约 33 s，
 * 其中服务端三角化只有几秒，剩余主要是「每帧软件光栅化 + 逐请求往返」；把粗档
 * 放到 0.2（~1/3 三角形）后首屏内的粗档完成压到 30 s 以内，细档仍由选中/近处
 * 补回 0.01 精度。档位是显示策略，不是真值。
 */
export const DEFAULT_COARSE_TESSELLATE_DEFLECTION = 0.2
export const DEFAULT_COARSE_TESSELLATE_ANGLE = 0.6
export const DEFAULT_COARSE_TESSELLATE_MAX_TRIANGLES = 20_000

/** 细档缺省：M2-B 的显示口径（deflection 0.01）。 */
export const DEFAULT_FINE_TESSELLATE_DEFLECTION = DEFAULT_TESSELLATE_DEFLECTION
export const DEFAULT_FINE_TESSELLATE_ANGLE = DEFAULT_TESSELLATE_ANGLE
export const DEFAULT_FINE_TESSELLATE_MAX_TRIANGLES = 120_000

/** 档位 → 缺省参数（调用方只覆盖自己关心的字段）。 */
export const BREP_TESSELLATE_TIER_DEFAULTS = {
  coarse: {
    deflection: DEFAULT_COARSE_TESSELLATE_DEFLECTION,
    angle: DEFAULT_COARSE_TESSELLATE_ANGLE,
    maxTriangles: DEFAULT_COARSE_TESSELLATE_MAX_TRIANGLES,
  },
  fine: {
    deflection: DEFAULT_FINE_TESSELLATE_DEFLECTION,
    angle: DEFAULT_FINE_TESSELLATE_ANGLE,
    maxTriangles: DEFAULT_FINE_TESSELLATE_MAX_TRIANGLES,
  },
} as const satisfies Record<BrepTessellationTier, NormalizedTessellateParams>

/** 是否是合法档位（请求体/存储里读回来的 unknown 先过这里）。 */
export function isBrepTessellationTier(value: unknown): value is BrepTessellationTier {
  return value === 'coarse' || value === 'fine'
}

/**
 * 档位参数：档位缺省 → 调用方覆盖 → 归一化。
 *
 * 覆盖只对显式给出的字段生效（不给就保持档位缺省），所以 "coarse + 只要
 * maxTriangles=8000" 不会把 deflection 悄悄拉回 0.01。
 */
export function tessellationTierParams(
  tier: BrepTessellationTier,
  overrides: BioGeomTessellateParams = {},
): NormalizedTessellateParams {
  const defaults = BREP_TESSELLATE_TIER_DEFAULTS[tier]
  return normalizeTessellateParams({ ...defaults, ...overrides })
}

/** 三角化参数（与服务端/geom-sidecar 同名同义）。 */
export interface BioGeomTessellateParams {
  /** 弦高误差（模型单位）。 */
  readonly deflection?: number
  /** 相邻三角形法向夹角上限（弧度）。 */
  readonly angle?: number
  /** 单 Brep 三角形预算；超预算时 geom-mesh 按细分级别回退。 */
  readonly maxTriangles?: number
  /** 顶点焊接容差；缺省由 Brep 容差与包围盒推导。 */
  readonly weldTolerance?: number
}

/** 规范化后的参数（调用方与缓存键共用同一份缺省）。 */
export interface NormalizedTessellateParams {
  readonly deflection: number
  readonly angle: number
  readonly maxTriangles: number
  readonly weldTolerance?: number
}

/**
 * 显示网格：与 `GeoBrepDef.mesh` 同形（扁平数组），额外带法向与计数。
 *
 * 字段名与 `GeoBrepDef.mesh` 对齐：`positions`/`indices` 是给文档层直接用的
 * 扁平数组；`normals` 是显示增强（文档层可忽略）；`triangleCount` 供属性/
 * 验收直接读，避免每次再除 3。
 */
export interface BioGeomMesh {
  readonly positions: readonly number[]
  readonly normals: readonly number[]
  readonly indices: readonly number[]
  readonly triangleCount: number
  /** geom-sidecar 的逐行统计（可选；只在从 sidecar 直接解析时有）。 */
  readonly stats?: BioGeomMeshStats
}

/** geom-sidecar `bio-geom-mesh` 行的 `stats` 子对象。 */
export interface BioGeomMeshStats {
  readonly faces: number
  readonly skippedFaces: number
  readonly refinementLevel: number
  readonly weldedVertices: number
  readonly elapsedMs: number
}

/** 可读错误：`code` 给客户端分流，`message` 给用户看。 */
export interface TessellateError {
  readonly code: string
  readonly message: string
  readonly field?: string
}

/** 单个 Brep 的三角化结果：成功给网格，失败给可读原因（不抛异常）。 */
export type TessellateBrepResult =
  | { readonly ok: true; readonly mesh: BioGeomMesh }
  | { readonly ok: false; readonly error: TessellateError }

/** HTTP 客户端的最小响应形状（不绑定 DOM/undici 类型）。 */
export interface TessellationFetchResponse {
  readonly ok: boolean
  readonly status: number
  json(): Promise<unknown>
}

/** HTTP 客户端的最小请求形状。 */
export interface TessellationFetchInit {
  readonly method: string
  readonly headers: Readonly<Record<string, string>>
  readonly body: string
  readonly signal?: AbortSignal
}

/** 可注入的 fetch：浏览器传 `globalThis.fetch`，单测传断言用桩。 */
export type TessellationFetch = (
  url: string,
  init: TessellationFetchInit,
) => Promise<TessellationFetchResponse>

/** 单条批量请求。 */
export interface TessellateBrepInput {
  /** 请求内唯一 id（服务端按它回填结果；缺省按序号生成）。 */
  readonly id?: string
  readonly brep: BioGeomBrep
}

/** 批量请求的逐条结果。 */
export interface TessellateBatchEntry {
  readonly id: string
  readonly result: TessellateBrepResult
}

/** HTTP 客户端选项。 */
export interface TessellateClientOptions extends BioGeomTessellateParams {
  /** 路由；缺省 `/api/geo/brep/tessellate`。 */
  readonly endpoint?: string
  /** 传输实现；缺省 `globalThis.fetch`。 */
  readonly fetch?: TessellationFetch
  /** 调用方取消（例如视口对象被删/预算收回）。 */
  readonly signal?: AbortSignal
  /** 单次请求超时（毫秒）；缺省 120000。 */
  readonly timeoutMs?: number
  /** 单次请求条目上限；缺省 16（服务端上限）。 */
  readonly batchSize?: number
}

/** 缺省路由（与 `examples/bio-demo-web/server.ts` 一致）。 */
export const DEFAULT_TESSELLATE_ENDPOINT = '/api/geo/brep/tessellate'

/** 缺省单次请求超时：大 Brep（几十万三角形）也在内。 */
export const DEFAULT_TESSELLATE_TIMEOUT_MS = 120_000

/**
 * 单次 HTTP 请求的条目上限（与服务端 `MAX_TESSELLATE_BREPS=16` 一致）。
 * `tessellateBreps` 超过时自动分片，调用方不必自己切。
 */
export const DEFAULT_TESSELLATE_BATCH_SIZE = 16

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function finitePositive(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
}

/** 参数归一化：缺省/非法都落回缺省值，保证缓存键与请求体一致。 */
export function normalizeTessellateParams(
  params: BioGeomTessellateParams = {},
): NormalizedTessellateParams {
  const deflection = finitePositive(params.deflection)
    ? params.deflection
    : DEFAULT_TESSELLATE_DEFLECTION
  const angle = finitePositive(params.angle) ? params.angle : DEFAULT_TESSELLATE_ANGLE
  const maxTriangles =
    typeof params.maxTriangles === 'number' &&
    Number.isSafeInteger(params.maxTriangles) &&
    params.maxTriangles > 0
      ? params.maxTriangles
      : DEFAULT_TESSELLATE_MAX_TRIANGLES
  if (finitePositive(params.weldTolerance)) {
    return { deflection, angle, maxTriangles, weldTolerance: params.weldTolerance }
  }
  return { deflection, angle, maxTriangles }
}

/** 参数片段（缓存键里的人类可读部分）。 */
export function tessellateParamsKey(params: BioGeomTessellateParams = {}): string {
  const normalized = normalizeTessellateParams(params)
  return (
    `deflection=${normalized.deflection};angle=${normalized.angle};` +
    `maxTriangles=${normalized.maxTriangles};` +
    `weldTolerance=${normalized.weldTolerance === undefined ? '' : normalized.weldTolerance}`
  )
}

/**
 * 53 位字符串哈希（cyrb53）。
 *
 * 为什么不直接用 32 位 FNV：缓存键撞了会**画错网格**，不是只多一次请求；
 * 53 位在几万条目内碰撞概率可以忽略（键里还带 JSON 字节长度，双保险）。
 * 哈希只用于缓存键，不用于数据完整性判断。
 */
export function hashTessellationText(text: string, seed = 0): string {
  let h1 = 0xdeadbeef ^ seed
  let h2 = 0x41c6ce57 ^ seed
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index)
    h1 = Math.imul(h1 ^ code, 2654435761)
    h2 = Math.imul(h2 ^ code, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507)
  h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507)
  h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36)
}

/**
 * 缓存键：Breps 规范化 JSON 的 53 位哈希 + 字节长度 + 参数。
 *
 * `serializeBrepLine` 的字段顺序固定（`document.ts` 显式逐字段写），同一份
 * 几何无论从导入、撤销还是 3dm round-trip 来都得到同一个键。哈希之外带
 * `json.length`，不同长度不可能撞成同一个键。
 */
export function brepTessellationKey(
  brep: BioGeomBrep,
  params: BioGeomTessellateParams = {},
): string {
  const json = serializeBrepLine(brep)
  return `bio-geom-mesh/v1;${tessellateParamsKey(params)};json=${hashTessellationText(json)}:${json.length}`
}

/**
 * 磁盘/内存 mesh 缓存键（M3）：`brepTessellationKey` + 档位。
 *
 * 档位本身已隐含在参数里（coarse/fine 的 deflection 不同），再拼一次是给缓存
 * 条目一个**语义标签**：排障时一眼能看出这条是粗档还是细档，也避免以后调档
 * 位参数时与旧条目混淆（参数变了键本来就会变，标签只是可读性/审计）。
 */
export function brepMeshCacheKey(
  brep: BioGeomBrep,
  params: BioGeomTessellateParams = {},
  tier?: BrepTessellationTier,
): string {
  const base = brepTessellationKey(brep, params)
  return tier === undefined ? base : `${base};tier=${tier}`
}

/** 单条网格的内存估算（字节；数组按 8 字节/数字的保守上界）。 */
export function meshByteSize(mesh: BioGeomMesh): number {
  return (mesh.positions.length + mesh.indices.length + mesh.normals.length) * 8
}

/** LRU 缓存统计（面板/验收只读）。 */
export interface TessellationCacheStats {
  readonly entries: number
  readonly bytes: number
  readonly hits: number
  readonly misses: number
  readonly evictions: number
}

/** 内存 LRU（显示网格缓存；不是文档真值）。 */
export interface TessellationCache {
  get(key: string): BioGeomMesh | undefined
  set(key: string, mesh: BioGeomMesh): BioGeomMesh
  has(key: string): boolean
  delete(key: string): boolean
  clear(): void
  readonly size: number
  readonly bytes: number
  stats(): TessellationCacheStats
}

/** LRU 选项：条目与字节双上限，先到先触发淘汰。 */
export interface TessellationCacheOptions {
  readonly maxEntries?: number
  readonly maxBytes?: number
}

/**
 * 创建内存 LRU。
 *
 * Map 的插入顺序就是 LRU 顺序：命中时 delete+set 移到队尾；超限从队头淘汰。
 * 单个网格大于 `maxBytes` 时不缓存（返回网格让本次调用方用，避免把整个
 * 缓存冲掉）。
 */
export function createTessellationCache(
  options: TessellationCacheOptions = {},
): TessellationCache {
  const maxEntries =
    Number.isSafeInteger(options.maxEntries) && (options.maxEntries ?? 0) > 0
      ? (options.maxEntries as number)
      : 256
  const maxBytes =
    Number.isSafeInteger(options.maxBytes) && (options.maxBytes ?? 0) > 0
      ? (options.maxBytes as number)
      : 64 * 1024 * 1024
  const entries = new Map<string, { mesh: BioGeomMesh; bytes: number }>()
  let bytes = 0
  let hits = 0
  let misses = 0
  let evictions = 0

  function evict(key: string): void {
    const entry = entries.get(key)
    if (entry === undefined) return
    entries.delete(key)
    bytes -= entry.bytes
    evictions += 1
  }

  return {
    get(key) {
      const entry = entries.get(key)
      if (entry === undefined) {
        misses += 1
        return undefined
      }
      hits += 1
      entries.delete(key)
      entries.set(key, entry)
      return entry.mesh
    },
    set(key, mesh) {
      const entryBytes = meshByteSize(mesh)
      const existing = entries.get(key)
      if (existing !== undefined) {
        entries.delete(key)
        bytes -= existing.bytes
      }
      if (entryBytes > maxBytes) return mesh
      entries.set(key, { mesh, bytes: entryBytes })
      bytes += entryBytes
      while (entries.size > maxEntries || bytes > maxBytes) {
        const oldest = entries.keys().next()
        if (oldest.done === true) break
        evict(oldest.value)
      }
      return mesh
    },
    has(key) {
      return entries.has(key)
    },
    delete(key) {
      const entry = entries.get(key)
      if (entry === undefined) return false
      entries.delete(key)
      bytes -= entry.bytes
      return true
    },
    clear() {
      entries.clear()
      bytes = 0
    },
    get size() {
      return entries.size
    },
    get bytes() {
      return bytes
    },
    stats() {
      return { entries: entries.size, bytes, hits, misses, evictions }
    },
  }
}

function meshStatsOf(value: unknown): BioGeomMeshStats | undefined {
  if (!isRecord(value)) return undefined
  const faces = value['faces']
  const skippedFaces = value['skippedFaces']
  const refinementLevel = value['refinementLevel']
  const weldedVertices = value['weldedVertices']
  const elapsedMs = value['elapsedMs']
  if (
    typeof faces !== 'number' ||
    typeof skippedFaces !== 'number' ||
    typeof refinementLevel !== 'number' ||
    typeof weldedVertices !== 'number' ||
    typeof elapsedMs !== 'number'
  ) {
    return undefined
  }
  return { faces, skippedFaces, refinementLevel, weldedVertices, elapsedMs }
}

function pointTriples(value: unknown): number[] | undefined {
  if (!Array.isArray(value)) return undefined
  const flat: number[] = []
  for (const point of value) {
    if (!Array.isArray(point) || point.length < 3) return undefined
    const x = point[0]
    const y = point[1]
    const z = point[2]
    if (
      typeof x !== 'number' ||
      typeof y !== 'number' ||
      typeof z !== 'number' ||
      !Number.isFinite(x) ||
      !Number.isFinite(y) ||
      !Number.isFinite(z)
    ) {
      return undefined
    }
    flat.push(x, y, z)
  }
  return flat
}

function indexTriples(value: unknown): number[] | undefined {
  if (!Array.isArray(value)) return undefined
  const flat: number[] = []
  for (const triangle of value) {
    if (!Array.isArray(triangle) || triangle.length < 3) return undefined
    for (let corner = 0; corner < 3; corner += 1) {
      const index = triangle[corner]
      if (typeof index !== 'number' || !Number.isSafeInteger(index) || index < 0) return undefined
      flat.push(index)
    }
  }
  return flat
}

/**
 * 解析 geom-sidecar `--tessellate` 的一行 `bio-geom-mesh`。
 *
 * sidecar 的数组是**嵌套**的（`positions:[[x,y,z]]`、`indices:[[i,j,k]]`），
 * 而文档层 `GeoBrepDef.mesh` 是扁平数组；这里一次性摊平并校验长度/有限性。
 * 坏行返回 `undefined`，调用方按行报错，不把半截网格画进视口。
 */
export function parseMeshLine(value: unknown): BioGeomMesh | undefined {
  if (!isRecord(value)) return undefined
  if (value['format'] !== BIO_GEOM_MESH_FORMAT) return undefined
  if (value['version'] !== BIO_GEOM_MESH_VERSION) return undefined
  const positions = pointTriples(value['positions'])
  const normals = pointTriples(value['normals'])
  const indices = indexTriples(value['indices'])
  if (positions === undefined || normals === undefined || indices === undefined) return undefined
  if (positions.length !== normals.length) return undefined
  if (indices.length === 0) return undefined
  const vertexCount = positions.length / 3
  for (const index of indices) {
    if (index >= vertexCount) return undefined
  }
  const triangleCount =
    typeof value['triangleCount'] === 'number' &&
    Number.isSafeInteger(value['triangleCount']) &&
    value['triangleCount'] >= 0
      ? value['triangleCount']
      : indices.length / 3
  const stats = meshStatsOf(value['stats'])
  return {
    positions,
    normals,
    indices,
    triangleCount,
    ...(stats === undefined ? {} : { stats }),
  }
}

/**
 * 解析 `/api/geo/brep/tessellate` 响应里的 `mesh`（已经是扁平数组）。
 *
 * 与 `parseMeshLine` 分开：服务端响应是本包的 `BioGeomMesh` 形状，不再嵌套；
 * 仍然逐字段校验，坏响应给 `geo-tessellate-invalid-response` 而不是半截网格。
 */
export function parseMeshPayload(value: unknown): BioGeomMesh | undefined {
  if (!isRecord(value)) return undefined
  const positions = value['positions']
  const normals = value['normals']
  const indices = value['indices']
  if (!Array.isArray(positions) || !Array.isArray(normals) || !Array.isArray(indices)) {
    return undefined
  }
  if (
    positions.length < 9 ||
    positions.length % 3 !== 0 ||
    normals.length !== positions.length ||
    indices.length < 3 ||
    indices.length % 3 !== 0
  ) {
    return undefined
  }
  if (!positions.every((entry) => typeof entry === 'number' && Number.isFinite(entry))) {
    return undefined
  }
  if (!normals.every((entry) => typeof entry === 'number' && Number.isFinite(entry))) {
    return undefined
  }
  const vertexCount = positions.length / 3
  for (const index of indices) {
    if (typeof index !== 'number' || !Number.isSafeInteger(index) || index < 0) {
      return undefined
    }
    if (index >= vertexCount) return undefined
  }
  const triangleCount =
    typeof value['triangleCount'] === 'number' &&
    Number.isSafeInteger(value['triangleCount']) &&
    value['triangleCount'] >= 0
      ? value['triangleCount']
      : indices.length / 3
  const stats = meshStatsOf(value['stats'])
  return {
    positions: positions as number[],
    normals: normals as number[],
    indices: indices as number[],
    triangleCount,
    ...(stats === undefined ? {} : { stats }),
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function errorFromBody(
  body: unknown,
  fallbackCode: string,
  fallbackMessage: string,
): TessellateError {
  if (isRecord(body)) {
    const error = body['error']
    if (isRecord(error)) {
      const code = typeof error['code'] === 'string' && error['code'] !== '' ? error['code'] : fallbackCode
      const message =
        typeof error['message'] === 'string' && error['message'] !== ''
          ? error['message']
          : fallbackMessage
      const field = typeof error['field'] === 'string' ? error['field'] : undefined
      return field === undefined ? { code, message } : { code, message, field }
    }
  }
  return { code: fallbackCode, message: fallbackMessage }
}

/** 单次请求的超时/外部取消组合（不依赖 `AbortSignal.any`，浏览器/Node 通用）。 */
function createRequestSignal(
  signal: AbortSignal | undefined,
  timeoutMs: number,
): { readonly signal: AbortSignal; readonly dispose: () => void; readonly timedOut: () => boolean } {
  const controller = new AbortController()
  let timedOut = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const onAbort = (): void => controller.abort()
  if (signal !== undefined) {
    if (signal.aborted) controller.abort()
    else signal.addEventListener('abort', onAbort, { once: true })
  }
  if (timeoutMs > 0) {
    timer = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, timeoutMs)
  }
  return {
    signal: controller.signal,
    timedOut: () => timedOut,
    dispose: () => {
      if (timer !== undefined) clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    },
  }
}

function defaultFetch(): TessellationFetch {
  const implementation = (globalThis as { fetch?: unknown }).fetch
  if (typeof implementation !== 'function') {
    throw new Error('globalThis.fetch 不可用；请通过 options.fetch 注入传输实现')
  }
  return (url, init) =>
    (implementation as (url: string, init: TessellationFetchInit) => Promise<TessellationFetchResponse>)(
      url,
      init,
    )
}

/**
 * 批量三角化：一次 POST，服务端逐 Brep 返回成功网格或错误。
 *
 * 永不抛异常：网络/超时/HTTP 错误映射成每一条的 `error`，让调用方（视口
 * 调度器）统一按"这条失败、保留 bbox"处理；只有编程错误（坏 brep 无法序列化）
 * 也折成该条的 `geo-tessellate-invalid-brep`。
 */
async function tessellateBrepsOnce(
  requests: readonly TessellateBrepInput[],
  options: TessellateClientOptions = {},
): Promise<TessellateBatchEntry[]> {
  const emptyResults = (): TessellateBatchEntry[] =>
    requests.map((request, index) => ({
      id: request.id ?? `brep-${index}`,
      result: { ok: false, error: { code: 'geo-tessellate-invalid-brep', message: 'Brep 无法序列化' } },
    }))
  if (requests.length === 0) return []
  const params = normalizeTessellateParams(options)
  const entries: Array<{ id: string; brep: BioGeomBrep }> = []
  try {
    for (let index = 0; index < requests.length; index += 1) {
      const request = requests[index]
      if (request === undefined) return emptyResults()
      entries.push({ id: request.id ?? `brep-${index}`, brep: request.brep })
    }
  } catch (error) {
    return emptyResults().map((entry) => ({
      ...entry,
      result: {
        ok: false,
        error: { code: 'geo-tessellate-invalid-brep', message: `Brep 无法序列化：${messageOf(error)}` },
      },
    }))
  }

  const endpoint = options.endpoint ?? DEFAULT_TESSELLATE_ENDPOINT
  const fetchImpl = options.fetch ?? defaultFetch()
  const timeoutMs =
    typeof options.timeoutMs === 'number' && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? options.timeoutMs
      : DEFAULT_TESSELLATE_TIMEOUT_MS
  const requestSignal = createRequestSignal(options.signal, timeoutMs)
  let body: string
  try {
    body = JSON.stringify({
      breps: entries.map((entry) => ({ id: entry.id, brep: entry.brep })),
      deflection: params.deflection,
      angle: params.angle,
      maxTriangles: params.maxTriangles,
      ...(params.weldTolerance === undefined ? {} : { weldTolerance: params.weldTolerance }),
    })
  } catch (error) {
    requestSignal.dispose()
    return entries.map((entry) => ({
      id: entry.id,
      result: {
        ok: false,
        error: { code: 'geo-tessellate-invalid-brep', message: `Brep 无法序列化：${messageOf(error)}` },
      },
    }))
  }

  let response: TessellationFetchResponse
  try {
    const init: TessellationFetchInit = {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      body,
      signal: requestSignal.signal,
    }
    response = await fetchImpl(endpoint, init)
  } catch (error) {
    requestSignal.dispose()
    const aborted = requestSignal.signal.aborted === true
    const code = aborted
      ? requestSignal.timedOut()
        ? 'geo-tessellate-timeout'
        : 'geo-tessellate-aborted'
      : 'geo-tessellate-network-error'
    const message = aborted
      ? requestSignal.timedOut()
        ? `三角化请求超时（>${timeoutMs} ms）`
        : '三角化请求已取消'
      : `三角化请求失败：${messageOf(error)}`
    return entries.map((entry) => ({ id: entry.id, result: { ok: false, error: { code, message } } }))
  }

  let payload: unknown = null
  try {
    payload = await response.json()
  } catch {
    payload = null
  } finally {
    requestSignal.dispose()
  }

  if (!response.ok) {
    const error = errorFromBody(payload, 'geo-tessellate-http-error', `三角化服务返回 HTTP ${response.status}`)
    return entries.map((entry) => ({ id: entry.id, result: { ok: false, error } }))
  }
  if (!isRecord(payload) || payload['ok'] !== true || !Array.isArray(payload['meshes'])) {
    const error = errorFromBody(
      payload,
      'geo-tessellate-invalid-response',
      '三角化响应缺少 meshes 数组',
    )
    return entries.map((entry) => ({ id: entry.id, result: { ok: false, error } }))
  }

  const byId = new Map<string, unknown>()
  const byOrder: unknown[] = []
  for (const item of payload['meshes']) {
    byOrder.push(item)
    if (isRecord(item) && typeof item['id'] === 'string') byId.set(item['id'], item)
  }
  return entries.map((entry, index) => {
    const item = byId.get(entry.id) ?? byOrder[index]
    if (!isRecord(item)) {
      return {
        id: entry.id,
        result: {
          ok: false,
          error: { code: 'geo-tessellate-missing-mesh', message: '三角化响应缺少该 Brep 的结果' },
        },
      }
    }
    if (isRecord(item['error'])) {
      return {
        id: entry.id,
        result: { ok: false, error: errorFromBody(item, 'geo-tessellate-failed', '三角化失败') },
      }
    }
    const mesh = parseMeshPayload(item['mesh'])
    if (mesh === undefined) {
      return {
        id: entry.id,
        result: {
          ok: false,
          error: {
            code: 'geo-tessellate-invalid-response',
            message: '三角化响应里的网格字段不合法（positions/normals/indices）',
          },
        },
      }
    }
    return { id: entry.id, result: { ok: true, mesh } }
  })
}

/**
 * 批量三角化：超过服务端单次上限（16）时自动分片、按原顺序合并。
 *
 * 分片是**顺序**发出的（sidecar 本身串行/CPU 密集，并发分片只会排队），
 * 每片都保留逐 Brep 结果；某一片的网络/HTTP 失败只影响该片的条目。
 */
export async function tessellateBreps(
  requests: readonly TessellateBrepInput[],
  options: TessellateClientOptions = {},
): Promise<TessellateBatchEntry[]> {
  const batchSize =
    Number.isSafeInteger(options.batchSize) && (options.batchSize ?? 0) > 0
      ? (options.batchSize as number)
      : DEFAULT_TESSELLATE_BATCH_SIZE
  if (requests.length <= batchSize) return tessellateBrepsOnce(requests, options)
  const results: TessellateBatchEntry[] = []
  for (let offset = 0; offset < requests.length; offset += batchSize) {
    const chunk = requests.slice(offset, offset + batchSize)
    results.push(...(await tessellateBrepsOnce(chunk, options)))
  }
  return results
}

/** 单 Brep 三角化：批量 API 的薄包装（缓存交给调用方/调度器）。 */
export async function tessellateBrep(
  brep: BioGeomBrep,
  options: TessellateClientOptions = {},
): Promise<TessellateBrepResult> {
  const [entry] = await tessellateBreps([{ brep }], options)
  return (
    entry?.result ?? {
      ok: false,
      error: { code: 'geo-tessellate-invalid-brep', message: 'Brep 无法序列化' },
    }
  )
}
