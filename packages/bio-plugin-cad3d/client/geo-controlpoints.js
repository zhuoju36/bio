/**
 * 控制点（阶段 A）**纯函数层**：拓扑分组、控制网线段、插入/删除控制点规格。
 *
 * 本阶段只做“点引用拓扑 + 点对象拖拽”，**不引入真 NURBS 权重/节点**：
 *  - 曲线/曲面几何全部来自点引用，所以控制点就是底层的 `pt-N` 点对象；
 *  - 圆的半径、椭圆的半轴、弧的经过点都不是可增删的 NURBS 控制点；
 *  - 修剪/偏移曲线只显示源链控制点（只读），增删必须回到源曲线；
 *  - 网格顶点太多，本阶段不提供控制点。
 *
 * 增删规格只描述“要建哪些点、要打哪些补丁”，不碰 DOM/three、不发请求：
 * 调用方把 `createPoints` 转成一次 `create` 动作、把 `patches` 转成一次
 * `update` 动作，放进同一个脚本事务（服务端一条 undo）。批次里的新点 id
 * 无法由客户端指定，这里按文档 `counters` 预测（与 `geo-transform.js` 的
 * 复制预测同一规则），调用方提交后必须核对响应 id。
 *
 * 与 Rhino 的差异（阶段 B 再补）：真 NURBS 曲线的控制点/节点/权重、圆的
 * 四个 NURBS 控制点、修剪曲线的独立控制点、网格控制点都不在本阶段范围内。
 */

import { findObject, isObjectLocked, isObjectVisible, planeBasis } from './geo-model.js'
import { predictCreatedIds } from './geo-transform.js'
import { t } from './i18n.js'

/** 源链递归深度上限：合法文档无环，这里只兜底手改坏的文档。 */
const MAX_SOURCE_DEPTH = 32

/** 曲线/曲面 kind → 中文名（错误原文用，避免在 UI 层再维护一份）。 */
const KIND_LABELS = Object.freeze({
  get point() { return t('cad3d.command.geo.point.title') },
  get 'nurbs-curve'() { return t('cad3d.model.nurbs-curve') },
  get 'trimmed-curve'() { return t('cad3d.dialog.trim-curve') },
  get 'offset-curve'() { return t('cad3d.dialog.offset-curve') },
  get 'planar-surface'() { return t('cad3d.command.geo.surface.title') },
  get 'extrude-surface'() { return t('cad3d.dialog.extrude-surface') },
  get 'revolve-surface'() { return t('cad3d.dialog.revolve-surface') },
  get 'loft-surface'() { return t('cad3d.model.loft-surface') },
  get 'sweep-surface'() { return t('cad3d.model.sweep-surface') },
  get 'patch-surface'() { return t('cad3d.controlpoints.patch-surface') },
  get mesh() { return t('cad3d.ribbon.tab.mesh') },
})

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isVec3(value) {
  return (
    Array.isArray(value) &&
    value.length >= 3 &&
    Number.isFinite(value[0]) &&
    Number.isFinite(value[1]) &&
    Number.isFinite(value[2])
  )
}

function fail(reason) {
  return { ok: false, reason }
}

function kindLabel(kind) {
  return KIND_LABELS[kind] ?? String(kind)
}

function samePoint(a, b) {
  return a[0] === b[0] && a[1] === b[1] && a[2] === b[2]
}

function midpoint(a, b) {
  return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2]
}

/** 解析点对象坐标；缺失/类型不对返回 undefined（调用方给可读原因）。 */
function resolvePointPosition(document, id) {
  const object = findObject(document, id)
  if (object === undefined || object.kind !== 'point' || !isVec3(object.point)) return undefined
  return object.point
}

/** 组对象：`connect` 缺省 true；`closed` 表组内折线是否首尾相接。 */
function makeGroup(label, pointIds, kind, extra = {}) {
  const ids = Array.isArray(pointIds)
    ? pointIds.filter((id) => typeof id === 'string' && id !== '')
    : []
  const group = {
    label,
    pointIds: ids,
    kind,
    connect: extra.connect !== false,
    closed: extra.closed === true,
    pointCount: ids.length,
    virtual: false,
  }
  if (typeof extra.note === 'string' && extra.note !== '') group.note = extra.note
  if (extra.readOnly === true) group.readOnly = true
  if (typeof extra.sourceId === 'string' && extra.sourceId !== '') group.sourceId = extra.sourceId
  return group
}

/**
 * 虚拟控制点组：`points` 是坐标描述，`pointIds` 永远为空。
 *
 * 与点引用组共用同一套 label/connect/closed/readOnly 语义，视口与面板不需要
 * 为 v3 曲线再写一份分支；只多一个 `virtual:true` 让增删/拖动走坐标补丁。
 */
function makeVirtualGroup(label, points, kind, extra = {}) {
  const group = {
    label,
    pointIds: [],
    points,
    kind,
    connect: extra.connect !== false,
    closed: extra.closed === true,
    pointCount: points.length,
    virtual: true,
  }
  if (typeof extra.note === 'string' && extra.note !== '') group.note = extra.note
  if (extra.readOnly === true) group.readOnly = true
  if (typeof extra.sourceId === 'string' && extra.sourceId !== '') group.sourceId = extra.sourceId
  return group
}

/** 曲线族 kind：v3 起这些对象的几何点自带坐标。 */
const COORDINATE_CURVE_KINDS = ['nurbs-curve']

/**
 * 曲线对象的几何点是否是 v3 坐标（数组）而不是点 id（字符串）。
 *
 * v3 曲线没有可引用的 point，控制点必须是**虚拟控制点**：坐标由纯函数从曲线
 * 字段直接算出来，拖动也只提交曲线字段的 update，不创建/不依赖 point 对象。
 * 这里保留 v1/v2 的字符串分支，让旧文档（服务端迁移前）仍能读出控制网。
 */
function hasCoordinateCurvePoints(object) {
  return (
    object?.kind === 'nurbs-curve' &&
    Array.isArray(object.controlPoints) &&
    object.controlPoints.length > 0
  )
}

/** 数组坐标 → 有限三元组；不是合法坐标返回 undefined。 */
function vec3(value) {
  if (!Array.isArray(value) || value.length < 3) return undefined
  const result = [value[0], value[1], value[2]]
  if (!result.every((entry) => typeof entry === 'number' && Number.isFinite(entry))) {
    return undefined
  }
  return result
}

/** 曲线字段的坐标读取：v3 直接是数组，旧文档是 `pt-N` 点 id。 */
function curvePoint(document, value) {
  const direct = vec3(value)
  if (direct !== undefined) return direct
  if (typeof value !== 'string') return undefined
  return resolvePointPosition(document, value)
}

/** 一组曲线坐标字段（points/fitPoints/controlPoints）→ 三元组数组。 */
function curvePointsOf(document, values) {
  if (!Array.isArray(values)) return undefined
  const points = []
  for (const value of values) {
    const point = curvePoint(document, value)
    if (point === undefined) return undefined
    points.push(point)
  }
  return points
}

/** 距离（控制点手柄/半径用）。 */
function distance(a, b) {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
}

/** 单位化；零向量返回 undefined（文档校验保证法向非零，这里只兜底坏文档）。 */
function unit(value) {
  const length = Math.hypot(value[0], value[1], value[2])
  if (!(length > 0)) return undefined
  return [value[0] / length, value[1] / length, value[2] / length]
}

/** 叉积。 */
function cross(a, b) {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ]
}

/** 沿方向按长度偏移一个点。 */
function offsetPoint(origin, direction, length) {
  return [
    origin[0] + direction[0] * length,
    origin[1] + direction[1] * length,
    origin[2] + direction[2] * length,
  ]
}

/**
 * 构造一个**虚拟控制点**：`curveId/groupIndex/pointIndex/position/kind` 是 UI、
 * 拖动补丁与验收共用的最小描述。`field/index` 只给拖动规格用来定位曲线字段。
 */
function makeVirtualPoint(curveId, groupIndex, pointIndex, position, kind, field, index, extra = {}) {
  const point = {
    curveId,
    groupIndex,
    pointIndex,
    position: [...position],
    kind,
    field,
  }
  if (Number.isInteger(index)) point.index = index
  if (extra.closedAnchor === true) point.closedAnchor = true
  return point
}

/** 单个对象的所有点引用（不含 trimmed/offset 的曲线来源，它不是点）。 */
function directPointRefs(object) {
  switch (object?.kind) {
    case 'nurbs-curve':
      // 曲线统一后极点/提示都是坐标，不引用 point 对象。
      return []
    case 'planar-surface':
      return [object.origin, object.u, object.v].filter((id) => typeof id === 'string')
    case 'extrude-surface':
    case 'revolve-surface':
      return Array.isArray(object.profile) ? object.profile : []
    case 'loft-surface':
      return Array.isArray(object.sections) ? object.sections.flat() : []
    case 'sweep-surface':
      return [
        ...(Array.isArray(object.profile) ? object.profile : []),
        ...(Array.isArray(object.path) ? object.path : []),
      ]
    case 'patch-surface':
      return Array.isArray(object.boundaries) ? object.boundaries.flat() : []
    default:
      return []
  }
}

/**
 * 控制点分组：一个对象可以有多组（放样每截面一组、扫掠轮廓/路径各一组、
 * patch 四条边界各一组），组内点顺序就是控制多边形的连接顺序。
 *
 * @param {object} document
 * @param {string} objectId
 * @returns {{
 *   groups: Array<{label:string, pointIds:string[], kind:string, connect:boolean, closed:boolean, note?:string, readOnly?:boolean, sourceId?:string}>,
 *   editable: boolean,
 *   reason: string,
 * }}
 */
export function controlPointGroups(document, objectId) {
  if (!isRecord(document) || !Array.isArray(document.objects)) {
    return { groups: [], editable: false, reason: t('cad3d.controlpoints.the-geometry-document-is-not-loaded-yet') }
  }
  const object = findObject(document, objectId)
  if (object === undefined) {
    return { groups: [], editable: false, reason: t('cad3d.controlpoints.geometry-object-p0-not-found', { p0: String(objectId) }) }
  }
  return groupsOfObject(document, object, 0)
}

/**
 * v3 曲线（自带坐标）的**虚拟控制点**分组。
 *
 * 返回 null 表示“不是可识别的坐标曲线”，调用方回落到点引用分支。这里不生成
 * 任何 point 对象：控制点坐标直接从曲线字段算，拖动也只改曲线字段。
 */
function coordinateCurveGroups(document, object) {
  if (!hasCoordinateCurvePoints(object)) return null
  const positions = curvePointsOf(document, object.controlPoints)
  if (positions === undefined) return null
  const curveId = object.id
  const periodic = object.periodic === true
  const points = positions.map((position, index) =>
    makeVirtualPoint(curveId, 0, index, position, 'pole', 'controlPoints', index),
  )
  return {
    groups: [
      makeVirtualGroup(t('cad3d.panel.poles'), points, 'curve', {
        closed: periodic,
        note:
          t('cad3d.controlpoints.poles-are-built-in-curve-coordinates-dragging-a'),
      }),
    ],
    editable: false,
    reason:
      t('cad3d.controlpoints.nurbs-curves-cannot-add-remove-poles-directly'),
  }
}

function groupsOfObject(document, object, depth) {
  const coordinateCurve = coordinateCurveGroups(document, object)
  if (coordinateCurve !== null) return coordinateCurve
  switch (object.kind) {
    case 'point':
      return {
        groups: [],
        editable: false,
        reason: t('cad3d.controlpoints.a-point-object-is-itself-a-control-point-and'),
      }
    case 'trimmed-curve':
    case 'offset-curve': {
      if (depth >= MAX_SOURCE_DEPTH) {
        return {
          groups: [],
          editable: false,
          reason: t('cad3d.controlpoints.the-source-chain-of-p0-is-too-deep-or-cyclic', { p0: kindLabel(object.kind) }),
        }
      }
      const source = findObject(document, object.source)
      if (source === undefined) {
        return {
          groups: [],
          editable: false,
          reason: t('cad3d.controlpoints.the-source-curve-p1-of-p0-does-not-exist', { p0: kindLabel(object.kind), p1: String(object.source) }),
        }
      }
      const sourceInfo = groupsOfObject(document, source, depth + 1)
      const extra = {
        connect: true,
        closed: false,
        readOnly: true,
        sourceId: source.id,
      }
      return {
        groups: sourceInfo.groups.map((group) => {
          const label = t('cad3d.controlpoints.p0-source-p1', { p0: group.label, p1: source.id })
          const note = group.note
          if (group.virtual === true) {
            return makeVirtualGroup(label, group.points, group.kind, {
              ...extra,
              connect: group.connect,
              closed: group.closed,
              note,
            })
          }
          return makeGroup(label, group.pointIds, group.kind, {
            ...extra,
            connect: group.connect,
            closed: group.closed,
            note,
          })
        }),
        editable: false,
        reason: t('cad3d.controlpoints.p0-shows-only-the-source-chain-control-points', { p0: kindLabel(object.kind), p1: source.id }),
      }
    }
    case 'planar-surface':
      return {
        groups: [
          makeGroup(t('cad3d.controlpoints.origin-u-v'), [object.origin, object.u, object.v], 'boundary', {
            note: t('cad3d.controlpoints.the-fourth-corner-origin-u-v-is-virtual-and'),
          }),
        ],
        editable: false,
        reason: t('cad3d.controlpoints.a-rectangle-surface-has-only-the-origin-u-v'),
      }
    case 'extrude-surface':
    case 'revolve-surface':
      return {
        groups: [
          makeGroup(t('cad3d.controlpoints.profile-points'), object.profile, 'profile', { closed: true }),
        ],
        editable: true,
        reason: '',
      }
    case 'loft-surface': {
      const sections = Array.isArray(object.sections) ? object.sections : []
      return {
        groups: sections.map((section, index) =>
          makeGroup(t('cad3d.controlpoints.profile-p0', { p0: index + 1 }), section, 'section', { closed: true }),
        ),
        editable: true,
        reason: '',
      }
    }
    case 'sweep-surface':
      return {
        groups: [
          makeGroup(t('cad3d.controlpoints.profile-points'), object.profile, 'profile', { closed: true }),
          makeGroup(t('cad3d.controlpoints.path-points'), object.path, 'path'),
        ],
        editable: true,
        reason: '',
      }
    case 'patch-surface': {
      const boundaries = Array.isArray(object.boundaries) ? object.boundaries : []
      return {
        groups: boundaries.map((boundary, index) =>
          makeGroup(t('cad3d.controlpoints.boundary-p0', { p0: index + 1 }), boundary, 'boundary'),
        ),
        editable: true,
        reason: '',
      }
    }
    case 'mesh':
      return {
        groups: [],
        editable: false,
        reason:
          t('cad3d.controlpoints.the-mesh-has-too-many-vertices-mesh-control'),
      }
    default:
      return {
        groups: [],
        editable: false,
        reason: t('cad3d.controlpoints.object-type-p0-does-not-support-control-points', { p0: String(object.kind) }),
      }
  }
}

/**
 * 组内控制点坐标：虚拟组直接读描述里的 `position`，点引用组解析点对象。
 *
 * 供控制网、视口标记与面板共用；两边口径必须一致，否则会出现“标记在这里、
 * 连线在那里”的错位。
 */
export function groupPositions(document, group, positionOverride = null) {
  if (Array.isArray(group?.points)) {
    return group.points.map((point) =>
      typeof positionOverride === 'function'
        ? positionOverride(point, point.position)
        : point.position,
    )
  }
  const ids = Array.isArray(group?.pointIds) ? group.pointIds : []
  return ids.map((id) => resolvePointPosition(document, id))
}

/**
 * 控制网线段：曲线是控制多边形；曲面先画各组的组内折线，再在**等点数**时
 * 把相邻组的对应点连起来（放样截面之间、patch 边界之间的“网”）。
 *
 * @param {object} document
 * @param {string} objectId
 * @returns {Array<[[number,number,number],[number,number,number]]>}
 */
export function controlNetSegments(document, objectId, positionOverride = null) {
  const info = controlPointGroups(document, objectId)
  const coords = info.groups.map((group) =>
    groupPositions(document, group, positionOverride),
  )
  const segments = []
  const push = (a, b) => {
    if (!isVec3(a) || !isVec3(b)) return
    if (samePoint(a, b)) return
    segments.push([[...a], [...b]])
  }
  for (let groupIndex = 0; groupIndex < info.groups.length; groupIndex += 1) {
    const group = info.groups[groupIndex]
    if (group.connect === false) continue
    const list = coords[groupIndex]
    for (let index = 0; index + 1 < list.length; index += 1) {
      push(list[index], list[index + 1])
    }
    if (group.closed === true && list.length >= 3) {
      push(list[list.length - 1], list[0])
    }
  }
  if (info.groups.length > 1) {
    const length = info.groups[0].pointCount ?? info.groups[0].pointIds.length
    const equalCounts =
      length > 0 &&
      info.groups.every((group) => (group.pointCount ?? group.pointIds.length) === length)
    if (equalCounts) {
      for (let groupIndex = 0; groupIndex + 1 < info.groups.length; groupIndex += 1) {
        for (let index = 0; index < length; index += 1) {
          push(coords[groupIndex][index], coords[groupIndex + 1][index])
        }
      }
    }
  }
  return segments
}

/* ─────────────────────── 选中焦点（命令/面板/视口共用） ─────────────────── */

/**
 * 解析“当前控制点目标”：选中点优先定位到它所属的组；否则用第一个选中的
 * 非点对象（默认第 1 组）。
 *
 * 返回 `pointIndex` 为 `null` 表示只选了对象、没有选具体控制点。
 *
 * @param {object} document
 * @param {string[]} selectedIds
 * @param {{curveId:string, groupIndex:number, pointIndex:number}|null} [controlPointSelection]
 *   v3 曲线的虚拟控制点选中态（没有 point 对象，不能塞进 selectedIds 冒充对象）。
 */
function focusVirtualSelection(document, selection) {
  if (!isRecord(selection)) return null
  const curveId = selection.curveId
  if (typeof curveId !== 'string' || curveId === '') return null
  const object = findObject(document, curveId)
  if (object === undefined) return null
  const info = groupsOfObject(document, object, 0)
  const groupIndex = Number.isInteger(selection.groupIndex) ? selection.groupIndex : 0
  const group = info.groups[groupIndex]
  if (group === undefined) return null
  const pointIndex = Number.isInteger(selection.pointIndex) ? selection.pointIndex : null
  const valid = pointIndex !== null && pointIndex >= 0 && pointIndex < group.pointCount
  // 点引用组没有 `points` 描述：焦点仍需给出 pointIndex/pointId，否则面板
  // 无法显示“控制点 i/N”，批量删除也无法定位（P292 多选跨曲线）。
  const virtual = group.virtual === true
  const point = valid && virtual ? group.points?.[pointIndex] ?? null : null
  const pointId = valid && !virtual ? group.pointIds[pointIndex] ?? null : null
  return {
    ok: true,
    object,
    objectId: object.id,
    kind: object.kind,
    groups: info.groups,
    editable: info.editable === true,
    reason: info.reason ?? '',
    groupIndex,
    group,
    pointIndex: valid ? pointIndex : null,
    pointId,
    point,
    virtual,
  }
}

export function controlPointFocus(document, selectedIds, controlPointSelection = null) {
  if (!isRecord(document) || !Array.isArray(document.objects)) {
    return { ok: false, reason: t('cad3d.controlpoints.the-geometry-document-is-not-loaded-yet') }
  }
  // v3 曲线的虚拟控制点没有对象 id，靠会话里的独立选中态定位；它优先于
  // 对象选择，因为“单击控制点”不改变曲线 id，只是把焦点移到某个控制点。
  const virtualFocus = focusVirtualSelection(document, controlPointSelection)
  if (virtualFocus !== null) return virtualFocus
  const ids = Array.isArray(selectedIds)
    ? selectedIds.filter((id) => typeof id === 'string' && id !== '')
    : []
  const selectedObjects = ids.map((id) => findObject(document, id)).filter(Boolean)
  const selectedPoints = selectedObjects.filter((object) => object.kind === 'point')
  const selectedNonPoints = selectedObjects.filter((object) => object.kind !== 'point')

  let focus = null
  if (selectedPoints.length > 0) {
    const wanted = new Set(selectedPoints.map((object) => object.id))
    const findIn = (object, allowAny) => {
      if (object.kind === 'point' || object.kind === 'mesh') return null
      const info = groupsOfObject(document, object, 0)
      for (let groupIndex = 0; groupIndex < info.groups.length; groupIndex += 1) {
        const pointIds = info.groups[groupIndex].pointIds
        for (let pointIndex = 0; pointIndex < pointIds.length; pointIndex += 1) {
          if (!wanted.has(pointIds[pointIndex])) continue
          return {
            object,
            groups: info.groups,
            editable: info.editable,
            reason: info.reason,
            groupIndex,
            pointIndex,
            pointId: pointIds[pointIndex],
          }
        }
      }
      if (allowAny === true) return null
      return null
    }
    // 先在已选中的非点对象里找（对象 + 控制点多选时以对象为准）；
    for (const object of selectedNonPoints) {
      focus = findIn(object)
      if (focus !== null) break
    }
    // 只选了控制点时，反向找“引用这个点的对象”，让控制网留在画面上。
    if (focus === null) {
      for (const object of document.objects) {
        focus = findIn(object)
        if (focus !== null) break
      }
    }
  }
  if (focus === null && selectedNonPoints.length > 0) {
    const object = selectedNonPoints[0]
    const info = groupsOfObject(document, object, 0)
    focus = {
      object,
      groups: info.groups,
      editable: info.editable,
      reason: info.reason,
      groupIndex: 0,
      pointIndex: null,
      pointId: null,
    }
  }
  if (focus === null) {
    return { ok: false, reason: t('cad3d.controlpoints.select-a-curve-surface-or-its-control-points') }
  }
  const group = focus.groups[focus.groupIndex]
  if (group === undefined) {
    return {
      ok: false,
      reason:
        focus.reason !== undefined && focus.reason !== ''
          ? focus.reason
          : t('cad3d.controlpoints.p0-p1-has-no-control-point-groups', { p0: kindLabel(focus.object.kind), p1: focus.object.id }),
    }
  }
  const point =
    focus.pointIndex !== null && focus.pointIndex !== undefined
      ? group.points?.[focus.pointIndex] ?? null
      : null
  return {
    ok: true,
    object: focus.object,
    objectId: focus.object.id,
    kind: focus.object.kind,
    groups: focus.groups,
    editable: focus.editable === true,
    reason: focus.reason ?? '',
    groupIndex: focus.groupIndex,
    group,
    pointIndex: focus.pointIndex === undefined ? null : focus.pointIndex,
    pointId: focus.pointId ?? null,
    point,
    virtual: group.virtual === true,
  }
}

/**
 * 控制点模式要绘制/统计的对象 id：选中的非点对象 + 引用了选中点的对象 +
 * 多选集合里所有控制点所属曲线。
 *
 * 后者是“单击控制点后曲线仍显示控制网”的关键：单击控制点会把选择换成
 * 底层点对象/曲线，曲线本身不在选择里了，但它仍引用这个点，控制网不能消失。
 *
 * @param {object} document
 * @param {string[]} selectedIds
 * @param {{curveId:string, groupIndex:number, pointIndex:number}|null} [controlPointSelection]
 * @param {Array<{curveId:string, groupIndex:number, pointIndex:number}>|null} [selectionSet]
 */
export function controlPointFocusObjectIds(
  document,
  selectedIds,
  controlPointSelection = null,
  selectionSet = null,
) {
  if (!isRecord(document) || !Array.isArray(document.objects)) return []
  const ids = Array.isArray(selectedIds)
    ? selectedIds.filter((id) => typeof id === 'string' && id !== '')
    : []
  const found = new Set()
  const selectedPoints = new Set()
  if (isRecord(controlPointSelection)) {
    const curve = findObject(document, controlPointSelection.curveId)
    if (curve !== undefined) found.add(curve.id)
  }
  if (Array.isArray(selectionSet)) {
    for (const entry of selectionSet) {
      if (!isRecord(entry)) continue
      const curve = findObject(document, entry.curveId)
      if (curve !== undefined) found.add(curve.id)
    }
  }
  for (const id of ids) {
    const object = findObject(document, id)
    if (object === undefined) continue
    if (object.kind === 'point') selectedPoints.add(object.id)
    else found.add(object.id)
  }
  if (selectedPoints.size > 0) {
    for (const object of document.objects) {
      if (object.kind === 'point' || object.kind === 'mesh') continue
      if (found.has(object.id)) continue
      const info = groupsOfObject(document, object, 0)
      const referenced = info.groups.some((group) =>
        group.pointIds.some((pointId) => selectedPoints.has(pointId)),
      )
      if (referenced) found.add(object.id)
    }
  }
  return [...found]
}

/* ─────────────────────────── 插入控制点 ─────────────────────────── */

/** 组内插点后的顺序数组；越界按调用方已校验处理。 */
function insertAt(items, index, value) {
  const next = [...items]
  next.splice(index, 0, value)
  return next
}

/**
 * 插入控制点的规格。
 *
 * - 插入位置 = `afterIndex` 与下一个点（闭合组回绕到第 1 点）的中点；
 * - 放样**所有截面同 index 插入**以保持等点数；
 * - 返回的 `expectedPointIds` 是按 `counters` 预测的新点 id，补丁直接引用它们；
 *   调用方提交脚本事务后必须核对响应 id（不一致就 undo）。
 *
 * @returns {{ok:true, createPoints:number[][], patches:Array<{id:string,patch:object}>,
 *   expectedPointIds:string[], newPointIds:string[], groupIndex:number, insertIndex:number,
 *   focusPointId:string}|{ok:false, reason:string}}
 */
export function insertControlPointSpec(document, objectId, groupIndex, afterIndex) {
  if (!isRecord(document) || !Array.isArray(document.objects)) {
    return fail(t('cad3d.controlpoints.the-geometry-document-is-not-loaded-yet'))
  }
  const object = findObject(document, objectId)
  if (object === undefined) return fail(t('cad3d.controlpoints.geometry-object-p0-not-found', { p0: String(objectId) }))
  const info = groupsOfObject(document, object, 0)
  if (info.groups.length === 0) {
    return fail(info.reason || t('cad3d.controlpoints.p0-has-no-control-point-groups', { p0: kindLabel(object.kind) }))
  }
  if (info.editable !== true) {
    return fail(info.reason || t('cad3d.controlpoints.p0-does-not-support-adding-removing-control', { p0: kindLabel(object.kind) }))
  }
  if (!Number.isInteger(groupIndex) || groupIndex < 0 || groupIndex >= info.groups.length) {
    return fail(t('cad3d.controlpoints.control-point-group-index-p0-is-out-of-range-p1', { p0: String(groupIndex), p1: info.groups.length }))
  }
  const group = info.groups[groupIndex]
  if (group.readOnly === true) return fail(t('cad3d.controlpoints.source-curve-control-points-are-read-only-edit'))
  if (!Number.isInteger(afterIndex)) return fail(t('cad3d.controlpoints.the-adjacent-control-point-index-must-be-an'))
  const length = group.pointCount ?? group.pointIds.length
  if (length < 2) return fail(t('cad3d.controlpoints.fewer-than-2-control-points-cannot-insert'))
  if (afterIndex < 0 || afterIndex >= length) {
    return fail(t('cad3d.controlpoints.adjacent-control-point-index-p0-is-out-of-range', { p0: afterIndex, p1: length - 1 }))
  }
  const closed = group.closed === true
  if (!closed && afterIndex >= length - 1) {
    return fail(t('cad3d.controlpoints.the-selected-adjacent-point-is-the-last-point'))
  }
  const nextIndex = (afterIndex + 1) % length

  // 曲线统一后控制点组都是只读/不可增删（NURBS 极点增删走节点命令），
  // 走到这里的一定是曲面点引用组；虚拟组分支已随旧 kind 一起删除。
  /** 需要插点的组：放样是全部截面，其它只动目标组。 */
  const targets =
    object.kind === 'loft-surface'
      ? info.groups.map((section, index) => ({ group: section, index }))
      : [{ group, index: groupIndex }]

  if (object.kind === 'loft-surface') {
    const sections = Array.isArray(object.sections) ? object.sections : []
    if (sections.length !== info.groups.length) {
      return fail(t('cad3d.controlpoints.loft-profile-data-is-incomplete-control-points'))
    }
    if (sections.some((section) => !Array.isArray(section) || section.length !== length)) {
      return fail(t('cad3d.controlpoints.loft-profiles-have-different-point-counts'))
    }
  }

  const createPoints = []
  for (const target of targets) {
    const pointIds = target.group.pointIds
    const a = resolvePointPosition(document, pointIds[afterIndex])
    const b = resolvePointPosition(document, pointIds[nextIndex])
    if (a === undefined || b === undefined) {
      return fail(
        t('cad3d.controlpoints.control-points-p0-p1-have-no-point-coordinates', { p0: pointIds[afterIndex], p1: pointIds[nextIndex] }),
      )
    }
    createPoints.push(midpoint(a, b))
  }

  const expectedPointIds = predictCreatedIds(
    document,
    createPoints.map(() => 'point'),
  )
  if (expectedPointIds.length !== createPoints.length) {
    return fail(t('cad3d.controlpoints.cannot-predict-the-new-control-point-id-from'))
  }

  const insertIndex = afterIndex + 1
  let patch = null
  switch (object.kind) {
    case 'extrude-surface':
    case 'revolve-surface':
      patch = { profile: insertAt(object.profile, insertIndex, expectedPointIds[0]) }
      break
    case 'loft-surface': {
      const sections = object.sections.map((section, sectionIndex) =>
        insertAt(section, insertIndex, expectedPointIds[sectionIndex]),
      )
      patch = { sections }
      break
    }
    case 'sweep-surface':
      patch =
        groupIndex === 0
          ? { profile: insertAt(object.profile, insertIndex, expectedPointIds[0]) }
          : { path: insertAt(object.path, insertIndex, expectedPointIds[0]) }
      break
    case 'patch-surface': {
      const boundaries = object.boundaries.map((boundary, boundaryIndex) =>
        boundaryIndex === groupIndex
          ? insertAt(boundary, insertIndex, expectedPointIds[0])
          : [...boundary],
      )
      patch = { boundaries }
      break
    }
    default:
      return fail(t('cad3d.controlpoints.p0-does-not-support-inserting-control-points', { p0: kindLabel(object.kind) }))
  }

  return {
    ok: true,
    objectId,
    kind: object.kind,
    groupIndex,
    insertIndex,
    createPoints,
    expectedPointIds,
    newPointIds: expectedPointIds,
    focusPointId: expectedPointIds[object.kind === 'loft-surface' ? groupIndex : 0],
    patches: [{ id: object.id, patch }],
  }
}

/* ─────────────────────────── 删除控制点 ─────────────────────────── */

/** 删除后允许的最小点数：路径 2，闭合轮廓/截面 3，patch 边 2。 */
function minimumPointCount(object, group) {
  switch (object.kind) {
    case 'extrude-surface':
    case 'revolve-surface':
      return 3
    case 'loft-surface':
      return 3
    case 'sweep-surface':
      return group.kind === 'path' ? 2 : 3
    case 'patch-surface':
      return 2
    default:
      return 2
  }
}

function removeAt(items, index) {
  const next = [...items]
  next.splice(index, 1)
  return next
}

/**
 * 删除后仍被其它对象引用吗（目标对象自身的补丁已去掉这条引用）。
 *
 * NURBS 节点删除也用它判断“被删极点是否还被别的对象共享”：共享点只解除本曲线
 * 的引用、保留点对象，绝不能在同一条事务里删掉别人的控制点。
 */
export function referencedElsewhere(document, targetId, pointId) {
  for (const object of document.objects) {
    if (object.id === targetId) continue
    if (object.kind === 'point') continue
    if (directPointRefs(object).includes(pointId)) return true
  }
  return false
}

/**
 * 删除控制点的规格。
 *
 * - 放样**所有截面同 index 删除**；其它对象只删目标组里的一个点；
 * - 删除后最小点数：开放折线/样条/路径 2，闭合轮廓/截面 3，patch 边 2；
 * - 被删点若不再被任何对象引用，会在同一条脚本事务里一并删除（一条 undo）；
 *   仍被其它对象共享的点只解除本对象的引用，点对象保留。
 *
 * @returns {{ok:true, createPoints:number[][], patches:Array<{id:string,patch:object}>,
 *   deleteIds:string[], removedPointIds:string[], neighborPointId:string|null,
 *   groupIndex:number, pointIndex:number}|{ok:false, reason:string}}
 */
export function deleteControlPointSpec(document, objectId, groupIndex, pointIndex) {
  if (!isRecord(document) || !Array.isArray(document.objects)) {
    return fail(t('cad3d.controlpoints.the-geometry-document-is-not-loaded-yet'))
  }
  const object = findObject(document, objectId)
  if (object === undefined) return fail(t('cad3d.controlpoints.geometry-object-p0-not-found', { p0: String(objectId) }))
  const info = groupsOfObject(document, object, 0)
  if (info.groups.length === 0) {
    return fail(info.reason || t('cad3d.controlpoints.p0-has-no-control-point-groups', { p0: kindLabel(object.kind) }))
  }
  if (info.editable !== true) {
    return fail(info.reason || t('cad3d.controlpoints.p0-does-not-support-adding-removing-control', { p0: kindLabel(object.kind) }))
  }
  if (!Number.isInteger(groupIndex) || groupIndex < 0 || groupIndex >= info.groups.length) {
    return fail(t('cad3d.controlpoints.control-point-group-index-p0-is-out-of-range-p1', { p0: String(groupIndex), p1: info.groups.length }))
  }
  const group = info.groups[groupIndex]
  if (group.readOnly === true) return fail(t('cad3d.controlpoints.source-curve-control-points-are-read-only-edit'))
  const pointCount = group.pointCount ?? group.pointIds.length
  if (!Number.isInteger(pointIndex) || pointIndex < 0 || pointIndex >= pointCount) {
    return fail(
      t('cad3d.controlpoints.control-point-index-p0-is-out-of-range-0-p1', { p0: String(pointIndex), p1: Math.max(pointCount - 1, 0) }),
    )
  }

  // 虚拟控制点组都是只读（NURBS 极点增删走节点命令），不会走到这里。

  const affectedGroups =
    object.kind === 'loft-surface'
      ? info.groups.map((section) => ({ group: section }))
      : [{ group }]
  if (object.kind === 'loft-surface') {
    const sections = Array.isArray(object.sections) ? object.sections : []
    if (sections.length !== info.groups.length) {
      return fail(t('cad3d.controlpoints.loft-profile-data-is-incomplete-control-points-2'))
    }
    if (sections.some((section) => !Array.isArray(section))) {
      return fail(t('cad3d.controlpoints.loft-profile-data-is-incomplete-control-points-2'))
    }
    if (sections.some((section) => section.length !== group.pointIds.length)) {
      return fail(t('cad3d.controlpoints.loft-profiles-have-different-point-counts-2'))
    }
  }
  for (const affected of affectedGroups) {
    if (affected.group.pointIds.length - 1 < minimumPointCount(object, affected.group)) {
      const closed = affected.group.closed === true
      return fail(
        t('cad3d.controlpoints.p0-would-have-only-p1-control-points-after', { p0: affected.group.label, p1: affected.group.pointIds.length - 1 }) +
          t('cad3d.controlpoints.below-the-minimum-p0-p1', { p0: minimumPointCount(object, affected.group), p1: closed ? t('cad3d.controlpoints.closed-profiles-need-at-least-3-points') : t('cad3d.controlpoints.at-least-2-points') }),
      )
    }
  }

  const removedPointIds =
    object.kind === 'loft-surface'
      ? object.sections.map((section) => section[pointIndex]).filter((id) => typeof id === 'string')
      : [group.pointIds[pointIndex]]
  const uniqueRemoved = [...new Set(removedPointIds)]

  let patch = null
  switch (object.kind) {
    case 'extrude-surface':
    case 'revolve-surface':
      patch = { profile: removeAt(object.profile, pointIndex) }
      break
    case 'loft-surface': {
      const sections = object.sections.map((section) => removeAt(section, pointIndex))
      patch = { sections }
      break
    }
    case 'sweep-surface':
      patch =
        groupIndex === 0
          ? { profile: removeAt(object.profile, pointIndex) }
          : { path: removeAt(object.path, pointIndex) }
      break
    case 'patch-surface': {
      const boundaries = object.boundaries.map((boundary, boundaryIndex) =>
        boundaryIndex === groupIndex ? removeAt(boundary, pointIndex) : [...boundary],
      )
      patch = { boundaries }
      break
    }
    default:
      return fail(t('cad3d.controlpoints.p0-does-not-support-deleting-control-points', { p0: kindLabel(object.kind) }))
  }

  const deleteIds = uniqueRemoved.filter(
    (pointId) => !referencedElsewhere(document, object.id, pointId),
  )
  const remaining = removeAt(group.pointIds, pointIndex)
  const neighborPointId =
    remaining.length === 0 ? null : remaining[Math.min(pointIndex, remaining.length - 1)]

  return {
    ok: true,
    objectId,
    kind: object.kind,
    groupIndex,
    pointIndex,
    createPoints: [],
    expectedPointIds: [],
    newPointIds: [],
    patches: [{ id: object.id, patch }],
    deleteIds,
    removedPointIds: uniqueRemoved,
    neighborPointId,
  }
}

/* ─────────────────────────── 拖动控制点 ─────────────────────────── */

/** 半径/半轴的最小值：必须严格大于文档容差，这里留一个稳定余量。 */
function minimumRadius(document) {
  const tolerance = Number.isFinite(document?.tolerance) ? document.tolerance : 1e-6
  return Math.max(tolerance * 2, 1e-9)
}

/**
 * 拖动一个虚拟控制点 → 一次 `session.update(curveId, patch)` 的补丁。
 *
 * 只做**纯计算**：不改本地文档、不发请求；视口在拖动中只预览，松手才把这里
 * 的结果提交一次（服务端一条 undo）。半径/半轴手柄有最小值和
 * majorRadius ≥ minorRadius 约束，拖动越界时把预览位置钳回合法半径。
 *
 * @param {object} document
 * @param {string} curveId
 * @param {{groupIndex:number, pointIndex:number}|null} selection
 * @param {number[]} position 拖动后的世界坐标
 * @returns {{ok:true, curveId:string, patch:object, position:number[], label:string,
 *   field:string, index?:number}|{ok:false, reason:string}}
 */
export function controlPointDragSpec(document, curveId, selection, position) {
  if (!isRecord(document) || !Array.isArray(document.objects)) {
    return fail(t('cad3d.controlpoints.the-geometry-document-is-not-loaded-yet'))
  }
  const object = findObject(document, curveId)
  if (object === undefined) return fail(t('cad3d.controlpoints.geometry-object-p0-not-found', { p0: String(curveId) }))
  if (!isRecord(selection)) return fail(t('cad3d.controlpoints.no-control-points-selected'))
  const info = groupsOfObject(document, object, 0)
  const groupIndex = Number.isInteger(selection.groupIndex) ? selection.groupIndex : -1
  const group = info.groups[groupIndex]
  if (group === undefined) return fail(t('cad3d.controlpoints.control-point-group-index-p0-is-out-of-range', { p0: String(groupIndex) }))
  if (group.readOnly === true) return fail(t('cad3d.controlpoints.source-curve-control-points-are-read-only-edit'))
  if (group.virtual !== true) return fail(t('cad3d.controlpoints.referenced-control-points-drag-the-point-object'))
  const pointIndex = Number.isInteger(selection.pointIndex) ? selection.pointIndex : -1
  const point = group.points?.[pointIndex]
  if (point === undefined) return fail(t('cad3d.controlpoints.control-point-index-p0-is-out-of-range', { p0: String(pointIndex) }))
  const next = vec3(position)
  if (next === undefined) return fail(t('cad3d.controlpoints.the-dragged-control-point-coordinates-are'))

  const label = point.label ?? group.label
  const field = point.field
  switch (field) {
    case 'points':
    case 'fitPoints':
    case 'controlPoints': {
      const source = Array.isArray(object[field]) ? object[field] : []
      if (!Number.isInteger(point.index) || point.index < 0 || point.index >= source.length) {
        return fail(t('cad3d.controlpoints.p0-index-is-outside-the-curve-coordinate-array', { p0: label }))
      }
      const coordinates = source.map((entry) => vec3(entry) ?? entry)
      coordinates[point.index] = next
      return {
        ok: true,
        curveId: object.id,
        patch: { [field]: coordinates },
        position: next,
        label,
        field,
        index: point.index,
      }
    }
    default:
      return fail(t('cad3d.controlpoints.p0-is-not-a-draggable-curve-control-point', { p0: label }))
  }
}

/* ─────────────────────────── 状态 / 面板文案 ─────────────────────────── */

/** 状态栏文案（唯一口径）：`控制点：开` / `控制点：关`。 */
export function formatControlPointState(enabled) {
  return enabled === true ? t('cad3d.controlpoints.control-points-on') : t('cad3d.controlpoints.control-points-off')
}

/** 对象选择 id 列表（兼容旧快照的 selectedId）。 */
function selectionIdsOf(state) {
  if (Array.isArray(state?.selectedIds)) {
    return state.selectedIds.filter((id) => typeof id === 'string' && id !== '')
  }
  if (typeof state?.selectedId === 'string' && state.selectedId !== '') return [state.selectedId]
  return []
}

/**
 * 面板/状态读的控制点摘要：对象数、组数、点数、能否增删与原因。
 *
 * 只统计**显示中**的对象（隐藏/锁定不显示控制点，也不参与计数）。
 *
 * @param {object} document
 * @param {string[]} selectedIds
 * @param {boolean} enabled
 * @param {{curveId:string, groupIndex:number, pointIndex:number}|null} [controlPointSelection]
 * @param {Array<{curveId:string, groupIndex:number, pointIndex:number}>|null} [selectionSet]
 */
export function controlPointPanelInfo(
  document,
  selectedIds,
  enabled,
  controlPointSelection = null,
  selectionSet = null,
) {
  const entries = Array.isArray(selectionSet)
    ? selectionSet.filter(
        (entry) =>
          isRecord(entry) &&
          typeof entry.curveId === 'string' &&
          Number.isInteger(entry.groupIndex) &&
          Number.isInteger(entry.pointIndex),
      )
    : []
  const base = {
    enabled: enabled === true,
    text: formatControlPointState(enabled === true),
    detail: '',
    objectIds: [],
    objectCount: 0,
    groupCount: 0,
    pointCount: 0,
    editable: false,
    reason: '',
    groupRows: [],
    focus: null,
    selected: null,
    selectedCount: entries.length,
    selectedCurveCount: new Set(entries.map((entry) => entry.curveId)).size,
    selection: entries.map((entry) => ({ ...entry })),
    modeHint: '',
  }
  if (enabled !== true) {
    return {
      ...base,
      detail: t('cad3d.controlpoints.control-point-mode-is-off-the-show-control'),
      modeHint: t('cad3d.controlpoints.toggle-with-the-show-control-points-hide'),
    }
  }
  const focus = controlPointFocus(document, selectedIds, controlPointSelection)
  const ids = controlPointFocusObjectIds(
    document,
    selectedIds,
    controlPointSelection,
    entries,
  )
  const objectIds = []
  const groupRows = []
  const pointIdSet = new Set()
  let virtualPointCount = 0
  let editable = true
  const reasons = []
  for (const objectId of ids) {
    const object = findObject(document, objectId)
    if (object === undefined) continue
    if (!isObjectVisible(document, object) || isObjectLocked(document, object)) continue
    const info = groupsOfObject(document, object, 0)
    objectIds.push(objectId)
    if (info.editable !== true) {
      editable = false
      if (info.reason !== '' && !reasons.includes(info.reason)) reasons.push(info.reason)
    }
    for (const group of info.groups) {
      groupRows.push({
        objectId,
        label: group.label,
        kind: group.kind,
        pointCount: group.pointCount ?? group.pointIds.length,
        readOnly: group.readOnly === true,
        note: group.note ?? '',
        virtual: group.virtual === true,
      })
      if (group.virtual === true) virtualPointCount += group.pointCount ?? 0
      for (const pointId of group.pointIds) pointIdSet.add(pointId)
    }
  }
  if (objectIds.length === 0) {
    return {
      ...base,
      detail: t('cad3d.controlpoints.control-point-mode-is-on-but-the-current'),
      modeHint: t('cad3d.controlpoints.pick-a-curve-surface-or-select-its-control'),
      focus: focus.ok === true ? { objectId: focus.objectId, groupIndex: focus.groupIndex } : null,
    }
  }
  const groupCount = groupRows.length
  const pointCount = pointIdSet.size + virtualPointCount
  const reason = reasons.join('；')
  const text =
    t('cad3d.controlpoints.control-points-on-p0-objects-p1-groups-p2-points', { p0: objectIds.length, p1: groupCount, p2: pointCount }) +
    (editable ? t('cad3d.panel.editable') : t('cad3d.controlpoints.read-only'))
  const focusText =
    focus.ok === true && focus.groups.length > 0
      ? t('cad3d.controlpoints.current-group-p0-p1-p2', { p0: focus.group.label, p1: focus.groupIndex + 1, p2: focus.groups.length })
      : ''
  const selected = controlPointSelectionInfo(focus, document)
  const multi = base.selectedCount > 1
  const selectedText = multi
    ? t('cad3d.controlpoints.p0-control-points-selected-p1-curves', { p0: base.selectedCount, p1: base.selectedCurveCount })
    : selected === null
      ? ''
      : t('cad3d.controlpoints.p0-p1-control-points-selected', { p0: selected.ordinal, p1: selected.total })
  return {
    ...base,
    text,
    detail:
      `${text}${reason === '' ? '' : t('cad3d.controlpoints.read-only-reason-p0', { p0: reason })}` +
      `${focusText === '' ? '' : `；${focusText}`}` +
      `${selectedText === '' ? '' : `；${selectedText}`}`,
    objectIds,
    objectCount: objectIds.length,
    groupCount,
    pointCount,
    editable,
    reason,
    groupRows,
    focus: focus.ok === true ? { objectId: focus.objectId, groupIndex: focus.groupIndex } : null,
    selected,
    modeHint: '',
  }
}

/**
 * 选中控制点的序号/坐标：状态栏显示 `控制点 i/N`、面板显示坐标。
 *
 * i 是**整条曲线**的扁平序号（跨组累加），N 是该曲线全部控制点数；只选对象
 * 没选具体控制点时返回 null。
 */
function controlPointSelectionInfo(focus, document) {
  if (focus?.ok !== true || focus.pointIndex === null || focus.pointIndex === undefined) {
    return null
  }
  let ordinal = 0
  let total = 0
  for (let groupIndex = 0; groupIndex < focus.groups.length; groupIndex += 1) {
    const count = focus.groups[groupIndex].pointCount ?? 0
    if (groupIndex < focus.groupIndex) ordinal += count
    total += count
  }
  if (focus.groupIndex >= 0) ordinal += focus.pointIndex + 1
  const position =
    focus.point !== null && focus.point !== undefined
      ? [...focus.point.position]
      : focus.pointId !== null && focus.pointId !== undefined
        ? resolvePointPosition(document, focus.pointId) ?? null
        : null
  return {
    curveId: focus.objectId,
    groupIndex: focus.groupIndex,
    pointIndex: focus.pointIndex,
    ordinal,
    total,
    position,
    label: focus.point?.label ?? focus.group.label,
    kind: focus.point?.kind ?? 'point',
  }
}

/** 状态栏文案：多选显示数量，单点显示 `控制点 i/N`，否则沿用开关状态。 */
export function formatControlPointFocusText(panelInfo) {
  if (Number.isInteger(panelInfo?.selectedCount) && panelInfo.selectedCount > 1) {
    return t('cad3d.controlpoints.p0-control-points', { p0: panelInfo.selectedCount })
  }
  if (panelInfo?.selected !== null && panelInfo?.selected !== undefined) {
    return t('cad3d.controlpoints.control-points-p0-p1', { p0: panelInfo.selected.ordinal, p1: panelInfo.selected.total })
  }
  return formatControlPointState(panelInfo?.enabled === true)
}

/** 从会话 state 直接读面板摘要（面板/验收同一入口）。 */
export function controlPointPanelInfoFromState(state, enabled) {
  return controlPointPanelInfo(
    state?.document ?? null,
    selectionIdsOf(state),
    enabled === true,
    state?.controlPointSelection ?? null,
    state?.controlPointSelectionSet ?? null,
  )
}

/**
 * 控制点模式状态：极小的事件源（get/setEnabled/toggle/subscribe），不碰 DOM。
 *
 * 视口订阅它重绘控制网，状态栏/面板订阅它刷新文案；文档与选择仍以
 * `geoSession` 为唯一事实来源，这里只存一个布尔开关。
 */
export function createControlPointState(initial = false) {
  let enabled = initial === true
  const listeners = new Set()
  const get = () => ({ enabled })
  const emit = () => {
    const value = get()
    for (const listener of [...listeners]) {
      try {
        listener(value)
      } catch {
        // 订阅者异常不能打断其它订阅者/命令流程。
      }
    }
  }
  const setEnabled = (next) => {
    const value = next === true
    if (value === enabled) return get()
    enabled = value
    emit()
    return get()
  }
  const toggle = () => setEnabled(!enabled)
  const subscribe = (listener) => {
    if (typeof listener !== 'function') return () => {}
    listeners.add(listener)
    return () => listeners.delete(listener)
  }
  return { get, setEnabled, toggle, subscribe }
}
