/**
 * 结构 3D 视口**DXF / DWG 参照叠加层**的纯逻辑（不 import three / DOM）。
 *
 * 参照是只读显示层：服务端 `/api/struct/references/geometry` 已按图层合并
 * 成线段（`layers[].positions` = `[x1,y1,z1,x2,y2,z2,…]`，单位米）。本模块
 * 只负责：
 *
 *  1. 按记录显隐 / 全局开关过滤；
 *  2. 给 z 加极小的渲染偏移（默认 2 mm），避免与 z=0 的网格 z-fighting；
 *  3. 把颜色写成顶点色（每条参照一个可配置颜色；默认低饱和淡蓝）；
 *  4. 生成 three 侧 `LineSegments` 的顶点 / 顶点色数组。
 *
 * **不提供拾取 / 框选函数**：参照不参与选择，也不参与任何结构计算。视口
 * 只把它挂进独立批次，不注册 PickProvider。
 */

/** 与 z=0 网格错开的极小渲染偏移（米）。 */
export const REFERENCE_RENDER_Z_OFFSET = 0.002

/**
 * 服务端默认颜色（与 `struct-reference-geometry.ts` 同值）。
 *
 * 以 sRGB 分量书写再转成 `#rrggbb`：颜色是图纸显示数据而不是界面主题
 * token，但也不在客户端散落裸色值。
 */
const DEFAULT_REFERENCE_SRGB = Object.freeze([0x8f, 0xb8, 0xd8])
function hexOfSrgb(components) {
  return `#${components.map((value) => value.toString(16).padStart(2, '0')).join('')}`
}
export const DEFAULT_REFERENCE_COLOR = hexOfSrgb(DEFAULT_REFERENCE_SRGB)

/** 默认颜色不可用时的兜底（线性 RGB，与视口轴线基础色同量级）。 */
export const FALLBACK_REFERENCE_COLOR = Object.freeze([0.5, 0.6, 0.7])

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value)
}

/** sRGB 通道 → 线性（与 three 的颜色管理一致；输入 0..1）。 */
function srgbToLinear(value) {
  const clamped = Math.min(1, Math.max(0, value))
  return clamped <= 0.04045 ? clamped / 12.92 : ((clamped + 0.055) / 1.055) ** 2.4
}

/**
 * `#rrggbb` → 线性 RGB `[r,g,b]`；非法输入返回 null（调用方回落默认色）。
 *
 * @param {unknown} color
 * @returns {readonly [number, number, number] | null}
 */
export function referenceColorToLinear(color) {
  if (typeof color !== 'string') return null
  const match = /^#([0-9a-fA-F]{6})$/u.exec(color.trim())
  if (match === null) return null
  const hex = match[1]
  const r = Number.parseInt(hex.slice(0, 2), 16)
  const g = Number.parseInt(hex.slice(2, 4), 16)
  const b = Number.parseInt(hex.slice(4, 6), 16)
  if (![r, g, b].every(Number.isFinite)) return null
  return [srgbToLinear(r / 255), srgbToLinear(g / 255), srgbToLinear(b / 255)]
}

/** 一条参照的显示色（配置非法时回落默认色）。 */
export function referenceColorOf(reference) {
  return (
    referenceColorToLinear(reference?.color) ??
    referenceColorToLinear(DEFAULT_REFERENCE_COLOR) ??
    FALLBACK_REFERENCE_COLOR
  )
}

/**
 * 当前可画的参照条目（状态 ok、逐条 visible 不为 false、全局开关不为 false）。
 *
 * @param {readonly object[] | null | undefined} referencesGeometry
 * @param {{ showReferences?: boolean }} [options]
 * @returns {object[]}
 */
export function visibleReferences(referencesGeometry, options = {}) {
  if (!Array.isArray(referencesGeometry)) return []
  if (options !== null && options.showReferences === false) return []
  const list = []
  for (const reference of referencesGeometry) {
    if (reference === null || typeof reference !== 'object') continue
    if (reference.status !== 'ok') continue
    if (reference.visible === false) continue
    const hasLayers = Array.isArray(reference.layers) && reference.layers.length > 0
    const hasTexts = Array.isArray(reference.texts) && reference.texts.length > 0
    if (!hasLayers && !hasTexts) continue
    list.push(reference)
  }
  return list
}

function isHexString(value) {
  return typeof value === 'string' && /^#[0-9a-fA-F]{6}$/u.test(value.trim())
}

/** 一条文字项的显示色：文字自己的颜色优先，其次参照色，最后默认色。 */
function textColorOf(reference, text) {
  if (isHexString(text?.color)) return text.color.trim()
  if (isHexString(reference?.color)) return reference.color.trim()
  return DEFAULT_REFERENCE_COLOR
}

/**
 * 生成 three 侧 `LineSegments` 的顶点与顶点色（一个批次画全部可见参照）。
 *
 * @param {readonly object[] | null | undefined} referencesGeometry 服务端几何
 * @param {{ showReferences?: boolean, zOffset?: number }} [options]
 * @returns {{ positions: Float32Array, colors: Float32Array, segmentCount: number,
 *            drawnIds: string[], layerCount: number, skippedSegmentCount: number }}
 */
export function buildReferencesGeometry(referencesGeometry, options = {}) {
  const zOffset =
    isFiniteNumber(options?.zOffset) ? options.zOffset : REFERENCE_RENDER_Z_OFFSET
  const references = visibleReferences(referencesGeometry, options)

  // 两遍：先数有效线段，避免为坏数据留下 NaN 顶点 / 浪费显存。
  let segmentCount = 0
  let skippedSegmentCount = 0
  let layerCount = 0
  for (const reference of references) {
    const layers = Array.isArray(reference.layers) ? reference.layers : []
    for (const layer of layers) {
      layerCount += 1
      const positions = layer?.positions
      if (!Array.isArray(positions)) continue
      for (let offset = 0; offset + 5 < positions.length; offset += 6) {
        const valid =
          isFiniteNumber(positions[offset]) &&
          isFiniteNumber(positions[offset + 1]) &&
          isFiniteNumber(positions[offset + 2]) &&
          isFiniteNumber(positions[offset + 3]) &&
          isFiniteNumber(positions[offset + 4]) &&
          isFiniteNumber(positions[offset + 5])
        if (valid) segmentCount += 1
        else skippedSegmentCount += 1
      }
    }
  }

  const positions = new Float32Array(segmentCount * 6)
  const colors = new Float32Array(segmentCount * 6)
  const drawnIds = []
  let offset = 0
  for (const reference of references) {
    const fallbackColor = referenceColorOf(reference)
    let drawn = false
    const layers = Array.isArray(reference.layers) ? reference.layers : []
    for (const layer of layers) {
      // M1 按图层着色：图层的 DXF / 稳定默认色优先，缺失时回落参照级颜色。
      const color =
        referenceColorToLinear(layer?.color) ?? fallbackColor
      const layerPositions = layer?.positions
      if (!Array.isArray(layerPositions)) continue
      for (let index = 0; index + 5 < layerPositions.length; index += 6) {
        const x1 = layerPositions[index]
        const y1 = layerPositions[index + 1]
        const z1 = layerPositions[index + 2]
        const x2 = layerPositions[index + 3]
        const y2 = layerPositions[index + 4]
        const z2 = layerPositions[index + 5]
        if (
          !isFiniteNumber(x1) ||
          !isFiniteNumber(y1) ||
          !isFiniteNumber(z1) ||
          !isFiniteNumber(x2) ||
          !isFiniteNumber(y2) ||
          !isFiniteNumber(z2)
        ) {
          continue
        }
        positions[offset] = x1
        positions[offset + 1] = y1
        positions[offset + 2] = z1 + zOffset
        positions[offset + 3] = x2
        positions[offset + 4] = y2
        positions[offset + 5] = z2 + zOffset
        for (let vertex = 0; vertex < 2; vertex += 1) {
          const base = offset + vertex * 3
          colors[base] = color[0]
          colors[base + 1] = color[1]
          colors[base + 2] = color[2]
        }
        offset += 6
        drawn = true
      }
    }
    if (drawn) drawnIds.push(reference.id)
  }

  return {
    positions,
    colors,
    segmentCount,
    drawnIds,
    layerCount,
    skippedSegmentCount,
  }
}

/**
 * 可见参照的文字项（M2：text / mtext / 块属性 / dimension 文字）。
 *
 * 坐标 / 字高 / 旋转 / 宽高比来自服务端的纯排版结果；本模块只做显示过滤与
 * 颜色选择。文字不参与拾取 / 选择，也不进入结构文档。
 *
 * @param {readonly object[] | null | undefined} referencesGeometry
 * @param {{ showReferences?: boolean }} [options]
 * @returns {object[]}
 */
export function visibleReferenceTexts(referencesGeometry, options = {}) {
  const references = visibleReferences(referencesGeometry, options)
  const result = []
  for (const reference of references) {
    const texts = Array.isArray(reference.texts) ? reference.texts : []
    for (const item of texts) {
      if (item === null || typeof item !== 'object') continue
      const text = typeof item.text === 'string' ? item.text : ''
      if (text === '') continue
      const position = item.position
      if (
        !Array.isArray(position) ||
        position.length < 3 ||
        !isFiniteNumber(position[0]) ||
        !isFiniteNumber(position[1]) ||
        !isFiniteNumber(position[2])
      ) {
        continue
      }
      if (!isFiniteNumber(item.height) || !(item.height > 0)) continue
      const widthFactor =
        isFiniteNumber(item.widthFactor) && item.widthFactor > 0 ? item.widthFactor : 1
      result.push({
        referenceId: reference.id,
        layer: typeof item.layer === 'string' ? item.layer : '',
        text,
        position: [position[0], position[1], position[2]],
        height: item.height,
        rotation: isFiniteNumber(item.rotation) ? item.rotation : 0,
        widthFactor,
        baseline: item.baseline === 'top' ? 'top' : 'alphabetic',
        color: textColorOf(reference, item),
        source: typeof item.source === 'string' ? item.source : 'text',
      })
    }
  }
  return result
}
