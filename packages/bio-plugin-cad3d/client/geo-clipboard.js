/**
 * 应用内剪贴板（P210）：**闭包收集 + 跨文档重映射 + 本机存储**。
 *
 * 与 `cad3d.edit.copy`（偏移复制，直接建副本）的分工：
 *  - 复制：把选中对象**及其依赖**冻结成一份自包含快照，不改文档；
 *  - 粘贴：把快照重新映射成目标文档的新 id/图层，一次批量创建。
 *
 * 为什么必须做依赖闭包：文档里的线/圆/曲面引用的是 `pt-*` 点对象，
 * trimmed/offset 还引用 `cv-*` 来源曲线。只复制选中对象，粘贴时引用会指向
 * 目标文档里并不存在的 id（跨文档必坏、同文档也常常是被删掉的点）。因此
 * 这里把“选中对象 → 引用点 → 来源链”整棵依赖树一起收进快照；快照在目标
 * 文档里能独立存在，粘贴后引用全部指向新对象。
 *
 * 为什么本地先预测新 id：create 契约不接受客户端 id（服务端按计数器分配），
 * 但“新线引用新点”必须在一个请求里表达。store 的编号是确定性的
 * （前缀 + 计数器 + 1，同类依次递增），所以本地按同一规则推进计数器即可；
 * 调用方必须核对响应 id，不一致就整批 undo（见 `index.js`）。
 *
 * 边界：本文件不 import three、不碰 DOM；storage 由调用方注入（浏览器里是
 * `localStorage`，单测里是内存 Map），所有函数对畸形输入返回
 * `{ok:false, message}` 而不是抛异常——剪贴板是最容易被手改/跨版本污染的一份
 * 数据，坏数据只能变成一条可读提示，不能把编辑器打崩。
 */

import { findObject, isArchDocument } from './geo-model.js'
import { cloneCurvePrimitive } from './geo-curve-primitive.js'
import { predictCreatedIdsFromCounters } from './geo-transform.js'

/** localStorage key；版本号进 key，未来结构不兼容时换前缀，不混读旧数据。 */
export const CLIPBOARD_STORAGE_KEY = 'bio.cad3d.clipboard.v1'

/** 快照格式版本（与 `ClipboardPayload.version` 一致）。 */
export const CLIPBOARD_VERSION = 1

/** JSON 字符上限 4 MB：超过时复制直接拒绝，避免把主线程卡在 stringify 上。 */
export const CLIPBOARD_MAX_CHARS = 4 * 1024 * 1024

/** 来源链/引用链递归深度上限：合法文档无环，这里只兜底手改坏的快照。 */
const MAX_CHAIN_DEPTH = 32

/**
 * 可进入剪贴板的 kind（与 bio-geo `GeoObjectDef` 的联合一一对应）。
 *
 * 单独列一份而不是 import 服务端清单：客户端要能在坏快照里识别“未知 kind”
 * 并拒绝，而不是把一个前端不认识的类型发给服务端换 400。
 */
const CLIPBOARD_KINDS = Object.freeze([
  'point',
  'line',
  'arc',
  'ellipse',
  'polyline',
  'polycurve',
  'nurbs-curve',
  'trimmed-curve',
  'offset-curve',
  'planar-surface',
  'extrude-surface',
  'revolve-surface',
  'loft-surface',
  'sweep-surface',
  'patch-surface',
  'trimmed-surface',
  'joined-surface',
  'offset-surface',
  'shell-surface',
  'mesh',
])

const KIND_SET = new Set(CLIPBOARD_KINDS)

/** 粘贴顺序分组：点 → 曲线/曲面 → 网格（与服务端计数器独立推进的事实一致）。 */
const GROUP_RANK = Object.freeze({
  point: 0,
  mesh: 2,
})

function rankOf(kind) {
  return GROUP_RANK[kind] ?? 1
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function fail(message, code = 'clipboard-invalid') {
  return { ok: false, code, message }
}

/**
 * 对象自身的引用：点 id 与 trimmed/offset 的来源对象 id。
 *
 * 只覆盖声明式引用——向量（圆法向、拉伸向量、旋转轴）与网格字节不是引用，
 * 粘贴时原样保留。未知 kind 返回 null，调用方据此拒绝。
 *
 * @returns {{points:string[], sources:string[]}|null}
 */
function dependencyIdsOf(object) {
  if (!isRecord(object) || !KIND_SET.has(object.kind)) return null
  const points = []
  const sources = []
  switch (object.kind) {
    case 'point':
    case 'mesh':
    case 'line':
    case 'arc':
    case 'ellipse':
    case 'polyline':
    case 'polycurve':
    case 'nurbs-curve':
      // R4：类型化曲线的几何是自带坐标（含 polycurve 段），不引用 point 对象。
      break
    case 'trimmed-curve':
    case 'offset-curve':
      sources.push(object.source)
      break
    case 'planar-surface':
      if (Array.isArray(object.boundaries)) {
        sources.push(...object.boundaries)
      } else {
        points.push(object.origin, object.u, object.v)
      }
      break
    case 'extrude-surface':
    case 'revolve-surface':
      if (typeof object.profile === 'string') sources.push(object.profile)
      else points.push(...(Array.isArray(object.profile) ? object.profile : []))
      break
    case 'loft-surface':
      if (Array.isArray(object.sections) && object.sections.every((id) => typeof id === 'string')) {
        sources.push(...object.sections)
      } else {
        points.push(...(Array.isArray(object.sections) ? object.sections.flat() : []))
      }
      break
    case 'sweep-surface':
      if (typeof object.rail === 'string' || typeof object.profile === 'string') {
        sources.push(object.rail, object.profile)
      } else {
        points.push(
          ...(Array.isArray(object.profile) ? object.profile : []),
          ...(Array.isArray(object.path) ? object.path : []),
        )
      }
      break
    case 'patch-surface':
      if (Array.isArray(object.boundaries) && object.boundaries.every((id) => typeof id === 'string')) {
        sources.push(...object.boundaries)
      } else {
        points.push(...(Array.isArray(object.boundaries) ? object.boundaries.flat() : []))
      }
      break
    case 'trimmed-surface':
      sources.push(object.source, ...(Array.isArray(object.cutters) ? object.cutters : []))
      break
    case 'joined-surface':
      sources.push(...(Array.isArray(object.sources) ? object.sources : []))
      break
    case 'offset-surface':
    case 'shell-surface':
      sources.push(object.source)
      break
    default:
      return null
  }
  return {
    points: points.filter((id) => typeof id === 'string' && id !== ''),
    sources: sources.filter((id) => typeof id === 'string' && id !== ''),
  }
}

/**
 * 汇总两份文档都关心的依赖：选中对象的点引用/来源链。
 *
 * 闭包收集（`collectClipboard`）与粘贴重映射（`remapClipboard`）共用这一份
 * 依赖表；两处各写一套 kind 分支迟早会漂移，出现“复制带了、粘贴没映射”的
 * 悬空引用。
 */
function orderedForClipboard(objects) {
  // Array.prototype.sort 在现代引擎里稳定：同组内保持闭包发现顺序。
  return [...objects].sort((a, b) => rankOf(a.kind) - rankOf(b.kind))
}

/**
 * 收集选中对象的自包含剪贴板快照。
 *
 * @param {object} document 源文档（`ArchDocument` v1/v2）
 * @param {string[]} selectedIds 选中对象 id（命令层来自会话的 `selectedIds`）
 * @returns {{ok:true, payload:{version:1,createdAt:number,rootIds:string[],objects:object[]}, warnings:string[]}
 *   | {ok:false, code:string, message:string}}
 */
export function collectClipboard(document, selectedIds) {
  if (!isArchDocument(document)) return fail('几何文档尚未加载。', 'geo-not-loaded')
  if (!Array.isArray(selectedIds) || selectedIds.length === 0) {
    return fail('先选择要复制或剪切的几何对象。', 'clipboard-empty-selection')
  }

  const rootIds = []
  const seenRoots = new Set()
  for (const id of selectedIds) {
    if (typeof id !== 'string' || id === '' || seenRoots.has(id)) continue
    const object = findObject(document, id)
    if (object === undefined) return fail(`对象 ${id} 已不存在，请重新选择。`)
    seenRoots.add(id)
    rootIds.push(id)
  }
  if (rootIds.length === 0) {
    return fail('先选择要复制或剪切的几何对象。', 'clipboard-empty-selection')
  }

  const ordered = []
  const visited = new Set()
  const visiting = new Set()

  /** 依赖在前、对象在后；返回错误信息（字符串）或 null。 */
  function visit(object, depth) {
    if (visited.has(object.id)) return null
    if (depth > MAX_CHAIN_DEPTH) {
      return `对象 ${object.id} 的引用链过深（超过 ${MAX_CHAIN_DEPTH} 层），无法复制。`
    }
    if (visiting.has(object.id)) {
      return `对象 ${object.id} 的引用链存在环，无法复制。`
    }
    const deps = dependencyIdsOf(object)
    if (deps === null) return `对象 ${object.id} 的类型 ${String(object.kind)} 无法复制。`
    visiting.add(object.id)
    for (const ref of deps.points) {
      const point = findObject(document, ref)
      if (point === undefined || point.kind !== 'point') {
        visiting.delete(object.id)
        return `对象 ${object.id} 引用的点 ${ref} 不存在，无法复制。`
      }
      const error = visit(point, depth + 1)
      if (error !== null) {
        visiting.delete(object.id)
        return error
      }
    }
    for (const ref of deps.sources) {
      const source = findObject(document, ref)
      if (source === undefined) {
        visiting.delete(object.id)
        return `对象 ${object.id} 的来源曲线 ${ref} 不存在，无法复制。`
      }
      const error = visit(source, depth + 1)
      if (error !== null) {
        visiting.delete(object.id)
        return error
      }
    }
    visiting.delete(object.id)
    visited.add(object.id)
    ordered.push(object)
    return null
  }

  for (const id of rootIds) {
    const object = findObject(document, id)
    // 上面已确认存在；这里只把类型收窄回对象定义。
    if (object === undefined) return fail(`对象 ${id} 已不存在，请重新选择。`)
    const error = visit(object, 0)
    if (error !== null) return fail(error)
  }

  return {
    ok: true,
    payload: {
      version: CLIPBOARD_VERSION,
      createdAt: Date.now(),
      rootIds,
      objects: orderedForClipboard(ordered),
    },
    warnings: [],
  }
}

/**
 * 快照的 JSON 字符数；无法序列化时返回 `Infinity`（写入端按超限处理）。
 *
 * 按**字符**而不是字节计：上限的用途是防止主线程被超大 stringify/JSON.parse
 * 卡住，浏览器里这两步的成本跟字符数同阶；UTF-8 字节数留给 HTTP 层去管。
 */
export function clipboardPayloadSize(payload) {
  try {
    const text = JSON.stringify(payload)
    return typeof text === 'string' ? text.length : Number.POSITIVE_INFINITY
  } catch {
    return Number.POSITIVE_INFINITY
  }
}

/**
 * 快照结构校验：版本、时间戳、根 id、对象 id/kind 与去重。
 *
 * 只校验“能不能安全地继续处理”，几何字段的合法性仍由服务端 createBatch
 * 最终把关——客户端不复制服务端的字段白名单。
 */
export function isClipboardPayload(value) {
  if (!isRecord(value)) return false
  if (value.version !== CLIPBOARD_VERSION) return false
  if (!Number.isFinite(value.createdAt)) return false
  if (!Array.isArray(value.rootIds) || value.rootIds.length === 0) return false
  if (value.rootIds.some((id) => typeof id !== 'string' || id === '')) return false
  if (!Array.isArray(value.objects) || value.objects.length === 0) return false
  const ids = new Set()
  for (const object of value.objects) {
    if (!isRecord(object)) return false
    if (typeof object.id !== 'string' || object.id === '') return false
    if (typeof object.kind !== 'string' || !KIND_SET.has(object.kind)) return false
    if (ids.has(object.id)) return false
    ids.add(object.id)
  }
  return true
}

function cloneVector(value) {
  return Array.isArray(value) ? [...value] : value
}

/** 样式整体保留（颜色/名称/可见锁定）——粘贴要看起来和复制前一样。 */
function cloneStyle(style) {
  return isRecord(style) ? { ...style } : undefined
}

/**
 * 单个快照对象 → 目标文档的新定义：id/layerId 换新，引用按 idMap 重写。
 *
 * 调用前已保证依赖齐全（`remapClipboard` 的存活集合），因此 `idMap.get` 一定
 * 命中；仍按可选值处理，避免手改快照把 undefined 写进文档。
 */
/** polycurve 段：逐段深拷贝坐标（段内不再有 id 引用，除非旧点 id）。 */
function remapCurveShapeOf(shape, mapPointValue) {
  const mapped = (values) => (Array.isArray(values) ? values.map(mapPointValue) : [])
  switch (shape?.kind) {
    case 'line':
      return { kind: 'line', start: mapPointValue(shape.start), end: mapPointValue(shape.end) }
    case 'arc':
      return {
        kind: 'arc',
        center: mapPointValue(shape.center),
        normal: [...shape.normal],
        radius: shape.radius,
        ...(Array.isArray(shape.xAxis) ? { xAxis: [...shape.xAxis] } : {}),
        startAngle: shape.startAngle,
        endAngle: shape.endAngle,
      }
    case 'ellipse':
      return {
        kind: 'ellipse',
        center: mapPointValue(shape.center),
        normal: [...shape.normal],
        xAxis: [...shape.xAxis],
        majorRadius: shape.majorRadius,
        minorRadius: shape.minorRadius,
        startAngle: shape.startAngle,
        endAngle: shape.endAngle,
      }
    case 'polyline':
      return {
        kind: 'polyline',
        vertices: mapped(shape.vertices),
        closed: shape.closed === true,
      }
    case 'nurbs-curve': {
      const definition = {
        kind: 'nurbs-curve',
        degree: shape.degree,
        controlPoints: mapped(shape.controlPoints),
        knots: [...shape.knots],
        multiplicities: [...shape.multiplicities],
        periodic: shape.periodic === true,
      }
      if (Array.isArray(shape.weights)) definition.weights = [...shape.weights]
      return definition
    }
    default:
      return null
  }
}

function remapObjectOf(object, newId, idMap, layerIds, fallbackLayerId) {
  const mapRef = (ref) => idMap.get(ref)
  // v3 曲线字段是坐标（数组）：原样深拷贝；旧点 id 才按 idMap 重写。
  const mapPointValue = (value) => (Array.isArray(value) ? [...value] : mapRef(value))
  const mapPointValues = (values) =>
    (Array.isArray(values) ? values : []).map((value) => mapPointValue(value))
  const layerId =
    typeof object.layerId === 'string' && layerIds.has(object.layerId)
      ? object.layerId
      : fallbackLayerId
  const base = { kind: object.kind, id: newId, layerId }
  const style = cloneStyle(object.style)
  const withStyle = (definition) => (style === undefined ? definition : { ...definition, style })
  switch (object.kind) {
    case 'point':
      return withStyle({ ...base, point: cloneVector(object.point) })
    case 'line':
      return withStyle({
        ...base,
        start: cloneVector(object.start),
        end: cloneVector(object.end),
      })
    case 'arc': {
      const definition = {
        ...base,
        center: cloneVector(object.center),
        normal: cloneVector(object.normal),
        radius: object.radius,
        startAngle: object.startAngle,
        endAngle: object.endAngle,
      }
      if (Array.isArray(object.xAxis)) definition.xAxis = cloneVector(object.xAxis)
      return withStyle(definition)
    }
    case 'ellipse':
      return withStyle({
        ...base,
        center: cloneVector(object.center),
        normal: cloneVector(object.normal),
        xAxis: cloneVector(object.xAxis),
        majorRadius: object.majorRadius,
        minorRadius: object.minorRadius,
        startAngle: object.startAngle,
        endAngle: object.endAngle,
      })
    case 'polyline':
      return withStyle({
        ...base,
        vertices: mapPointValues(object.vertices),
        closed: object.closed === true,
      })
    case 'polycurve': {
      const definition = {
        ...base,
        segments: (Array.isArray(object.segments) ? object.segments : []).map((segment) =>
          remapCurveShapeOf(segment, mapPointValue),
        ),
        continuity: object.continuity === 'g1' ? 'g1' : 'g0',
        closed: object.closed === true,
      }
      if (Array.isArray(object.segmentDomains)) {
        definition.segmentDomains = object.segmentDomains.map((entry) => [entry[0], entry[1]])
      }
      return withStyle(definition)
    }
    case 'nurbs-curve': {
      const definition = {
        ...base,
        degree: object.degree,
        controlPoints: mapPointValues(object.controlPoints),
        knots: cloneVector(object.knots),
        multiplicities: cloneVector(object.multiplicities),
        periodic: object.periodic === true,
      }
      if (Array.isArray(object.weights)) definition.weights = [...object.weights]
      const primitive = cloneCurvePrimitive(object.primitive)
      if (primitive !== undefined) definition.primitive = primitive
      return withStyle(definition)
    }
    case 'trimmed-curve':
      return withStyle({
        ...base,
        source: mapRef(object.source),
        start: object.start,
        end: object.end,
      })
    case 'offset-curve':
      return withStyle({ ...base, source: mapRef(object.source), distance: object.distance })
    case 'planar-surface':
      if (Array.isArray(object.boundaries)) {
        return withStyle({ ...base, boundaries: object.boundaries.map(mapRef) })
      }
      return withStyle({ ...base, origin: mapRef(object.origin), u: mapRef(object.u), v: mapRef(object.v) })
    case 'extrude-surface': {
      const profile =
        typeof object.profile === 'string'
          ? mapRef(object.profile)
          : (Array.isArray(object.profile) ? object.profile : []).map(mapRef)
      const definition = { ...base, profile, vector: cloneVector(object.vector) }
      if (isRecord(object.options)) definition.options = { ...object.options }
      return withStyle(definition)
    }
    case 'revolve-surface': {
      const profile =
        typeof object.profile === 'string'
          ? mapRef(object.profile)
          : (Array.isArray(object.profile) ? object.profile : []).map(mapRef)
      const definition = {
        ...base,
        profile,
        axisOrigin: cloneVector(object.axisOrigin),
        axisDirection: cloneVector(object.axisDirection),
        angle: object.angle,
      }
      if (isRecord(object.options)) definition.options = { ...object.options }
      return withStyle(definition)
    }
    case 'loft-surface': {
      const sections =
        Array.isArray(object.sections) && object.sections.every((id) => typeof id === 'string')
          ? object.sections.map(mapRef)
          : (Array.isArray(object.sections) ? object.sections : []).map((section) =>
              (Array.isArray(section) ? section : []).map(mapRef),
            )
      const definition = { ...base, sections }
      if (isRecord(object.options)) definition.options = { ...object.options }
      return withStyle(definition)
    }
    case 'sweep-surface': {
      if (typeof object.rail === 'string' || typeof object.profile === 'string') {
        const definition = {
          ...base,
          rail: mapRef(object.rail),
          profile: mapRef(object.profile),
        }
        if (isRecord(object.options)) definition.options = { ...object.options }
        return withStyle(definition)
      }
      return withStyle({
        ...base,
        profile: (Array.isArray(object.profile) ? object.profile : []).map(mapRef),
        path: (Array.isArray(object.path) ? object.path : []).map(mapRef),
      })
    }
    case 'patch-surface': {
      if (Array.isArray(object.boundaries) && object.boundaries.every((id) => typeof id === 'string')) {
        const definition = { ...base, boundaries: object.boundaries.map(mapRef) }
        if (isRecord(object.options)) definition.options = { ...object.options }
        return withStyle(definition)
      }
      return withStyle({
        ...base,
        boundaries: (Array.isArray(object.boundaries) ? object.boundaries : []).map((boundary) =>
          (Array.isArray(boundary) ? boundary : []).map(mapRef),
        ),
      })
    }
    case 'trimmed-surface':
      return withStyle({
        ...base,
        source: mapRef(object.source),
        cutters: (Array.isArray(object.cutters) ? object.cutters : []).map(mapRef),
        keep: object.keep,
      })
    case 'joined-surface':
      return withStyle({
        ...base,
        sources: (Array.isArray(object.sources) ? object.sources : []).map(mapRef),
      })
    case 'offset-surface': {
      const definition = { ...base, source: mapRef(object.source), distance: object.distance }
      if (isRecord(object.options)) definition.options = { ...object.options }
      return withStyle(definition)
    }
    case 'shell-surface': {
      const definition = { ...base, source: mapRef(object.source), thickness: object.thickness }
      if (isRecord(object.options)) definition.options = { ...object.options }
      return withStyle(definition)
    }
    case 'mesh': {
      const definition = {
        ...base,
        positionsBase64: object.positionsBase64,
        indicesBase64: object.indicesBase64,
        triangleCount: object.triangleCount,
        vertexCount: object.vertexCount,
      }
      if (typeof object.normalsBase64 === 'string') {
        definition.normalsBase64 = object.normalsBase64
      }
      return withStyle(definition)
    }
    default:
      return null
  }
}

/**
 * 把快照重映射到目标文档：新 id、按依赖顺序重写引用、图层保留/回退。
 *
 * 图层规则：源层 id 在目标文档里存在 → 保留；否则落到当前图层（v1 无图层
 * 文档落在 `currentLayerId`）。跨文档时两层 id 空间通常不同，这一步是唯一
 * 能把副本送回“它原来那一层”的机会。
 *
 * source 不在快照内的 trimmed/offset 无法粘贴（会引用不存在对象）：跳过该
 * 对象并给 warning；依赖它的对象在下一轮也变成不可用，直到稳定。根部对象
 * 被跳过时同样记 warning，绝不静默丢对象。
 *
 * @param {object} payload `ClipboardPayload`
 * @param {object} counters 目标文档计数器 `{point, curve, surface, mesh}`
 * @param {object[]} layers 目标文档图层定义
 * @param {string} currentLayerId 目标文档当前图层
 * @returns {{ok:true, objects:object[], rootIds:string[], warnings:string[]}
 *   | {ok:false, code:string, message:string, warnings:string[]}}
 */
export function remapClipboard(payload, counters, layers, currentLayerId) {
  const warnings = []
  if (!isClipboardPayload(payload)) {
    return {
      ok: false,
      code: 'clipboard-invalid',
      message: '剪贴板数据已损坏（结构无法识别），无法粘贴；请重新复制。',
      warnings,
    }
  }

  const byId = new Map()
  for (const object of payload.objects) {
    // isClipboardPayload 已排除重复 id；这里写防御式分支方便将来放宽校验。
    if (byId.has(object.id)) {
      return {
        ok: false,
        code: 'clipboard-invalid',
        message: `剪贴板数据已损坏（对象 ${object.id} 重复），无法粘贴。`,
        warnings,
      }
    }
    byId.set(object.id, object)
  }

  const layerIds = new Set()
  let firstLayerId = ''
  if (Array.isArray(layers)) {
    for (const layer of layers) {
      if (!isRecord(layer) || typeof layer.id !== 'string' || layer.id === '') continue
      if (firstLayerId === '') firstLayerId = layer.id
      layerIds.add(layer.id)
    }
  }
  const current =
    typeof currentLayerId === 'string' && currentLayerId !== '' ? currentLayerId : ''
  const fallbackLayerId = current !== '' ? current : firstLayerId

  // 存活集合：依赖（点/来源）必须在快照里；被跳过的对象连带它的下游。
  const alive = new Set(byId.keys())
  let changed = true
  while (changed) {
    changed = false
    for (const [id, object] of byId) {
      if (!alive.has(id)) continue
      const deps = dependencyIdsOf(object)
      if (deps === null) {
        alive.delete(id)
        warnings.push(`对象 ${id} 的类型 ${String(object.kind)} 无法粘贴，已跳过。`)
        changed = true
        continue
      }
      const missingPoint = deps.points.find((ref) => {
        const dependency = byId.get(ref)
        return (
          dependency === undefined || dependency.kind !== 'point' || !alive.has(ref)
        )
      })
      if (missingPoint !== undefined) {
        alive.delete(id)
        warnings.push(`对象 ${id} 引用的点 ${missingPoint} 不在剪贴板内，已跳过。`)
        changed = true
        continue
      }
      const missingSource = deps.sources.find((ref) => !alive.has(ref))
      if (missingSource !== undefined) {
        alive.delete(id)
        warnings.push(`对象 ${id} 的来源曲线 ${missingSource} 不在剪贴板内，已跳过。`)
        changed = true
      }
    }
  }

  const ordered = orderedForClipboard(payload.objects.filter((object) => alive.has(object.id)))
  if (ordered.length === 0) {
    return {
      ok: false,
      code: 'clipboard-empty',
      message: '剪贴板里没有可粘贴的对象。',
      warnings,
    }
  }

  const predicted = predictCreatedIdsFromCounters(
    counters,
    ordered.map((object) => object.kind),
  )
  if (predicted.length !== ordered.length) {
    return {
      ok: false,
      code: 'clipboard-invalid',
      message: '剪贴板里的对象类型无法预测新 id（计数器或类型不可用），无法粘贴。',
      warnings,
    }
  }

  const idMap = new Map()
  for (let index = 0; index < ordered.length; index += 1) {
    idMap.set(ordered[index].id, predicted[index])
  }

  const objects = []
  for (let index = 0; index < ordered.length; index += 1) {
    const remapped = remapObjectOf(
      ordered[index],
      predicted[index],
      idMap,
      layerIds,
      fallbackLayerId,
    )
    if (remapped === null) {
      return {
        ok: false,
        code: 'clipboard-invalid',
        message: `剪贴板对象 ${ordered[index].id} 无法重映射，无法粘贴。`,
        warnings,
      }
    }
    objects.push(remapped)
  }

  const rootIds = []
  for (const rootId of payload.rootIds) {
    if (!alive.has(rootId)) {
      warnings.push(`根对象 ${rootId} 已被跳过，粘贴结果里没有它。`)
      continue
    }
    const mapped = idMap.get(rootId)
    if (typeof mapped === 'string') rootIds.push(mapped)
  }
  if (rootIds.length === 0) {
    return {
      ok: false,
      code: 'clipboard-empty',
      message: '剪贴板里的根对象都不可用，无法粘贴。',
      warnings,
    }
  }

  return { ok: true, objects, rootIds, warnings }
}

/** 网格创建规格里不接受的字段：计数由服务端从字节解码得出（见 parseCreateBody）。 */
const CREATE_SPEC_IGNORED_FIELDS = Object.freeze(['id', 'layerId'])
const MESH_IGNORED_FIELDS = Object.freeze(['triangleCount', 'vertexCount'])

/**
 * 重映射后的对象定义 → `POST /api/geo/objects/batch` 的创建规格。
 *
 * 服务端契约：新对象一律进当前图层，`create` 不接受 `id`/`layerId`；网格也不
 * 接受客户端提供的 `triangleCount`/`vertexCount`（读的是解码后的字节长度）。
 * 这里只做字段裁剪，几何字段原样透传，字段合法性交给服务端。
 *
 * @param {object[]} objects
 * @returns {object[]}
 */
export function clipboardCreateSpecs(objects) {
  if (!Array.isArray(objects)) return []
  const specs = []
  for (const object of objects) {
    if (!isRecord(object) || typeof object.kind !== 'string' || object.kind === '') continue
    const ignored = new Set(CREATE_SPEC_IGNORED_FIELDS)
    if (object.kind === 'mesh') {
      for (const field of MESH_IGNORED_FIELDS) ignored.add(field)
    }
    const spec = {}
    for (const [key, value] of Object.entries(object)) {
      if (ignored.has(key)) continue
      spec[key] = value
    }
    specs.push(spec)
  }
  return specs
}

/* ───────────────────────────── 本机存储 ───────────────────────────── */

/**
 * 读一个 storage 形状的对象；缺失/被禁用的 localStorage 返回 null。
 *
 * 与 `geo-cplane-store.js` 同一套探测：隐私模式/策略禁用时访问
 * `globalThis.localStorage` 本身就会抛 SecurityError，不能直接 trust。
 */
function isStorageLike(storage) {
  return (
    storage !== null &&
    typeof storage === 'object' &&
    typeof storage.getItem === 'function' &&
    typeof storage.setItem === 'function'
  )
}

/**
 * 解析可用的 storage：显式注入优先，否则退回 `globalThis.localStorage`。
 *
 * @param {unknown} [candidate]
 * @returns {Storage|null}
 */
export function resolveClipboardStorage(candidate) {
  if (isStorageLike(candidate)) return candidate
  try {
    const fallback = globalThis.localStorage
    return isStorageLike(fallback) ? fallback : null
  } catch {
    return null
  }
}

function errorText(error) {
  return error instanceof Error ? error.message : String(error)
}

const NO_STORAGE_MESSAGE =
  '当前环境无法访问浏览器存储（localStorage），应用内剪贴板不可用。'

const CORRUPT_MESSAGE =
  '剪贴板数据已损坏（结构无法识别），已忽略；请重新复制。'

function formatSize(chars) {
  if (!Number.isFinite(chars)) return '未知大小'
  if (chars < 1024) return `${chars} 字符`
  if (chars < 1024 * 1024) return `${(chars / 1024).toFixed(1)} KB`
  return `${(chars / (1024 * 1024)).toFixed(2)} MB`
}

/**
 * 剪贴板存储：`{available, read, write, clear}`。
 *
 * read 的语义：
 *  - 存储为空 → `{ok:true, payload:null}`（不是错误，命令提示“剪贴板为空”）；
 *  - JSON 损坏/结构不认识 → `{ok:false, code:'clipboard-corrupt'}`，绝不抛；
 *  - 存储不可用（无 localStorage）→ `{ok:false, code:'clipboard-unavailable'}`。
 *
 * @param {unknown} [injectedStorage] 单测注入；缺省用 `globalThis.localStorage`
 */
export function createClipboardStore(injectedStorage) {
  const storage = isStorageLike(injectedStorage)
    ? injectedStorage
    : resolveClipboardStorage()

  return {
    key: CLIPBOARD_STORAGE_KEY,
    maxChars: CLIPBOARD_MAX_CHARS,
    available: storage !== null,

    read() {
      if (storage === null) {
        return { ok: false, code: 'clipboard-unavailable', message: NO_STORAGE_MESSAGE }
      }
      let raw
      try {
        raw = storage.getItem(CLIPBOARD_STORAGE_KEY)
      } catch (error) {
        return {
          ok: false,
          code: 'clipboard-unavailable',
          message: `读取剪贴板失败：${errorText(error)}`,
        }
      }
      if (raw === null || raw === undefined || raw === '') {
        return { ok: true, payload: null, size: 0 }
      }
      let parsed
      try {
        parsed = JSON.parse(raw)
      } catch {
        return {
          ok: false,
          code: 'clipboard-corrupt',
          message: '剪贴板数据已损坏（不是合法 JSON），已忽略；请重新复制。',
        }
      }
      if (!isClipboardPayload(parsed)) {
        return { ok: false, code: 'clipboard-corrupt', message: CORRUPT_MESSAGE }
      }
      return {
        ok: true,
        payload: parsed,
        size: typeof raw === 'string' ? raw.length : 0,
      }
    },

    write(payload) {
      if (storage === null) {
        return { ok: false, code: 'clipboard-unavailable', message: NO_STORAGE_MESSAGE }
      }
      if (!isClipboardPayload(payload)) {
        return {
          ok: false,
          code: 'clipboard-invalid',
          message: '剪贴板数据格式不正确，未写入。',
        }
      }
      const size = clipboardPayloadSize(payload)
      if (!Number.isFinite(size) || size > CLIPBOARD_MAX_CHARS) {
        return {
          ok: false,
          code: 'clipboard-too-large',
          message:
            `剪贴板内容 ${formatSize(size)} 超过上限 ${formatSize(CLIPBOARD_MAX_CHARS)}，未写入；` +
            '请减少选择后重试。',
        }
      }
      let text
      try {
        text = JSON.stringify(payload)
      } catch (error) {
        return {
          ok: false,
          code: 'clipboard-invalid',
          message: `剪贴板数据无法序列化：${errorText(error)}`,
        }
      }
      try {
        storage.setItem(CLIPBOARD_STORAGE_KEY, text)
      } catch (error) {
        return {
          ok: false,
          code: 'clipboard-storage-failed',
          message: `写入剪贴板失败（本机存储可能已满）：${errorText(error)}`,
        }
      }
      return { ok: true, size }
    },

    clear() {
      if (storage === null) {
        return { ok: false, code: 'clipboard-unavailable', message: NO_STORAGE_MESSAGE }
      }
      try {
        storage.removeItem(CLIPBOARD_STORAGE_KEY)
      } catch (error) {
        return {
          ok: false,
          code: 'clipboard-storage-failed',
          message: `清空剪贴板失败：${errorText(error)}`,
        }
      }
      return { ok: true }
    },
  }
}
