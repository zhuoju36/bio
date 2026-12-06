/**
 * 中性 B-Rep 校验：只收集问题、**不抛异常**（畸形输入也要能报出“哪里坏了”）。
 *
 * 规则与 geom-core `Brep::validate()` 对齐：索引范围、NURBS 结点/权重、
 * 容差、环闭合、outer 唯一性、shell 覆盖与 flags 一致性。不做几何求值，
 * 因此不校验 trim 是否真落在曲面上、自交等需要求值的性质。
 *
 * 错误码沿用 geom-core 的 `area.rule` 文案（如 `index.out-of-range`），
 * 这样同一份 JSON 在 Rust 与 TS 两侧报同一类问题。
 */

import type {
  BioGeomBrep,
  BioGeomBrepFlags,
  BioGeomCurve,
  BioGeomEdge,
  BioGeomFace,
  BioGeomLoop,
  BioGeomNurbsCurve,
  BioGeomShell,
  BioGeomTrim,
  BioGeomVertex,
  Vec3,
} from './types.ts'

/** 一条校验问题。`path` 是 JSON 路径（如 `faces[2].loops[0].trims[3]`）。 */
export interface BioGeomIssue {
  readonly code: string
  readonly message: string
  readonly path: string
  readonly severity: 'error'
}

export function hasBioGeomErrors(issues: readonly BioGeomIssue[]): boolean {
  return issues.some((issue) => issue.severity === 'error')
}

/** 容差缺省值（米）：与 geom-core `DEFAULT_MODEL_TOLERANCE` 一致。 */
export const DEFAULT_BREP_TOLERANCE = 1e-6

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function positiveFinite(value: unknown): value is number {
  return finite(value) && value > 0
}

function readVec3(value: unknown): Vec3 | undefined {
  if (!Array.isArray(value) || value.length < 3) return undefined
  const x = value[0]
  const y = value[1]
  const z = value[2]
  if (!finite(x) || !finite(y) || !finite(z)) return undefined
  return [x, y, z]
}

function isZeroVec(value: Vec3): boolean {
  return value[0] === 0 && value[1] === 0 && value[2] === 0
}

function isIndex(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0
}

function push(
  issues: BioGeomIssue[],
  code: string,
  path: string,
  message: string,
): void {
  issues.push({ code, path, message, severity: 'error' })
}

/**
 * 校验任意输入并返回问题清单；**绝不抛异常**。
 *
 * 校验的是“中性 Brep”本身（`brep` 字段的值），不含文档 format/version；
 * 文档包装用 {@link validateBrepDocument}。
 */
export function validateBrep(value: unknown): BioGeomIssue[] {
  try {
    return validateBrepUnsafe(value)
  } catch (error) {
    return [
      {
        code: 'brep.unreadable',
        path: 'brep',
        message: `B-Rep 校验遇到无法读取的输入：${
          error instanceof Error ? error.message : String(error)
        }`,
        severity: 'error',
      },
    ]
  }
}

/** 文档包装校验（format/version + brep）。 */
export function validateBrepDocument(value: unknown): BioGeomIssue[] {
  const issues: BioGeomIssue[] = []
  if (!isRecord(value)) {
    push(issues, 'value.type', 'document', '期望 JSON 对象（bio-geom 文档）')
    return issues
  }
  if (value['format'] !== 'bio-geom') {
    push(
      issues,
      'document.format',
      'format',
      `期望 "bio-geom"，实际为 ${JSON.stringify(value['format'])}`,
    )
  }
  if (value['version'] !== 1) {
    push(
      issues,
      'document.version',
      'version',
      `只支持版本 1，实际为 ${JSON.stringify(value['version'])}`,
    )
  }
  if (value['brep'] === undefined) {
    push(issues, 'document.brep', 'brep', '缺少 brep 字段')
    return issues
  }
  issues.push(...validateBrep(value['brep']))
  return issues
}

function validateBrepUnsafe(value: unknown): BioGeomIssue[] {
  const issues: BioGeomIssue[] = []
  if (!isRecord(value)) {
    push(issues, 'value.type', 'brep', '期望 JSON 对象')
    return issues
  }
  const surfaces = readArray(value['surfaces'], 'brep.surfaces', issues)
  const curves = readArray(value['curves'], 'brep.curves', issues)
  const trims = readArray(value['trims'], 'brep.trims', issues)
  const loops = readArray(value['loops'], 'brep.loops', issues)
  const faces = readArray(value['faces'], 'brep.faces', issues)
  const edges = readArray(value['edges'], 'brep.edges', issues)
  const vertices = readArray(value['vertices'], 'brep.vertices', issues)
  const shells = readArray(value['shells'], 'brep.shells', issues)

  const tolerance = readTolerance(value['tolerance'], 'brep.tolerance', DEFAULT_BREP_TOLERANCE, issues)
  const flags = readFlags(value['flags'], issues)

  const surfaceCount = surfaces.length
  const curveCount = curves.length
  const trimCount = trims.length
  const loopCount = loops.length
  const faceCount = faces.length
  const edgeCount = edges.length
  const vertexCount = vertices.length
  const shellCount = shells.length

  for (let index = 0; index < surfaceCount; index += 1) {
    readSurface(surfaces[index], `surfaces[${index}]`, issues)
  }
  for (let index = 0; index < curveCount; index += 1) {
    readCurve(curves[index], `curves[${index}]`, 3, issues)
  }
  for (let index = 0; index < vertexCount; index += 1) {
    readVertex(vertices[index], `vertices[${index}]`, issues)
  }
  for (let index = 0; index < edgeCount; index += 1) {
    readEdge(edges[index], `edges[${index}]`, curveCount, vertexCount, curves, issues)
  }
  for (let index = 0; index < trimCount; index += 1) {
    readTrim(trims[index], `trims[${index}]`, curveCount, edgeCount, edges, issues)
  }
  for (let index = 0; index < loopCount; index += 1) {
    readLoop(loops[index], `loops[${index}]`, trimCount, issues)
  }
  for (let index = 0; index < faceCount; index += 1) {
    readFace(faces[index], `faces[${index}]`, surfaceCount, loopCount, loops, issues)
  }
  for (let index = 0; index < shellCount; index += 1) {
    readShell(shells[index], `shells[${index}]`, faceCount, issues)
  }

  validateShells(shells as unknown as readonly BioGeomShell[], faceCount, flags, issues)
  validateLoopsClosed(
    faces as unknown as readonly BioGeomFace[],
    loops as unknown as readonly BioGeomLoop[],
    trims as unknown as readonly BioGeomTrim[],
    edges as unknown as readonly BioGeomEdge[],
    vertices as unknown as readonly BioGeomVertex[],
    curves as unknown as readonly BioGeomCurve[],
    tolerance,
    issues,
  )
  return issues
}

function readArray(value: unknown, path: string, issues: BioGeomIssue[]): readonly unknown[] {
  if (!Array.isArray(value)) {
    push(issues, 'value.type', path, '期望数组')
    return []
  }
  return value
}

function readTolerance(
  value: unknown,
  path: string,
  fallback: number,
  issues: BioGeomIssue[],
): number {
  if (value === undefined) return fallback
  if (!positiveFinite(value)) {
    push(issues, 'tolerance.non-positive', path, `容差必须是有限正数，实际为 ${JSON.stringify(value)}`)
    return fallback
  }
  return value
}

function readBool(
  value: unknown,
  path: string,
  fallback: boolean,
  issues: BioGeomIssue[],
): boolean {
  if (value === undefined) return fallback
  if (typeof value !== 'boolean') {
    push(issues, 'value.type', path, '期望布尔值')
    return fallback
  }
  return value
}

function readFlags(value: unknown, issues: BioGeomIssue[]): BioGeomBrepFlags {
  if (!isRecord(value)) {
    // flags 在 Rust 里 `#[serde(default)]`：整个缺省是合法输入。
    if (value === undefined) {
      return { solid: false, closed: false, topologyComplete: true }
    }
    push(issues, 'value.type', 'flags', '期望对象')
    return { solid: false, closed: false, topologyComplete: true }
  }
  const solid = readBool(value['solid'], 'flags.solid', false, issues)
  const closed = readBool(value['closed'], 'flags.closed', false, issues)
  const topologyComplete = readBool(value['topologyComplete'], 'flags.topologyComplete', true, issues)
  const periodicU =
    value['periodicU'] === undefined ? undefined : readBool(value['periodicU'], 'flags.periodicU', false, issues)
  const periodicV =
    value['periodicV'] === undefined ? undefined : readBool(value['periodicV'], 'flags.periodicV', false, issues)
  return {
    solid,
    closed,
    topologyComplete,
    ...(periodicU === undefined ? {} : { periodicU }),
    ...(periodicV === undefined ? {} : { periodicV }),
  }
}

/* ─────────────────────────── 曲线/曲面 ─────────────────────────── */

function readCurve(value: unknown, path: string, dimension: 2 | 3, issues: BioGeomIssue[]): void {
  if (!isRecord(value)) {
    push(issues, 'value.type', path, '期望对象（曲线）')
    return
  }
  const kind = value['kind']
  switch (kind) {
    case 'line': {
      const start = readPoint(value['start'], `${path}.start`, issues)
      const end = readPoint(value['end'], `${path}.end`, issues)
      if (start !== undefined && end !== undefined) {
        const gap = Math.hypot(start[0] - end[0], start[1] - end[1], start[2] - end[2])
        if (!(gap > 0)) {
          push(issues, 'curve.degenerate', path, '直线起点与终点重合')
        }
      }
      readBool(value['reversed'], `${path}.reversed`, false, issues)
      return
    }
    case 'arc': {
      readPoint(value['center'], `${path}.center`, issues)
      const radius = value['radius']
      if (!positiveFinite(radius)) {
        push(issues, 'radius.non-positive', `${path}.radius`, '圆弧半径必须是有限正数')
      }
      readNonZeroVec(value['normal'], `${path}.normal`, issues)
      readNonZeroVec(value['xAxis'], `${path}.xAxis`, issues)
      readFiniteNumber(value['startAngle'], `${path}.startAngle`, issues)
      readFiniteNumber(value['endAngle'], `${path}.endAngle`, issues)
      readBool(value['reversed'], `${path}.reversed`, false, issues)
      return
    }
    case 'ellipse': {
      readPoint(value['center'], `${path}.center`, issues)
      readNonZeroVec(value['normal'], `${path}.normal`, issues)
      readNonZeroVec(value['xAxis'], `${path}.xAxis`, issues)
      const major = value['majorRadius']
      const minor = value['minorRadius']
      if (!positiveFinite(major)) {
        push(issues, 'radius.non-positive', `${path}.majorRadius`, '椭圆长半轴必须是有限正数')
      }
      if (!positiveFinite(minor)) {
        push(issues, 'radius.non-positive', `${path}.minorRadius`, '椭圆短半轴必须是有限正数')
      }
      if (positiveFinite(major) && positiveFinite(minor) && minor > major) {
        push(
          issues,
          'curve.ellipse-axes',
          `${path}.minorRadius`,
          `椭圆必须满足 majorRadius >= minorRadius > 0（当前 ${major} < ${minor}）`,
        )
      }
      const startAngle = readFiniteNumber(value['startAngle'], `${path}.startAngle`, issues)
      const endAngle = readFiniteNumber(value['endAngle'], `${path}.endAngle`, issues)
      if (startAngle !== undefined && endAngle !== undefined && !(endAngle > startAngle)) {
        push(
          issues,
          'curve.angle-order',
          `${path}.endAngle`,
          `椭圆弧必须满足 endAngle > startAngle（当前 ${startAngle} → ${endAngle}）`,
        )
      }
      readBool(value['reversed'], `${path}.reversed`, false, issues)
      return
    }
    case 'polyline': {
      const points = readPointArray(value['points'], `${path}.points`, issues)
      if (points !== undefined && points.length < 2) {
        push(issues, 'curve.control-points', `${path}.points`, `折线至少需要 2 点，实际 ${points.length}`)
      }
      readBool(value['closed'], `${path}.closed`, false, issues)
      readBool(value['reversed'], `${path}.reversed`, false, issues)
      return
    }
    case 'nurbs': {
      readNurbsCurve(value, path, dimension, issues)
      return
    }
    default:
      push(issues, 'curve.kind', path, `未知曲线 kind：${JSON.stringify(kind)}`)
  }
}

function readNurbsCurve(
  value: Record<string, unknown>,
  path: string,
  dimension: 2 | 3,
  issues: BioGeomIssue[],
): void {
  const degree = value['degree']
  if (!isIndex(degree) || degree < 1) {
    push(issues, 'nurbs.degree', `${path}.degree`, '曲线次数必须是 >= 1 的整数')
    return
  }
  const controlPointsValue = value['controlPoints']
  const controlCount = Array.isArray(controlPointsValue) ? controlPointsValue.length : 0
  if (!Array.isArray(controlPointsValue) || controlCount === 0) {
    push(issues, 'nurbs.control-points', `${path}.controlPoints`, 'NURBS 控制点不能为空')
    return
  }
  if (controlCount < degree + 1) {
    push(
      issues,
      'nurbs.degree',
      `${path}.controlPoints`,
      `控制点数 ${controlCount} 少于 degree+1 = ${degree + 1}`,
    )
    return
  }
  for (let index = 0; index < controlCount; index += 1) {
    readPoint(controlPointsValue[index], `${path}.controlPoints[${index}]`, issues)
  }
  const knots = value['knots']
  if (!Array.isArray(knots) || knots.length !== controlCount + degree + 1) {
    push(
      issues,
      'nurbs.knot-count',
      `${path}.knots`,
      `结点向量长度必须 = 控制点数 ${controlCount} + degree ${degree} + 1 = ${
        controlCount + degree + 1
      }，实际 ${Array.isArray(knots) ? knots.length : '非数组'}`,
    )
  } else {
    let previous = -Infinity
    for (let index = 0; index < knots.length; index += 1) {
      const knot = knots[index]
      if (!finite(knot)) {
        push(issues, 'value.non-finite', `${path}.knots[${index}]`, '结点必须是有限数')
        continue
      }
      if (knot < previous) {
        push(issues, 'nurbs.knot-order', `${path}.knots[${index}]`, '结点向量必须单调不减')
        break
      }
      previous = knot
    }
  }
  const rational = readBool(value['rational'], `${path}.rational`, false, issues)
  readBool(value['closed'], `${path}.closed`, false, issues)
  readBool(value['periodic'], `${path}.periodic`, false, issues)
  readBool(value['reversed'], `${path}.reversed`, false, issues)
  const weights = value['weights']
  if (rational) {
    if (!Array.isArray(weights) || weights.length !== controlCount) {
      push(
        issues,
        'nurbs.weights',
        `${path}.weights`,
        `有理曲线权重必须是长度 ${controlCount} 的数组`,
      )
    } else {
      for (let index = 0; index < weights.length; index += 1) {
        if (!positiveFinite(weights[index])) {
          push(issues, 'nurbs.weights', `${path}.weights[${index}]`, '权重必须是有限正数')
        }
      }
    }
  } else if (weights !== undefined && (!Array.isArray(weights) || weights.length > 0)) {
    push(issues, 'nurbs.weights-unexpected', `${path}.weights`, '非有理曲线不得带权重')
  }
  // 2D trim 曲线的控制点仍应是 3 分量（z=0）。
  void dimension
}

function readSurface(value: unknown, path: string, issues: BioGeomIssue[]): void {
  if (!isRecord(value)) {
    push(issues, 'value.type', path, '期望对象（曲面）')
    return
  }
  const kind = value['kind']
  switch (kind) {
    case 'plane':
      readPoint(value['origin'], `${path}.origin`, issues)
      readNonZeroVec(value['normal'], `${path}.normal`, issues)
      readNonZeroVec(value['xAxis'], `${path}.xAxis`, issues)
      return
    case 'cylinder':
      readPoint(value['origin'], `${path}.origin`, issues)
      readNonZeroVec(value['axis'], `${path}.axis`, issues)
      readNonZeroVec(value['xAxis'], `${path}.xAxis`, issues)
      if (!positiveFinite(value['radius'])) {
        push(issues, 'radius.non-positive', `${path}.radius`, '圆柱半径必须是有限正数')
      }
      return
    case 'cone': {
      readPoint(value['apex'], `${path}.apex`, issues)
      readNonZeroVec(value['axis'], `${path}.axis`, issues)
      readNonZeroVec(value['xAxis'], `${path}.xAxis`, issues)
      const halfAngle = value['halfAngle']
      if (!finite(halfAngle) || !(halfAngle > 0) || !(halfAngle < Math.PI / 2)) {
        push(issues, 'angle.out-of-range', `${path}.halfAngle`, '圆锥半顶角必须在 (0, π/2)')
      }
      return
    }
    case 'sphere':
      readPoint(value['center'], `${path}.center`, issues)
      if (!positiveFinite(value['radius'])) {
        push(issues, 'radius.non-positive', `${path}.radius`, '球半径必须是有限正数')
      }
      return
    case 'torus':
      readPoint(value['center'], `${path}.center`, issues)
      readNonZeroVec(value['axis'], `${path}.axis`, issues)
      readNonZeroVec(value['xAxis'], `${path}.xAxis`, issues)
      if (!positiveFinite(value['majorRadius'])) {
        push(issues, 'radius.non-positive', `${path}.majorRadius`, '圆环主半径必须是有限正数')
      }
      if (!positiveFinite(value['minorRadius'])) {
        push(issues, 'radius.non-positive', `${path}.minorRadius`, '圆环管半径必须是有限正数')
      }
      return
    case 'nurbs':
      readNurbsSurface(value, path, issues)
      return
    case 'revolution':
      readCurve(value['curve'], `${path}.curve`, 3, issues)
      readPoint(value['axisOrigin'], `${path}.axisOrigin`, issues)
      readNonZeroVec(value['axisDirection'], `${path}.axisDirection`, issues)
      return
    case 'extrusion':
      readCurve(value['profile'], `${path}.profile`, 3, issues)
      readNonZeroVec(value['vector'], `${path}.vector`, issues)
      return
    default:
      push(issues, 'surface.kind', path, `未知曲面 kind：${JSON.stringify(kind)}`)
  }
}

function readNurbsSurface(
  value: Record<string, unknown>,
  path: string,
  issues: BioGeomIssue[],
): void {
  const degreeU = value['degreeU']
  const degreeV = value['degreeV']
  if (!isIndex(degreeU) || degreeU < 1) {
    push(issues, 'nurbs.degree', `${path}.degreeU`, 'u 向次数必须是 >= 1 的整数')
    return
  }
  if (!isIndex(degreeV) || degreeV < 1) {
    push(issues, 'nurbs.degree', `${path}.degreeV`, 'v 向次数必须是 >= 1 的整数')
    return
  }
  const rowsValue = value['controlPoints']
  const rowArray: readonly unknown[] = Array.isArray(rowsValue) ? rowsValue : []
  const rows = rowArray.length
  const firstRow = Array.isArray(rowArray[0]) ? rowArray[0] : undefined
  const columns = firstRow === undefined ? 0 : firstRow.length
  if (rows === 0 || columns === 0) {
    push(issues, 'nurbs.control-points', `${path}.controlPoints`, 'NURBS 曲面控制点网格不能为空')
    return
  }
  if (rows < degreeU + 1 || columns < degreeV + 1) {
    push(issues, 'nurbs.degree', `${path}.controlPoints`, '控制点网格必须至少 (degreeU+1) × (degreeV+1)')
    return
  }
  for (let row = 0; row < rows; row += 1) {
    const rowValue = rowArray[row]
    if (!Array.isArray(rowValue) || rowValue.length !== columns) {
      push(issues, 'nurbs.control-points', `${path}.controlPoints[${row}]`, `控制点网格不是矩形（期望 ${columns} 列）`)
      continue
    }
    for (let column = 0; column < columns; column += 1) {
      readPoint(rowValue[column], `${path}.controlPoints[${row}][${column}]`, issues)
    }
  }
  for (const [direction, knotsValue, count, degree] of [
    ['U', value['knotsU'], rows, degreeU],
    ['V', value['knotsV'], columns, degreeV],
  ] as const) {
    const expected = count + degree + 1
    if (!Array.isArray(knotsValue) || knotsValue.length !== expected) {
      push(
        issues,
        'nurbs.knot-count',
        `${path}.knots${direction}`,
        `结点长度必须 = ${count} + ${degree} + 1 = ${expected}`,
      )
      continue
    }
    let previous = -Infinity
    for (let index = 0; index < knotsValue.length; index += 1) {
      const knot = knotsValue[index]
      if (!finite(knot)) {
        push(issues, 'value.non-finite', `${path}.knots${direction}[${index}]`, '结点必须是有限数')
        continue
      }
      if (knot < previous) {
        push(issues, 'nurbs.knot-order', `${path}.knots${direction}[${index}]`, '结点向量必须单调不减')
        break
      }
      previous = knot
    }
  }
  const rational = readBool(value['rational'], `${path}.rational`, false, issues)
  readBool(value['periodicU'], `${path}.periodicU`, false, issues)
  readBool(value['periodicV'], `${path}.periodicV`, false, issues)
  const weights = value['weights']
  if (rational) {
    if (!Array.isArray(weights) || weights.length !== rows) {
      push(issues, 'nurbs.weights', `${path}.weights`, `有理曲面权重必须是 ${rows} 行的二维数组`)
    } else {
      for (let row = 0; row < weights.length; row += 1) {
        const rowValue = weights[row]
        if (!Array.isArray(rowValue) || rowValue.length !== columns) {
          push(issues, 'nurbs.weights', `${path}.weights[${row}]`, `权重行必须与 ${columns} 列控制点同形`)
          continue
        }
        for (let column = 0; column < rowValue.length; column += 1) {
          if (!positiveFinite(rowValue[column])) {
            push(issues, 'nurbs.weights', `${path}.weights[${row}][${column}]`, '权重必须是有限正数')
          }
        }
      }
    }
  } else if (weights !== undefined && (!Array.isArray(weights) || weights.length > 0)) {
    push(issues, 'nurbs.weights-unexpected', `${path}.weights`, '非有理曲面不得带权重')
  }
}

/* ─────────────────────────── 拓扑表 ─────────────────────────── */

function readVertex(value: unknown, path: string, issues: BioGeomIssue[]): void {
  if (!isRecord(value)) {
    push(issues, 'value.type', path, '期望对象（顶点）')
    return
  }
  readPoint(value['point'], `${path}.point`, issues)
  readTolerance(value['tolerance'], `${path}.tolerance`, DEFAULT_BREP_TOLERANCE, issues)
}

function readEdge(
  value: unknown,
  path: string,
  curveCount: number,
  vertexCount: number,
  curves: readonly unknown[],
  issues: BioGeomIssue[],
): void {
  if (!isRecord(value)) {
    push(issues, 'value.type', path, '期望对象（边）')
    return
  }
  const curve = value['curve']
  if (!isIndex(curve) || curve >= curveCount) {
    push(issues, 'index.out-of-range', `${path}.curve`, `曲线索引 ${JSON.stringify(curve)} 越界（共 ${curveCount} 条）`)
  }
  for (const field of ['vertexStart', 'vertexEnd'] as const) {
    const index = value[field]
    if (index === undefined || index === null) continue
    if (!isIndex(index) || index >= vertexCount) {
      push(issues, 'index.out-of-range', `${path}.${field}`, `顶点索引 ${JSON.stringify(index)} 越界（共 ${vertexCount} 个）`)
    }
  }
  readTolerance(value['tolerance'], `${path}.tolerance`, DEFAULT_BREP_TOLERANCE, issues)
  const domain = value['domain']
  if (domain !== undefined) {
    if (!Array.isArray(domain) || domain.length !== 2 || !finite(domain[0]) || !finite(domain[1])) {
      push(issues, 'value.non-finite', `${path}.domain`, 'edge.domain 必须是两个有限数')
    } else if (domain[0] === domain[1]) {
      push(issues, 'edge.domain-degenerate', `${path}.domain`, 'edge.domain 长度不能为 0')
    } else if (isIndex(curve) && curve < curveCount && domain[0] !== undefined && domain[1] !== undefined) {
      const curveValue = curves[curve]
      if (isRecord(curveValue)) {
        const knotDomain = curveNaturalDomain(curveValue)
        if (knotDomain !== undefined) {
          const lo = Math.min(domain[0], domain[1])
          const hi = Math.max(domain[0], domain[1])
          const scale = Math.max(Math.abs(knotDomain[0]), Math.abs(knotDomain[1]), 1)
          // NURBS 域是结点值，用相对容差；typed 域是角度/归一化参数，端点反解会
          // 有 ~1e-6 的浮点噪声，给 1e-6 的绝对容差（1e-6 rad ≈ 6e-5°）。
          const epsilon =
            curveValue['kind'] === 'nurbs' ? 1e-9 * scale : Math.max(1e-9 * scale, 1e-6)
          if (lo < knotDomain[0] - epsilon || hi > knotDomain[1] + epsilon) {
            push(
              issues,
              'edge.domain-out-of-range',
              `${path}.domain`,
              `edge.domain [${lo}, ${hi}] 不在曲线参数域 [${knotDomain[0]}, ${knotDomain[1]}] 内`,
            )
          }
        }
      }
    }
  }
}

/**
 * 曲线自然参数域：typed 曲线按自身定义（线段/折线 [0,1]、弧/椭圆角度区间，
 * 与 geom-rs `Curve::natural_domain` 一致），NURBS 用结点域。
 */
function curveNaturalDomain(value: Record<string, unknown>): readonly [number, number] | undefined {
  switch (value['kind']) {
    case 'line':
    case 'polyline':
      return [0, 1]
    case 'arc':
    case 'ellipse': {
      const start = value['startAngle']
      const end = value['endAngle']
      if (!finite(start) || !finite(end) || !(end > start)) return undefined
      return [start, end]
    }
    case 'nurbs':
      return nurbsCurveDomain(value)
    default:
      return undefined
  }
}

function nurbsCurveDomain(value: Record<string, unknown>): readonly [number, number] | undefined {
  const degree = value['degree']
  const knots = value['knots']
  const controlPoints = value['controlPoints']
  if (!isIndex(degree) || !Array.isArray(knots) || !Array.isArray(controlPoints)) return undefined
  const start = knots[degree]
  const end = knots[controlPoints.length]
  if (!finite(start) || !finite(end)) return undefined
  return [start, end]
}

function readTrim(
  value: unknown,
  path: string,
  curveCount: number,
  edgeCount: number,
  edges: readonly unknown[],
  issues: BioGeomIssue[],
): void {
  if (!isRecord(value)) {
    push(issues, 'value.type', path, '期望对象（trim）')
    return
  }
  const curve2d = value['curve2d']
  const curve3d = value['curve3d']
  const edge = value['edge']
  const hasCurve2d = curve2d !== undefined && curve2d !== null
  const hasCurve3d = curve3d !== undefined && curve3d !== null
  const hasEdge = edge !== undefined && edge !== null
  if (!hasCurve2d && !hasCurve3d && !hasEdge) {
    push(issues, 'trim.no-curve', path, 'trim 至少需要 curve2d / curve3d / edge 之一')
    return
  }
  if (hasCurve2d && (!isIndex(curve2d) || curve2d >= curveCount)) {
    push(issues, 'index.out-of-range', `${path}.curve2d`, `2D 曲线索引越界（共 ${curveCount} 条）`)
  }
  if (hasCurve3d && (!isIndex(curve3d) || curve3d >= curveCount)) {
    push(issues, 'index.out-of-range', `${path}.curve3d`, `3D 曲线索引越界（共 ${curveCount} 条）`)
  }
  // `curve3d` 无 `edge` 只在完整 topology 行里非法（导入时由 three-dm 拒绝）；
  // 旧 faces-only Brep 的 3D 曲线本来就不挂 edge，校验器不能把它判坏。
  if (hasEdge) {
    if (!isIndex(edge) || edge >= edgeCount) {
      push(issues, 'index.out-of-range', `${path}.edge`, `edge 索引越界（共 ${edgeCount} 条）`)
    } else if (!hasCurve3d) {
      push(issues, 'trim.edge-curve-missing', `${path}.curve3d`, 'trim 引用了 edge 但没有 curve3d')
    } else if (isIndex(curve3d)) {
      const edgeValue = edges[edge]
      if (isRecord(edgeValue) && edgeValue['curve'] !== curve3d) {
        push(
          issues,
          'trim.edge-curve-mismatch',
          `${path}.curve3d`,
          `trim.curve3d=${curve3d} 与 edge[${edge}].curve=${String(edgeValue['curve'])} 不一致`,
        )
      }
    }
  }
  readBool(value['reversed'], `${path}.reversed`, false, issues)
  readTolerance(value['tolerance'], `${path}.tolerance`, DEFAULT_BREP_TOLERANCE, issues)
  if (value['start'] !== undefined) readPoint(value['start'], `${path}.start`, issues)
  if (value['end'] !== undefined) readPoint(value['end'], `${path}.end`, issues)
}

function readLoop(value: unknown, path: string, trimCount: number, issues: BioGeomIssue[]): void {
  if (!isRecord(value)) {
    push(issues, 'value.type', path, '期望对象（环）')
    return
  }
  const kind = value['kind']
  if (kind !== 'outer' && kind !== 'inner') {
    push(issues, 'loop.kind', `${path}.kind`, `环类型必须是 outer/inner，实际 ${JSON.stringify(kind)}`)
  }
  const trims = value['trims']
  if (!Array.isArray(trims) || trims.length === 0) {
    push(issues, 'loop.empty', `${path}.trims`, '环至少需要 1 条 trim')
    return
  }
  const seen = new Set<number>()
  for (let index = 0; index < trims.length; index += 1) {
    const trim = trims[index]
    if (!isIndex(trim) || trim >= trimCount) {
      push(issues, 'index.out-of-range', `${path}.trims[${index}]`, `trim 索引越界（共 ${trimCount} 条）`)
      continue
    }
    if (seen.has(trim)) {
      push(issues, 'loop.duplicate-trim', `${path}.trims[${index}]`, `同一环重复引用了 trim ${trim}`)
    }
    seen.add(trim)
  }
}

function readFace(
  value: unknown,
  path: string,
  surfaceCount: number,
  loopCount: number,
  loopsTable: readonly unknown[],
  issues: BioGeomIssue[],
): void {
  if (!isRecord(value)) {
    push(issues, 'value.type', path, '期望对象（面）')
    return
  }
  const surface = value['surface']
  if (!isIndex(surface) || surface >= surfaceCount) {
    push(issues, 'index.out-of-range', `${path}.surface`, `曲面索引 ${JSON.stringify(surface)} 越界（共 ${surfaceCount} 张）`)
  }
  const loops = value['loops']
  if (!Array.isArray(loops) || loops.length === 0) {
    push(issues, 'face.no-loops', `${path}.loops`, '面至少需要 1 个环')
    return
  }
  let outerCount = 0
  for (let index = 0; index < loops.length; index += 1) {
    const loopIndex = loops[index]
    if (!isIndex(loopIndex) || loopIndex >= loopCount) {
      push(issues, 'index.out-of-range', `${path}.loops[${index}]`, `环索引越界（共 ${loopCount} 个）`)
      continue
    }
    const loop = loopsTable[loopIndex]
    if (isRecord(loop) && loop['kind'] === 'outer') outerCount += 1
  }
  if (outerCount !== 1) {
    push(
      issues,
      'face.outer-loop-count',
      `${path}.loops`,
      `面必须恰好有 1 个 outer 环，实际为 ${outerCount}`,
    )
  }
  readBool(value['reversed'], `${path}.reversed`, false, issues)
}

function readShell(value: unknown, path: string, faceCount: number, issues: BioGeomIssue[]): void {
  if (!isRecord(value)) {
    push(issues, 'value.type', path, '期望对象（壳）')
    return
  }
  const faces = value['faces']
  if (!Array.isArray(faces) || faces.length === 0) {
    push(issues, 'shell.empty', `${path}.faces`, '壳至少需要 1 个面')
  } else {
    const seen = new Set<number>()
    for (let index = 0; index < faces.length; index += 1) {
      const faceIndex = faces[index]
      if (!isIndex(faceIndex) || faceIndex >= faceCount) {
        push(issues, 'index.out-of-range', `${path}.faces[${index}]`, `面索引越界（共 ${faceCount} 张）`)
        continue
      }
      if (seen.has(faceIndex)) {
        push(issues, 'shell.duplicate-face', `${path}.faces[${index}]`, `同一壳重复引用了面 ${faceIndex}`)
      }
      seen.add(faceIndex)
    }
  }
  readBool(value['closed'], `${path}.closed`, false, issues)
}

/** shell 覆盖与 flags 一致性。只在 shells 非空时生效（兼容旧 Brep）。 */
function validateShells(
  shells: readonly BioGeomShell[],
  faceCount: number,
  flags: BioGeomBrepFlags,
  issues: BioGeomIssue[],
): void {
  if (shells.length === 0) {
    if (flags.solid && !flags.closed) {
      push(issues, 'flags.solid-open', 'flags.solid', 'flags.solid=true 要求 flags.closed=true')
    }
    return
  }
  const owner = new Map<number, number>()
  for (let shellIndex = 0; shellIndex < shells.length; shellIndex += 1) {
    const shell = shells[shellIndex]
    if (!shell || !Array.isArray(shell.faces)) continue
    for (const faceIndex of shell.faces) {
      if (!isIndex(faceIndex) || faceIndex >= faceCount) continue
      const previous = owner.get(faceIndex)
      if (previous !== undefined && previous !== shellIndex) {
        push(
          issues,
          'shell.face-overlap',
          `shells[${shellIndex}].faces`,
          `面 ${faceIndex} 同时属于 shells[${previous}] 和 shells[${shellIndex}]`,
        )
      } else {
        owner.set(faceIndex, shellIndex)
      }
    }
  }
  const allClosed = shells.every((shell) => shell.closed === true)
  if (flags.closed !== allClosed) {
    push(
      issues,
      'flags.closed-mismatch',
      'flags.closed',
      `flags.closed=${flags.closed}，但 shells 的 closed 状态为 ${allClosed}`,
    )
  }
  if (flags.solid && !flags.closed) {
    push(issues, 'flags.solid-open', 'flags.solid', 'flags.solid=true 要求 flags.closed=true')
  }
  if (flags.topologyComplete) {
    for (let faceIndex = 0; faceIndex < faceCount; faceIndex += 1) {
      if (!owner.has(faceIndex)) {
        push(
          issues,
          'shell.face-uncovered',
          `faces[${faceIndex}]`,
          'topologyComplete 的 Brep 要求每个面恰好属于一个 shell',
        )
      }
    }
  }
}

/* ─────────────────────────── 环闭合 ─────────────────────────── */

function trimStart(
  trim: BioGeomTrim,
  edges: readonly BioGeomEdge[],
  vertices: readonly BioGeomVertex[],
  curves: readonly BioGeomCurve[],
): Vec3 | undefined {
  if (trim.start !== undefined) return trim.start
  const edgePoint = trimEdgeVertex(trim, true, edges, vertices)
  if (edgePoint !== undefined) return edgePoint
  const curve = trim.curve3d === undefined ? undefined : curves[trim.curve3d]
  return curve === undefined ? undefined : directedCurvePoint(curve, true)
}

function trimEnd(
  trim: BioGeomTrim,
  edges: readonly BioGeomEdge[],
  vertices: readonly BioGeomVertex[],
  curves: readonly BioGeomCurve[],
): Vec3 | undefined {
  if (trim.end !== undefined) return trim.end
  const edgePoint = trimEdgeVertex(trim, false, edges, vertices)
  if (edgePoint !== undefined) return edgePoint
  const curve = trim.curve3d === undefined ? undefined : curves[trim.curve3d]
  return curve === undefined ? undefined : directedCurvePoint(curve, false)
}

function trimEdgeVertex(
  trim: BioGeomTrim,
  start: boolean,
  edges: readonly BioGeomEdge[],
  vertices: readonly BioGeomVertex[],
): Vec3 | undefined {
  if (trim.edge === undefined) return undefined
  const edge = edges[trim.edge]
  if (edge === undefined) return undefined
  const domain = edge.domain
  const edgeReversed = domain !== undefined && domain[0] > domain[1]
  const trimReversedToEdge = trim.reversed !== edgeReversed
  const vertexIndex = start === !trimReversedToEdge ? edge.vertexStart : edge.vertexEnd
  return vertexIndex === undefined ? undefined : vertices[vertexIndex]?.point
}

function directedCurvePoint(curve: BioGeomCurve, start: boolean): Vec3 | undefined {
  const reversed = curve.reversed === true
  const forward = start !== reversed
  switch (curve.kind) {
    case 'line':
      return forward ? curve.start : curve.end
    case 'polyline':
      if (curve.points.length === 0) return undefined
      return forward ? curve.points[0] : curve.points[curve.points.length - 1]
    case 'arc':
      return undefined
    case 'nurbs': {
      if (!isClamped(curve)) return undefined
      return forward ? curve.controlPoints[0] : curve.controlPoints[curve.controlPoints.length - 1]
    }
  }
}

function isClamped(curve: BioGeomNurbsCurve): boolean {
  const degree = curve.degree
  const count = curve.controlPoints.length
  if (degree < 1 || count < degree + 1 || curve.knots.length !== count + degree + 1) return false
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

function validateLoopsClosed(
  faces: readonly BioGeomFace[],
  loops: readonly BioGeomLoop[],
  trims: readonly BioGeomTrim[],
  edges: readonly BioGeomEdge[],
  vertices: readonly BioGeomVertex[],
  curves: readonly BioGeomCurve[],
  tolerance: number,
  issues: BioGeomIssue[],
): void {
  for (let faceIndex = 0; faceIndex < faces.length; faceIndex += 1) {
    const face = faces[faceIndex]
    if (!face || !Array.isArray(face.loops)) continue
    for (let localLoopIndex = 0; localLoopIndex < face.loops.length; localLoopIndex += 1) {
      const loop = loops[face.loops[localLoopIndex] ?? -1]
      if (loop === undefined || !Array.isArray(loop.trims) || loop.trims.length === 0) continue
      for (let position = 0; position < loop.trims.length; position += 1) {
        const trim = trims[loop.trims[position] ?? -1]
        const nextTrim = trims[loop.trims[(position + 1) % loop.trims.length] ?? -1]
        if (trim === undefined || nextTrim === undefined) continue
        const end = trimEnd(trim, edges, vertices, curves)
        const start = trimStart(nextTrim, edges, vertices, curves)
        if (end === undefined || start === undefined) continue
        const limit = Math.max(tolerance, trim.tolerance, nextTrim.tolerance)
        const gap = Math.hypot(end[0] - start[0], end[1] - start[1], end[2] - start[2])
        if (Number.isFinite(gap) && gap > limit) {
          push(
            issues,
            'loop.not-closed',
            `faces[${faceIndex}].loops[${localLoopIndex}].trims[${position}]`,
            `trim 终点与下一条 trim 起点相距 ${gap}，超过容差 ${limit}`,
          )
        }
      }
    }
  }
}

/* ─────────────────────────── 小工具 ─────────────────────────── */

function readPoint(value: unknown, path: string, issues: BioGeomIssue[]): Vec3 | undefined {
  const point = readVec3(value)
  if (point === undefined) {
    push(issues, 'value.non-finite', path, '点必须是 3 个有限数字')
  }
  return point
}

function readPointArray(
  value: unknown,
  path: string,
  issues: BioGeomIssue[],
): readonly Vec3[] | undefined {
  if (!Array.isArray(value)) {
    push(issues, 'value.type', path, '期望点数组')
    return undefined
  }
  const points: Vec3[] = []
  for (let index = 0; index < value.length; index += 1) {
    const point = readVec3(value[index])
    if (point === undefined) {
      push(issues, 'value.non-finite', `${path}[${index}]`, '点必须是 3 个有限数字')
      return undefined
    }
    points.push(point)
  }
  return points
}

function readFiniteNumber(value: unknown, path: string, issues: BioGeomIssue[]): void {
  if (!finite(value)) push(issues, 'value.non-finite', path, '期望有限数字')
}

function readNonZeroVec(value: unknown, path: string, issues: BioGeomIssue[]): void {
  const vector = readVec3(value)
  if (vector === undefined) {
    push(issues, 'value.non-finite', path, '向量必须是 3 个有限数字')
    return
  }
  if (isZeroVec(vector)) push(issues, 'vector.zero-length', path, '向量不能为零')
}

/** 便于调用方判断“中性 Brep 是否可用”。 */
export function isBioGeomBrep(value: unknown): value is BioGeomBrep {
  return !hasBioGeomErrors(validateBrep(value))
}
