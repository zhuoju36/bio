/**
 * 几何变换的**纯函数层**（M7）：选中一组对象 + 一个变换 → 一批 `{id, patch}`。
 *
 * 为什么是“一批 patch”而不是逐条 update：服务端 `POST /api/geo/update/batch`
 * 把整批写成一条 undo，一次移动/旋转/缩放/复制因此只占一步历史（见
 * `GeoStore.updateObjects`）。本文件不碰 DOM/three、不发请求，Node 单测直接断言
 * 补丁内容。
 *
 * ## 变换规则：点对象是唯一真值，引用对象只改“自己的几何字段”
 *
 * 文档模型里 line/polyline/弧/矩形面/生成曲面**没有坐标字段**，几何全部通过
 * `pt-N` 引用表达；圆/椭圆/网格则有自身字段。因此规则固定为：
 *
 * 1. 选中对象引用到的**点对象**（以及选中的点）构成“待移动点集”，每个点只
 *    生成一条 `{point:...}` 补丁——同一批里绝不会把同一个点移动两次；
 * 2. 圆/椭圆：点集已经移动圆心，这里再改**非坐标字段**（旋转后的法向、椭圆
 *    转轴角、缩放后的半径）；移动不产生额外补丁；
 * 3. 拉伸面的 `vector`、旋转面的 `axisOrigin/axisDirection` 是自由向量/坐标，
 *    不在点引用里，按旋转/缩放单独变换；
 * 4. 网格没有点引用，直接重编码顶点（法向随旋转；等比缩放/平移保持方向，
 *    轴向非等比缩放按逆转置矩阵重算法向）；
 * 5. trimmed/offset 曲线没有自身几何，只通过 `source` 链的点移动——因此
 *    “移动修剪曲线”会连带移动源曲线（文档模型没有独立的 trim 几何，宁可
 *    如实移动源，也不伪造一个不存在的偏移量）。这是本实现的明确取舍。
 *
 * 共享点的副作用同样来自模型本身：两条线共用一个端点时，移动这个点会同时
 * 移动两条线。这与既有“移动点”命令一致，不在这里偷偷拆点（拆点需要新建
 * 点再改引用，会产生第二条历史，破坏“一条 undo”的契约）。
 *
 * ## 复制
 *
 * 复制必须生成**新的点对象**（线/圆的坐标都来自点引用），因此一次复制是
 * `POST /api/geo/objects/batch`：点 + 被复制对象一起提交，一条 undo。批内引用
 * 需要新 id，而 create 接口不接受客户端指定 id——这里按文档 `counters` 预测
 * `createObjects` 的确定性编号（前缀 + 计数器 + 1，与 `nextGeoObjectId` 同规则），
 * 并在响应回来后由调用方核对（不一致就 undo 报告，见 `index.js` 的复制动作）。
 *
 * 复制的支撑对象（被引用的点、trimmed/offset 的来源链）一起复制并平移，否则
 * 副本会落回原位置或引用原对象；新对象一律进入**当前图层**（create 的契约），
 * 需要保持原图层时用「移到图层…」。
 */

import {
  decodeMeshGeometry,
  encodeMeshGeometry,
  findObject,
  isArchDocument,
  isObjectLocked,
  isObjectVisible,
  objectOutline,
  planeBasis,
} from './geo-model.js'

/** 曲线来源链的递归深度上限：合法文档无环，这里只兜底手改坏的文档。 */
const MAX_CHAIN_DEPTH = 32

/** 变换后坐标保留 9 位小数：消掉浮点噪声（如 1.0000000000000002），不改精度口径。 */
const COORD_DIGITS = 9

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

function round(value) {
  return Number(value.toFixed(COORD_DIGITS))
}

function roundPoint(point) {
  return [round(point[0]), round(point[1]), round(point[2])]
}

function add(a, b) {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}

function subtract(a, b) {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

function multiply(vector, factor) {
  return [vector[0] * factor, vector[1] * factor, vector[2] * factor]
}

function dot(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

function cross(a, b) {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ]
}

/** 单位化；零向量返回 undefined（调用方按“字段缺失，不改”处理）。 */
function normalize(vector) {
  const length = Math.hypot(vector[0], vector[1], vector[2])
  if (!(length > 0)) return undefined
  return [vector[0] / length, vector[1] / length, vector[2] / length]
}

/**
 * 旋转向量（罗德里格斯公式）。`axis` 必须是单位向量——由 {@link normalizeTransformOp}
 * 保证，纯函数测试也按这个前提调用。
 */
function rotateAboutAxis(vector, axis, angle) {
  const cos = Math.cos(angle)
  const sin = Math.sin(angle)
  return add(
    add(multiply(vector, cos), multiply(cross(axis, vector), sin)),
    multiply(axis, dot(axis, vector) * (1 - cos)),
  )
}

function fail(message) {
  return { ok: false, message }
}

/**
 * 校验并归一化变换参数。
 *
 * 返回新的 op（不修改入参）：`axis` 单位化、`center`/`delta` 复制成新数组。
 * 非法值给可读原因而不是抛异常（对话框与视口拖拽都直接用它的 message）。
 *
 * @param {object} op
 * @returns {{ok:true, op:object}|{ok:false, message:string}}
 */
export function normalizeTransformOp(op) {
  if (!isRecord(op)) return fail('变换参数必须是对象。')
  if (op.kind === 'move') {
    if (!isVec3(op.delta)) return fail('移动需要三个有限数字 [dx, dy, dz]（米）。')
    return { ok: true, op: { kind: 'move', delta: [op.delta[0], op.delta[1], op.delta[2]] } }
  }
  if (op.kind === 'rotate') {
    if (!Number.isFinite(op.angle)) return fail('旋转需要有限的角度（弧度）。')
    const axis = isVec3(op.axis) ? normalize(op.axis) : undefined
    if (axis === undefined) return fail('旋转轴必须是三个有限数字组成的非零向量。')
    if (!isVec3(op.center)) return fail('旋转需要有限数字组成的中心点 [x, y, z]。')
    return {
      ok: true,
      op: {
        kind: 'rotate',
        angle: op.angle,
        axis,
        center: [op.center[0], op.center[1], op.center[2]],
      },
    }
  }
  if (op.kind === 'scale') {
    // 契约字段是 factor；Gumball 请求里也可能写成 scale，两种都收，避免
    // 调用方为了一个别名在客户端多包一层。
    const factor = Number.isFinite(op.factor) ? op.factor : op.scale
    if (!Number.isFinite(factor) || !(factor > 0)) {
      return fail('缩放系数必须是大于 0 的有限数字。')
    }
    if (!isVec3(op.center)) return fail('缩放需要有限数字组成的中心点 [x, y, z]。')
    // axis 缺省 = 等比缩放（对话框/旧调用口径）；给了就必须是非零有限向量。
    // Gumball 第二版的轴向缩放手柄走这条可选路径。
    let axis
    if (op.axis !== undefined) {
      axis = isVec3(op.axis) ? normalize(op.axis) : undefined
      if (axis === undefined) return fail('缩放轴必须是三个有限数字组成的非零向量。')
    }
    const normalized = {
      kind: 'scale',
      factor,
      center: [op.center[0], op.center[1], op.center[2]],
    }
    if (axis !== undefined) normalized.axis = axis
    return { ok: true, op: normalized }
  }
  return fail(`未知的变换类型：${String(op.kind)}；只支持 move / rotate / scale。`)
}

/**
 * 变换一个世界坐标点（米）。
 *
 * 缩放的 `axis` 可选：缺省是等比缩放；给了轴就只缩放该轴分量（轴向缩放），
 * 其余分量保持——Gumball 拖单轴缩放手柄的语义。
 *
 * @param {readonly number[]} point
 * @param {object} op 已归一化的 op（见 {@link normalizeTransformOp}）
 * @returns {number[]|null}
 */
export function transformPoint(point, op) {
  if (!isVec3(point) || !isRecord(op)) return null
  if (op.kind === 'move') return roundPoint(add(point, op.delta))
  if (op.kind === 'rotate' && isVec3(op.center) && isVec3(op.axis)) {
    return roundPoint(add(op.center, rotateAboutAxis(subtract(point, op.center), op.axis, op.angle)))
  }
  if (op.kind === 'scale' && isVec3(op.center)) {
    const offset = subtract(point, op.center)
    if (isVec3(op.axis)) {
      const parallel = dot(offset, op.axis)
      const scaledParallel = multiply(op.axis, parallel * op.factor)
      const perpendicular = subtract(offset, multiply(op.axis, parallel))
      return roundPoint(add(op.center, add(scaledParallel, perpendicular)))
    }
    return roundPoint(add(op.center, multiply(offset, op.factor)))
  }
  return null
}

/** 变换一个方向/自由向量（不平移；旋转用单位轴，缩放按系数/轴向）。 */
export function transformVector(vector, op) {
  if (!isVec3(vector) || !isRecord(op)) return null
  if (op.kind === 'move') return [vector[0], vector[1], vector[2]]
  if (op.kind === 'rotate' && isVec3(op.axis)) {
    return rotateAboutAxis(vector, op.axis, op.angle)
  }
  if (op.kind === 'scale') {
    if (!isVec3(op.axis)) return multiply(vector, op.factor)
    const parallel = dot(vector, op.axis)
    return add(
      multiply(op.axis, parallel * op.factor),
      subtract(vector, multiply(op.axis, parallel)),
    )
  }
  return null
}

/** 选中对象的可见几何包围盒（点/曲线采样/面角点/网格包围盒）；空选择或坏文档返回 null。 */
export function selectionBounds(document, ids) {
  if (!isArchDocument(document) || !Array.isArray(ids) || ids.length === 0) return null
  let minX = Infinity
  let minY = Infinity
  let minZ = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let maxZ = -Infinity
  let found = false
  const include = (point) => {
    found = true
    if (point[0] < minX) minX = point[0]
    if (point[1] < minY) minY = point[1]
    if (point[2] < minZ) minZ = point[2]
    if (point[0] > maxX) maxX = point[0]
    if (point[1] > maxY) maxY = point[1]
    if (point[2] > maxZ) maxZ = point[2]
  }
  for (const id of ids) {
    const object = findObject(document, id)
    if (object === undefined) continue
    const outline = objectOutline(document, object)
    if (outline === null) continue
    for (const point of outline.points) include(point)
  }
  if (!found) return null
  return { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] }
}

/** 选中包围盒中心（Gumball 位置、旋转/缩放中心）；空选择/null 文档返回 null。 */
export function selectionCenter(document, ids) {
  const bounds = selectionBounds(document, ids)
  if (bounds === null) return null
  return [
    (bounds.min[0] + bounds.max[0]) / 2,
    (bounds.min[1] + bounds.max[1]) / 2,
    (bounds.min[2] + bounds.max[2]) / 2,
  ]
}

const CURVE_KINDS = new Set([
  'line',
  'polyline',
  'circle',
  'arc',
  'ellipse',
  'spline',
  'nurbs-curve',
  'trimmed-curve',
  'offset-curve',
])

function isCurveKind(kind) {
  return CURVE_KINDS.has(kind)
}

/** 对象自身引用的几何对象 id（v4 曲线引用 + v3 点引用）；坏字段跳过。 */
function directGeometryRefs(object) {
  const strings = (values) =>
    (Array.isArray(values) ? values : []).filter(
      (value) => typeof value === 'string' && value !== '',
    )
  const refs = (values) => strings(values)
  switch (object?.kind) {
    case 'line':
      return refs([object.start, object.end])
    case 'polyline':
      return refs(object.points)
    case 'circle':
      return refs([object.center])
    case 'arc':
      return refs([object.start, object.through, object.end])
    case 'ellipse':
      return refs([object.center])
    case 'spline':
      return refs(object.fitPoints)
    case 'planar-surface':
      // v4：boundaries 曲线；v3：origin/u/v 点。
      if (Array.isArray(object.boundaries)) return strings(object.boundaries)
      return refs([object.origin, object.u, object.v])
    case 'extrude-surface':
    case 'revolve-surface':
      return typeof object.profile === 'string' ? [object.profile] : strings(object.profile)
    case 'loft-surface':
      return Array.isArray(object.sections) ? strings(object.sections) : []
    case 'sweep-surface':
      if (typeof object.rail === 'string' || typeof object.profile === 'string') {
        return strings([object.rail, object.profile])
      }
      return strings([...(object.profile ?? []), ...(object.path ?? [])])
    case 'patch-surface':
      if (Array.isArray(object.boundaries) && object.boundaries.every((id) => typeof id === 'string')) {
        return [...object.boundaries]
      }
      return Array.isArray(object.boundaries) ? object.boundaries.flat() : []
    case 'trimmed-surface':
      return strings([object.source, ...(Array.isArray(object.cutters) ? object.cutters : [])])
    case 'joined-surface':
      return strings(object.sources)
    case 'offset-surface':
    case 'shell-surface':
      return strings([object.source])
    default:
      return []
  }
}

/**
 * 收集对象依赖的**可变换几何对象**（点或 v4 曲线；trimmed/offset 递归到 source，
 * trimmed/joined 曲面递归到来源曲面）。
 *
 * v3 曲线自带坐标：曲线自身就是一个待变换目标；v4 曲面引用曲线，移动曲面
 * 必须移动它引用的曲线。两个模型都收敛到“一组点/曲线对象”，补丁层再分派。
 *
 * @returns {boolean} false 表示引用链断了/太深，调用方整批拒绝
 */
function collectGeometryTargets(document, object, targets, depth = 0) {
  if (object === undefined || object === null) return false
  if (depth > MAX_CHAIN_DEPTH) return false
  if (typeof object.id !== 'string') return false
  if (object.kind === 'point') {
    targets.set(object.id, object)
    return true
  }
  if (isCurveKind(object.kind)) {
    if (object.kind === 'trimmed-curve' || object.kind === 'offset-curve') {
      return collectGeometryTargets(document, findObject(document, object.source), targets, depth + 1)
    }
    // 旧点引用入参（同一 v3 文档里的过渡对象）仍按点移动；自带坐标的曲线
    // 作为一个整体进目标集，补丁层改它自己的坐标。
    const legacyRefs = directGeometryRefs(object)
    if (legacyRefs.length > 0) {
      for (const ref of legacyRefs) {
        const point = findObject(document, ref)
        if (point === undefined || point.kind !== 'point') return false
        targets.set(point.id, point)
      }
      return true
    }
    targets.set(object.id, object)
    return true
  }
  for (const ref of directGeometryRefs(object)) {
    if (typeof ref !== 'string' || ref === '') return false
    const target = findObject(document, ref)
    if (target === undefined) return false
    if (target.kind === 'point' || isCurveKind(target.kind)) {
      if (!collectGeometryTargets(document, target, targets, depth + 1)) return false
      continue
    }
    // trimmed/joined 曲面的来源是另一种曲面：继续往内收集它的曲线。
    if (
      target.kind === 'trimmed-surface' ||
      target.kind === 'joined-surface' ||
      target.kind === 'offset-surface' ||
      target.kind === 'shell-surface'
    ) {
      if (!collectGeometryTargets(document, target, targets, depth + 1)) return false
      continue
    }
    return false
  }
  return true
}

/**
 * 校验选择：对象存在且 ByLayer 可见、未锁定；返回按入参顺序的对象定义。
 * 返回 `{ok:false, message}` 而不是抛异常，命令层直接把 message 交给 notify。
 */
function resolveSelection(document, ids) {
  if (!isArchDocument(document)) return fail('几何文档尚未加载。')
  if (!Array.isArray(ids) || ids.length === 0) return fail('先选择要变换的几何对象。')
  const objects = []
  for (const id of ids) {
    if (typeof id !== 'string' || id === '') return fail('选择里包含无效的对象 id。')
    const object = findObject(document, id)
    if (object === undefined) return fail(`对象 ${id} 已不存在，请重新选择。`)
    if (!isObjectVisible(document, object)) return fail(`对象 ${id} 已隐藏，不能变换。`)
    if (isObjectLocked(document, object)) return fail(`对象 ${id} 在锁定图层上，不能变换。`)
    objects.push(object)
  }
  return { ok: true, objects }
}

/** 网格变换：重编码顶点/法向，返回 patch 字段；坏 base64 给可读原因。 */
function meshTransformPatch(object, op) {
  const geometry = decodeMeshGeometry(object)
  if (geometry === null) return fail(`网格 ${object.id} 的几何无法解码，不能变换。`)
  const source = geometry.positions
  const positions = new Float32Array(source.length)
  for (let index = 0; index + 2 < source.length; index += 3) {
    const transformed = transformPoint(
      [source[index] ?? 0, source[index + 1] ?? 0, source[index + 2] ?? 0],
      op,
    )
    if (transformed === null) return fail(`网格 ${object.id} 的顶点无法变换。`)
    positions[index] = transformed[0]
    positions[index + 1] = transformed[1]
    positions[index + 2] = transformed[2]
  }
  let normals
  if (geometry.normals !== undefined) {
    const sourceNormals = geometry.normals
    normals = new Float32Array(sourceNormals.length)
    for (let index = 0; index + 2 < sourceNormals.length; index += 3) {
      const vector = [
        sourceNormals[index] ?? 0,
        sourceNormals[index + 1] ?? 0,
        sourceNormals[index + 2] ?? 0,
      ]
      // 平移/等比缩放不改变法向方向；旋转要跟着转；轴向非等比缩放要用
      // 逆转置矩阵（S = I + (f−1)aaᵀ → S⁻ᵀ = I + (1/f−1)aaᵀ），否则斜切面上
      // 的法向会错。最后重新单位化去掉浮点漂移。
      let transformed = vector
      if (op.kind === 'rotate') {
        transformed = transformVector(vector, op) ?? vector
      } else if (op.kind === 'scale' && isVec3(op.axis)) {
        const parallel = dot(vector, op.axis)
        transformed = add(vector, multiply(op.axis, (1 / op.factor - 1) * parallel))
      }
      const unit = normalize(transformed)
      normals[index] = unit?.[0] ?? vector[0]
      normals[index + 1] = unit?.[1] ?? vector[1]
      normals[index + 2] = unit?.[2] ?? vector[2]
    }
  }
  const encoded = encodeMeshGeometry(
    positions,
    new Uint32Array(geometry.indices),
    normals,
  )
  if (encoded === null) return fail(`网格 ${object.id} 重新编码失败。`)
  const patch = {
    positionsBase64: encoded.positionsBase64,
    indicesBase64: encoded.indicesBase64,
  }
  if (encoded.normalsBase64 !== undefined) patch.normalsBase64 = encoded.normalsBase64
  // P288：变换只改顶点坐标、不重排顶点，四边拓扑仍然有效；原样带过去，
  // 否则“移动一下网格”会静默丢掉 quad 元数据。
  if (isRecord(object.quad)) patch.quad = object.quad
  return { ok: true, patch }
}

/** 椭圆绕任意轴旋转后的 (normal, rotation)：用旧长轴方向转过去再投到新基上。 */
function rotatedEllipseFields(object, op) {
  const normal = isVec3(object.normal) ? normalize(object.normal) : undefined
  const rotatedNormal = normal === undefined ? undefined : normalize(transformVector(normal, op))
  if (normal === undefined || rotatedNormal === undefined) return null
  const basisOld = planeBasis(normal)
  const basisNew = planeBasis(rotatedNormal)
  const rotation = Number.isFinite(object.rotation) ? object.rotation : 0
  const majorOld = add(
    multiply(basisOld.u, Math.cos(rotation)),
    multiply(basisOld.v, Math.sin(rotation)),
  )
  const majorNew = transformVector(majorOld, op)
  if (majorNew === null) return null
  return {
    normal: rotatedNormal,
    rotation: Math.atan2(dot(majorNew, basisNew.v), dot(majorNew, basisNew.u)),
  }
}

/**
 * 曲线对象是否使用 v3 坐标（数组）。旧 v2 文档仍是点 id，走点集移动。
 */
function hasCoordinateCurvePoints(object) {
  switch (object?.kind) {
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

/**
 * v3 曲线自身的坐标补丁：曲线自带坐标后，变换不再通过移动点对象达成，
 * 而是直接变换端点/圆心/拟合点/极点（以及圆/椭圆的法向、半径、主轴角）。
 *
 * 返回 null 表示“这个对象不是坐标曲线”或该变换不需要改坐标（如平移圆）。
 */
function coordinateCurvePatch(object, op) {
  if (!hasCoordinateCurvePoints(object)) return null
  const movePoint = (value) => transformPoint(value, op)
  const movePoints = (values) => {
    if (!Array.isArray(values)) return null
    const moved = []
    for (const value of values) {
      const point = movePoint(value)
      if (point === null) return null
      moved.push(point)
    }
    return moved
  }
  switch (object.kind) {
    case 'line': {
      const start = movePoint(object.start)
      const end = movePoint(object.end)
      return start === null || end === null ? null : { start, end }
    }
    case 'polyline': {
      const points = movePoints(object.points)
      return points === null ? null : { points }
    }
    case 'circle': {
      const center = movePoint(object.center)
      if (center === null) return null
      const patch = { center }
      if (op.kind === 'rotate') {
        const normal = isVec3(object.normal) ? normalize(object.normal) : undefined
        const rotated = normal === undefined ? undefined : normalize(transformVector(normal, op))
        if (rotated !== undefined) patch.normal = rotated
      } else if (op.kind === 'scale' && Number.isFinite(object.radius)) {
        patch.radius = round(object.radius * op.factor)
      }
      return patch
    }
    case 'arc': {
      const start = movePoint(object.start)
      const through = movePoint(object.through)
      const end = movePoint(object.end)
      return start === null || through === null || end === null
        ? null
        : { start, through, end }
    }
    case 'ellipse': {
      const center = movePoint(object.center)
      if (center === null) return null
      const patch = { center }
      if (op.kind === 'rotate') {
        const fields = rotatedEllipseFields(object, op)
        if (fields !== null) {
          patch.normal = fields.normal
          patch.rotation = fields.rotation
        }
      } else if (op.kind === 'scale') {
        if (Number.isFinite(object.majorRadius)) patch.majorRadius = round(object.majorRadius * op.factor)
        if (Number.isFinite(object.minorRadius)) patch.minorRadius = round(object.minorRadius * op.factor)
      }
      return patch
    }
    case 'spline': {
      const fitPoints = movePoints(object.fitPoints)
      return fitPoints === null ? null : { fitPoints }
    }
    case 'nurbs-curve': {
      const controlPoints = movePoints(object.controlPoints)
      return controlPoints === null ? null : { controlPoints }
    }
    default:
      return null
  }
}

/**
 * 选中对象的**非坐标字段**补丁（圆半径/椭圆转轴/曲面向量/网格顶点）。
 * 点引用已经在点集里移动过，这里不重复处理坐标。
 *
 * @returns {{ok:true, patch:object|null}|{ok:false, message:string}}
 */
function extraPatchOf(object, op) {
  switch (object.kind) {
    case 'circle': {
      if (op.kind === 'rotate') {
        const normal = isVec3(object.normal) ? normalize(object.normal) : undefined
        const rotated = normal === undefined ? undefined : normalize(transformVector(normal, op))
        return rotated === undefined ? { ok: true, patch: null } : { ok: true, patch: { normal: rotated } }
      }
      if (op.kind === 'scale') {
        if (!Number.isFinite(object.radius)) return { ok: true, patch: null }
        return { ok: true, patch: { radius: round(object.radius * op.factor) } }
      }
      return { ok: true, patch: null }
    }
    case 'ellipse': {
      if (op.kind === 'rotate') {
        const fields = rotatedEllipseFields(object, op)
        return { ok: true, patch: fields }
      }
      if (op.kind === 'scale') {
        const patch = {}
        if (Number.isFinite(object.majorRadius)) patch.majorRadius = round(object.majorRadius * op.factor)
        if (Number.isFinite(object.minorRadius)) patch.minorRadius = round(object.minorRadius * op.factor)
        return { ok: true, patch: Object.keys(patch).length === 0 ? null : patch }
      }
      return { ok: true, patch: null }
    }
    case 'extrude-surface': {
      if (op.kind === 'move' || !isVec3(object.vector)) return { ok: true, patch: null }
      const vector = transformVector(object.vector, op)
      return { ok: true, patch: vector === null ? null : { vector } }
    }
    case 'revolve-surface': {
      // 轴位置是坐标（不是点引用），三种变换都要跟着走；轴方向只随旋转
      // （轴向缩放也线性变换方向，等比缩放/平移不改变方向）。
      const patch = {}
      if (isVec3(object.axisOrigin)) {
        const moved = transformPoint(object.axisOrigin, op)
        if (moved !== null) patch.axisOrigin = moved
      }
      if (
        (op.kind === 'rotate' || (op.kind === 'scale' && isVec3(op.axis))) &&
        isVec3(object.axisDirection)
      ) {
        const rotated = normalize(transformVector(object.axisDirection, op))
        if (rotated !== undefined) patch.axisDirection = rotated
      }
      return { ok: true, patch: Object.keys(patch).length === 0 ? null : patch }
    }
    case 'mesh':
      return meshTransformPatch(object, op)
    case 'block-definition': {
      return {
        ok: false,
        message: `块定义 ${object.id} 不占模型空间，不能移动/旋转/缩放；请变换它的实例。`,
      }
    }
    case 'block-instance': {
      // 块实例只存 insert/rotation/scale：移动改插入点；绕世界 Z 旋转把角度
      // 加到 rotation；等比缩放同时放大 scale；插入点按“绕中心缩放”移动。
      // 绕其它轴旋转/轴向非等比缩放会倾斜或剪切整块，文档层没有对应字段，
      // 整批拒绝并给出可操作原因（而不是看起来动了、实际形状是错的）。
      const insert = isVec3(object.insert) ? object.insert : [0, 0, 0]
      const patch = {}
      if (op.kind === 'move') {
        const moved = transformPoint(insert, op)
        if (moved === null) return { ok: false, message: `块实例 ${object.id} 的插入点无法移动。` }
        patch.insert = moved
        return { ok: true, patch }
      }
      if (op.kind === 'rotate') {
        const axis = isVec3(op.axis) ? op.axis : [0, 0, 1]
        const isZ =
          Math.abs(axis[0]) < 1e-9 &&
          Math.abs(axis[1]) < 1e-9 &&
          Math.abs(Math.abs(axis[2]) - 1) < 1e-9
        if (!isZ) {
          return {
            ok: false,
            message: `块实例 ${object.id} 只支持绕世界 Z 轴旋转：其它轴会把块倾斜，文档层没有三维姿态字段。`,
          }
        }
        const moved = transformPoint(insert, op)
        if (moved === null) return { ok: false, message: `块实例 ${object.id} 的插入点无法旋转。` }
        patch.insert = moved
        patch.rotation = (Number.isFinite(object.rotation) ? object.rotation : 0) + op.angle
        return { ok: true, patch }
      }
      if (op.kind === 'scale') {
        if (isVec3(op.axis)) {
          return {
            ok: false,
            message: `块实例 ${object.id} 只支持等比缩放：局部三轴缩放字段无法表达“绕某个轴单独缩放”后的剪切。`,
          }
        }
        const moved = transformPoint(insert, op)
        if (moved === null) return { ok: false, message: `块实例 ${object.id} 的插入点无法缩放。` }
        const scale = isVec3(object.scale) ? object.scale : [1, 1, 1]
        patch.insert = moved
        patch.scale = [scale[0] * op.factor, scale[1] * op.factor, scale[2] * op.factor]
        return { ok: true, patch }
      }
      return { ok: true, patch: null }
    }
    default:
      return { ok: true, patch: null }
  }
}

/** 递归收集 trimmed/offset 的来源链对象（去重；环/断链直接停）。 */
function collectSourceChain(document, object, result, seen, depth = 0) {
  if (object === null || object === undefined) return
  if (seen.has(object.id)) return
  seen.add(object.id)
  result.push(object)
  if (depth > MAX_CHAIN_DEPTH) return
  if (object.kind === 'trimmed-curve' || object.kind === 'offset-curve') {
    collectSourceChain(document, findObject(document, object.source), result, seen, depth + 1)
  }
}

/**
 * 轴向非等比缩放为什么不能作用于该对象；可以返回 null。
 *
 * 点引用对象（线/多段线/样条/平面/拉伸/放样/扫掠/补面）与网格的变换是仿射的，
 * 直接改坐标就能精确表达；圆/椭圆/圆弧/旋转面在非等比缩放下会“椭圆化”，
 * 文档模型没有对应字段（圆弧只有三个点、圆只有半径），宁可整批拒绝也不提交
 * 一个看起来动了、实际形状是伪造的结果。等比缩放仍走原来的字段补丁。
 */
function nonUniformScaleIssue(object) {
  if (object.kind === 'circle' || object.kind === 'ellipse') {
    return `对象 ${object.id}（${object.kind}）不支持轴向非等比缩放：圆/椭圆需要改写 kind/主轴角，批量补丁没有这个通道；请改等比缩放。`
  }
  if (object.kind === 'arc') {
    return `对象 ${object.id}（arc）不支持轴向非等比缩放：三个点的圆弧无法表示椭圆弧；请改等比缩放。`
  }
  if (object.kind === 'revolve-surface') {
    return `对象 ${object.id}（revolve-surface）不支持轴向非等比缩放：回转截面的圆在斜向缩放下无法用旋转面精确表达；请改等比缩放。`
  }
  return null
}

/**
 * 把一组对象 + 一个变换翻译成批量更新补丁。
 *
 * @param {object} document
 * @param {string[]} ids 选中对象 id
 * @param {{kind:'move',delta:number[]}|{kind:'rotate',angle:number,axis:number[],center:number[]}|{kind:'scale',factor:number,center:number[]}} rawOp
 * @returns {{ok:true, patches:Array<{id:string,patch:object}>, pointIds:string[], patchedIds:string[]}
 *   | {ok:false, message:string}}
 *   patches 已按“点对象在前、其余在后”排好；pointIds 是实际移动的点（Gumball 预览用）。
 */
export function buildTransformPatches(document, ids, rawOp) {
  const normalized = normalizeTransformOp(rawOp)
  if (!normalized.ok) return normalized
  const op = normalized.op
  const selection = resolveSelection(document, ids)
  if (!selection.ok) return selection

  // 轴向缩放：先对“选择 + trimmed/offset 来源链”做可表达性检查，再动补丁。
  // 任何一条不可表达都整批拒绝，避免半批写入后才发现形状不对。
  if (op.kind === 'scale' && isVec3(op.axis)) {
    const checked = new Set()
    for (const object of selection.objects) {
      const chain = []
      collectSourceChain(document, object, chain, new Set())
      for (const item of chain) {
        if (checked.has(item.id)) continue
        checked.add(item.id)
        const issue = nonUniformScaleIssue(item)
        if (issue !== null) return fail(issue)
      }
    }
  }

  const targets = new Map()
  for (const object of selection.objects) {
    if (!collectGeometryTargets(document, object, targets)) {
      return fail(`对象 ${object.id} 的引用链无法解析（缺少点/曲线或来源曲面），不能变换。`)
    }
  }

  const patches = []
  const pointIds = []
  const curveIds = []
  for (const [targetId, target] of targets) {
    if (target.kind === 'point') {
      if (!isVec3(target.point)) {
        return fail(`点 ${targetId} 的坐标无效，不能变换。`)
      }
      const moved = transformPoint(target.point, op)
      if (moved === null) return fail(`点 ${targetId} 的坐标无法变换。`)
      patches.push({ id: targetId, patch: { point: moved } })
      pointIds.push(targetId)
      continue
    }
    // v3 曲线自带坐标：直接改自身坐标字段（不用点对象中转）。
    const coordinate = coordinateCurvePatch(target, op)
    if (coordinate === null) {
      return fail(`曲线 ${targetId}（${target.kind}）的坐标无法变换。`)
    }
    patches.push({ id: targetId, patch: coordinate })
    curveIds.push(targetId)
  }

  const patchedIds = [...pointIds, ...curveIds]
  for (const object of selection.objects) {
    // v3 曲线已在 targets 里生成坐标补丁；这里跳过，避免同一对象两条 patch。
    const coordinate = coordinateCurvePatch(object, op)
    if (coordinate !== null) {
      if (!patchedIds.includes(object.id)) {
        patches.push({ id: object.id, patch: coordinate })
        patchedIds.push(object.id)
      }
      continue
    }
    const extra = extraPatchOf(object, op)
    if (!extra.ok) return extra
    if (extra.patch === null) continue
    patches.push({ id: object.id, patch: extra.patch })
    patchedIds.push(object.id)
  }
  return {
    ok: true,
    patches,
    pointIds,
    patchedIds,
    selectedCount: selection.objects.length,
  }
}

/**
 * 只算“哪些绘制对象在拖拽预览时要跟着平移”（选中对象 + 它们的引用点）。
 *
 * Gumball 拖拽时视口按这个集合平移已画好的 three 对象做实时预览，松手才发
 * 批量更新；旋转/缩放没有拖拽预览，不需要这个集合。
 */
export function collectAffectedIds(document, ids) {
  const selection = resolveSelection(document, ids)
  if (!selection.ok) return selection
  const targets = new Map()
  for (const object of selection.objects) {
    if (!collectGeometryTargets(document, object, targets)) {
      return fail(`对象 ${object.id} 的引用链无法解析，不能变换。`)
    }
  }
  const affected = [...selection.objects.map((object) => object.id)]
  const pointIds = []
  const curveIds = []
  for (const [targetId, target] of targets) {
    if (target.kind === 'point') pointIds.push(targetId)
    else curveIds.push(targetId)
    if (!affected.includes(targetId)) affected.push(targetId)
  }
  return { ok: true, ids: affected, pointIds, curveIds }
}

/* ─────────────────────────── 复制（批量创建） ─────────────────────────── */

/** 对象 kind → 预测 id 前缀（与 bio-geo `ID_PREFIX` 同值）。 */
const ID_PREFIX = Object.freeze({
  point: 'pt',
  line: 'cv',
  polyline: 'cv',
  circle: 'cv',
  arc: 'cv',
  ellipse: 'cv',
  spline: 'cv',
  'trimmed-curve': 'cv',
  'offset-curve': 'cv',
  'planar-surface': 'sf',
  'extrude-surface': 'sf',
  'revolve-surface': 'sf',
  'loft-surface': 'sf',
  'sweep-surface': 'sf',
  'patch-surface': 'sf',
  'trimmed-surface': 'sf',
  'joined-surface': 'sf',
  'offset-surface': 'sf',
  'shell-surface': 'sf',
  mesh: 'ms',
})

/** 对象 kind → 计数器字段（与 bio-geo `COUNTER_FIELD` 同值）。 */
const COUNTER_FIELD = Object.freeze({
  point: 'point',
  line: 'curve',
  polyline: 'curve',
  circle: 'curve',
  arc: 'curve',
  ellipse: 'curve',
  spline: 'curve',
  'trimmed-curve': 'curve',
  'offset-curve': 'curve',
  'planar-surface': 'surface',
  'extrude-surface': 'surface',
  'revolve-surface': 'surface',
  'loft-surface': 'surface',
  'sweep-surface': 'surface',
  'patch-surface': 'surface',
  'trimmed-surface': 'surface',
  'joined-surface': 'surface',
  'offset-surface': 'surface',
  'shell-surface': 'surface',
  mesh: 'mesh',
})

/**
 * 预测批量创建后的 id 序列（按 spec 顺序）。
 *
 * 复制要在同一个请求里让“复制出的线”引用“复制出的点”，而 create 契约不接受
 * 客户端 id；store 的编号是确定性的（前缀 + 计数器 + 1，同 kind 依次递增），
 * 因此在本地按同一规则推进计数器即可。调用方必须核对响应 id（见 index.js），
 * 不一致说明文档在此期间被其它写入改过——那时整批 undo 并报告，而不是留下
 * 引用错对象的副本。
 *
 * @param {object} document
 * @param {string[]} kinds 按提交顺序
 * @returns {string[]}
 */
export function predictCreatedIds(document, kinds) {
  return predictCreatedIdsFromCounters(
    isRecord(document?.counters) ? document.counters : {},
    kinds,
  )
}

/**
 * 从**一份计数器**预测批量创建后的 id 序列。
 *
 * 剪贴板粘贴面对的是“另一份文档的计数器”（跨文档 / 文档重建），拿不到
 * document 对象，所以把“前缀 + 计数器推进”这条规则单独暴露；`predictCreatedIds`
 * 只是薄包装，复制与粘贴共用同一份前缀表，不会出现两套编号。
 *
 * @param {object|null|undefined} counters `{point, curve, surface, mesh}`
 * @param {string[]} kinds 按提交顺序
 * @returns {string[]} 无法识别的 kind 返回空数组（调用方据此拒绝整批）
 */
export function predictCreatedIdsFromCounters(counters, kinds) {
  const source = isRecord(counters) ? counters : {}
  const values = {
    point: Number.isFinite(source.point) ? source.point : 0,
    curve: Number.isFinite(source.curve) ? source.curve : 0,
    surface: Number.isFinite(source.surface) ? source.surface : 0,
    mesh: Number.isFinite(source.mesh) ? source.mesh : 0,
  }
  const ids = []
  for (const kind of Array.isArray(kinds) ? kinds : []) {
    const field = COUNTER_FIELD[kind]
    const prefix = ID_PREFIX[kind]
    if (field === undefined || prefix === undefined) return []
    values[field] += 1
    ids.push(`${prefix}-${values[field]}`)
  }
  return ids
}

/** 复制的样式子集：只带颜色/分组；名称不复制（避免同名对象），可见/锁定不复制（选择已排除）。 */
function copyStyle(style) {
  if (!isRecord(style)) return undefined
  const copied = {}
  if (typeof style.color === 'string' && style.color !== '') copied.color = style.color
  if (typeof style.group === 'string' && style.group !== '') copied.group = style.group
  return Object.keys(copied).length === 0 ? undefined : copied
}

/** 对象依赖的**对象**（复制闭包用）：点引用与 trimmed/offset 的来源。 */
function dependencyObjects(document, object) {
  if (object.kind === 'trimmed-curve' || object.kind === 'offset-curve') {
    const source = findObject(document, object.source)
    return source === undefined ? null : [source]
  }
  const deps = []
  for (const ref of directGeometryRefs(object)) {
    const dependency = findObject(document, ref)
    if (dependency === undefined) return null
    deps.push(dependency)
  }
  return deps
}

/**
 * 复制闭包：选中对象 + 支撑对象（引用点 / trimmed-offset 来源链），依赖在前。
 *
 * @returns {{ok:true, ordered:object[]}|{ok:false, message:string}}
 */
function collectCopyClosure(document, selection) {
  const ordered = []
  const seen = new Set()
  const visiting = new Set()

  function include(object, depth) {
    if (object === null || object === undefined) return false
    if (seen.has(object.id)) return true
    if (depth > MAX_CHAIN_DEPTH || visiting.has(object.id)) return false
    visiting.add(object.id)
    const deps = dependencyObjects(document, object)
    if (deps === null) return false
    for (const dep of deps) {
      if (!include(dep, depth + 1)) return false
    }
    visiting.delete(object.id)
    seen.add(object.id)
    ordered.push(object)
    return true
  }

  for (const object of selection) {
    if (!include(object, 0)) {
      return fail(`对象 ${object.id} 的引用链无法解析（缺少点或来源曲线），不能复制。`)
    }
  }
  return { ok: true, ordered }
}

function failCopy(object) {
  return fail(`对象 ${object.id}（${object.kind}）无法复制。`)
}

/** 单个对象的创建 spec：引用换成 idMap 里的新 id，坐标按 delta 平移。 */
function copySpecOf(object, idMap, delta) {
  const map = (ref) => idMap.get(ref)
  const pointOf = (ref) => {
    const target = map(ref)
    return typeof target === 'string' ? target : undefined
  }
  // v3：字段本身是坐标时按 delta 平移；旧点 id 仍按 idMap 换新 id。
  const movedOrMapped = (value) => (Array.isArray(value) ? movePoint(value) : pointOf(value))
  const style = copyStyle(object.style)
  const withStyle = (spec) => (style === undefined ? spec : { ...spec, style })
  const movePoint = (position) => {
    const moved = transformPoint(position, { kind: 'move', delta })
    return moved
  }
  switch (object.kind) {
    case 'point': {
      const moved = movePoint(object.point)
      return moved === null ? null : withStyle({ kind: 'point', point: moved })
    }
    case 'line': {
      const start = movedOrMapped(object.start)
      const end = movedOrMapped(object.end)
      return start === undefined || end === undefined
        ? null
        : withStyle({ kind: 'line', start, end })
    }
    case 'polyline': {
      const points = Array.isArray(object.points) ? object.points.map(movedOrMapped) : []
      if (points.some((id) => id === undefined)) return null
      return withStyle({ kind: 'polyline', points, closed: object.closed === true })
    }
    case 'circle': {
      const center = movedOrMapped(object.center)
      if (center === undefined || !isVec3(object.normal) || !Number.isFinite(object.radius)) {
        return null
      }
      return withStyle({
        kind: 'circle',
        center,
        normal: [object.normal[0], object.normal[1], object.normal[2]],
        radius: object.radius,
      })
    }
    case 'arc': {
      const start = movedOrMapped(object.start)
      const through = movedOrMapped(object.through)
      const end = movedOrMapped(object.end)
      return start === undefined || through === undefined || end === undefined
        ? null
        : withStyle({ kind: 'arc', start, through, end })
    }
    case 'ellipse': {
      const center = movedOrMapped(object.center)
      if (
        center === undefined ||
        !isVec3(object.normal) ||
        !Number.isFinite(object.majorRadius) ||
        !Number.isFinite(object.minorRadius)
      ) {
        return null
      }
      return withStyle({
        kind: 'ellipse',
        center,
        normal: [object.normal[0], object.normal[1], object.normal[2]],
        majorRadius: object.majorRadius,
        minorRadius: object.minorRadius,
        rotation: Number.isFinite(object.rotation) ? object.rotation : 0,
      })
    }
    case 'spline': {
      const fitPoints = Array.isArray(object.fitPoints) ? object.fitPoints.map(movedOrMapped) : []
      if (fitPoints.some((id) => id === undefined)) return null
      return withStyle({ kind: 'spline', fitPoints, closed: object.closed === true })
    }
    case 'nurbs-curve': {
      const controlPoints = Array.isArray(object.controlPoints)
        ? object.controlPoints.map(movedOrMapped)
        : []
      if (controlPoints.some((value) => value === undefined || value === null)) return null
      const spec = {
        kind: 'nurbs-curve',
        degree: object.degree,
        controlPoints,
        knots: cloneVector(object.knots),
        multiplicities: cloneVector(object.multiplicities),
        periodic: object.periodic === true,
      }
      if (Array.isArray(object.weights)) spec.weights = [...object.weights]
      return withStyle(spec)
    }
    case 'trimmed-curve': {
      const source = pointOf(object.source)
      if (source === undefined || !Number.isFinite(object.start) || !Number.isFinite(object.end)) {
        return null
      }
      return withStyle({ kind: 'trimmed-curve', source, start: object.start, end: object.end })
    }
    case 'offset-curve': {
      const source = pointOf(object.source)
      if (source === undefined || !Number.isFinite(object.distance)) return null
      return withStyle({ kind: 'offset-curve', source, distance: object.distance })
    }
    case 'planar-surface': {
      if (Array.isArray(object.boundaries)) {
        const boundaries = object.boundaries.map(pointOf)
        if (boundaries.some((id) => id === undefined)) return null
        return withStyle({ kind: 'planar-surface', boundaries })
      }
      const origin = pointOf(object.origin)
      const u = pointOf(object.u)
      const v = pointOf(object.v)
      return origin === undefined || u === undefined || v === undefined
        ? null
        : withStyle({ kind: 'planar-surface', origin, u, v })
    }
    case 'extrude-surface': {
      const profile =
        typeof object.profile === 'string'
          ? pointOf(object.profile)
          : (Array.isArray(object.profile) ? object.profile.map(pointOf) : [])
      if (
        profile === undefined ||
        (Array.isArray(profile) && profile.some((id) => id === undefined)) ||
        !isVec3(object.vector)
      ) {
        return null
      }
      const spec = {
        kind: 'extrude-surface',
        profile,
        vector: [object.vector[0], object.vector[1], object.vector[2]],
      }
      if (isRecord(object.options)) spec.options = { ...object.options }
      return withStyle(spec)
    }
    case 'revolve-surface': {
      const profile =
        typeof object.profile === 'string'
          ? pointOf(object.profile)
          : (Array.isArray(object.profile) ? object.profile.map(pointOf) : [])
      if (profile === undefined || (Array.isArray(profile) && profile.some((id) => id === undefined))) {
        return null
      }
      if (!isVec3(object.axisOrigin) || !isVec3(object.axisDirection) || !Number.isFinite(object.angle)) {
        return null
      }
      const axisOrigin = movePoint(object.axisOrigin)
      if (axisOrigin === null) return null
      const spec = {
        kind: 'revolve-surface',
        profile,
        axisOrigin,
        axisDirection: [object.axisDirection[0], object.axisDirection[1], object.axisDirection[2]],
        angle: object.angle,
      }
      if (isRecord(object.options)) spec.options = { ...object.options }
      return withStyle(spec)
    }
    case 'loft-surface': {
      if (!Array.isArray(object.sections)) return null
      const sections = object.sections.map((section) =>
        typeof section === 'string' ? pointOf(section) : Array.isArray(section) ? section.map(pointOf) : [],
      )
      if (
        sections.some((section) =>
          section === undefined || (Array.isArray(section) && section.some((id) => id === undefined)),
        )
      ) {
        return null
      }
      const spec = { kind: 'loft-surface', sections }
      if (isRecord(object.options)) spec.options = { ...object.options }
      return withStyle(spec)
    }
    case 'sweep-surface': {
      if (typeof object.rail === 'string' || typeof object.profile === 'string') {
        const rail = pointOf(object.rail)
        const profile = pointOf(object.profile)
        if (rail === undefined || profile === undefined) return null
        const spec = { kind: 'sweep-surface', rail, profile }
        if (isRecord(object.options)) spec.options = { ...object.options }
        return withStyle(spec)
      }
      const profile = Array.isArray(object.profile) ? object.profile.map(pointOf) : []
      const path = Array.isArray(object.path) ? object.path.map(pointOf) : []
      if (profile.some((id) => id === undefined) || path.some((id) => id === undefined)) return null
      return withStyle({ kind: 'sweep-surface', profile, path })
    }
    case 'patch-surface': {
      if (!Array.isArray(object.boundaries)) return null
      if (object.boundaries.every((boundary) => typeof boundary === 'string')) {
        const boundaries = object.boundaries.map(pointOf)
        if (boundaries.some((id) => id === undefined)) return null
        const spec = { kind: 'patch-surface', boundaries }
        if (isRecord(object.options)) spec.options = { ...object.options }
        return withStyle(spec)
      }
      const boundaries = object.boundaries.map((boundary) =>
        Array.isArray(boundary) ? boundary.map(pointOf) : [],
      )
      if (boundaries.some((boundary) => boundary.some((id) => id === undefined))) return null
      return withStyle({ kind: 'patch-surface', boundaries })
    }
    case 'trimmed-surface': {
      const source = pointOf(object.source)
      const cutters = Array.isArray(object.cutters) ? object.cutters.map(pointOf) : []
      if (source === undefined || cutters.some((id) => id === undefined)) return null
      if (object.keep !== 'inside' && object.keep !== 'outside') return null
      return withStyle({ kind: 'trimmed-surface', source, cutters, keep: object.keep })
    }
    case 'joined-surface': {
      const sources = Array.isArray(object.sources) ? object.sources.map(pointOf) : []
      if (sources.some((id) => id === undefined)) return null
      return withStyle({ kind: 'joined-surface', sources })
    }
    case 'offset-surface': {
      const source = pointOf(object.source)
      if (source === undefined || !Number.isFinite(object.distance) || object.distance === 0) {
        return null
      }
      const spec = { kind: 'offset-surface', source, distance: object.distance }
      if (isRecord(object.options)) spec.options = { ...object.options }
      return withStyle(spec)
    }
    case 'shell-surface': {
      const source = pointOf(object.source)
      if (source === undefined || !Number.isFinite(object.thickness) || object.thickness <= 0) {
        return null
      }
      const spec = { kind: 'shell-surface', source, thickness: object.thickness }
      if (isRecord(object.options)) spec.options = { ...object.options }
      return withStyle(spec)
    }
    case 'mesh': {
      const geometry = decodeMeshGeometry(object)
      if (geometry === null) return null
      const positions = new Float32Array(geometry.positions.length)
      for (let index = 0; index + 2 < geometry.positions.length; index += 3) {
        const moved = movePoint([
          geometry.positions[index] ?? 0,
          geometry.positions[index + 1] ?? 0,
          geometry.positions[index + 2] ?? 0,
        ])
        if (moved === null) return null
        positions[index] = moved[0]
        positions[index + 1] = moved[1]
        positions[index + 2] = moved[2]
      }
      const encoded = encodeMeshGeometry(
        positions,
        new Uint32Array(geometry.indices),
        geometry.normals,
      )
      if (encoded === null) return null
      const spec = {
        kind: 'mesh',
        positionsBase64: encoded.positionsBase64,
        indicesBase64: encoded.indicesBase64,
      }
      if (encoded.normalsBase64 !== undefined) spec.normalsBase64 = encoded.normalsBase64
      // 复制/移动副本保留四边拓扑元数据（顶点顺序未变）。
      if (isRecord(object.quad)) spec.quad = object.quad
      return withStyle(spec)
    }
    default:
      return null
  }
}

/**
 * 复制选中对象（偏移 dx/dy/dz）：构造 `POST /api/geo/objects/batch` 的整批 spec。
 *
 * 返回的 `expectedIds` 是按 spec 顺序预测的 id；调用方提交后必须逐项核对
 * （不一致 = 期间有并发写入，应 undo 并提示重试）。
 *
 * @param {object} document
 * @param {string[]} ids
 * @param {number[]} delta
 * @returns {{ok:true, payloads:object[], expectedIds:string[], selectedCopyIds:(string|undefined)[], idMap:Map<string,string>}
 *   | {ok:false, message:string}}
 */
export function buildCopyPayload(document, ids, delta) {
  if (!isArchDocument(document)) return fail('几何文档尚未加载。')
  if (!Array.isArray(ids) || ids.length === 0) return fail('先选择要复制的几何对象。')
  if (!isVec3(delta)) return fail('复制偏移必须是三个有限数字 [dx, dy, dz]（米）。')
  const selection = resolveSelection(document, ids)
  if (!selection.ok) return selection
  const closure = collectCopyClosure(document, selection.objects)
  if (!closure.ok) return closure

  const ordered = closure.ordered
  const predicted = predictCreatedIds(
    document,
    ordered.map((object) => object.kind),
  )
  if (predicted.length !== ordered.length) return fail('复制失败：无法预测新对象 id（文档计数缺失）。')
  const idMap = new Map()
  for (let index = 0; index < ordered.length; index += 1) {
    idMap.set(ordered[index].id, predicted[index])
  }

  const payloads = []
  for (const object of ordered) {
    const spec = copySpecOf(object, idMap, delta)
    if (spec === null) return failCopy(object)
    payloads.push(spec)
  }
  const selectedCopyIds = selection.objects.map((object) => idMap.get(object.id))
  return { ok: true, payloads, expectedIds: predicted, selectedCopyIds, idMap }
}

/**
 * 变换的“人话摘要”（命令成功提示用）：说明改了几条曲线/点、是否绕中心旋转。
 *
 * @param {object} op 已归一化 op
 * @param {{patchedIds?: string[]}} result
 */
export function describeTransform(op, result = {}) {
  const count = Number.isFinite(result.selectedCount)
    ? result.selectedCount
    : Array.isArray(result.patchedIds)
      ? result.patchedIds.length
      : 0
  if (op.kind === 'move') {
    return `已移动 ${count} 个对象（偏移 ${op.delta.map((value) => formatMeters(value)).join(', ')} m）。`
  }
  if (op.kind === 'rotate') {
    return `已旋转 ${count} 个对象（${formatDegrees(op.angle)}°）。`
  }
  const axis = isVec3(op.axis) ? `沿 ${formatAxis(op.axis)} 轴，` : ''
  return `已缩放 ${count} 个对象（${axis}系数 ${op.factor}）。`
}

/** 轴向量 → X/Y/Z 标签（补丁摘要用；非坐标轴时退回分量）。 */
function formatAxis(axis) {
  const abs = [Math.abs(axis[0]), Math.abs(axis[1]), Math.abs(axis[2])]
  if (abs[0] > 1 - 1e-9) return 'X'
  if (abs[1] > 1 - 1e-9) return 'Y'
  if (abs[2] > 1 - 1e-9) return 'Z'
  return `[${axis.map((value) => formatMeters(value)).join(', ')}]`
}

function formatMeters(value) {
  return Number.isFinite(value) ? String(Number(value.toFixed(6))) : '—'
}

function formatDegrees(radians) {
  return Number.isFinite(radians) ? String(Number(((radians * 180) / Math.PI).toFixed(4))) : '—'
}
