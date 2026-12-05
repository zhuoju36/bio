/**
 * `POST /api/geo/brep/tessellate` 的请求处理层（M2-B）：**纯函数 + 内核**，
 * 不碰 `request` / `response`。
 *
 * 与 `src/geo-shape-api.ts` / `src/geo-brep-api.ts` 同一定位：HTTP 帧只是传输
 * 细节，真正会出错的决策是"这个 body 能不能变成一批三角化请求"、"sidecar
 * 缺失/超时该回什么、单个 Brep 坏了要不要整批失败"。放在可单测的函数里，
 * 路由适配只剩读 body 与写帧。
 *
 * 契约：
 *  - 请求 `{breps:[{id, brep}], tier?, deflection?, angle?, maxTriangles?, weldTolerance?}`；
 *    `tier`（M3）= `coarse` / `fine`：只给档位时用档位缺省参数，显式参数仍然
 *    覆盖缺省；档位同时进磁盘缓存键（同一 Brep 的两档网格分开存）。
 *  - 响应 `{ok:true, meshes:[{id, mesh}|{id, error}], stats}`；命中磁盘缓存
 *    的条目带 `cached:true`，`stats.cache` 给命中/未命中/写入/容量。
 *  - **逐 Brep 失败不整体失败**：一个坏 Brep 得到 `{id, error:{code,message}}`，
 *    其它 Brep 照常返回网格（视口保留坏对象的 bbox 占位）；
 *  - 缓存是**纯优化**：读失败/损坏/版本不符 → 按未命中回退到 sidecar；写失败
 *    只告警，绝不让三角化请求失败（返回的网格永远来自真实求值或可信缓存）。
 *  - 整个能力不可用（没构建 sidecar）→ 503 `geo-geom-sidecar-unavailable`
 *    带安装步骤；超时 → 504；参数/形状错误 → 400；
 *  - 本路由**不读也不写几何文档**：mesh 是显示缓存，不产生 undo。
 *
 * `GET /api/geo/brep/tessellate/cache` 只读缓存统计；`POST …/cache/clear`
 * 清空缓存（运维/验收用，不碰文档）。
 */

import { availableParallelism } from 'node:os'

import {
  DEFAULT_TESSELLATE_ANGLE,
  DEFAULT_TESSELLATE_DEFLECTION,
  DEFAULT_TESSELLATE_MAX_TRIANGLES,
  brepMeshCacheKey,
  isBrepTessellationTier,
  normalizeTessellateParams,
  tessellationTierParams,
} from '@building-in-one/bio-geom'
import type {
  BioGeomMesh,
  BioGeomTessellateParams,
  BrepTessellationTier,
} from '@building-in-one/bio-geom'
import {
  GEOM_SIDECAR_INSTALL_STEPS,
  GeomSidecarError,
  runGeomTessellate,
} from '@building-in-one/bio-geom/node'
import type { GeomTessellateRunResult } from '@building-in-one/bio-geom/node'
import type { BioGeomBrep } from '@building-in-one/bio-geom'

/** 一次请求最多几个 Brep（显示调度按单条发，批量给脚本/其它客户端）。 */
export const MAX_TESSELLATE_BREPS = 16

/** 请求体上限：16 MiB（平均 Brep 几 KB；大 Brep 仍可单条发送）。 */
export const MAX_TESSELLATE_BODY_BYTES = 16 * 1024 * 1024

/** 服务端单 Brep 三角形硬上限（防止一次响应撑爆内存/浏览器）。 */
export const MAX_TESSELLATE_TRIANGLES = 1_000_000

/** 响应帧（与 `/api/geo/*` 的 `{status, body}` 同形）。 */
export interface GeoBrepTessellateResponse {
  status: number
  body: Record<string, unknown>
}

/** 一条三角化输入（服务端内部形状）。 */
export interface BrepTessellateInput {
  readonly id: string
  readonly brep: BioGeomBrep
}

/** 解析后的三角化参数（缺省已填好）。 */
export interface BrepTessellateParams {
  readonly deflection: number
  readonly angle: number
  readonly maxTriangles: number
  readonly weldTolerance?: number
}

/** 可选磁盘缓存适配器（生产是 `bio-geom/node` 的 `BrepMeshDiskCache`）。 */
export interface BrepMeshCacheAdapter {
  get(key: string): Promise<BioGeomMesh | undefined> | BioGeomMesh | undefined
  set(
    key: string,
    mesh: BioGeomMesh,
    meta?: Readonly<Record<string, unknown>>,
  ): Promise<unknown> | unknown
  /** 可选：返回缓存自己的统计（内存/磁盘条目、字节、命中）。 */
  stats?(): unknown
  /** 可选：清空缓存；返回删除数量。 */
  clear?(): Promise<unknown> | unknown
}

/** 服务选项。 */
export interface GeoBrepTessellateServiceOptions {
  /** 磁盘网格缓存；缺省不缓存（单测/无数据目录的部署）。 */
  readonly cache?: BrepMeshCacheAdapter
}

/** 内核抽象：生产实现 spawn geom-sidecar，单测注入假实现。 */
export interface BrepTessellateKernel {
  tessellate(
    breps: readonly BrepTessellateInput[],
    params: BrepTessellateParams,
  ): Promise<GeomTessellateRunResult>
}

/** 服务实现。 */
export interface GeoBrepTessellateService {
  tessellate(body: unknown): Promise<GeoBrepTessellateResponse>
  /** 缓存统计（无缓存时 `enabled:false`）。 */
  cacheStats(): Record<string, unknown>
  /** 清空缓存（无缓存时 no-op）。 */
  clearCache(): Promise<Record<string, unknown>>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function badRequest(message: string, field?: string): GeoBrepTessellateResponse {
  const error: Record<string, unknown> = { code: 'geo-invalid-parameter', message }
  if (field !== undefined) error['field'] = field
  return { status: 400, body: { ok: false, error } }
}

function failureResponse(error: unknown): GeoBrepTessellateResponse {
  if (error instanceof GeomSidecarError) {
    const install = [...GEOM_SIDECAR_INSTALL_STEPS]
    if (error.code === 'geo-geom-sidecar-unavailable') {
      return {
        status: 503,
        body: {
          ok: false,
          error: { code: error.code, message: error.message, install },
        },
      }
    }
    if (error.code === 'geo-geom-sidecar-timeout') {
      return {
        status: 504,
        body: {
          ok: false,
          error: { code: 'geo-geom-sidecar-timeout', message: error.message, install },
        },
      }
    }
    return {
      status: 502,
      body: {
        ok: false,
        error: { code: error.code, message: error.message, install },
      },
    }
  }
  return {
    status: 502,
    body: {
      ok: false,
      error: {
        code: 'geo-geom-sidecar-failed',
        message: `三角化失败：${error instanceof Error ? error.message : String(error)}`,
      },
    },
  }
}

/**
 * 逐条参数解析（形状错误 400；单个坏 Brep 不算参数错误）。
 *
 * 单个 Brep 只做"是对象"的最低判断：更深的结构交给 `bio-geom` 的转换器与
 * geom-sidecar 的校验，错误落到该条 `error`，不整批 400。这样客户端一次
 * 调度 1 个坏对象不会连累同批的其它对象。
 */
/** 一条请求条目：可交给内核，或就地失败（不阻断同批其它条目）。 */
type ParsedEntry =
  | BrepTessellateInput
  | { readonly id: string; readonly error: { readonly code: string; readonly message: string; readonly field?: string } }

interface ParsedRequest {
  readonly entries: ParsedEntry[]
  readonly params: BrepTessellateParams
  readonly tier?: BrepTessellationTier
}

function parseRequest(body: unknown):
  | ({ readonly ok: true } & ParsedRequest)
  | { readonly ok: false; readonly response: GeoBrepTessellateResponse } {
  if (!isRecord(body)) return { ok: false, response: badRequest('请求体必须是 JSON 对象', 'body') }
  const breps = body['breps']
  if (!Array.isArray(breps)) return { ok: false, response: badRequest('缺少 breps 数组', 'breps') }
  if (breps.length === 0) {
    return { ok: false, response: badRequest('breps 不能为空；至少提交 1 个 Brep', 'breps') }
  }
  if (breps.length > MAX_TESSELLATE_BREPS) {
    return {
      ok: false,
      response: badRequest(
        `一次最多三角化 ${MAX_TESSELLATE_BREPS} 个 Brep（收到 ${breps.length} 个）；请拆分请求`,
        'breps',
      ),
    }
  }

  const rawParams: BioGeomTessellateParams = {}
  const deflection = body['deflection']
  if (deflection !== undefined) {
    if (typeof deflection !== 'number' || !Number.isFinite(deflection) || deflection <= 0) {
      return { ok: false, response: badRequest('deflection 必须是正数（模型单位）', 'deflection') }
    }
    ;(rawParams as { deflection?: number }).deflection = deflection
  }
  const angle = body['angle']
  if (angle !== undefined) {
    if (typeof angle !== 'number' || !Number.isFinite(angle) || angle <= 0) {
      return { ok: false, response: badRequest('angle 必须是正数（弧度）', 'angle') }
    }
    ;(rawParams as { angle?: number }).angle = angle
  }
  const maxTriangles = body['maxTriangles']
  if (maxTriangles !== undefined) {
    if (
      typeof maxTriangles !== 'number' ||
      !Number.isSafeInteger(maxTriangles) ||
      maxTriangles <= 0 ||
      maxTriangles > MAX_TESSELLATE_TRIANGLES
    ) {
      return {
        ok: false,
        response: badRequest(
          `maxTriangles 必须是 1..${MAX_TESSELLATE_TRIANGLES} 的整数`,
          'maxTriangles',
        ),
      }
    }
    ;(rawParams as { maxTriangles?: number }).maxTriangles = maxTriangles
  }
  const weldTolerance = body['weldTolerance']
  if (weldTolerance !== undefined) {
    if (
      typeof weldTolerance !== 'number' ||
      !Number.isFinite(weldTolerance) ||
      weldTolerance <= 0
    ) {
      return {
        ok: false,
        response: badRequest('weldTolerance 必须是正数（模型单位）', 'weldTolerance'),
      }
    }
    ;(rawParams as { weldTolerance?: number }).weldTolerance = weldTolerance
  }
  // M3 LOD 档位：只给 tier 时用档位缺省，显式 deflection/angle/maxTriangles
  // 仍然覆盖（例如 coarse + maxTriangles=8000）。非法档位 400，不猜。
  const tierValue = body['tier']
  if (tierValue !== undefined && !isBrepTessellationTier(tierValue)) {
    return { ok: false, response: badRequest('tier 只能是 coarse 或 fine', 'tier') }
  }
  const tier = isBrepTessellationTier(tierValue) ? tierValue : undefined
  const normalized =
    tier === undefined ? normalizeTessellateParams(rawParams) : tessellationTierParams(tier, rawParams)

  const entries: ParsedEntry[] = []
  const seen = new Set<string>()
  for (let index = 0; index < breps.length; index += 1) {
    const item = breps[index]
    const fallbackId = `brep-${index}`
    if (!isRecord(item)) {
      entries.push({
        id: fallbackId,
        error: { code: 'geo-invalid-parameter', message: 'breps[i] 必须是 {id, brep} 对象' },
      })
      continue
    }
    const id = typeof item['id'] === 'string' && item['id'].trim() !== '' ? item['id'] : fallbackId
    if (id.length > 128) {
      entries.push({
        id: id.slice(0, 128),
        error: { code: 'geo-invalid-parameter', message: 'id 最长 128 个字符', field: 'id' },
      })
      continue
    }
    // 重复 id 会让客户端无法区分结果；按“后者覆盖前者”更糟，直接逐条报错。
    if (seen.has(id)) {
      entries.push({
        id,
        error: { code: 'geo-invalid-parameter', message: `重复的 id：${id}`, field: 'id' },
      })
      continue
    }
    seen.add(id)
    const brep = item['brep']
    if (!isRecord(brep)) {
      entries.push({
        id,
        error: { code: 'geo-invalid-parameter', message: '缺少 brep（中性 B-Rep JSON 对象）', field: 'brep' },
      })
      continue
    }
    entries.push({ id, brep: brep as unknown as BioGeomBrep })
  }
  return {
    ok: true,
    entries,
    ...(tier === undefined ? {} : { tier }),
    params: {
      deflection: normalized.deflection,
      angle: normalized.angle,
      maxTriangles: normalized.maxTriangles,
      ...(normalized.weldTolerance === undefined ? {} : { weldTolerance: normalized.weldTolerance }),
    },
  }
}

/** 服务工厂：`kernel` 可换成假实现（单测）或 sidecar（生产）。 */
export function createGeoBrepTessellateService(
  kernel: BrepTessellateKernel,
  options: GeoBrepTessellateServiceOptions = {},
): GeoBrepTessellateService {
  const cache = options.cache

  const readCache = async (key: string): Promise<BioGeomMesh | undefined> => {
    if (cache === undefined) return undefined
    try {
      return await cache.get(key)
    } catch {
      // 缓存读失败按未命中处理：不能因为缓存坏了就不画。
      return undefined
    }
  }

  const writeCache = async (key: string, mesh: BioGeomMesh, meta: Record<string, unknown>): Promise<void> => {
    if (cache === undefined) return
    try {
      await cache.set(key, mesh, meta)
    } catch {
      // 写失败只影响下次暖启动；本次响应已有真实网格。
    }
  }

  return {
    async tessellate(body) {
      const parsed = parseRequest(body)
      if (parsed.ok !== true) return parsed.response
      const started = Date.now()
      const spawnEntries: BrepTessellateInput[] = []
      /** 每个可求值条目的缓存键（与 spawnEntries 同序）；缓存关时为空串。 */
      const spawnKeys: string[] = []
      /** id → 命中的网格（不 spawn，直接返回）。 */
      const cachedById = new Map<string, BioGeomMesh>()
      let cacheHits = 0
      let cacheMisses = 0

      for (const entry of parsed.entries) {
        if ('error' in entry) continue
        if (cache === undefined) {
          spawnEntries.push(entry)
          spawnKeys.push('')
          continue
        }
        const key = brepMeshCacheKey(entry.brep, parsed.params, parsed.tier)
        const cached = await readCache(key)
        if (cached !== undefined) {
          cachedById.set(entry.id, cached)
          cacheHits += 1
          continue
        }
        cacheMisses += 1
        spawnEntries.push(entry)
        spawnKeys.push(key)
      }

      let run: GeomTessellateRunResult | undefined
      if (spawnEntries.length > 0) {
        try {
          run = await kernel.tessellate(spawnEntries, parsed.params)
        } catch (error) {
          return failureResponse(error)
        }
      }

      const resultById = new Map<string, BioGeomMesh | { code: string; message: string; field?: string }>()
      for (let cursor = 0; cursor < spawnEntries.length; cursor += 1) {
        const entry = spawnEntries[cursor]
        if (entry === undefined) continue
        const result = run?.results[cursor]
        if (result === undefined) {
          resultById.set(entry.id, {
            code: 'geo-geom-tessellate-failed',
            message: '三角化内核没有返回该 Brep 的结果',
          })
          continue
        }
        if (result.ok !== true) {
          resultById.set(entry.id, result.error)
          continue
        }
        resultById.set(entry.id, result.mesh)
        const key = spawnKeys[cursor]
        if (key !== undefined && key !== '') {
          await writeCache(key, result.mesh, {
            ...(parsed.tier === undefined ? {} : { tier: parsed.tier }),
            deflection: parsed.params.deflection,
            angle: parsed.params.angle,
            maxTriangles: parsed.params.maxTriangles,
            ...(parsed.params.weldTolerance === undefined
              ? {}
              : { weldTolerance: parsed.params.weldTolerance }),
          })
        }
      }

      const meshes: Array<
        | { id: string; mesh: BioGeomMesh; cached?: true }
        | { id: string; error: { code: string; message: string; field?: string } }
      > = []
      // 缓存命中的三角数由网格自带；真求值的三角数沿用 sidecar 聚合统计
      // （与 M2-B 的 stats 口径一致，包含批内成功条目的总和）。
      let cachedTriangles = 0
      for (const entry of parsed.entries) {
        if ('error' in entry) {
          meshes.push({ id: entry.id, error: entry.error })
          continue
        }
        const cached = cachedById.get(entry.id)
        if (cached !== undefined) {
          cachedTriangles += cached.triangleCount
          meshes.push({ id: entry.id, mesh: cached, cached: true })
          continue
        }
        const value = resultById.get(entry.id)
        if (value === undefined) {
          meshes.push({
            id: entry.id,
            error: { code: 'geo-geom-tessellate-failed', message: '三角化内核没有返回该 Brep 的结果' },
          })
          continue
        }
        if ('code' in value && 'message' in value) {
          meshes.push({ id: entry.id, error: value })
          continue
        }
        meshes.push({ id: entry.id, mesh: value })
      }
      const tessellated = meshes.filter((entry) => 'mesh' in entry).length
      const failed = meshes.length - tessellated
      return {
        status: 200,
        body: {
          ok: true,
          meshes,
          stats: {
            requested: meshes.length,
            tessellated,
            failed,
            triangles: cachedTriangles + (run?.stats.triangles ?? 0),
            spawns: run?.stats.spawns ?? 0,
            tessellationMs: run?.stats.tessellationMs ?? 0,
            elapsedMs: Date.now() - started,
            cache: {
              enabled: cache !== undefined,
              hits: cacheHits,
              misses: cacheMisses,
              ...(parsed.tier === undefined ? {} : { tier: parsed.tier }),
            },
            backend: cacheHits > 0 && spawnEntries.length === 0 ? 'mesh-cache' : 'geom-sidecar',
            limits: {
              maxBreps: MAX_TESSELLATE_BREPS,
              maxTriangles: MAX_TESSELLATE_TRIANGLES,
            },
          },
        },
      }
    },
    cacheStats() {
      if (cache === undefined) return { enabled: false }
      try {
        const stats = cache.stats?.()
        return { enabled: true, ...(typeof stats === 'object' && stats !== null ? stats : {}) }
      } catch {
        return { enabled: true, statsError: true }
      }
    },
    async clearCache() {
      if (cache === undefined) return { enabled: false, removed: 0 }
      try {
        const result = await cache.clear?.()
        return {
          enabled: true,
          ...(typeof result === 'object' && result !== null ? result : {}),
        }
      } catch (error) {
        return { enabled: true, removed: 0, error: error instanceof Error ? error.message : String(error) }
      }
    },
  }
}

/**
 * 生产内核：spawn `geom-sidecar --tessellate`（带服务端并发上限）。
 *
 * 并发上限放在内核而不是路由：多客户端同时刷新时，进程数仍受控；sidecar
 * 是 CPU 密集的单线程进程，2 个并行已能吃满常见开发机。
 */
export interface GeomSidecarTessellateKernelOptions {
  /** 显式二进制路径；省略时按 `GEOM_SIDECAR_BIN` / 构建产物 / PATH 自动发现。 */
  readonly binPath?: string
  /** 单个 sidecar 进程超时（毫秒）。 */
  readonly timeoutMs?: number
  /** 同时运行的 sidecar 进程上限（缺省 2）。 */
  readonly maxConcurrency?: number
}

export function createGeomSidecarTessellateKernel(
  options: GeomSidecarTessellateKernelOptions = {},
): BrepTessellateKernel {
  // M3：粗档 <30 s 的目标需要多个 sidecar 并发（每个进程单线程）。缺省按
  // CPU 线程数给 2–8（16 核 = 8，8 核 = 4），`BIO_GEOM_TESS_CONCURRENCY` 可覆盖。
  const envConcurrency = Number(process.env['BIO_GEOM_TESS_CONCURRENCY'])
  const cpuCount = availableParallelism()
  const autoConcurrency = Math.min(8, Math.max(2, Math.floor(cpuCount / 2)))
  const defaultConcurrency =
    Number.isSafeInteger(envConcurrency) && envConcurrency > 0 ? envConcurrency : autoConcurrency
  const maxConcurrency =
    Number.isSafeInteger(options.maxConcurrency) && (options.maxConcurrency ?? 0) > 0
      ? (options.maxConcurrency as number)
      : defaultConcurrency
  let active = 0
  const waiters: Array<() => void> = []

  const acquire = (): Promise<void> =>
    new Promise((resolveAcquire) => {
      if (active < maxConcurrency) {
        active += 1
        resolveAcquire()
        return
      }
      waiters.push(() => {
        active += 1
        resolveAcquire()
      })
    })

  const release = (): void => {
    active -= 1
    const next = waiters.shift()
    if (next !== undefined) next()
  }

  return {
    async tessellate(breps, params) {
      await acquire()
      try {
        return await runGeomTessellate(
          breps.map((entry) => entry.brep),
          {
            ...(options.binPath === undefined ? {} : { binPath: options.binPath }),
            ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
            deflection: params.deflection,
            angle: params.angle,
            maxTriangles: params.maxTriangles,
            ...(params.weldTolerance === undefined ? {} : { weldTolerance: params.weldTolerance }),
          },
        )
      } finally {
        release()
      }
    },
  }
}

/** 路由判定：三角化 POST + 缓存统计 GET / 清空 POST（运维/验收）。 */
export type GeoBrepTessellateRoute =
  | { readonly kind: 'action' }
  | { readonly kind: 'cache-stats' }
  | { readonly kind: 'cache-clear' }
  | { readonly kind: 'response'; readonly response: GeoBrepTessellateResponse }

function methodNotAllowed(message: string): GeoBrepTessellateResponse {
  return {
    status: 405,
    body: {
      ok: false,
      error: { code: 'geo-brep-tessellate-method-not-allowed', message },
    },
  }
}

export function resolveGeoBrepTessellateRoute(
  method: string,
  pathname: string,
): GeoBrepTessellateRoute {
  if (pathname === '/api/geo/brep/tessellate') {
    if (method !== 'POST') {
      return { kind: 'response', response: methodNotAllowed('Brep 三角化只接受 POST。') }
    }
    return { kind: 'action' }
  }
  if (pathname === '/api/geo/brep/tessellate/cache') {
    if (method !== 'GET') {
      return { kind: 'response', response: methodNotAllowed('缓存统计只接受 GET。') }
    }
    return { kind: 'cache-stats' }
  }
  if (pathname === '/api/geo/brep/tessellate/cache/clear') {
    if (method !== 'POST') {
      return { kind: 'response', response: methodNotAllowed('清空缓存只接受 POST。') }
    }
    return { kind: 'cache-clear' }
  }
  return {
    kind: 'response',
    response: {
      status: 404,
      body: {
        ok: false,
        error: {
          code: 'geo-brep-tessellate-unknown-route',
          message:
            `接口不存在：${method} ${pathname}。只提供 POST /api/geo/brep/tessellate、` +
            'GET /api/geo/brep/tessellate/cache、POST /api/geo/brep/tessellate/cache/clear。',
        },
      },
    },
  }
}

/** 缺省参数（响应里给客户端看，或测试断言；与 bio-geom 同源）。 */
export const GEO_BREP_TESSELLATE_DEFAULTS = {
  deflection: DEFAULT_TESSELLATE_DEFLECTION,
  angle: DEFAULT_TESSELLATE_ANGLE,
  maxTriangles: DEFAULT_TESSELLATE_MAX_TRIANGLES,
} as const
