/**
 * ArchDocument v2 → 3dm。
 *
 * 图层按“父先于子”的顺序写入（3dm 的子图层 `parentLayerId` 必须指向已存在
 * 的父图层 guid），颜色/可见/锁定逐项映射；对象按文档顺序逐类写入，几何
 * 语义逐类对应：
 *
 *  - point/line/polyline 直接用 rhino3dm 的对应类；
 *  - circle/ellipse 用精确有理 NURBS（理由见 `conic.ts`：8.35 的
 *    `Ellipse` 构造器不可用，`Circle` 只能构造世界 XY 平面的圆）；
 *  - arc 用 `Arc.createFromPoints`（文档存的是三点弧）；
 *  - spline 用控制点样条（3dm 没有“过拟合点”的直存形式，显式告警）；
 *  - mesh 按三角面写入，normals 有就一并带上。
 *
 * trimmed/offset/surface 等 M6 未覆盖的类型**不伪造几何**，逐条写 warning。
 */

import { decodeMeshDef, hasGeoErrors, validateArchDocument } from '@zhuoju36/bio-geo'
import type { ArchDocument, GeoLayerId, GeoObjectDef, GeoObjectId, Vec3 } from '@zhuoju36/bio-geo'
import type { File3dm, ObjectAttributes } from 'rhino3dm'

import { colorFromHex } from './basis.ts'
import { buildConicNurbs } from './conic.ts'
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
): ObjectAttributes {
  const attributes = new rhino.ObjectAttributes()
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
): Map<GeoLayerId, number> {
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
    const rhinoLayer = new rhino.Layer()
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
    const index = file.layers().add(rhinoLayer)
    layerIndexById.set(layer.id, index)
    // `new Layer()` 的 id 在 add 前是全零 GUID，add 后才分配；必须回读。
    rhinoLayerIdByBioId.set(layer.id, file.layers().get(index).id)
  }
  return layerIndexById
}

function writeSpline(
  file: File3dm,
  object: Extract<GeoObjectDef, { kind: 'spline' }>,
  pointById: ReadonlyMap<GeoObjectId, Vec3>,
  attributes: ObjectAttributes,
  warnings: string[],
): void {
  const coordinates: Vec3[] = []
  for (const ref of object.fitPoints) {
    const point = pointById.get(ref)
    if (point === undefined) {
      warnings.push(`样条 ${object.id} 引用的点 ${ref} 不存在，已跳过`)
      return
    }
    coordinates.push(point)
  }
  if (coordinates.length < 2) {
    warnings.push(`样条 ${object.id} 的有效点不足 2 个，已跳过`)
    return
  }
  const degree = Math.min(3, coordinates.length - 1)
  const curve = rhino.NurbsCurve.create(
    object.closed,
    degree,
    coordinates.map((point) => toArray(point)),
  )
  if (curve === null) {
    warnings.push(`样条 ${object.id} 无法构造 NURBS 曲线，已跳过`)
    return
  }
  file.objects().addCurve(curve, attributes)
  warnings.push(
    `样条 ${object.id} 以控制点写入 3dm（3dm 没有“过拟合点”的直存形式，曲线形状由控制点决定）`,
  )
}

function writeMesh(
  file: File3dm,
  object: Extract<GeoObjectDef, { kind: 'mesh' }>,
  attributes: ObjectAttributes,
  warnings: string[],
): void {
  const decoded = decodeMeshDef(object)
  const vertexCount = Math.floor(decoded.positions.length / 3)
  const triangleCount = Math.floor(decoded.indices.length / 3)
  if (vertexCount < 3 || triangleCount < 1) {
    warnings.push(`网格 ${object.id} 没有有效顶点/三角形，已跳过`)
    return
  }
  const mesh = new rhino.Mesh()
  const vertices = mesh.vertices()
  for (let index = 0; index < vertexCount; index += 1) {
    vertices.addPoint3d(
      decoded.positions[index * 3] ?? 0,
      decoded.positions[index * 3 + 1] ?? 0,
      decoded.positions[index * 3 + 2] ?? 0,
    )
  }
  const faces = mesh.faces()
  for (let index = 0; index < triangleCount; index += 1) {
    const a = decoded.indices[index * 3]
    const b = decoded.indices[index * 3 + 1]
    const c = decoded.indices[index * 3 + 2]
    if (a === undefined || b === undefined || c === undefined) {
      warnings.push(`网格 ${object.id} 的三角形索引不完整，已跳过该三角形`)
      continue
    }
    if (a >= vertexCount || b >= vertexCount || c >= vertexCount) {
      warnings.push(`网格 ${object.id} 的三角形引用了越界顶点，已跳过该三角形`)
      continue
    }
    faces.addTriFace(a, b, c)
  }
  const normals = decoded.normals
  if (normals !== undefined && normals.length === vertexCount * 3) {
    const normalList = mesh.normals()
    for (let index = 0; index < vertexCount; index += 1) {
      normalList.add(
        normals[index * 3] ?? 0,
        normals[index * 3 + 1] ?? 0,
        normals[index * 3 + 2] ?? 0,
      )
    }
  }
  file.objects().addMesh(mesh, attributes)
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
  const pointById = new Map<GeoObjectId, Vec3>()
  for (const object of document.objects) {
    if (object.kind === 'point') pointById.set(object.id, object.point)
  }

  let file: File3dm
  try {
    file = new rhino.File3dm()
    file.settings().modelUnitSystem = rhino.UnitSystem.Meters
  } catch (error) {
    throw new Bio3dmError('bio-3dm-invalid', `初始化 3dm 文件失败：${messageOf(error)}`)
  }

  const layerIndexById = writeLayers(file, document, warnings)

  for (const object of document.objects) {
    const attributes = attributesFor(object, layerIndexById)
    switch (object.kind) {
      case 'point': {
        file.objects().addPoint(toArray(object.point), attributes)
        break
      }
      case 'line': {
        const start = pointById.get(object.start)
        const end = pointById.get(object.end)
        if (start === undefined || end === undefined) {
          warnings.push(`直线 ${object.id} 引用的端点不存在，已跳过`)
          break
        }
        file.objects().addCurve(new rhino.LineCurve(toArray(start), toArray(end)), attributes)
        break
      }
      case 'polyline': {
        const coordinates: Vec3[] = []
        for (const ref of object.points) {
          const point = pointById.get(ref)
          if (point === undefined) {
            warnings.push(`折线 ${object.id} 引用的点 ${ref} 不存在，已跳过`)
            coordinates.length = 0
            break
          }
          coordinates.push(point)
        }
        if (coordinates.length < 2) {
          if (coordinates.length > 0) {
            warnings.push(`折线 ${object.id} 的有效点不足 2 个，已跳过`)
          }
          break
        }
        const first = coordinates[0]
        if (object.closed && first !== undefined) coordinates.push(first)
        const curve = new rhino.PolylineCurve(coordinates.map((point) => toArray(point)))
        file.objects().addCurve(curve, attributes)
        break
      }
      case 'circle': {
        const center = pointById.get(object.center)
        if (center === undefined) {
          warnings.push(`圆 ${object.id} 的圆心点 ${object.center} 不存在，已跳过`)
          break
        }
        const curve = buildConicNurbs(rhino, center, object.normal, object.radius, object.radius, 0)
        if (curve === undefined) {
          warnings.push(`圆 ${object.id} 的法向/半径无效，已跳过`)
          break
        }
        file.objects().addCurve(curve, attributes)
        break
      }
      case 'arc': {
        const start = pointById.get(object.start)
        const through = pointById.get(object.through)
        const end = pointById.get(object.end)
        if (start === undefined || through === undefined || end === undefined) {
          warnings.push(`弧 ${object.id} 引用的三点不完整，已跳过`)
          break
        }
        const arc = rhino.Arc.createFromPoints(
          toArray(start),
          toArray(through),
          toArray(end),
        )
        if (!arc.isValid) {
          warnings.push(`弧 ${object.id} 的三点无法构造有效圆弧（可能共线/重合），已跳过`)
          break
        }
        file.objects().addArc(arc, attributes)
        break
      }
      case 'ellipse': {
        const center = pointById.get(object.center)
        if (center === undefined) {
          warnings.push(`椭圆 ${object.id} 的圆心点 ${object.center} 不存在，已跳过`)
          break
        }
        const curve = buildConicNurbs(
          rhino,
          center,
          object.normal,
          object.majorRadius,
          object.minorRadius,
          object.rotation,
        )
        if (curve === undefined) {
          warnings.push(`椭圆 ${object.id} 的法向/半径无效，已跳过`)
          break
        }
        file.objects().addCurve(curve, attributes)
        break
      }
      case 'spline': {
        writeSpline(file, object, pointById, attributes, warnings)
        break
      }
      case 'mesh': {
        writeMesh(file, object, attributes, warnings)
        break
      }
      default: {
        // 明确不伪造：M6 只覆盖点/线/折线/圆/弧/椭圆/样条/网格。
        warnings.push(`对象 ${object.id}（${object.kind}）暂不支持导出为 3dm，已跳过`)
        break
      }
    }
  }

  return { bytes: file.toByteArray(), warnings }
}
