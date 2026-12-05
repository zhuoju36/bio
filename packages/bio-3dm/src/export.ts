/**
 * ArchDocument v3 → 3dm（曲线自带坐标）。
 *
 * 图层按“父先于子”的顺序写入（3dm 的子图层 `parentLayerId` 必须指向已存在
 * 的父图层 guid），颜色/可见/锁定逐项映射；对象按文档顺序逐类写入，几何
 * 语义逐类对应：
 *
 *  - point/line/polyline 直接用 rhino3dm 的对应类（端点/顶点来自曲线自身坐标）；
 *  - circle/ellipse 用精确有理 NURBS（理由见 `conic.ts`：8.35 的
 *    `Ellipse` 构造器不可用，`Circle` 只能构造世界 XY 平面的圆）；
 *  - arc 用 `Arc.createFromPoints`（文档存的是三点弧）；
 *  - spline 用控制点样条（3dm 没有“过拟合点”的直存形式，显式告警）；
 *  - mesh 按三角面写入，normals 有就一并带上；
 *  - 块定义 → 3dm `InstanceDefinition`，块实例 → `InstanceReference`（P251/B3）。
 *    嵌套定义按“内层先写”的拓扑顺序落盘，所以外层定义里的嵌套实例能引用到
 *    已存在的 3dm 定义 guid；实例变换写成 3dm 4×4 矩阵（BiO 的
 *    `insert + Rz(rotation)·(scale⊙p)` 是它的子集）。
 *
 * trimmed/offset/surface 等 M6 未覆盖的类型**不伪造几何**，逐条写 warning。
 */

import {
  curvePrimitive,
  decodeMeshBase64,
  decodeMeshDef,
  hasGeoErrors,
  validateArchDocument,
} from '@building-in-one/bio-geo'
import type {
  ArchDocument,
  GeoBlockDefinitionDef,
  GeoBlockInstanceDef,
  GeoCurvePrimitive,
  GeoLayerId,
  GeoNurbsCurveDef,
  GeoObjectDef,
  Vec3,
} from '@building-in-one/bio-geo'
import type {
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
): ObjectAttributes {
  const attributes = disposer.track(new rhino.ObjectAttributes())
  const layerIndex = layerIndexById.get(object.layerId)
  if (layerIndex !== undefined) attributes.layerIndex = layerIndex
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

/** 圆/弧上的点：角度按 `planeBasis(normal)` 解释（与 arc 提示同口径）。 */
function conicPoint(
  center: Vec3,
  normal: Vec3,
  radius: number,
  angle: number,
): [number, number, number] {
  const basis = planeBasis(normal)
  const point = addVec(
    center,
    addVec(
      scaleVec(basis.u, radius * Math.cos(angle)),
      scaleVec(basis.v, radius * Math.sin(angle)),
    ),
  )
  return [point[0], point[1], point[2]]
}

/** 逆时针扫角 (0, 2π]：与 `bio-geo` 的 `positiveSweep` 同口径。 */
function positiveSweep(startAngle: number, endAngle: number): number {
  const twoPi = Math.PI * 2
  const sweep = (endAngle - startAngle) % twoPi
  return sweep <= 0 ? sweep + twoPi : sweep
}

/**
 * `nurbs-curve` 的派生提示 → rhino3dm 原语。返回 undefined 表示按提示写失败
 * （例如三点弧退化），调用方会退回“直接写控制点 NURBS”这条精确路径。
 */
function geometryFromNurbsPrimitive(
  primitive: GeoCurvePrimitive,
  object: GeoNurbsCurveDef,
  disposer: EmbindDisposer,
): GeometryBase | undefined {
  switch (primitive.kind) {
    case 'line':
      return disposer.track(
        new rhino.LineCurve(toArray(primitive.start), toArray(primitive.end)),
      )
    case 'polyline': {
      const coordinates: Vec3[] = [...primitive.vertices]
      if (coordinates.length < 2) return undefined
      const first = coordinates[0]
      if (primitive.closed && first !== undefined) coordinates.push(first)
      return disposer.track(
        new rhino.PolylineCurve(coordinates.map((point) => toArray(point))),
      )
    }
    case 'circle':
      return buildConicNurbs(
        rhino,
        primitive.center,
        primitive.normal,
        primitive.radius,
        primitive.radius,
        0,
        disposer,
      )
    case 'ellipse':
      return buildConicNurbs(
        rhino,
        primitive.center,
        primitive.normal,
        primitive.majorRadius,
        primitive.minorRadius,
        primitive.rotation,
        disposer,
      )
    case 'arc': {
      const sweep = positiveSweep(primitive.startAngle, primitive.endAngle)
      const start = conicPoint(primitive.center, primitive.normal, primitive.radius, primitive.startAngle)
      const through = conicPoint(
        primitive.center,
        primitive.normal,
        primitive.radius,
        primitive.startAngle + sweep / 2,
      )
      const end = conicPoint(
        primitive.center,
        primitive.normal,
        primitive.radius,
        primitive.startAngle + sweep,
      )
      const arc = disposer.track(rhino.Arc.createFromPoints(start, through, end))
      if (!arc.isValid) return undefined
      return disposer.track(rhino.ArcCurve.createFromArc(arc))
    }
    case 'spline':
      // 样条的控制点 NURBS 就是几何真值：直接用写回函数，**不再**过拟合点。
      return writeNurbsShape(rhino, object, disposer)
  }
}

/**
 * `nurbs-curve` → 3dm 几何：有可识别提示时写回对应 Rhino 原语（线/折线/三点弧/
 * 9 极点有理二次圆椭圆），没有提示或按提示写失败时直接写极点 NURBS。
 *
 * 两条路径都是**精确**的：conic 的 9 极点 clamped 写法与文档里的周期 8 极点
 * 表示是同一几何（Stage 1 已用 OCCT 验证），控制点 NURBS 则是原样搬运。
 */
function geometryForNurbsCurve(
  object: GeoNurbsCurveDef,
  warnings: string[],
  description: string,
  disposer: EmbindDisposer,
): GeometryBase | undefined {
  const primitive = curvePrimitive(object)
  if (primitive !== undefined) {
    const geometry = geometryFromNurbsPrimitive(primitive, object, disposer)
    if (geometry !== undefined) return geometry
    warnings.push(
      `${description} 的派生提示 ${primitive.kind} 无法写成 3dm 原语，已改为直接写控制点 NURBS`,
    )
  }
  const curve = writeNurbsShape(rhino, object, disposer)
  if (curve === undefined) {
    warnings.push(
      `${description} 的 NURBS 节点结构无法精确写入 3dm（周期节点窗口/重数不合法），已跳过`,
    )
  }
  return curve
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
    case 'line':
      return disposer.track(new rhino.LineCurve(toArray(object.start), toArray(object.end)))
    case 'polyline': {
      const coordinates: Vec3[] = [...object.points]
      if (coordinates.length < 2) {
        warnings.push(`${description} 的有效点不足 2 个，已跳过`)
        return undefined
      }
      const first = coordinates[0]
      if (object.closed && first !== undefined) coordinates.push(first)
      return disposer.track(new rhino.PolylineCurve(coordinates.map((point) => toArray(point))))
    }
    case 'circle': {
      const curve = buildConicNurbs(
        rhino,
        object.center,
        object.normal,
        object.radius,
        object.radius,
        0,
        disposer,
      )
      if (curve === undefined) {
        warnings.push(`${description} 的法向/半径无效，已跳过`)
        return undefined
      }
      return curve
    }
    case 'arc': {
      const arc = disposer.track(
        rhino.Arc.createFromPoints(
          toArray(object.start),
          toArray(object.through),
          toArray(object.end),
        ),
      )
      if (!arc.isValid) {
        warnings.push(`${description} 的三点无法构造有效圆弧（可能共线/重合），已跳过`)
        return undefined
      }
      return disposer.track(rhino.ArcCurve.createFromArc(arc))
    }
    case 'ellipse': {
      const curve = buildConicNurbs(
        rhino,
        object.center,
        object.normal,
        object.majorRadius,
        object.minorRadius,
        object.rotation,
        disposer,
      )
      if (curve === undefined) {
        warnings.push(`${description} 的法向/半径无效，已跳过`)
        return undefined
      }
      return curve
    }
    case 'spline': {
      const coordinates = object.fitPoints
      if (coordinates.length < 2) {
        warnings.push(`${description} 的有效点不足 2 个，已跳过`)
        return undefined
      }
      const degree = Math.min(3, coordinates.length - 1)
      const curve = disposer.track(
        rhino.NurbsCurve.create(
          object.closed,
          degree,
          coordinates.map((point) => toArray(point)),
        ),
      )
      if (curve === null) {
        warnings.push(`${description} 无法构造 NURBS 曲线，已跳过`)
        return undefined
      }
      warnings.push(
        `样条 ${object.id} 以控制点写入 3dm（3dm 没有“过拟合点”的直存形式，曲线形状由控制点决定）`,
      )
      return curve
    }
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
    case 'nurbs-curve':
      return geometryForNurbsCurve(object, warnings, description, disposer)
    case 'polysurface': {
      // P259：3dm 端没有“从 OCCT BREP 字节直接构造 Rhino Brep”的 API；能如实
      // 落地的是**三角网格**。精确多面 B-Rep 仍在 .bio JSON 的 brepBase64 里，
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
          'Rhino Brep/NURBS 的多面体序列化未落地，精确 B-Rep 仍保存在 .bio 文档的 brepBase64',
      )
      return mesh
    }
    default:
      // 明确不伪造：M6 只覆盖点/线/折线/圆/弧/椭圆/样条/网格；
      // 块定义/块实例由 writeBlockDefinitions / 顶层实例分支单独处理。
      warnings.push(`对象 ${object.id}（${object.kind}）暂不支持导出为 3dm，已跳过`)
      return undefined
  }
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
    const guid = disposer.track(definitionTable.get(index)).id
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
      attributesFor(object, layerIndexById, disposer),
    )
    warnings.push(
      `块实例 ${object.id}（block-instance）已映射为 3dm 实例引用（定义 ${object.definitionId}）`,
    )
  }
  return guidByDefinition
}

/** 把文档写成一个 3dm 字节串（模型单位固定米）。 */
export function export3dm(document: ArchDocument): Export3dmResult {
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
    return writeDocument(document, warnings, disposer)
  } finally {
    // 先把字节取出来（在 writeDocument 内），再释放所有 wasm 句柄。
    disposer.dispose()
  }
}

function writeDocument(
  document: ArchDocument,
  warnings: string[],
  disposer: EmbindDisposer,
): Export3dmResult {
  let file: File3dm
  try {
    file = disposer.track(new rhino.File3dm())
    disposer.track(file.settings()).modelUnitSystem = rhino.UnitSystem.Meters
  } catch (error) {
    throw new Bio3dmError('bio-3dm-invalid', `初始化 3dm 文件失败：${messageOf(error)}`)
  }

  const layerIndexById = writeLayers(file, document, warnings, disposer)
  // 块定义必须先写：顶层实例与嵌套实例都依赖定义 guid。
  writeBlockObjects(file, document, layerIndexById, warnings, disposer)

  const objectTable = disposer.track(file.objects())
  for (const object of document.objects) {
    // 块定义/实例已在 writeBlockObjects 里处理；不能再按普通几何写一遍。
    if (object.kind === 'block-definition' || object.kind === 'block-instance') continue
    const geometry = geometryFor(object, warnings, `对象 ${object.id}`, disposer)
    if (geometry === undefined) continue
    objectTable.add(geometry, attributesFor(object, layerIndexById, disposer))
  }

  return { bytes: file.toByteArray(), warnings }
}
