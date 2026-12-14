/**
 * ArchDocument v5 → 3dm（曲线统一为 nurbs-curve + primitive）。
 *
 * 图层按“父先于子”的顺序写入（3dm 的子图层 `parentLayerId` 必须指向已存在
 * 的父图层 guid），颜色/可见/锁定逐项映射；对象按文档顺序逐类写入，几何
 * 语义逐类对应：
 *
 *  - point 直接用 rhino3dm 的 `Point`；
 *  - 曲线统一后文档只有 `nurbs-curve`，导出按派生提示（`curvePrimitive`）分派：
 *    line → `LineCurve`；polyline → `PolylineCurve`（闭合补首点）；arc → 三点
 *    `Arc.createFromPoints` + `ArcCurve`；circle/ellipse → `conic.ts` 的 9 极点
 *    clamped 有理二次 NURBS；spline / 无提示的自由 NURBS → 直接写极点/权/节点
 *    （`nurbs.ts`），**不经拟合点**。提示写失败时退回直接写极点，仍精确；
 *  - mesh 按三角面写入，normals 有就一并带上；
 *  - 块定义 → 3dm `InstanceDefinition`，块实例 → `InstanceReference`（P251/B3）。
 *    嵌套定义按“内层先写”的拓扑顺序落盘，所以外层定义里的嵌套实例能引用到
 *    已存在的 3dm 定义 guid；实例变换写成 3dm 4×4 矩阵（BiO 的
 *    `insert + Rz(rotation)·(scale⊙p)` 是它的子集）。
 *
 * trimmed/offset/surface 等 M6 未覆盖的类型**不伪造几何**，逐条写 warning。
 */

import {
  curveShapeToNurbs,
  decodeMeshBase64,
  decodeMeshDef,
  decodeMeshPoly,
  hasGeoErrors,
  validateArchDocument,
} from '@building-in-one/bio-geo'
import type {
  ArchDocument,
  GeoBlockDefinitionDef,
  GeoBlockInstanceDef,
  GeoBrepDef,
  GeoCurveDef,
  GeoCurveShape,
  GeoLayerId,
  GeoNurbsCurveShape,
  GeoObjectDef,
  GeoObjectId,
  Vec3,
} from '@building-in-one/bio-geo'
import type {
  Curve,
  File3dm,
  GeometryBase,
  InstanceReference,
  ObjectAttributes,
  Transform,
} from 'rhino3dm'

import { addVec, colorFromHex, planeBasis, scaleVec } from './basis.ts'
import { buildConicNurbs } from './conic.ts'
import { EmbindDisposer } from './dispose.ts'
import { writeNurbsShape } from './nurbs.ts'
import { rhino } from './rhino.ts'
import { Bio3dmError } from './types.ts'
import type { Export3dmResult } from './types.ts'

function toArray(point: Vec3): [number, number, number] {
  return [point[0], point[1], point[2]]
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** 图层在树中的深度：父先于子写 3dm 时用（不信任 `order` 是否拓扑有序）。 */
function layerDepth(
  layer: ArchDocument['layers'][number],
  byId: ReadonlyMap<GeoLayerId, ArchDocument['layers'][number]>,
): number {
  let depth = 0
  const seen = new Set<GeoLayerId>([layer.id])
  let parentId = layer.parentId
  while (parentId !== undefined) {
    if (seen.has(parentId)) break
    seen.add(parentId)
    depth += 1
    parentId = byId.get(parentId)?.parentId
  }
  return depth
}

/** 对象属性：图层索引 + style 的可见/锁定/颜色/名称。 */
function attributesFor(
  object: GeoObjectDef,
  layerIndexById: ReadonlyMap<GeoLayerId, number>,
  disposer: EmbindDisposer,
  groupIndicesByObjectId?: ReadonlyMap<GeoObjectId, readonly number[]>,
): ObjectAttributes {
  const attributes = disposer.track(new rhino.ObjectAttributes())
  const layerIndex = layerIndexById.get(object.layerId)
  if (layerIndex !== undefined) attributes.layerIndex = layerIndex
  // R5：用户字符串原样写回；3dm 的 setUserString 会覆盖同名键。
  for (const [key, value] of Object.entries(object.userStrings ?? {})) {
    attributes.setUserString(key, value)
  }
  // R5：组必须在组表建好之后按 index 挂到属性上（3dm 的成员关系存属性）。
  for (const groupIndex of groupIndicesByObjectId?.get(object.id) ?? []) {
    attributes.addToGroup(groupIndex)
  }
  const style = object.style
  if (style === undefined) return attributes
  if (style.name !== undefined && style.name.length > 0) attributes.name = style.name
  if (style.color !== undefined) {
    const color = colorFromHex(style.color)
    if (color !== undefined) {
      attributes.colorSource = rhino.ObjectColorSource.ColorFromObject
      attributes.objectColor = color
    }
  }
  if (style.visible === false) attributes.visible = false
  if (style.locked === true) attributes.mode = rhino.ObjectMode.Locked
  return attributes
}

function writeLayers(
  file: File3dm,
  document: ArchDocument,
  warnings: string[],
  disposer: EmbindDisposer,
): Map<GeoLayerId, number> {
  const layerTable = disposer.track(file.layers())
  const layerIndexById = new Map<GeoLayerId, number>()
  const rhinoLayerIdByBioId = new Map<GeoLayerId, string>()
  const byId = new Map(document.layers.map((layer) => [layer.id, layer]))
  // 父先于子：深度升序；同深度保持面板 order（稳定排序由 sort 保证）。
  const ordered = [...document.layers].sort((left, right) => {
    const depthDelta = layerDepth(left, byId) - layerDepth(right, byId)
    if (depthDelta !== 0) return depthDelta
    if (left.order !== right.order) return left.order - right.order
    return left.id.localeCompare(right.id)
  })
  for (const layer of ordered) {
    const rhinoLayer = disposer.track(new rhino.Layer())
    rhinoLayer.name = layer.name
    const color = layer.color === undefined ? undefined : colorFromHex(layer.color)
    if (color !== undefined) rhinoLayer.color = color
    rhinoLayer.visible = layer.visible
    rhinoLayer.locked = layer.locked
    // R5：图层用户字符串（3dm ON_Layer 的 ON_UserStringList）。
    for (const [key, value] of Object.entries(layer.userStrings ?? {})) {
      rhinoLayer.setUserString(key, value)
    }
    if (layer.parentId !== undefined) {
      const parentGuid = rhinoLayerIdByBioId.get(layer.parentId)
      if (parentGuid === undefined) {
        // 正常文档不会走到这里（校验器要求父图层存在）；防御性告警而不是静默建根层。
        warnings.push(`图层「${layer.name}」的父图层 ${layer.parentId} 未能先写入，已作为根图层`)
      } else {
        rhinoLayer.parentLayerId = parentGuid
      }
    }
    const index = layerTable.add(rhinoLayer)
    layerIndexById.set(layer.id, index)
    // `new Layer()` 的 id 在 add 前是全零 GUID，add 后才分配；必须回读。
    rhinoLayerIdByBioId.set(layer.id, disposer.track(layerTable.get(index)).id)
  }
  return layerIndexById
}

/**
 * R5：把文档组写成 3dm 组，并返回“对象 id → 组 index”映射。
 *
 * 3dm 的成员关系存在**对象属性**里，所以必须先把组表建好、拿到 index，再在
 * 添加对象时 `addToGroup(index)`。块定义（库对象）不在模型空间，不能进组；
 * 成员未导出（不支持类型）时该成员自然缺失，不伪造占位对象。
 */
function writeGroups(
  file: File3dm,
  document: ArchDocument,
  warnings: string[],
  disposer: EmbindDisposer,
): Map<GeoObjectId, number[]> {
  const groupIndicesByObjectId = new Map<GeoObjectId, number[]>()
  const groups = document.groups ?? []
  if (groups.length === 0) return groupIndicesByObjectId
  let table: ReturnType<File3dm['groups']>
  try {
    table = disposer.track(file.groups())
  } catch (error) {
    warnings.push(`组表创建失败（${messageOf(error)}），已跳过全部组`)
    return groupIndicesByObjectId
  }
  // 组表没有 `count`，但 3dm 的组 index 就是“按顺序 add 的第几个”（0 起）；
  // add 不会回填 rhinoGroup.index（仍是 -2147483647），所以自己维护序号。
  let writtenGroups = 0
  for (const group of groups) {
    const rhinoGroup = disposer.track(new rhino.Group())
    rhinoGroup.name = group.name
    try {
      table.add(rhinoGroup)
    } catch (error) {
      warnings.push(`组「${group.name}」写入 3dm 失败（${messageOf(error)}），已跳过`)
      continue
    }
    const groupIndex = writtenGroups
    writtenGroups += 1
    for (const objectId of group.objectIds) {
      const existing = groupIndicesByObjectId.get(objectId)
      if (existing === undefined) groupIndicesByObjectId.set(objectId, [groupIndex])
      else existing.push(groupIndex)
    }
  }
  return groupIndicesByObjectId
}

/**
 * BiO 块实例变换 → 3dm 4×4 矩阵。
 *
 * 口径与 `blockInstanceTransform` 相同：p_world = insert + Rz(θ)·(scale⊙p)。
 * 矩阵按行优先写入（`m03/m13/m23` 是平移列），不做额外的轴向/尺寸换算——
 * 几何坐标已经是米，缩放是单位无关的纯比例。
 */
function transformOfInstance(
  instance: GeoBlockInstanceDef,
  disposer: EmbindDisposer,
): Transform {
  const transform = disposer.track(rhino.Transform.identity())
  const rotation = instance.rotation ?? 0
  const scale = instance.scale ?? [1, 1, 1]
  const cos = Math.cos(rotation)
  const sin = Math.sin(rotation)
  transform.m00 = scale[0] * cos
  transform.m01 = -scale[1] * sin
  transform.m02 = 0
  transform.m03 = instance.insert[0]
  transform.m10 = scale[0] * sin
  transform.m11 = scale[1] * cos
  transform.m12 = 0
  transform.m13 = instance.insert[1]
  transform.m20 = 0
  transform.m21 = 0
  transform.m22 = scale[2]
  transform.m23 = instance.insert[2]
  transform.m30 = 0
  transform.m31 = 0
  transform.m32 = 0
  transform.m33 = 1
  return transform
}

/**
 * `InstanceReference` 的 d.ts 把构造器省成了零参；运行时签名是
 * `(parentIdefId, xform)`（见 rhino3dm 8.35 的 embind 绑定）。这里集中一处
 * 断言，避免在业务分支里散落 `as any`。
 */
function instanceReference(
  parentIdefId: string,
  transform: Transform,
  disposer: EmbindDisposer,
): InstanceReference {
  const Ctor = rhino.InstanceReference as unknown as new (
    parentIdefId: string,
    xform: Transform,
  ) => InstanceReference
  return disposer.track(new Ctor(parentIdefId, transform))
}

/** 圆弧/椭圆的平面参考轴：`xAxis`（缺省 `planeBasis(normal).u`）与第二轴。 */
function curveFrame(normal: Vec3, xAxis: Vec3 | undefined): { u: Vec3; v: Vec3 } {
  const basis = planeBasis(normal)
  if (xAxis === undefined) return basis
  const u = normalize(xAxis) ?? basis.u
  const n = normalize(normal) ?? [0, 0, 1]
  const v = normalize(cross(n, u)) ?? basis.v
  return { u, v }
}

function normalize(vector: Vec3): Vec3 | undefined {
  const length = Math.hypot(vector[0], vector[1], vector[2])
  if (!(length > 0) || !Number.isFinite(length)) return undefined
  return [vector[0] / length, vector[1] / length, vector[2] / length]
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ]
}

/** 圆/椭圆上的点：角度相对 `curveFrame` 的参考轴逆时针。 */
function conicPoint(
  center: Vec3,
  frame: { u: Vec3; v: Vec3 },
  majorRadius: number,
  minorRadius: number,
  angle: number,
): [number, number, number] {
  const point = addVec(
    center,
    addVec(
      scaleVec(frame.u, majorRadius * Math.cos(angle)),
      scaleVec(frame.v, minorRadius * Math.sin(angle)),
    ),
  )
  return [point[0], point[1], point[2]]
}

/** 逆时针扫角 (0, 2π]：与 `bio-geo` 的 `positiveSweep` 同口径。 */
function positiveSweep(startAngle: number, endAngle: number): number {
  const twoPi = Math.PI * 2
  const raw = endAngle - startAngle
  // 整圈的差值可能因浮点多出 1e-15；取模后不能把它当成一段极短弧。
  if (raw >= twoPi - 1e-9) return twoPi
  const sweep = raw % twoPi
  return sweep <= 0 ? sweep + twoPi : sweep
}

/** `xAxis` 相对 `planeBasis(normal).u` 的转角（conic 构造器用这个口径）。 */
function xAxisRotation(normal: Vec3, xAxis: Vec3 | undefined): number {
  if (xAxis === undefined) return 0
  const basis = planeBasis(normal)
  const u = normalize(xAxis)
  if (u === undefined) return 0
  return Math.atan2(
    u[0] * basis.v[0] + u[1] * basis.v[1] + u[2] * basis.v[2],
    u[0] * basis.u[0] + u[1] * basis.u[1] + u[2] * basis.u[2],
  )
}

function sameDomain(
  first: readonly [number, number],
  second: readonly [number, number],
): boolean {
  const scale = Math.max(
    1,
    Math.abs(first[0]),
    Math.abs(first[1]),
    Math.abs(second[0]),
    Math.abs(second[1]),
  )
  return (
    Math.abs(first[0] - second[0]) <= 1e-9 * scale &&
    Math.abs(first[1] - second[1]) <= 1e-9 * scale
  )
}

/**
 * 类型化曲线**在 3dm 里**的自然参数域（R7 域保持的参照）。
 *
 * - line：`[0,1]`（ON_LineCurve）；
 * - polyline：`[0, 段数]`（ON_PolylineCurve，闭合多一段）；
 * - arc/ellipse：角度区间（含整圆 `[0,2π]`）；
 * - nurbs-curve：结点域（周期曲线不判定，返回 `undefined`）；
 * - polycurve：3dm 由各段拼接，没有单一可写域，返回 `undefined`。
 */
function natural3dmDomain(object: GeoCurveDef): [number, number] | undefined {
  switch (object.kind) {
    case 'line':
      return [0, 1]
    case 'polyline': {
      if (object.vertices.length < 2) return undefined
      return [0, object.vertices.length - 1 + (object.closed ? 1 : 0)]
    }
    case 'arc':
    case 'ellipse':
      return [object.startAngle, object.endAngle]
    case 'nurbs-curve': {
      if (object.periodic || object.knots.length < 2) return undefined
      const first = object.knots[0]
      const last = object.knots[object.knots.length - 1]
      if (first === undefined || last === undefined || !(last > first)) return undefined
      return [first, last]
    }
    case 'polycurve':
      return undefined
  }
}

/**
 * 把 NURBS 曲线的结点向量仿射到 `domain`（几何逐点不变）。
 *
 * 只用于 R7 “源域 ≠ 自然域”的精确降级导出；周期曲线/退化结点返回 undefined。
 */
function mapNurbsDomain(
  shape: GeoNurbsCurveShape,
  domain: readonly [number, number],
): GeoNurbsCurveShape | undefined {
  if (shape.periodic || shape.knots.length < 2) return undefined
  const first = shape.knots[0]
  const last = shape.knots[shape.knots.length - 1]
  if (first === undefined || last === undefined || !(last > first)) return undefined
  if (sameDomain([first, last], domain)) return shape
  const scale = (domain[1] - domain[0]) / (last - first)
  return { ...shape, knots: shape.knots.map((knot) => domain[0] + (knot - first) * scale) }
}

/**
 * 类型化曲线 → 3dm 几何（逐类型映射，ADR-0061）。
 *
 * - line → `LineCurve`；polyline → `PolylineCurve`（闭合补首点）；
 * - arc → 整圆写 9 极点有理二次 `NurbsCurve`（OpenNURBS 的标准精确表示，导入端
 *   会按 conic 识别回整圆）；圆弧写三点 `ArcCurve`（精确、保留圆弧类型）；
 * - ellipse → 整椭圆写 9 极点 conic；椭圆弧写控制点 NURBS（3dm 的 `ON_Ellipse`
 *   没有角度区间；导入端按 NURBS 保留，类型降级在导出 warning 里显式说明）；
 * - polycurve → `PolyCurve` 逐段追加（各段保留自己的 Rhino 类型）；
 * - nurbs-curve → 直接写极点/权/节点。
 */
function geometryForCurve(
  object: GeoCurveDef,
  warnings: string[],
  description: string,
  disposer: EmbindDisposer,
): GeometryBase | undefined {
  /*
   * R7：文档记录了源参数域时，若与 3dm 类型自然域不同，就**精确转 NURBS 再
   * 仿射结点**写出（几何不变、类型降级并 warning）；绝不静默丢掉域信息。
   */
  if (object.kind !== 'trimmed-curve' && object.kind !== 'offset-curve') {
    const requested = object.parameterization?.domain
    if (requested !== undefined) {
      const natural = natural3dmDomain(object)
      if (natural === undefined) {
        warnings.push(
          `${description} 的源参数域 [${requested[0]}, ${requested[1]}] 无法在 3dm 的 ` +
            `${object.kind} 上表达（该类型没有可写的单一参数域），已按类型自然域写出`,
        )
      } else if (!sameDomain(requested, natural)) {
        const nurbs = curveShapeToNurbs(object)
        const mapped = nurbs === undefined ? undefined : mapNurbsDomain(nurbs, requested)
        const written = mapped === undefined ? undefined : writeNurbsShape(rhino, mapped, disposer)
        if (written !== undefined) {
          warnings.push(
            `${description} 的源参数域 [${requested[0]}, ${requested[1]}] 与类型自然域 ` +
              `[${natural[0]}, ${natural[1]}] 不同：已按域精确转 NURBS 写出（几何不变，类型降级）`,
          )
          return written
        }
        warnings.push(
          `${description} 的源参数域无法精确重参数化，已按类型自然域写出（域信息丢失）`,
        )
      }
    }
  }
  switch (object.kind) {
    case 'line':
      return disposer.track(new rhino.LineCurve(toArray(object.start), toArray(object.end)))
    case 'polyline': {
      const coordinates: Vec3[] = [...object.vertices]
      if (coordinates.length < 2) return undefined
      const first = coordinates[0]
      if (object.closed && first !== undefined) coordinates.push(first)
      return disposer.track(new rhino.PolylineCurve(coordinates.map((point) => toArray(point))))
    }
    case 'arc': {
      const sweep = positiveSweep(object.startAngle, object.endAngle)
      if (sweep >= Math.PI * 2 - 1e-9) {
        return buildConicNurbs(
          rhino,
          object.center,
          object.normal,
          object.radius,
          object.radius,
          xAxisRotation(object.normal, object.xAxis),
          disposer,
        )
      }
      const frame = curveFrame(object.normal, object.xAxis)
      const start = conicPoint(object.center, frame, object.radius, object.radius, object.startAngle)
      const through = conicPoint(object.center, frame, object.radius, object.radius, object.startAngle + sweep / 2)
      const end = conicPoint(object.center, frame, object.radius, object.radius, object.startAngle + sweep)
      const arc = disposer.track(rhino.Arc.createFromPoints(start, through, end))
      if (!arc.isValid) {
        warnings.push(`${description} 的三点弧退化，已改为写控制点 NURBS`)
        const nurbs = curveShapeToNurbs(object)
        return nurbs === undefined ? undefined : writeNurbsShape(rhino, nurbs, disposer)
      }
      return disposer.track(rhino.ArcCurve.createFromArc(arc))
    }
    case 'ellipse': {
      const sweep = positiveSweep(object.startAngle, object.endAngle)
      if (sweep >= Math.PI * 2 - 1e-9) {
        return buildConicNurbs(
          rhino,
          object.center,
          object.normal,
          object.majorRadius,
          object.minorRadius,
          xAxisRotation(object.normal, object.xAxis),
          disposer,
        )
      }
      warnings.push(
        `${description} 是椭圆弧：3dm 的 ON_Ellipse 只有整椭圆，已按控制点 NURBS 导出（几何精确、类型降级）`,
      )
      const nurbs = curveShapeToNurbs(object)
      return nurbs === undefined ? undefined : writeNurbsShape(rhino, nurbs, disposer)
    }
    case 'polycurve': {
      const polycurve = disposer.track(new rhino.PolyCurve())
      for (let index = 0; index < object.segments.length; index += 1) {
        const segment = object.segments[index]
        if (segment === undefined) return undefined
        const geometry = geometryForShape(segment, warnings, `${description} 的第 ${index + 1} 段`, disposer)
        if (geometry === undefined) {
          warnings.push(`${description} 的第 ${index + 1} 段无法写入 3dm，整条 polycurve 已跳过`)
          return undefined
        }
        const appended = polycurve.appendSegment(geometry as unknown as Curve)
        if (!appended) {
          warnings.push(`${description} 的第 ${index + 1} 段无法追加到 PolyCurve，整条 polycurve 已跳过`)
          return undefined
        }
      }
      if (object.closed) {
        warnings.push(`${description} 是闭合 polycurve：3dm PolyCurve 不保存闭合标志，闭合性由首尾段几何体现`)
      }
      return polycurve
    }
    case 'nurbs-curve': {
      const curve = writeNurbsShape(rhino, object, disposer)
      if (curve === undefined) {
        warnings.push(
          `${description} 的 NURBS 节点结构无法精确写入 3dm（周期节点窗口/重数不合法），已跳过`,
        )
      }
      return curve
    }
  }
}

/** 类型化几何（无文档身份）→ 3dm 几何（polycurve 段递归用）。 */
function geometryForShape(
  shape: GeoCurveShape,
  warnings: string[],
  description: string,
  disposer: EmbindDisposer,
): GeometryBase | undefined {
  return geometryForCurve(
    { ...shape, id: 'exp-0', layerId: 'ly-0' } as GeoCurveDef,
    warnings,
    description,
    disposer,
  )
}

/**
 * 单条几何对象 → 3dm 几何。不支持的 kind 返回 undefined 并写 warning；
 * 调用方负责“顶层写入”或“收进实例定义”。
 */
function geometryFor(
  object: GeoObjectDef,
  warnings: string[],
  description: string,
  disposer: EmbindDisposer,
): GeometryBase | undefined {
  switch (object.kind) {
    case 'point':
      return disposer.track(new rhino.Point(toArray(object.point)))
    case 'mesh': {
      const decoded = decodeMeshDef(object)
      const vertexCount = Math.floor(decoded.positions.length / 3)
      const triangleCount = Math.floor(decoded.indices.length / 3)
      if (vertexCount < 3 || triangleCount < 1) {
        warnings.push(`${description} 没有有效顶点/三角形，已跳过`)
        return undefined
      }
      const mesh = disposer.track(new rhino.Mesh())
      const vertices = disposer.track(mesh.vertices())
      for (let index = 0; index < vertexCount; index += 1) {
        vertices.addPoint3d(
          decoded.positions[index * 3] ?? 0,
          decoded.positions[index * 3 + 1] ?? 0,
          decoded.positions[index * 3 + 2] ?? 0,
        )
      }
      const faces = disposer.track(mesh.faces())
      const poly = decodeMeshPoly(object)
      if (poly !== undefined && poly.faceOffsets.length >= 2) {
        const polyFaceCount = poly.faceOffsets.length - 1
        let ngonFallbackCount = 0
        for (let f = 0; f < polyFaceCount; f += 1) {
          const start = poly.faceOffsets[f] ?? 0
          const end = poly.faceOffsets[f + 1] ?? start
          const arity = end - start
          if (arity < 3) continue
          const a = poly.faceVertices[start]
          const b = poly.faceVertices[start + 1]
          const c = poly.faceVertices[start + 2]
          if (a === undefined || b === undefined || c === undefined) continue
          if (a >= vertexCount || b >= vertexCount || c >= vertexCount) {
            warnings.push(`${description} 的多边形面引用了越界顶点，已跳过该面`)
            continue
          }
          if (arity === 3) {
            faces.addTriFace(a, b, c)
          } else if (arity === 4) {
            const d = poly.faceVertices[start + 3]
            if (d === undefined || d >= vertexCount) {
              warnings.push(`${description} 的四边形面引用了越界顶点，已跳过该面`)
              continue
            }
            faces.addQuadFace(a, b, c, d)
          } else {
            let outOfBounds = false
            for (let k = 3; k < arity; k += 1) {
              const v = poly.faceVertices[start + k]
              if (v === undefined || v >= vertexCount) {
                outOfBounds = true
                break
              }
            }
            if (outOfBounds) {
              warnings.push(`${description} 的 N-gon 面引用了越界顶点，已跳过该面`)
              continue
            }
            ngonFallbackCount += 1
            for (let k = 1; k + 1 < arity; k += 1) {
              const v1 = poly.faceVertices[start + k]
              const v2 = poly.faceVertices[start + k + 1]
              if (v1 !== undefined && v2 !== undefined) {
                faces.addTriFace(a, v1, v2)
              }
            }
          }
        }
        if (ngonFallbackCount > 0) {
          warnings.push(
            `${description} 有 ${ngonFallbackCount} 个 N-gon 面因当前 rhino3dm 绑定未暴露 ON_MeshNgonList 已扇形三角化写入（M0b 原生绑定后还原）`,
          )
        }
      } else {
        for (let index = 0; index < triangleCount; index += 1) {
          const a = decoded.indices[index * 3]
          const b = decoded.indices[index * 3 + 1]
          const c = decoded.indices[index * 3 + 2]
          if (a === undefined || b === undefined || c === undefined) {
            warnings.push(`${description} 的三角形索引不完整，已跳过该三角形`)
            continue
          }
          if (a >= vertexCount || b >= vertexCount || c >= vertexCount) {
            warnings.push(`${description} 的三角形引用了越界顶点，已跳过该三角形`)
            continue
          }
          faces.addTriFace(a, b, c)
        }
      }
      const normals = decoded.normals
      if (normals !== undefined && normals.length === vertexCount * 3) {
        const normalList = disposer.track(mesh.normals())
        for (let index = 0; index < vertexCount; index += 1) {
          normalList.add(
            normals[index * 3] ?? 0,
            normals[index * 3 + 1] ?? 0,
            normals[index * 3 + 2] ?? 0,
          )
        }
      }
      return mesh
    }
    case 'line':
    case 'arc':
    case 'ellipse':
    case 'polyline':
    case 'polycurve':
    case 'nurbs-curve':
      return geometryForCurve(object, warnings, description, disposer)
    case 'polysurface': {
      // P259：3dm 端没有“从 OCCT BREP 字节直接构造 Rhino Brep”的 API；能如实
      // 落地的是**三角网格**。精确多面 B-Rep 仍在 .bio JSON 的 brep（codec +
      // dataBase64）里，
      // 这里显式告警，不伪装成 NURBS 多重曲面。
      const nested = object.mesh
      const decoded = decodeMeshBase64(
        nested.positionsBase64,
        nested.indicesBase64,
        nested.normalsBase64,
      )
      if (decoded === undefined) {
        warnings.push(`${description} 的多重曲面显示网格 base64 解不开，已跳过`)
        return undefined
      }
      const vertexCount = Math.floor(decoded.positions.length / 3)
      const triangleCount = Math.floor(decoded.indices.length / 3)
      if (vertexCount < 3 || triangleCount < 1) {
        warnings.push(`${description} 没有有效顶点/三角形，已跳过`)
        return undefined
      }
      const mesh = disposer.track(new rhino.Mesh())
      const vertices = disposer.track(mesh.vertices())
      for (let index = 0; index < vertexCount; index += 1) {
        vertices.addPoint3d(
          decoded.positions[index * 3] ?? 0,
          decoded.positions[index * 3 + 1] ?? 0,
          decoded.positions[index * 3 + 2] ?? 0,
        )
      }
      const faces = disposer.track(mesh.faces())
      for (let index = 0; index < triangleCount; index += 1) {
        const a = decoded.indices[index * 3]
        const b = decoded.indices[index * 3 + 1]
        const c = decoded.indices[index * 3 + 2]
        if (a === undefined || b === undefined || c === undefined) continue
        if (a >= vertexCount || b >= vertexCount || c >= vertexCount) continue
        faces.addTriFace(a, b, c)
      }
      if (decoded.normals !== undefined && decoded.normals.length === vertexCount * 3) {
        const normalList = disposer.track(mesh.normals())
        for (let index = 0; index < vertexCount; index += 1) {
          normalList.add(
            decoded.normals[index * 3] ?? 0,
            decoded.normals[index * 3 + 1] ?? 0,
            decoded.normals[index * 3 + 2] ?? 0,
          )
        }
      }
      warnings.push(
        `多重曲面 ${object.id} 以三角网格导出为 3dm Mesh（${triangleCount} 三角）；` +
          'Rhino Brep/NURBS 的多面体序列化未落地，精确 B-Rep 仍保存在 .bio 文档的 brep{codec, dataBase64}',
      )
      return mesh
    }
    case 'brep':
      // 顶层 brep 由 `writeBrepObjects` 合并写入；走到这里说明它嵌在块定义里，
      // 没有可用的 writer 上下文，显式失败而不是静默丢几何。
      throw new Bio3dmError(
        'bio-3dm-brep-writer-missing',
        `块定义里的中性 B-Rep ${object.id} 不能由 wasm 导出：` +
          'ON_Brep 序列化只能走原生 sidecar（--write-brep-json）；请把 B-Rep 移出块定义',
      )
    default:
      // 明确不伪造：曲线统一后所有曲线走上面的 `nurbs-curve` 分支；本条只剩
      // trimmed/offset 与尚未实现导出的曲面——仍按原逻辑逐条告警（不导出结果
      // 几何、不伪造）。块定义/块实例由 writeBlockObjects 单独处理。
      warnings.push(`对象 ${object.id}（${object.kind}）暂不支持导出为 3dm，已跳过`)
      return undefined
  }
}

/**
 * 把原生 sidecar 写好的 Brep 对象合并进最终 3dm。
 *
 * 为什么不在 wasm 里直接构造：rhino3dm 没有从控制网/trim 表构造 `ON_Brep`
 * 的公开入口，3dm Brep 的二进制序列化必须由 OpenNURBS（原生 sidecar）完成。
 * 这里只做“读入 + 按文档顺序挂回图层/样式”，不解释几何。
 *
 * 数量/顺序必须一一对应：sidecar 按输入 NDJSON 顺序写 Brep，调用方也按
 * `document.objects` 里 `kind:'brep'` 的顺序喂。数量不一致说明写错了对象集，
 * 显式报错，不静默漏对象。
 */
function writeBrepObjects(
  file: File3dm,
  document: ArchDocument,
  layerIndexById: ReadonlyMap<GeoLayerId, number>,
  groupIndicesByObjectId: ReadonlyMap<GeoObjectId, readonly number[]>,
  warnings: string[],
  disposer: EmbindDisposer,
  options: Export3dmOptions,
): void {
  const brepObjects = document.objects.filter(
    (object): object is GeoBrepDef => object.kind === 'brep',
  )
  if (brepObjects.length === 0) return
  if (options.brepBytes === undefined) {
    throw new Bio3dmError(
      'bio-3dm-brep-writer-missing',
      `文档含 ${brepObjects.length} 个中性 B-Rep（brep）对象，但导出没有提供 brepBytes：` +
        '请先用原生 sidecar 的 --write-brep-json 生成 Brep 3dm 字节，再传给 export3dm；' +
        '缺少 writer 时不会把 brep 静默丢掉',
    )
  }
  let brepFile: File3dm
  try {
    brepFile = disposer.track(rhino.File3dm.fromByteArray(options.brepBytes))
  } catch (error) {
    throw new Bio3dmError(
      'bio-3dm-invalid',
      `brepBytes 不是可解析的 3dm：${messageOf(error)}`,
    )
  }
  if (brepFile === null || brepFile === undefined) {
    throw new Bio3dmError('bio-3dm-invalid', 'brepBytes 不是可解析的 3dm（rhino3dm 返回空文件）')
  }
  const sourceTable = disposer.track(brepFile.objects())
  const sourceCount = Number(sourceTable.count)
  if (sourceCount !== brepObjects.length) {
    throw new Bio3dmError(
      'bio-3dm-invalid',
      `brepBytes 里有 ${sourceCount} 个对象，文档有 ${brepObjects.length} 个 brep；` +
        '两边必须一一对应（同一份对象集）',
    )
  }
  const objectTable = disposer.track(file.objects())
  for (let index = 0; index < brepObjects.length; index += 1) {
    const brepObject = brepObjects[index]
    if (brepObject === undefined) continue
    const source = disposer.track(sourceTable.get(index))
    const geometry = disposer.track(source.geometry())
    objectTable.add(
      geometry,
      attributesFor(brepObject, layerIndexById, disposer, groupIndicesByObjectId),
    )
  }
  warnings.push(
    `Brep：${brepObjects.length} 个中性 B-Rep 由原生 sidecar 写入 3dm（--write-brep-json）`,
  )
}

/**
 * 块定义导出顺序：被嵌套的定义先写（3dm 的 `InstanceReference.parentIdefId`
 * 必须指向已存在的 guid）。合法文档已由校验器保证无环，这里仍用 visiting
 * 集合防御手改坏文档，避免无限递归。
 */
function orderedDefinitions(document: ArchDocument): GeoBlockDefinitionDef[] {
  const definitions = new Map<string, GeoBlockDefinitionDef>()
  for (const object of document.objects) {
    if (object.kind === 'block-definition') definitions.set(object.id, object)
  }
  const ordered: GeoBlockDefinitionDef[] = []
  const visited = new Set<string>()
  const visiting = new Set<string>()
  const visit = (definition: GeoBlockDefinitionDef): void => {
    if (visited.has(definition.id)) return
    if (visiting.has(definition.id)) return
    visiting.add(definition.id)
    for (const inner of definition.objects) {
      if (inner.kind !== 'block-instance') continue
      const dependency = definitions.get(inner.definitionId)
      if (dependency !== undefined) visit(dependency)
    }
    visiting.delete(definition.id)
    visited.add(definition.id)
    ordered.push(definition)
  }
  for (const definition of definitions.values()) visit(definition)
  return ordered
}

/**
 * 写块定义 + 顶层块实例（P251/B3）。
 *
 * 返回 BiO 定义 id → 3dm 定义 guid；顶层实例只引用写成功的定义，失败的定义
 * 与其引用实例逐条 warning（不静默丢块）。定义名/图层/样式沿用文档值。
 */
function writeBlockObjects(
  file: File3dm,
  document: ArchDocument,
  layerIndexById: ReadonlyMap<GeoLayerId, number>,
  groupIndicesByObjectId: ReadonlyMap<GeoObjectId, readonly number[]>,
  warnings: string[],
  disposer: EmbindDisposer,
): Map<string, string> {
  const definitionTable = disposer.track(file.instanceDefinitions())
  const objectTable = disposer.track(file.objects())
  const guidByDefinition = new Map<string, string>()
  for (const definition of orderedDefinitions(document)) {
    const geometries: GeometryBase[] = []
    const attributes: ObjectAttributes[] = []
    for (const inner of definition.objects) {
      if (inner.kind === 'block-instance') {
        const parentGuid = guidByDefinition.get(inner.definitionId)
        if (parentGuid === undefined) {
          warnings.push(
            `块定义 ${definition.id}（${definition.name}）的嵌套实例 ${inner.id} 引用的定义 ` +
              `${inner.definitionId} 未能先导出，已跳过该嵌套实例`,
          )
          continue
        }
        geometries.push(
          instanceReference(parentGuid, transformOfInstance(inner, disposer), disposer),
        )
        attributes.push(attributesFor(inner, layerIndexById, disposer))
        continue
      }
      const geometry = geometryFor(
        inner,
        warnings,
        `块定义 ${definition.id} 的局部对象 ${inner.id}`,
        disposer,
      )
      if (geometry === undefined) continue
      geometries.push(geometry)
      attributes.push(attributesFor(inner, layerIndexById, disposer))
    }
    if (geometries.length === 0) {
      warnings.push(
        `块定义 ${definition.id}（${definition.name}）没有可导出的局部几何，已跳过；` +
          '引用它的实例也不会导出',
      )
      continue
    }
    let index: number
    try {
      index = Number(
        definitionTable.add(
          definition.name,
          '',
          '',
          '',
          [0, 0, 0],
          geometries,
          attributes,
        ),
      )
    } catch (error) {
      warnings.push(
        `块定义 ${definition.id}（${definition.name}）写入 3dm 实例定义失败：${messageOf(error)}`,
      )
      continue
    }
    if (!Number.isInteger(index) || index < 0) {
      warnings.push(`块定义 ${definition.id}（${definition.name}）写入 3dm 实例定义失败，已跳过`)
      continue
    }
    const storedDefinition = disposer.track(definitionTable.get(index))
    // R5：块定义自身的用户字符串（InstanceDefinition 也是 ON_Object）。
    for (const [key, value] of Object.entries(definition.userStrings ?? {})) {
      storedDefinition.setUserString(key, value)
    }
    const guid = storedDefinition.id
    if (typeof guid !== 'string' || guid === '') {
      warnings.push(`块定义 ${definition.id}（${definition.name}）的 3dm 定义 guid 无法读取，已跳过`)
      continue
    }
    guidByDefinition.set(definition.id, guid)
    warnings.push(
      `块定义 ${definition.id}（block-definition）已映射为 3dm 实例定义（InstanceDefinition）「${definition.name}」`,
    )
  }

  for (const object of document.objects) {
    if (object.kind !== 'block-instance') continue
    const parentGuid = guidByDefinition.get(object.definitionId)
    if (parentGuid === undefined) {
      warnings.push(
        `块实例 ${object.id} 引用的定义 ${object.definitionId} 没有导出为 3dm 实例定义，已跳过`,
      )
      continue
    }
    objectTable.addInstanceObject(
      instanceReference(parentGuid, transformOfInstance(object, disposer), disposer),
      attributesFor(object, layerIndexById, disposer, groupIndicesByObjectId),
    )
    warnings.push(
      `块实例 ${object.id}（block-instance）已映射为 3dm 实例引用（定义 ${object.definitionId}）`,
    )
  }
  return guidByDefinition
}

/**
 * 导出选项。
 *
 * `brepBytes`：由原生 sidecar（`--write-brep-json`）预先写好的、只含 Brep
 * 对象的 3dm 字节。wasm 路径没有“从控制网构造 ON_Brep”的入口，因此 brep
 * 对象必须由原生 writer 生成，再在这里合并进最终文件。文档没有 brep 时可省略。
 */
export interface Export3dmOptions {
  readonly brepBytes?: Uint8Array
}

/** 把文档写成一个 3dm 字节串（模型单位固定米）。 */
export function export3dm(
  document: ArchDocument,
  options: Export3dmOptions = {},
): Export3dmResult {
  const issues = validateArchDocument(document)
  if (hasGeoErrors(issues)) {
    const detail = issues
      .filter((issue) => issue.severity === 'error')
      .map((issue) => issue.message)
      .join('；')
    throw new Bio3dmError('bio-3dm-invalid', `待导出的文档不合法：${detail}`)
  }

  const warnings: string[] = []
  const disposer = new EmbindDisposer()
  try {
    return writeDocument(document, warnings, disposer, options)
  } finally {
    // 先把字节取出来（在 writeDocument 内），再释放所有 wasm 句柄。
    disposer.dispose()
  }
}

function writeDocument(
  document: ArchDocument,
  warnings: string[],
  disposer: EmbindDisposer,
  options: Export3dmOptions,
): Export3dmResult {
  let file: File3dm
  try {
    file = disposer.track(new rhino.File3dm())
    disposer.track(file.settings()).modelUnitSystem = rhino.UnitSystem.Meters
  } catch (error) {
    throw new Bio3dmError('bio-3dm-invalid', `初始化 3dm 文件失败：${messageOf(error)}`)
  }

  const layerIndexById = writeLayers(file, document, warnings, disposer)
  // 组要先建表拿到 index，顶层对象/块实例/Brep 在 add 时把成员关系写进属性。
  const groupIndicesByObjectId = writeGroups(file, document, warnings, disposer)
  // 块定义必须先写：顶层实例与嵌套实例都依赖定义 guid。
  writeBlockObjects(
    file,
    document,
    layerIndexById,
    groupIndicesByObjectId,
    warnings,
    disposer,
  )

  const objectTable = disposer.track(file.objects())
  for (const object of document.objects) {
    // 块定义/实例已在 writeBlockObjects 里处理；brep 由下方原生字节合并。
    if (
      object.kind === 'block-definition' ||
      object.kind === 'block-instance' ||
      object.kind === 'brep'
    ) {
      continue
    }
    const geometry = geometryFor(object, warnings, `对象 ${object.id}`, disposer)
    if (geometry === undefined) continue
    objectTable.add(
      geometry,
      attributesFor(object, layerIndexById, disposer, groupIndicesByObjectId),
    )
  }
  writeBrepObjects(
    file,
    document,
    layerIndexById,
    groupIndicesByObjectId,
    warnings,
    disposer,
    options,
  )

  // R5：文档级用户字符串（3dm string table / document user text）。
  const documentStrings = Object.entries(document.userStrings ?? {})
  if (documentStrings.length > 0) {
    try {
      const strings = disposer.track(file.strings())
      for (const [key, value] of documentStrings) strings.set(key, value)
    } catch (error) {
      warnings.push(`文档级用户字符串写入 3dm 失败（${messageOf(error)}），已跳过`)
    }
  }
  // R5：wasm 没有 ON_UserData 级 API，无法写不透明用户数据；明确 N/A，不静默丢。
  const opaqueUserData =
    (document.userData ?? []).length +
    document.objects.reduce((sum, object) => sum + (object.userData?.length ?? 0), 0)
  if (opaqueUserData > 0) {
    warnings.push(
      `文档有 ${opaqueUserData} 条不透明用户数据（userData）：rhino3dm wasm 没有 ` +
        'ON_UserData 级写入 API，已跳过（不伪造）；需要往返请走原生 --write-doc',
    )
  }
  // 3dm 没有命名选择集的存储入口：保留在文档里，但导出时明确 N/A。
  if ((document.selectionSets ?? []).length > 0) {
    warnings.push(
      `文档有 ${(document.selectionSets ?? []).length} 个命名选择集：3dm 不存储选择集` +
        '（OpenNURBS/rhino3dm 无公开 API），已跳过（不伪造）',
    )
  }

  return { bytes: file.toByteArray(), warnings }
}
