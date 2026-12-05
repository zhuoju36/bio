/**
 * 多 IFC **碰撞检查**引擎（M3）。
 *
 * ## 职责
 *
 * 输入两个链接（M1 的 `IfcLinkRegistry` 会话），输出构件之间的碰撞列表：
 *
 *  1. 用现有 `geometryPageV2()` **逐页**取全部几何（走 M2 的分页/合流逻辑，
 *     不在这里重复解析 IFC），按 `elementId` 聚合每个构件的三角形；
 *  2. 每个构件算世界 AABB（可选应用 M2 的每链接对齐变换，见下）；
 *  3. 粗筛：sweep & prune（按 AABB 的 min.x 排序 + 活动表），过滤互不相交的
 *     构件对（`clearance > 0` 时按膨胀后的 AABB）；
 *  4. 精筛：三角形-三角形相交（Möller 的**符号距离 + 边-三角形**做法，共面
 *     三角形用 2D SAT 单独处理——两份完全相同的 IFC 就是共面重叠，不能漏）；
 *     记录首个交点，穿透深度用**构件 AABB 在三个轴上的最小重叠量**近似；
 *  5. `clearance > 0`：硬碰撞不成立时再算距离。距离用**顶点到三角形**的最近
 *     距离近似（每个三角形对取 6 个顶点距离的最小值），不是精确的
 *     边-边距离——这是本 MVP 的精度边界，见报告。
 *  6. 预算：`maxPairs` / `maxResults` / `timeLimitMs`，超限返回
 *     `truncated: true` + `stats`，绝不静默截断。
 *
 * ## 为什么宿主拿得到/拿不到 M2 变换
 *
 * M2 的坐标对齐目前只存在**客户端项目文档**（`links[i].transform` +
 * `view.linkTransforms` 镜像），宿主 `IfcLinkRecord` 里没有这个字段（宿主
 * `project.ts` 的 `readLinks()` 会按固定字段重建记录）。因此：
 *
 *  - 默认按**文件世界坐标**计算（与几何页的坐标一致）；
 *  - HTTP 请求可以带 `transformA` / `transformB`（形状与客户端
 *    `link-transform.js` 完全相同），宿主在聚合顶点时把变换烘焙进去，结果
 *    点也就落在**项目坐标**里。客户端 M3 UI 总是把当前变换传进来。
 *
 * ## 结果口径
 *
 * - `id`：`clash-1`、`clash-2`…，按检测顺序，稳定可复现；
 * - 一个**构件对**只留一条（硬碰撞优先；只有硬碰撞不成立时才记 clearance），
 *   所以同一对构件的多个三角形/多个 chunk 不会刷屏；
 * - `point`：首个交点（硬碰撞）或最近点对的中点（clearance），单位米、
 *   项目坐标（带变换时）；
 * - `distance`：只有 `kind: 'clearance'` 才有，= 近似的最近距离（米）；
 * - `severity`：`hard` 用 AABB 最小重叠量分档（≥0.1 m high、≥0.02 m medium、
 *   否则 low），`clearance` 固定 low。它只是**粗分档**，不是规范里的
 *   净距判定。
 *
 * ## 与 HTTP 的关系
 *
 * 本文件是纯计算（不读 `node:http`）；`http.ts` 的 `POST /api/bim/clash` 只做
 * 参数校验 + 选两条链接的会话，然后调 {@link computeClashes}。单测因此可以
 * 用假 `geometryPageV2` 注入任意三角形，不必跑 WASM。
 */

import { IfcApiError } from './service.ts'

/** 一次碰撞计算的一对链接（`id` 只用于结果/统计，不参与几何）。 */
export interface ClashLink {
  readonly id: string
  /** 只需几何分页能力；生产是 `IfcViewerService`（结构上兼容）。 */
  readonly service: ClashGeometrySource
  /** 可选的每链接对齐变换（M2 语义；缺省 = 文件世界坐标）。 */
  readonly transform?: ClashTransform | null
}

/** 几何来源：与 `IfcViewerService.geometryPageV2` 的结构子集。 */
export interface ClashGeometrySource {
  geometryPageV2(
    offset: number,
    limit: number,
    options: { readonly normals: boolean },
  ): Promise<ClashGeometryPageLike>
}

/** 一页几何（与 `IfcGeometryV2Page` 的结构子集；测试可造合成数据）。 */
export interface ClashGeometryPageLike {
  readonly offset: number
  readonly limit: number
  readonly total: number
  readonly pending: boolean
  readonly chunks: readonly ClashChunk[]
}

/** 一个几何 chunk（与 `IfcMeshChunk` 的结构子集）。 */
export interface ClashChunk {
  readonly elementId: string
  readonly positions: Float32Array
  readonly indices: Uint32Array
}

/**
 * 每链接对齐变换，语义与客户端 `link-transform.js` 相同：
 *
 * ```text
 * 项目坐标 = T(translate) · Rz(rotateZ) · S(scale · unitScale) · 文件世界坐标
 * ```
 */
export interface ClashTransform {
  readonly translate: readonly [number, number, number]
  /** 绕 Z 轴，单位度。 */
  readonly rotateZ: number
  readonly scale: number
  /** 文件单位 → 米；缺省 1（bio-ifc 已把几何换算成米）。 */
  readonly unitScale?: number
}

export type ClashKind = 'hard' | 'clearance'

export type ClashSeverity = 'low' | 'medium' | 'high'

/** 聚合后的构件：世界坐标（可选已应用变换）+ 重定基后的索引。 */
export interface ClashElement {
  readonly id: string
  /** 米、世界/项目坐标，每 3 个数一个顶点。 */
  readonly positions: Float32Array
  /** 0 基、指向 `positions` 的三角形索引。 */
  readonly indices: Uint32Array
  readonly bounds: ClashBounds
  readonly triangleCount: number
}

export interface ClashBounds {
  readonly min: readonly [number, number, number]
  readonly max: readonly [number, number, number]
}

/** 一条碰撞结果（JSON 可序列化，直接进项目文档 `view.clashes`）。 */
export interface ClashResult {
  readonly id: string
  readonly linkA: string
  readonly elementA: string
  readonly linkB: string
  readonly elementB: string
  readonly kind: ClashKind
  readonly point: readonly [number, number, number]
  /** 只有 `kind: 'clearance'` 才有：近似的最近距离（米）。 */
  readonly distance?: number
  readonly severity?: ClashSeverity
}

/** 计算统计（HTTP 响应体 `stats`；不静默截断的证据）。 */
export interface ClashStats {
  /** 参与计算的链接数，恒为 2（保留字段便于客户端统一展示）。 */
  readonly links: number
  readonly linkA: string
  readonly linkB: string
  /** 参与计算的构件数（每个链接至少有一个三角形才计入）。 */
  readonly elementsA: number
  readonly elementsB: number
  /** AABB 粗筛得到的候选构件对数（被 `maxPairs` 截断时 ≤ maxPairs）。 */
  readonly pairCandidates: number
  /** 实际做过精筛的构件对数。 */
  readonly pairsTested: number
  /** 实际做过相交/距离计算的三角形对数。 */
  readonly trianglesTested: number
  readonly elapsedMs: number
  /** 结果点所在的坐标空间：`file` = 文件世界坐标，`aligned` = 传入了对齐变换。 */
  readonly coordinateSpace: 'file' | 'aligned'
  /** true = 预算用尽，结果不完整；客户端必须显著提示。 */
  readonly truncated: boolean
  /** 截断原因（`pairs` / `results` / `time` / `geometry-time`）。 */
  readonly truncationReasons: readonly string[]
}

export interface ClashReport {
  readonly clashes: readonly ClashResult[]
  readonly stats: ClashStats
}

/** 碰撞检查的 HTTP 路由（`POST`；由 `http.ts` 分派）。 */
export const BIM_CLASH_ROUTE = '/api/bim/clash'

/** AABB 候选对默认上限（20 万）。 */
export const CLASH_DEFAULT_MAX_PAIRS = 200_000

/** 结果条数默认上限（5 千）。 */
export const CLASH_DEFAULT_MAX_RESULTS = 5_000

/** 计算墙钟默认上限（30 s）。 */
export const CLASH_DEFAULT_TIME_LIMIT_MS = 30_000

/** 参数硬上限：超过回 `bim-clash-budget`，而不是让一次请求吃光内存。 */
export const CLASH_HARD_MAX_PAIRS = 1_000_000
export const CLASH_HARD_MAX_RESULTS = 50_000
export const CLASH_HARD_TIME_LIMIT_MS = 120_000

/** 几何分页大小：与客户端 `GEOMETRY_PAGE_LIMIT` 一致。 */
export const CLASH_GEOMETRY_PAGE_LIMIT = 512

/** 后台三角化未完成时，两次取页之间的等待（毫秒）。 */
const GEOMETRY_POLL_MS = 20

/** 数值容差：坐标单位是米，1e-9 足够区分浮点误差与真实接触。 */
const EPS = 1e-9

/** 计算选项。 */
export interface ComputeClashesOptions {
  readonly linkA: ClashLink
  readonly linkB: ClashLink
  /** 间隙阈值（米）；0 = 只查硬碰撞。 */
  readonly clearance?: number
  readonly maxPairs?: number
  readonly maxResults?: number
  readonly timeLimitMs?: number
  /** 时钟注入（单测验证时间预算，不必真的等）。 */
  readonly now?: () => number
}

/** 纯引擎选项：几何已经聚合好（单测直接调它）。 */
export interface ClashElementsOptions {
  readonly linkA: string
  readonly linkB: string
  readonly elementsA: readonly ClashElement[]
  readonly elementsB: readonly ClashElement[]
  readonly clearance?: number
  readonly maxPairs?: number
  readonly maxResults?: number
  readonly timeLimitMs?: number
  readonly now?: () => number
  /** 几何加载阶段已经因时间预算截断：合并进最终 stats。 */
  readonly geometryTimedOut?: boolean
  /** 结果点所在坐标空间（由调用方按是否传入变换决定）；缺省 file。 */
  readonly coordinateSpace?: 'file' | 'aligned'
}

// ── 变换 / 校验 ──────────────────────────────────────────────────────

/** 单位变换。 */
export const IDENTITY_CLASH_TRANSFORM: ClashTransform = Object.freeze({
  translate: Object.freeze([0, 0, 0]) as readonly [number, number, number],
  rotateZ: 0,
  scale: 1,
  unitScale: 1,
})

/** 解析 HTTP 请求里的 `transformA/transformB`（缺省 = 单位变换）。 */
export function normalizeClashTransform(
  raw: unknown,
): { readonly ok: true; readonly transform: ClashTransform } | { readonly ok: false; readonly message: string } {
  if (raw === undefined || raw === null) {
    return { ok: true, transform: IDENTITY_CLASH_TRANSFORM }
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, message: 'transform 必须是 JSON 对象。' }
  }
  const record = raw as Record<string, unknown>
  const rawTranslate = record['translate']
  let translate: [number, number, number] = [0, 0, 0]
  if (rawTranslate !== undefined) {
    if (
      !Array.isArray(rawTranslate) ||
      rawTranslate.length < 3 ||
      !isFiniteNumber(rawTranslate[0]) ||
      !isFiniteNumber(rawTranslate[1]) ||
      !isFiniteNumber(rawTranslate[2])
    ) {
      return { ok: false, message: 'transform.translate 必须是 3 个有限数的数组（米）。' }
    }
    translate = [rawTranslate[0], rawTranslate[1], rawTranslate[2]]
  }
  const rotateZ = record['rotateZ'] === undefined ? 0 : record['rotateZ']
  if (!isFiniteNumber(rotateZ)) {
    return { ok: false, message: 'transform.rotateZ 必须是有限数（度）。' }
  }
  const scale = record['scale'] === undefined ? 1 : record['scale']
  if (!isFiniteNumber(scale) || scale <= 0) {
    return { ok: false, message: 'transform.scale 必须是大于 0 的有限数。' }
  }
  const rawUnitScale = record['unitScale']
  let unitScale = 1
  if (rawUnitScale !== undefined) {
    if (!isFiniteNumber(rawUnitScale) || rawUnitScale <= 0) {
      return { ok: false, message: 'transform.unitScale 必须是大于 0 的有限数。' }
    }
    unitScale = rawUnitScale
  }
  return { ok: true, transform: { translate, rotateZ, scale, unitScale } }
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

/** 是否单位变换（避免对全量顶点做一次无意义的拷贝）。 */
export function isIdentityClashTransform(transform: ClashTransform | null | undefined): boolean {
  if (transform === null || transform === undefined) return true
  const scale = transform.scale * (transform.unitScale ?? 1)
  return (
    transform.translate[0] === 0 &&
    transform.translate[1] === 0 &&
    transform.translate[2] === 0 &&
    transform.rotateZ === 0 &&
    scale === 1
  )
}

// ── 几何聚合 ────────────────────────────────────────────────────────

/**
 * 把几何 chunk 按 `elementId` 聚合为构件，并（可选）应用对齐变换。
 *
 * 单 chunk + 单位变换时**直接复用**传入的 typed array（不复制），因为
 * `IfcMeshChunk` 的 positions/indices 本来就是块内局部的；多 chunk 才拼接
 * 并重定基索引。这样 148 MB 模型上少一次整份几何拷贝。
 */
export function buildClashElements(
  chunks: readonly ClashChunk[],
  transform?: ClashTransform | null,
): readonly ClashElement[] {
  const identity = isIdentityClashTransform(transform)
  const accumulators = new Map<string, ChunkAccumulator>()
  for (const chunk of chunks) {
    const id = chunk.elementId
    if (typeof id !== 'string' || id === '') continue
    if (chunk.positions.length < 9 || chunk.indices.length < 3) continue
    let accumulator = accumulators.get(id)
    if (accumulator === undefined) {
      accumulator = { positions: [], indices: [], vertexCount: 0, indexCount: 0 }
      accumulators.set(id, accumulator)
    }
    accumulator.positions.push(chunk.positions)
    accumulator.indices.push(chunk.indices)
    accumulator.vertexCount += chunk.positions.length / 3
    accumulator.indexCount += chunk.indices.length
  }

  const elements: ClashElement[] = []
  for (const [id, accumulator] of accumulators) {
    let positions: Float32Array
    let indices: Uint32Array
    if (accumulator.positions.length === 1) {
      positions = identity
        ? accumulator.positions[0]!
        : transformPositions(accumulator.positions[0]!, transform ?? null)
      indices = accumulator.indices[0]!
    } else {
      positions = new Float32Array(accumulator.vertexCount * 3)
      indices = new Uint32Array(accumulator.indexCount)
      let vertexBase = 0
      let indexBase = 0
      for (let chunkIndex = 0; chunkIndex < accumulator.positions.length; chunkIndex += 1) {
        const source = accumulator.positions[chunkIndex]!
        const sourceIndices = accumulator.indices[chunkIndex]!
        positions.set(source, vertexBase * 3)
        for (let index = 0; index < sourceIndices.length; index += 1) {
          indices[indexBase + index] = sourceIndices[index]! + vertexBase
        }
        vertexBase += source.length / 3
        indexBase += sourceIndices.length
      }
      if (!identity) applyTransformInPlace(positions, transform ?? null)
    }
    elements.push({
      id,
      positions,
      indices,
      bounds: boundsOfPositions(positions),
      triangleCount: Math.floor(indices.length / 3),
    })
  }
  return elements
}

interface ChunkAccumulator {
  readonly positions: Float32Array[]
  readonly indices: Uint32Array[]
  vertexCount: number
  indexCount: number
}

function transformPositions(
  source: Float32Array,
  transform: ClashTransform | null,
): Float32Array {
  const output = new Float32Array(source.length)
  output.set(source)
  applyTransformInPlace(output, transform)
  return output
}

/** 原地应用 `T · Rz · S(scale·unitScale)`；单位变换时直接返回。 */
function applyTransformInPlace(
  positions: Float32Array,
  transform: ClashTransform | null,
): void {
  if (transform === null || isIdentityClashTransform(transform)) return
  const scale = transform.scale * (transform.unitScale ?? 1)
  const radians = (transform.rotateZ * Math.PI) / 180
  const cos = Math.cos(radians)
  const sin = Math.sin(radians)
  const [tx, ty, tz] = transform.translate
  for (let index = 0; index < positions.length; index += 3) {
    const x = positions[index]!
    const y = positions[index + 1]!
    const z = positions[index + 2]!
    positions[index] = tx + scale * (cos * x - sin * y)
    positions[index + 1] = ty + scale * (sin * x + cos * y)
    positions[index + 2] = tz + scale * z
  }
}

function boundsOfPositions(positions: Float32Array): ClashBounds {
  let minX = Infinity
  let minY = Infinity
  let minZ = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let maxZ = -Infinity
  for (let index = 0; index + 2 < positions.length; index += 3) {
    const x = positions[index]!
    const y = positions[index + 1]!
    const z = positions[index + 2]!
    if (x < minX) minX = x
    if (y < minY) minY = y
    if (z < minZ) minZ = z
    if (x > maxX) maxX = x
    if (y > maxY) maxY = y
    if (z > maxZ) maxZ = z
  }
  if (!Number.isFinite(minX)) return { min: [0, 0, 0], max: [0, 0, 0] }
  return { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] }
}

// ── 取全部几何 ──────────────────────────────────────────────────────

/** 逐页取一个链接的全部几何（BIFC2 分页；后台未完成时轮询）。 */
export async function loadClashElements(
  link: ClashLink,
  options: { readonly deadline?: number; readonly now?: () => number } = {},
): Promise<{ readonly elements: readonly ClashElement[]; readonly timedOut: boolean }> {
  const now = options.now ?? Date.now
  const deadline = options.deadline
  const chunks: ClashChunk[] = []
  let offset = 0
  for (;;) {
    if (deadline !== undefined && now() >= deadline) {
      return { elements: buildClashElements(chunks, link.transform ?? null), timedOut: true }
    }
    const page = await link.service.geometryPageV2(offset, CLASH_GEOMETRY_PAGE_LIMIT, {
      normals: false,
    })
    for (const chunk of page.chunks) chunks.push(chunk)
    offset += page.chunks.length
    if (page.chunks.length === 0) {
      // 这一页没数据：要么后台还在三角化（pending），要么 total 与分页不一致。
      if (!page.pending) break
      await delay(GEOMETRY_POLL_MS)
      continue
    }
    // 不能只看 pending：缓存已命中的会话第一次就能返回完整模型
    // （pending=false, total=32031），此时 offset 只有 512，必须继续翻页。
    if (offset >= page.total) {
      if (!page.pending) break
      await delay(GEOMETRY_POLL_MS)
    }
  }
  return { elements: buildClashElements(chunks, link.transform ?? null), timedOut: false }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}

/**
 * 计算两个链接的碰撞。
 *
 * 行/列方向都不要求预先排序；结果顺序由 sweep 的稳定排序决定。
 *
 * @throws {IfcApiError} `bim-clash-invalid`（clearance/预算非法）
 */
export async function computeClashes(options: ComputeClashesOptions): Promise<ClashReport> {
  const now = options.now ?? Date.now
  const started = now()
  const clearance = normalizeClearance(options.clearance)
  const maxPairs = normalizeBudget(
    options.maxPairs,
    CLASH_DEFAULT_MAX_PAIRS,
    CLASH_HARD_MAX_PAIRS,
    'maxPairs',
  )
  const maxResults = normalizeBudget(
    options.maxResults,
    CLASH_DEFAULT_MAX_RESULTS,
    CLASH_HARD_MAX_RESULTS,
    'maxResults',
  )
  const timeLimitMs = normalizeBudget(
    options.timeLimitMs,
    CLASH_DEFAULT_TIME_LIMIT_MS,
    CLASH_HARD_TIME_LIMIT_MS,
    'timeLimitMs',
  )
  const deadline = started + timeLimitMs

  const [loadedA, loadedB] = [
    await loadClashElements(options.linkA, { deadline, now }),
    await loadClashElements(options.linkB, { deadline, now }),
  ]
  const report = clashElements({
    linkA: options.linkA.id,
    linkB: options.linkB.id,
    elementsA: loadedA.elements,
    elementsB: loadedB.elements,
    clearance,
    maxPairs,
    maxResults,
    timeLimitMs,
    now,
    geometryTimedOut: loadedA.timedOut || loadedB.timedOut,
    coordinateSpace:
      isIdentityClashTransform(options.linkA.transform ?? null) &&
      isIdentityClashTransform(options.linkB.transform ?? null)
        ? 'file'
        : 'aligned',
  })
  // elapsedMs 从本次调用开始算（含几何加载），而不是只算精筛。
  return {
    clashes: report.clashes,
    stats: { ...report.stats, elapsedMs: roundMs(now() - started) },
  }
}

// ── 纯引擎 ──────────────────────────────────────────────────────────

/**
 * 在已聚合的构件上做碰撞检测（不取几何，单测/复用直接调）。
 */
export function clashElements(options: ClashElementsOptions): ClashReport {
  const now = options.now ?? Date.now
  const started = now()
  const clearance = normalizeClearance(options.clearance)
  const maxPairs = normalizeBudget(
    options.maxPairs,
    CLASH_DEFAULT_MAX_PAIRS,
    CLASH_HARD_MAX_PAIRS,
    'maxPairs',
  )
  const maxResults = normalizeBudget(
    options.maxResults,
    CLASH_DEFAULT_MAX_RESULTS,
    CLASH_HARD_MAX_RESULTS,
    'maxResults',
  )
  const timeLimitMs = normalizeBudget(
    options.timeLimitMs,
    CLASH_DEFAULT_TIME_LIMIT_MS,
    CLASH_HARD_TIME_LIMIT_MS,
    'timeLimitMs',
  )
  const deadline = started + timeLimitMs

  const elementsA = options.elementsA.filter(hasTriangles)
  const elementsB = options.elementsB.filter(hasTriangles)
  const reasons = new Set<string>()
  if (options.geometryTimedOut === true) reasons.add('geometry-time')

  const clashes: ClashResult[] = []
  let pairCandidates = 0
  let pairsTested = 0
  let trianglesTested = 0

  // 活动表里的 AABB 项：side 0 = A、1 = B；index 指向原数组。
  const boxes: BoxRef[] = []
  for (let index = 0; index < elementsA.length; index += 1) {
    boxes.push({ side: 0, index, element: elementsA[index]! })
  }
  for (let index = 0; index < elementsB.length; index += 1) {
    boxes.push({ side: 1, index, element: elementsB[index]! })
  }
  boxes.sort((left, right) => {
    const delta = left.element.bounds.min[0] - right.element.bounds.min[0]
    if (delta !== 0) return delta
    if (left.side !== right.side) return left.side - right.side
    return left.index - right.index
  })

  const counters: Counters = { trianglesTested: 0, timedOut: false }
  let resultsFull = false
  const active: BoxRef[] = []

  outer: for (const current of boxes) {
    if (now() >= deadline) {
      reasons.add('time')
      break
    }
    // 移除已经不可能再与当前（以及后续，min.x 更大）相交的项。
    let write = 0
    for (let read = 0; read < active.length; read += 1) {
      const item = active[read]!
      if (item.element.bounds.max[0] + clearance >= current.element.bounds.min[0]) {
        active[write] = item
        write += 1
      }
    }
    active.length = write

    for (const item of active) {
      // 只有跨链接的构件对才需要检测。
      if (item.side === current.side) continue
      if (!boundsOverlap(item.element.bounds, current.element.bounds, clearance)) continue
      if (pairCandidates >= maxPairs) {
        reasons.add('pairs')
        break outer
      }
      pairCandidates += 1
      if (resultsFull) {
        reasons.add('results')
        break outer
      }
      pairsTested += 1
      const before = counters.trianglesTested
      const hit = testElementPair(item.element, current.element, clearance, deadline, now, counters)
      trianglesTested += counters.trianglesTested - before
      if (counters.timedOut) {
        reasons.add('time')
        break outer
      }
      if (hit === null) continue
      const elementA = item.side === 0 ? item.element : current.element
      const elementB = item.side === 0 ? current.element : item.element
      clashes.push({
        id: `clash-${clashes.length + 1}`,
        linkA: options.linkA,
        elementA: elementA.id,
        linkB: options.linkB,
        elementB: elementB.id,
        kind: hit.kind,
        point: roundPoint(hit.point),
        ...(hit.distance === undefined ? {} : { distance: roundDistance(hit.distance) }),
        severity: hit.severity,
      })
      if (clashes.length >= maxResults) resultsFull = true
    }
    active.push(current)
  }

  // `resultsFull` 只有在"已经满额且确实还有候选"时才算截断；这里由上面
  // 的 break 分支处理：满额后遇到的第一个候选才写 reasons。
  const truncated = reasons.size > 0
  return {
    clashes,
    stats: {
      links: 2,
      linkA: options.linkA,
      linkB: options.linkB,
      elementsA: elementsA.length,
      elementsB: elementsB.length,
      pairCandidates,
      pairsTested,
      trianglesTested,
      elapsedMs: roundMs(now() - started),
      coordinateSpace: options.coordinateSpace ?? 'file',
      truncated,
      truncationReasons: [...reasons],
    },
  }
}

interface BoxRef {
  readonly side: 0 | 1
  readonly index: number
  readonly element: ClashElement
}

interface Counters {
  trianglesTested: number
  timedOut: boolean
}

interface ClashHit {
  readonly kind: ClashKind
  readonly point: Vec3
  readonly distance?: number
  readonly severity: ClashSeverity
}

function hasTriangles(element: ClashElement): boolean {
  return element.triangleCount > 0 && element.positions.length >= 9
}

/** 膨胀后的 AABB 是否三轴都重叠（clearance 单位米）。 */
function boundsOverlap(a: ClashBounds, b: ClashBounds, clearance: number): boolean {
  for (let axis = 0; axis < 3; axis += 1) {
    if (a.max[axis]! + clearance < b.min[axis]!) return false
    if (b.max[axis]! + clearance < a.min[axis]!) return false
  }
  return true
}

/**
 * 一个构件对：先找硬碰撞（首个交点），没有再按 clearance 找最近距离。
 * 硬碰撞优先，保证"同一构件对只留一条"时留下更严重的那类。
 */
function testElementPair(
  a: ClashElement,
  b: ClashElement,
  clearance: number,
  deadline: number,
  now: () => number,
  counters: Counters,
): ClashHit | null {
  const hard = findHardHit(a, b, deadline, now, counters)
  if (hard !== null) {
    return {
      kind: 'hard',
      point: hard.point,
      severity: severityOfDepth(elementPenetration(a.bounds, b.bounds)),
    }
  }
  if (counters.timedOut || clearance <= 0) return null
  if (boundsDistanceSq(a.bounds, b.bounds) > clearance * clearance) return null
  return findClearanceHit(a, b, clearance, deadline, now, counters)
}

/** 三角形对相交：返回首个交点；没有返回 null。 */
function findHardHit(
  a: ClashElement,
  b: ClashElement,
  deadline: number,
  now: () => number,
  counters: Counters,
): { readonly point: Vec3 } | null {
  const aPositions = a.positions
  const bPositions = b.positions
  const aTriangleCount = Math.min(a.triangleCount, Math.floor(a.indices.length / 3))
  const bTriangleCount = Math.min(b.triangleCount, Math.floor(b.indices.length / 3))
  for (let aTriangle = 0; aTriangle < aTriangleCount; aTriangle += 1) {
    const aOffset = aTriangle * 3
    const a0 = vertex(aPositions, a.indices[aOffset] ?? 0)
    const a1 = vertex(aPositions, a.indices[aOffset + 1] ?? 0)
    const a2 = vertex(aPositions, a.indices[aOffset + 2] ?? 0)
    const aBox = triangleBox(a0, a1, a2)
    for (let bTriangle = 0; bTriangle < bTriangleCount; bTriangle += 1) {
      if ((bTriangle & 63) === 0 && now() >= deadline) {
        counters.timedOut = true
        return null
      }
      const bOffset = bTriangle * 3
      const b0 = vertex(bPositions, b.indices[bOffset] ?? 0)
      const b1 = vertex(bPositions, b.indices[bOffset + 1] ?? 0)
      const b2 = vertex(bPositions, b.indices[bOffset + 2] ?? 0)
      if (!triangleBoxesOverlap(aBox, b0, b1, b2)) continue
      counters.trianglesTested += 1
      const point = triangleTrianglePoint(a0, a1, a2, b0, b1, b2)
      if (point !== null) return { point }
    }
  }
  return null
}

/** 近似的最近距离：三角形对 6 个顶点到对方三角形的最小距离。 */
function findClearanceHit(
  a: ClashElement,
  b: ClashElement,
  clearance: number,
  deadline: number,
  now: () => number,
  counters: Counters,
): ClashHit | null {
  const aPositions = a.positions
  const bPositions = b.positions
  const aTriangleCount = Math.min(a.triangleCount, Math.floor(a.indices.length / 3))
  const bTriangleCount = Math.min(b.triangleCount, Math.floor(b.indices.length / 3))
  let bestDistanceSq = Infinity
  let bestPoint: Vec3 | null = null
  for (let aTriangle = 0; aTriangle < aTriangleCount; aTriangle += 1) {
    const aOffset = aTriangle * 3
    const a0 = vertex(aPositions, a.indices[aOffset] ?? 0)
    const a1 = vertex(aPositions, a.indices[aOffset + 1] ?? 0)
    const a2 = vertex(aPositions, a.indices[aOffset + 2] ?? 0)
    const aBox = triangleBox(a0, a1, a2)
    for (let bTriangle = 0; bTriangle < bTriangleCount; bTriangle += 1) {
      if ((bTriangle & 63) === 0 && now() >= deadline) {
        counters.timedOut = true
        return bestPoint === null
          ? null
          : {
              kind: 'clearance',
              point: bestPoint,
              distance: Math.sqrt(bestDistanceSq),
              severity: 'low',
            }
      }
      const bOffset = bTriangle * 3
      const b0 = vertex(bPositions, b.indices[bOffset] ?? 0)
      const b1 = vertex(bPositions, b.indices[bOffset + 1] ?? 0)
      const b2 = vertex(bPositions, b.indices[bOffset + 2] ?? 0)
      // 三角形 AABB 距离是两点集距离的下界：放大后仍超阈值就整对跳过。
      if (triangleBoxDistanceSq(aBox, b0, b1, b2) > clearance * clearance) continue
      counters.trianglesTested += 1
      const candidate = closestVertexTrianglePair(a0, a1, a2, b0, b1, b2)
      if (candidate.distanceSq < bestDistanceSq) {
        bestDistanceSq = candidate.distanceSq
        bestPoint = candidate.point
        if (bestDistanceSq === 0) break
      }
    }
    if (bestDistanceSq === 0) break
  }
  if (bestPoint === null || bestDistanceSq > clearance * clearance) return null
  return {
    kind: 'clearance',
    point: bestPoint,
    distance: Math.sqrt(bestDistanceSq),
    severity: 'low',
  }
}

/** 顶点到对方三角形的最小距离（6 个方向取最小），返回线段中点。 */
function closestVertexTrianglePair(
  a0: Vec3,
  a1: Vec3,
  a2: Vec3,
  b0: Vec3,
  b1: Vec3,
  b2: Vec3,
): { readonly distanceSq: number; readonly point: Vec3 } {
  let best = Infinity
  let bestPoint: Vec3 = [(a0[0] + b0[0]) / 2, (a0[1] + b0[1]) / 2, (a0[2] + b0[2]) / 2]
  for (const vertexPoint of [a0, a1, a2]) {
    const closest = closestPointOnTriangle(vertexPoint, b0, b1, b2)
    if (closest.distanceSq < best) {
      best = closest.distanceSq
      bestPoint = midpoint(vertexPoint, closest.point)
    }
  }
  for (const vertexPoint of [b0, b1, b2]) {
    const closest = closestPointOnTriangle(vertexPoint, a0, a1, a2)
    if (closest.distanceSq < best) {
      best = closest.distanceSq
      bestPoint = midpoint(vertexPoint, closest.point)
    }
  }
  return { distanceSq: best, point: bestPoint }
}

// ── 三角形数学 ──────────────────────────────────────────────────────

type Vec3 = [number, number, number]

function vertex(positions: Float32Array, index: number): Vec3 {
  const offset = index * 3
  return [positions[offset] ?? 0, positions[offset + 1] ?? 0, positions[offset + 2] ?? 0]
}

function midpoint(left: Vec3, right: Vec3): Vec3 {
  return [(left[0] + right[0]) / 2, (left[1] + right[1]) / 2, (left[2] + right[2]) / 2]
}

interface TriangleBox {
  readonly min: Vec3
  readonly max: Vec3
}

function triangleBox(a: Vec3, b: Vec3, c: Vec3): TriangleBox {
  return {
    min: [Math.min(a[0], b[0], c[0]), Math.min(a[1], b[1], c[1]), Math.min(a[2], b[2], c[2])],
    max: [Math.max(a[0], b[0], c[0]), Math.max(a[1], b[1], c[1]), Math.max(a[2], b[2], c[2])],
  }
}

function triangleBoxesOverlap(box: TriangleBox, b0: Vec3, b1: Vec3, b2: Vec3): boolean {
  if (Math.max(b0[0], b1[0], b2[0]) < box.min[0]) return false
  if (Math.min(b0[0], b1[0], b2[0]) > box.max[0]) return false
  if (Math.max(b0[1], b1[1], b2[1]) < box.min[1]) return false
  if (Math.min(b0[1], b1[1], b2[1]) > box.max[1]) return false
  if (Math.max(b0[2], b1[2], b2[2]) < box.min[2]) return false
  if (Math.min(b0[2], b1[2], b2[2]) > box.max[2]) return false
  return true
}

function triangleBoxDistanceSq(box: TriangleBox, b0: Vec3, b1: Vec3, b2: Vec3): number {
  const bMin = [Math.min(b0[0], b1[0], b2[0]), Math.min(b0[1], b1[1], b2[1]), Math.min(b0[2], b1[2], b2[2])]
  const bMax = [Math.max(b0[0], b1[0], b2[0]), Math.max(b0[1], b1[1], b2[1]), Math.max(b0[2], b1[2], b2[2])]
  let sum = 0
  for (let axis = 0; axis < 3; axis += 1) {
    const minA = box.min[axis]!
    const maxA = box.max[axis]!
    const minB = bMin[axis]!
    const maxB = bMax[axis]!
    let gap = 0
    if (maxA < minB) gap = minB - maxA
    else if (maxB < minA) gap = minA - maxB
    sum += gap * gap
  }
  return sum
}

function boundsDistanceSq(a: ClashBounds, b: ClashBounds): number {
  let sum = 0
  for (let axis = 0; axis < 3; axis += 1) {
    const minA = a.min[axis]!
    const maxA = a.max[axis]!
    const minB = b.min[axis]!
    const maxB = b.max[axis]!
    let gap = 0
    if (maxA < minB) gap = minB - maxA
    else if (maxB < minA) gap = minA - maxB
    sum += gap * gap
  }
  return sum
}

function elementPenetration(a: ClashBounds, b: ClashBounds): number {
  let depth = Infinity
  for (let axis = 0; axis < 3; axis += 1) {
    const overlap = Math.min(a.max[axis]!, b.max[axis]!) - Math.max(a.min[axis]!, b.min[axis]!)
    if (overlap <= 0) return 0
    if (overlap < depth) depth = overlap
  }
  return Number.isFinite(depth) ? depth : 0
}

function severityOfDepth(depth: number): ClashSeverity {
  if (depth >= 0.1) return 'high'
  if (depth >= 0.02) return 'medium'
  return 'low'
}

function sub(left: Vec3, right: Vec3): Vec3 {
  return [left[0] - right[0], left[1] - right[1], left[2] - right[2]]
}

function dot(left: Vec3, right: Vec3): number {
  return left[0] * right[0] + left[1] * right[1] + left[2] * right[2]
}

function cross(left: Vec3, right: Vec3): Vec3 {
  return [
    left[1] * right[2] - left[2] * right[1],
    left[2] * right[0] - left[0] * right[2],
    left[0] * right[1] - left[1] * right[0],
  ]
}

function lengthSq(vector: Vec3): number {
  return dot(vector, vector)
}

/**
 * 三角形-三角形相交，返回一个交点（没有返回 null）。
 *
 * 非共面：两片三角形的"符号距离"必须都跨平面，然后收集边-三角形交点；
 * 共面：投影到法线的主轴平面做 2D SAT + 顶点/边交点集合。共面分支是
 * **两份相同 IFC 完全重叠**的必经路径（M3 真机验收正是这个用例）。
 */
function triangleTrianglePoint(
  a0: Vec3,
  a1: Vec3,
  a2: Vec3,
  b0: Vec3,
  b1: Vec3,
  b2: Vec3,
): Vec3 | null {
  const normalA = cross(sub(a1, a0), sub(a2, a0))
  const normalB = cross(sub(b1, b0), sub(b2, b0))
  if (lengthSq(normalA) < EPS || lengthSq(normalB) < EPS) return null

  const d0 = dot(normalB, sub(a0, b0))
  const d1 = dot(normalB, sub(a1, b0))
  const d2 = dot(normalB, sub(a2, b0))
  if ((d0 > EPS && d1 > EPS && d2 > EPS) || (d0 < -EPS && d1 < -EPS && d2 < -EPS)) {
    return null
  }

  const e0 = dot(normalA, sub(b0, a0))
  const e1 = dot(normalA, sub(b1, a0))
  const e2 = dot(normalA, sub(b2, a0))
  if ((e0 > EPS && e1 > EPS && e2 > EPS) || (e0 < -EPS && e1 < -EPS && e2 < -EPS)) {
    return null
  }

  const coplanar =
    Math.abs(d0) <= EPS &&
    Math.abs(d1) <= EPS &&
    Math.abs(d2) <= EPS &&
    Math.abs(e0) <= EPS &&
    Math.abs(e1) <= EPS &&
    Math.abs(e2) <= EPS
  if (coplanar) return coplanarTrianglePoint(normalA, a0, a1, a2, b0, b1, b2)

  const points: Vec3[] = []
  for (const [from, to] of [
    [a0, a1],
    [a1, a2],
    [a2, a0],
  ] as const) {
    const point = segmentTriangle(from, to, b0, b1, b2)
    if (point !== null) points.push(point)
  }
  for (const [from, to] of [
    [b0, b1],
    [b1, b2],
    [b2, b0],
  ] as const) {
    const point = segmentTriangle(from, to, a0, a1, a2)
    if (point !== null) points.push(point)
  }
  if (points.length === 0) return null
  return averagePoint(points)
}

function averagePoint(points: readonly Vec3[]): Vec3 {
  let x = 0
  let y = 0
  let z = 0
  for (const point of points) {
    x += point[0]
    y += point[1]
    z += point[2]
  }
  const count = points.length
  return [x / count, y / count, z / count]
}

/** 线段 p0→p1 与三角形求交（Möller–Trumbore，含边界）。 */
function segmentTriangle(p0: Vec3, p1: Vec3, v0: Vec3, v1: Vec3, v2: Vec3): Vec3 | null {
  const direction = sub(p1, p0)
  const edge1 = sub(v1, v0)
  const edge2 = sub(v2, v0)
  const pvec = cross(direction, edge2)
  const determinant = dot(edge1, pvec)
  if (Math.abs(determinant) < EPS) return null
  const inverse = 1 / determinant
  const tvec = sub(p0, v0)
  const u = dot(tvec, pvec) * inverse
  if (u < -EPS || u > 1 + EPS) return null
  const qvec = cross(tvec, edge1)
  const v = dot(direction, qvec) * inverse
  if (v < -EPS || u + v > 1 + EPS) return null
  const t = dot(edge2, qvec) * inverse
  if (t < -EPS || t > 1 + EPS) return null
  return [p0[0] + direction[0] * t, p0[1] + direction[1] * t, p0[2] + direction[2] * t]
}

/** 共面三角形：投影到主轴平面，2D SAT 判断重叠，再收集交点/内含顶点。 */
function coplanarTrianglePoint(
  normal: Vec3,
  a0: Vec3,
  a1: Vec3,
  a2: Vec3,
  b0: Vec3,
  b1: Vec3,
  b2: Vec3,
): Vec3 | null {
  const absX = Math.abs(normal[0])
  const absY = Math.abs(normal[1])
  const absZ = Math.abs(normal[2])
  const drop = absX >= absY && absX >= absZ ? 0 : absY >= absZ ? 1 : 2
  const project = (point: Vec3): [number, number] =>
    drop === 0 ? [point[1], point[2]] : drop === 1 ? [point[0], point[2]] : [point[0], point[1]]
  const pa = [project(a0), project(a1), project(a2)] as const
  const pb = [project(b0), project(b1), project(b2)] as const
  if (!triangles2DOverlap(pa, pb)) return null

  const points3d: Vec3[] = []
  for (const point of [a0, a1, a2]) {
    if (pointInTriangle2D(project(point), pb[0], pb[1], pb[2])) points3d.push(point)
  }
  for (const point of [b0, b1, b2]) {
    if (pointInTriangle2D(project(point), pa[0], pa[1], pa[2])) points3d.push(point)
  }
  const aVertices = [a0, a1, a2] as const
  const coordinatesA = [
    [pa[0][0], pa[0][1], pa[1][0], pa[1][1]],
    [pa[1][0], pa[1][1], pa[2][0], pa[2][1]],
    [pa[2][0], pa[2][1], pa[0][0], pa[0][1]],
  ] as const
  const coordinatesB = [
    [pb[0][0], pb[0][1], pb[1][0], pb[1][1]],
    [pb[1][0], pb[1][1], pb[2][0], pb[2][1]],
    [pb[2][0], pb[2][1], pb[0][0], pb[0][1]],
  ] as const
  for (let edgeA = 0; edgeA < 3; edgeA += 1) {
    const [ax, ay, ax2, ay2] = coordinatesA[edgeA]!
    const startA = aVertices[edgeA]!
    const endA = aVertices[(edgeA + 1) % 3]!
    for (let edgeB = 0; edgeB < 3; edgeB += 1) {
      const [bx, by, bx2, by2] = coordinatesB[edgeB]!
      const t = segmentIntersection2D(ax, ay, ax2, ay2, bx, by, bx2, by2)
      if (t === null) continue
      points3d.push([
        startA[0] + (endA[0] - startA[0]) * t,
        startA[1] + (endA[1] - startA[1]) * t,
        startA[2] + (endA[2] - startA[2]) * t,
      ])
    }
  }
  if (points3d.length === 0) return null
  return averagePoint(points3d.slice(0, 8))
}

/** 2D 三角形重叠（SAT，6 条边法线；含边界）。 */
function triangles2DOverlap(
  a: readonly [[number, number], [number, number], [number, number]],
  b: readonly [[number, number], [number, number], [number, number]],
): boolean {
  for (const triangle of [a, b]) {
    for (let edge = 0; edge < 3; edge += 1) {
      const [x1, y1] = triangle[edge]!
      const [x2, y2] = triangle[(edge + 1) % 3]!
      const axisX = -(y2 - y1)
      const axisY = x2 - x1
      let minA = Infinity
      let maxA = -Infinity
      for (const [x, y] of a) {
        const projection = axisX * x + axisY * y
        if (projection < minA) minA = projection
        if (projection > maxA) maxA = projection
      }
      let minB = Infinity
      let maxB = -Infinity
      for (const [x, y] of b) {
        const projection = axisX * x + axisY * y
        if (projection < minB) minB = projection
        if (projection > maxB) maxB = projection
      }
      if (maxA < minB - EPS || maxB < minA - EPS) return false
    }
  }
  return true
}

function pointInTriangle2D(
  point: [number, number],
  a: [number, number],
  b: [number, number],
  c: [number, number],
): boolean {
  const denominator = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1])
  if (Math.abs(denominator) < EPS) return false
  const u = ((b[1] - c[1]) * (point[0] - c[0]) + (c[0] - b[0]) * (point[1] - c[1])) / denominator
  const v = ((c[1] - a[1]) * (point[0] - c[0]) + (a[0] - c[0]) * (point[1] - c[1])) / denominator
  return u >= -EPS && v >= -EPS && u + v <= 1 + EPS
}

/** 2D 线段求交，返回第一条线段上的参数 t；不相交返回 null。 */
function segmentIntersection2D(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  dx: number,
  dy: number,
): number | null {
  const rx = bx - ax
  const ry = by - ay
  const sx = dx - cx
  const sy = dy - cy
  const denominator = rx * sy - ry * sx
  if (Math.abs(denominator) < EPS) return null
  const qpx = cx - ax
  const qpy = cy - ay
  const t = (qpx * sy - qpy * sx) / denominator
  const u = (qpx * ry - qpy * rx) / denominator
  if (t < -EPS || t > 1 + EPS || u < -EPS || u > 1 + EPS) return null
  return Math.min(1, Math.max(0, t))
}

/** 点到三角形最近点（Ericson《Real-Time Collision Detection》的区域判定）。 */
function closestPointOnTriangle(
  point: Vec3,
  a: Vec3,
  b: Vec3,
  c: Vec3,
): { readonly point: Vec3; readonly distanceSq: number } {
  const ab = sub(b, a)
  const ac = sub(c, a)
  const ap = sub(point, a)
  const d1 = dot(ab, ap)
  const d2 = dot(ac, ap)
  if (d1 <= 0 && d2 <= 0) return distanceResult(point, a)

  const bp = sub(point, b)
  const d3 = dot(ab, bp)
  const d4 = dot(ac, bp)
  if (d3 >= 0 && d4 <= d3) return distanceResult(point, b)

  const vc = d1 * d4 - d3 * d2
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3)
    return distanceResult(point, [a[0] + ab[0] * v, a[1] + ab[1] * v, a[2] + ab[2] * v])
  }

  const cp = sub(point, c)
  const d5 = dot(ab, cp)
  const d6 = dot(ac, cp)
  if (d6 >= 0 && d5 <= d6) return distanceResult(point, c)

  const vb = d5 * d2 - d1 * d6
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6)
    return distanceResult(point, [a[0] + ac[0] * w, a[1] + ac[1] * w, a[2] + ac[2] * w])
  }

  const va = d3 * d6 - d5 * d4
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6))
    return distanceResult(point, [
      b[0] + (c[0] - b[0]) * w,
      b[1] + (c[1] - b[1]) * w,
      b[2] + (c[2] - b[2]) * w,
    ])
  }

  const denominator = va + vb + vc
  if (Math.abs(denominator) < EPS) return distanceResult(point, a)
  const v = vb / denominator
  const w = vc / denominator
  return distanceResult(point, [
    a[0] + ab[0] * v + ac[0] * w,
    a[1] + ab[1] * v + ac[1] * w,
    a[2] + ab[2] * v + ac[2] * w,
  ])
}

function distanceResult(point: Vec3, closest: Vec3): { readonly point: Vec3; readonly distanceSq: number } {
  const dx = point[0] - closest[0]
  const dy = point[1] - closest[1]
  const dz = point[2] - closest[2]
  return { point: closest, distanceSq: dx * dx + dy * dy + dz * dz }
}

// ── 预算 / 取整 ─────────────────────────────────────────────────────

function normalizeClearance(value: number | undefined): number {
  if (value === undefined) return 0
  if (!Number.isFinite(value) || value < 0) {
    throw new IfcApiError(
      `clearance 必须是 ≥0 的有限数（米），实际 ${String(value)}。`,
      'bim-clash-invalid',
      400,
    )
  }
  return value
}

function normalizeBudget(
  value: number | undefined,
  fallback: number,
  max: number,
  label: string,
): number {
  if (value === undefined) return fallback
  if (!Number.isInteger(value) || value < 1 || value > max) {
    throw new IfcApiError(
      `${label} 必须是 1..${max} 的整数，实际 ${String(value)}。`,
      'bim-clash-budget',
      400,
    )
  }
  return value
}

function roundPoint(point: readonly [number, number, number]): [number, number, number] {
  return [round4(point[0]), round4(point[1]), round4(point[2])]
}

function round4(value: number): number {
  return Math.round(value * 1e4) / 1e4
}

function roundDistance(value: number): number {
  return Math.round(value * 1e6) / 1e6
}

function roundMs(value: number): number {
  return Math.max(0, Math.round(value))
}
