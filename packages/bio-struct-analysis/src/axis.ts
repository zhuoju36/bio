/**
 * 一等轴线对象的**校验与小工具**（ADR-0070 M0）。
 *
 * 轴线只是定位参照：不参与派生、求解与规范验算。但"打开文档时校验"仍然必须
 * 严格——一条 NaN / 非法 NURBS 的轴线会让视口与捕捉拿到不可用的几何，而
 * 静默丢弃又会让用户以为"文件里明明有这条线"。所以坏轴线按稳定错误码拒绝
 * **整份文档**，与 joints / members 走同一条校验路径（`validate-document.ts`）。
 *
 * 曲线几何**完全复用** `@building-in-one/bio-geo` 的 `GeoCurveShape`：本模块
 * 只写结构字段判据与 kind 白名单，求值/采样/长度直接调公开导出。不在结构侧
 * 另写一套曲线类型，也不改 bio-geo。
 *
 * 四个稳定错误码（ADR-0070 §2）：
 *  - `axis-id-invalid`：id 非正整数 / 重复 / 不满足水位线；`nextAxisId` 非法；
 *  - `axis-curve-unsupported`：`curve.kind` 不在白名单（或 curve 根本不是对象）；
 *  - `axis-curve-invalid`：字段非法、点数不足、NURBS 权重/节点不匹配等；
 *  - `axis-name-invalid`：`name` 存在但不是字符串。
 */

import type { GeoCurveShape } from '@building-in-one/bio-geo'
import { curveShapeLength, sampleCurveShape } from '@building-in-one/bio-geo'

import type { ProjectDocumentV8, StructAxis } from './document.ts'

/**
 * 轴线允许的曲线 kind（与三维建模逐项一致）。
 *
 * 白名单**显式写出**而不是"求值成功就算合法"：`sampleCurveShape` 对畸形数据
 * 可能安静地返回少量点，靠"能求值"判断会把坏曲线放进来（ADR-0070 §2）。
 */
export const AXIS_CURVE_KINDS = [
  'line',
  'polyline',
  'arc',
  'ellipse',
  'nurbs-curve',
  'polycurve',
] as const

export type AxisCurveKind = (typeof AXIS_CURVE_KINDS)[number]

/** 运行时白名单守卫。 */
export function isAxisCurveKind(value: unknown): value is AxisCurveKind {
  return (
    typeof value === 'string' &&
    (AXIS_CURVE_KINDS as readonly string[]).includes(value)
  )
}

/** 轴线校验的稳定错误码。 */
export type AxisIssueCode =
  | 'axis-id-invalid'
  | 'axis-curve-unsupported'
  | 'axis-curve-invalid'
  | 'axis-name-invalid'

/**
 * 一条轴线校验问题。
 *
 * 字段形状与 `DocumentIssue` 的 `code / message / subject` 对齐，方便
 * `validate-document.ts` 直接折成 error；store 的写入口也复用同一份判据，
 * 避免"打开说合法、编辑又说坏"的两套口径。
 */
export interface AxisIssue {
  readonly code: AxisIssueCode
  readonly message: string
  /** 定位：`axis[<i>]`（带下标）或 `nextAxisId` / `axes`。 */
  readonly subject: string
}

/** 普通对象守卫（文档来自磁盘 / 请求体，运行时不可信）。 */
function isRecordValue(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

/** 三维向量：长度 3 且每个分量为有限数。 */
function isVec3(value: unknown): value is readonly [number, number, number] {
  return (
    Array.isArray(value) &&
    value.length === 3 &&
    isFiniteNumber(value[0]) &&
    isFiniteNumber(value[1]) &&
    isFiniteNumber(value[2])
  )
}

/** 向量长度（调用方已确认分量有限）。 */
function vecLength(value: readonly [number, number, number]): number {
  return Math.hypot(value[0], value[1], value[2])
}

/** 安全地写出未知值：`String` / 模板插值对畸形对象可能抛。 */
function describeValue(value: unknown): string {
  if (value === undefined) return 'undefined'
  try {
    const json = JSON.stringify(value)
    if (json !== undefined) return json
  } catch {
    // BigInt / 循环引用 / 被破坏的 toJSON：退回类型名。
  }
  return `<${typeof value}>`
}

/** 判断一条曲线是否满足结构字段判据；返回问题列表（空 = 结构上合法）。 */
function inspectAxisCurve(curve: unknown, label: string): readonly AxisIssue[] {
  const issues: AxisIssue[] = []
  const unsupported = (detail: string): void => {
    issues.push({
      code: 'axis-curve-unsupported',
      message: `${label} 的 curve ${detail}。轴线曲线只接受 ${AXIS_CURVE_KINDS.join(' / ')}。`,
      subject: label,
    })
  }
  const invalid = (detail: string): void => {
    issues.push({
      code: 'axis-curve-invalid',
      message: `${label} 的 curve ${detail}。`,
      subject: label,
    })
  }

  if (!isRecordValue(curve)) {
    unsupported(`必须是对象（实际 ${describeValue(curve)}）`)
    return issues
  }
  const kind = curve['kind']
  if (!isAxisCurveKind(kind)) {
    unsupported(`的 kind=${describeValue(kind)} 不在支持集合`)
    return issues
  }

  // 结构判据与冒烟校验分开：结构不对时不再调 bio-geo（对 `null` 段求值会抛
  // TypeError，而校验器承诺"不抛异常、返回问题清单"）。
  let structural = true
  const fail = (detail: string): void => {
    structural = false
    invalid(detail)
  }

  switch (kind) {
    case 'line': {
      if (!isVec3(curve['start'])) fail(`的 start 必须是 3 个有限数（实际 ${describeValue(curve['start'])}）`)
      if (!isVec3(curve['end'])) fail(`的 end 必须是 3 个有限数（实际 ${describeValue(curve['end'])}）`)
      break
    }
    case 'polyline': {
      const vertices = curve['vertices']
      if (!Array.isArray(vertices) || vertices.length < 2) {
        fail(`的 vertices 至少需要 2 个点（实际 ${describeValue(vertices)}）`)
      } else {
        for (const [index, vertex] of vertices.entries()) {
          if (!isVec3(vertex)) {
            fail(`的 vertices[${index}] 必须是 3 个有限数（实际 ${describeValue(vertex)}）`)
            break
          }
        }
      }
      if (typeof curve['closed'] !== 'boolean') {
        fail(`的 closed 必须是布尔值（实际 ${describeValue(curve['closed'])}）`)
      }
      break
    }
    case 'arc': {
      if (!isVec3(curve['center'])) fail(`的 center 必须是 3 个有限数（实际 ${describeValue(curve['center'])}）`)
      const normal = curve['normal']
      if (!isVec3(normal)) {
        fail(`的 normal 必须是 3 个有限数（实际 ${describeValue(normal)}）`)
      } else if (vecLength(normal) === 0) {
        fail('的 normal 不能是零向量（圆弧所在的平面法向无法确定）')
      }
      const radius = curve['radius']
      if (!isFiniteNumber(radius) || radius <= 0) {
        fail(`的 radius 必须是 > 0 的有限数（实际 ${describeValue(radius)}）`)
      }
      const xAxis = curve['xAxis']
      if (xAxis !== undefined) {
        if (!isVec3(xAxis)) {
          fail(`的 xAxis 必须是 3 个有限数（实际 ${describeValue(xAxis)}）`)
        } else if (vecLength(xAxis) === 0) {
          fail('的 xAxis 不能是零向量')
        }
      }
      if (!isFiniteNumber(curve['startAngle'])) {
        fail(`的 startAngle 必须是有限数（实际 ${describeValue(curve['startAngle'])}）`)
      }
      if (!isFiniteNumber(curve['endAngle'])) {
        fail(`的 endAngle 必须是有限数（实际 ${describeValue(curve['endAngle'])}）`)
      }
      break
    }
    case 'ellipse': {
      if (!isVec3(curve['center'])) fail(`的 center 必须是 3 个有限数（实际 ${describeValue(curve['center'])}）`)
      const normal = curve['normal']
      if (!isVec3(normal)) {
        fail(`的 normal 必须是 3 个有限数（实际 ${describeValue(normal)}）`)
      } else if (vecLength(normal) === 0) {
        fail('的 normal 不能是零向量（椭圆所在的平面法向无法确定）')
      }
      const xAxis = curve['xAxis']
      if (!isVec3(xAxis)) {
        fail(`的 xAxis 必须是 3 个有限数（实际 ${describeValue(xAxis)}）`)
      } else if (vecLength(xAxis) === 0) {
        fail('的 xAxis 不能是零向量（长轴方向无法确定）')
      }
      const major = curve['majorRadius']
      const minor = curve['minorRadius']
      const majorOk = isFiniteNumber(major) && major > 0
      const minorOk = isFiniteNumber(minor) && minor > 0
      if (!majorOk) fail(`的 majorRadius 必须是 > 0 的有限数（实际 ${describeValue(major)}）`)
      if (!minorOk) fail(`的 minorRadius 必须是 > 0 的有限数（实际 ${describeValue(minor)}）`)
      if (majorOk && minorOk && minor > major) {
        fail(`的 minorRadius=${describeValue(minor)} 大于 majorRadius=${describeValue(major)}` +
          '（长轴必须不短于短轴）')
      }
      if (!isFiniteNumber(curve['startAngle'])) {
        fail(`的 startAngle 必须是有限数（实际 ${describeValue(curve['startAngle'])}）`)
      }
      if (!isFiniteNumber(curve['endAngle'])) {
        fail(`的 endAngle 必须是有限数（实际 ${describeValue(curve['endAngle'])}）`)
      }
      break
    }
    case 'nurbs-curve': {
      const degree = curve['degree']
      const degreeOk =
        typeof degree === 'number' && Number.isInteger(degree) && degree >= 1 && degree <= 25
      if (!degreeOk) {
        fail(`的 degree 必须是 1–25 的整数（实际 ${describeValue(degree)}）`)
      }
      const controlPoints = curve['controlPoints']
      const polesOk = Array.isArray(controlPoints) && controlPoints.length >= 2
      if (!polesOk) {
        fail(`的 controlPoints 至少需要 2 个点（实际 ${describeValue(controlPoints)}）`)
      } else {
        for (const [index, point] of controlPoints.entries()) {
          if (!isVec3(point)) {
            fail(`的 controlPoints[${index}] 必须是 3 个有限数（实际 ${describeValue(point)}）`)
            break
          }
        }
        if (degreeOk && controlPoints.length < degree + 1) {
          fail(`的 controlPoints 只有 ${controlPoints.length} 个，少于 degree+1=${degree + 1} 个`)
        }
      }
      const knots = curve['knots']
      const knotsOk =
        Array.isArray(knots) &&
        knots.length >= 2 &&
        knots.every((knot) => isFiniteNumber(knot))
      let knotsStrictlyIncreasing = false
      if (!knotsOk) {
        fail(`的 knots 必须是至少 2 个有限数（实际 ${describeValue(knots)}）`)
      } else {
        knotsStrictlyIncreasing = true
        for (let index = 1; index < knots.length; index += 1) {
          if (!((knots[index] as number) > (knots[index - 1] as number))) {
            knotsStrictlyIncreasing = false
            fail(`的 knots[${index}]=${describeValue(knots[index])} 不大于前一个节点，节点必须严格升序`)
            break
          }
        }
      }
      const multiplicities = curve['multiplicities']
      const multiplicitiesOk =
        Array.isArray(multiplicities) &&
        multiplicities.every(
          (multiplicity) =>
            typeof multiplicity === 'number' &&
            Number.isInteger(multiplicity) &&
            multiplicity >= 1,
        )
      if (!multiplicitiesOk) {
        fail(`的 multiplicities 必须是正整数数组（实际 ${describeValue(multiplicities)}）`)
      } else if (knotsOk && multiplicities.length !== knots.length) {
        fail(
          `的 multiplicities 长度 ${multiplicities.length} 与 knots 长度 ${knots.length} 不匹配`,
        )
      }
      if (
        polesOk &&
        degreeOk &&
        knotsOk &&
        knotsStrictlyIncreasing &&
        multiplicitiesOk &&
        multiplicities.length === knots.length
      ) {
        const total = multiplicities.reduce((sum, value) => sum + (value as number), 0)
        const periodic = curve['periodic']
        if (typeof periodic !== 'boolean') {
          fail(`的 periodic 必须是布尔值（实际 ${describeValue(periodic)}）`)
        } else if (periodic) {
          const first = multiplicities[0] as number
          const last = multiplicities[multiplicities.length - 1] as number
          if (first !== last) {
            fail(`的 periodic=true 时首尾节点重数必须相等（实际 ${first} / ${last}）`)
          } else if (first > degree) {
            fail(`的 periodic=true 时首尾重数 ${first} 不能大于 degree ${degree}`)
          } else if (total - first !== controlPoints.length) {
            fail(
              `的周期节点口径不成立：sum(multiplicities)-multiplicities[0]=${total - first}，` +
                `但 controlPoints 有 ${controlPoints.length} 个`,
            )
          }
        } else if (total !== controlPoints.length + degree + 1) {
          fail(
            `的节点口径不成立：sum(multiplicities)=${total}，` +
              `应为 controlPoints+degree+1=${controlPoints.length + degree + 1}`,
          )
        }
      }
      const weights = curve['weights']
      if (weights !== undefined) {
        if (!Array.isArray(weights) || !weights.every((weight) => isFiniteNumber(weight) && weight > 0)) {
          fail(`的 weights 必须是全部 > 0 的有限数数组（实际 ${describeValue(weights)}）`)
        } else if (Array.isArray(controlPoints) && weights.length !== controlPoints.length) {
          fail(`的 weights 长度 ${weights.length} 与 controlPoints 长度 ${controlPoints.length} 不匹配`)
        }
      }
      break
    }
    case 'polycurve': {
      const segments = curve['segments']
      if (!Array.isArray(segments) || segments.length === 0) {
        fail(`的 segments 至少需要 1 段（实际 ${describeValue(segments)}）`)
        break
      }
      for (const [index, segment] of segments.entries()) {
        if (isRecordValue(segment) && segment['kind'] === 'polycurve') {
          fail(`的 segments[${index}] 又是 polycurve：复合曲线不允许嵌套（导入时应先摊平）`)
          continue
        }
        const nested = inspectAxisCurve(segment, `${label}.segments[${index}]`)
        if (nested.length > 0) structural = false
        issues.push(...nested)
      }
      if (typeof curve['continuity'] !== 'string' || (curve['continuity'] !== 'g0' && curve['continuity'] !== 'g1')) {
        fail(`的 continuity 必须是 'g0' 或 'g1'（实际 ${describeValue(curve['continuity'])}）`)
      }
      if (typeof curve['closed'] !== 'boolean') {
        fail(`的 closed 必须是布尔值（实际 ${describeValue(curve['closed'])}）`)
      }
      const domains = curve['segmentDomains']
      if (domains !== undefined) {
        if (!Array.isArray(domains) || domains.length !== segments.length) {
          fail(`的 segmentDomains 必须与 segments 等长（实际 ${describeValue(domains)}）`)
        } else {
          for (const [index, domain] of domains.entries()) {
            if (
              !Array.isArray(domain) ||
              domain.length !== 2 ||
              !isFiniteNumber(domain[0]) ||
              !isFiniteNumber(domain[1]) ||
              !(domain[0] < domain[1])
            ) {
              fail(`的 segmentDomains[${index}] 必须是 [from, to] 且 from < to（实际 ${describeValue(domain)}）`)
              break
            }
            if (index > 0) {
              const previous = domains[index - 1] as readonly number[]
              if ((previous[1] as number) !== (domain[0] as number)) {
                fail(`的 segmentDomains[${index}] 没有与上一段首尾相接`)
                break
              }
            }
          }
        }
      }
      break
    }
  }

  if (!structural) return issues

  // ── bio-geo 冒烟校验：能采样出 ≥2 个有限点、长度（若实现给出）有限 ──
  // 这不是"求值成功就算合法"（白名单与字段判据已在上面）：它只兜住
  // "字段都像样、实际却无法求值"的曲线（例如 NURBS 节点口径与极点不匹配）。
  let sampled: unknown
  try {
    sampled = sampleCurveShape(curve as unknown as GeoCurveShape)
  } catch (error) {
    invalid(
      `采样时抛错（${error instanceof Error ? error.message : String(error)}）；` +
        '轴线曲线必须能被 bio-geo 的 sampleCurveShape 求值',
    )
    return issues
  }
  if (!Array.isArray(sampled) || sampled.length < 2 || !sampled.every((point) => isVec3(point))) {
    invalid(
      `采样不能产出 ≥2 个有限点（实际 ${Array.isArray(sampled) ? `${sampled.length} 个点` : describeValue(sampled)}）；` +
        '请检查控制点 / 节点 / 半径后重试',
    )
    return issues
  }
  const length = curveShapeLength(curve as unknown as GeoCurveShape)
  // bio-geo 对 NURBS（以及含 NURBS 段的复合曲线）不提供解析长度，
  // 返回 `undefined` 是**已知的能力缺口**，不是坏数据；只有"给了却不是有限数"才拒绝。
  if (length !== undefined && !Number.isFinite(length)) {
    invalid(`长度不是有限数（实际 ${describeValue(length)}）`)
  }
  return issues
}

/**
 * 校验全部轴线与 `nextAxisId` 水位线（ADR-0070 §2）。
 *
 * 返回**全部**问题（不是首条即停）：文档校验器与 store 都需要一次列出可操作的
 * 错误；"首条错误即拒绝"由调用方按 `ok = 没有 error` 判定。
 *
 * @param axes 文档里的轴线（调用方已确认是数组；缺省传 `[]`）
 * @param nextAxisId 文档里的水位线；缺省时允许任意正整数 id，水位线按 max+1 推导
 */
export function validateAxes(
  axes: readonly StructAxis[],
  nextAxisId?: number,
): readonly AxisIssue[] {
  const issues: AxisIssue[] = []

  const nextAxisIdValid =
    nextAxisId === undefined ||
    (typeof nextAxisId === 'number' && Number.isInteger(nextAxisId) && nextAxisId >= 1)
  if (!nextAxisIdValid) {
    issues.push({
      code: 'axis-id-invalid',
      message:
        `轴线计数器 nextAxisId=${describeValue(nextAxisId)} 必须是 ≥1 的整数；` +
        '它与 nextId / nextJointId 是三条独立水位线（ADR-0070 §1），' +
        '非法值会让后续轴线编号撞号。',
      subject: 'nextAxisId',
    })
  }

  const seen = new Set<number>()
  for (const [index, rawAxis] of axes.entries()) {
    const label = `axis[${index}]`
    if (!isRecordValue(rawAxis)) {
      // 类型上 axes 是 `StructAxis[]`，但运行时来自外部文档；条目不是对象时
      // 仍按 id 错误拒绝（与"缺字段"同一后果：身份无法解释）。
      issues.push({
        code: 'axis-id-invalid',
        message: `${label} 必须是对象（实际 ${describeValue(rawAxis)}）；轴线条目无法解释。`,
        subject: label,
      })
      continue
    }
    const id = rawAxis['id']
    if (typeof id !== 'number' || !Number.isInteger(id) || id <= 0) {
      issues.push({
        code: 'axis-id-invalid',
        message:
          `${label} 的 id=${describeValue(id)} 不是正整数；` +
          '轴线 id 是视口 / 捕捉 / 外部引用里的身份键，删除不复用。',
        subject: label,
      })
      continue
    }
    if (seen.has(id)) {
      issues.push({
        code: 'axis-id-invalid',
        message:
          `轴线 id ${id} 在 ${label} 重复；同一 id 指两条轴线会让"选中 / 删除某条轴线"` +
          '静默作用到其中一条。请改成文档内唯一编号。',
        subject: label,
      })
      continue
    }
    seen.add(id)
    if (nextAxisIdValid && nextAxisId !== undefined && id >= nextAxisId) {
      issues.push({
        code: 'axis-id-invalid',
        message:
          `${label} 的 id=${id} 不小于水位线 nextAxisId=${nextAxisId}；` +
          `新建轴线会从这个水位线发号，撞号会让新轴线不可达。` +
          `请把 nextAxisId 提到 ${id + 1} 以上（删除轴线时不要回退它）。`,
        subject: label,
      })
    }

    const name = rawAxis['name']
    if (name !== undefined && typeof name !== 'string') {
      issues.push({
        code: 'axis-name-invalid',
        message:
          `${label} 的 name 存在但不是字符串（实际 ${describeValue(name)}）；` +
          'name 只用于显示与溯源，留空请删除该字段，不要写非字符串值。',
        subject: label,
      })
    }

    issues.push(...inspectAxisCurve(rawAxis['curve'], label))
  }

  return issues
}

/** 文档里的轴线（缺省 = 空数组，旧文档零迁移）。 */
export function axesOf(document: Pick<ProjectDocumentV8, 'axes'>): readonly StructAxis[] {
  return document.axes ?? []
}

/**
 * 实际生效的轴线 id 水位线。
 *
 * 文档里显式给了 `nextAxisId` 就用它（哪怕非法，交给校验器/写入口拒绝）；
 * 缺省时按现有最大 id + 1 推导——旧文档没有这个字段也合法（ADR-0070 §2）。
 */
export function nextAxisIdOf(
  document: Pick<ProjectDocumentV8, 'axes' | 'nextAxisId'>,
): number {
  const declared = document.nextAxisId
  if (declared !== undefined) return declared
  let max = 0
  for (const axis of axesOf(document)) {
    if (typeof axis?.id === 'number' && Number.isInteger(axis.id) && axis.id > max) {
      max = axis.id
    }
  }
  return max + 1
}
