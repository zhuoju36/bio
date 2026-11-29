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

import { findObject, isObjectLocked, isObjectVisible } from './geo-model.js'
import { predictCreatedIds } from './geo-transform.js'

/** 源链递归深度上限：合法文档无环，这里只兜底手改坏的文档。 */
const MAX_SOURCE_DEPTH = 32

/** 曲线/曲面 kind → 中文名（错误原文用，避免在 UI 层再维护一份）。 */
const KIND_LABELS = Object.freeze({
  point: '点',
  line: '直线',
  polyline: '多段线',
  circle: '圆',
  arc: '弧',
  ellipse: '椭圆',
  spline: '样条',
  'nurbs-curve': 'NURBS 曲线',
  'trimmed-curve': '修剪曲线',
  'offset-curve': '偏移曲线',
  'planar-surface': '矩形面',
  'extrude-surface': '拉伸面',
  'revolve-surface': '旋转面',
  'loft-surface': '放样面',
  'sweep-surface': '扫掠面',
  'patch-surface': 'patch 面',
  mesh: '网格',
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
  const group = {
    label,
    pointIds: Array.isArray(pointIds)
      ? pointIds.filter((id) => typeof id === 'string' && id !== '')
      : [],
    kind,
    connect: extra.connect !== false,
    closed: extra.closed === true,
  }
  if (typeof extra.note === 'string' && extra.note !== '') group.note = extra.note
  if (extra.readOnly === true) group.readOnly = true
  if (typeof extra.sourceId === 'string' && extra.sourceId !== '') group.sourceId = extra.sourceId
  return group
}

/** 曲线族 kind：v3 起这些对象的几何点自带坐标。 */
const COORDINATE_CURVE_KINDS = [
  'line',
  'polyline',
  'circle',
  'arc',
  'ellipse',
  'spline',
  'nurbs-curve',
]

/** v3 曲线自带坐标时，控制点编辑（虚拟控制点）下一批接入。 */
export const CURVE_COORDINATE_CONTROLPOINT_REASON =
  '曲线已改为自带坐标（schema v3）：控制点编辑（虚拟控制点显示/拖拽）下一批接入；' +
  '本轮不伪造点引用，也不显示可编辑控制点。'

/**
 * 曲线对象的几何点是否是 v3 坐标（数组）而不是点 id（字符串）。
 *
 * 只用于控制点命令的“可读原因”判断：v3 曲线没有可引用的 point，控制点模式
 * 不能假装它有一组 pt-N。曲面/注释仍引用点，不受影响。
 */
function hasCoordinateCurvePoints(object) {
  if (!COORDINATE_CURVE_KINDS.includes(object?.kind)) return false
  switch (object.kind) {
    case 'line':
      return Array.isArray(object.start) || Array.isArray(object.end)
    case 'polyline':
      return Array.isArray(object.points) && object.points.some((entry) => Array.isArray(entry))
    case 'circle':
    case 'ellipse':
      return Array.isArray(object.center)
    case 'arc':
      return (
        Array.isArray(object.start) ||
        Array.isArray(object.through) ||
        Array.isArray(object.end)
      )
    case 'spline':
      return (
        Array.isArray(object.fitPoints) &&
        object.fitPoints.some((entry) => Array.isArray(entry))
      )
    case 'nurbs-curve':
      return (
        Array.isArray(object.controlPoints) &&
        object.controlPoints.some((entry) => Array.isArray(entry))
      )
    default:
      return false
  }
}

/** 单个对象的所有点引用（不含 trimmed/offset 的曲线来源，它不是点）。 */
function directPointRefs(object) {
  switch (object?.kind) {
    case 'line':
      return [object.start, object.end].filter((id) => typeof id === 'string')
    case 'polyline':
      return Array.isArray(object.points) ? object.points : []
    case 'circle':
    case 'ellipse':
      return typeof object.center === 'string' ? [object.center] : []
    case 'arc':
      return [object.start, object.through, object.end].filter((id) => typeof id === 'string')
    case 'spline':
      return Array.isArray(object.fitPoints) ? object.fitPoints : []
    case 'nurbs-curve':
      return Array.isArray(object.controlPoints) ? object.controlPoints : []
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
    return { groups: [], editable: false, reason: '几何文档尚未加载。' }
  }
  const object = findObject(document, objectId)
  if (object === undefined) {
    return { groups: [], editable: false, reason: `未找到几何对象 ${String(objectId)}。` }
  }
  return groupsOfObject(document, object, 0)
}

function groupsOfObject(document, object, depth) {
  if (hasCoordinateCurvePoints(object)) {
    // P231/v3：曲线自带坐标，控制点模式需要“虚拟控制点”显示；本轮暂缓，
    // 给出可读原因而不是把坐标数组伪造成 pt-N 引用。
    return {
      groups: [],
      editable: false,
      reason: CURVE_COORDINATE_CONTROLPOINT_REASON,
    }
  }
  switch (object.kind) {
    case 'point':
      return {
        groups: [],
        editable: false,
        reason: '点对象本身就是控制点，没有额外的控制点组。',
      }
    case 'line':
      return {
        groups: [makeGroup('端点', [object.start, object.end], 'curve')],
        editable: false,
        reason: '直线只有起点/终点两个端点，不能增删控制点。',
      }
    case 'polyline':
      return {
        groups: [
          makeGroup('顶点', object.points, 'curve', { closed: object.closed === true }),
        ],
        editable: true,
        reason: '',
      }
    case 'circle':
      return {
        groups: [
          makeGroup('圆心', [object.center], 'curve', {
            connect: false,
            note: '圆心是圆唯一的点引用；半径不是控制点，本阶段不可增删。',
          }),
        ],
        editable: false,
        reason: '圆只有圆心一个点引用，半径不是控制点；增删控制点需要真 NURBS（阶段 B）。',
      }
    case 'arc':
      return {
        groups: [
          makeGroup('起点 / 经过点 / 终点', [object.start, object.through, object.end], 'curve', {
            connect: false,
            note: '三点弧由起点、经过点、终点定义，它们不是 NURBS 控制点。',
          }),
        ],
        editable: false,
        reason: '三点弧由起点/经过点/终点定义，没有可增删的 NURBS 控制点（阶段 B）。',
      }
    case 'ellipse':
      return {
        groups: [
          makeGroup('圆心', [object.center], 'curve', {
            connect: false,
            note: '圆心是椭圆唯一的点引用；长短半轴不是控制点，本阶段不可增删。',
          }),
        ],
        editable: false,
        reason: '椭圆只有圆心一个点引用，半轴不是控制点；增删控制点需要真 NURBS（阶段 B）。',
      }
    case 'spline':
      return {
        groups: [
          makeGroup('拟合点', object.fitPoints, 'curve', { closed: object.closed === true }),
        ],
        editable: true,
        reason: '',
      }
    case 'nurbs-curve':
      return {
        groups: [
          makeGroup('极点', object.controlPoints, 'curve', {
            closed: object.periodic === true,
            note:
              '极点是点引用，拖动极点（点对象）会直接改变曲线；增删极点必须走「节点插入/删除」命令并同步重算 knots/mults。',
          }),
        ],
        // 极点不是独立拓扑：增减一个极点必须重算 knots/mults（节点插入/删除），
        // 否则曲线形状与节点域都会变。控制点模式只拖拽/选点，增删走曲线页命令。
        editable: false,
        reason:
          'NURBS 曲线不能在控制点模式直接增删极点：极点增删由「节点插入/删除」命令完成（同步重算 knots/mults）；这里可拖拽已有极点或改权重。',
      }
    case 'trimmed-curve':
    case 'offset-curve': {
      if (depth >= MAX_SOURCE_DEPTH) {
        return {
          groups: [],
          editable: false,
          reason: `${kindLabel(object.kind)} 的源链太深或存在环，无法解析控制点。`,
        }
      }
      const source = findObject(document, object.source)
      if (source === undefined) {
        return {
          groups: [],
          editable: false,
          reason: `${kindLabel(object.kind)} 的源曲线 ${String(object.source)} 不存在，控制点无法解析。`,
        }
      }
      const sourceInfo = groupsOfObject(document, source, depth + 1)
      return {
        groups: sourceInfo.groups.map((group) =>
          makeGroup(`${group.label}（源 ${source.id}）`, group.pointIds, group.kind, {
            connect: group.connect,
            closed: group.closed,
            note: group.note,
            readOnly: true,
            sourceId: source.id,
          }),
        ),
        editable: false,
        reason: `${kindLabel(object.kind)} 只显示源链控制点（只读）；增删请直接编辑源曲线 ${source.id}。`,
      }
    }
    case 'planar-surface':
      return {
        groups: [
          makeGroup('原点 / U / V', [object.origin, object.u, object.v], 'boundary', {
            note: '第 4 角 origin+u+v 是虚拟点，不参与控制点增删。',
          }),
        ],
        editable: false,
        reason: '矩形面只有原点/U/V 三个点，第 4 角是虚拟点；增删控制点需要真 NURBS（阶段 B）。',
      }
    case 'extrude-surface':
    case 'revolve-surface':
      return {
        groups: [
          makeGroup('轮廓点', object.profile, 'profile', { closed: true }),
        ],
        editable: true,
        reason: '',
      }
    case 'loft-surface': {
      const sections = Array.isArray(object.sections) ? object.sections : []
      return {
        groups: sections.map((section, index) =>
          makeGroup(`截面 ${index + 1}`, section, 'section', { closed: true }),
        ),
        editable: true,
        reason: '',
      }
    }
    case 'sweep-surface':
      return {
        groups: [
          makeGroup('轮廓点', object.profile, 'profile', { closed: true }),
          makeGroup('路径点', object.path, 'path'),
        ],
        editable: true,
        reason: '',
      }
    case 'patch-surface': {
      const boundaries = Array.isArray(object.boundaries) ? object.boundaries : []
      return {
        groups: boundaries.map((boundary, index) =>
          makeGroup(`边界 ${index + 1}`, boundary, 'boundary'),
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
          '网格顶点太多，本阶段不提供网格控制点；请用减面/重网格工具，真 NURBS 控制点留阶段 B。',
      }
    default:
      return {
        groups: [],
        editable: false,
        reason: `对象类型 ${String(object.kind)} 不支持控制点。`,
      }
  }
}

/**
 * 控制网线段：曲线是控制多边形；曲面先画各组的组内折线，再在**等点数**时
 * 把相邻组的对应点连起来（放样截面之间、patch 边界之间的“网”）。
 *
 * @param {object} document
 * @param {string} objectId
 * @returns {Array<[[number,number,number],[number,number,number]]>}
 */
export function controlNetSegments(document, objectId) {
  const info = controlPointGroups(document, objectId)
  const coords = info.groups.map((group) =>
    group.pointIds.map((id) => resolvePointPosition(document, id)),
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
    const length = info.groups[0].pointIds.length
    const equalCounts =
      length > 0 && info.groups.every((group) => group.pointIds.length === length)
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
 */
export function controlPointFocus(document, selectedIds) {
  if (!isRecord(document) || !Array.isArray(document.objects)) {
    return { ok: false, reason: '几何文档尚未加载。' }
  }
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
    return { ok: false, reason: '先选中曲线/曲面（或它的控制点）。' }
  }
  const group = focus.groups[focus.groupIndex]
  if (group === undefined) {
    return {
      ok: false,
      reason:
        focus.reason !== undefined && focus.reason !== ''
          ? focus.reason
          : `${kindLabel(focus.object.kind)} ${focus.object.id} 没有控制点组。`,
    }
  }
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
    pointIndex: focus.pointIndex,
    pointId: focus.pointId,
  }
}

/**
 * 控制点模式要绘制/统计的对象 id：选中的非点对象 + 引用了选中点的对象。
 *
 * 后者是“单击控制点后曲线仍显示控制网”的关键：单击控制点会把选择换成
 * 底层点对象，曲线本身不在选择里了，但它仍引用这个点，控制网不能消失。
 */
export function controlPointFocusObjectIds(document, selectedIds) {
  if (!isRecord(document) || !Array.isArray(document.objects)) return []
  const ids = Array.isArray(selectedIds)
    ? selectedIds.filter((id) => typeof id === 'string' && id !== '')
    : []
  const found = new Set()
  const selectedPoints = new Set()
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
    return fail('几何文档尚未加载。')
  }
  const object = findObject(document, objectId)
  if (object === undefined) return fail(`未找到几何对象 ${String(objectId)}。`)
  const info = groupsOfObject(document, object, 0)
  if (info.groups.length === 0) {
    return fail(info.reason || `${kindLabel(object.kind)} 没有控制点组。`)
  }
  if (info.editable !== true) {
    return fail(info.reason || `${kindLabel(object.kind)} 不支持增删控制点。`)
  }
  if (!Number.isInteger(groupIndex) || groupIndex < 0 || groupIndex >= info.groups.length) {
    return fail(`控制点组序号 ${String(groupIndex)} 超出范围（共 ${info.groups.length} 组）。`)
  }
  const group = info.groups[groupIndex]
  if (group.readOnly === true) return fail('源曲线控制点只读，请直接编辑源曲线。')
  if (!Number.isInteger(afterIndex)) return fail('相邻控制点序号必须是整数。')
  const length = group.pointIds.length
  if (length < 2) return fail('控制点不足 2 个，无法插入。')
  if (afterIndex < 0 || afterIndex >= length) {
    return fail(`相邻控制点序号 ${afterIndex} 超出范围（0..${length - 1}）。`)
  }
  const closed = group.closed === true
  if (!closed && afterIndex >= length - 1) {
    return fail('所选的相邻点是最后一个点，后面没有可插入的线段；请选择它前面的点。')
  }
  const nextIndex = (afterIndex + 1) % length

  /** 需要插点的组：放样是全部截面，其它只动目标组。 */
  const targets =
    object.kind === 'loft-surface'
      ? info.groups.map((section, index) => ({ group: section, index }))
      : [{ group, index: groupIndex }]

  if (object.kind === 'loft-surface') {
    const sections = Array.isArray(object.sections) ? object.sections : []
    if (sections.length !== info.groups.length) {
      return fail('放样截面数据不完整，无法同步插入控制点。')
    }
    if (sections.some((section) => !Array.isArray(section) || section.length !== length)) {
      return fail('放样各截面点数不一致，无法按同一序号插入（先修复放样截面）。')
    }
  }

  const createPoints = []
  for (const target of targets) {
    const pointIds = target.group.pointIds
    const a = resolvePointPosition(document, pointIds[afterIndex])
    const b = resolvePointPosition(document, pointIds[nextIndex])
    if (a === undefined || b === undefined) {
      return fail(
        `控制点 ${pointIds[afterIndex]} / ${pointIds[nextIndex]} 缺少点坐标，无法计算插入位置。`,
      )
    }
    createPoints.push(midpoint(a, b))
  }

  const expectedPointIds = predictCreatedIds(
    document,
    createPoints.map(() => 'point'),
  )
  if (expectedPointIds.length !== createPoints.length) {
    return fail('无法按文档计数器预测新控制点 id，请刷新文档后重试。')
  }

  const insertIndex = afterIndex + 1
  let patch = null
  switch (object.kind) {
    case 'polyline':
      patch = { points: insertAt(object.points, insertIndex, expectedPointIds[0]) }
      break
    case 'spline':
      patch = { fitPoints: insertAt(object.fitPoints, insertIndex, expectedPointIds[0]) }
      break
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
      return fail(`${kindLabel(object.kind)} 不支持插入控制点。`)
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

/** 删除后允许的最小点数：开放折线/样条/路径 2，闭合轮廓/截面 3，patch 边 2。 */
function minimumPointCount(object, group) {
  switch (object.kind) {
    case 'polyline':
    case 'spline':
      return group.closed === true ? 3 : 2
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
    return fail('几何文档尚未加载。')
  }
  const object = findObject(document, objectId)
  if (object === undefined) return fail(`未找到几何对象 ${String(objectId)}。`)
  const info = groupsOfObject(document, object, 0)
  if (info.groups.length === 0) {
    return fail(info.reason || `${kindLabel(object.kind)} 没有控制点组。`)
  }
  if (info.editable !== true) {
    return fail(info.reason || `${kindLabel(object.kind)} 不支持增删控制点。`)
  }
  if (!Number.isInteger(groupIndex) || groupIndex < 0 || groupIndex >= info.groups.length) {
    return fail(`控制点组序号 ${String(groupIndex)} 超出范围（共 ${info.groups.length} 组）。`)
  }
  const group = info.groups[groupIndex]
  if (group.readOnly === true) return fail('源曲线控制点只读，请直接编辑源曲线。')
  if (!Number.isInteger(pointIndex) || pointIndex < 0 || pointIndex >= group.pointIds.length) {
    return fail(
      `控制点序号 ${String(pointIndex)} 超出范围（0..${Math.max(group.pointIds.length - 1, 0)}）。`,
    )
  }

  const affectedGroups =
    object.kind === 'loft-surface'
      ? info.groups.map((section) => ({ group: section }))
      : [{ group }]
  if (object.kind === 'loft-surface') {
    const sections = Array.isArray(object.sections) ? object.sections : []
    if (sections.length !== info.groups.length) {
      return fail('放样截面数据不完整，无法同步删除控制点。')
    }
    if (sections.some((section) => !Array.isArray(section))) {
      return fail('放样截面数据不完整，无法同步删除控制点。')
    }
    if (sections.some((section) => section.length !== group.pointIds.length)) {
      return fail('放样各截面点数不一致，无法按同一序号删除（先修复放样截面）。')
    }
  }
  for (const affected of affectedGroups) {
    if (affected.group.pointIds.length - 1 < minimumPointCount(object, affected.group)) {
      const closed = affected.group.closed === true
      return fail(
        `${affected.group.label} 删除后只剩 ${affected.group.pointIds.length - 1} 个控制点，` +
          `低于最小值 ${minimumPointCount(object, affected.group)}（${closed ? '闭合轮廓至少 3 点' : '至少 2 点'}）。`,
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
    case 'polyline':
      patch = { points: removeAt(object.points, pointIndex) }
      break
    case 'spline':
      patch = { fitPoints: removeAt(object.fitPoints, pointIndex) }
      break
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
      return fail(`${kindLabel(object.kind)} 不支持删除控制点。`)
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

/* ─────────────────────────── 状态 / 面板文案 ─────────────────────────── */

/** 状态栏文案（唯一口径）：`控制点：开` / `控制点：关`。 */
export function formatControlPointState(enabled) {
  return enabled === true ? '控制点：开' : '控制点：关'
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
 */
export function controlPointPanelInfo(document, selectedIds, enabled) {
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
    modeHint: '',
  }
  if (enabled !== true) {
    return {
      ...base,
      detail: '控制点模式关闭：命令「打开控制点」显示选中对象的控制点。',
      modeHint: '命令「打开控制点 / 关闭控制点」切换；插入/删除需先选中对象或控制点。',
    }
  }
  const focus = controlPointFocus(document, selectedIds)
  const ids = controlPointFocusObjectIds(document, selectedIds)
  const objectIds = []
  const groupRows = []
  const pointIdSet = new Set()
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
        pointCount: group.pointIds.length,
        readOnly: group.readOnly === true,
        note: group.note ?? '',
      })
      for (const pointId of group.pointIds) pointIdSet.add(pointId)
    }
  }
  if (objectIds.length === 0) {
    return {
      ...base,
      detail: '控制点模式已开启，但当前选择里没有可显示控制点的曲线/曲面（隐藏/锁定对象不显示）。',
      modeHint: '点选一条曲线/曲面，或先选中它的控制点。',
      focus: focus.ok === true ? { objectId: focus.objectId, groupIndex: focus.groupIndex } : null,
    }
  }
  const groupCount = groupRows.length
  const pointCount = pointIdSet.size
  const reason = reasons.join('；')
  const text =
    `控制点：开 · ${objectIds.length} 对象 / ${groupCount} 组 / ${pointCount} 点 · ` +
    (editable ? '可增删' : '不可增删')
  const focusText =
    focus.ok === true && focus.groups.length > 0
      ? `当前组：${focus.group.label}（第 ${focus.groupIndex + 1} / ${focus.groups.length} 组）`
      : ''
  return {
    ...base,
    text,
    detail:
      `${text}${reason === '' ? '' : `；不可增删原因：${reason}`}` +
      `${focusText === '' ? '' : `；${focusText}`}`,
    objectIds,
    objectCount: objectIds.length,
    groupCount,
    pointCount,
    editable,
    reason,
    groupRows,
    focus: focus.ok === true ? { objectId: focus.objectId, groupIndex: focus.groupIndex } : null,
    modeHint: '',
  }
}

/** 从会话 state 直接读面板摘要（面板/验收同一入口）。 */
export function controlPointPanelInfoFromState(state, enabled) {
  return controlPointPanelInfo(state?.document ?? null, selectionIdsOf(state), enabled === true)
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
