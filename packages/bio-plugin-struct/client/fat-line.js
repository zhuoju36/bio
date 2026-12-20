/**
 * 选中构件的**发光胖线**：纯几何与生命周期，不 import three、也不碰 DOM。
 *
 * ## 为什么要胖线
 *
 * 线框模式下"选中"只是把线段顶点色换成青色：在 2250 根构件的密集模型里，
 * 1px 的线只亮一个像素宽，远看仍是一片；用户的裁决是"选中构件应该高亮，
 * 最好有一点外发光以与其他构件清晰区分"。three 核心的 `LineBasicMaterial`
 * 线宽在多数平台恒为 1px，所以用 examples 里的 fat line
 * （`LineSegments2` + `LineMaterial`）画两层：
 *
 *  - **核心层**：opacity 1、线宽 {@link FAT_LINE.coreLineWidthPx}px，颜色 =
 *    `WIRE_STYLE.selected`；
 *  - **光晕层**：透明 + additive blending、线宽
 *    {@link FAT_LINE.glowLineWidthPx}px、opacity {@link FAT_LINE.glowOpacity}，
 *    比核心层宽一圈 → 视觉上是柔和外发光。
 *
 * 两层共用同一份端点数组与同一份几何数据来源；只对**选中集合**建对象，
 * 普通构件仍走原来的批次渲染路径（10 万构件一个 `LineSegments`）。
 *
 * ## 与 three 的分层
 *
 * 本文件只产出 `Float32Array` 端点 + 管理"旧几何何时 dispose"；真正的
 * `LineSegments2`/`LineMaterial` 由 `scene.js` 注入（测试用替身计数）。
 * 这样选择变化时"旧几何必须释放"这条泄漏防线可以在 Node 里断言。
 */
import { distance, isVec3 } from './geometry.js'

/**
 * 发光参数（CSS 像素 / 0..1）。数值范围是任务裁决的：
 * 核心 4–6px、光晕 10–14px、光晕 opacity 0.18–0.28。
 */
export const FAT_LINE = Object.freeze({
  coreLineWidthPx: 5,
  glowLineWidthPx: 12,
  glowOpacity: 0.22,
  // 当前选中反馈：单层实线、不加光晕。3 CSS px 足够与 1 设备像素的普通
  // 构件区分，同时避免大选区上叠加宽光晕的填充开销。
  selectedLineWidthPx: 3,
})

/** 绘制顺序：先光晕（宽）再核心（窄）。视口按此顺序设 renderOrder。 */
export const FAT_LINE_LAYERS = Object.freeze(['glow', 'core'])

/** 有限数字 id；缺失/NaN 统一成 null（不可选中）。 */
function idOf(value) {
  return Number.isFinite(value) ? value : null
}

/** 任意可迭代 id 集合 → `Set<number>`；畸形输入得到空集合。 */
function toIdSet(value) {
  if (value instanceof Set) return value
  const set = new Set()
  if (value !== null && value !== undefined && typeof value === 'object' && Symbol.iterator in value) {
    for (const item of value) {
      const id = Number(item)
      if (Number.isFinite(id)) set.add(id)
    }
  }
  return set
}

/**
 * 选中集合 → fat line 的端点数组（每段 2 个顶点、共 6 个数）。
 *
 * 描述符两种形态（与建几何时**同一份**数组，保证发光线与普通线逐点重合）：
 *  - 杆系构件 `{ id, from, to }` → 1 段；
 *  - 板/墙 `{ id, corners }` → 闭合外轮廓（与 `wirePlateOutlineGeometry`
 *    一致，取前 4 个角点、首尾闭合，共 4 段）。
 *
 * 跳过：未选中、重复 id（同一 id 只画一次）、`inactive === true`（未激活
 * 构件的既有配色是压暗的，给它发光会自相矛盾）、缺端点/零长/NaN 坐标。
 * 畸形输入（`null`、缺字段、非可迭代 `selectedIds`）一律返回空数组，不抛。
 *
 * @param {readonly {
 *   id?:number, from?:number[], to?:number[], corners?:number[][], inactive?:boolean
 * }[]} entries
 * @param {Iterable<number>|Set<number>|null|undefined} selectedIds
 * @returns {Float32Array} 端点数组；没有可画的选中构件时长度为 0
 */
export function selectedFatLineSegments(entries, selectedIds) {
  const list = Array.isArray(entries) ? entries : []
  const selected = toIdSet(selectedIds)
  const output = []
  if (selected.size === 0) return new Float32Array(0)
  const drawn = new Set()
  for (const entry of list) {
    if (!isDrawableEntry(entry)) continue
    const id = idOf(entry.id)
    if (!selected.has(id) || drawn.has(id)) continue
    appendEntrySegments(output, entry)
    drawn.add(id)
  }
  return new Float32Array(output)
}

/**
 * 一条描述符是否可画出发光线（与 `selectedFatLineSegments` 同一判据）。
 *
 * 画不出的条目不能占住 `id → 描述符` 的位置：旧的全量扫描在几何无效时
 * `continue`、不会 `drawn.add(id)`，后面同 id 的可画条目仍会被选中。
 */
function isDrawableEntry(entry) {
  if (entry === null || typeof entry !== 'object') return false
  if (idOf(entry.id) === null) return false
  if (entry.inactive === true) return false
  if (Array.isArray(entry.corners) && entry.corners.length >= 4) {
    const corners = entry.corners.slice(0, 4)
    return corners.every((corner) => isVec3(corner))
  }
  if (!isVec3(entry.from) || !isVec3(entry.to)) return false
  // 零长构件画不出线，与 `wire.js::isWireSegment` 同一判据。
  return distance(entry.from, entry.to) > 1e-6
}

/** 把一条可画描述符的线段追加到输出数组（形状判据与 `isDrawableEntry` 一致）。 */
function appendEntrySegments(output, entry) {
  if (Array.isArray(entry.corners) && entry.corners.length >= 4) {
    const corners = entry.corners.slice(0, 4)
    for (let index = 0; index < corners.length; index += 1) {
      const a = corners[index]
      const b = corners[(index + 1) % corners.length]
      output.push(a[0], a[1], a[2], b[0], b[1], b[2])
    }
    return
  }
  const from = entry.from
  const to = entry.to
  output.push(from[0], from[1], from[2], to[0], to[1], to[2])
}

/**
 * 把全部描述符归约成 **id → 描述符** 索引（模型重建时建一次）。
 *
 * 旧实现每次选择变化都把构件 + 板 + 面视觉行（约 8 万条）铺进一个新数组，
 * 再由 `selectedFatLineSegments` 全量扫描。7 万块板的模型里，"选了 1 块板"
 * 也要扫 8 万条；索引只建一次，选择变化时按选中 id 直接取。
 *
 * 优先级与旧数组顺序一致：同一 id 以**第一条可画描述符**为准（调用方按
 * 构件 → 板轮廓 → 面视觉行的顺序喂进来）；未激活条目不算可画，与旧扫描
 * "未激活 `continue`、不占 drawn"一致。`order` 记录首次出现的下标，使
 * {@link selectedFatLineSegmentsFromIndex} 的输出顺序仍跟随描述符顺序
 * （去重后与 `selectedFatLineSegments` 逐项一致）。
 *
 * @param {readonly object[]} entries
 * @returns {{byId: Map<number, object>, order: Map<number, number>}}
 */
export function createFatLineIndex(entries) {
  const byId = new Map()
  const order = new Map()
  const list = Array.isArray(entries) ? entries : []
  for (let position = 0; position < list.length; position += 1) {
    const entry = list[position]
    if (!isDrawableEntry(entry)) continue
    const id = idOf(entry.id)
    if (id === null || byId.has(id)) continue
    byId.set(id, entry)
    order.set(id, position)
  }
  return { byId, order }
}

/**
 * 只按选中 id 取描述符并生成发光线端点数组（不再扫描全量描述符）。
 *
 * 输出与 `selectedFatLineSegments(全部条目, selectedIds)` 逐项一致：只含
 * 选中 id、同一 id 只画一次、未激活/畸形/零长跳过、顺序跟随描述符顺序。
 *
 * @param {{byId: Map<number, object>, order: Map<number, number>}|null|undefined} index
 *   {@link createFatLineIndex} 的返回值
 * @param {Iterable<number>|Set<number>|null|undefined} selectedIds
 * @returns {Float32Array}
 */
export function selectedFatLineSegmentsFromIndex(index, selectedIds) {
  const selected = toIdSet(selectedIds)
  if (selected.size === 0) return new Float32Array(0)
  const byId = index !== null && typeof index === 'object' ? index.byId : null
  const order = index !== null && typeof index === 'object' ? index.order : null
  if (!(byId instanceof Map) || !(order instanceof Map)) return new Float32Array(0)
  const hits = []
  for (const id of selected) {
    const entry = byId.get(id)
    if (entry === undefined) continue
    hits.push([order.get(id) ?? 0, entry])
  }
  hits.sort((a, b) => a[0] - b[0])
  const output = []
  for (const [, entry] of hits) appendEntrySegments(output, entry)
  return new Float32Array(output)
}

/**
 * 多段端点数组拼接成一个（实体模式：每块选中网格的边线分段收集）。
 *
 * @param {readonly (Float32Array|number[]|null|undefined)[]} chunks
 * @returns {Float32Array}
 */
export function mergeFatLineSegments(chunks) {
  const list = Array.isArray(chunks) ? chunks : []
  let length = 0
  for (const chunk of list) {
    if (chunk === null || chunk === undefined) continue
    const size = Number.isFinite(chunk.length) ? chunk.length : 0
    // 半段顶点（不是 6 的倍数）宁可整段丢掉：半条线比不画更难看。
    length += size - (size % 6)
  }
  const merged = new Float32Array(length)
  let offset = 0
  for (const chunk of list) {
    if (chunk === null || chunk === undefined) continue
    const size = Number.isFinite(chunk.length) ? chunk.length : 0
    const usable = size - (size % 6)
    for (let index = 0; index < usable; index += 1) {
      const value = chunk[index]
      merged[offset + index] = Number.isFinite(value) ? value : 0
    }
    offset += usable
  }
  return merged
}

/**
 * 选中粗线层的**生命周期**：选择变化时整体重建，旧对象立即 `dispose()`。
 *
 * 默认仍按 {@link FAT_LINE_LAYERS} 建光晕 + 核心两层（历史发光接口保留）；
 * 当前视口只传 `layers: ['core']` 建单层实线，不添加 additive 光晕。
 *
 * 依赖注入三个动作（视口用 three 实现，测试用替身计数）：
 *  - `create(kind, positions)` → `{ object, dispose() } | null`；
 *  - `add(object)` / `remove(object)` 把对象挂到场景/组上。
 *
 * 选中集合为空时**不创建任何对象**（任务要求："无选中时不创建任何胖线
 * 对象"）；切换工作区/卸载面板时调用 `dispose()`，几何与材质由注入方释放。
 *
 * @param {{
 *   create?: (kind:'glow'|'core', positions:Float32Array) => ({object:object, dispose:()=>void}|null),
 *   add?: (object:object) => void,
 *   remove?: (object:object) => void,
 *   layers?: readonly ('glow'|'core')[],
 * }} [options]
 * @returns {{
 *   update: (positions:Float32Array|number[]|null|undefined) => number,
 *   clear: () => void,
 *   dispose: () => void,
 *   size: () => number,
 * }}
 */
export function createFatLineLayer(options = {}) {
  const source = options !== null && typeof options === 'object' ? options : {}
  const create = typeof source.create === 'function' ? source.create : () => null
  const add = typeof source.add === 'function' ? source.add : () => {}
  const remove = typeof source.remove === 'function' ? source.remove : () => {}
  // `layers` 只影响对象创建；不传时沿用历史双层行为（测试/旧调用兼容）。
  const layers = Array.isArray(source.layers) ? source.layers : FAT_LINE_LAYERS
  let entries = []

  const clear = () => {
    const old = entries
    entries = []
    // 先摘场景再释放：对象已经不在渲染列表里，即使 dispose 抛错也不会留半帧。
    for (const entry of old) {
      remove(entry.object)
      entry.dispose()
    }
  }

  const update = (positions) => {
    clear()
    const length = positions !== null && positions !== undefined && Number.isFinite(positions.length)
      ? positions.length
      : 0
    // 至少一段（6 个数）才建对象：空选择不产生 geometry/material。
    if (length < 6) return 0
    for (const kind of layers) {
      const built = create(kind, positions)
      if (built === null || built === undefined) continue
      entries.push(built)
      add(built.object)
    }
    return entries.length
  }

  return { update, clear, dispose: clear, size: () => entries.length }
}
