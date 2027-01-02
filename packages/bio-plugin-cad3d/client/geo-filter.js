/**
 * 选择过滤器（P200）：**纯状态 + 纯函数层**，不 import three、不碰 DOM。
 *
 * 过滤器只回答两件事：
 *  - **类型**：15 类里启用哪些（点/直线/多段线/圆/弧/椭圆/样条/NURBS/修剪曲线/
 *    偏移曲线/注释/矩形面/生成曲面/网格/块）；「注释」是尺寸/文字/引线/标高
 *    四种标注的合并桶——过滤器只需要回答“能不能选标注”，不必在勾选框里拆四个；
 *    「生成曲面」是拉伸/旋转/放样/扫掠/补面五种曲面的合并桶；「块」把定义与
 *    实例放同一个桶（实例在视口可选，定义只在左栏/属性面板可选）；
 *  - **图层**：空 = 全部图层；有值 = 只允许该层对象。
 *
 * 语义上过滤器是**选择闸门**，不是绘制闸门：被排除的对象照常画出来，
 * 只是单击/框选/全选/反选都不会把它们放进选择。这样用户切过滤器时画面
 * 不会闪烁，也符合 Rhino 的 SelectionFilter 心智。
 *
 * 默认值 = 全部类型 + 不按图层过滤（`filterIds` 原样返回），所以引入过滤器
 * 不改变既有选择行为。
 */

import { GEO_ANNOTATION_KINDS } from './geo-annotation.js'
import {
  GEO_CURVE_KINDS,
  GEO_SURFACE_KINDS,
  findLayer,
  findObject,
  isArchDocument,
} from './geo-model.js'
import { curvePrimitive } from './geo-curve-primitive.js'
import { t } from './i18n.js'

/** 「生成曲面」过滤桶覆盖的五种曲面（`planar-surface` 单独一项）。 */
const GENERATED_SURFACE_KINDS = GEO_SURFACE_KINDS.filter((kind) => kind !== 'planar-surface')

/**
 * 过滤器类型表（顺序即对话框里的排列顺序）。
 *
 * `kinds` 是该类型覆盖的文档 `kind` 列表；`filterTypeOf` 反查用同一份数据。
 */
export const GEO_FILTER_TYPES = Object.freeze([
  { key: 'point', get label() { return t('cad3d.command.geo.point.title') }, kinds: Object.freeze(['point']) },
  // R4：v6 文档的曲线 kind 就是几何类型；`primitiveKinds` 继续兼容 v5 遗留的
  // `nurbs-curve + primitive`。整圆在 typed 侧是扫角 2π 的 `arc`，由
  // `filterTypeOfObject` 拆到「圆」桶。
  { key: 'line', get label() { return t('cad3d.panel.line') }, kinds: Object.freeze(['line']), primitiveKinds: Object.freeze(['line']) },
  { key: 'polyline', get label() { return t('cad3d.panel.polyline') }, kinds: Object.freeze(['polyline']), primitiveKinds: Object.freeze(['polyline']) },
  { key: 'circle', get label() { return t('cad3d.panel.circle') }, kinds: Object.freeze([]), primitiveKinds: Object.freeze(['circle']) },
  { key: 'arc', get label() { return t('cad3d.panel.arc') }, kinds: Object.freeze(['arc']), primitiveKinds: Object.freeze(['arc']) },
  { key: 'ellipse', get label() { return t('cad3d.panel.ellipse') }, kinds: Object.freeze(['ellipse']), primitiveKinds: Object.freeze(['ellipse']) },
  { key: 'polycurve', get label() { return t('cad3d.model.polycurve') }, kinds: Object.freeze(['polycurve']) },
  { key: 'spline', get label() { return t('cad3d.panel.spline') }, kinds: Object.freeze([]), primitiveKinds: Object.freeze(['spline']) },
  { key: 'nurbs-curve', get label() { return t('cad3d.model.nurbs-curve') }, kinds: Object.freeze(['nurbs-curve']) },
  { key: 'trimmed-curve', get label() { return t('cad3d.dialog.trim-curve') }, kinds: Object.freeze(['trimmed-curve']) },
  { key: 'offset-curve', get label() { return t('cad3d.dialog.offset-curve') }, kinds: Object.freeze(['offset-curve']) },
  { key: 'annotation', get label() { return t('cad3d.ribbon.tab.annotate') }, kinds: Object.freeze([...GEO_ANNOTATION_KINDS]) },
  { key: 'planar-surface', get label() { return t('cad3d.command.geo.surface.title') }, kinds: Object.freeze(['planar-surface']) },
  { key: 'generated-surface', get label() { return t('cad3d.model.generated-surface') }, kinds: Object.freeze(GENERATED_SURFACE_KINDS) },
  // M1-B2：中性 B-Rep 单独成桶（不是“多重曲面”，几何真值是 geom-core 结构）。
  { key: 'brep', get label() { return t('cad3d.model.neutral-b-rep') }, kinds: Object.freeze(['brep']) },
  { key: 'mesh', get label() { return t('cad3d.ribbon.tab.mesh') }, kinds: Object.freeze(['mesh']) },
  // P241：块定义与实例同属一个过滤桶；定义不可见但可在左栏选中，
  // 是否可选仍由可见/锁定决定。
  { key: 'block', get label() { return t('cad3d.ribbon.group.block') }, kinds: Object.freeze(['block-definition', 'block-instance']) },
])

/** 全部类型 key（默认值 = 这一份）。 */
export const GEO_FILTER_TYPE_KEYS = Object.freeze(GEO_FILTER_TYPES.map((type) => type.key))

/** 类型 key → 中文名；未知 key 返回 key 本身（状态栏不至于显示空串）。 */
export function filterTypeLabel(key) {
  const type = GEO_FILTER_TYPES.find((row) => row.key === key)
  return type === undefined ? String(key) : type.label
}

/**
 * 文档 `kind` → 过滤器类型 key；未知 kind 返回 null（不进入任何类型桶）。
 *
 * 曲线统一后 `nurbs-curve` 只是“曲线”这个文档 kind，具体是线/圆/弧/……由
 * `filterTypeOfObject` 看 primitive 提示决定。
 */
export function filterTypeOf(kind) {
  if (typeof kind !== 'string' || kind === '') return null
  if (kind === 'nurbs-curve') return 'nurbs-curve'
  for (const type of GEO_FILTER_TYPES) {
    if (type.kinds.includes(kind)) return type.key
  }
  return null
}

/** 对象 → 过滤器类型 key：曲线先按中性的 primitive 提示细分。 */
export function filterTypeOfObject(object) {
  if (object === null || typeof object !== 'object') return null
  if (object.kind === 'nurbs-curve') {
    const primitive = curvePrimitive(object)
    if (primitive !== undefined) {
      for (const type of GEO_FILTER_TYPES) {
        if (type.primitiveKinds?.includes(primitive.kind)) return type.key
      }
    }
    return 'nurbs-curve'
  }
  // typed 整圆是 `arc` + 扫角 2π：选择过滤器里仍归「圆」，与旧 UI 心智一致。
  if (object.kind === 'arc') {
    const start = object.startAngle
    const end = object.endAngle
    if (Number.isFinite(start) && Number.isFinite(end)) {
      const sweep = ((end - start) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2)
      if (Math.abs(sweep - Math.PI * 2) <= 1e-9 || sweep === 0) return 'circle'
    }
  }
  return filterTypeOf(object.kind)
}

/** 全部类型（默认过滤器的 types）。 */
export function defaultFilterTypes() {
  return [...GEO_FILTER_TYPE_KEYS]
}

/**
 * 规范化类型列表：只保留已知 key、去重、按标准顺序排列。
 *
 * 不是数组时按「全部类型」处理（缺字段 = 默认全选）；空数组保持空——
 * 用户把 12 个勾全取消时，语义是“什么都不能选”，不能偷偷回落成全选，
 * 否则界面显示 0 类、实际全是可选，是最坏的一种不一致。
 */
export function normalizeFilterTypes(value) {
  if (!Array.isArray(value)) return defaultFilterTypes()
  const wanted = new Set()
  for (const key of value) {
    if (typeof key === 'string' && GEO_FILTER_TYPE_KEYS.includes(key)) wanted.add(key)
  }
  return GEO_FILTER_TYPE_KEYS.filter((key) => wanted.has(key))
}

/**
 * 规范化整份过滤器：`{types, layerId}`。
 *
 * `layerId` 只接受非空字符串；`null`/空串/非字符串都表示“全部图层”。
 */
export function normalizeSelectionFilters(value) {
  const input = value !== null && typeof value === 'object' ? value : {}
  const layerId =
    typeof input.layerId === 'string' && input.layerId !== '' ? input.layerId : null
  return { types: normalizeFilterTypes(input.types), layerId }
}

/** 是否等于默认过滤器（全部类型 + 全部图层）；状态栏据此决定语气。 */
export function isFilterDefault(filters) {
  const normalized = normalizeSelectionFilters(filters)
  return (
    normalized.types.length === GEO_FILTER_TYPE_KEYS.length && normalized.layerId === null
  )
}

/** 单个对象是否通过过滤器（只看类型与图层，不看可见/锁定——那是选择层的事）。 */
export function objectMatchesFilter(object, filters) {
  if (object === null || typeof object !== 'object') return false
  const normalized = normalizeSelectionFilters(filters)
  const type = filterTypeOfObject(object)
  if (type === null) return false
  if (!normalized.types.includes(type)) return false
  if (normalized.layerId !== null && object.layerId !== normalized.layerId) return false
  return true
}

/**
 * 过滤器闸门（纯函数，验收/单测直接断言）：按入参顺序保留通过的对象 id。
 *
 * - 不存在于文档的 id 丢弃（调用方可能给的是旧选择/旧脚本）；
 * - 重复 id 只保留第一次；
 * - 默认过滤器（空值/全类型 + 无图层）原样放行，行为与引入过滤器前一致。
 *
 * @param {object} document
 * @param {readonly string[]} ids
 * @param {{types?:string[], layerId?:string|null}|null} [filters]
 * @returns {string[]}
 */
export function filterIds(document, ids, filters) {
  if (!isArchDocument(document) || !Array.isArray(ids)) return []
  const normalized = normalizeSelectionFilters(filters)
  const result = []
  const seen = new Set()
  for (const id of ids) {
    if (typeof id !== 'string' || id === '' || seen.has(id)) continue
    const object = findObject(document, id)
    if (object === undefined) continue
    if (!objectMatchesFilter(object, normalized)) continue
    seen.add(id)
    result.push(id)
  }
  return result
}

/** 图层过滤器显示名：全部 → 「全部」；具体层 → 层名（层已删时退回 id）。 */
export function filterLayerLabel(document, filters) {
  const normalized = normalizeSelectionFilters(filters)
  if (normalized.layerId === null) return t('cad3d.dialog.all')
  const layer = findLayer(document, normalized.layerId)
  return typeof layer?.name === 'string' && layer.name !== '' ? layer.name : normalized.layerId
}

/**
 * 状态栏文案：「过滤器：类型 3/12 · 图层 全部」。
 *
 * 全选时类型写「全部」而不是「12/12」：默认状态一眼可读，也能让“有没有
 * 过滤器”在不看标题时就看出来。
 */
export function formatFilterState(document, filters) {
  const normalized = normalizeSelectionFilters(filters)
  const total = GEO_FILTER_TYPE_KEYS.length
  const typeText =
    normalized.types.length === total ? t('cad3d.dialog.all') : `${normalized.types.length}/${total}`
  return t('cad3d.model.filter-types-p0-layer-p1', { p0: typeText, p1: filterLayerLabel(document, normalized) })
}

/** 状态栏 title：逐项列出启用的类型与图层（悬停可读全文）。 */
export function formatFilterDetail(document, filters) {
  const normalized = normalizeSelectionFilters(filters)
  const enabled =
    normalized.types.length === GEO_FILTER_TYPE_KEYS.length
      ? t('cad3d.model.all-p0-types', { p0: GEO_FILTER_TYPE_KEYS.length })
      : normalized.types.map((key) => filterTypeLabel(key)).join('、')
  return t('cad3d.model.selection-filter-types-p0-layer-p1', { p0: enabled, p1: filterLayerLabel(document, normalized) })
}

/**
 * 选择过滤器状态（客户端偏好，不进 `/api/geo`）。
 *
 * 只负责“当前过滤条件是什么 + 变化通知”；选择闸门由 `filterIds` 在命令层
 * 执行（全选/反选/框选/单击共用同一条闸门），避免状态对象里再藏一份选择逻辑。
 *
 * @param {{types?:string[], layerId?:string|null}} [options]
 */
export function createSelectionFilters(options = {}) {
  let state = normalizeSelectionFilters(options)
  const listeners = new Set()

  function snapshot() {
    return { types: [...state.types], layerId: state.layerId }
  }

  function emit() {
    const value = snapshot()
    for (const listener of listeners) {
      try {
        listener(value)
      } catch (error) {
        // 一个订阅者（状态栏/面板）出错不能拖垮过滤器本身。
        console.warn('[bio-plugin-cad3d] 选择过滤器订阅者失败', error)
      }
    }
  }

  function same(next) {
    return (
      next.layerId === state.layerId &&
      next.types.length === state.types.length &&
      next.types.every((key, index) => key === state.types[index])
    )
  }

  /** 整体替换；值不变不通知（避免面板/状态栏无意义重绘）。 */
  function set(next) {
    const normalized = normalizeSelectionFilters(next)
    if (!same(normalized)) {
      state = normalized
      emit()
    }
    return snapshot()
  }

  function setTypes(types) {
    return set({ types, layerId: state.layerId })
  }

  function setLayer(layerId) {
    return set({ types: state.types, layerId })
  }

  /** 单个类型勾选/取消（对话框之外的快捷入口，如命令行选项）。 */
  function toggleType(key) {
    if (!GEO_FILTER_TYPE_KEYS.includes(key)) return snapshot()
    const next = state.types.includes(key)
      ? state.types.filter((item) => item !== key)
      : [...state.types, key]
    return setTypes(next)
  }

  /** 恢复默认：全部类型 + 全部图层。 */
  function reset() {
    return set({ types: defaultFilterTypes(), layerId: null })
  }

  function subscribe(listener) {
    if (typeof listener !== 'function') return () => {}
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }

  return {
    get: snapshot,
    set,
    setTypes,
    setLayer,
    toggleType,
    reset,
    subscribe,
    /** 便捷文案（状态栏/面板/调试钩子各取所需）。 */
    text: (document) => formatFilterState(document, state),
    detail: (document) => formatFilterDetail(document, state),
  }
}

/** 曲线族 kind 是否全部有过滤器类型（维护自检用；类型表漏项时测试会发现）。 */
export function unfilteredCurveKinds() {
  return GEO_CURVE_KINDS.filter((kind) => filterTypeOf(kind) === null)
}
