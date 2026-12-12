/**
 * 采样点选取（M2，[ADR-0064](../../../../docs/adr/0064-arch-scheme-sunlight-analysis.md) M2）。
 *
 * 纯函数：不碰 DOM、不 import three。输入是 M0 只读三角网格快照
 * （`SceneMeshSnapshot.meshes`），输出是**世界坐标**的扁平采样点数组，
 * 单位与快照 `lengthUnit` 相同（不换算）。
 *
 * ## 两种模式
 *
 * | 模式 | 用途 | 入口 |
 * |---|---|---|
 * | 顶点模式（M2 默认） | 法向/着色信息现成，适合"分析现有网格" | {@link vertexSamples} |
 * | 水平网格模式（M3 预留） | 规则平面（采光面/分析面）上铺点 | {@link horizontalGridSamples} |
 *
 * ## 顶点模式的口径
 *
 * 1. **按 body 去重**：同一 body 里同一坐标出现多次（three 的
 *    `computeVertexNormals`、硬边拆分、`index` 复用都会造成重复）只留一个。
 *    去重键用坐标的字符串形式（`${x},${y},${z}`）而不是量化：float32 的
 *    `String(x)` 是**最短往返**表示，坐标完全相同 ⇔ 键相同，不会把两个
 *    相邻但不同的顶点误并成一个。
 * 2. **均匀跨步降采样**：去重后总数 `total` 超过 `maxSamples` 时，
 *    `stride = ceil(total / maxSamples)`，保留扁平序列里下标 `0, stride,
 *    2·stride, …` 的点。跨步是"均匀"的近似，不是随机抽样：同一份快照
 *    永远得到同一组点（报告可复现），也避免随机数进入验收。
 * 3. **法线**：只有**所有**参与采样的 body 都带 `normals` 时才保留法线
 *    （长度与 positions 相同）；否则 `normals = null`。混合来源时"部分有
 *    法线"没有诚实语义——不能给缺法线的点编一个。
 * 4. 坐标非有限（NaN/Infinity）的顶点跳过：射线求交不接受非有限起点。
 *
 * ## 返回结构
 *
 * ```js
 * {
 *   source: 'vertex' | 'grid',
 *   positions: Float32Array,   // [x0,y0,z0, x1,y1,z1, …]
 *   normals: Float32Array | null,
 *   bodyOfSample: Uint32Array, // 采样点 → bodyIds 下标（网格模式全 0）
 *   bodyIds: string[],
 *   count: number,
 *   uniqueVertexCount: number, // 顶点模式：去重后总数（网格模式 = count）
 *   stride: number,
 *   truncated: boolean,
 * }
 * ```
 */

const F32 = Float32Array
const U32 = Uint32Array

/** 顶点模式默认采样上限：10⁴–10⁵ 条射线量级下，2 万点在浏览器里仍然轻。 */
export const DEFAULT_MAX_SAMPLES = 20000

/** 水平网格模式的点数上限：防止 `spacing` 手滑输成 0.001 时生成上亿点。 */
export const MAX_GRID_SAMPLES = 1_000_000

function assertFiniteNumber(value, name) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new TypeError(`${name} 必须是有限数（收到 ${String(value)}）。`)
  }
  return value
}

function meshListOf(input) {
  if (Array.isArray(input)) return input
  if (input !== null && typeof input === 'object' && Array.isArray(input.meshes)) {
    return input.meshes
  }
  throw new TypeError('采样需要 mesh 数组或 { meshes } 快照（SceneMeshSnapshot.meshes）。')
}

/** 单个 body 的去重顶点下标（保留"第一次出现"的顺序）。 */
function uniqueVertexIndices(positions) {
  const indices = []
  if (positions === null || positions === undefined || positions.length < 3) return indices
  const seen = new Set()
  const limit = positions.length - 2
  for (let offset = 0; offset < limit; offset += 3) {
    const x = positions[offset]
    const y = positions[offset + 1]
    const z = positions[offset + 2]
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue
    const key = `${x},${y},${z}`
    if (seen.has(key)) continue
    seen.add(key)
    indices.push(offset)
  }
  return indices
}

/**
 * 顶点模式采样。
 *
 * @param {readonly object[] | {meshes?: readonly object[]}} input
 * @param {{maxSamples?: number}} [options]
 * @returns {{
 *   source:'vertex', positions:Float32Array, normals:Float32Array|null,
 *   bodyOfSample:Uint32Array, bodyIds:string[], count:number,
 *   uniqueVertexCount:number, stride:number, truncated:boolean,
 * }}
 */
export function vertexSamples(input, options = {}) {
  const meshes = meshListOf(input)
  const maxSamplesRaw = options.maxSamples === undefined ? DEFAULT_MAX_SAMPLES : options.maxSamples
  if (!Number.isInteger(maxSamplesRaw) || maxSamplesRaw < 1) {
    throw new RangeError(`maxSamples 必须是 ≥ 1 的整数（收到 ${String(options.maxSamples)}）。`)
  }
  const maxSamples = maxSamplesRaw

  const bodyIds = []
  const perBody = []
  let total = 0
  let hasAllNormals = meshes.length > 0
  for (const mesh of meshes) {
    const bodyId = mesh?.bodyId
    bodyIds.push(bodyId === undefined || bodyId === null ? '' : String(bodyId))
    const positions = mesh?.positions
    const normals = mesh?.normals
    const indices = uniqueVertexIndices(positions)
    perBody.push({ positions, normals, indices })
    total += indices.length
    if (
      normals === undefined ||
      normals === null ||
      positions === undefined ||
      positions === null ||
      normals.length !== positions.length
    ) {
      hasAllNormals = false
    }
  }

  const stride = total === 0 ? 1 : Math.max(1, Math.ceil(total / maxSamples))
  const count = total === 0 ? 0 : Math.ceil(total / stride)
  const positions = new F32(count * 3)
  const normals = hasAllNormals ? new F32(count * 3) : null
  const bodyOfSample = new U32(count)

  let running = 0
  let out = 0
  for (let meshIndex = 0; meshIndex < meshes.length; meshIndex += 1) {
    const entry = perBody[meshIndex]
    const sourcePositions = entry.positions
    const sourceNormals = entry.normals
    if (sourcePositions === undefined || sourcePositions === null) continue
    for (const offset of entry.indices) {
      if (running % stride === 0) {
        const base = out * 3
        positions[base] = sourcePositions[offset]
        positions[base + 1] = sourcePositions[offset + 1]
        positions[base + 2] = sourcePositions[offset + 2]
        if (normals !== null) {
          normals[base] = sourceNormals[offset]
          normals[base + 1] = sourceNormals[offset + 1]
          normals[base + 2] = sourceNormals[offset + 2]
        }
        bodyOfSample[out] = meshIndex
        out += 1
      }
      running += 1
    }
  }

  return {
    source: 'vertex',
    positions:
      out === count ? positions : positions.subarray(0, out * 3),
    normals: normals === null ? null : out === count ? normals : normals.subarray(0, out * 3),
    bodyOfSample: out === count ? bodyOfSample : bodyOfSample.subarray(0, out),
    bodyIds,
    count: out,
    uniqueVertexCount: total,
    stride,
    truncated: stride > 1,
  }
}

/**
 * 水平网格模式（M3 预留）：在给定高度上铺规则点阵。
 *
 * 口径：
 *  - 平面水平（法线 `[0,0,1]`），`z` 就是高度；范围按 **x/y** 给；
 *  - 点位**含两端**：`count = floor((max − min) / spacing) + 1`，所以间距
 *    均匀、边界点不会漏掉；`max` 不整除时最后一个点在 `min + (count−1)·spacing`
 *    （不会超过 `max`）；
 *  - 超 `MAX_GRID_SAMPLES` 抛 `RangeError`（而不是生成上亿点把浏览器拖死）。
 *
 * @param {{height:number, minX:number, minY:number, maxX:number, maxY:number, spacing:number}} input
 * @returns {{
 *   source:'grid', positions:Float32Array, normals:Float32Array,
 *   bodyOfSample:Uint32Array, bodyIds:string[], count:number,
 *   uniqueVertexCount:number, stride:number, truncated:boolean,
 * }}
 */
export function horizontalGridSamples(input) {
  if (input === null || typeof input !== 'object') {
    throw new TypeError('horizontalGridSamples 需要一个对象参数。')
  }
  const height = assertFiniteNumber(input.height, 'height')
  const minX = assertFiniteNumber(input.minX, 'minX')
  const maxX = assertFiniteNumber(input.maxX, 'maxX')
  const minY = assertFiniteNumber(input.minY, 'minY')
  const maxY = assertFiniteNumber(input.maxY, 'maxY')
  const spacing = assertFiniteNumber(input.spacing, 'spacing')
  if (!(spacing > 0)) throw new RangeError(`spacing 必须 > 0（收到 ${spacing}）。`)
  if (maxX < minX) throw new RangeError('maxX 必须 ≥ minX。')
  if (maxY < minY) throw new RangeError('maxY 必须 ≥ minY。')

  const countX = Math.floor((maxX - minX) / spacing) + 1
  const countY = Math.floor((maxY - minY) / spacing) + 1
  const count = countX * countY
  if (count > MAX_GRID_SAMPLES) {
    throw new RangeError(
      `水平网格点数 ${count} 超过上限 ${MAX_GRID_SAMPLES}；请调大 spacing 或缩小范围。`,
    )
  }
  const positions = new F32(count * 3)
  const normals = new F32(count * 3)
  const bodyOfSample = new U32(count)
  let out = 0
  for (let row = 0; row < countY; row += 1) {
    const y = minY + row * spacing
    for (let column = 0; column < countX; column += 1) {
      const base = out * 3
      positions[base] = minX + column * spacing
      positions[base + 1] = y
      positions[base + 2] = height
      normals[base] = 0
      normals[base + 1] = 0
      normals[base + 2] = 1
      out += 1
    }
  }
  return {
    source: 'grid',
    positions,
    normals,
    bodyOfSample,
    bodyIds: ['grid'],
    count: out,
    uniqueVertexCount: out,
    stride: 1,
    truncated: false,
  }
}
