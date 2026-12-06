/**
 * 中性 B-Rep 文档的解析、序列化、克隆与摘要。
 *
 * 解析**先校验再返回**：调用方（HTTP/文档层）拿到的中性几何一定通过结构校验；
 * 失败返回完整问题清单而不是抛异常。序列化按 geom-core 的字段顺序输出，
 * 可选字段缺省时省略，空 `shells` 不落键（与 Rust `skip_serializing_if` 一致）。
 */

import { BIO_GEOM_FORMAT, BIO_GEOM_VERSION } from './types.ts'
import type {
  BioGeomBounds,
  BioGeomBrep,
  BioGeomBrepFlags,
  BioGeomCounts,
  BioGeomCurve,
  BioGeomDocument,
  BioGeomEdge,
  BioGeomShell,
  BioGeomSurface,
  BioGeomTrim,
  Vec3,
} from './types.ts'
import { hasBioGeomErrors, validateBrepDocument } from './validate.ts'
import type { BioGeomIssue } from './validate.ts'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function copyVec(point: Vec3): Vec3 {
  return [point[0], point[1], point[2]]
}

/** 深拷贝一个中性 Brep（撤销快照/块定义复制不能共享可变数组）。 */
export function cloneBrep(brep: BioGeomBrep): BioGeomBrep {
  return {
    surfaces: brep.surfaces.map(cloneSurface),
    curves: brep.curves.map(cloneCurve),
    trims: brep.trims.map(cloneTrim),
    loops: brep.loops.map((loop) => ({ kind: loop.kind, trims: [...loop.trims] })),
    faces: brep.faces.map((face) => ({
      surface: face.surface,
      loops: [...face.loops],
      reversed: face.reversed,
    })),
    edges: brep.edges.map(cloneEdge),
    vertices: brep.vertices.map((vertex) => ({
      point: copyVec(vertex.point),
      tolerance: vertex.tolerance,
    })),
    shells: brep.shells.map((shell) => ({ faces: [...shell.faces], closed: shell.closed })),
    tolerance: brep.tolerance,
    flags: cloneFlags(brep.flags),
  }
}

function cloneFlags(flags: BioGeomBrepFlags): BioGeomBrepFlags {
  return {
    solid: flags.solid,
    closed: flags.closed,
    topologyComplete: flags.topologyComplete,
    ...(flags.periodicU === undefined ? {} : { periodicU: flags.periodicU }),
    ...(flags.periodicV === undefined ? {} : { periodicV: flags.periodicV }),
  }
}

function cloneTrim(trim: BioGeomTrim): BioGeomTrim {
  return {
    ...(trim.curve2d === undefined ? {} : { curve2d: trim.curve2d }),
    ...(trim.curve3d === undefined ? {} : { curve3d: trim.curve3d }),
    ...(trim.edge === undefined ? {} : { edge: trim.edge }),
    reversed: trim.reversed,
    tolerance: trim.tolerance,
    ...(trim.start === undefined ? {} : { start: copyVec(trim.start) }),
    ...(trim.end === undefined ? {} : { end: copyVec(trim.end) }),
  }
}

function cloneEdge(edge: BioGeomEdge): BioGeomEdge {
  return {
    curve: edge.curve,
    ...(edge.vertexStart === undefined ? {} : { vertexStart: edge.vertexStart }),
    ...(edge.vertexEnd === undefined ? {} : { vertexEnd: edge.vertexEnd }),
    tolerance: edge.tolerance,
    ...(edge.domain === undefined
      ? {}
      : { domain: [edge.domain[0], edge.domain[1]] as const }),
  }
}

function cloneCurve(curve: BioGeomCurve): BioGeomCurve {
  switch (curve.kind) {
    case 'line':
      return {
        kind: 'line',
        start: copyVec(curve.start),
        end: copyVec(curve.end),
        ...(curve.reversed === undefined ? {} : { reversed: curve.reversed }),
      }
    case 'arc':
      return {
        kind: 'arc',
        center: copyVec(curve.center),
        radius: curve.radius,
        normal: copyVec(curve.normal),
        xAxis: copyVec(curve.xAxis),
        startAngle: curve.startAngle,
        endAngle: curve.endAngle,
        ...(curve.reversed === undefined ? {} : { reversed: curve.reversed }),
      }
    case 'ellipse':
      return {
        kind: 'ellipse',
        center: copyVec(curve.center),
        normal: copyVec(curve.normal),
        xAxis: copyVec(curve.xAxis),
        majorRadius: curve.majorRadius,
        minorRadius: curve.minorRadius,
        startAngle: curve.startAngle,
        endAngle: curve.endAngle,
        ...(curve.reversed === undefined ? {} : { reversed: curve.reversed }),
      }
    case 'polyline':
      return {
        kind: 'polyline',
        points: curve.points.map(copyVec),
        closed: curve.closed,
        ...(curve.reversed === undefined ? {} : { reversed: curve.reversed }),
      }
    case 'nurbs':
      return {
        kind: 'nurbs',
        degree: curve.degree,
        knots: [...curve.knots],
        controlPoints: curve.controlPoints.map(copyVec),
        ...(curve.weights === undefined ? {} : { weights: [...curve.weights] }),
        rational: curve.rational,
        closed: curve.closed,
        periodic: curve.periodic,
        ...(curve.reversed === undefined ? {} : { reversed: curve.reversed }),
      }
  }
}

function cloneSurface(surface: BioGeomSurface): BioGeomSurface {
  switch (surface.kind) {
    case 'plane':
      return {
        kind: 'plane',
        origin: copyVec(surface.origin),
        normal: copyVec(surface.normal),
        xAxis: copyVec(surface.xAxis),
      }
    case 'cylinder':
      return {
        kind: 'cylinder',
        origin: copyVec(surface.origin),
        axis: copyVec(surface.axis),
        xAxis: copyVec(surface.xAxis),
        radius: surface.radius,
      }
    case 'cone':
      return {
        kind: 'cone',
        apex: copyVec(surface.apex),
        axis: copyVec(surface.axis),
        xAxis: copyVec(surface.xAxis),
        halfAngle: surface.halfAngle,
      }
    case 'sphere':
      return { kind: 'sphere', center: copyVec(surface.center), radius: surface.radius }
    case 'torus':
      return {
        kind: 'torus',
        center: copyVec(surface.center),
        axis: copyVec(surface.axis),
        xAxis: copyVec(surface.xAxis),
        majorRadius: surface.majorRadius,
        minorRadius: surface.minorRadius,
      }
    case 'nurbs':
      return {
        kind: 'nurbs',
        degreeU: surface.degreeU,
        degreeV: surface.degreeV,
        knotsU: [...surface.knotsU],
        knotsV: [...surface.knotsV],
        controlPoints: surface.controlPoints.map((row) => row.map(copyVec)),
        ...(surface.weights === undefined
          ? {}
          : { weights: surface.weights.map((row) => [...row]) }),
        rational: surface.rational,
        periodicU: surface.periodicU,
        periodicV: surface.periodicV,
      }
    case 'revolution':
      return {
        kind: 'revolution',
        curve: cloneCurve(surface.curve),
        axisOrigin: copyVec(surface.axisOrigin),
        axisDirection: copyVec(surface.axisDirection),
      }
    case 'extrusion':
      return {
        kind: 'extrusion',
        profile: cloneCurve(surface.profile),
        vector: copyVec(surface.vector),
      }
  }
}

/** 索引计数（属性面板/验收断言）；不复制几何。 */
export function brepCounts(brep: BioGeomBrep): BioGeomCounts {
  return {
    surfaces: brep.surfaces.length,
    curves: brep.curves.length,
    trims: brep.trims.length,
    loops: brep.loops.length,
    faces: brep.faces.length,
    edges: brep.edges.length,
    vertices: brep.vertices.length,
    shells: brep.shells.length,
  }
}

/**
 * 从几何直接推包围盒（保守上界）。
 *
 * 用顶点 + 所有控制点（B 样条落在控制网凸包内，因此控制点包围盒覆盖真实
 * 几何）；plane/cylinder 等解析曲面是无限面，不使用它们的外参。没有任何
 * 可定位点时返回 `undefined`（调用方不写 0 尺寸假包围盒）。
 */
export function brepBounds(brep: BioGeomBrep): BioGeomBounds | undefined {
  let minX = Infinity
  let minY = Infinity
  let minZ = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let maxZ = -Infinity
  let found = false
  const include = (point: Vec3): void => {
    if (!Number.isFinite(point[0]) || !Number.isFinite(point[1]) || !Number.isFinite(point[2])) return
    found = true
    if (point[0] < minX) minX = point[0]
    if (point[1] < minY) minY = point[1]
    if (point[2] < minZ) minZ = point[2]
    if (point[0] > maxX) maxX = point[0]
    if (point[1] > maxY) maxY = point[1]
    if (point[2] > maxZ) maxZ = point[2]
  }
  for (const vertex of brep.vertices) include(vertex.point)
  for (const curve of brep.curves) includeCurve(curve, include)
  for (const surface of brep.surfaces) includeSurface(surface, include)
  // 旧 faces-only 行没有 edge/vertex，但 trim 带 3D 起止点；平面/解析曲面本身
  // 是无限面，端点就是唯一可定位信息。
  for (const trim of brep.trims) {
    if (trim.start !== undefined) include(trim.start)
    if (trim.end !== undefined) include(trim.end)
  }
  if (!found) return undefined
  return { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] }
}

function includeCurve(curve: BioGeomCurve, include: (point: Vec3) => void): void {
  switch (curve.kind) {
    case 'line':
      include(curve.start)
      include(curve.end)
      return
    case 'arc':
      // 圆弧包围盒用圆心 ± 半径的保守框（不采样、不引入三角函数近似）。
      include([curve.center[0] - curve.radius, curve.center[1] - curve.radius, curve.center[2] - curve.radius])
      include([curve.center[0] + curve.radius, curve.center[1] + curve.radius, curve.center[2] + curve.radius])
      return
    case 'ellipse': {
      // 保守框：长短半轴的最大值（不采样、不引入三角函数近似）。
      const extent = Math.max(curve.majorRadius, curve.minorRadius)
      include([
        curve.center[0] - extent,
        curve.center[1] - extent,
        curve.center[2] - extent,
      ])
      include([
        curve.center[0] + extent,
        curve.center[1] + extent,
        curve.center[2] + extent,
      ])
      return
    }
    case 'polyline':
      for (const point of curve.points) include(point)
      return
    case 'nurbs':
      for (const point of curve.controlPoints) include(point)
  }
}

function includeSurface(surface: BioGeomSurface, include: (point: Vec3) => void): void {
  switch (surface.kind) {
    case 'plane':
    case 'cylinder':
    case 'cone':
      // 解析曲面是无限/半无限面；控制点不在文档里，不伪造包围盒。
      return
    case 'sphere':
      include([surface.center[0] - surface.radius, surface.center[1] - surface.radius, surface.center[2] - surface.radius])
      include([surface.center[0] + surface.radius, surface.center[1] + surface.radius, surface.center[2] + surface.radius])
      return
    case 'torus': {
      const outer = surface.majorRadius + surface.minorRadius
      include([surface.center[0] - outer, surface.center[1] - outer, surface.center[2] - outer])
      include([surface.center[0] + outer, surface.center[1] + outer, surface.center[2] + outer])
      return
    }
    case 'nurbs':
      for (const row of surface.controlPoints) {
        for (const point of row) include(point)
      }
      return
    case 'revolution':
      includeCurve(surface.curve, include)
      return
    case 'extrusion':
      includeCurve(surface.profile, include)
  }
}

/** 把 Brep 归一化成可序列化的 JSON 值（键顺序固定，便于 hash/比对）。 */
export function brepToJsonValue(brep: BioGeomBrep): Record<string, unknown> {
  return {
    surfaces: brep.surfaces.map(surfaceToValue),
    curves: brep.curves.map(curveToValue),
    trims: brep.trims.map(trimToValue),
    loops: brep.loops.map((loop) => ({ kind: loop.kind, trims: [...loop.trims] })),
    faces: brep.faces.map((face) => ({
      surface: face.surface,
      loops: [...face.loops],
      reversed: face.reversed,
    })),
    edges: brep.edges.map(edgeToValue),
    vertices: brep.vertices.map((vertex) => ({
      point: [...vertex.point],
      tolerance: vertex.tolerance,
    })),
    ...(brep.shells.length === 0
      ? {}
      : { shells: brep.shells.map(shellToValue) }),
    tolerance: brep.tolerance,
    flags: flagsToValue(brep.flags),
  }
}

function flagsToValue(flags: BioGeomBrepFlags): Record<string, unknown> {
  return {
    solid: flags.solid,
    closed: flags.closed,
    topologyComplete: flags.topologyComplete,
    ...(flags.periodicU === undefined ? {} : { periodicU: flags.periodicU }),
    ...(flags.periodicV === undefined ? {} : { periodicV: flags.periodicV }),
  }
}

function trimToValue(trim: BioGeomTrim): Record<string, unknown> {
  return {
    ...(trim.curve2d === undefined ? {} : { curve2d: trim.curve2d }),
    ...(trim.curve3d === undefined ? {} : { curve3d: trim.curve3d }),
    ...(trim.edge === undefined ? {} : { edge: trim.edge }),
    reversed: trim.reversed,
    tolerance: trim.tolerance,
    ...(trim.start === undefined ? {} : { start: [...trim.start] }),
    ...(trim.end === undefined ? {} : { end: [...trim.end] }),
  }
}

function edgeToValue(edge: BioGeomEdge): Record<string, unknown> {
  return {
    curve: edge.curve,
    ...(edge.vertexStart === undefined ? {} : { vertexStart: edge.vertexStart }),
    ...(edge.vertexEnd === undefined ? {} : { vertexEnd: edge.vertexEnd }),
    tolerance: edge.tolerance,
    ...(edge.domain === undefined ? {} : { domain: [edge.domain[0], edge.domain[1]] }),
  }
}

function shellToValue(shell: BioGeomShell): Record<string, unknown> {
  return { faces: [...shell.faces], closed: shell.closed }
}

function curveToValue(curve: BioGeomCurve): Record<string, unknown> {
  switch (curve.kind) {
    case 'line':
      return { kind: 'line', reversed: curve.reversed === true, start: [...curve.start], end: [...curve.end] }
    case 'arc':
      return {
        kind: 'arc',
        reversed: curve.reversed === true,
        center: [...curve.center],
        radius: curve.radius,
        normal: [...curve.normal],
        xAxis: [...curve.xAxis],
        startAngle: curve.startAngle,
        endAngle: curve.endAngle,
      }
    case 'ellipse':
      return {
        kind: 'ellipse',
        reversed: curve.reversed === true,
        center: [...curve.center],
        normal: [...curve.normal],
        xAxis: [...curve.xAxis],
        majorRadius: curve.majorRadius,
        minorRadius: curve.minorRadius,
        startAngle: curve.startAngle,
        endAngle: curve.endAngle,
      }
    case 'polyline':
      return {
        kind: 'polyline',
        reversed: curve.reversed === true,
        points: curve.points.map((point) => [...point]),
        closed: curve.closed,
      }
    case 'nurbs':
      return {
        kind: 'nurbs',
        reversed: curve.reversed === true,
        degree: curve.degree,
        knots: [...curve.knots],
        controlPoints: curve.controlPoints.map((point) => [...point]),
        ...(curve.weights === undefined || curve.weights.length === 0
          ? {}
          : { weights: [...curve.weights] }),
        rational: curve.rational,
        closed: curve.closed,
        periodic: curve.periodic,
      }
  }
}

function surfaceToValue(surface: BioGeomSurface): Record<string, unknown> {
  switch (surface.kind) {
    case 'plane':
      return { kind: 'plane', origin: [...surface.origin], normal: [...surface.normal], xAxis: [...surface.xAxis] }
    case 'cylinder':
      return {
        kind: 'cylinder',
        origin: [...surface.origin],
        axis: [...surface.axis],
        xAxis: [...surface.xAxis],
        radius: surface.radius,
      }
    case 'cone':
      return {
        kind: 'cone',
        apex: [...surface.apex],
        axis: [...surface.axis],
        xAxis: [...surface.xAxis],
        halfAngle: surface.halfAngle,
      }
    case 'sphere':
      return { kind: 'sphere', center: [...surface.center], radius: surface.radius }
    case 'torus':
      return {
        kind: 'torus',
        center: [...surface.center],
        axis: [...surface.axis],
        xAxis: [...surface.xAxis],
        majorRadius: surface.majorRadius,
        minorRadius: surface.minorRadius,
      }
    case 'nurbs':
      return {
        kind: 'nurbs',
        degreeU: surface.degreeU,
        degreeV: surface.degreeV,
        knotsU: [...surface.knotsU],
        knotsV: [...surface.knotsV],
        controlPoints: surface.controlPoints.map((row) => row.map((point) => [...point])),
        ...(surface.weights === undefined || surface.weights.length === 0
          ? {}
          : { weights: surface.weights.map((row) => [...row]) }),
        rational: surface.rational,
        periodicU: surface.periodicU,
        periodicV: surface.periodicV,
      }
    case 'revolution':
      return {
        kind: 'revolution',
        curve: curveToValue(surface.curve),
        axisOrigin: [...surface.axisOrigin],
        axisDirection: [...surface.axisDirection],
      }
    case 'extrusion':
      return { kind: 'extrusion', profile: curveToValue(surface.profile), vector: [...surface.vector] }
  }
}

/** 序列化成单 Brep 的中性文档 JSON 文本。 */
export function serializeBrepDocument(brep: BioGeomBrep): string {
  const document: BioGeomDocument = {
    format: BIO_GEOM_FORMAT,
    version: BIO_GEOM_VERSION,
    brep,
  }
  return JSON.stringify({
    format: document.format,
    version: document.version,
    brep: brepToJsonValue(document.brep),
  })
}

/** 序列化成 `-` 行（3dm sidecar `--write-brep-json` 接受 NDJSON，每行一个）。 */
export function serializeBrepLine(brep: BioGeomBrep): string {
  return serializeBrepDocument(brep)
}

/**
 * 解析并校验中性文档。
 *
 * 返回克隆后的 `brep`，而不是输入对象：调用方后续如果改文档（例如导入时
 * 由 sidecar 记录构造）不应把改动串回原始 JSON。
 */
export function parseBrepDocument(
  value: unknown,
): { readonly ok: true; readonly document: BioGeomDocument } | { readonly ok: false; readonly issues: BioGeomIssue[] } {
  const issues = validateBrepDocument(value)
  if (hasBioGeomErrors(issues)) return { ok: false, issues }
  const document = value as BioGeomDocument
  return {
    ok: true,
    document: {
      format: BIO_GEOM_FORMAT,
      version: BIO_GEOM_VERSION,
      brep: cloneBrep(document.brep),
    },
  }
}

/** 解析 JSON 文本为中性文档；JSON 语法错误也作为问题返回。 */
export function parseBrepDocumentJson(
  text: string,
): { readonly ok: true; readonly document: BioGeomDocument } | { readonly ok: false; readonly issues: BioGeomIssue[] } {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch (error) {
    return {
      ok: false,
      issues: [
        {
          code: 'document.json',
          path: 'document',
          message: `JSON 解析失败：${error instanceof Error ? error.message : String(error)}`,
          severity: 'error',
        },
      ],
    }
  }
  return parseBrepDocument(value)
}

/** 判断一段已解析 JSON 是否是中性文档（不做深校验）。 */
export function isBrepDocument(value: unknown): value is BioGeomDocument {
  return (
    isRecord(value) &&
    value['format'] === BIO_GEOM_FORMAT &&
    value['version'] === BIO_GEOM_VERSION &&
    isRecord(value['brep'])
  )
}

/** 空 Brep（无面）；只给“构造中”用，校验会报 `face.no-loops` 等。 */
export function emptyBrep(tolerance = 1e-6): BioGeomBrep {
  return {
    surfaces: [],
    curves: [],
    trims: [],
    loops: [],
    faces: [],
    edges: [],
    vertices: [],
    shells: [],
    tolerance,
    flags: { solid: false, closed: false, topologyComplete: true },
  }
}
