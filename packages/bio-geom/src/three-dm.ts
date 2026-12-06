/**
 * 3dm sidecar `kind:"brep"` JSON ↔ 中性 Brep。
 *
 * 输入是 `tools/3dm-sidecar` 的两条路径：
 *  - 旧行（无 `topology`）：嵌套 face → loops → trims，曲线内联；导入后
 *    `edges/vertices/shells` 为空、`flags.topologyComplete=false`；
 *  - 新行（`--breps-topology`）：全局索引表；导入后完整拓扑。
 *
 * 方向约定（与 geom-core 一致）：
 *  - `topology.curves[]` 是 m_C3 原始参数化，`reversed=false`；
 *  - `topology.edges[].domain` 按 edge 方向排列（递减=与曲线反向）；
 *  - `topology.trims[].reversed` 是 `m_bRev3d`（相对 edge 方向），导入时与
 *    edge 递减方向异或成“相对曲线参数方向”，与旧行 `edge3d.reversed` 同口径。
 *
 * 有理曲线/曲面的 3dm `poles` 是**齐次坐标**（OpenNURBS 口径），中性层
 * `controlPoints` 是欧氏坐标；导入除以权、回写乘以权，两侧都不能漏。
 *
 * R3 类型化曲线：sidecar 在 NURBS 字段之外追加 `curveType` / `typedCurve`，
 * `topology.edges[]` 追加 `typedDomain`。导入时优先建 `line`/`arc`/`ellipse`/
 * `polyline`，无 typed（或只有子区间/字段非法）时保持 `nurbs`；被 edge 引用的
 * 曲线只有**每条 edge 都带 typedDomain** 才切换参数域，否则整条退回 NURBS。
 * 回写时类型化曲线直接写 `kind:"line"|…` + `typedCurve`（不转 NURBS），C++ /
 * geom-rs 两条写回通道都按类型参数精确重建。
 */

import type {
  BioGeomBrep,
  BioGeomCurve,
  BioGeomEdge,
  BioGeomEllipseCurve,
  BioGeomFace,
  BioGeomLoop,
  BioGeomNurbsCurve,
  BioGeomNurbsSurface,
  BioGeomSurface,
  BioGeomTrim,
  BioGeomVertex,
  Vec3,
} from './types.ts'
import { DEFAULT_BREP_TOLERANCE, hasBioGeomErrors, validateBrep } from './validate.ts'
import type { BioGeomIssue } from './validate.ts'

/** 3dm 行导入结果：中性 Brep + sidecar 警告；失败返回问题清单。 */
export type ThreeDmImportResult =
  | {
      readonly ok: true
      readonly brep: BioGeomBrep
      /** sidecar 在 Brep 行里写的 warnings（面级跳过等）。 */
      readonly warnings: readonly string[]
      /** 是否走了完整 topology 路径。 */
      readonly topologyComplete: boolean
    }
  | { readonly ok: false; readonly issues: readonly BioGeomIssue[] }

/** 中性 Brep → 3dm 行 JSON；失败返回问题清单。 */
export type ThreeDmExportResult =
  | { readonly ok: true; readonly value: Record<string, unknown>; readonly warnings: readonly string[] }
  | { readonly ok: false; readonly issues: readonly BioGeomIssue[] }

class ConversionFailure extends Error {
  readonly issue: BioGeomIssue
  constructor(code: string, path: string, message: string) {
    super(message)
    this.issue = { code, path, message, severity: 'error' }
  }
}

function fail(code: string, path: string, message: string): never {
  throw new ConversionFailure(code, path, message)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function record(value: unknown, path: string): Record<string, unknown> {
  if (!isRecord(value)) fail('value.type', path, '期望 JSON 对象')
  return value
}

function array(value: unknown, path: string): readonly unknown[] {
  if (!Array.isArray(value)) fail('value.type', path, '期望数组')
  return value
}

function num(value: unknown, path: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    fail('value.non-finite', path, '期望有限数字')
  }
  return value
}

function optionalNum(value: unknown, path: string): number | undefined {
  if (value === undefined || value === null) return undefined
  return num(value, path)
}

function int(value: unknown, path: string): number {
  const number = num(value, path)
  if (!Number.isInteger(number) || number < 0) fail('index.out-of-range', path, '期望非负整数')
  return number
}

function optionalInt(value: unknown, path: string): number | undefined {
  if (value === undefined || value === null) return undefined
  return int(value, path)
}

function bool(value: unknown, path: string, fallback: boolean): boolean {
  if (value === undefined || value === null) return fallback
  if (typeof value !== 'boolean') fail('value.type', path, '期望布尔值')
  return value
}

function text(value: unknown, path: string): string {
  if (typeof value !== 'string') fail('value.type', path, '期望字符串')
  return value
}

function vec3(value: unknown, path: string): Vec3 {
  if (!Array.isArray(value) || value.length < 3) fail('value.dimension', path, '期望长度 3 的数组')
  const x = num(value[0], `${path}[0]`)
  const y = num(value[1], `${path}[1]`)
  const z = num(value[2], `${path}[2]`)
  return [x, y, z]
}

function vec2or3(value: unknown, path: string, dimension: 2 | 3): Vec3 {
  if (!Array.isArray(value)) fail('value.dimension', path, '期望坐标数组')
  if (dimension === 2) {
    const x = num(value[0], `${path}[0]`)
    const y = num(value[1], `${path}[1]`)
    return [x, y, 0]
  }
  return vec3(value, path)
}

function positiveTolerance(value: unknown, path: string, fallback: number): number {
  const number = optionalNum(value, path)
  if (number === undefined) return fallback
  if (!(number > 0)) fail('tolerance.non-positive', path, `容差必须是有限正数，实际为 ${number}`)
  return number
}

function loopKind(value: unknown, path: string): 'outer' | 'inner' {
  const kind = text(value, path)
  if (kind === 'outer' || kind === 'inner') return kind
  return fail('loop.kind', path, `环类型必须是 outer/inner，实际为 ${kind}`)
}

function orientation(value: unknown, path: string): boolean {
  const kind = text(value, path)
  if (kind === 'forward') return false
  if (kind === 'reversed') return true
  return fail('face.orientation', path, `朝向必须是 forward/reversed，实际为 ${kind}`)
}

/* ─────────────────────────── 导入 ─────────────────────────── */

/** 从一条 3dm `kind:"brep"` 记录导入中性 Brep。 */
export function brepFromThreeDmRecord(value: unknown): ThreeDmImportResult {
  try {
    const line = record(value, 'line')
    const kind = line['kind']
    if (kind !== 'brep') {
      fail('line.kind', 'line.kind', `输入行不是 kind="brep"（实际 ${JSON.stringify(kind)}）`)
    }
    const warnings = Array.isArray(line['warnings'])
      ? line['warnings'].filter((item): item is string => typeof item === 'string')
      : []
    const topology = line['topology']
    if (topology !== undefined && topology !== null) {
      return { ok: true, brep: importTopology(topology), warnings, topologyComplete: true }
    }
    return { ok: true, brep: importFacesOnly(line), warnings, topologyComplete: false }
  } catch (error) {
    if (error instanceof ConversionFailure) return { ok: false, issues: [error.issue] }
    return {
      ok: false,
      issues: [
        {
          code: 'line.unreadable',
          path: 'line',
          message: `解析 3dm Brep 行失败：${error instanceof Error ? error.message : String(error)}`,
          severity: 'error',
        },
      ],
    }
  }
}

/** 构造期的可变 Brep（对外仍是只读 BioGeomBrep）。 */
interface DraftBrep {
  surfaces: BioGeomSurface[]
  curves: BioGeomCurve[]
  trims: BioGeomTrim[]
  loops: BioGeomLoop[]
  faces: BioGeomFace[]
  edges: BioGeomEdge[]
  vertices: BioGeomVertex[]
  shells: { faces: number[]; closed: boolean }[]
  tolerance: number
  flags: {
    solid: boolean
    closed: boolean
    topologyComplete: boolean
    periodicU?: boolean
    periodicV?: boolean
  }
}

function baseBrep(): DraftBrep {
  return {
    surfaces: [],
    curves: [],
    trims: [],
    loops: [],
    faces: [],
    edges: [],
    vertices: [],
    shells: [],
    tolerance: DEFAULT_BREP_TOLERANCE,
    flags: { solid: false, closed: false, topologyComplete: true },
  }
}

function importTopology(value: unknown): DraftBrep {
  const topology = record(value, 'topology')
  const brep = baseBrep()
  brep.flags.topologyComplete = true
  const surfaceValues = array(topology['surfaces'], 'topology.surfaces')
  const curveValues = array(topology['curves'], 'topology.curves')
  const vertexValues = array(topology['vertices'] ?? [], 'topology.vertices')
  const edgeValues = array(topology['edges'] ?? [], 'topology.edges')
  const trimValues = array(topology['trims'] ?? [], 'topology.trims')
  const loopValues = array(topology['loops'] ?? [], 'topology.loops')
  const faceValues = array(topology['faces'] ?? [], 'topology.faces')
  const shellValues = array(topology['shells'] ?? [], 'topology.shells')
  if (faceValues.length === 0) fail('topology.no-faces', 'topology.faces', 'topology 至少需要 1 个 face')

  const surfaces: BioGeomSurface[] = []
  for (let index = 0; index < surfaceValues.length; index += 1) {
    surfaces.push(parseSurface(surfaceValues[index], `topology.surfaces[${index}]`))
  }
  // 曲线先按“NURBS + 可选 typed”成对解析；等 edge 读完再决定用哪一种
  // （被 edge 引用的曲线，只有每条 edge 都带 typedDomain 时才切类型参数域）。
  const parsedCurves: ParsedCurvePair[] = []
  for (let index = 0; index < curveValues.length; index += 1) {
    parsedCurves.push(parseCurvePair(curveValues[index], `topology.curves[${index}]`, 3))
  }
  const useTyped: boolean[] = parsedCurves.map((pair) => pair.typed !== undefined && pair.nurbs !== undefined)
  // typed-only 曲线（我们自己回写的形态）没有 NURBS 兜底，参数域本来就是 typed 域。
  const typedOnly: boolean[] = parsedCurves.map(
    (pair) => pair.typed !== undefined && pair.nurbs === undefined,
  )
  const vertices: BioGeomVertex[] = []
  for (let index = 0; index < vertexValues.length; index += 1) {
    const vertex = record(vertexValues[index], `topology.vertices[${index}]`)
    vertices.push({
      point: vec3(vertex['point'], `topology.vertices[${index}].point`),
      tolerance: positiveTolerance(
        vertex['tolerance'],
        `topology.vertices[${index}].tolerance`,
        DEFAULT_BREP_TOLERANCE,
      ),
    })
  }
  const edges: BioGeomEdge[] = []
  for (let index = 0; index < edgeValues.length; index += 1) {
    const path = `topology.edges[${index}]`
    const edge = record(edgeValues[index], path)
    const curve = int(edge['curve'], `${path}.curve`)
    if (curve >= curveValues.length) {
      fail('index.out-of-range', `${path}.curve`, `曲线索引 ${curve} 越界（共 ${curveValues.length} 条）`)
    }
    const vertexStart = optionalInt(edge['vertexStart'], `${path}.vertexStart`)
    const vertexEnd = optionalInt(edge['vertexEnd'], `${path}.vertexEnd`)
    if (vertexStart !== undefined && vertexStart >= vertexValues.length) {
      fail('index.out-of-range', `${path}.vertexStart`, `顶点索引 ${vertexStart} 越界（共 ${vertexValues.length} 个）`)
    }
    if (vertexEnd !== undefined && vertexEnd >= vertexValues.length) {
      fail('index.out-of-range', `${path}.vertexEnd`, `顶点索引 ${vertexEnd} 越界（共 ${vertexValues.length} 个）`)
    }
    let domain: readonly [number, number] | undefined
    if (edge['domain'] !== undefined && edge['domain'] !== null) {
      const value = edge['domain']
      if (!Array.isArray(value) || value.length !== 2) fail('edge.domain', `${path}.domain`, 'domain 必须是长度 2 的数组')
      const t0 = num(value[0], `${path}.domain[0]`)
      const t1 = num(value[1], `${path}.domain[1]`)
      if (t0 === t1) fail('edge.domain', `${path}.domain`, 'edge 参数域长度不能为 0')
      domain = [t0, t1]
    }
    // R3：被 edge 引用的曲线只要有任一条 edge 没给 typedDomain，就不能切 typed
    // （否则 edge.domain 与曲线参数化错位）。
    if (useTyped[curve] === true && typedOnly[curve] !== true) {
      const typedDomain = edge['typedDomain']
      if (typedDomain === undefined || typedDomain === null) {
        useTyped[curve] = false
      } else {
        if (!Array.isArray(typedDomain) || typedDomain.length !== 2) {
          fail('edge.typedDomain', `${path}.typedDomain`, 'typedDomain 必须是长度 2 的数组')
        }
        const s0 = num(typedDomain[0], `${path}.typedDomain[0]`)
        const s1 = num(typedDomain[1], `${path}.typedDomain[1]`)
        if (s0 === s1) fail('edge.typedDomain', `${path}.typedDomain`, 'typedDomain 长度不能为 0')
        domain = [s0, s1]
      }
    }
    const tolerance = positiveTolerance(edge['tolerance'], `${path}.tolerance`, DEFAULT_BREP_TOLERANCE)
    edges.push({
      curve,
      ...(vertexStart === undefined ? {} : { vertexStart }),
      ...(vertexEnd === undefined ? {} : { vertexEnd }),
      tolerance,
      ...(domain === undefined ? {} : { domain }),
    })
  }

  // 曲线定稿必须在 edge 读完之后：edge 缺 typedDomain 会把对应曲线降回 NURBS，
  // 反过来 edge.domain 才能与曲线参数化一致。
  const curves: BioGeomCurve[] = parsedCurves.map((pair, index) =>
    useTyped[index] === true ? (pair.typed as BioGeomCurve) : (pair.nurbs ?? (pair.typed as BioGeomCurve)),
  )
  const trims: BioGeomTrim[] = []
  for (let index = 0; index < trimValues.length; index += 1) {
    const path = `topology.trims[${index}]`
    const trim = record(trimValues[index], path)
    const curve2dValue = trim['curve2d']
    const curve3d = optionalInt(trim['curve3d'], `${path}.curve3d`)
    const edge = optionalInt(trim['edge'], `${path}.edge`)
    let curve2d: number | undefined
    if (curve2dValue !== undefined && curve2dValue !== null) {
      curve2d = curves.length
      curves.push(parseCurve(curve2dValue, `${path}.curve2d`, 2))
    }
    if (curve3d !== undefined && curve3d >= curveValues.length) {
      fail('index.out-of-range', `${path}.curve3d`, `曲线索引 ${curve3d} 越界（共 ${curveValues.length} 条）`)
    }
    let reversed = bool(trim['reversed'], `${path}.reversed`, false)
    if (edge !== undefined) {
      if (edge >= edgeValues.length) {
        fail('index.out-of-range', `${path}.edge`, `edge 索引 ${edge} 越界（共 ${edgeValues.length} 条）`)
      }
      const edgeValue = edges[edge]
      if (edgeValue === undefined) fail('index.out-of-range', `${path}.edge`, `edge 索引 ${edge} 无效`)
      if (curve3d === undefined) {
        fail('trim.edge-curve-missing', `${path}.curve3d`, `trim 引用了 edge[${edge}] 但没有 curve3d`)
      }
      if (curve3d !== edgeValue.curve) {
        fail(
          'trim.edge-curve-mismatch',
          `${path}.curve3d`,
          `trim.curve3d=${curve3d} 与 edge[${edge}].curve=${edgeValue.curve} 不一致`,
        )
      }
      const edgeReversed = edgeValue.domain !== undefined && edgeValue.domain[0] > edgeValue.domain[1]
      reversed = reversed !== edgeReversed
    }
    if (curve3d !== undefined && edge === undefined) {
      fail('trim.curve3d-without-edge', `${path}.curve3d`, 'topology 里 3D 曲线必须挂在 edge 上')
    }
    if (curve2d === undefined && curve3d === undefined) {
      fail('trim.no-curve', path, 'trim 至少需要 curve2d / curve3d / edge 之一')
    }
    const tolerance = positiveTolerance(trim['tolerance'], `${path}.tolerance`, DEFAULT_BREP_TOLERANCE)
    trims.push({
      ...(curve2d === undefined ? {} : { curve2d }),
      ...(curve3d === undefined ? {} : { curve3d }),
      ...(edge === undefined ? {} : { edge }),
      reversed,
      tolerance,
    })
  }

  const loops: BioGeomLoop[] = []
  for (let index = 0; index < loopValues.length; index += 1) {
    const path = `topology.loops[${index}]`
    const loopValue = record(loopValues[index], path)
    const trimsIndices = array(loopValue['trims'], `${path}.trims`)
    const indices: number[] = []
    for (let position = 0; position < trimsIndices.length; position += 1) {
      const trimIndex = int(trimsIndices[position], `${path}.trims[${position}]`)
      if (trimIndex >= trimValues.length) {
        fail('index.out-of-range', `${path}.trims[${position}]`, `trim 索引 ${trimIndex} 越界（共 ${trimValues.length} 条）`)
      }
      indices.push(trimIndex)
    }
    loops.push({ kind: loopKind(loopValue['kind'], `${path}.kind`), trims: indices })
  }

  const faces: BioGeomFace[] = []
  for (let index = 0; index < faceValues.length; index += 1) {
    const path = `topology.faces[${index}]`
    const face = record(faceValues[index], path)
    const surface = int(face['surface'], `${path}.surface`)
    if (surface >= surfaceValues.length) {
      fail('index.out-of-range', `${path}.surface`, `曲面索引 ${surface} 越界（共 ${surfaceValues.length} 张）`)
    }
    const loopsIndices = array(face['loops'], `${path}.loops`)
    const indices: number[] = []
    for (let position = 0; position < loopsIndices.length; position += 1) {
      const loopIndex = int(loopsIndices[position], `${path}.loops[${position}]`)
      if (loopIndex >= loopValues.length) {
        fail('index.out-of-range', `${path}.loops[${position}]`, `环索引 ${loopIndex} 越界（共 ${loopValues.length} 个）`)
      }
      indices.push(loopIndex)
    }
    faces.push({
      surface,
      loops: indices,
      reversed: orientation(face['orientation'], `${path}.orientation`),
    })
  }

  const shells: { faces: number[]; closed: boolean }[] = []
  for (let index = 0; index < shellValues.length; index += 1) {
    const path = `topology.shells[${index}]`
    const shell = record(shellValues[index], path)
    const faceIndices = array(shell['faces'], `${path}.faces`)
    const indices: number[] = []
    for (let position = 0; position < faceIndices.length; position += 1) {
      const faceIndex = int(faceIndices[position], `${path}.faces[${position}]`)
      if (faceIndex >= faceValues.length) {
        fail('index.out-of-range', `${path}.faces[${position}]`, `面索引 ${faceIndex} 越界（共 ${faceValues.length} 张）`)
      }
      indices.push(faceIndex)
    }
    shells.push({ faces: indices, closed: bool(shell['closed'], `${path}.closed`, false) })
  }

  const flags = topology['flags']
  if (isRecord(flags)) {
    const closed = bool(flags['closed'], 'topology.flags.closed', false)
    const solid = bool(flags['solid'], 'topology.flags.solid', false)
    const periodicU = flags['periodicU']
    const periodicV = flags['periodicV']
    brep.flags = {
      solid,
      closed,
      topologyComplete: true,
      ...(periodicU === undefined || periodicU === null
        ? {}
        : { periodicU: bool(periodicU, 'topology.flags.periodicU', false) }),
      ...(periodicV === undefined || periodicV === null
        ? {}
        : { periodicV: bool(periodicV, 'topology.flags.periodicV', false) }),
    }
  }
  brep.surfaces = surfaces
  brep.curves = curves
  brep.trims = trims
  brep.loops = loops
  brep.faces = faces
  brep.edges = edges
  brep.vertices = vertices
  brep.shells = shells
  return brep
}

function importFacesOnly(line: Record<string, unknown>): DraftBrep {
  const brep = baseBrep()
  brep.flags.topologyComplete = false
  const faceValues = array(line['faces'], 'faces')
  for (let faceIndex = 0; faceIndex < faceValues.length; faceIndex += 1) {
    const path = `faces[${faceIndex}]`
    const faceValue = record(faceValues[faceIndex], path)
    const surfaceIndex = brep.surfaces.length
    brep.surfaces.push(parseSurface(faceValue['surface'], `${path}.surface`))
    const reversed = orientation(faceValue['orientation'], `${path}.orientation`)
    const loopValues = array(faceValue['loops'], `${path}.loops`)
    const loopIndices: number[] = []
    for (let loopIndex = 0; loopIndex < loopValues.length; loopIndex += 1) {
      const loopPath = `${path}.loops[${loopIndex}]`
      const loopValue = record(loopValues[loopIndex], loopPath)
      const kind = loopKind(loopValue['kind'], `${loopPath}.kind`)
      const trimValues = array(loopValue['trims'], `${loopPath}.trims`)
      const trimIndices: number[] = []
      for (let trimIndex = 0; trimIndex < trimValues.length; trimIndex += 1) {
        const trimPath = `${loopPath}.trims[${trimIndex}]`
        const trimValue = record(trimValues[trimIndex], trimPath)
        let curve2d: number | undefined
        let curve3d: number | undefined
        let trimReversed = false
        if (trimValue['curve2d'] !== undefined && trimValue['curve2d'] !== null) {
          curve2d = brep.curves.length
          brep.curves.push(parseCurve(trimValue['curve2d'], `${trimPath}.curve2d`, 2))
        }
        if (trimValue['edge3d'] !== undefined && trimValue['edge3d'] !== null) {
          const curve = parseCurve(trimValue['edge3d'], `${trimPath}.edge3d`, 3)
          trimReversed = curve.reversed === true
          curve3d = brep.curves.length
          brep.curves.push(curve)
        }
        if (curve2d === undefined && curve3d === undefined) {
          fail('trim.no-curve', trimPath, 'trim 至少需要 curve2d / edge3d 之一')
        }
        const tolerance = positiveTolerance(
          trimValue['tolerance'],
          `${trimPath}.tolerance`,
          DEFAULT_BREP_TOLERANCE,
        )
        const start = trimValue['start'] === undefined ? undefined : vec3(trimValue['start'], `${trimPath}.start`)
        const end = trimValue['end'] === undefined ? undefined : vec3(trimValue['end'], `${trimPath}.end`)
        trimIndices.push(brep.trims.length)
        brep.trims.push({
          ...(curve2d === undefined ? {} : { curve2d }),
          ...(curve3d === undefined ? {} : { curve3d }),
          reversed: trimReversed,
          tolerance,
          ...(start === undefined ? {} : { start }),
          ...(end === undefined ? {} : { end }),
        })
      }
      loopIndices.push(brep.loops.length)
      brep.loops.push({ kind, trims: trimIndices })
    }
    brep.faces.push({ surface: surfaceIndex, loops: loopIndices, reversed })
  }
  return brep
}

function parseSurface(value: unknown, path: string): BioGeomSurface {
  const surface = record(value, path)
  const kind = text(surface['kind'], `${path}.kind`)
  switch (kind) {
    case 'plane':
      return {
        kind: 'plane',
        origin: vec3(surface['origin'], `${path}.origin`),
        normal: vec3(surface['normal'], `${path}.normal`),
        xAxis: vec3(surface['xAxis'], `${path}.xAxis`),
      }
    case 'bspline':
      return parseNurbsSurface(surface, path)
    case 'revolution': {
      const axis = record(surface['axis'], `${path}.axis`)
      return {
        kind: 'revolution',
        curve: parseCurve(surface['curve'], `${path}.curve`, 3),
        axisOrigin: vec3(axis['origin'], `${path}.axis.origin`),
        axisDirection: vec3(axis['direction'], `${path}.axis.direction`),
      }
    }
    case 'extrusion':
      return {
        kind: 'extrusion',
        profile: parseCurve(surface['profile'], `${path}.profile`, 3),
        vector: vec3(surface['vector'], `${path}.vector`),
      }
    default:
      return fail('surface.kind', `${path}.kind`, `不支持的曲面 kind：${kind}`)
  }
}

function parseNurbsSurface(value: Record<string, unknown>, path: string): BioGeomNurbsSurface {
  const degreeU = int(value['degreeU'], `${path}.degreeU`)
  const degreeV = int(value['degreeV'], `${path}.degreeV`)
  const poleRows = array(value['poles'], `${path}.poles`)
  const rows = poleRows.length
  const columns = rows === 0 ? 0 : array(poleRows[0], `${path}.poles[0]`).length
  if (rows === 0 || columns === 0) fail('nurbs.control-points', `${path}.poles`, 'NURBS 曲面控制点网格不能为空')
  const weightsValue = value['weights']
  const weightRows = weightsValue === undefined || weightsValue === null ? undefined : array(weightsValue, `${path}.weights`)
  let rational = weightRows !== undefined
  const controlPoints: Vec3[][] = []
  const weights: number[][] = []
  for (let row = 0; row < rows; row += 1) {
    const points = array(poleRows[row], `${path}.poles[${row}]`)
    if (points.length !== columns) {
      fail('nurbs.control-points', `${path}.poles[${row}]`, `控制点网格不是矩形（期望 ${columns} 列）`)
    }
    const controlRow: Vec3[] = []
    const weightRow: number[] = []
    for (let column = 0; column < columns; column += 1) {
      const point = vec3(points[column], `${path}.poles[${row}][${column}]`)
      if (weightRows !== undefined) {
        const rowWeights = array(weightRows[row], `${path}.weights[${row}]`)
        if (rowWeights.length !== columns) {
          fail('nurbs.weights', `${path}.weights[${row}]`, `权重行必须与 ${columns} 列控制点同形`)
        }
        const weight = num(rowWeights[column], `${path}.weights[${row}][${column}]`)
        if (!(weight > 0)) fail('nurbs.weights', `${path}.weights[${row}][${column}]`, '权重必须是有限正数')
        weightRow.push(weight)
        controlRow.push([point[0] / weight, point[1] / weight, point[2] / weight])
      } else {
        controlRow.push(point)
      }
    }
    controlPoints.push(controlRow)
    if (rational) weights.push(weightRow)
  }
  rational = weightRows !== undefined
  const knotsU = expandKnots(
    array(value['knotsU'], `${path}.knotsU`),
    array(value['multiplicitiesU'], `${path}.multiplicitiesU`),
    `${path}.knotsU`,
  )
  const knotsV = expandKnots(
    array(value['knotsV'], `${path}.knotsV`),
    array(value['multiplicitiesV'], `${path}.multiplicitiesV`),
    `${path}.knotsV`,
  )
  if (knotsU.length !== rows + degreeU + 1) {
    fail(
      'nurbs.knot-count',
      `${path}.knotsU`,
      `展开后 u 向结点数 ${knotsU.length} 不等于行数 ${rows} + degreeU ${degreeU} + 1 = ${rows + degreeU + 1}`,
    )
  }
  if (knotsV.length !== columns + degreeV + 1) {
    fail(
      'nurbs.knot-count',
      `${path}.knotsV`,
      `展开后 v 向结点数 ${knotsV.length} 不等于列数 ${columns} + degreeV ${degreeV} + 1 = ${columns + degreeV + 1}`,
    )
  }
  return {
    kind: 'nurbs',
    degreeU,
    degreeV,
    knotsU,
    knotsV,
    controlPoints,
    ...(rational ? { weights } : {}),
    rational,
    periodicU: false,
    periodicV: false,
  }
}

/** 一条曲线在 sidecar 行里的两种形态（NURBS 权威 + 可选 typed 替身）。 */
interface ParsedCurvePair {
  /** `kind:"bspline"` 的 NURBS 表示；typed-only 行没有。 */
  readonly nurbs?: BioGeomCurve
  /** 类型化表示（`curveType` + `typedCurve`，或 `kind` 本身就是类型化曲线）。 */
  readonly typed?: BioGeomCurve
}

/** 类型名是否是 R3 类型化曲线。 */
function isTypedCurveKind(kind: string): boolean {
  return kind === 'line' || kind === 'polyline' || kind === 'arc' || kind === 'ellipse'
}

/** `typedCurve` 参数在 `typedCurve` 子对象里（geom-core）或平铺（bio-geom）。 */
function typedCurveParams(
  value: Record<string, unknown>,
  path: string,
): Record<string, unknown> {
  const nested = value['typedCurve']
  return nested === undefined ? value : record(nested, `${path}.typedCurve`)
}

/** 由类型名 + 参数重建 `BioGeomCurve`；字段非法直接报错（写回方的数据必须自洽）。 */
function parseTypedCurveFields(
  kind: string,
  value: Record<string, unknown>,
  path: string,
  dimension: 2 | 3,
): BioGeomCurve {
  const params = typedCurveParams(value, path)
  const reversed = bool(value['reversed'], `${path}.reversed`, false)
  const unitVec = (point: Vec3): Vec3 => {
    const length = Math.hypot(point[0], point[1], point[2])
    if (!(length > 0)) fail('value.degenerate', `${path}.normal`, '方向向量不能是零向量')
    return [point[0] / length, point[1] / length, point[2] / length]
  }
  switch (kind) {
    case 'line': {
      const start = vec2or3(params['start'], `${path}.start`, dimension)
      const end = vec2or3(params['end'], `${path}.end`, dimension)
      if (start[0] === end[0] && start[1] === end[1] && start[2] === end[2]) {
        fail('curve.degenerate', path, '直线起点与终点重合')
      }
      return { kind: 'line', start, end, reversed }
    }
    case 'polyline': {
      const points = array(params['points'], `${path}.points`).map((point, index) =>
        vec2or3(point, `${path}.points[${index}]`, dimension),
      )
      if (points.length < 2) fail('curve.control-points', `${path}.points`, '折线至少需要 2 点')
      return {
        kind: 'polyline',
        points,
        closed: bool(params['closed'], `${path}.closed`, false),
        reversed,
      }
    }
    case 'arc': {
      const center = vec2or3(params['center'], `${path}.center`, dimension)
      const radius = num(params['radius'], `${path}.radius`)
      if (!(radius > 0)) fail('radius.non-positive', `${path}.radius`, '圆弧半径必须是有限正数')
      const normal: Vec3 =
        dimension === 2 ? [0, 0, 1] : unitVec(vec3(params['normal'], `${path}.normal`))
      const xAxis = unitVec(vec2or3(params['xAxis'], `${path}.xAxis`, dimension))
      const startAngle = num(params['startAngle'], `${path}.startAngle`)
      const endAngle = num(params['endAngle'], `${path}.endAngle`)
      if (!(endAngle > startAngle)) {
        fail('curve.angle-order', `${path}.endAngle`, '圆弧必须满足 endAngle > startAngle')
      }
      return { kind: 'arc', center, radius, normal, xAxis, startAngle, endAngle, reversed }
    }
    case 'ellipse': {
      const center = vec2or3(params['center'], `${path}.center`, dimension)
      const majorRadius = num(params['majorRadius'], `${path}.majorRadius`)
      const minorRadius = num(params['minorRadius'], `${path}.minorRadius`)
      if (!(majorRadius > 0) || !(minorRadius > 0) || minorRadius > majorRadius) {
        fail('radius.non-positive', `${path}.majorRadius`, '椭圆必须满足 majorRadius >= minorRadius > 0')
      }
      const normal: Vec3 =
        dimension === 2 ? [0, 0, 1] : unitVec(vec3(params['normal'], `${path}.normal`))
      const xAxis = unitVec(vec2or3(params['xAxis'], `${path}.xAxis`, dimension))
      const startAngle = num(params['startAngle'], `${path}.startAngle`)
      const endAngle = num(params['endAngle'], `${path}.endAngle`)
      if (!(endAngle > startAngle)) {
        fail('curve.angle-order', `${path}.endAngle`, '椭圆弧必须满足 endAngle > startAngle')
      }
      return {
        kind: 'ellipse',
        center,
        normal,
        xAxis,
        majorRadius,
        minorRadius,
        startAngle,
        endAngle,
        reversed,
      }
    }
    default:
      return fail('curve.kind', `${path}.kind`, `不支持的曲线 kind：${kind}`)
  }
}

/** 曲线对象是否是“整条曲线”（`domain` 缺省或等于 NURBS 结点域）。 */
function usesFullCurveDomain(curve: Record<string, unknown>, path: string): boolean {
  const domain = curve['domain']
  if (domain === undefined || domain === null) return true
  if (!Array.isArray(domain) || domain.length !== 2) return false
  const t0 = num(domain[0], `${path}.domain[0]`)
  const t1 = num(domain[1], `${path}.domain[1]`)
  const degree = int(curve['degree'], `${path}.degree`)
  // sidecar 的 knots 是 distinct + multiplicities（压缩形），先展开。
  const knots = expandKnots(
    array(curve['knots'], `${path}.knots`),
    array(curve['multiplicities'], `${path}.multiplicities`),
    `${path}.knots`,
  )
  const poles = array(curve['poles'] ?? curve['controlPoints'], `${path}.poles`)
  const startKnot = knots[degree]
  const endKnot = knots[poles.length]
  if (typeof startKnot !== 'number' || typeof endKnot !== 'number') return false
  const scale = Math.max(Math.abs(startKnot), Math.abs(endKnot), 1)
  const epsilon = 1e-9 * scale
  return Math.abs(t0 - startKnot) <= epsilon && Math.abs(t1 - endKnot) <= epsilon
}

/** 解析一条曲线：NURBS（bspline）+ 可选 typed（R3）。 */
function parseCurvePair(value: unknown, path: string, dimension: 2 | 3): ParsedCurvePair {
  const curve = record(value, path)
  const kind = text(curve['kind'], `${path}.kind`)
  if (isTypedCurveKind(kind)) {
    return { typed: parseTypedCurveFields(kind, curve, path, dimension) }
  }
  if (kind !== 'bspline') fail('curve.kind', `${path}.kind`, `不支持的曲线 kind：${kind}`)
  const nurbs = parseBsplineCurve(curve, path, dimension)
  const curveType = curve['curveType']
  if (typeof curveType === 'string' && isTypedCurveKind(curveType) && usesFullCurveDomain(curve, path)) {
    return { nurbs, typed: parseTypedCurveFields(curveType, curve, path, dimension) }
  }
  return { nurbs }
}

/** 单条曲线：优先 typed，回退 NURBS。 */
function parseCurve(value: unknown, path: string, dimension: 2 | 3): BioGeomCurve {
  const pair = parseCurvePair(value, path, dimension)
  const curve = pair.typed ?? pair.nurbs
  if (curve === undefined) fail('curve.kind', path, '曲线既没有 NURBS 也没有 typed 表示')
  return curve
}

/** `kind:"bspline"`（sidecar 口径）→ `BioGeomNurbsCurve`。 */
function parseBsplineCurve(
  curve: Record<string, unknown>,
  path: string,
  dimension: 2 | 3,
): BioGeomCurve {

  const degree = int(curve['degree'], `${path}.degree`)
  const poleValues = array(curve['poles'], `${path}.poles`)
  if (poleValues.length === 0) fail('nurbs.control-points', `${path}.poles`, 'NURBS 曲线控制点不能为空')
  const weightsValue = curve['weights']
  const weightValues =
    weightsValue === undefined || weightsValue === null ? undefined : array(weightsValue, `${path}.weights`)
  if (weightValues !== undefined && weightValues.length !== poleValues.length) {
    fail('nurbs.weights', `${path}.weights`, '权重数量必须等于控制点数')
  }
  const controlPoints: Vec3[] = []
  const weights: number[] = []
  for (let index = 0; index < poleValues.length; index += 1) {
    const point = vec2or3(poleValues[index], `${path}.poles[${index}]`, dimension)
    if (weightValues !== undefined) {
      const weight = num(weightValues[index], `${path}.weights[${index}]`)
      if (!(weight > 0)) fail('nurbs.weights', `${path}.weights[${index}]`, '权重必须是有限正数')
      weights.push(weight)
      controlPoints.push([point[0] / weight, point[1] / weight, point[2] / weight])
    } else {
      controlPoints.push(point)
    }
  }
  const knots = expandKnots(
    array(curve['knots'], `${path}.knots`),
    array(curve['multiplicities'], `${path}.multiplicities`),
    `${path}.knots`,
  )
  if (knots.length !== controlPoints.length + degree + 1) {
    fail(
      'nurbs.knot-count',
      `${path}.knots`,
      `展开后结点数 ${knots.length} 不等于控制点数 ${controlPoints.length} + degree ${degree} + 1 = ${
        controlPoints.length + degree + 1
      }`,
    )
  }
  const domain = curve['domain']
  if (domain !== undefined && domain !== null) {
    if (!Array.isArray(domain) || domain.length !== 2) fail('curve.domain', `${path}.domain`, 'domain 必须是长度 2 的数组')
    const t0 = num(domain[0], `${path}.domain[0]`)
    const t1 = num(domain[1], `${path}.domain[1]`)
    const naturalStart = knots[degree]
    const naturalEnd = knots[controlPoints.length]
    if (naturalStart !== undefined && naturalEnd !== undefined) {
      const scale = Math.max(Math.abs(naturalStart), Math.abs(naturalEnd), 1)
      const epsilon = 1e-9 * scale
      if (!(t1 > t0) || t0 < naturalStart - epsilon || t1 > naturalEnd + epsilon) {
        fail(
          'curve.domain-out-of-range',
          `${path}.domain`,
          `输入域 [${t0}, ${t1}] 必须是结点域 [${naturalStart}, ${naturalEnd}] 内的递增子区间`,
        )
      }
    }
  }
  const rational = weightValues !== undefined
  return {
    kind: 'nurbs',
    degree,
    knots,
    controlPoints,
    ...(rational ? { weights } : {}),
    rational,
    closed: false,
    periodic: false,
    reversed: bool(curve['reversed'], `${path}.reversed`, false),
  }
}

/** distinct + multiplicities → 完整结点向量。 */
export function expandKnots(
  knots: readonly unknown[],
  multiplicities: readonly unknown[],
  path: string,
): number[] {
  if (knots.length !== multiplicities.length) {
    fail('nurbs.knot-count', path, `knots 数 ${knots.length} 与 multiplicities 数 ${multiplicities.length} 不一致`)
  }
  const expanded: number[] = []
  for (let index = 0; index < knots.length; index += 1) {
    const knot = num(knots[index], `${path}[${index}]`)
    const multiplicity = int(multiplicities[index], `${path}[${index}].multiplicity`)
    if (multiplicity < 1) fail('nurbs.knot-count', `${path}[${index}]`, '结点重数必须 >= 1')
    for (let repeat = 0; repeat < multiplicity; repeat += 1) expanded.push(knot)
  }
  return expanded
}

/** 完整结点向量 → distinct + multiplicities（相等即同值分组）。 */
export function collapseKnots(knots: readonly number[]): { knots: number[]; multiplicities: number[] } {
  const distinct: number[] = []
  const multiplicities: number[] = []
  for (const knot of knots) {
    const previous = distinct[distinct.length - 1]
    if (previous !== undefined && knot === previous) {
      multiplicities[multiplicities.length - 1] = (multiplicities[multiplicities.length - 1] ?? 0) + 1
    } else {
      distinct.push(knot)
      multiplicities.push(1)
    }
  }
  return { knots: distinct, multiplicities }
}

/* ─────────────────────────── 回写 ─────────────────────────── */

/**
 * 中性 Brep → 3dm sidecar 行。
 *
 * `topologyComplete` 时同时输出旧的嵌套 `faces`（旧消费方仍可用）和新的
 * `topology`；否则只输出 `faces`，且要求 edges/vertices 为空。
 *
 * 回写前先做一次语义校验，避免把悬空引用/closed 与 shells 不一致的拓扑
 * 写成 JSON（与 geom-core `to_three_dm_value` 同口径）。
 */
export function brepToThreeDmRecord(brep: BioGeomBrep): ThreeDmExportResult {
  try {
    const issues = validateBrep(brep)
    if (hasBioGeomErrors(issues)) return { ok: false, issues }
    if (brep.flags.topologyComplete) {
      return { ok: true, value: writeWithTopology(brep), warnings: [] }
    }
    return { ok: true, value: writeFacesOnly(brep), warnings: [] }
  } catch (error) {
    if (error instanceof ConversionFailure) return { ok: false, issues: [error.issue] }
    return {
      ok: false,
      issues: [
        {
          code: 'brep.unreadable',
          path: 'brep',
          message: `回写 3dm Brep 失败：${error instanceof Error ? error.message : String(error)}`,
          severity: 'error',
        },
      ],
    }
  }
}

function ensureFaces(brep: BioGeomBrep): void {
  if (brep.faces.length === 0) fail('brep.no-faces', 'brep.faces', '至少需要一个 face 才能写回 3dm sidecar JSON')
}

function writeFacesOnly(brep: BioGeomBrep): Record<string, unknown> {
  if (brep.edges.length > 0 || brep.vertices.length > 0) {
    fail(
      'brep.unsupported-topology',
      'brep.flags.topologyComplete',
      `当前 Brep 有 ${brep.edges.length} 条边、${brep.vertices.length} 个顶点，但 topologyComplete=false；` +
        '3dm 旧 JSON 没有 edges/vertices 字段，请设置 topologyComplete=true 走完整拓扑回写',
    )
  }
  ensureFaces(brep)
  return { type: 'object', kind: 'brep', faces: legacyFaces(brep), warnings: [] }
}

function writeWithTopology(brep: BioGeomBrep): Record<string, unknown> {
  ensureFaces(brep)
  return {
    type: 'object',
    kind: 'brep',
    faces: legacyFaces(brep),
    topology: topologyValue(brep),
    warnings: [],
  }
}

function legacyFaces(brep: BioGeomBrep): Record<string, unknown>[] {
  const faces: Record<string, unknown>[] = []
  for (let faceIndex = 0; faceIndex < brep.faces.length; faceIndex += 1) {
    const face = brep.faces[faceIndex]
    if (face === undefined) continue
    const path = `faces[${faceIndex}]`
    const surface = brep.surfaces[face.surface]
    if (surface === undefined) fail('index.out-of-range', `${path}.surface`, `曲面索引 ${face.surface} 越界`)
    const loops: Record<string, unknown>[] = []
    for (let loopPosition = 0; loopPosition < face.loops.length; loopPosition += 1) {
      const loopIndex = face.loops[loopPosition]
      const loop = loopIndex === undefined ? undefined : brep.loops[loopIndex]
      if (loop === undefined) {
        fail('index.out-of-range', `${path}.loops[${loopPosition}]`, `环索引 ${String(loopIndex)} 越界`)
      }
      const path2 = `${path}.loops[${loopPosition}]`
      const trims: Record<string, unknown>[] = []
      for (let trimPosition = 0; trimPosition < loop.trims.length; trimPosition += 1) {
        const trimIndex = loop.trims[trimPosition]
        const trim = trimIndex === undefined ? undefined : brep.trims[trimIndex]
        if (trim === undefined) {
          fail('index.out-of-range', `${path2}.trims[${trimPosition}]`, `trim 索引 ${String(trimIndex)} 越界`)
        }
        const trimPath = `${path2}.trims[${trimPosition}]`
        if (trim.curve2d === undefined && trim.curve3d === undefined) {
          fail('trim.no-curve', trimPath, 'trim 至少需要 curve2d / curve3d 之一')
        }
        const object: Record<string, unknown> = {}
        if (trim.curve2d !== undefined) {
          const curve = brep.curves[trim.curve2d]
          if (curve === undefined) fail('index.out-of-range', `${trimPath}.curve2d`, '2D 曲线索引越界')
          object['curve2d'] = curveToThreeDm(curve, 2)
        }
        if (trim.curve3d !== undefined) {
          const curve = brep.curves[trim.curve3d]
          if (curve === undefined) fail('index.out-of-range', `${trimPath}.curve3d`, '3D 曲线索引越界')
          const value = curveToThreeDm(curve, 3)
          value['reversed'] = trim.reversed
          if (trim.edge !== undefined) {
            const edge = brep.edges[trim.edge]
            if (edge?.domain !== undefined) {
              value['domain'] = [Math.min(edge.domain[0], edge.domain[1]), Math.max(edge.domain[0], edge.domain[1])]
            }
          }
          object['edge3d'] = value
        }
        const start = trimStartPoint(brep, trimIndex as number)
        const end = trimEndPoint(brep, trimIndex as number)
        object['start'] = start === undefined ? null : [...start]
        object['end'] = end === undefined ? null : [...end]
        if (trim.tolerance > 0 && Number.isFinite(trim.tolerance)) object['tolerance'] = trim.tolerance
        trims.push(object)
      }
      loops.push({
        kind: loop.kind,
        trims,
      })
    }
    faces.push({
      surface: surfaceToThreeDm(surface),
      orientation: face.reversed ? 'reversed' : 'forward',
      loops,
    })
  }
  return faces
}

function topologyValue(brep: BioGeomBrep): Record<string, unknown> {
  // 3D 曲线表：只收录被 edge 引用的曲线（其余是 2D trim 曲线）。
  const curveMap = new Map<number, number>()
  const curveOrder: number[] = []
  for (let edgeIndex = 0; edgeIndex < brep.edges.length; edgeIndex += 1) {
    const edge = brep.edges[edgeIndex]
    if (edge === undefined) continue
    if (brep.curves[edge.curve] === undefined) {
      fail('index.out-of-range', `edges[${edgeIndex}].curve`, `曲线索引 ${edge.curve} 越界`)
    }
    if (!curveMap.has(edge.curve)) {
      curveMap.set(edge.curve, curveOrder.length)
      curveOrder.push(edge.curve)
    }
  }
  for (let trimIndex = 0; trimIndex < brep.trims.length; trimIndex += 1) {
    const curve3d = brep.trims[trimIndex]?.curve3d
    if (curve3d === undefined) continue
    if (brep.curves[curve3d] === undefined) {
      fail('index.out-of-range', `trims[${trimIndex}].curve3d`, `3D 曲线索引 ${curve3d} 越界`)
    }
    if (!curveMap.has(curve3d)) {
      fail(
        'trim.curve3d-not-edge-curve',
        `trims[${trimIndex}].curve3d`,
        `curve3d 索引 ${curve3d} 不属于任何 edge；topologyComplete 回写要求 3D 曲线都挂在 edge 上`,
      )
    }
  }

  const surfaces = brep.surfaces.map(surfaceToThreeDm)
  const curves = curveOrder.map((index) => {
    const curve = brep.curves[index]
    if (curve === undefined) fail('index.out-of-range', `curves[${index}]`, `曲线索引 ${index} 越界`)
    return curveToThreeDm(curve, 3)
  })
  const vertices = brep.vertices.map((vertex) => ({
    point: [...vertex.point],
    tolerance: vertex.tolerance,
  }))
  const edges = brep.edges.map((edge, index) => {
    const path = `topology.edges[${index}]`
    const mapped = curveMap.get(edge.curve)
    if (mapped === undefined) fail('index.out-of-range', `${path}.curve`, `曲线索引 ${edge.curve} 不属于任何 edge`)
    const curve = brep.curves[edge.curve]
    const domain = edge.domain ?? (curve === undefined ? undefined : curveDomain(curve))
    if (domain === undefined) fail('edge.domain-missing', `${path}.domain`, 'edge 没有 domain，且曲线没有可确定的参数域')
    return {
      curve: mapped,
      ...(edge.vertexStart === undefined ? {} : { vertexStart: edge.vertexStart }),
      ...(edge.vertexEnd === undefined ? {} : { vertexEnd: edge.vertexEnd }),
      tolerance: edge.tolerance,
      domain: [domain[0], domain[1]],
    }
  })
  const trims = brep.trims.map((trim, index) => {
    const path = `topology.trims[${index}]`
    const object: Record<string, unknown> = {}
    object['curve2d'] =
      trim.curve2d === undefined
        ? null
        : curveToThreeDm(requireCurve(brep, trim.curve2d, `${path}.curve2d`), 2)
    object['curve3d'] =
      trim.curve3d === undefined ? null : curveMap.get(trim.curve3d)
    if (trim.curve3d !== undefined && object['curve3d'] === undefined) {
      fail('index.out-of-range', `${path}.curve3d`, `3D 曲线索引 ${trim.curve3d} 不属于任何 edge`)
    }
    const edgeReversed =
      trim.edge !== undefined && brep.edges[trim.edge]?.domain !== undefined
        ? (brep.edges[trim.edge]?.domain?.[0] ?? 0) > (brep.edges[trim.edge]?.domain?.[1] ?? 0)
        : false
    if (trim.edge !== undefined) object['edge'] = trim.edge
    object['reversed'] = trim.reversed !== edgeReversed
    object['tolerance'] = trim.tolerance
    return object
  })
  const loops = brep.loops.map((loop) => ({ kind: loop.kind, trims: [...loop.trims] }))
  const faces = brep.faces.map((face) => ({
    surface: face.surface,
    loops: [...face.loops],
    orientation: face.reversed ? 'reversed' : 'forward',
  }))
  const shells = brep.shells.map((shell) => ({ faces: [...shell.faces], closed: shell.closed }))
  const flags: Record<string, unknown> = { closed: brep.flags.closed, solid: brep.flags.solid }
  if (brep.flags.periodicU !== undefined) flags['periodicU'] = brep.flags.periodicU
  if (brep.flags.periodicV !== undefined) flags['periodicV'] = brep.flags.periodicV
  return {
    surfaces,
    curves,
    vertices,
    edges,
    trims,
    loops,
    faces,
    shells,
    flags,
  }
}

function requireCurve(brep: BioGeomBrep, index: number, path: string): BioGeomCurve {
  const curve = brep.curves[index]
  if (curve === undefined) fail('index.out-of-range', path, `曲线索引 ${index} 越界`)
  return curve
}

function curveDomain(curve: BioGeomCurve): readonly [number, number] | undefined {
  switch (curve.kind) {
    case 'line':
    case 'polyline':
      return [0, 1]
    case 'arc':
    case 'ellipse':
      return [curve.startAngle, curve.endAngle]
    case 'nurbs': {
      const start = curve.knots[curve.degree]
      const end = curve.knots[curve.controlPoints.length]
      if (start === undefined || end === undefined) return undefined
      return [start, end]
    }
  }
}

function surfaceToThreeDm(surface: BioGeomSurface): Record<string, unknown> {
  switch (surface.kind) {
    case 'plane':
      return {
        kind: 'plane',
        origin: [...surface.origin],
        normal: [...surface.normal],
        xAxis: [...surface.xAxis],
      }
    case 'nurbs': {
      const { knots, multiplicities } = collapseKnots(surface.knotsU)
      const v = collapseKnots(surface.knotsV)
      return {
        kind: 'bspline',
        degreeU: surface.degreeU,
        degreeV: surface.degreeV,
        poles: surface.controlPoints.map((row, rowIndex) =>
          row.map((point, column) =>
            homogeneousPoint(point, surface, surface.weights?.[rowIndex]?.[column]),
          ),
        ),
        ...(surface.rational ? { weights: surface.weights } : {}),
        knotsU: knots,
        multiplicitiesU: multiplicities,
        knotsV: v.knots,
        multiplicitiesV: v.multiplicities,
      }
    }
    case 'revolution':
      return {
        kind: 'revolution',
        curve: curveToThreeDm(surface.curve, 3),
        axis: { origin: [...surface.axisOrigin], direction: [...surface.axisDirection] },
      }
    case 'extrusion':
      return {
        kind: 'extrusion',
        profile: curveToThreeDm(surface.profile, 3),
        vector: [...surface.vector],
      }
    default:
      return fail('surface.kind', 'surface', `不支持的曲面 kind：${surface.kind}`)
  }
}

/**
 * 欧氏控制点 → 3dm 齐次极点（乘以权）。权重顺序与极点网格同形；
 * 这里只用于 `bspline` 曲面，权重数组由调用方传整行。
 */
function homogeneousPoint(point: Vec3, surface: BioGeomNurbsSurface, weight: unknown): number[] {
  if (!surface.rational) return [point[0], point[1], point[2]]
  const w = typeof weight === 'number' && Number.isFinite(weight) ? weight : 1
  return [point[0] * w, point[1] * w, point[2] * w]
}

/**
 * 曲线 → sidecar 行。
 *
 * R3：类型化曲线写成 `kind:"line"|"polyline"|"arc"|"ellipse"` + `typedCurve`
 * 参数（参数不转 NURBS，避免在 TS 里重写一遍二次曲线数学）；`nurbs` 仍写成
 * `kind:"bspline"`。两条通道都吃：C++ `--write-brep-json` 按类型参数精确重建
 * 曲线，geom-rs `three_dm` 也按 typed 建 `Curve`。
 */
function curveToThreeDm(curve: BioGeomCurve, dimension: 2 | 3): Record<string, unknown> {
  const point = (value: Vec3): number[] =>
    dimension === 2 ? [value[0], value[1]] : [value[0], value[1], value[2]]
  switch (curve.kind) {
    case 'line':
      return {
        kind: 'line',
        reversed: curve.reversed === true,
        typedCurve: { start: point(curve.start), end: point(curve.end) },
      }
    case 'polyline':
      return {
        kind: 'polyline',
        reversed: curve.reversed === true,
        typedCurve: { points: curve.points.map(point), closed: curve.closed },
      }
    case 'arc':
      return {
        kind: 'arc',
        reversed: curve.reversed === true,
        typedCurve: {
          center: point(curve.center),
          ...(dimension === 2 ? {} : { normal: point(curve.normal) }),
          xAxis: point(curve.xAxis),
          radius: curve.radius,
          startAngle: curve.startAngle,
          endAngle: curve.endAngle,
        },
      }
    case 'ellipse':
      return {
        kind: 'ellipse',
        reversed: curve.reversed === true,
        typedCurve: {
          center: point(curve.center),
          ...(dimension === 2 ? {} : { normal: point(curve.normal) }),
          xAxis: point(curve.xAxis),
          majorRadius: curve.majorRadius,
          minorRadius: curve.minorRadius,
          startAngle: curve.startAngle,
          endAngle: curve.endAngle,
        },
      }
    case 'nurbs':
      break
  }
  const { knots, multiplicities } = collapseKnots(curve.knots)
  const poles = curve.controlPoints.map((point, index) => {
    if (!curve.rational) {
      return dimension === 2 ? [point[0], point[1]] : [point[0], point[1], point[2]]
    }
    const weight = curve.weights?.[index]
    const w = typeof weight === 'number' && Number.isFinite(weight) ? weight : 1
    return dimension === 2
      ? [point[0] * w, point[1] * w]
      : [point[0] * w, point[1] * w, point[2] * w]
  })
  return {
    kind: 'bspline',
    degree: curve.degree,
    poles,
    ...(curve.rational ? { weights: curve.weights } : {}),
    knots,
    multiplicities,
    domain: curveDomain(curve),
    reversed: curve.reversed === true,
  }
}

function trimStartPoint(brep: BioGeomBrep, trimIndex: number): Vec3 | undefined {
  const trim = brep.trims[trimIndex]
  if (trim === undefined) return undefined
  if (trim.start !== undefined) return trim.start
  const edgePoint = edgeVertexPoint(brep, trim, true)
  if (edgePoint !== undefined) return edgePoint
  return trim.curve3d === undefined ? undefined : directedCurvePoint(brep.curves[trim.curve3d], true)
}

function trimEndPoint(brep: BioGeomBrep, trimIndex: number): Vec3 | undefined {
  const trim = brep.trims[trimIndex]
  if (trim === undefined) return undefined
  if (trim.end !== undefined) return trim.end
  const edgePoint = edgeVertexPoint(brep, trim, false)
  if (edgePoint !== undefined) return edgePoint
  return trim.curve3d === undefined ? undefined : directedCurvePoint(brep.curves[trim.curve3d], false)
}

function edgeVertexPoint(brep: BioGeomBrep, trim: BioGeomTrim, start: boolean): Vec3 | undefined {
  if (trim.edge === undefined) return undefined
  const edge = brep.edges[trim.edge]
  if (edge === undefined) return undefined
  const edgeReversed = edge.domain !== undefined && edge.domain[0] > edge.domain[1]
  const trimReversedToEdge = trim.reversed !== edgeReversed
  const index = start === !trimReversedToEdge ? edge.vertexStart : edge.vertexEnd
  return index === undefined ? undefined : brep.vertices[index]?.point
}

function ellipseCurvePoint(curve: BioGeomEllipseCurve, angle: number): Vec3 {
  const yAxisCross = [
    curve.normal[1] * curve.xAxis[2] - curve.normal[2] * curve.xAxis[1],
    curve.normal[2] * curve.xAxis[0] - curve.normal[0] * curve.xAxis[2],
    curve.normal[0] * curve.xAxis[1] - curve.normal[1] * curve.xAxis[0],
  ] as const
  return [
    curve.center[0] +
      curve.xAxis[0] * curve.majorRadius * Math.cos(angle) +
      yAxisCross[0] * curve.minorRadius * Math.sin(angle),
    curve.center[1] +
      curve.xAxis[1] * curve.majorRadius * Math.cos(angle) +
      yAxisCross[1] * curve.minorRadius * Math.sin(angle),
    curve.center[2] +
      curve.xAxis[2] * curve.majorRadius * Math.cos(angle) +
      yAxisCross[2] * curve.minorRadius * Math.sin(angle),
  ]
}

function directedCurvePoint(curve: BioGeomCurve | undefined, start: boolean): Vec3 | undefined {
  if (curve === undefined) return undefined
  const forward = start !== (curve.reversed === true)
  switch (curve.kind) {
    case 'line':
      return forward ? curve.start : curve.end
    case 'polyline':
      if (curve.points.length === 0) return undefined
      return forward ? curve.points[0] : curve.points[curve.points.length - 1]
    case 'arc':
      return undefined
    case 'ellipse':
      // 参数角端点可解析求值：P(θ) = C + major·cosθ·X + minor·sinθ·Y。
      return ellipseCurvePoint(curve, forward ? curve.startAngle : curve.endAngle)
    case 'nurbs': {
      const degree = curve.degree
      if (curve.controlPoints.length < degree + 1) return undefined
      if (!isClampedCurve(curve)) return undefined
      return forward ? curve.controlPoints[0] : curve.controlPoints[curve.controlPoints.length - 1]
    }
  }
}

function isClampedCurve(curve: BioGeomNurbsCurve): boolean {
  const degree = curve.degree
  const count = curve.controlPoints.length
  if (curve.knots.length !== count + degree + 1) return false
  const first = curve.knots[0]
  for (let index = 0; index <= degree; index += 1) {
    if (curve.knots[index] !== first) return false
  }
  const last = curve.knots[curve.knots.length - 1]
  for (let index = curve.knots.length - degree - 1; index < curve.knots.length; index += 1) {
    if (curve.knots[index] !== last) return false
  }
  return true
}
