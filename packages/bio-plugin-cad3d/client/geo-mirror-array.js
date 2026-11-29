/**
 * 镜像 / 阵列的**纯函数层**（P211）。
 *
 * 为什么单独一份文件而不是塞进 `geo-transform.js`：
 *  - 镜像不是 move/rotate/scale 中的任何一种——它是一次**反射**（行列式 −1，
 *    不是刚体变换），`normalizeTransformOp` 的 op 表达不了；反射还会把椭圆
 *    主轴方向、网格法向的朝向一起翻过来，这些字段规则只属于镜像；
 *  - 阵列本身只是“同一份剪贴板克隆 × N 个平移/绕轴旋转”，复用 P210 的
 *    `collectClipboard`/`remapClipboard` 与 P7 的 `transformPoint`，本文件只负责
 *    “生成 N 个变换 + 逐份克隆并预测 id”。
 *
 * ## 镜像的坐标语义
 *
 * 平面用 `{origin, normal}` 表示（与 CPlane 同形，但**只用 origin/normal**：
 * xAxis/yAxis 不参与反射）。反射公式 `p' = p − 2·dot(p−origin, n̂)·n̂`，
 * 法向在函数内部单位化，因此调用方传非单位法向也不会得到错误结果。
 *
 * 移动模式：点对象是唯一坐标真值，反射引用对象依赖的点集即可让线/弧/样条/
 * 曲面跟随；圆/椭圆法向、拉伸向量、旋转轴、网格顶点是**自身字段**，另外补
 * patch。一次 `updateBatch`（点 + 对象）仍是一条 undo。
 *
 * 复制模式：用剪贴板把选中对象**及依赖点/来源链**克隆成新 id（`remapClipboard`
 * 按计数器预测），再把克隆出来的点与自身字段一起反射；源对象保留，新对象
 * 一次 `createBatch` 创建（一条 undo），并选中新根。与 P210 粘贴一样，创建
 * 接口只进当前图层。
 *
 * ## 椭圆旋转角
 *
 * 椭圆几何 = 法向 n + 主轴半径 major/minor + 绕法向的旋转角 rotation。
 * 反射后如果直接写 `-rotation`，在“基向量选择恰好连续”的世界 XY/YZ 等情形
 * 上是对的，但 `planeBasis(n)` 对法向的符号和方向是分段选择的：n 被反射后
 * 基向量通常不是 `R·u, R·v`，`-rotation` 会得到一个**形状不同**的椭圆。
 * 因此这里与 `geo-transform.js` 的旋转分支同一策略：把旧主轴方向转过去，再
 * 投到新基上重算 `rotation = atan2(主轴·v', 主轴·u')`。测试用采样点验证反射
 * 前后点集一致，而不是只断言一个角度数字。
 *
 * ## 网格法向
 *
 * 反射不改三角形索引顺序，但行列式为 −1 会让按顶点叉积算出的几何法向变成
 * `−R·n`。为了让显式法向与镜像后的三角形朝向一致，网格法向取“反射后再取反”
 * 并重新单位化（大写 M 的 法向取反）。旋转/平移不改绕序，法向只按旋转矩阵转。
 *
 * ## 边界
 *
 * 本文件不 import three、不碰 DOM、不发请求：所有函数对畸形输入返回
 * `{ok:false, message}` 或 `null`，不抛异常；命令层据此实现“零写入 + 可读原因”。
 * 文档里当前所有 17 个 kind 都可镜像；未知 kind（手改文档/未来类型）明确拒绝。
 */

import {
  decodeMeshGeometry,
  encodeMeshGeometry,
  findObject,
  isArchDocument,
  isObjectLocked,
  isObjectVisible,
  planeBasis,
} from './geo-model.js'
import { clipboardCreateSpecs, collectClipboard, remapClipboard } from './geo-clipboard.js'
import { normalizeTransformOp, transformPoint, transformVector } from './geo-transform.js'

/** 变换后坐标保留 9 位小数：与 `geo-transform.js` 同口径，消掉浮点噪声。 */
const COORD_DIGITS = 9

/** 来源链递归深度上限：合法文档无环，这里只兜底手改坏的文档。 */
const MAX_CHAIN_DEPTH = 32

/** 阵列副本总数上限：一次 createBatch 的请求体别把主线程/服务端拖死。 */
export const ARRAY_MAX_ITEMS = 500

/** 矩形每向数量范围（含端点）。 */
export const ARRAY_RECT_COUNT_MIN = 1
export const ARRAY_RECT_COUNT_MAX = 50

/** 环形数量范围（含端点）。 */
export const ARRAY_RING_COUNT_MIN = 2
export const ARRAY_RING_COUNT_MAX = 200

/** 镜像平面选择键：当前 CPlane 或三个世界平面（与对话框 option value 一一对应）。 */
export const MIRROR_PLANE_KEYS = Object.freeze([
  'cplane',
  'world-xy',
  'world-yz',
  'world-zx',
])

/**
 * 世界平面预设：**只给 origin/normal**。
 *
 * XY 法向 +Z、YZ 法向 +X、ZX 法向 +Y——名称与法向一起写死，避免“ZX 是
 * 法向 Y 还是法向 Z”的歧义；镜像结果与法向的正负无关，但法向决定预览/说明。
 */
export const WORLD_MIRROR_PLANES = Object.freeze({
  'world-xy': Object.freeze({
    origin: Object.freeze([0, 0, 0]),
    normal: Object.freeze([0, 0, 1]),
  }),
  'world-yz': Object.freeze({
    origin: Object.freeze([0, 0, 0]),
    normal: Object.freeze([1, 0, 0]),
  }),
  'world-zx': Object.freeze({
    origin: Object.freeze([0, 0, 0]),
    normal: Object.freeze([0, 1, 0]),
  }),
})

/** 文档对象 kind 全集：镜像/阵列的“可表达”清单（与 GeoObjectKind 联合一一对应）。 */
const SUPPORTED_KINDS = Object.freeze([
  'point',
  'line',
  'polyline',
  'circle',
  'arc',
  'ellipse',
  'spline',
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

const SUPPORTED_KIND_SET = new Set(SUPPORTED_KINDS)

/** 对象 id 前缀 → 计数器字段（与 geo-transform `COUNTER_FIELD` 同值）。 */
const COUNTER_BY_PREFIX = Object.freeze({
  pt: 'point',
  cv: 'curve',
  sf: 'surface',
  ms: 'mesh',
})

const OBJECT_ID_PATTERN = /^(pt|cv|sf|ms)-(\d+)$/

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

function fail(message, code = 'geo-invalid-parameter') {
  return { ok: false, code, message }
}

function round(value) {
  return Number(value.toFixed(COORD_DIGITS))
}

function roundPoint(point) {
  return [round(point[0]), round(point[1]), round(point[2])]
}

function roundVector(vector) {
  return [round(vector[0]), round(vector[1]), round(vector[2])]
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

/** 单位化；零向量返回 null（调用方按“字段非法”拒绝，而不是写一个假方向）。 */
function unit(vector) {
  const length = Math.hypot(vector[0], vector[1], vector[2])
  if (!(length > 0)) return null
  return [vector[0] / length, vector[1] / length, vector[2] / length]
}

/**
 * 规范化镜像平面：复制 origin、单位化 normal。
 *
 * 接受 `{origin, normal}` 或 CPlane（`{origin, xAxis, yAxis, normal}` 同形）；
 * 缺 origin 回退世界原点（世界平面常见），缺/零法向返回 null——没有法向就
 * 没有平面，不能默默用 XY 顶替。
 *
 * @param {unknown} plane
 * @returns {{origin:[number,number,number], normal:[number,number,number]}|null}
 */
export function normalizeMirrorPlane(plane) {
  if (!isRecord(plane)) return null
  const origin = isVec3(plane.origin) ? [plane.origin[0], plane.origin[1], plane.origin[2]] : [0, 0, 0]
  const normal = isVec3(plane.normal) ? unit(plane.normal) : null
  if (normal === null) return null
  return { origin, normal }
}

/**
 * 镜像平面选择键 → 平面描述；`cplane` 使用调用方当前工作平面。
 *
 * @param {string} key `cplane` / `world-xy` / `world-yz` / `world-zx`
 * @param {unknown} [cplane] 当前 CPlane（键为 cplane 时使用）
 * @returns {{origin:[number,number,number], normal:[number,number,number]}|null}
 */
export function resolveMirrorPlane(key, cplane) {
  if (key === 'cplane' || key === undefined || key === null) {
    return normalizeMirrorPlane(cplane)
  }
  if (typeof key !== 'string' || !Object.hasOwn(WORLD_MIRROR_PLANES, key)) return null
  return normalizeMirrorPlane(WORLD_MIRROR_PLANES[key])
}

/**
 * 点关于平面的反射：`p' = p − 2·d·n̂`，`d = dot(p − origin, n̂)`。
 *
 * @param {unknown} point 世界坐标 [x, y, z]
 * @param {unknown} plane `{origin, normal}` 或 CPlane
 * @returns {number[]|null} 非法输入返回 null（不抛异常）
 */
export function reflectPoint(point, plane) {
  if (!isVec3(point)) return null
  const normalized = normalizeMirrorPlane(plane)
  if (normalized === null) return null
  const distance = dot(subtract(point, normalized.origin), normalized.normal)
  return roundPoint(subtract(point, multiply(normalized.normal, 2 * distance)))
}

/**
 * 方向/自由向量关于平面的反射：`v' = v − 2·dot(v, n̂)·n̂`（不平移）。
 *
 * @param {unknown} vector
 * @param {unknown} plane
 * @returns {number[]|null}
 */
export function reflectVector(vector, plane) {
  if (!isVec3(vector)) return null
  const normalized = normalizeMirrorPlane(plane)
  if (normalized === null) return null
  const parallel = dot(vector, normalized.normal)
  return roundVector(subtract(vector, multiply(normalized.normal, 2 * parallel)))
}

/**
 * 矩形阵列变换：`countX × countY × countZ` 个平移，**含零位移那一份**。
 *
 * 为什么含零位移：产品语义是“源保留 + 生成 N 个副本”，N 就是三个方向数量的
 * 乘积；2×2 因此是 4 个副本（其中一份与原对象重合，便于先看到阵列规则）。
 * 若按“总数含源”实现，2×2 只建 3 份，与验收口径（4 副本）不一致。
 *
 * 顺序固定为 X 最快、Y 次之、Z 最慢，测试与提示文案都依赖这个顺序。
 *
 * @param {number[]} counts `[countX, countY, countZ]`，每项 1–50 的整数
 * @param {number[]} spacing `[spacingX, spacingY, spacingZ]`（米）
 * @returns {{ok:true, transforms:object[], count:number, counts:number[], spacing:number[]}
 *   | {ok:false, code:string, message:string}}
 */
export function rectangularArrayTransforms(counts, spacing) {
  if (!Array.isArray(counts) || counts.length < 3) {
    return fail('矩形阵列数量需要三个整数 [countX, countY, countZ]。')
  }
  const labels = ['X', 'Y', 'Z']
  for (let index = 0; index < 3; index += 1) {
    const value = counts[index]
    if (
      !Number.isInteger(value) ||
      value < ARRAY_RECT_COUNT_MIN ||
      value > ARRAY_RECT_COUNT_MAX
    ) {
      return fail(
        `矩形阵列 ${labels[index]} 向数量须为 ${ARRAY_RECT_COUNT_MIN}–${ARRAY_RECT_COUNT_MAX} 的整数（收到 ${String(value)}）。`,
      )
    }
  }
  const total = counts[0] * counts[1] * counts[2]
  if (total > ARRAY_MAX_ITEMS) {
    return fail(
      `矩形阵列总数 ${total} 超过上限 ${ARRAY_MAX_ITEMS}；请减少某一方向的数量（当前 ${counts.join('×')}）。`,
    )
  }
  if (!isVec3(spacing)) {
    return fail('矩形阵列间距需要三个有限数字 [spacingX, spacingY, spacingZ]（米）。')
  }
  const transforms = []
  for (let k = 0; k < counts[2]; k += 1) {
    for (let j = 0; j < counts[1]; j += 1) {
      for (let i = 0; i < counts[0]; i += 1) {
        transforms.push({
          kind: 'move',
          delta: [i * spacing[0], j * spacing[1], k * spacing[2]],
        })
      }
    }
  }
  return {
    ok: true,
    transforms,
    count: total,
    counts: [counts[0], counts[1], counts[2]],
    spacing: [spacing[0], spacing[1], spacing[2]],
  }
}

/**
 * 环形阵列变换：绕 `(center, axis)` 均匀旋转 `count` 份，**含零角那一份**。
 *
 * 角度步长口径（写进提示与单测，避免“180° 排 4 个到底多宽”的歧义）：
 *  - `angle = 360`：闭合环，`step = 360 / count`（终点与起点重合，不重复建）；
 *  - `angle < 360`：开口扇，`step = angle / (count − 1)`（首尾都落在角度边界上）。
 * 这是“填满指定角度”的常见 CAD 口径；0° 时所有副本与源重合，由调用方自行判断
 * 是否有意义，函数本身不替用户改参数（只校验范围）。
 *
 * @param {number} count 2–200 的整数
 * @param {number} angleDegrees 0–360（度）
 * @param {number[]} center 旋转中心 [x, y, z]
 * @param {number[]} axis 旋转轴（非零；内部单位化）
 * @returns {{ok:true, transforms:object[], count:number, stepDegrees:number, closed:boolean}
 *   | {ok:false, code:string, message:string}}
 */
export function ringArrayTransforms(count, angleDegrees, center, axis) {
  if (
    !Number.isInteger(count) ||
    count < ARRAY_RING_COUNT_MIN ||
    count > ARRAY_RING_COUNT_MAX
  ) {
    return fail(
      `环形阵列数量须为 ${ARRAY_RING_COUNT_MIN}–${ARRAY_RING_COUNT_MAX} 的整数（收到 ${String(count)}）。`,
    )
  }
  if (!Number.isFinite(angleDegrees) || angleDegrees < 0 || angleDegrees > 360) {
    return fail('环形阵列角度须在 0–360 度之间。')
  }
  if (!isVec3(center)) {
    return fail('环形阵列中心需要三个有限数字 [x, y, z]（米）。')
  }
  const axisUnit = isVec3(axis) ? unit(axis) : null
  if (axisUnit === null) {
    return fail('环形阵列轴必须是三个有限数字组成的非零向量。')
  }
  // 360 与 359.999… 的判定必须明确：只有“恰好整圈”才走闭合步长，否则
  // 用户输入 359.9 会悄悄少一段，看起来像阵列缺了一块。
  const closed = Math.abs(angleDegrees - 360) <= 1e-9
  const stepDegrees = closed ? 360 / count : angleDegrees / (count - 1)
  const transforms = []
  for (let index = 0; index < count; index += 1) {
    transforms.push({
      kind: 'rotate',
      angle: ((stepDegrees * index) * Math.PI) / 180,
      axis: [axisUnit[0], axisUnit[1], axisUnit[2]],
      center: [center[0], center[1], center[2]],
    })
  }
  return { ok: true, transforms, count, stepDegrees, closed }
}

/* ───────────────────────── 镜像：自身字段 ───────────────────────── */

/**
 * 椭圆反射后的 (normal, rotation)：把旧主轴方向反射过去，再投到新基上重算角度。
 *
 * 不做 `-rotation`：`planeBasis` 对法向的分段选择会让基向量不一定随反射连续，
 * 详见文件头注释。返回的 normal 已是单位向量；rotation 不取整（角度本身会被
 * 后续圆周采样使用，提前截断会累积误差）。
 *
 * @returns {{ok:true, fields:object}|{ok:false, message:string}}
 */
function reflectedEllipseFields(object, plane) {
  const normal = isVec3(object.normal) ? unit(object.normal) : null
  if (normal === null) return fail(`椭圆 ${object.id} 的法向无效，无法镜像。`)
  const reflectedNormal = reflectVector(normal, plane)
  if (reflectedNormal === null) return fail(`椭圆 ${object.id} 的法向无法反射。`)
  const nextNormal = unit(reflectedNormal)
  if (nextNormal === null) return fail(`椭圆 ${object.id} 的法向反射后退化，无法镜像。`)
  const basisOld = planeBasis(normal)
  const basisNew = planeBasis(nextNormal)
  const rotation = Number.isFinite(object.rotation) ? object.rotation : 0
  const majorOld = add(
    multiply(basisOld.u, Math.cos(rotation)),
    multiply(basisOld.v, Math.sin(rotation)),
  )
  const majorNew = reflectVector(majorOld, plane)
  if (majorNew === null) return fail(`椭圆 ${object.id} 的主轴方向无法反射。`)
  return {
    ok: true,
    fields: {
      normal: roundVector(nextNormal),
      rotation: Math.atan2(dot(majorNew, basisNew.v), dot(majorNew, basisNew.u)),
    },
  }
}

/** 网格反射：顶点按平面反射，法向“反射后取反”再单位化（理由见文件头）。 */
function mirroredMeshFields(object, plane) {
  const geometry = decodeMeshGeometry(object)
  if (geometry === null) return fail(`网格 ${object.id} 的几何无法解码，无法镜像。`)
  const source = geometry.positions
  const positions = new Float32Array(source.length)
  for (let index = 0; index + 2 < source.length; index += 3) {
    const reflected = reflectPoint(
      [source[index] ?? 0, source[index + 1] ?? 0, source[index + 2] ?? 0],
      plane,
    )
    if (reflected === null) return fail(`网格 ${object.id} 的顶点无法反射。`)
    positions[index] = reflected[0]
    positions[index + 1] = reflected[1]
    positions[index + 2] = reflected[2]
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
      const reflected = reflectVector(vector, plane)
      if (reflected === null) return fail(`网格 ${object.id} 的法向无法反射。`)
      const flipped = unit([-reflected[0], -reflected[1], -reflected[2]])
      normals[index] = flipped?.[0] ?? vector[0]
      normals[index + 1] = flipped?.[1] ?? vector[1]
      normals[index + 2] = flipped?.[2] ?? vector[2]
    }
  }
  const encoded = encodeMeshGeometry(
    positions,
    new Uint32Array(geometry.indices),
    normals,
  )
  if (encoded === null) return fail(`网格 ${object.id} 重新编码失败。`)
  const fields = {
    positionsBase64: encoded.positionsBase64,
    indicesBase64: encoded.indicesBase64,
  }
  if (encoded.normalsBase64 !== undefined) fields.normalsBase64 = encoded.normalsBase64
  return { ok: true, fields }
}

/** 曲线是否使用 v3 自带坐标（数组）。 */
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
      return Array.isArray(object.start) || Array.isArray(object.through) || Array.isArray(object.end)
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

/** v3 曲线的全部坐标字段在镜像下的新值（圆心/端点/拟合点/极点 + 法向/主轴）。 */
function mirroredCoordinateCurveFields(object, plane) {
  const reflectAll = (values) =>
    (Array.isArray(values) ? values : []).map((value) => reflectPoint(value, plane))
  switch (object.kind) {
    case 'line': {
      const start = reflectPoint(object.start, plane)
      const end = reflectPoint(object.end, plane)
      return start === null || end === null ? null : { start, end }
    }
    case 'polyline':
      return { points: reflectAll(object.points) }
    case 'circle': {
      const center = reflectPoint(object.center, plane)
      const normal = isVec3(object.normal) ? reflectVector(object.normal, plane) : null
      return center === null || normal === null ? null : { center, normal: roundVector(normal) }
    }
    case 'arc': {
      const start = reflectPoint(object.start, plane)
      const through = reflectPoint(object.through, plane)
      const end = reflectPoint(object.end, plane)
      return start === null || through === null || end === null
        ? null
        : { start, through, end }
    }
    case 'ellipse': {
      const center = reflectPoint(object.center, plane)
      const extra = reflectedEllipseFields(object, plane)
      if (center === null || extra.ok !== true) return null
      return { center, ...extra.fields }
    }
    case 'spline':
      return { fitPoints: reflectAll(object.fitPoints) }
    case 'nurbs-curve':
      return { controlPoints: reflectAll(object.controlPoints) }
    default:
      return null
  }
}

/**
 * 对象的**非坐标自身字段**在镜像下的新值（点引用不在这里处理）。
 *
 * 线/折线/弧/样条/NURBS/平面/放样/扫掠/补面/trimmed/offset 的几何全部来自
 * 点引用或来源链，点被反射后它们自动跟随，因此返回空 patch。
 *
 * @returns {{ok:true, fields:object}|{ok:false, message:string}}
 */
function mirroredNonPointFields(object, plane) {
  if (hasCoordinateCurvePoints(object)) {
    const fields = mirroredCoordinateCurveFields(object, plane)
    return fields === null
      ? fail(`曲线 ${object.id} 的坐标无效，无法镜像。`)
      : { ok: true, fields }
  }
  switch (object.kind) {
    case 'point':
      // 点坐标由 buildMirrorPatches / buildMirrorCopy 的点分支处理，这里不重复。
      return { ok: true, fields: {} }
    case 'circle': {
      const reflected = isVec3(object.normal) ? reflectVector(object.normal, plane) : null
      if (reflected === null) return fail(`圆 ${object.id} 的法向无效，无法镜像。`)
      return { ok: true, fields: { normal: reflected } }
    }
    case 'ellipse':
      return reflectedEllipseFields(object, plane)
    case 'extrude-surface': {
      const reflected = isVec3(object.vector) ? reflectVector(object.vector, plane) : null
      if (reflected === null) return fail(`拉伸面 ${object.id} 的拉伸向量无效，无法镜像。`)
      return { ok: true, fields: { vector: reflected } }
    }
    case 'revolve-surface': {
      const axisOrigin = isVec3(object.axisOrigin)
        ? reflectPoint(object.axisOrigin, plane)
        : null
      if (axisOrigin === null) return fail(`旋转面 ${object.id} 的轴起点无效，无法镜像。`)
      const reflectedDirection = isVec3(object.axisDirection)
        ? reflectVector(object.axisDirection, plane)
        : null
      const axisDirection = reflectedDirection === null ? null : unit(reflectedDirection)
      if (axisDirection === null) return fail(`旋转面 ${object.id} 的轴方向无效，无法镜像。`)
      return { ok: true, fields: { axisOrigin, axisDirection: roundVector(axisDirection) } }
    }
    case 'mesh':
      return mirroredMeshFields(object, plane)
    default:
      if (!SUPPORTED_KIND_SET.has(object.kind)) {
        return fail(`对象 ${object.id} 的类型 ${String(object.kind)} 不支持镜像。`)
      }
      return { ok: true, fields: {} }
  }
}

/* ───────────────────────── 选择 / 点引用 ───────────────────────── */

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

/** 对象自身引用的几何对象 id（v4 曲线引用 + v3 点引用）；与 geo-transform 同规则。 */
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
 * 收集对象依赖的**可镜像几何对象**（点或 v4 曲线；来源曲面递归）。
 *
 * 与 geo-transform 的 collectGeometryTargets 同口径：坐标曲线自己进目标集，
 * 旧点引用入参仍按点走；trimmed/joined 曲面的来源曲面继续往内。
 */
function collectPointTargets(document, object, targets, depth = 0) {
  if (object === undefined || object === null) return false
  if (depth > MAX_CHAIN_DEPTH) return false
  if (typeof object.id !== 'string') return false
  if (object.kind === 'point') {
    targets.set(object.id, object)
    return true
  }
  if (CURVE_KINDS.has(object.kind)) {
    if (object.kind === 'trimmed-curve' || object.kind === 'offset-curve') {
      return collectPointTargets(document, findObject(document, object.source), targets, depth + 1)
    }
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
    const target = findObject(document, ref)
    if (target === undefined) return false
    if (
      target.kind === 'trimmed-surface' ||
      target.kind === 'joined-surface' ||
      target.kind === 'offset-surface' ||
      target.kind === 'shell-surface'
    ) {
      if (!collectPointTargets(document, target, targets, depth + 1)) return false
      continue
    }
    if (!collectPointTargets(document, target, targets, depth + 1)) return false
  }
  return true
}

/**
 * 需要补“非坐标字段”的对象：选中对象 + trimmed/offset 的来源链。
 *
 * 为什么把未选中的来源对象也列进来：移动修剪/偏移曲线时，几何其实由来源
 * 曲线决定；只反射来源的点（圆心）而不反射圆的法向，镜像平面不与该圆平面
 * 重合时图形会是错的。来源对象本来就会因共享点被移动，这里把它的法向/轴
 * 一起反射，语义与复制模式（克隆来源后整体反射）保持一致。
 */
function mirrorPatchTargetsOf(document, objects) {
  const targets = []
  const seen = new Set()
  const visit = (object, depth) => {
    if (object === undefined || object === null || seen.has(object.id)) return
    seen.add(object.id)
    targets.push(object)
    if (depth > MAX_CHAIN_DEPTH) return
    if (object.kind === 'trimmed-curve' || object.kind === 'offset-curve') {
      visit(findObject(document, object.source), depth + 1)
    }
  }
  for (const object of objects) visit(object, 0)
  return targets
}

/** 选中对象 + 来源链的可镜像性检查；未知 kind 给出可读原因（零写入）。 */
function checkMirrorKinds(document, objects) {
  const checked = new Set()
  const visit = (object, depth) => {
    if (object === undefined || object === null) return null
    if (checked.has(object.id)) return null
    checked.add(object.id)
    if (!SUPPORTED_KIND_SET.has(object.kind)) {
      return `对象 ${object.id} 的类型 ${String(object.kind)} 不支持镜像。`
    }
    if (depth > MAX_CHAIN_DEPTH) return `对象 ${object.id} 的引用链过深，无法镜像。`
    if (object.kind === 'trimmed-curve' || object.kind === 'offset-curve') {
      const source = findObject(document, object.source)
      if (source === undefined) return `对象 ${object.id} 的来源曲线不存在，无法镜像。`
      return visit(source, depth + 1)
    }
    return null
  }
  for (const object of objects) {
    const issue = visit(object, 0)
    if (issue !== null) return issue
  }
  return null
}

/** 校验选择：对象存在、可见、未锁定。 */
function resolveSelection(document, ids, actionText) {
  if (!isArchDocument(document)) return fail('几何文档尚未加载。')
  if (!Array.isArray(ids) || ids.length === 0) {
    return fail(`先选择要${actionText}的几何对象。`)
  }
  const objects = []
  for (const id of ids) {
    if (typeof id !== 'string' || id === '') return fail('选择里包含无效的对象 id。')
    const object = findObject(document, id)
    if (object === undefined) return fail(`对象 ${id} 已不存在，请重新选择。`)
    if (!isObjectVisible(document, object)) return fail(`对象 ${id} 已隐藏，不能${actionText}。`)
    if (isObjectLocked(document, object)) {
      return fail(`对象 ${id} 在锁定图层上，不能${actionText}。`)
    }
    objects.push(object)
  }
  return { ok: true, objects }
}

/* ───────────────────────── 镜像：移动（patch） ───────────────────────── */

/**
 * 反射选中对象 → 批量更新补丁（移动模式）。
 *
 * 先收集点集、再补自身字段，顺序与 `buildTransformPatches` 一致（点在前）；
 * 整批可在一次 `update/batch` 里提交，服务端写一条 undo。
 *
 * @param {object} document
 * @param {string[]} ids
 * @param {{origin:number[], normal:number[]}} plane
 * @returns {{ok:true, patches:Array<{id:string,patch:object}>, pointIds:string[], patchedIds:string[],
 *   selectedCount:number, plane:object}|{ok:false, code?:string, message:string}}
 */
export function buildMirrorPatches(document, ids, plane) {
  const normalized = normalizeMirrorPlane(plane)
  if (normalized === null) return fail('镜像平面无效（需要 origin 与非零 normal）。')
  const selection = resolveSelection(document, ids, '镜像')
  if (!selection.ok) return selection

  const kindIssue = checkMirrorKinds(document, selection.objects)
  if (kindIssue !== null) return fail(kindIssue)

  const targets = new Map()
  for (const object of selection.objects) {
    if (!collectPointTargets(document, object, targets)) {
      return fail(`对象 ${object.id} 的引用链无法解析（缺少点/曲线或来源曲面），不能镜像。`)
    }
  }

  const patches = []
  const pointIds = []
  const curveIds = []
  for (const [targetId, target] of targets) {
    if (target.kind === 'point') {
      const reflected = isVec3(target.point) ? reflectPoint(target.point, normalized) : null
      if (reflected === null) return fail(`点 ${targetId} 的坐标无效，不能镜像。`)
      patches.push({ id: targetId, patch: { point: reflected } })
      pointIds.push(targetId)
      continue
    }
    // v3/v4 曲线的坐标字段直接在补丁里反射（与 geo-transform 同口径）。
    const coordinate = mirroredCoordinateCurveFields(target, normalized)
    if (coordinate === null) return fail(`曲线 ${targetId}（${target.kind}）的坐标无效，不能镜像。`)
    patches.push({ id: targetId, patch: coordinate })
    curveIds.push(targetId)
  }

  const patchedIds = [...pointIds, ...curveIds]
  // 选中对象与 trimmed/offset 来源链都要补自身字段；同一个来源只补一次，
  // 避免选中对象恰好也是另一条修剪曲线的来源时写两条相同 patch。
  for (const object of mirrorPatchTargetsOf(document, selection.objects)) {
    const extra = mirroredNonPointFields(object, normalized)
    if (!extra.ok) return extra
    if (Object.keys(extra.fields).length === 0) continue
    if (patchedIds.includes(object.id)) continue
    patches.push({ id: object.id, patch: extra.fields })
    patchedIds.push(object.id)
  }
  return {
    ok: true,
    patches,
    pointIds,
    patchedIds,
    selectedCount: selection.objects.length,
    plane: normalized,
  }
}

/* ───────────────────────── 镜像：复制（create） ───────────────────────── */

/**
 * 镜像复制 → 批量创建规格（复制模式，源对象保留）。
 *
 * 复用应用内剪贴板的两步：`collectClipboard` 收自包含快照（选中 + 依赖点/
 * 来源链），`remapClipboard` 按目标文档计数器预测新 id 并重写引用；随后把每个
 * 克隆定义反射。预测 id 必须由调用方在 `createBatch` 响应里逐项核对，不一致
 * 就 undo（见 index.js）——几何反射本身也不会写旧 id。
 *
 * @param {object} document
 * @param {string[]} ids
 * @param {{origin:number[], normal:number[]}} plane
 * @returns {{ok:true, specs:object[], objects:object[], expectedIds:string[],
 *   selectedCopyIds:string[], warnings:string[], plane:object}
 *   |{ok:false, code?:string, message:string, warnings?:string[]}}
 */
export function buildMirrorCopy(document, ids, plane) {
  const normalized = normalizeMirrorPlane(plane)
  if (normalized === null) return fail('镜像平面无效（需要 origin 与非零 normal）。')
  const selection = resolveSelection(document, ids, '镜像')
  if (!selection.ok) return selection

  const collected = collectClipboard(document, ids)
  if (collected.ok !== true) return collected
  const remapped = remapClipboard(
    collected.payload,
    isRecord(document.counters) ? document.counters : {},
    document.layers,
    document.currentLayerId,
  )
  if (remapped.ok !== true) return remapped

  const objects = []
  for (const object of remapped.objects) {
    if (object.kind === 'point') {
      const reflected = isVec3(object.point) ? reflectPoint(object.point, normalized) : null
      if (reflected === null) return fail(`点 ${object.id} 的坐标无效，无法镜像复制。`)
      objects.push({ ...object, point: reflected })
      continue
    }
    const extra = mirroredNonPointFields(object, normalized)
    if (!extra.ok) return extra
    objects.push({ ...object, ...extra.fields })
  }
  return {
    ok: true,
    specs: clipboardCreateSpecs(objects),
    objects,
    expectedIds: objects.map((object) => object.id),
    selectedCopyIds: [...remapped.rootIds],
    warnings: [...(collected.warnings ?? []), ...(remapped.warnings ?? [])],
    plane: normalized,
  }
}

/* ───────────────────────── 阵列：复制（create） ───────────────────────── */

/** 椭圆在旋转下的 (normal, rotation)：与 geo-transform 的旋转分支同策略。 */
function rotatedEllipseFields(object, op) {
  const normal = isVec3(object.normal) ? unit(object.normal) : null
  const rotatedNormal = normal === null ? null : transformVector(normal, op)
  const nextNormal = rotatedNormal === null ? null : unit(rotatedNormal)
  if (normal === null || nextNormal === null) return null
  const basisOld = planeBasis(normal)
  const basisNew = planeBasis(nextNormal)
  const rotation = Number.isFinite(object.rotation) ? object.rotation : 0
  const majorOld = add(
    multiply(basisOld.u, Math.cos(rotation)),
    multiply(basisOld.v, Math.sin(rotation)),
  )
  const majorNew = transformVector(majorOld, op)
  if (majorNew === null) return null
  return {
    normal: roundVector(nextNormal),
    rotation: Math.atan2(dot(majorNew, basisNew.v), dot(majorNew, basisNew.u)),
  }
}

/** 网格在平移/旋转下的字段：顶点跟着走；法向只在旋转时转。 */
function transformedMeshFields(object, op) {
  const geometry = decodeMeshGeometry(object)
  if (geometry === null) return fail(`网格 ${object.id} 的几何无法解码，无法阵列。`)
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
      let transformed = vector
      if (op.kind === 'rotate') {
        transformed = transformVector(vector, op) ?? vector
      }
      const normalized = unit(transformed)
      normals[index] = normalized?.[0] ?? vector[0]
      normals[index + 1] = normalized?.[1] ?? vector[1]
      normals[index + 2] = normalized?.[2] ?? vector[2]
    }
  }
  const encoded = encodeMeshGeometry(
    positions,
    new Uint32Array(geometry.indices),
    normals,
  )
  if (encoded === null) return fail(`网格 ${object.id} 重新编码失败。`)
  const fields = {
    positionsBase64: encoded.positionsBase64,
    indicesBase64: encoded.indicesBase64,
  }
  if (encoded.normalsBase64 !== undefined) fields.normalsBase64 = encoded.normalsBase64
  return { ok: true, fields }
}

/** v3 曲线坐标字段在平移/旋转下的新值。 */
function transformedCoordinateCurveFields(object, op) {
  const movePoint = (value) => transformPoint(value, op)
  const movePoints = (values) =>
    (Array.isArray(values) ? values : []).map((value) => movePoint(value))
  switch (object.kind) {
    case 'line': {
      const start = movePoint(object.start)
      const end = movePoint(object.end)
      return start === null || end === null ? null : { start, end }
    }
    case 'polyline':
      return { points: movePoints(object.points) }
    case 'circle': {
      const center = movePoint(object.center)
      if (center === null) return null
      if (op.kind === 'rotate') {
        const rotated = isVec3(object.normal) ? transformVector(object.normal, op) : null
        const normal = rotated === null ? null : unit(rotated)
        if (normal === null) return null
        return { center, normal: roundVector(normal) }
      }
      return { center }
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
      if (op.kind === 'rotate') {
        const fields = rotatedEllipseFields(object, op)
        return fields === null ? null : { center, ...fields }
      }
      return { center }
    }
    case 'spline':
      return { fitPoints: movePoints(object.fitPoints) }
    case 'nurbs-curve':
      return { controlPoints: movePoints(object.controlPoints) }
    default:
      return null
  }
}

/** 对象的非坐标自身字段在平移/旋转下的新值（阵列只有这两种变换）。 */
function transformedNonPointFields(object, op) {
  if (hasCoordinateCurvePoints(object)) {
    const fields = transformedCoordinateCurveFields(object, op)
    return fields === null
      ? fail(`曲线 ${object.id} 的坐标无法变换。`)
      : { ok: true, fields }
  }
  if (op.kind === 'move') {
    // 平移只动坐标：圆/椭圆的法向与转轴、拉伸向量、旋转轴方向都不变。
    // 网格顶点要平移，所以 mesh 仍走下面（不能用“空 patch”绕过去）。
    if (object.kind === 'mesh') return transformedMeshFields(object, op)
    return { ok: true, fields: {} }
  }
  switch (object.kind) {
    case 'circle': {
      const rotated = isVec3(object.normal) ? transformVector(object.normal, op) : null
      const normal = rotated === null ? null : unit(rotated)
      if (normal === null) return fail(`圆 ${object.id} 的法向无效，无法阵列。`)
      return { ok: true, fields: { normal: roundVector(normal) } }
    }
    case 'ellipse': {
      const fields = rotatedEllipseFields(object, op)
      if (fields === null) return fail(`椭圆 ${object.id} 的法向/主轴无效，无法阵列。`)
      return { ok: true, fields }
    }
    case 'extrude-surface': {
      const rotated = isVec3(object.vector) ? transformVector(object.vector, op) : null
      if (rotated === null) return fail(`拉伸面 ${object.id} 的拉伸向量无效，无法阵列。`)
      return { ok: true, fields: { vector: rotated } }
    }
    case 'revolve-surface': {
      const axisOrigin = isVec3(object.axisOrigin)
        ? transformPoint(object.axisOrigin, op)
        : null
      if (axisOrigin === null) return fail(`旋转面 ${object.id} 的轴起点无效，无法阵列。`)
      const rotated = isVec3(object.axisDirection)
        ? transformVector(object.axisDirection, op)
        : null
      const axisDirection = rotated === null ? null : unit(rotated)
      if (axisDirection === null) return fail(`旋转面 ${object.id} 的轴方向无效，无法阵列。`)
      return { ok: true, fields: { axisOrigin, axisDirection: roundVector(axisDirection) } }
    }
    case 'mesh':
      return transformedMeshFields(object, op)
    case 'point':
      return { ok: true, fields: {} }
    default:
      if (!SUPPORTED_KIND_SET.has(object.kind)) {
        return fail(`对象 ${object.id} 的类型 ${String(object.kind)} 不支持阵列。`)
      }
      return { ok: true, fields: {} }
  }
}

/** 单个克隆定义 + 一个平移/旋转变换 → 新定义（引用不动，只动自身几何）。 */
function transformDefinition(object, op) {
  if (object.kind === 'point') {
    const transformed = isVec3(object.point) ? transformPoint(object.point, op) : null
    if (transformed === null) return fail(`点 ${object.id} 的坐标无效，无法阵列。`)
    return { ok: true, definition: { ...object, point: transformed } }
  }
  const extra = transformedNonPointFields(object, op)
  if (!extra.ok) return extra
  return { ok: true, definition: { ...object, ...extra.fields } }
}

/** 按新 id 的 `前缀-数字` 推进计数器（让下一份克隆的预测 id 接着往后排）。 */
function advanceCounters(counters, objects) {
  for (const object of objects) {
    const match = OBJECT_ID_PATTERN.exec(object.id)
    if (match === null) continue
    const field = COUNTER_BY_PREFIX[match[1]]
    const value = Number(match[2])
    if (field === undefined || !Number.isFinite(value)) continue
    if (!Number.isFinite(counters[field]) || value > counters[field]) counters[field] = value
  }
}

/**
 * 阵列复制 → 批量创建规格（复制模式，源对象保留）。
 *
 * 每份副本都从**同一份**剪贴板快照重新 `remapClipboard`，但传入的计数器逐份
 * 推进，因此第 2 份克隆拿到的是新的 `pt-N/cv-N`（不会和第一份撞 id）。所有
 * 副本的 spec 合并成**一个** `createBatch` 请求 = 一条 undo；调用方核对
 * `created.ids` 与 `expectedIds` 逐项一致，不一致整批 undo。
 *
 * @param {object} document
 * @param {string[]} ids
 * @param {object[]} rawTransforms 平移/旋转 op 列表（数量即副本数）
 * @returns {{ok:true, specs:object[], objects:object[], expectedIds:string[],
 *   selectedCopyIds:string[], copies:number, warnings:string[]}
 *   |{ok:false, code?:string, message:string}}
 */
export function buildArrayCopy(document, ids, rawTransforms) {
  if (!isArchDocument(document)) return fail('几何文档尚未加载。')
  if (!Array.isArray(ids) || ids.length === 0) {
    return fail('先选择要阵列的几何对象。')
  }
  if (!Array.isArray(rawTransforms) || rawTransforms.length === 0) {
    return fail('阵列至少需要一个变换。')
  }
  if (rawTransforms.length > ARRAY_MAX_ITEMS) {
    return fail(`阵列副本数 ${rawTransforms.length} 超过上限 ${ARRAY_MAX_ITEMS}。`)
  }
  const selection = resolveSelection(document, ids, '阵列')
  if (!selection.ok) return selection

  const normalized = []
  for (const raw of rawTransforms) {
    const result = normalizeTransformOp(raw)
    if (!result.ok) return fail(`阵列变换无效：${result.message}`)
    if (result.op.kind !== 'move' && result.op.kind !== 'rotate') {
      return fail(`阵列只支持平移/旋转，收到 ${String(result.op.kind)}。`)
    }
    normalized.push(result.op)
  }

  const collected = collectClipboard(document, ids)
  if (collected.ok !== true) return collected
  const counters = {
    ...(isRecord(document.counters) ? document.counters : {}),
  }
  const specs = []
  const objects = []
  const expectedIds = []
  const selectedCopyIds = []
  for (const op of normalized) {
    const remapped = remapClipboard(
      collected.payload,
      counters,
      document.layers,
      document.currentLayerId,
    )
    if (remapped.ok !== true) return remapped
    const batch = []
    for (const object of remapped.objects) {
      const transformed = transformDefinition(object, op)
      if (!transformed.ok) return transformed
      batch.push(transformed.definition)
      expectedIds.push(transformed.definition.id)
    }
    specs.push(...clipboardCreateSpecs(batch))
    objects.push(...batch)
    selectedCopyIds.push(...remapped.rootIds)
    advanceCounters(counters, remapped.objects)
  }
  return {
    ok: true,
    specs,
    objects,
    expectedIds,
    selectedCopyIds,
    copies: normalized.length,
    warnings: [...(collected.warnings ?? [])],
  }
}
