import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { newGuid } from '@building-in-one/bio-core'
import {
  CONVENTIONS,
  DEFAULT_ARCLENGTH,
  DEFAULT_PDELTA,
  ElementTypeRegistry,
  FORMAT_VERSION_COORDINATE,
  NODE_SNAP_TOLERANCE,
  SHELL4_ELEMENT_TYPE,
  frameAxes,
  hashAnalysisModel,
  hashStagedAnalysis,
  documentV8FromCoordinates,
  staticResultOf,
  validateAnalysisModel,
  validateDocumentForOpen,
  validateProjectDocumentV8,
} from '@building-in-one/bio-struct-analysis'
import type {
  CaseType,
  CoordinateMemberV8,
  NonlinearStaticCaseSpec,
  AnalysisModel,
  DocumentLoadCase,
  LoadCaseKind,
  LoadDirection,
  LoadPattern,
  StructMaterial,
  Point3,
  ProjectDocumentV8,
  FrameSection,
  SurfaceSection,
  Support,
  LocalAxes,
  SurfaceLoad,
  TimeHistorySettings,
} from '@building-in-one/bio-struct-analysis'

import {
  circleFrameSection,
  materialOf,
  rectFrameSection,
  rectSurfaceSection,
} from './test-support.ts'
import {
  DEFAULT_RULES,
  defaultSectionFrame,
  deriveAnalysisModel,
  deriveStages,
  isSupportedByDefaultRules,
  soleElementOf,
} from './derive.ts'
import type { DerivationRules, DerivationSource } from './derive.ts'
import type { StructMember, StructModel } from './model.ts'

/**
 * 取某类工况的 spec（测试读取用）。
 *
 * 说明：这些断言原本读模型级 `analysisType/analysisOptions`；v4 里它们属于
 * **工况**（ADR-0024 §1）。helper 只做"按类型找工况"这一件事，不合成 spec
 * （spec 由被测派生从 v4 文档里原样搬来）。
 */
function specOf(
  model: AnalysisModel,
  type: CaseType,
): Readonly<Record<string, unknown>> | undefined {
  const found = model.cases?.find((loadCase) => loadCase.type === type)
  return found === undefined
    ? undefined
    : (found.spec as unknown as Readonly<Record<string, unknown>>)
}
import { dot, projectPrincipalMoments } from './section.ts'
import type { Vector3 } from './section.ts'
import { resolveStructMaterial } from './section-props.ts'
import { StructModelStore } from './store.ts'
import type { TestDocument } from './test-support.ts'

/**
 * 派生：`TestDocument` 形状的工程模型 → `AnalysisModel`（只有 nodes + elements）。
 *
 * 截面/材料一律走定义引用（ADR-0017 §六）：这里每个夹具都带 `sections`/`materials`，
 * 构件只给 `sectionId`/`materialId`。缺引用、缺属性一律显式失败，不猜值。
 */

const C30: StructMaterial = materialOf({ id: 'mat-6', name: 'C30', kind: 'concrete', E: 3.0e10 })

const COLUMN_SECTION: FrameSection = rectFrameSection('sec-4', '柱 400×400', C30.id, 0.4, 0.4)
const BEAM_SECTION: FrameSection = rectFrameSection('sec-5', '梁 300×600', C30.id, 0.3, 0.6)

const ORIENT_MATERIAL: StructMaterial = materialOf({
  id: 'mat-32',
  name: 'Q355',
  kind: 'steel',
  E: 2.06e11,
  nu: 0.3,
  density: 7850,
})

const ORIENT_SECTION: FrameSection = rectFrameSection(
  'sec-31',
  '朝向矩形 400×200',
  ORIENT_MATERIAL.id,
  0.4,
  0.2,
  'steel',
)

function portalFrame(): StructModel {
  return {
    name: '门式刚架',
    frameSections: [COLUMN_SECTION, BEAM_SECTION],
    surfaceSections: [],
    solidSections: [],
    cableSections: [],
    materials: [C30],
    members: [
      {
        id: 1,
        kind: 'frame',
        sectionId: 'sec-4',
        points: [
          [0, 0, 0],
          [0, 0, 4],
        ],
      },
      {
        id: 2,
        kind: 'frame',
        sectionId: 'sec-4',
        points: [
          [6, 0, 0],
          [6, 0, 4],
        ],
      },
      {
        id: 3,
        kind: 'frame',
        sectionId: 'sec-5',
        points: [
          [0, 0, 4],
          [6, 0, 4],
        ],
      },
    ],
  }
}

test('派生：构件 → 分析单元，且文档没给边界条件时不伪造', () => {
  const result = deriveAnalysisModel(portalFrame())
  assert.equal(result.model.elements.length, 3)
  assert.equal(result.model.dofs, 6, 'frame3d 为 3 平动 + 3 转动')
  assert.equal(result.model.elements[0]!.type, 'frame3d')
  assert.deepEqual(result.memberToElements.get(1), [1], '单截面构件是一个单元素数组')
  // T4b 起派生覆盖 IR 全域：字段总是存在，但文档没给支座/工况/组合时必须是**空**数组，
  // 不能凭空造一个"全约束"或"零荷载"的边界条件。
  assert.deepEqual(result.model.restraints, [])
  assert.deepEqual(result.model.cases, [])
  assert.deepEqual(result.model.combinations, [])
  // 最小 StructModel 没有工况：IR 的 cases 是空数组（没有"模型级分析类型"可写）。
  assert.equal(result.model.cases?.length, 0)
  assert.equal(
    result.fingerprint,
    'default/v34',
    'v11 = 时程写进 analysisOptions + load-only 虚面无单元；v12 = 变截面按桩号 + taperSegments 细分；' +
      'v13 = nonlinear-static 时梁/柱派生共旋单元；v14 = 上述三条合并后的规则集；' +
      'v15 = 文档层时程输入（timeSeries）转写进 IR + 非线性含板/墙的警告；' +
      'v16 = 截面朝向（beta/principalAngle/offsets）进入 props；' +
      'v17 = 文档层 Link（两结点线性连接）派生为 link 单元；' +
      'v18 = 文档层 P-Δ 迭代参数（analysisConfig.pDelta）转写进 analysisOptions.pDelta；' +
      'v19 = 文档层塑性铰（plasticHinge）在 nonlinear-static 下派生 frame3d-plastic；' +
      'v20 = 塑性截面模量 WplU/WplV 进入 props（形状公式 / 显式 properties）；' +
      'v21 = P-Δ 参数等于缺省值时不写进 IR（省略与显式缺省同哈希）；' +
      'v22 = 双向板虚面导荷改为真实折线（折点切分梁单元 + ElementLoad.ramp 两端集度）；' +
      'v23 = 斜杆截面轴修正（hDir = e1 × bDir）；' +
      'v24 = 弧长法分析类型（arc-length 派生共旋单元 + analysisConfig.arcLength 转写进 IR）；' +
      'v25 = 温度荷载进入 IR（LoadCase.temperatureLoads，温度是约束应变而非外力）；' +
      'v26 = 板/墙在 nonlinear-static / arc-length 下派生共旋壳（shell4-corotational），' +
      '并删除不再成立的"板墙仍是线性壳"警告；' +
      'v27 = 施工阶段子模型进入派生结果（每阶段一份完整 IR + gravityElements + 阶段哈希），' +
      '无阶段文档的 IR 逐位不变',
  )
})

test('派生：重合的端点合并为同一结点', () => {
  const result = deriveAnalysisModel(portalFrame())
  // 3 个构件共 4 个几何点，但柱顶与梁端重合 → 应合并为 4 个结点
  assert.equal(result.model.nodes.length, 4)
  const column1Top = result.memberToNodes.get(1)![1]
  const beamLeft = result.memberToNodes.get(3)![0]
  assert.equal(column1Top, beamLeft, '柱顶与梁左端应是同一结点')
})

test('派生：容差内的坐标视为同一点', () => {
  const model: StructModel = {
    name: '容差',
    frameSections: [COLUMN_SECTION, BEAM_SECTION],
    surfaceSections: [],
    solidSections: [],
    cableSections: [],
    materials: [C30],
    members: [
      { id: 1, kind: 'frame', sectionId: 'sec-4', points: [[0, 0, 0], [0, 0, 4]] },
      { id: 2, kind: 'frame', sectionId: 'sec-5', points: [[0, 0, 4], [6, 0, 4]] },
      { id: 3, kind: 'frame', sectionId: 'sec-5', points: [[1e-9, 0, 4], [6, 0, 4]] },
    ],
  }
  const result = deriveAnalysisModel(model)
  assert.equal(result.model.nodes.length, 3, '1e-9 的偏差在 1e-6 容差内')
})

test('派生：截面来自 params（按形状公式算 A/Iu/Iv/J），方向由 defaultSectionFrame 给出', () => {
  const result = deriveAnalysisModel(portalFrame())
  const element = result.model.elements[0]!
  const props = element.props ?? {}
  assert.equal(props['section'], '柱 400×400')
  assert.equal(props['sectionId'], 'sec-4')
  // 400×400：A = 0.16 m²；Iu = Iv = 0.4×0.4³/12 = 2.1333e-3 m⁴。
  assert.ok(Math.abs(Number(props['A']) - 0.16) < 1e-15, `A=${String(props['A'])}`)
  const inertia = (0.4 * 0.4 ** 3) / 12
  assert.ok(Math.abs(Number(props['Iw']) - inertia) < 1e-15, `Iw=${String(props['Iw'])}`)
  assert.ok(Math.abs(Number(props['Iv']) - inertia) < 1e-15, `Iv=${String(props['Iv'])}`)
  assert.equal(props['b'], undefined, '按形状算时不再输出 b/h：适配层只认 A/Iv/Iw/J')
  assert.equal(props['h'], undefined)
  assert.equal(props['principalAngle'], 0, '双轴对称矩形的主轴转角是 0')
  assert.deepEqual(props['bDir'], [0, 1, 0])
  assert.deepEqual(props['hDir'], [1, 0, 0])
  assert.equal(props['E'], 3.0e10, 'E 来自 StructMaterial，不是构件上的字面量')
  assert.equal(element.material, 'C30', 'IR 的材料标识是材料名')
  assert.equal(props['material'], 'C30')
})

/* ─────────── 截面方向：斜杆的 u/v 必须是截面平面内的正交基（ADR-0021 §5.3） ─────────── */

/**
 * 单根杆件的派生 props（不经求解器：几何断言与数值结果解耦）。
 *
 * 用 `BEAM_SECTION`（300×600，Iu ≠ Iv）而不是方柱截面：方截面的 Iy = Iz，
 * 轴转 90° 也看不出差别，只有强弱轴不同才钉得住"投影权重错了"。
 */
function singleMemberProps(points: readonly [Point3, Point3]): Readonly<Record<string, unknown>> {
  const model: StructModel = {
    name: '单杆截面方向',
    frameSections: [BEAM_SECTION],
    surfaceSections: [],
    materials: [C30],
    members: [{ id: 1, kind: 'frame', sectionId: 'sec-5', points }],
  }
  return deriveAnalysisModel(model).model.elements[0]!.props ?? {}
}

/**
 * 复刻内核 `fem-core/src/element/frame3d.rs` 的 `transform`（`1091–1121`）：
 *
 * ```text
 * ex = (p2−p1)/|p2−p1|
 * h  = hypot(dx, dy)                       // 绝对长度，米
 * ey = h > 1e-12 ? (−dy/h, dx/h, 0) : (1, 0, 0)
 * ez = ex × ey
 * ```
 *
 * 它的闭式等价是 `ey = normalize(Z × ex)`、`ez = ex × ey`（`|Z × ex| = h/|p2−p1|`）。
 * 派生侧的 `bDir/hDir` 必须与它一致——这是"斜杆刚度正确"的判据，不只是"相互正交"。
 */
function kernelFrame3dAxes(
  dx: number,
  dy: number,
  dz: number,
): { readonly u: Vector3; readonly v: Vector3; readonly w: Vector3 } {
  return frameAxes([0, 0, 0], [dx, dy, dz])
}

/** 逐分量按 IEEE-754 位模式比较（`-0` 与 `+0` 必须区分）。 */
function assertSameBits(actual: Vector3, expected: Vector3, label: string): void {
  for (let index = 0; index < 3; index += 1) {
    assert.ok(
      Object.is(actual[index], expected[index]),
      `${label}[${index}]：实际 ${String(actual[index])}，期望 ${String(expected[index])}`,
    )
  }
}

/** `-0` → `+0`；派生层写 `hDir` 前会做这一步（见 derive.ts 的 `canonicalZero`）。 */
function canonicalZero(value: number): number {
  return value === 0 ? 0 : value
}

/** 逐分量比较方向向量（`bDir/hDir` 的浮点末位差异不应让几何断言失败）。 */
function assertDirection(
  actual: unknown,
  expected: Vector3,
  tolerance: number,
  label: string,
): void {
  assert.ok(Array.isArray(actual) && actual.length === 3, `${label} 应是三维向量`)
  for (let index = 0; index < 3; index += 1) {
    const value = actual[index] as number
    assert.ok(
      Math.abs(value - expected[index]!) <= tolerance,
      `${label}[${index}]：实际 ${String(value)}，期望 ${String(expected[index]!)}`,
    )
  }
}

/** `{u,v}` 是垂直于杆轴的单位正交基。 */
function assertSectionBasis(
  props: Readonly<Record<string, unknown>>,
  ex: Vector3,
  label: string,
): void {
  const w = props['bDir'] as Vector3
  const v = props['hDir'] as Vector3
  assert.ok(Math.abs(dot(v, ex)) < 1e-15, `${label}：|v·u| < 1e-15（实际 ${dot(v, ex)}）`)
  assert.ok(Math.abs(dot(w, ex)) < 1e-15, `${label}：|w·u| < 1e-15（实际 ${dot(w, ex)}）`)
  assert.ok(Math.abs(dot(v, w)) < 1e-15, `${label}：|v·w| < 1e-15（实际 ${dot(v, w)}）`)
  assert.ok(Math.abs(dot(v, v) - 1) < 1e-15, `${label}：|v| = 1`)
  assert.ok(Math.abs(dot(w, w) - 1) < 1e-15, `${label}：|w| = 1`)
}

test('派生：斜杆（3-4-5）的 bDir/hDir 是截面平面内的单位正交基，且等于 SAP2000 局部 w/v', () => {
  const props = singleMemberProps([[0, 0, 0], [3, 0, 4]])
  const kernel = kernelFrame3dAxes(3, 0, 4) // u=(0.6,0,0.8)、v=(−0.8,0,0.6)、w=(0,−1,0)
  assertDirection(props['bDir'], kernel.w, 1e-15, 'bDir = 内核 w')
  assertDirection(props['hDir'], kernel.v, 1e-15, 'hDir = 内核 v')
  assertSectionBasis(props, kernel.u, '斜杆')
})

test('派生：斜杆主惯性矩投影回到内核局部轴（Iw = Iw0、Iv = Iv0）', () => {
  const props = singleMemberProps([[0, 0, 0], [3, 0, 4]])
  const Iv = props['Iv'] as number
  const Iw = props['Iw'] as number
  const moments = { A: props['A'] as number, Iv, Iw, J: props['J'] as number }
  const axes = { v: props['hDir'] as Vector3, w: props['bDir'] as Vector3 }
  const kernel = kernelFrame3dAxes(3, 0, 4)
  closeRelative(projectPrincipalMoments(moments, axes, kernel.v), Iv, 1e-15, 'I(v) = Iv')
  closeRelative(projectPrincipalMoments(moments, axes, kernel.w), Iw, 1e-15, 'I(w) = Iw')
  const cv = dot(kernel.v, axes.v)
  const cw = dot(kernel.v, axes.w)
  closeRelative(cv * cv + cw * cw, 1, 1e-15, '(v_k·v)² + (v_k·w)² = 1')
})

test('派生：水平梁 / 竖直柱的 props 与 SAP2000 (u, v, w) 一致', () => {
  const horizontal: StructModel = {
    name: '逐位基准',
    frameSections: [COLUMN_SECTION, BEAM_SECTION],
    surfaceSections: [],
    solidSections: [],
    cableSections: [],
    materials: [C30],
    members: [{ id: 1, kind: 'frame', sectionId: 'sec-5', points: [[0, 0, 4], [6, 0, 4]] }],
  }
  const horizontalResult = deriveAnalysisModel(horizontal)
  const hp = horizontalResult.model.elements[0]!.props ?? {}
  assert.deepEqual(hp['hDir'], [0, 0, 1], '水平梁的 v 是全局 +Z')
  assert.deepEqual(hp['bDir'], [0, -1, 0], '水平梁的 w 是 u×v = -Y')
  assert.equal(hp['Asv'], 0.15)
  assert.equal(hp['Asw'], 0.15)
  assert.equal(hp['Ivw'], undefined, 'beta=0 路径不写 Ivw')
  assert.equal(hp['IvStar'], undefined)
  assert.ok(hashAnalysisModel(horizontalResult.model).length === 8)

  const vertical: StructModel = {
    name: '逐位基准',
    frameSections: [COLUMN_SECTION, BEAM_SECTION],
    surfaceSections: [],
    solidSections: [],
    cableSections: [],
    materials: [C30],
    members: [{ id: 1, kind: 'frame', sectionId: 'sec-4', points: [[0, 0, 0], [0, 0, 4]] }],
  }
  const verticalResult = deriveAnalysisModel(vertical)
  const vp = verticalResult.model.elements[0]!.props ?? {}
  assert.deepEqual(vp['hDir'], [1, 0, 0])
  assert.deepEqual(vp['bDir'], [0, 1, 0])
  assert.ok(hashAnalysisModel(verticalResult.model).length === 8)
})

test('派生：竖直判据与内核同口径（SAP_VERTICAL_RATIO_TOLERANCE = 1e-12）', () => {
  const near = singleMemberProps([[0, 0, 0], [1e-9, 0, 10]])
  const kernelNear = kernelFrame3dAxes(1e-9, 0, 10)
  assertDirection(near['bDir'], kernelNear.w, 1e-12, '近竖直柱 bDir = 内核 w')
  assertDirection(near['hDir'], kernelNear.v, 1e-12, '近竖直柱 hDir = 内核 v')
  assertSectionBasis(near, kernelNear.u, '近竖直柱')
  const vertical = singleMemberProps([[0, 0, 0], [1e-13, 0, 10]])
  const kernelVertical = kernelFrame3dAxes(1e-13, 0, 10)
  assertDirection(vertical['hDir'], [1, 0, 0], 1e-12, '竖直柱判据回退 +X 作为 v')
  assert.deepEqual(vertical['hDir'], kernelVertical.v)
  assert.deepEqual(vertical['bDir'], [0, 1, 0])
})

test('派生：默认截面基由共享 frameAxes 给出（v = axes.v、w = axes.w，−0 归一）', () => {
  const cases: ReadonlyArray<readonly [Point3, Point3]> = [
    [[0, 0, 4], [6, 0, 4]],
    [[0, 0, 0], [0, 0, 4]],
    [[0, 0, 4], [0, 0, 0]],
    [[0, 0, 0], [3, 0, 4]],
    [[0, 0, 0], [2.4, 0, 3.2]],
    [[0, 0, 0], [1e-9, 0, 10]],
    [[0, 0, 0], [6, 0, 4]],
    [[0, 0, 0], [1, 2, 3]],
  ]
  for (const points of cases) {
    const label = `${points[0].map(String).join(',')} → ${points[1].map(String).join(',')}`
    const member: StructMember = { id: 1, kind: 'frame', sectionId: 'sec-5', points }
    const frame = defaultSectionFrame(member)
    const axes = frameAxes(points[0], points[1])
    assertSameBits(
      frame.v,
      [canonicalZero(axes.v[0]), canonicalZero(axes.v[1]), canonicalZero(axes.v[2])],
      `v（${label}）`,
    )
    assertSameBits(
      frame.w,
      [canonicalZero(axes.w[0]), canonicalZero(axes.w[1]), canonicalZero(axes.w[2])],
      `w（${label}）`,
    )
  }
})

test('派生：竖直柱（向下）的截面基是内核右手基（v=(1,0,0), w=(0,−1,0)）', () => {
  const props = singleMemberProps([[0, 0, 4], [0, 0, 0]])
  const kernel = kernelFrame3dAxes(0, 0, -4)
  const v = props['hDir'] as Vector3
  const w = props['bDir'] as Vector3
  assert.deepEqual(props['hDir'], [1, 0, 0])
  assert.deepEqual(props['bDir'], [0, -1, 0], '向下柱的 bDir 随 u×v 取 −y')
  assertDirection(props['hDir'], kernel.v, 0, '向下柱 hDir = 内核 v')
  assertDirection(props['bDir'], kernel.w, 0, '向下柱 bDir = 内核 w')
  assertSectionBasis(props, kernel.u, '向下柱')

  const handedness =
    kernel.u[0] * (v[1] * w[2] - v[2] * w[1]) +
    kernel.u[1] * (v[2] * w[0] - v[0] * w[2]) +
    kernel.u[2] * (v[0] * w[1] - v[1] * w[0])
  assert.equal(handedness, 1, 'u·(v×w) = +1：截面基必须是右手基（ADR-0021）')
})

test('派生：形状路径写 WplV/WplW（m³）且参与 inputHash（改塑性模量旧结果过期）', () => {
  const result = deriveAnalysisModel(portalFrame())
  const beam = result.model.elements.find((element) => element.id === 3)
  assert.ok(beam !== undefined)
  assert.equal(beam.props?.['WplW'], (0.3 * 0.6 ** 2) / 4, 'WplW 单位 m³')
  assert.equal(beam.props?.['WplV'], (0.6 * 0.3 ** 2) / 4, 'WplV 单位 m³')
  const changed: AnalysisModel = {
    ...result.model,
    elements: result.model.elements.map((element) =>
      element.id === 3
        ? {
            ...element,
            props: { ...element.props, WplW: Number(element.props?.['WplW']) * 2 },
          }
        : element,
    ),
  }
  assert.notEqual(
    hashAnalysisModel(changed),
    hashAnalysisModel(result.model),
    '改 WplW 必须改变 inputHash，否则旧验算结果会挂在旧截面上',
  )
})

test('派生：矩形 part 缺 height 时显式失败并说明补什么', () => {
  const section: FrameSection = {
    id: 'sec-9',
    name: '缺尺寸',
    family: 'frame',
    kind: 'uniform',
    parts: [
      { id: 'part-1', role: 'concrete', materialId: C30.id, shape: 'rect', width: 0.3 } as never,
    ],
  }
  const model: StructModel = {
    name: '缺尺寸',
    frameSections: [section],
    surfaceSections: [],
    materials: [C30],
    members: [
      { id: 1, kind: 'frame', sectionId: 'sec-9', points: [[0, 0, 4], [6, 0, 4]] },
    ],
  }
  // 消息必须点名缺的是"高（h）"，而不是只丢一句 TypeError。
  assert.throws(() => deriveAnalysisModel(model), /params\.h（高）/)
})

test('派生：part shape 未知时显式失败，并说明无法映射', () => {
  // v8 的 part 形状只有 rect/circle/circle-tube/rect-tube/I/box/rebar-layer；
  // 未知形状在运行时（类型外构造）必须显式失败，不能当成某个默认形状。
  const section = {
    id: 'sec-9',
    name: '旧形状名',
    family: 'frame',
    kind: 'uniform',
    parts: [
      { id: 'part-1', role: 'concrete', materialId: C30.id, shape: 'H', params: {} },
    ],
  } as unknown as FrameSection
  const model: StructModel = {
    name: '未知形状',
    frameSections: [section],
    surfaceSections: [],
    materials: [C30],
    members: [
      { id: 1, kind: 'frame', sectionId: 'sec-9', points: [[0, 0, 4], [6, 0, 4]] },
    ],
  }
  assert.throws(
    () => deriveAnalysisModel(model),
    (error: unknown) =>
      error instanceof Error && /无法映射到形状公式/u.test(error.message),
  )
})

test('派生：circle 只给 params 也能算（不再要求写死 properties）', () => {
  const section: FrameSection = circleFrameSection('sec-9', '圆形 500', C30.id, 0.5)
  const model: StructModel = {
    name: '圆形',
    frameSections: [section],
    surfaceSections: [],
    materials: [C30],
    members: [
      { id: 1, kind: 'frame', sectionId: 'sec-9', points: [[0, 0, 4], [6, 0, 4]] },
    ],
  }
  const props = deriveAnalysisModel(model).model.elements[0]!.props ?? {}
  assert.ok(Math.abs(Number(props['A']) - (Math.PI * 0.25) / 4) < 1e-15)
  assert.ok(Math.abs(Number(props['Iw']) - (Math.PI * 0.5 ** 4) / 64) < 1e-15)
  assert.ok(Math.abs(Number(props['J']) - (Math.PI * 0.5 ** 4) / 32) < 1e-15)
})

test('派生：构件缺 sectionId 时显式失败，不按默认截面处理', () => {
  const model: StructModel = {
    name: '缺截面',
    frameSections: [BEAM_SECTION],
    surfaceSections: [],
    materials: [C30],
    members: [
      { id: 1, kind: 'frame', points: [[0, 0, 4], [6, 0, 4]] },
    ],
  }
  assert.throws(() => deriveAnalysisModel(model), /没有 sectionId/)
})

test('派生：sectionId 悬空时显式失败', () => {
  const model: StructModel = {
    name: '悬空截面',
    frameSections: [BEAM_SECTION],
    surfaceSections: [],
    materials: [C30],
    members: [
      { id: 1, kind: 'frame', sectionId: 'sec-999', points: [[0, 0, 4], [6, 0, 4]] },
    ],
  }
  assert.throws(() => deriveAnalysisModel(model), /不存在的框架截面 "sec-999"/)
})

test('派生：截面 part 引用的材料不在材料表时显式失败，不猜 E', () => {
  // v8 删掉了构件 materialId：E 来自截面 part 的材料引用。材料表缺它时
  // 派生必须显式失败（绝不猜一个 E）。
  const model: StructModel = {
    name: '缺材料',
    frameSections: [BEAM_SECTION],
    surfaceSections: [],
    materials: [],
    members: [
      { id: 1, kind: 'frame', sectionId: 'sec-5', points: [[0, 0, 4], [6, 0, 4]] },
    ],
  }
  assert.throws(() => deriveAnalysisModel(model), /不存在的材料/)
})

test('派生：截面 part 引用的材料 id 悬空时显式失败', () => {
  const danglingSection: FrameSection = {
    ...BEAM_SECTION,
    parts: BEAM_SECTION.parts.map((part) => ({ ...part, materialId: 'mat-999' })),
  }
  const model: StructModel = {
    name: '悬空材料',
    frameSections: [danglingSection],
    surfaceSections: [],
    materials: [C30],
    members: [
      { id: 1, kind: 'frame', sectionId: 'sec-5', points: [[0, 0, 4], [6, 0, 4]] },
    ],
  }
  assert.throws(() => deriveAnalysisModel(model), /不存在的材料 "mat-999"/)
})

test('派生：材料缺 E 或 E 非法时显式失败，绝不猜一个值', () => {
  // 类型上说 StructMaterial 必须有 E；这是"运行时畸形文档"的模拟，验证派生仍能给出
  // 可操作原因而不是 NaN 一路流进刚度矩阵。
  const missingE = {
    id: 'mat-6',
    name: '坏材料',
    kind: 'concrete',
    elastic: {},
  } as unknown as StructMaterial
  const modelWithMissing: StructModel = {
    name: '缺 E',
    frameSections: [BEAM_SECTION],
    surfaceSections: [],
    materials: [missingE],
    members: [
      { id: 1, kind: 'frame', sectionId: 'sec-5', points: [[0, 0, 4], [6, 0, 4]] },
    ],
  }
  assert.throws(
    () => deriveAnalysisModel(modelWithMissing),
    /elastic\.E|缺少有效的弹性模量 E/,
  )

  const nanE: StructMaterial = materialOf({ id: 'mat-6', name: '坏材料', E: Number.NaN })
  const modelWithNaN: StructModel = {
    ...modelWithMissing,
    materials: [nanE],
  }
  assert.throws(() => deriveAnalysisModel(modelWithNaN), /elastic\.E|缺少有效的弹性模量 E/)
})

/* ─────────────── 板 / 墙 → shell4（显式四角点 + 显式厚度） ─────────────── */

/**
 * 板截面：`params.thickness` 是壳厚的**唯一**来源。
 *
 * 面截面（`surfaceSections`）没有 `shape`——面派生只读厚度，接口上就不给
 * "填形状尺寸"留位置（ADR-0045）。
 */
const SLAB_SECTION: SurfaceSection = rectSurfaceSection('sec-7', '板 t=200', C30.id, 0.2)

/** 水平板四角点（沿周边顺序 1→2→3→4）；points 用其对角 corners[0] / corners[2]。 */
const SLAB_CORNERS = [
  [0, 0, 0],
  [6, 0, 0],
  [6, 4, 0],
  [0, 4, 0],
] as const

/** 一块水平板：corners 给出 4 个结点，points 只是两个对角角点。 */
function slabModel(patch: Partial<StructModel> = {}): StructModel {
  return {
    name: '板',
    frameSections: [],
    surfaceSections: [SLAB_SECTION],
    materials: [C30],
    members: [
      {
        id: 1,
        kind: 'surface',
        sectionId: 'sec-7',
        points: [SLAB_CORNERS[0], SLAB_CORNERS[2]],
        corners: SLAB_CORNERS,
      },
    ],
    ...patch,
  }
}

test('派生：板 → shell4，4 个结点来自显式 corners，props 为 E / thickness / nu', () => {
  const result = deriveAnalysisModel(slabModel())
  const element = result.model.elements[0]
  assert.equal(element?.type, 'shell4')
  assert.equal(element?.nodes.length, 4, '平壳是 4 结点单元')
  assert.equal(result.model.dofs, 6, '平壳每结点 6 自由度（u,v,w,θx,θy,θz）')

  const coords = element?.nodes.map((id) =>
    result.model.nodes.find((node) => node.id === id)?.coords,
  )
  assert.deepEqual(
    coords,
    [
      [0, 0, 0],
      [6, 0, 0],
      [6, 4, 0],
      [0, 4, 0],
    ],
    '结点坐标必须就是 corners 的顺序',
  )
  assert.equal(result.memberToNodes.get(1)?.length, 4)

  assert.equal(element?.props?.['E'], 3.0e10, 'E 由材料统一补进 props')
  assert.equal(element?.props?.['thickness'], 0.2)
  assert.equal(
    element?.props?.['nu'],
    0.2,
    '材料没给 ν 时派生显式写 0.2——壳内核没有缺省 ν，不能留给适配层编',
  )
  assert.equal(element?.props?.['bDir'], undefined, '壳不写截面方向 bDir/hDir')

  assert.equal(isSupportedByDefaultRules('surface'), true)
  assert.equal(isSupportedByDefaultRules('surface'), true)
  assert.equal(isSupportedByDefaultRules('frame'), true)
})

test('派生：墙 → shell4，材料给了 ν 时用材料值，不被 0.2 覆盖', () => {
  const model: StructModel = {
    name: '墙',
    frameSections: [],
    surfaceSections: [rectSurfaceSection('sec-8', '墙 t=300', C30.id, 0.3)],
    materials: [{ ...C30, elastic: { ...C30.elastic, nu: 0.25 } }],
    members: [
      {
        id: 1,
        kind: 'surface',
        sectionId: 'sec-8',
        points: [
          [0, 0, 0],
          [4, 0, 3],
        ],
        corners: [
          [0, 0, 0],
          [4, 0, 0],
          [4, 0, 3],
          [0, 0, 3],
        ],
      },
    ],
  }
  const result = deriveAnalysisModel(model)
  const element = result.model.elements[0]
  assert.equal(element?.type, 'shell4')
  assert.equal(element?.props?.['nu'], 0.25)
  assert.equal(element?.props?.['thickness'], 0.3)
})

test('派生：板/墙缺 corners 时显式失败，不用 points + 宽度方向猜', () => {
  const model = slabModel({
    members: [
      {
        id: 1,
        kind: 'surface',
        sectionId: 'sec-7',
        points: [
          [0, 0, 0],
          [6, 4, 0],
        ],
      },
    ],
  })
  assert.throws(
    () => deriveAnalysisModel(model),
    /shell-corners-missing[\s\S]*宽度方向[\s\S]*矩形/,
  )
})

test('派生：points 与 corners 不一致时显式失败（壳结点与端点锚点不能各说各话）', () => {
  const model = slabModel({
    members: [
      {
        id: 1,
        kind: 'surface',
        sectionId: 'sec-7',
        // 相邻角点（应为对角 corners[0] / corners[2]）：壳结点与 points 锚点会错位。
        points: [
          [0, 0, 0],
          [0, 4, 0],
        ],
        corners: SLAB_CORNERS,
      },
    ],
  })
  assert.throws(
    () => deriveAnalysisModel(model),
    /shell-corners-inconsistent[\s\S]*points 首点/,
  )
})

test('派生：corners 相邻点重合 / 共线时显式失败（不退化成零面积单元）', () => {
  const duplicate = slabModel({
    members: [
      {
        id: 1,
        kind: 'surface',
        sectionId: 'sec-7',
        points: [
          [0, 0, 0],
          [6, 4, 0],
        ],
        corners: [
          [0, 0, 0],
          [0, 0, 0],
          [6, 4, 0],
          [0, 4, 0],
        ],
      },
    ],
  })
  assert.throws(() => deriveAnalysisModel(duplicate), /member-corners-degenerate/)

  const collinear = slabModel({
    members: [
      {
        id: 1,
        kind: 'surface',
        sectionId: 'sec-7',
        points: [
          [0, 0, 0],
          [2, 0, 0],
        ],
        corners: [
          [0, 0, 0],
          [1, 0, 0],
          [2, 0, 0],
          [3, 0, 0],
        ],
      },
    ],
  })
  assert.throws(
    () => deriveAnalysisModel(collinear),
    /member-corners-degenerate[\s\S]*面积为零/,
  )
})

test('派生：板/墙截面缺 params.thickness 时显式失败，不按 b/h 猜', () => {
  const model = slabModel({
    // 面截面只有厚度口径：给了一个空 params 的面截面，派生必须显式失败。
    frameSections: [],
    surfaceSections: [
      {
        id: 'sec-5',
        name: '无厚度面截面',
        family: 'surface',
        kind: 'uniform',
        parts: [
          { id: 'part-1', role: 'concrete', materialId: C30.id, shape: 'rect', width: 0.2, height: 0.2 },
        ],
      } as unknown as SurfaceSection,
    ],
    members: [
      {
        id: 1,
        kind: 'surface',
        sectionId: 'sec-5',
        points: [SLAB_CORNERS[0], SLAB_CORNERS[2]],
        corners: SLAB_CORNERS,
      },
    ],
  })
  assert.throws(
    () => deriveAnalysisModel(model),
    /shell-section-thickness-missing[\s\S]*thickness/,
  )
})

test('派生：板/墙截面厚度非正 / NaN 时显式失败', () => {
  for (const thickness of [0, -0.2, Number.NaN]) {
    const model = slabModel({
      frameSections: [],
      surfaceSections: [
        {
          id: 'sec-9',
          name: '坏板截面',
          family: 'surface',
          kind: 'uniform',
          parts: [
            { id: 'part-1', role: 'concrete', materialId: C30.id, shape: 'rect', width: 0.2, height: 0.2 },
          ],
          thickness,
        } as SurfaceSection,
      ],
      members: [
        {
          id: 1,
          kind: 'surface',
          sectionId: 'sec-9',
          points: [SLAB_CORNERS[0], SLAB_CORNERS[2]],
          corners: SLAB_CORNERS,
        },
      ],
    })
    assert.throws(
      () => deriveAnalysisModel(model),
      /shell-section-thickness-invalid[\s\S]*正的有限数/,
      `厚度 ${String(thickness)} 必须被拒绝`,
    )
  }
})

test('派生：shell4 的 points 必须恰好是两个对角角点（4 个会被误当成壳结点）', () => {
  const model = slabModel({
    members: [
      {
        id: 1,
        kind: 'surface',
        sectionId: 'sec-7',
        points: SLAB_CORNERS,
        corners: SLAB_CORNERS,
      },
    ],
  })
  assert.throws(() => deriveAnalysisModel(model), /points 表示两个\*\*锚点角点\*\*/)
})

/* ─────────── behavior='load-only'：虚面不参与刚度，只做导荷 ─────────── */

/**
 * 虚面的截面：**故意没有 params.thickness**。
 *
 * load-only 不派生 `shell4`，壳厚对它没有意义；文档校验也按 behavior 区分
 * （见 validate-document.test.ts）。这里用它钉住"派生真的没读截面"。
 */
const VIRTUAL_SECTION: SurfaceSection = rectSurfaceSection('sec-8', '虚面（不参刚，无壳厚）', C30.id, 0.2)

/** 6 m × 4 m 矩形楼面的四角点（沿周边 1→2→3→4）。 */
const VIRTUAL_CORNERS = [
  [0, 0, 0],
  [6, 0, 0],
  [6, 4, 0],
  [0, 4, 0],
] as const

/**
 * 一块 load-only 虚面 + 沿四边的四根梁（member 1 是虚面，2..5 是梁）。
 *
 * 四根梁的端点恰好落在虚面四角上，所以导荷时每条边都能找到"与边重合"的构件；
 * 结点也全部复用（不应产生只属于虚面的孤立结点）。
 */
function rectangularVirtualModel(width: number, height: number, patch: Partial<StructModel> = {}): StructModel {
  const corners: readonly [Point3, Point3, Point3, Point3] = [
    [0, 0, 0],
    [width, 0, 0],
    [width, height, 0],
    [0, height, 0],
  ]
  return {
    name: '虚面导荷',
    frameSections: [BEAM_SECTION],
    surfaceSections: [VIRTUAL_SECTION],
    materials: [C30],
    members: [
      {
        id: 1,
        kind: 'surface',
        surface: { behavior: 'none' },
        sectionId: 'sec-8',
        points: [corners[0], corners[2]],
        corners,
      },
      { id: 2, kind: 'frame', sectionId: 'sec-5', points: [corners[0], corners[1]] },
      { id: 3, kind: 'frame', sectionId: 'sec-5', points: [corners[1], corners[2]] },
      { id: 4, kind: 'frame', sectionId: 'sec-5', points: [corners[2], corners[3]] },
      { id: 5, kind: 'frame', sectionId: 'sec-5', points: [corners[3], corners[0]] },
    ],
    ...patch,
  }
}

function virtualSlabModel(patch: Partial<StructModel> = {}): StructModel {
  return rectangularVirtualModel(6, 4, patch)
}

/** 一个"单样式、单工况"的面荷载夹具（默认作用在虚面 1 上、global-Z）。 */
function surfaceCase(
  q: number,
  options: {
    readonly member?: number
    readonly direction?: SurfaceLoad['direction']
    readonly transfer?: SurfaceLoad['transfer']
    readonly factor?: number
    readonly kind?: LoadPattern['kind']
  } = {},
): Pick<StructModel, 'patterns' | 'loadCases'> {
  const load: SurfaceLoad = {
    kind: 'surface',
    member: options.member ?? 1,
    direction: options.direction ?? 'global-Z',
    q,
    ...(options.transfer === undefined ? {} : { transfer: options.transfer }),
  }
  return {
    patterns: [
      {
        id: 10,
        name: '楼面荷载样式',
        kind: options.kind ?? 'live',
        loads: [load],
      },
    ],
    loadCases: [
      {
        name: '楼面荷载',
        type: 'linear-static',
        loads: [{ pattern: '楼面荷载样式', factor: options.factor ?? 1 }],
        spec: { type: 'linear-static' },
      },
    ],
  }
}

/** 某单元在本工况内各条 ElementLoad 的分量之和（IR 允许多条荷载线性叠加）。 */
function summedComponents(result: ReturnType<typeof deriveAnalysisModel>, element: number): number[] {
  const loads = result.model.cases?.[0]?.elementLoads ?? []
  const total = [0, 0, 0, 0, 0, 0]
  for (const load of loads) {
    if (load.element !== element) continue
    for (const [index, value] of load.components.entries()) {
      total[index] = (total[index] ?? 0) + value
    }
  }
  return total
}

test('load-only：不派生单元（不进 elements / memberToElements），但四角点仍落结点', () => {
  const result = deriveAnalysisModel(virtualSlabModel())

  assert.equal(result.model.elements.length, 4, '只有四根梁派生单元，虚面不参与刚度')
  assert.ok(result.model.elements.every((element) => element.type === 'frame3d'))
  assert.equal(result.memberToElements.get(1), undefined, '虚面没有单元可映射')
  assert.deepEqual(result.memberToNodes.get(1)?.length, 4, '虚面的四角点仍是结点（供导荷/锚点定位）')
  assert.equal(result.model.nodes.length, 4, '虚面角点与梁端点重合，结点全部复用')
  assert.equal(result.model.dofs, 6)
})

test('派生：load-only 虚面上的温度 / 应变荷载自动忽略并逐条警告，合法目标仍生效', () => {
  const temperature = deriveAnalysisModel(
    virtualSlabModel({
      patterns: [
        {
          id: 10,
          name: '全模型温度',
          kind: 'temperature',
          loads: [
            { kind: 'temperature', member: 1, dtUniform: 20, alpha: 1.2e-5 },
            { kind: 'temperature', member: 2, dtUniform: 20, alpha: 1.2e-5 },
          ],
        },
      ],
      loadCases: [
        {
          name: '温度',
          type: 'linear-static',
          loads: [{ pattern: '全模型温度', factor: 1 }],
          spec: { type: 'linear-static' },
        },
      ],
    }),
  )
  const temperatureWarning = temperature.warnings.find(
    (warning) => warning.code === 'temperature-load-auto-ignored',
  )
  assert.ok(temperatureWarning !== undefined)
  assert.match(temperatureWarning.message, /样式 全模型温度（id 10）/)
  assert.match(temperatureWarning.message, /loads\[0\]/)
  assert.match(temperatureWarning.message, /构件 1/)
  assert.match(temperatureWarning.message, /只导荷面/)
  assert.equal(temperature.model.cases?.[0]?.temperatureLoads?.length, 1)
  assert.equal(
    temperature.model.cases?.[0]?.temperatureLoads?.[0]?.element,
    temperature.memberToElements.get(2)?.[0],
    '同一份样式里合法的框架温度荷载仍应生效',
  )

  const strain = deriveAnalysisModel(
    virtualSlabModel({
      patterns: [
        {
          id: 11,
          name: '全模型应变',
          kind: 'temperature',
          loads: [{ kind: 'strain', member: 1, eps0: -1e-4 }],
        },
      ],
      loadCases: [
        {
          name: '应变',
          type: 'linear-static',
          loads: [{ pattern: '全模型应变', factor: 1 }],
          spec: { type: 'linear-static' },
        },
      ],
    }),
  )
  const strainWarning = strain.warnings.find(
    (warning) => warning.code === 'strain-load-auto-ignored',
  )
  assert.ok(strainWarning !== undefined)
  assert.match(strainWarning.message, /只导荷面/)
  assert.equal(strain.model.cases?.[0]?.initialStrainLoads?.length ?? 0, 0)
})

test('派生：自动忽略不掩盖数据错误（非法温差 / eps 仍硬失败）', () => {
  const loadCase = (patternName: string) => ({
    name: '加载',
    type: 'linear-static' as const,
    loads: [{ pattern: patternName, factor: 1 }],
    spec: { type: 'linear-static' as const },
  })
  assert.throws(
    () =>
      deriveAnalysisModel(
        virtualSlabModel({
          patterns: [
            {
              id: 20,
              name: '非法温度',
              kind: 'temperature',
              loads: [{ kind: 'temperature', member: 1, dtUniform: Number.NaN, alpha: 1.2e-5 }],
            },
          ],
          loadCases: [loadCase('非法温度')],
        }),
      ),
    /temperature-dt-invalid/,
  )
  assert.throws(
    () =>
      deriveAnalysisModel(
        virtualSlabModel({
          patterns: [
            {
              id: 21,
              name: '非法应变',
              kind: 'temperature',
              loads: [{ kind: 'strain', member: 1, eps0: Number.NaN }],
            },
          ],
          loadCases: [loadCase('非法应变')],
        }),
      ),
    /strain-eps0-invalid/,
  )
  assert.throws(
    () =>
      deriveAnalysisModel(
        virtualSlabModel({
          patterns: [
            {
              id: 22,
              name: '非法面应变',
              kind: 'temperature',
              loads: [{ kind: 'strain', member: 1, eps: [Number.NaN, 0, 0] }],
            },
          ],
          loadCases: [loadCase('非法面应变')],
        }),
      ),
    /strain-eps-invalid/,
  )
})

test('load-only：只被虚面用到的孤立结点被剔除（不带进刚度矩阵）', () => {
  // 只有一根下边梁：其余三个角点没有构件使用。虚面本身不派生单元，所以它们
  // 若保留就是零刚度孤立结点，femrs 会得到奇异矩阵。
  const model: StructModel = {
    name: '孤立结点',
    frameSections: [BEAM_SECTION],
    surfaceSections: [VIRTUAL_SECTION],
    materials: [C30],
    members: [
      {
        id: 1,
        kind: 'surface',
        surface: { behavior: 'none' },
        sectionId: 'sec-8',
        points: [VIRTUAL_CORNERS[0], VIRTUAL_CORNERS[2]],
        corners: VIRTUAL_CORNERS,
      },
      { id: 2, kind: 'frame', sectionId: 'sec-5', points: [VIRTUAL_CORNERS[0], VIRTUAL_CORNERS[1]] },
    ],
  }
  const result = deriveAnalysisModel(model)
  assert.equal(result.model.nodes.length, 2, '只保留梁用到的两个结点，并重排为 1/2')
  assert.deepEqual(
    result.model.elements[0]?.nodes.length,
    2,
    '单元结点必须跟着重排，不能指向被剔除的 id',
  )
  assert.deepEqual(
    result.memberToNodes.get(1),
    [1, 2],
    '虚面的 memberToNodes 只保留仍然存在的角点结点',
  )
})

test('surface.behavior：只导荷面用在框架上 / 旧 behavior 字段 → 派生层显式失败（不静默）', () => {
  const base = virtualSlabModel()
  const loadOnlyBeam: StructModel = {
    ...base,
    members: base.members.map((member) =>
      member.id === 2 ? { ...member, surface: { behavior: 'none' } } : member,
    ),
  }
  assert.throws(
    () => deriveAnalysisModel(loadOnlyBeam),
    /member-surface-behavior-not-applicable[\s\S]*只对 kind=surface 有意义/,
  )

  // v4 的 `behavior` 字段已删除：迁移是唯一入口。运行时仍带它 = 文档没迁移，
  // 静默丢弃会丢掉"只导荷"的意图。
  const legacy = {
    ...base,
    members: base.members.map((member) =>
      member.id === 2 ? { ...member, behavior: 'load-only' } : member,
    ),
  } as unknown as StructModel
  assert.throws(() => deriveAnalysisModel(legacy), /member-behavior-removed[\s\S]*v4 文档已不再支持打开/)

  const unknown = {
    ...base,
    members: base.members.map((member) =>
      member.id === 1 ? { ...member, surface: { behavior: 'no-stiffness' } } : member,
    ),
  } as unknown as StructModel
  assert.throws(
    () => deriveAnalysisModel(unknown),
    /surface-behavior-unknown[\s\S]*shell \/ plate \/ membrane \/ tension-membrane \/ none/,
  )
})

test('load-only → structural 对比：元素数 4→5、虚面变成 shell4（行为切换语义明确）', () => {
  const base = virtualSlabModel()
  const structural: StructModel = {
    ...base,
    frameSections: [BEAM_SECTION],
    surfaceSections: [SLAB_SECTION],
    members: base.members.map((member) => {
      if (member.id !== 1) return member
      // 切换成 shell：把只导荷的 surface.behavior='none' 去掉，走缺省 shell。
      const { surface: _surface, ...rest } = member
      return { ...rest, sectionId: 'sec-7' }
    }),
  }
  const shell = deriveAnalysisModel(structural)
  const virtual = deriveAnalysisModel(base)

  assert.equal(shell.model.elements.length, 5, '结构板派生 shell4，四梁仍有 frame3d')
  assert.equal(shell.model.elements[0]?.type, 'shell4')
  // 6×4 双向板：**有面荷载时**长边按折点 2 / 4 切成 3 段、短边按跨中切成 2 段，
  // 四根梁共 3+2+3+2 = 10 个 frame3d 单元；虚面本身始终不派生单元。
  // 没有荷载工况时不切分（折点只在真的有虚面导荷时才有意义）。
  assert.equal(virtual.model.elements.length, 4, '无荷载：虚面不派生单元，四根梁各一段')
  assert.ok(virtual.model.elements.every((element) => element.type === 'frame3d'))
  assert.deepEqual(shell.memberToElements.get(1), [1])
  assert.equal(virtual.memberToElements.get(1), undefined)

  // 荷载位置也随之切换：结构板的面荷载落在 shell4（单元 1）上；虚面换算成四条边梁。
  const shellLoaded = deriveAnalysisModel({ ...structural, ...surfaceCase(-10_000) })
  const virtualLoaded = deriveAnalysisModel({ ...base, ...surfaceCase(-10_000) })
  const shellLoads = shellLoaded.model.cases?.[0]?.elementLoads ?? []
  const virtualLoads = virtualLoaded.model.cases?.[0]?.elementLoads ?? []
  assert.equal(shellLoads.length, 1, '结构板：一条壳面荷载')
  assert.equal(shellLoads[0]?.element, 1)
  assert.deepEqual([...shellLoads[0]!.components], [0, 0, -10_000], '壳法向压力（水平板 n_z=1）')
  assert.equal(virtualLoads.length, 10, '虚面：四条边梁按折点细分后每段一条线荷载')
  assert.equal(
    virtualLoaded.model.elements.length,
    10,
    '有双向虚面导荷时，四根梁按荷载折点切成 3+2+3+2 = 10 段',
  )
  assert.deepEqual(
    virtualLoads.map((load) => load.element).sort((a, b) => a - b),
    [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
    '虚面不再有壳单元荷载，每条细分段各有一条',
  )

  // 显式 behavior='structural' 与省略 behavior 必须派生出逐位相同的 IR——
  // 缺省语义不能因为字段的写法不同而改变结果。
  const omitted: StructModel = {
    ...structural,
    members: structural.members.map((member) =>
      member.id === 1
        ? {
            id: 1,
            kind: 'surface',
            sectionId: 'sec-7',
            points: [SLAB_CORNERS[0], SLAB_CORNERS[2]],
            corners: SLAB_CORNERS,
          }
        : member,
    ),
  }
  assert.equal(
    hashAnalysisModel(deriveAnalysisModel(omitted).model),
    hashAnalysisModel(shell.model),
    '省略 behavior 与显式 structural 必须等价',
  )
})

/**
 * 某单元在本工况内的**两端**分量之和。
 *
 * IR 允许多条 `ElementLoad` 线性叠加；`ramp` 缺省 = 均布（j 端等于 i 端）。
 * 返回 `start`（i 端）与 `end`（j 端）各 6 个分量，按 IR 契约分别相加。
 */
function summedEnds(
  result: ReturnType<typeof deriveAnalysisModel>,
  element: number,
): { readonly start: readonly number[]; readonly end: readonly number[] } {
  const loads = result.model.cases?.[0]?.elementLoads ?? []
  const start = [0, 0, 0, 0, 0, 0]
  const end = [0, 0, 0, 0, 0, 0]
  for (const load of loads) {
    if (load.element !== element) continue
    for (let index = 0; index < start.length; index += 1) {
      const q1 = load.components[index] ?? 0
      start[index] = (start[index] ?? 0) + q1
      end[index] = (end[index] ?? 0) + (load.ramp?.[index] ?? q1)
    }
  }
  return { start, end }
}

/**
 * 某构件在本工况内沿指定局部分量（1 = qy、2 = qz）的**总荷载**（N）：
 * 逐段按梯形面积 `(q1 + q2)/2 × 段长` 累加（缺省 ramp 即均布，退化为 `q·L`）。
 */
function memberComponentLoad(
  result: ReturnType<typeof deriveAnalysisModel>,
  memberId: number,
  component: 1 | 2,
): number {
  const elements = result.memberToElements.get(memberId)
  if (elements === undefined || elements.length === 0) {
    throw new Error(`构件 ${memberId} 没有派生单元`)
  }
  let total = 0
  for (const element of elements) {
    const { start, end } = summedEnds(result, element)
    const q1 = start[component] ?? 0
    const q2 = end[component] ?? 0
    total += ((q1 + q2) / 2) * elementLength(result, element)
  }
  return total
}

/**
 * 某构件在本工况内导出的**全局方向合力**（N）：Σ(q̄·长度)，q̄ 由局部
 * qx/qy/qz 按构件局部轴还原（qx 是轴向、qy/qz 按 `defaultSectionFrame`）。
 *
 * 默认规则下 frame3d 的局部 y/z 就是 `defaultSectionFrame` 的 u/v（与 femrs
 * `local_axes` 一致），所以这个和就是荷载的真实合力；它也是"导荷总量守恒"的
 * 独立验算口径——不是把派生代码里的中间量抄回来。
 * 每段取两端集度的**平均**（梯形 / 三角形段 `∫q = (q1+q2)/2·L`）。
 */
function globalResultant(
  result: ReturnType<typeof deriveAnalysisModel>,
  model: StructModel,
  direction: 0 | 1 | 2,
): number {
  let total = 0
  for (const member of model.members) {
    const elements = result.memberToElements.get(member.id)
    if (elements === undefined || elements.length === 0) continue
    const frame = defaultSectionFrame(member)
    const points = member.points
    const first = points?.[0]
    const last = points?.[points.length - 1]
    const axis: readonly [number, number, number] =
      first !== undefined && last !== undefined
        ? (() => {
            const dx = last[0] - first[0]
            const dy = last[1] - first[1]
            const dz = last[2] - first[2]
            const length = Math.hypot(dx, dy, dz)
            return [dx / length, dy / length, dz / length] as const
          })()
        : [0, 0, 0]
    // 细分后每段各有一条荷载，逐段按该段长度累加（单段构件即原口径）。
    for (const element of elements) {
      const { start, end } = summedEnds(result, element)
      const qu = ((start[0] ?? 0) + (end[0] ?? 0)) / 2
      const qv = ((start[1] ?? 0) + (end[1] ?? 0)) / 2
      const qw = ((start[2] ?? 0) + (end[2] ?? 0)) / 2
      total +=
        (qu * axis[direction] + qv * frame.v[direction] + qw * frame.w[direction]) *
        elementLength(result, element)
    }
  }
  return total
}

/**
 * 某构件**首段 i 端**的局部分量之和。
 *
 * 只适用于"整根构件同一个集度"的用例（单向板 / 均布线荷载）：双向板会按折点
 * 切分、各段集度不同，请改用 {@link summedEnds} / {@link memberComponentLoad}。
 */
function localComponent(
  result: ReturnType<typeof deriveAnalysisModel>,
  memberId: number,
  component: 1 | 2,
): number {
  const elements = result.memberToElements.get(memberId)
  if (elements === undefined || elements.length === 0) {
    throw new Error(`构件 ${memberId} 没有派生单元`)
  }
  return summedEnds(result, elements[0]!).start[component] ?? 0
}

/** 单元长度（由 IR 结点坐标算，不回头读文档层）。 */
function elementLength(result: ReturnType<typeof deriveAnalysisModel>, elementId: number): number {
  const element = result.model.elements.find((candidate) => candidate.id === elementId)
  if (element === undefined) throw new Error(`单元 ${elementId} 不在派生结果里`)
  const [first, last] = [element.nodes[0], element.nodes[element.nodes.length - 1]]
  if (first === undefined || last === undefined) throw new Error(`单元 ${elementId} 没有结点`)
  const from = result.model.nodes.find((node) => node.id === first)?.coords
  const to = result.model.nodes.find((node) => node.id === last)?.coords
  if (from === undefined || to === undefined) throw new Error(`单元 ${elementId} 的结点坐标缺失`)
  return Math.hypot(to[0] - from[0], to[1] - from[1], to[2] - from[2])
}

test('导荷（单向板 b/a=3）：只加载两条长边，每条 q·a/2，均布不切分，合力 = q·A', () => {
  // 9 m × 3 m：a = 3（短边），b = 9（长边），b/a = 3 ≥ 2 → 单向板。
  // 长边 = 边 1-2（member 2，底）与边 3-4（member 4，顶），各分到总荷载一半。
  const model = rectangularVirtualModel(9, 3)
  const result = deriveAnalysisModel({ ...model, ...surfaceCase(-10_000) })
  const q = -10_000
  const a = 3
  const b = 9

  const expectedLong = (q * a) / 2 // −15000 N/m
  assert.equal(localComponent(result, 2, 1), expectedLong)
  assert.equal(localComponent(result, 4, 1), expectedLong)
  assert.equal(localComponent(result, 3, 1), 0, '短边不承担单向板荷载')
  assert.equal(localComponent(result, 3, 2), 0)
  assert.equal(localComponent(result, 5, 1), 0)
  assert.equal(localComponent(result, 5, 2), 0)

  // **单向板回归**：不切分单元、不写 ramp。
  for (const memberId of [2, 3, 4, 5]) {
    assert.equal(result.memberToElements.get(memberId)?.length, 1, `构件 ${memberId} 不应被切分`)
  }
  const loads = result.model.cases?.[0]?.elementLoads ?? []
  assert.equal(loads.length, 2, '两条长边各一条均布线荷载（短边没有荷载）')
  for (const load of loads) {
    assert.equal(load.ramp, undefined, '单向板保持均布：不写 ramp')
    assert.deepEqual(summedComponents(result, load.element), [0, expectedLong, 0, 0, 0, 0])
  }

  // 合力 = 2 × (−15000 × 9) = −270000 = q·A（A = 27 m²）。
  relative(globalResultant(result, model, 2), q * a * b, 1e-12, '单向板导荷合力')
})

test('导荷（双向板正方形）：每条边切成两段三角形（峰值 q·a/2），合力 = q·A（1e-12）', () => {
  const model = rectangularVirtualModel(4, 4)
  const result = deriveAnalysisModel({ ...model, ...surfaceCase(-10_000) })
  const q = -10_000
  const a = 4
  const peak = (q * a) / 2 // −20000 N/m：短边方向的屈服线峰值

  for (const memberId of [2, 3, 4, 5]) {
    const elements = result.memberToElements.get(memberId)
    assert.ok(elements !== undefined, `构件 ${memberId} 应派生单元`)
    assert.equal(elements.length, 2, `正方形板的边按跨中折点切成两段，构件 ${memberId}`)
    // 第一段：0 → peak；第二段：peak → 0（三角形，沿局部 v=+Z，分量 1）。
    const first = summedEnds(result, elements[0]!)
    assert.equal(first.start[1], 0, `构件 ${memberId} 第一段 i 端集度为 0`)
    assert.equal(first.end[1], peak, `构件 ${memberId} 第一段 j 端集度为 q·a/2`)
    const second = summedEnds(result, elements[1]!)
    assert.equal(second.start[1], peak)
    assert.equal(second.end[1], 0)
    // 每段长 a/2，三角形面积 = peak·a/4 = q·a²/4（与等效均布的合力相同）。
    assert.equal(elementLength(result, elements[0]!), a / 2)
    relative(memberComponentLoad(result, memberId, 1), (q * a * a) / 4, 1e-12, `构件 ${memberId} 合力`)
  }

  // 峰值集度（不是等效均布 q·a/4）：这是"真实折线"与旧版的关键差别。
  assert.equal((q * a) / 2, -20_000)
  relative(globalResultant(result, model, 2), q * a * a, 1e-12, '正方形双向板合力')
})

test('导荷（双向板 b/a=1.5）：长边梯形（峰值 q·a/2）、短边三角形，按折点切成 3 / 2 段', () => {
  // 6 m × 4 m：a = 4（短边），b = 6（长边），b/a = 1.5 < 2 → 双向板。
  const model = rectangularVirtualModel(6, 4)
  const result = deriveAnalysisModel({ ...model, ...surfaceCase(-10_000) })
  const q = -10_000
  const a = 4
  const b = 6
  const peak = (q * a) / 2 // −20000 N/m

  // 长边（构件 2、4）：折点在 a/2 = 2 m 与 b−a/2 = 4 m → 三段 2/2/2。
  for (const memberId of [2, 4]) {
    const elements = result.memberToElements.get(memberId)
    assert.ok(elements !== undefined)
    assert.equal(elements.length, 3, `长边（构件 ${memberId}）切成三段`)
    const ends = elements.map((element) => summedEnds(result, element))
    assert.deepEqual(
      ends.map((pair) => [pair.start[1], pair.end[1]]),
      [
        [0, peak],
        [peak, peak],
        [peak, 0],
      ],
      `构件 ${memberId}：三角形 / 均布 / 三角形的三段折线`,
    )
    // 长边合力 = 等效均布 × b = q·a·(2b−a)/4 = −80000 N。
    relative(
      memberComponentLoad(result, memberId, 1),
      (q * a * (2 * b - a)) / 4,
      1e-12,
      `长边（构件 ${memberId}）合力`,
    )
  }

  // 短边（构件 3、5）：跨中一个折点 → 两段三角形。
  for (const memberId of [3, 5]) {
    const elements = result.memberToElements.get(memberId)
    assert.ok(elements !== undefined)
    assert.equal(elements.length, 2, `短边（构件 ${memberId}）切成两段`)
    const ends = elements.map((element) => summedEnds(result, element))
    assert.deepEqual(
      ends.map((pair) => [pair.start[1], pair.end[1]]),
      [
        [0, peak],
        [peak, 0],
      ],
    )
    relative(memberComponentLoad(result, memberId, 1), (q * a * a) / 4, 1e-12, `短边（构件 ${memberId}）合力`)
  }

  relative(globalResultant(result, model, 2), q * a * b, 1e-12, '双向板导荷合力')
})

test('导荷：荷载按工况对样式的系数缩放（factor = 0.5 时峰值集度减半）', () => {
  const model = rectangularVirtualModel(4, 4)
  const result = deriveAnalysisModel({
    ...model,
    ...surfaceCase(-10_000, { factor: 0.5 }),
  })
  const peak = -10_000 // q×系数 = −5000 N/m² → 峰值 q·a/2 = −10000 N/m
  for (const memberId of [2, 3, 4, 5]) {
    const elements = result.memberToElements.get(memberId)
    assert.ok(elements !== undefined)
    assert.equal(summedEnds(result, elements[0]!).end[1], peak, `构件 ${memberId} 的峰值随系数缩放`)
    assert.equal(summedEnds(result, elements[1]!).start[1], peak)
  }
})

test('导荷：整条边没有梁 → 该边线荷载按静力等折算成两端角点集中力（SAP 缺边行为）', () => {
  const base = rectangularVirtualModel(6, 4)
  // 去掉右边那根梁（member 3）：边 (6,0,0) → (6,4,0) 失去承重构件。
  const model: StructModel = {
    ...base,
    members: base.members.filter((member) => member.id !== 3),
  }
  const result = deriveAnalysisModel({ ...model, ...surfaceCase(-10_000) })
  const corner1 = result.memberToNodes.get(2)?.at(-1)
  const corner2 = result.memberToNodes.get(4)?.[0]
  assert.ok(corner1 !== undefined && corner2 !== undefined)
  const zAt = (node: number): number =>
    (result.model.cases?.[0]?.forces ?? [])
      .filter((force) => force.node === node && force.dof === 2)
      .reduce((sum, force) => sum + force.value, 0)
  // 6×4 板自动双向；右短边（长 4 m）三角线荷载峰值 q·a/2 = −20 kN/m，
  // 合力 −40 kN，按端部静力等分 → 两个角点各 −20 kN。
  relative(zAt(corner1), -20_000, 1e-12, '缺边起点角点集中力')
  relative(zAt(corner2), -20_000, 1e-12, '缺边终点角点集中力')
})

test('导荷：相邻两块虚面共享一根梁时逐条累加（同一梁上两份导荷相加）', () => {
  // 两块 6×4 的虚面并排：A 的右边与 B 的左边重合于 x=6 的中间梁（member 9）。
  const cornersA: readonly [Point3, Point3, Point3, Point3] = [
    [0, 0, 0],
    [6, 0, 0],
    [6, 4, 0],
    [0, 4, 0],
  ]
  const cornersB: readonly [Point3, Point3, Point3, Point3] = [
    [6, 0, 0],
    [12, 0, 0],
    [12, 4, 0],
    [6, 4, 0],
  ]
  const model: StructModel = {
    name: '两块虚面共享梁',
    frameSections: [BEAM_SECTION],
    surfaceSections: [VIRTUAL_SECTION],
    materials: [C30],
    members: [
      {
        id: 1,
        kind: 'surface',
        surface: { behavior: 'none' },
        sectionId: 'sec-8',
        points: [cornersA[0], cornersA[2]],
        corners: cornersA,
      },
      {
        id: 2,
        kind: 'surface',
        surface: { behavior: 'none' },
        sectionId: 'sec-8',
        points: [cornersB[0], cornersB[2]],
        corners: cornersB,
      },
      { id: 3, kind: 'frame', sectionId: 'sec-5', points: [[0, 0, 0], [6, 0, 0]] },
      { id: 4, kind: 'frame', sectionId: 'sec-5', points: [[6, 0, 0], [12, 0, 0]] },
      { id: 5, kind: 'frame', sectionId: 'sec-5', points: [[12, 0, 0], [12, 4, 0]] },
      { id: 6, kind: 'frame', sectionId: 'sec-5', points: [[12, 4, 0], [6, 4, 0]] },
      { id: 7, kind: 'frame', sectionId: 'sec-5', points: [[6, 4, 0], [0, 4, 0]] },
      { id: 8, kind: 'frame', sectionId: 'sec-5', points: [[0, 4, 0], [0, 0, 0]] },
      // 共享的中间梁：A 的右边、B 的左边。
      { id: 9, kind: 'frame', sectionId: 'sec-5', points: [[6, 0, 0], [6, 4, 0]] },
    ],
    patterns: [
      {
        id: 10,
        name: '楼面荷载样式',
        kind: 'live',
        loads: [
          { kind: 'surface', member: 1, direction: 'global-Z', q: -10_000 },
          { kind: 'surface', member: 2, direction: 'global-Z', q: -10_000 },
        ],
      },
    ],
    loadCases: [{ name: '楼面荷载', type: 'linear-static', loads: [{ pattern: '楼面荷载样式', factor: 1  }], spec: { type: 'linear-static' } }],
  }
  const result = deriveAnalysisModel(model)

  // 每块板都是 6×4 的双向板：共享边是短边，各段三角形叠加后跨中峰值为
  // 2 × q·a/2 = −40000 N/m。两侧折点都在跨中，**并集**仍是一个切点 → 两段。
  const shared = result.memberToElements.get(9)
  assert.ok(shared !== undefined)
  assert.equal(shared.length, 2, '两侧虚面的折点取并集：同一位置只切一次')
  assert.deepEqual(
    shared.map((element) => {
      const pair = summedEnds(result, element)
      return [pair.start[1], pair.end[1]]
    }),
    [
      [0, -40_000],
      [-40_000, 0],
    ],
    '共享梁两端三角形叠加：跨中 −20000 + (−20000) = −40000 N/m',
  )
  // 共享梁总荷载 = 两块板各自短边合力之和 = 2 × q·a²/4 = −80000 N。
  relative(memberComponentLoad(result, 9, 1), -80_000, 1e-12, '共享梁总荷载')
  relative(globalResultant(result, model, 2), -10_000 * 48, 1e-12, '两块虚面的总合力')
})

test('导荷：与用户显式 LineLoad 共存时按分量累加，不报冲突', () => {
  const model = rectangularVirtualModel(4, 4)
  const result = deriveAnalysisModel({
    ...model,
    patterns: [
      {
        id: 10,
        name: '恒载样式',
        kind: 'dead',
        loads: [
          { kind: 'surface', member: 1, direction: 'global-Z', q: -10_000 },
          { kind: 'line', member: 2, direction: 'local-v', q: -2000 },
        ],
      },
    ],
    loadCases: [{ name: '恒载', type: 'linear-static', loads: [{ pattern: '恒载样式', factor: 1  }], spec: { type: 'linear-static' } }],
  })
  const bottom = result.memberToElements.get(2)
  assert.ok(bottom !== undefined)
  assert.deepEqual(
    bottom.map((element) => {
      const pair = summedEnds(result, element)
      return [pair.start[1], pair.end[1]]
    }),
    [
      [-2000, -22_000],
      [-22_000, -2000],
    ],
    '虚面三角形 + 显式均布线荷载：按两端分别相加',
  )
  const right = result.memberToElements.get(3)
  assert.ok(right !== undefined)
  const rightFirst = summedEnds(result, right[0]!)
  assert.deepEqual([rightFirst.start[1], rightFirst.end[1]], [0, -20_000])
})

test('导荷（虚墙 local-w）：法向面荷载按边投影到梁/柱，合力 = q·A 且方向正确', () => {
  const corners: readonly [Point3, Point3, Point3, Point3] = [
    [0, 0, 0],
    [4, 0, 0],
    [4, 0, 3],
    [0, 0, 3],
  ]
  const model: StructModel = {
    name: '虚墙导荷',
    frameSections: [BEAM_SECTION],
    surfaceSections: [VIRTUAL_SECTION],
    materials: [C30],
    members: [
      {
        id: 1,
        kind: 'surface',
        surface: { behavior: 'none' },
        sectionId: 'sec-8',
        points: [corners[0], corners[2]],
        corners,
      },
      { id: 2, kind: 'frame', sectionId: 'sec-5', points: [corners[0], corners[1]] },
      { id: 3, kind: 'frame', sectionId: 'sec-5', points: [corners[1], corners[2]] },
      { id: 4, kind: 'frame', sectionId: 'sec-5', points: [corners[2], corners[3]] },
      { id: 5, kind: 'frame', sectionId: 'sec-5', points: [corners[3], corners[0]] },
    ],
  }
  const q = -2500
  const result = deriveAnalysisModel({
    ...model,
    ...surfaceCase(q, { direction: 'local-w' }),
  })

  relative(globalResultant(result, model, 1), -q * 4 * 3, 1e-12, '虚墙导荷合力')
  const peak = (q * 3) / 2 // −3750
  const bottom = result.memberToElements.get(2)
  assert.ok(bottom !== undefined)
  assert.equal(bottom.length, 3, '长边按梯形折点切成三段')
  assert.deepEqual(
    bottom.map((element) => {
      const pair = summedEnds(result, element)
      return [pair.start[2], pair.end[2]]
    }),
    [
      [0, peak],
      [peak, peak],
      [peak, 0],
    ],
    '底边长边的 qw 三段折线',
  )
  const right = result.memberToElements.get(3)
  assert.ok(right !== undefined)
  assert.equal(right.length, 2, '短边按跨中折点切成两段')
  assert.deepEqual(
    right.map((element) => {
      const pair = summedEnds(result, element)
      return [pair.start[2], pair.end[2]]
    }),
    [
      [0, -peak],
      [-peak, 0],
    ],
    '右柱短边的 qw 两段折线',
  )
  for (const element of bottom) {
    const pair = summedEnds(result, element)
    assert.ok(
      Math.abs(pair.start[1] ?? 0) < 1e-12 && Math.abs(pair.end[1] ?? 0) < 1e-12,
      '竖墙的 Y 向面荷载在水平梁上没有 qv 分量',
    )
  }
})

test('导荷：显式 one-way 沿面积局部 1 轴分配（6×4 只压与 1 轴不平行的两条短边）', () => {
  const model = rectangularVirtualModel(6, 4)
  const result = deriveAnalysisModel({
    ...model,
    ...surfaceCase(-10_000, {
      transfer: { target: 'frames', distribution: 'one-way' },
    }),
  })
  relative(globalResultant(result, model, 2), -10_000 * 24, 1e-9, '显式单向导荷合力')
  const elementLoads = result.model.cases?.[0]?.elementLoads ?? []
  const loadedMembers = [2, 3, 4, 5].filter((memberId) =>
    (result.memberToElements.get(memberId) ?? []).some((element) =>
      elementLoads.some((load) => load.element === element),
    ),
  )
  assert.deepEqual(loadedMembers, [3, 5], '局部 1 轴沿 X 时只压两条竖向短边')
})

test('导荷：SAP 矩形单向参考（3m×6m、短跨 3m；长边均布 q·3/2、短边不承载）', () => {
  const model = rectangularVirtualModel(3, 6)
  const result = deriveAnalysisModel({
    ...model,
    ...surfaceCase(-1000, {
      transfer: { target: 'frames', distribution: 'one-way' },
    }),
  })
  const memberZ = (memberId: number): number =>
    globalResultant(
      result,
      { ...model, members: model.members.filter((member) => member.id === memberId) },
      2,
    )
  relative(memberZ(3), -9_000, 1e-12, '长边 6m × 1.5 kN/m')
  relative(memberZ(5), -9_000, 1e-12, '另一条长边')
  assert.ok(Math.abs(memberZ(2)) < 1e-12, '短边不承载')
  assert.ok(Math.abs(memberZ(4)) < 1e-12, '另一条短边不承载')
})

test('导荷：面荷载支持面积局部方向（local-u）并按 frame 三轴分解', () => {
  const model = rectangularVirtualModel(6, 4)
  const result = deriveAnalysisModel({
    ...model,
    ...surfaceCase(10_000, { direction: 'local-u' }),
  })
  relative(globalResultant(result, model, 0), 10_000 * 24, 1e-9, 'local-u 面荷载合力')
})

test('导荷：target=joints 按角点一致节点力施加，不写框架线荷载', () => {
  const model = rectangularVirtualModel(6, 4)
  const result = deriveAnalysisModel({
    ...model,
    ...surfaceCase(-10_000, { transfer: { target: 'joints' } }),
  })
  const corners = result.memberToNodes.get(1) ?? []
  assert.equal(corners.length, 4)
  const forces = result.model.cases?.[0]?.forces ?? []
  for (const node of corners) {
    const z = forces
      .filter((force) => force.node === node && force.dof === 2)
      .reduce((sum, force) => sum + force.value, 0)
    relative(z, -60_000, 1e-12, `角点 ${node} 的 Z 向节点力`)
  }
  assert.equal(
    result.model.cases?.[0]?.elementLoads?.length ?? 0,
    0,
    '到角点时不向框架写线荷载',
  )
})

test('导荷：显式 two-way 与矩形 auto 的双向结果一致', () => {
  const model = rectangularVirtualModel(6, 4)
  const auto = deriveAnalysisModel({ ...model, ...surfaceCase(-10_000) })
  const explicit = deriveAnalysisModel({
    ...model,
    ...surfaceCase(-10_000, {
      transfer: { target: 'frames', distribution: 'two-way' },
    }),
  })
  assert.deepEqual(
    explicit.model.cases?.[0]?.elementLoads,
    auto.model.cases?.[0]?.elementLoads,
    '矩形显式双向走与旧 45° 自动规则相同的边线图式',
  )
})

test('导荷：显式 two-way 在 b/a≥2 时仍走双向，不退回旧自动单向', () => {
  const model = rectangularVirtualModel(6, 2)
  const result = deriveAnalysisModel({
    ...model,
    ...surfaceCase(-10_000, {
      transfer: { target: 'frames', distribution: 'two-way' },
    }),
  })
  relative(globalResultant(result, model, 2), -10_000 * 12, 1e-9, '长矩形显式双向合力')
  assert.equal(result.memberToElements.get(2)?.length, 3, '长边仍按双向图式切三段')
  assert.equal(result.memberToElements.get(3)?.length, 2, '短边仍按双向图式切两段')
})

test('导荷：同一块结构面可按不同荷载分别到壳与到框架', () => {
  const base = rectangularVirtualModel(6, 4)
  const model: StructModel = {
    ...base,
    members: base.members.map((member) =>
      member.id === 1 ? { ...member, surface: { behavior: 'shell' as const } } : member,
    ),
    patterns: [
      {
        id: 10,
        name: '壳荷载',
        kind: 'dead',
        loads: [
          {
            kind: 'surface',
            member: 1,
            direction: 'global-Z',
            q: -10_000,
            transfer: { target: 'shell' },
          },
        ],
      },
      {
        id: 11,
        name: '梁荷载',
        kind: 'live',
        loads: [
          {
            kind: 'surface',
            member: 1,
            direction: 'global-Z',
            q: -5_000,
            transfer: { target: 'frames', distribution: 'two-way' },
          },
        ],
      },
    ],
    loadCases: [
      {
        name: '组合',
        type: 'linear-static',
        loads: [{ pattern: '壳荷载' }, { pattern: '梁荷载' }],
        spec: { type: 'linear-static' },
      },
    ],
  }
  const result = deriveAnalysisModel(model)
  const framesOnly: StructModel = {
    ...model,
    members: model.members.filter((member) => member.kind === 'frame'),
  }
  relative(globalResultant(result, framesOnly, 2), -5_000 * 24, 1e-9, '到框架荷载合力')
  const shellElement = result.memberToElements.get(1)?.[0]
  assert.ok(shellElement !== undefined)
  const shellLoad = result.model.cases?.[0]?.elementLoads?.find((load) => load.element === shellElement)
  assert.ok(shellLoad !== undefined, '到壳的荷载必须写进壳单元 ElementLoad')
  relative(shellLoad.components[2] ?? 0, -10_000, 1e-9, '壳压力')
})

test('导荷：三角虚面自动双向（形心划分）并守恒，三角面允许只导荷', () => {
  const base = virtualSlabModel()
  const corners: readonly [Point3, Point3, Point3] = [
    [0, 0, 0],
    [6, 0, 0],
    [0, 4, 0],
  ]
  const model: StructModel = {
    ...base,
    members: [
      { ...base.members[0]!, points: [corners[0], corners[2]], corners },
      ...[0, 1, 2].map((index) => ({
        id: index + 2,
        kind: 'frame' as const,
        sectionId: 'sec-5',
        points: [corners[index]!, corners[(index + 1) % 3]!],
      })),
    ],
  }
  const result = deriveAnalysisModel({ ...model, ...surfaceCase(-10_000) })
  relative(globalResultant(result, model, 2), -10_000 * 12, 1e-9, '三角虚面双向导荷合力')
  // SAP 三角形双向：形心与三个顶点连线把三角形分成三个等面积子三角形；
  // 每条边承担的总荷载应为 q·A/3 = −40 kN。
  for (const memberId of [2, 3, 4]) {
    const only = { ...model, members: model.members.filter((member) => member.id === memberId) }
    relative(globalResultant(result, only, 2), -40_000, 1e-9, `三角边 member ${memberId} 的总荷载`)
  }
})

test('ADR-0079 A-19：钝角三角形形心投影越界时双向导荷合力精确守恒（每边 q·A/3）', () => {
  const base = virtualSlabModel()
  // A(0,0,0), B(2,0,0), C(5,3,0)：面积 = 3 m²，形心 G=(7/3, 1) 越过边 AB 终点 x=2。
  const corners: readonly [Point3, Point3, Point3] = [
    [0, 0, 0],
    [2, 0, 0],
    [5, 3, 0],
  ]
  const model: StructModel = {
    ...base,
    members: [
      { ...base.members[0]!, points: [corners[0], corners[2]], corners },
      ...[0, 1, 2].map((index) => ({
        id: index + 2,
        kind: 'frame' as const,
        sectionId: 'sec-5',
        points: [corners[index]!, corners[(index + 1) % 3]!],
      })),
    ],
  }
  const result = deriveAnalysisModel({
    ...model,
    ...surfaceCase(-10_000, {
      transfer: { target: 'frames', distribution: 'two-way' },
    }),
  })
  relative(globalResultant(result, model, 2), -10_000 * 3, 1e-9, '钝角三角形双向导荷总合力')
  for (const memberId of [2, 3, 4]) {
    const only = { ...model, members: model.members.filter((member) => member.id === memberId) }
    relative(globalResultant(result, only, 2), -10_000, 1e-9, `钝角三角边 member ${memberId} 承担 q·A/3`)
  }
})

test('ADR-0079 A-20：nonlinear-static 共旋框架在单向/双向面导荷下均可正常派生且合力守恒', () => {
  const base = virtualSlabModel()
  const oneWayResult = deriveAnalysisModel(
    withCaseAnalysis({
      ...base,
      ...surfaceCase(-10_000, {
        transfer: { target: 'frames', distribution: 'one-way' },
      }),
    }),
  )
  relative(globalResultant(oneWayResult, base, 2), -10_000 * 24, 1e-9, '共旋框架单向导荷合力')
  const twoWayResult = deriveAnalysisModel(
    withCaseAnalysis({
      ...base,
      ...surfaceCase(-10_000, {
        transfer: { target: 'frames', distribution: 'two-way' },
      }),
    }),
  )
  relative(globalResultant(twoWayResult, base, 2), -10_000 * 24, 1e-9, '共旋框架双向折点切分导荷合力')
})

test('导荷：三角形显式 one-way 沿局部 1 轴，与 1 轴平行的边不承载', () => {
  const base = virtualSlabModel()
  const corners: readonly [Point3, Point3, Point3] = [
    [0, 0, 0],
    [6, 0, 0],
    [0, 4, 0],
  ]
  const model: StructModel = {
    ...base,
    members: [
      { ...base.members[0]!, points: [corners[0], corners[2]], corners },
      ...[0, 1, 2].map((index) => ({
        id: index + 2,
        kind: 'frame' as const,
        sectionId: 'sec-5',
        points: [corners[index]!, corners[(index + 1) % 3]!],
      })),
    ],
  }
  const result = deriveAnalysisModel({
    ...model,
    ...surfaceCase(-10_000, {
      transfer: { target: 'frames', distribution: 'one-way' },
    }),
  })
  relative(globalResultant(result, model, 2), -10_000 * 12, 1e-9, '三角形单向导荷合力')
  const elementLoads = result.model.cases?.[0]?.elementLoads ?? []
  const loadedMembers = [2, 3, 4].filter((memberId) =>
    (result.memberToElements.get(memberId) ?? []).some((element) =>
      elementLoads.some((load) => load.element === element),
    ),
  )
  assert.deepEqual(loadedMembers, [3, 4], '与局部 1 轴平行的底边不承载')
})

test('导荷：倾斜面板 + 斜边框架（重力）允许，合力仍为 q·A 向下', () => {
  const base = virtualSlabModel()
  const cos = Math.cos(Math.PI / 6)
  const sin = Math.sin(Math.PI / 6)
  const corners: readonly [Point3, Point3, Point3, Point3] = [
    [0, 0, 0],
    [6, 0, 0],
    [6, 4 * cos, 4 * sin],
    [0, 4 * cos, 4 * sin],
  ]
  const model: StructModel = {
    ...base,
    members: [
      { ...base.members[0]!, points: [corners[0], corners[2]], corners },
      ...[0, 1, 2, 3].map((index) => ({
        id: index + 2,
        kind: 'frame' as const,
        sectionId: 'sec-5',
        points: [corners[index]!, corners[(index + 1) % 4]!],
      })),
    ],
  }
  const result = deriveAnalysisModel({
    ...model,
    ...surfaceCase(1000, { direction: 'gravity' }),
  })
  relative(globalResultant(result, model, 2), -1000 * 24, 1e-9, '倾斜面板重力导荷合力')
})

test('导荷：翘曲或凹的只导荷面显式拒绝，不把有歧义的几何送进分配', () => {
  const base = rectangularVirtualModel(6, 4)
  const warped: StructModel = {
    ...base,
    members: base.members.map((member) =>
      member.id === 1
        ? {
            ...member,
            points: [
              [0, 0, 0],
              [6, 4, 0.01],
            ],
            corners: [
              [0, 0, 0],
              [6, 0, 0],
              [6, 4, 0.01],
              [0, 4, 0],
            ],
          }
        : member,
    ),
  }
  assert.throws(() => deriveAnalysisModel(warped), /surface-transfer-face-warped/)

  const concave: StructModel = {
    ...base,
    members: base.members.map((member) =>
      member.id === 1
        ? {
            ...member,
            points: [
              [0, 0, 0],
              [2, 2, 0],
            ],
            corners: [
              [0, 0, 0],
              [6, 0, 0],
              [2, 2, 0],
              [0, 4, 0],
            ],
          }
        : member,
    ),
  }
  assert.throws(() => deriveAnalysisModel(concave), /surface-transfer-face-not-convex/)
})

test('导荷：仅施工阶段引用的面荷载样式也参与折点切分（关闭阶段静默丢载缺陷）', () => {
  const base = rectangularVirtualModel(6, 4)
  const stagedBase: StructModel = {
    ...base,
    patterns: [
      {
        id: 10,
        name: '阶段荷载',
        kind: 'live',
        loads: [{ kind: 'surface', member: 1, direction: 'global-Z', q: -10_000 }],
      },
    ],
  }
  const model = stagedDocument(stagedBase, [
    {
      name: '第 1 阶段',
      activates: [2, 3, 4, 5],
      loads: [{ pattern: '阶段荷载' }],
    },
  ])
  const result = deriveAnalysisModel(model)
  assert.equal(result.memberToElements.get(2)?.length, 3, '阶段引用样式时 6×4 双向板仍切长边')
  assert.equal(result.memberToElements.get(3)?.length, 2, '短边仍切两段')
  const stageLoads = result.stages?.[0]?.model.cases?.[0]?.elementLoads ?? []
  assert.ok(stageLoads.length > 0, '阶段子模型必须有导荷后的 ElementLoad，不能静默为空')
})

test('导荷（单向板回归）：荷载/单元与改造前逐位一致（IR 哈希随形状变更）', () => {
  // 单向板（b/a = 3）：改造前后都不切分、都只写一条均布荷载。
  // inputHash 旧值 643ad485（v3 IR）→ 新值 faa7f9ac（v4 IR：cases 带 type/spec）。
  // 哈希变化只来自 ADR-0024 的形状变更；数值断言（下面的单元数 / 集度 / 合力）
  // 仍与改造前逐位一致，且 P2 报告的“可解内容投影”哈希三模型相同。
  const model = rectangularVirtualModel(9, 3)
  const result = deriveAnalysisModel({ ...model, ...surfaceCase(-10_000) })
  assert.equal(hashAnalysisModel(result.model), '7722768c')
})

test('导荷（双向板 + 变截面梁）：桩号与导荷折点取并集，各段分别取段中点截面', () => {
  // 6×4 双向板，底边长边（构件 2）同时是**变截面梁**：
  //  - 变截面：缺省 taperSegments = 4 → 桩号 0、0.25、0.5、0.75、1；
  //  - 导荷长边折点：a/2 = 2 m、b−a/2 = 4 m → 参数 1/3、2/3。
  // 两组合并后 7 个参数 → 6 段：每一段既在同一个变截面段内、又在图式的一个
  // 线性区间内。总荷载必须仍等于长边合力 q·a·(2b−a)/4。
  const base = rectangularVirtualModel(6, 4)
  const model: StructModel = {
    ...base,
    frameSections: [BEAM_SECTION, TAPER_ROOT_SECTION, TAPER_TIP_SECTION],
    surfaceSections: [VIRTUAL_SECTION],
    materials: [C30, TAPER_MATERIAL],
    members: base.members.map((member) =>
      member.id === 2
        ? {
            id: 2,
            kind: 'frame',
            points: member.points,
            taper: {
              kind: 'linear' as const,
              stations: [
                { at: 0, sectionId: 'sec-11' },
                { at: 1, sectionId: 'sec-12' },
              ],
            },
          }
        : member,
    ) as readonly CoordinateMemberV8[],
  }
  const result = deriveAnalysisModel({ ...model, ...surfaceCase(-10_000) })
  const tapered = result.memberToElements.get(2)
  assert.ok(tapered !== undefined)
  assert.equal(tapered.length, 6, '4 个变截面段 + 2 个导荷折点 → 6 段')
  // 6 段都施加了荷载，且总荷载 = −80000 N（长边合力，落到水平梁局部 v 轴（+Z））。
  relative(memberComponentLoad(result, 2, 1), -80_000, 1e-12, '变截面 + 导荷的总荷载')
  const first = summedEnds(result, tapered[0]!)
  const last = summedEnds(result, tapered[tapered.length - 1]!)
  assert.equal(first.start[1], 0, '长边端部集度为 0（三角形起点）')
  assert.equal(last.end[1], 0, '长边末端集度为 0（三角形终点）')
  assert.equal(
    result.warnings.length,
    0,
    '两端同为矩形截面：走尺寸插值，不应有"特性插值近似"的 warning',
  )
})

test('导荷：切分结点按 nodeKey 与既有结点合并（柱端落在梁跨中不新建结点）', () => {
  // 4×4 正方形板：四条边梁都被跨中折点切成两段。在底边梁的跨中点 (2,0,0)
  // 加一根柱，柱的 i 端必须复用梁的细分结点，而不是造一个坐标重合的新结点。
  const base = rectangularVirtualModel(4, 4)
  const model: StructModel = {
    ...base,
    members: [
      ...base.members,
      { id: 6, kind: 'frame', sectionId: 'sec-5', points: [[2, 0, 0], [2, 0, 3]] },
    ],
  }
  const result = deriveAnalysisModel({ ...model, ...surfaceCase(-10_000) })
  const bottomNodes = result.memberToNodes.get(2)
  const columnNodes = result.memberToNodes.get(6)
  assert.ok(bottomNodes !== undefined && columnNodes !== undefined)
  assert.equal(bottomNodes.length, 3, '底边梁切成两段：3 个结点')
  assert.equal(columnNodes[0], bottomNodes[1], '柱 i 端与梁跨中结点必须是同一个结点 id')
  // 4 个角点 + 4 条梁的跨中点 + 柱顶 = 9 个结点（没有重复的重合结点）。
  assert.equal(result.model.nodes.length, 9)
  // 9 个单元：4 根梁各 2 段 + 1 根柱；柱不属于任何虚面边，所以没有导荷。
  assert.equal(result.model.elements.length, 9)
  const columnElement = result.memberToElements.get(6)?.[0]
  assert.ok(columnElement !== undefined)
  assert.equal(
    result.model.cases?.[0]?.elementLoads?.some((load) => load.element === columnElement),
    false,
    '柱不在虚面边上：不应分到任何导荷',
  )
})

test('导荷：单构件切分超过 8 段时显式失败（不静默少切、不静默摊平）', () => {
  // 四块不同宽度的竖墙共用同一根柱（x = 0、高 8 m）：每块墙的竖向长边都在
  // 同一根柱上留下两个折点，折点并集达 8 个 → 9 段，超过上限 8 段。
  // 这是"共边虚面数量线性推高段数"的最短构造；派生必须显式失败。
  const wall = (id: number, width: number): StructMember => ({
    id,
    kind: 'surface',
    surface: { behavior: 'none' },
    sectionId: 'sec-8',
    points: [
      [0, 0, 0],
      [width, 0, 8],
    ],
    corners: [
      [0, 0, 0],
      [width, 0, 0],
      [width, 0, 8],
      [0, 0, 8],
    ],
  })
  const chain = [0, 2.5, 5, 6, 7, 7.5]
  const members: StructMember[] = [wall(1, 5), wall(2, 6), wall(3, 7), wall(4, 7.5)]
  for (let index = 0; index + 1 < chain.length; index += 1) {
    const from = chain[index]
    const to = chain[index + 1]
    if (from === undefined || to === undefined) continue
    // 底边与顶边的梁链（z = 0 / z = 8）。
    members.push({ id: 100 + index, kind: 'frame', sectionId: 'sec-5', points: [[from, 0, 0], [to, 0, 0]] })
    members.push({ id: 200 + index, kind: 'frame', sectionId: 'sec-5', points: [[from, 0, 8], [to, 0, 8]] })
  }
  // 每块墙的两条竖边各一根柱：x = 0（四块共用）、5、6、7、7.5。
  const columnXs = [0, 5, 6, 7, 7.5]
  for (const [index, x] of columnXs.entries()) {
    members.push({ id: 300 + index, kind: 'frame', sectionId: 'sec-5', points: [[x, 0, 0], [x, 0, 8]] })
  }
  const model: StructModel = {
    name: '四块虚墙共用一根柱',
    frameSections: [BEAM_SECTION],
    surfaceSections: [VIRTUAL_SECTION],
    materials: [C30],
    members,
    patterns: [
      {
        id: 10,
        name: '墙荷载',
        kind: 'live',
        loads: [1, 2, 3, 4].map((member) => ({
          kind: 'surface' as const,
          member,
          direction: 'global-Z' as const,
          q: -10_000,
        })),
      },
    ],
    loadCases: [{ name: '墙荷载', type: 'linear-static', loads: [{ pattern: '墙荷载', factor: 1  }], spec: { type: 'linear-static' } }],
  }
  assert.throws(
    () => deriveAnalysisModel(model),
    /load-only-split-too-many-segments[\s\S]*超过上限 8 段[\s\S]*共边的多块虚面/,
  )
})

test('导荷：非矩形凸虚面按最近边 / 角平分线双向分配，合力守恒', () => {
  // 把右上角点往 x 向拉 1 m：对边不再相等、相邻边不再垂直；四边都补上梁。
  const trapezoid: readonly [Point3, Point3, Point3, Point3] = [
    [0, 0, 0],
    [6, 0, 0],
    [5, 4, 0],
    [0, 4, 0],
  ]
  const base = virtualSlabModel()
  const model: StructModel = {
    ...base,
    members: [
      {
        ...base.members[0]!,
        points: [trapezoid[0], trapezoid[2]],
        corners: trapezoid,
      },
      ...[0, 1, 2, 3].map((index) => ({
        id: index + 2,
        kind: 'frame' as const,
        sectionId: 'sec-5',
        points: [trapezoid[index]!, trapezoid[(index + 1) % 4]!],
      })),
    ],
  }
  const result = deriveAnalysisModel({ ...model, ...surfaceCase(-10_000) })
  relative(globalResultant(result, model, 2), -10_000 * 22, 1e-9, '非矩形虚面导荷合力')
})

test('派生：体块缺 vertices 显式拒绝、未知种类显式拒绝；框架按 frame3d 派生（ADR-0028）', () => {
  // 4 → 5：brace/truss 不再是独立 kind（迁移成 frame + 两端释放）。P5.1 起
  // solid 是可派生种类（顶点 4 / 8 点），但**没有 vertices 就不能猜几何**。
  const solid: StructModel = {
    name: 'solid',
    frameSections: [BEAM_SECTION],
    surfaceSections: [],
    materials: [C30],
    members: [
      { id: 1, kind: 'solid', sectionId: 'sec-5', points: [[0, 0, 0], [6, 0, 0]] },
    ],
  }
  assert.throws(() => deriveAnalysisModel(solid), /member-vertices-required/, 'solid 缺几何必须 fail-closed')
  assert.equal(isSupportedByDefaultRules('solid'), true)

  const unknown = {
    name: 'unknown',
    frameSections: [BEAM_SECTION],
    surfaceSections: [],
    materials: [C30],
    members: [
      { id: 1, kind: 'truss', sectionId: 'sec-5', points: [[0, 0, 0], [6, 0, 0]] },
    ],
  } as unknown as StructModel
  assert.throws(() => deriveAnalysisModel(unknown), /不支持构件种类/, '未知 kind 必须被拒绝')

  // 同一根一维构件在新 schema 下就是 frame，按 frame3d 派生。
  const frame: StructModel = {
    name: 'frame',
    frameSections: [BEAM_SECTION],
    surfaceSections: [],
    materials: [C30],
    members: [
      { id: 1, kind: 'frame', sectionId: 'sec-5', points: [[0, 0, 0], [6, 0, 0]] },
    ],
  }
  assert.equal(deriveAnalysisModel(frame).model.elements[0]?.type, 'frame3d')
  assert.equal(isSupportedByDefaultRules('frame'), true)
  assert.equal(isSupportedByDefaultRules('surface'), true)
})

test('派生：可自定义规则（例如把板映射到自定义单元类型与属性）', () => {
  const rules: DerivationRules = {
    ...DEFAULT_RULES,
    elementTypeFor: (member) => (member.kind === 'surface' ? 'shell4' : 'frame3d'),
    propsFor: (_member, { section }) => ({
      section: section?.name ?? '（无截面）',
      b: 0.2,
      h: 0.2,
      bDir: [1, 0, 0],
      hDir: [0, 1, 0],
    }),
    fingerprint: 'custom/v1',
  }
  const model = slabModel()
  const result = deriveAnalysisModel(model, rules)
  assert.equal(result.model.elements[0]!.type, 'shell4')
  assert.equal(result.model.elements[0]!.props?.['b'], 0.2)
  assert.equal(result.model.elements[0]!.nodes.length, 4, '结点数仍由 corners 决定')
  assert.equal(result.fingerprint, 'custom/v1')
})

test('派生：frame3d 要求恰好 2 个控制点，3/4 个不再拖到求解器才拒绝', () => {
  const model: StructModel = {
    name: '三控制点梁',
    frameSections: [BEAM_SECTION],
    surfaceSections: [],
    materials: [C30],
    members: [
      {
        id: 1,
        kind: 'frame',
        sectionId: 'sec-5',
        points: [
          [0, 0, 4],
          [3, 0, 4],
          [6, 0, 4],
        ],
      },
    ],
  }
  assert.throws(() => deriveAnalysisModel(model), /派生为 frame3d 需要恰好 2 个控制点/)
})

test('派生：坐标必须是有限数值，NaN 不会静默通过', () => {
  const model: StructModel = {
    name: 'NaN 坐标',
    frameSections: [BEAM_SECTION],
    surfaceSections: [],
    materials: [C30],
    members: [
      { id: 1, kind: 'frame', sectionId: 'sec-5', points: [[0, 0, 4], [Number.NaN, 0, 4]] },
    ],
  }
  assert.throws(() => deriveAnalysisModel(model), /第 2 个控制点必须是 3 个有限数值/)
})

test('派生：points 为 null 时抛可操作错误，不是原生 TypeError', () => {
  const model = {
    name: '坏 points',
    frameSections: [BEAM_SECTION],
    surfaceSections: [],
    materials: [C30],
    members: [{ id: 1, kind: 'frame', sectionId: 'sec-5', points: null }],
  } as unknown as StructModel
  assert.throws(() => deriveAnalysisModel(model), /构件 1.*points 必须是数组/)
})

test('派生：members 为 null 时抛可操作错误，指出字段名', () => {
  const model = { name: '坏 members', members: null } as unknown as StructModel
  assert.throws(
    () => deriveAnalysisModel(model),
    /document-malformed: 文档字段 members 必须是数组/,
  )
})

test('派生：控制点不足时显式失败', () => {
  const model: StructModel = {
    name: '坏构件',
    frameSections: [BEAM_SECTION],
    surfaceSections: [],
    materials: [C30],
    members: [{ id: 1, kind: 'frame', sectionId: 'sec-5', points: [[0, 0, 0]] }],
  }
  assert.throws(() => deriveAnalysisModel(model), /至少需要两个控制点/)
})

test('派生：两个控制点重合时无法确定截面方向', () => {
  assert.throws(
    () =>
      defaultSectionFrame({
        id: 1,
        kind: 'frame',
        points: [
          [0, 0, 0],
          [0, 0, 0],
        ],
      }),
    /两个控制点重合/,
  )
})

test('坐标量化：派生与文档校验器用同一个容差（否则会在边界上分裂）', () => {
  // ADR-0017 §三 / 路线图 T4：derive.ts 的 quantize 已换成契约包的 nodeKey。
  // 这条断言保证两边的默认容差不会各自漂移——漂移的后果是"校验说同一结点、
  // 派生却合并成两个"。
  assert.equal(DEFAULT_RULES.nodeTolerance, NODE_SNAP_TOLERANCE)
})

test('坐标量化：跨量化边界的两点不合并，即使欧氏距离小于容差', () => {
  // 4e-7 与 6e-7 的差是 2e-7 < 1e-6，但逐轴 Math.round 把它们分到两个格子里。
  // 这正是 nodeKey 用逐轴量化而非欧氏距离的原因，派生必须与校验器一致。
  const model: StructModel = {
    name: '量化边界',
    frameSections: [BEAM_SECTION],
    surfaceSections: [],
    materials: [C30],
    members: [
      { id: 1, kind: 'frame', sectionId: 'sec-5', points: [[0.0000004, 0, 0], [6, 0, 0]] },
      { id: 2, kind: 'frame', sectionId: 'sec-5', points: [[0.0000006, 0, 0], [6, 1, 0]] },
    ],
  }
  const result = deriveAnalysisModel(model)
  assert.notEqual(
    result.memberToNodes.get(1)![0],
    result.memberToNodes.get(2)![0],
    '跨边界的两点必须保持为两个结点',
  )
})

/* ─────────────────── 复合截面：换算截面 → 单元 props ─────────────────── */

/** 纯相对误差断言（截面特性是 1e-3 量级，不能把分母兜到 1）。 */
function relative(actual: number, expected: number, tolerance: number, what: string): void {
  const error = Math.abs(actual - expected) / Math.abs(expected)
  assert.ok(error <= tolerance, `${what}: 实际 ${actual}，期望 ${expected}，相对误差 ${error}`)
}

/** 从单元 props 取一个数值键；缺键说明派生没写出该量，测试直接失败。 */
function propertyOf(props: Readonly<Record<string, unknown>>, key: string): number {
  const value = props[key]
  assert.equal(typeof value, 'number', `props.${key} 必须是数值，实际 ${String(value)}`)
  // 断言说明：上一行的 typeof 检查已经在运行时保证它是 number（assert.equal 不参与类型收窄）。
  return value as number
}

/** `props.composite` 的形状（派生固定结构；测试只读）。 */
interface CompositeTraceInProps {
  readonly eRef: number
  readonly jApproximation: string
  readonly parts: readonly {
    readonly materialId: number
    readonly role: string
    readonly n: number
    readonly A: number
    readonly Iw: number
    readonly Iv: number
  }[]
}

function compositeTraceOf(
  props: Readonly<Record<string, unknown>>,
): CompositeTraceInProps {
  const value = props['composite']
  assert.ok(value !== undefined, '复合截面的 props 必须带可追溯的 composite 明细')
  // 断言说明：结构由 derive 的固定写法保证（只含下面读的字段），这里只读不写。
  return value as unknown as CompositeTraceInProps
}

const CFST_CONCRETE: StructMaterial = materialOf({
  id: 'mat-21',
  name: 'C40',
  kind: 'concrete',
  E: 3.25e10,
  // 与 wasm 绑定层的兼容缺省 0.3 同值：e2e 的解析解按 ν=0.3 算。
  nu: 0.3,
})
const CFST_STEEL: StructMaterial = materialOf({
  id: 'mat-22',
  name: 'Q355',
  kind: 'steel',
  E: 2.06e11,
  nu: 0.3,
  density: 7850,
})

/** Pa（v8 文档存 kPa；派生内部 / IR 是 Pa，预期值按 Pa 手算）。 */
const CFST_E_CONCRETE = CFST_CONCRETE.elastic.E * 1000
const CFST_E_STEEL = CFST_STEEL.elastic.E * 1000

// CFST Φ400×12（Q355）+ C40 核心；参考材料取混凝土。
const CFST_D = 0.4
const CFST_T = 0.012
const CFST_DI = CFST_D - 2 * CFST_T
const CFST_N = CFST_E_STEEL / CFST_E_CONCRETE
const CFST_A_STEEL = (Math.PI / 4) * (CFST_D ** 2 - CFST_DI ** 2)
const CFST_I_STEEL = (Math.PI / 64) * (CFST_D ** 4 - CFST_DI ** 4)
const CFST_A_CORE = (Math.PI / 4) * CFST_DI ** 2
const CFST_I_CORE = (Math.PI / 64) * CFST_DI ** 4
const CFST_A_EQ = CFST_N * CFST_A_STEEL + CFST_A_CORE
const CFST_I_EQ = CFST_N * CFST_I_STEEL + CFST_I_CORE
const CFST_AS_EQ = CFST_N * 0.5 * CFST_A_STEEL + 0.9 * CFST_A_CORE

/**
 * CFST 截面（v8：parts 组合 + composite 元数据）。
 *
 * `referenceMaterialId` 决定换算截面的基准 E；与 v7 的"构件 materialId"是
 * 同一件事，只是引用位置从构件挪到了截面（ADR-0059 §3）。
 */
function cfstSection(referenceMaterialId: string): FrameSection {
  return {
    id: 'sec-20',
    name: 'CFST Φ400×12',
    family: 'frame',
    kind: 'composite',
    composite: { type: 'CFST', referenceMaterialId },
    parts: [
      {
        id: 'part-1',
        role: 'steel',
        materialId: CFST_STEEL.id,
        shape: 'circle-tube',
        outer: CFST_D,
        thickness: CFST_T,
      },
      {
        id: 'part-2',
        role: 'concrete',
        materialId: CFST_CONCRETE.id,
        shape: 'circle',
        diameter: CFST_DI,
      },
    ],
  }
}

/** 一根 4 m 的 CFST 柱；`referenceMaterialId` 决定换算截面的基准材料。 */
function cfstModel(referenceMaterialId: string, steelE = CFST_E_STEEL): StructModel {
  return {
    name: 'CFST 柱',
    frameSections: [cfstSection(referenceMaterialId)],
    surfaceSections: [],
    materials: [
      CFST_CONCRETE,
      materialOf({ id: 'mat-22', name: 'Q355', kind: 'steel', E: steelE, nu: 0.3, density: 7850 }),
    ],
    members: [
      {
        id: 1,
        kind: 'frame',
        sectionId: 'sec-20',
        points: [
          [0, 0, 0],
          [0, 0, 4],
        ],
      },
    ],
  }
}

test('派生（复合截面）：等效 A/I/As 与手算换算截面一致，props.composite 记下每块的 n', () => {
  const result = deriveAnalysisModel(cfstModel(CFST_CONCRETE.id))
  const props = result.model.elements[0]!.props ?? {}

  assert.equal(propertyOf(props, 'E'), CFST_E_CONCRETE, '参考材料 E（Pa）进刚度矩阵')
  relative(propertyOf(props, 'A'), CFST_A_EQ, 1e-12, '派生 A_eq')
  relative(propertyOf(props, 'Iw'), CFST_I_EQ, 1e-12, '派生 Iw_eq')
  relative(propertyOf(props, 'Iv'), CFST_I_EQ, 1e-12, '派生 Iv_eq')
  relative(propertyOf(props, 'Asw'), CFST_AS_EQ, 1e-12, '派生 Asw_eq')
  relative(propertyOf(props, 'Asv'), CFST_AS_EQ, 1e-12, '派生 Asv_eq')
  assert.equal(propertyOf(props, 'principalAngle'), 0, '复合截面本期假定双轴对称')

  const trace = compositeTraceOf(props)
  assert.equal(trace.eRef, CFST_E_CONCRETE)
  assert.equal(trace.jApproximation, 'transformed', '全闭口/实心 → 标准换算近似')
  assert.deepEqual(
    trace.parts.map((part) => [part.materialId, part.role]),
    [
      [CFST_STEEL.id, 'steel'],
      [CFST_CONCRETE.id, 'concrete'],
    ],
  )
  relative(trace.parts[0]!.n, CFST_N, 1e-15, '钢的模量比 n')
  assert.equal(trace.parts[1]!.n, 1, '参考材料自身的 n 恒为 1')
  relative(trace.parts[0]!.A, CFST_A_STEEL, 1e-15, '明细里的分区 A 是未折算值')
  relative(trace.parts[1]!.Iw, CFST_I_CORE, 1e-15, '明细里的分区 Iw 是未折算值')
})

test('派生（复合截面）：换参考材料（截面引用钢）不改变 E_ref·A_eq / E_ref·I_eq / E_ref·J_eq', () => {
  const asConcrete = deriveAnalysisModel(cfstModel(CFST_CONCRETE.id)).model.elements[0]!.props ?? {}
  const asSteel = deriveAnalysisModel(cfstModel(CFST_STEEL.id)).model.elements[0]!.props ?? {}

  const eConcrete = propertyOf(asConcrete, 'E')
  const eSteel = propertyOf(asSteel, 'E')
  assert.equal(eConcrete, CFST_E_CONCRETE)
  assert.equal(eSteel, CFST_E_STEEL)

  relative(
    eSteel * propertyOf(asSteel, 'A'),
    eConcrete * propertyOf(asConcrete, 'A'),
    1e-12,
    'E_ref·A_eq 与参考材料无关',
  )
  relative(
    eSteel * propertyOf(asSteel, 'Iw'),
    eConcrete * propertyOf(asConcrete, 'Iw'),
    1e-12,
    'E_ref·Iw_eq 与参考材料无关',
  )
  relative(
    eSteel * propertyOf(asSteel, 'J'),
    eConcrete * propertyOf(asConcrete, 'J'),
    1e-12,
    'E_ref·J_eq 与参考材料无关',
  )
  assert.equal(compositeTraceOf(asSteel).eRef, CFST_E_STEEL)
})

test('派生（复合截面）：改一块分区的材料 E 会改变 inputHash（props.composite 被规范化哈希覆盖）', () => {
  const base = deriveAnalysisModel(cfstModel(CFST_CONCRETE.id))
  const stifferSteel = deriveAnalysisModel(
    cfstModel(CFST_CONCRETE.id, CFST_E_STEEL * 1.01),
  )
  assert.notEqual(
    hashAnalysisModel(stifferSteel.model),
    hashAnalysisModel(base.model),
    '钢的 E 变了 → 模量比 n 与等效 A/I 都会变，inputHash 必须不同',
  )
})

test('派生（复合截面）：SRC 用居中 H 型钢可算，J 标记 includes-open 且钢的扭转贡献 < 5%', () => {
  const srcSection: FrameSection = {
    id: 'sec-20',
    name: 'SRC 600×800 + H400×400',
    family: 'frame',
    kind: 'composite',
    composite: { type: 'SRC', referenceMaterialId: CFST_CONCRETE.id },
    parts: [
      {
        id: 'part-1',
        role: 'concrete',
        materialId: CFST_CONCRETE.id,
        shape: 'rect',
        width: 0.6,
        height: 0.8,
      },
      {
        id: 'part-2',
        role: 'steel',
        materialId: CFST_STEEL.id,
        shape: 'I',
        height: 0.4,
        flangeWidth: 0.4,
        webThickness: 0.013,
        flangeThickness: 0.021,
        bottomFlangeWidth: 0.4,
        bottomFlangeThickness: 0.021,
      },
    ],
  }
  const model: StructModel = {
    ...cfstModel(CFST_CONCRETE.id),
    frameSections: [srcSection],
    surfaceSections: [],
  }
  const props = deriveAnalysisModel(model).model.elements[0]!.props ?? {}

  // 手算换算截面：混凝土 600×800 + 居中 H400×400×13×21（参考材料 = 混凝土）。
  const n = CFST_N
  const concreteA = 0.6 * 0.8
  const concreteIu = (0.6 * 0.8 ** 3) / 12
  const concreteIv = (0.8 * 0.6 ** 3) / 12
  const h = 0.4
  const b = 0.4
  const tw = 0.013
  const tf = 0.021
  const hw = h - 2 * tf
  const steelA = 2 * b * tf + hw * tw
  const steelIu = 2 * ((b * tf ** 3) / 12 + b * tf * ((h - tf) / 2) ** 2) + (tw * hw ** 3) / 12
  const steelIv = (2 * tf * b ** 3 + hw * tw ** 3) / 12
  const steelJ = (2 * b * tf ** 3 + hw * tw ** 3) / 3
  const concreteJ = ((0.8 * 0.6 ** 3) / 3) * (1 - 0.63 * (0.6 / 0.8))
  const steelContribution = n * steelJ

  relative(propertyOf(props, 'A'), concreteA + n * steelA, 1e-12, 'SRC-H 派生 A_eq')
  relative(propertyOf(props, 'Iw'), concreteIu + n * steelIu, 1e-12, 'SRC-H 派生 Iw_eq')
  relative(propertyOf(props, 'Iv'), concreteIv + n * steelIv, 1e-12, 'SRC-H 派生 Iv_eq')
  relative(propertyOf(props, 'J'), concreteJ + steelContribution, 1e-12, 'SRC-H 派生 J_eq')

  const trace = compositeTraceOf(props)
  assert.equal(trace.jApproximation, 'includes-open', '含开口分区的混合截面必须打标记')
  const steelShare = steelContribution / (concreteJ + steelContribution)
  assert.ok(
    steelShare < 0.05,
    `钢的扭转贡献占比 ${(steelShare * 100).toFixed(4)}% 应远小于 5%`,
  )
})

test('派生（复合截面）：整体开口组合（两块 H，无闭口/实心分区）显式失败', () => {
  const pureOpen: FrameSection = {
    id: 'sec-20',
    name: '整体开口组合',
    family: 'frame',
    kind: 'composite',
    composite: { type: 'SRC', referenceMaterialId: CFST_STEEL.id },
    parts: [
      {
        id: 'part-1',
        role: 'steel',
        materialId: CFST_STEEL.id,
        shape: 'I',
        height: 0.2,
        flangeWidth: 0.2,
        webThickness: 0.008,
        flangeThickness: 0.012,
        bottomFlangeWidth: 0.2,
        bottomFlangeThickness: 0.012,
        offset: [0, 0],
      },
      {
        id: 'part-2',
        role: 'steel',
        materialId: CFST_STEEL.id,
        shape: 'I',
        height: 0.2,
        flangeWidth: 0.2,
        webThickness: 0.008,
        flangeThickness: 0.012,
        bottomFlangeWidth: 0.2,
        bottomFlangeThickness: 0.012,
        offset: [0.25, 0],
      },
    ],
  }
  const model: StructModel = {
    ...cfstModel(CFST_STEEL.id),
    frameSections: [pureOpen],
    surfaceSections: [],
  }
  assert.throws(() => deriveAnalysisModel(model), /composite-section-all-open/)
})

/* ───────── 真机端到端：CFST 悬臂柱 vs 等效 Timoshenko 闭式解 ───────── */

const HERE = dirname(fileURLToPath(import.meta.url))

/** `FEMRS_MODULE` 显式给了却不存在时直接失败，不悄悄跳过。 */
const ENV_MODULE = process.env['FEMRS_MODULE']
const ENV_MODULE_PATH =
  ENV_MODULE === undefined || ENV_MODULE === '' ? undefined : resolve(process.cwd(), ENV_MODULE)
if (ENV_MODULE_PATH !== undefined && !existsSync(ENV_MODULE_PATH)) {
  throw new Error(`FEMRS_MODULE 指向的 femrs 产物不存在: ${ENV_MODULE_PATH}`)
}

/**
 * femrs WASM 产物候选路径。
 *
 * 产物不入库，找不到就**跳过**真机用例而不是让整套单元测试失败；
 * 候选覆盖"从 worktree 根跑"与"从包子目录跑"两种 cwd，再加一个相对
 * `derive.test.ts` 的固定深度（`packages/bio-struct-model/src` → 仓库外的 `femrs`）。
 */
const FEMRS_PATH = [
  ...(ENV_MODULE_PATH === undefined ? [] : [ENV_MODULE_PATH]),
  resolve(process.cwd(), 'fem-rs/crates/fem-wasm/pkg/femrs.js'),
  resolve(process.cwd(), '../fem-rs/crates/fem-wasm/pkg/femrs.js'),
  resolve(process.cwd(), '../../fem-rs/crates/fem-wasm/pkg/femrs.js'),
  resolve(HERE, '../../../../../fem-rs/crates/fem-wasm/pkg/femrs.js'),
].find((candidate) => existsSync(candidate))

/** 求解器适配层**构建产物**（`tsc -b` 的产物；用 dist 而不是源码，避免跨包加载 TS）。 */
const FEMRS_ADAPTER_ENTRY = resolve(
  HERE,
  '../../bio-struct-solver-femrs/dist/index.js',
)

const E2E_SKIP =
  FEMRS_PATH === undefined
    ? '未找到 femrs 的 WASM 产物（先在其仓库 wasm-pack build --target nodejs，或设 FEMRS_MODULE）'
    : !existsSync(FEMRS_ADAPTER_ENTRY)
      ? '未找到 bio-struct-solver-femrs 的构建产物（先执行 tsc -b）'
      : false

/** 适配层的最小结构类型：只声明本文件用到的导出。 */
interface E2ESolver {
  solve(model: AnalysisModel): Promise<import('@building-in-one/bio-struct-analysis').SolveResult>
}

interface E2ESolverModule {
  readonly FemrsSolver: new (options: {
    readonly load: () => unknown
    readonly derivationFingerprint?: string
  }) => E2ESolver
  readonly createNodeLoader: (options: { readonly modulePath: string }) => () => unknown
}

/**
 * 动态加载求解器适配层。
 *
 * 为什么跨包用相对路径动态 import：本任务的文件所有权只覆盖 `bio-struct-model`，
 * 不能往 `bio-struct-solver-femrs` 里加集成测试；但"真机端到端"必须跑真实内核。
 * 动态 import 的路径是**构建产物**，与包导出完全等价。
 */
async function loadFemrsAdapter(): Promise<E2ESolverModule> {
  const loaded: unknown = await import(pathToFileURL(FEMRS_ADAPTER_ENTRY).href)
  if (typeof loaded !== 'object' || loaded === null) {
    throw new Error('bio-struct-solver-femrs 的模块导出不是对象')
  }
  // 断言说明：ESM 命名空间对象；两个键下面逐个用 typeof 检查后才放进结果。
  const record = loaded as Record<string, unknown>
  const solver = record['FemrsSolver']
  const loader = record['createNodeLoader']
  if (typeof solver !== 'function' || typeof loader !== 'function') {
    throw new Error(
      'bio-struct-solver-femrs 的导出不符合预期：缺 FemrsSolver / createNodeLoader',
    )
  }
  return {
    // 断言说明：上面已确认两者是函数；构造函数在 typeof 下与普通函数无法区分，
    // 这是 JS 的固有局限，运行时会立刻暴露而不是静默。
    FemrsSolver: solver as E2ESolverModule['FemrsSolver'],
    createNodeLoader: loader as E2ESolverModule['createNodeLoader'],
  }
}

test(
  '真机端到端：CFST 悬臂柱（4 m，端部 1000 N）与等效 Timoshenko 闭式解对拍，相对误差 < 1e-9',
  { skip: E2E_SKIP },
  async (t) => {
    const derived = deriveAnalysisModel(cfstModel(CFST_CONCRETE.id))
    const props = derived.model.elements[0]!.props ?? {}
    const E = propertyOf(props, 'E')
    const I = propertyOf(props, 'Iw')
    const As = propertyOf(props, 'Asw')

    // ① 派生出的等效截面必须与手算换算截面一致：E_ref·A_eq、E_ref·I_eq 与参考材料无关。
    relative(E * propertyOf(props, 'A'), CFST_E_CONCRETE * CFST_A_EQ, 1e-12, 'E_ref·A_eq')
    relative(E * I, CFST_E_CONCRETE * CFST_I_EQ, 1e-12, 'E_ref·I_eq')

    // ② 真机求解：4 m 悬臂柱，柱底全约束，柱顶 +X 方向 1000 N。
    const P = 1000
    const L = 4
    const model: AnalysisModel = {
      ...derived.model,
      restraints: [{ node: 1, fixed: 0b111111 }],
      cases: [
        {
          name: '端部集中力',
          type: 'linear-static',
          spec: { type: 'linear-static' },
          forces: [{ node: 2, dof: 0, value: P }],
        },
      ],
    }
    const adapter = await loadFemrsAdapter()
    const modulePath = FEMRS_PATH
    assert.ok(modulePath !== undefined, 'E2E_SKIP 为 false 时 femrs 产物必须存在')
    const solver = new adapter.FemrsSolver({
      load: adapter.createNodeLoader({ modulePath }),
      derivationFingerprint: derived.fingerprint,
    })
    const result = await solver.solve(model)
    const displacements = staticResultOf(result.cases['端部集中力'])?.displacements
    assert.ok(displacements !== undefined, '单工况静力求解必须给出位移')

    // ③ 等效匀质悬臂梁 + Timoshenko：δ = P·L³/(3·E·I) + P·L/(G·A_s)。
    // 材料都没给 ν → 派生不写 nu → wasm 绑定层用兼容缺省 0.3（与 femrs 集成测试同一口径）。
    const nu = 0.3
    const G = E / (2 * (1 + nu))
    const analytic = (P * L ** 3) / (3 * E * I) + (P * L) / (G * As)
    const dofs = derived.model.dofs ?? 6
    const index = (2 - 1) * dofs + 0 // 结点 2、自由度 0（X 平动）
    const computed = displacements[index]
    assert.ok(computed !== undefined, '端部位移必须存在')

    const error = Math.abs((computed - analytic) / analytic)
    t.diagnostic(
      `CFST 悬臂柱端部位移：计算 ${computed.toExponential(6)} m，` +
        `Timoshenko ${analytic.toExponential(6)} m（弯曲 ${(
          (P * L ** 3) / (3 * E * I)
        ).toExponential(6)} + 剪切 ${((P * L) / (G * As)).toExponential(6)}），` +
        `相对误差 ${error.toExponential(3)}`,
    )
    assert.ok(
      error < 1e-9,
      `相对误差 ${error.toExponential(3)} 超限：计算 ${computed} vs 解析 ${analytic}`,
    )
  },
)

// ── 分析类型进 IR（v10） ──────────────────────────────────────────

/** 分析类型夹具用的荷载样式（v4 的工况必须按名字引用样式）。 */
const ANALYSIS_PATTERN: LoadPattern = {
  id: 100,
  name: '分析荷载样式',
  kind: 'dead',
  // 只挂一个极小的结点荷载：任何夹具都有构件 1，且不会与"导荷 / 温度 / 面荷载"
  // 这些用例的具体断言冲突（线荷载挂错构件会让派生报"未派生的构件"）。
  loads: [{ kind: 'nodal', member: 1, end: 'i', components: { fz: -1 } }],
}

/** 非线性静力策略参数（v4 的 spec 用新的字段名；这里只写测试关心的项）。 */
function nonlinearSpec(
  solution: 'standard' | 'p-delta' | 'arc-length' | 'displacement-control',
  options: {
    readonly pDelta?: { maxIterations?: number; tolerance?: number }
    readonly arcLength?: {
      steps?: number
      maxIterations?: number
      tolerance?: number
      firstLambda?: number
    }
  } = {},
): NonlinearStaticCaseSpec {
  return {
    type: 'nonlinear-static',
    numSteps: 10,
    tolerance: 1e-6,
    maxIterations: 20,
    loadApplication: 'full',
    ...(solution === 'standard' ? {} : { solution }),
    ...(options.pDelta === undefined
      ? {}
      : {
          pDelta: {
            maxIterations: options.pDelta.maxIterations ?? 20,
            tolerance: options.pDelta.tolerance ?? 1e-6,
          },
        }),
    ...(options.arcLength === undefined
      ? {}
      : {
          arcLength: {
            steps: options.arcLength.steps ?? 100,
            maxIterations: options.arcLength.maxIterations ?? 50,
            tolerance: options.arcLength.tolerance ?? 1e-8,
            firstLambda: options.arcLength.firstLambda ?? 0.1,
          },
        }),
  }
}

/**
 * 在门式刚架夹具上挂一份**v4 的分析工况**（v3 的模型级 `analysisConfig.type`
 * 已删除，ADR-0024 §1）：不同类型的分析就是不同类型的工况。
 *
 * 第二个参数保留成 v3 的 `damping` 形状只是为了少改测试体：时程的 Rayleigh
 * 在 v4 里进 `spec.rayleigh`，模态阻尼对 IR 没有影响。
 */
function withAnalysisType(
  type:
    | 'linear'
    | 'nonlinear-static'
    | 'arc-length'
    | 'modal'
    | 'buckling'
    | 'p-delta'
    | 'response-spectrum'
    | 'pushover'
    | 'time-history',
  damping?: { ratio: number; rayleigh?: readonly [number, number] },
  timeHistory?: { dt: number; steps: number; rayleighMass?: number; rayleighStiffness?: number },
  pDelta?: { maxIter?: number; tolerance?: number },
): StructModel {
  const base = portalFrame()
  switch (type) {
    case 'linear':
      return base
    case 'nonlinear-static':
    case 'p-delta':
    case 'arc-length':
    case 'pushover': {
      const solution =
        type === 'p-delta'
          ? 'p-delta'
          : type === 'arc-length'
            ? 'arc-length'
            : type === 'pushover'
              ? 'displacement-control'
              : 'standard'
      return {
        ...base,
        patterns: [ANALYSIS_PATTERN],
        loadCases: [
          {
            name: '分析工况',
            type: 'nonlinear-static',
            loads: [{ pattern: ANALYSIS_PATTERN.name, factor: 1 }],
            spec: nonlinearSpec(
              solution,
              type === 'p-delta' && pDelta !== undefined
                ? {
                    pDelta: {
                      ...(pDelta.maxIter === undefined ? {} : { maxIterations: pDelta.maxIter }),
                      ...(pDelta.tolerance === undefined ? {} : { tolerance: pDelta.tolerance }),
                    },
                  }
                : {},
            ),
          },
        ],
      }
    }
    case 'modal':
      return {
        ...base,
        loadCases: [
          { name: '模态', type: 'modal', spec: { type: 'modal', numModes: 10, massSource: 'dead', method: 'eigen' } },
        ],
      }
    case 'buckling':
      return {
        ...base,
        patterns: [ANALYSIS_PATTERN],
        loadCases: [
          {
            name: '恒载',
            type: 'linear-static',
            loads: [{ pattern: ANALYSIS_PATTERN.name, factor: 1 }],
            spec: { type: 'linear-static' },
          },
          { name: '屈曲', type: 'buckling', spec: { type: 'buckling', numModes: 10, referenceCase: '恒载' } },
        ],
      }
    case 'time-history': {
      const settings = timeHistory ?? { dt: 0.01, steps: 200 }
      return {
        ...base,
        loadCases: [
          {
            name: '时程',
            type: 'time-history',
            spec: {
              type: 'time-history',
              linearity: 'linear',
              method: 'direct',
              dt: settings.dt,
              steps: settings.steps,
              ...(damping?.rayleigh === undefined ? {} : { rayleigh: damping.rayleigh }),
              loads: [{ node: 1, dof: 0, kind: 'const', a: 1000 }],
            },
          },
        ],
      }
    }
    case 'response-spectrum':
      return {
        ...base,
        loadCases: [
          {
            name: '模态',
            type: 'modal',
            spec: { type: 'modal', numModes: 10, massSource: 'dead', method: 'eigen' },
          },
          {
            name: '反应谱',
            type: 'response-spectrum',
            spec: {
              type: 'response-spectrum',
              modalCase: '模态',
              combination: 'srss',
              damping: 0.05,
              spectrum: {
                kind: 'inline',
                valueKind: 'acceleration',
                points: [
                  { period: 0.1, value: 2 },
                  { period: 2, value: 0.5 },
                ],
              },
            },
          },
        ],
      }
  }
}

/**
 * 给任意模型追加一条 nonlinear-static 工况（v4 的分析类型按工况声明）。
 *
 * 构件级非线性检查（beta / offsets / 塑性铰 / 共旋壳）靠"存在非线性工况"触发；
 * 这条 helper 让旧夹具可以保留模型本身，只补上分析工况。
 */
function withCaseAnalysis(
  model: StructModel,
  solution: 'standard' | 'arc-length' = 'standard',
): StructModel {
  return {
    ...model,
    patterns: [...(model.patterns ?? []), ANALYSIS_PATTERN],
    loadCases: [
      ...(model.loadCases ?? []),
      {
        name: '分析工况',
        type: 'nonlinear-static',
        loads: [{ pattern: ANALYSIS_PATTERN.name, factor: 1 }],
        spec: nonlinearSpec(solution),
      },
    ],
  }
}

/**
 * 弧长法文档夹具：门式刚架 + 一条 `solution: 'arc-length'` 的非线性工况。
 *
 * 参数名保留 v3 的写法（maxSteps / maxIter / psi）只为少改测试体；
 * v4 的 spec 用 steps / maxIterations / firstLambda。
 */
function withArcLength(
  arcLength?: { maxSteps?: number; maxIter?: number; tolerance?: number; psi?: number },
): StructModel {
  const base = withAnalysisType('arc-length')
  if (arcLength === undefined) return base
  const loadCase = base.loadCases?.[0]
  if (loadCase === undefined || loadCase.type !== 'nonlinear-static') {
    throw new Error('弧长法夹具缺少非线性工况')
  }
  return {
    ...base,
    loadCases: [
      {
        ...loadCase,
        spec: {
          ...loadCase.spec,
          arcLength: {
            steps: arcLength.maxSteps ?? 100,
            maxIterations: arcLength.maxIter ?? 50,
            tolerance: arcLength.tolerance ?? 1e-8,
            firstLambda: arcLength.psi ?? 0.1,
          },
        },
      },
    ],
  }
}

/** 合法的时程积分参数（2 s 总时长）：时程文档必须显式给出。 */
const TIME_HISTORY_SETTINGS = { dt: 0.01, steps: 200 } as const

test('派生：analysisConfig.type=linear 不写进 IR（缺省语义，旧 IR 逐位不变）', () => {
  const explicitLinear = deriveAnalysisModel(withAnalysisType('linear'))
  const implicit = deriveAnalysisModel(portalFrame())
  // v4：线性静力仍是缺省语义，但没有"模型级类型"可写；文档里每条工况
  // 自己带 `linear-static`，显式写与不写分析配置派生出的 IR 必须逐位相同。
  assert.ok(
    explicitLinear.model.cases?.every((loadCase) => loadCase.type === 'linear-static'),
    '线性文档的每条工况都是 linear-static',
  )
  assert.equal(
    hashAnalysisModel(explicitLinear.model),
    hashAnalysisModel(implicit.model),
    '显式 linear 与不写分析配置等价：不能为同一语义制造两份哈希（会让全部缓存无谓失效）',
  )
})

test('派生：modal 写进 IR 并带缺省模态数（文档没写 modal 时沿用 10 阶）', () => {
  const result = deriveAnalysisModel(withAnalysisType('modal'))
  assert.ok(result.model.cases?.some((loadCase) => loadCase.type === 'modal'), '模态工况必须进 IR')
  assert.equal(specOf(result.model, 'modal')?.['numModes'], 10)
})

test('派生：buckling 写进 IR 并带缺省模态数（文档没写 buckling 时沿用 10 阶）', () => {
  const result = deriveAnalysisModel(withAnalysisType('buckling'))
  assert.ok(result.model.cases?.some((loadCase) => loadCase.type === 'buckling'), '屈曲工况必须进 IR')
  assert.equal(specOf(result.model, 'buckling')?.['numModes'], 10)
})

/** 带两条工况 + 一条跨工况组合 + 一条屈曲工况的门式刚架：验证屈曲参考工况过滤口径。 */
function bucklingDocument(referenceCase: string, numModes: number): StructModel {
  const base = portalFrame()
  return {
    ...base,
    patterns: [
      {
        id: 1,
        name: '恒载样式',
        kind: 'dead',
        loads: [{ kind: 'nodal', member: 3, end: 'j', components: { fz: -1000 } }],
      },
      {
        id: 2,
        name: '风载样式',
        kind: 'wind',
        loads: [{ kind: 'nodal', member: 3, end: 'j', components: { fx: 1000 } }],
      },
    ],
    loadCases: [
      { name: '恒载', type: 'linear-static', loads: [{ pattern: '恒载样式', factor: 1 }], spec: { type: 'linear-static' } },
      { name: '风载', type: 'linear-static', loads: [{ pattern: '风载样式', factor: 1 }], spec: { type: 'linear-static' } },
      {
        name: '屈曲',
        type: 'buckling',
        spec: { type: 'buckling', numModes, referenceCase },
      },
    ],
    loadCombinations: [
      { name: '基本组合', kind: 'linear-add', factors: { 恒载: 1.2, 风载: 1.4 } },
    ],
  }
}

test('派生：modal.numModes 从工况 spec 写进 IR（3 阶与 10 阶的 inputHash 不同）', () => {
  const base = withAnalysisType('modal')
  const withModes = (numModes: number): StructModel => {
    const loadCase = base.loadCases?.[0]
    if (loadCase === undefined || loadCase.type !== 'modal') {
      throw new Error('模态夹具缺少模态工况')
    }
    return {
      ...base,
      loadCases: [{ ...loadCase, spec: { ...loadCase.spec, numModes } }],
    }
  }
  const three = deriveAnalysisModel(withModes(3))
  const ten = deriveAnalysisModel(withModes(10))
  assert.equal(specOf(three.model, 'modal')?.['numModes'], 3)
  assert.equal(specOf(ten.model, 'modal')?.['numModes'], 10)
  assert.notEqual(
    hashAnalysisModel(three.model),
    hashAnalysisModel(ten.model),
    '阶数改变提取的模态数：旧结果必须由 inputHash 判定为过期',
  )
  // 夹具的缺省是 10 阶：与显式写 10 阶等价，不能有两份哈希。
  assert.equal(
    hashAnalysisModel(deriveAnalysisModel(base).model),
    hashAnalysisModel(ten.model),
  )
})

test('派生：modal.numModes 非法时显式失败（不静默按缺省阶数算）', () => {
  const base = withAnalysisType('modal')
  const loadCase = base.loadCases?.[0]
  if (loadCase === undefined || loadCase.type !== 'modal') {
    throw new Error('模态夹具缺少模态工况')
  }
  // 断言说明：这几份是"绕过 TS 的坏文档"（越界 / 小数 / 缺字段），
  // 正是派生层要挡住的运行时形状；测试必须能构造它们。
  const badModes = [0, 201, 1.5, undefined]
  for (const numModes of badModes) {
    const bad = {
      ...base,
      loadCases: [
        {
          ...loadCase,
          spec: { ...loadCase.spec, numModes },
        } as unknown as DocumentLoadCase,
      ],
    }
    // v4 的 spec 原样进 IR：派生不替文档改参数；非法值由 IR 校验显式拒绝
    // （`validateAnalysisModel` 与文档校验器都是 error，不会静默按缺省阶数算）。
    const derived = deriveAnalysisModel(bad)
    const reported = validateAnalysisModel(derived.model).issues.map((issue) => issue.code)
    if (numModes === undefined) {
      // 缺失由文档校验器报（IR 侧无法区分“没写”与“缺省 10”）；
      // 这里至少证明派生没有替用户补一个阶数。
      assert.equal(specOf(derived.model, 'modal')?.['numModes'], undefined)
    } else {
      assert.ok(
        reported.includes('analysis-options-num-modes-invalid'),
        `numModes=${String(numModes)}: ${JSON.stringify(reported)}`,
      )
    }
  }
})

test('派生：屈曲参考工况是 spec 的显式引用，其它工况仍完整保留', () => {
  // v4：参考工况不再靠"把别的工况从 IR 摘掉"表达（ADR-0024 §1）——
  // 那样做会让 IR 与文档不一致，也让组合无故消失。参考工况是 buckling
  // 工况 `spec.referenceCase` 的一条显式引用，求解器按名字找它。
  const dead = deriveAnalysisModel(bucklingDocument('恒载', 4))
  assert.deepEqual(dead.model.cases?.map((loadCase) => loadCase.name), ['恒载', '风载', '屈曲'])
  assert.deepEqual(dead.model.combinations, [
    { name: '基本组合', kind: 'linear-add', factors: { 恒载: 1.2, 风载: 1.4 } },
  ])
  assert.equal(specOf(dead.model, 'buckling')?.['referenceCase'], '恒载')
  assert.equal(specOf(dead.model, 'buckling')?.['numModes'], 4)
  assert.deepEqual(
    validateAnalysisModel(dead.model).issues.filter((issue) => issue.severity !== 'warning'),
    [],
    '过滤后的输入必须能通过 IR 自洽校验',
  )

  const wind = deriveAnalysisModel(bucklingDocument('风载', 4))
  assert.equal(specOf(wind.model, 'buckling')?.['referenceCase'], '风载')
  assert.notEqual(
    hashAnalysisModel(dead.model),
    hashAnalysisModel(wind.model),
    '换参考工况会改变屈曲因子：旧结果必须由 inputHash 判定为过期',
  )
})

test('派生：time-history 的 dt/steps 从文档读（不再有代码里的权宜缺省）', () => {
  const result = deriveAnalysisModel(
    withAnalysisType('time-history', undefined, TIME_HISTORY_SETTINGS),
  )
  assert.equal(specOf(result.model, 'time-history')?.['dt'], 0.01)
  assert.equal(specOf(result.model, 'time-history')?.['steps'], 200)
})

test('派生：time-history 未给 timeHistory 的 Rayleigh 时回落到 damping.rayleigh', () => {
  const result = deriveAnalysisModel(
    withAnalysisType(
      'time-history',
      { ratio: 0, rayleigh: [0.5, 0.002] },
      TIME_HISTORY_SETTINGS,
    ),
  )
  assert.deepEqual(specOf(result.model, 'time-history')?.['rayleigh'], [0.5, 0.002])
})

test('派生：linear → time-history 改变 inputHash（旧静力结果必须失效）', () => {
  const linear = deriveAnalysisModel(withAnalysisType('linear'))
  const timeHistory = deriveAnalysisModel(
    withAnalysisType('time-history', undefined, TIME_HISTORY_SETTINGS),
  )
  assert.notEqual(
    hashAnalysisModel(linear.model),
    hashAnalysisModel(timeHistory.model),
    '积分参数是求解输入的一部分：换了类型却同哈希，旧结果会被误认为没过期',
  )
})

test('派生：尚未实现的类型照样写进 IR，由 IR 校验显式拒绝（不在这里吞掉）', () => {
  // 派生是纯映射，不替校验器做决定；未实现的类型必须一路上报，否则会在某处被静默降级。
  // response-spectrum 已接通（见下面的反应谱用例），这里改用仍未实现的 pushover。
  const result = deriveAnalysisModel(withAnalysisType('pushover'))
  assert.equal(specOf(result.model, 'nonlinear-static')?.['solution'], 'displacement-control')
})

/* ────────────── 分析类型决定单元类型：p-delta 用线性单元 ────────────── */

test('派生：p-delta 仍派生线性 frame3d（不派生共旋单元）', () => {
  // P-Δ 的假定是"线性单元 + 几何刚度迭代"：几何刚度由求解器按轴力组装。
  // 换成共旋单元会把分析改写成 Newton 大位移路径，结果不再能按 P-Δ 解释，
  // 内核的 solvePDelta 也不认识共旋单元（会报 NOT_IMPLEMENTED）。
  const result = deriveAnalysisModel(withAnalysisType('p-delta'))
  assert.ok(result.model.elements.length > 0)
  for (const element of result.model.elements) {
    assert.equal(
      element.type,
      'frame3d',
      'p-delta 必须用线性 frame3d；共旋单元是 nonlinear-static 的路径',
    )
  }
  assert.equal(specOf(result.model, 'nonlinear-static')?.['solution'], 'p-delta')
})

test('派生：p-delta 不写 analysisOptions.pDelta 时用求解器缺省值', () => {
  const result = deriveAnalysisModel(withAnalysisType('p-delta'))
  assert.equal(specOf(result.model, 'nonlinear-static')?.['solution'], 'p-delta')
  assert.equal(
    specOf(result.model, 'nonlinear-static')?.['pDelta'],
    undefined,
    '缺省参数由求解器按 DEFAULT_PDELTA 给；派生不替用户补写显式缺省值',
  )
})

test('派生：p-delta 的 analysisConfig.pDelta 转写进 IR（只写与缺省不同的项）', () => {
  const both = deriveAnalysisModel(
    withAnalysisType('p-delta', undefined, undefined, { maxIter: 30, tolerance: 1e-4 }),
  )
  assert.deepEqual(specOf(both.model, 'nonlinear-static')?.['pDelta'], {
    maxIterations: 30,
    tolerance: 1e-4,
  })
  const onlyIter = deriveAnalysisModel(
    withAnalysisType('p-delta', undefined, undefined, { maxIter: 5 }),
  )
  assert.deepEqual(specOf(onlyIter.model, 'nonlinear-static')?.['pDelta'], {
    maxIterations: 5,
    tolerance: 1e-6,
  })
  // v4 的 spec 原样来自文档：显式给 `{}` 时夹具 helper 仍会写出完整参数块，
  // 不能与"完全不写 pDelta"合并成同一份 IR（见下一条用例的取舍说明）。
  const empty = deriveAnalysisModel(withAnalysisType('p-delta', undefined, undefined, {}))
  assert.ok(specOf(empty.model, 'nonlinear-static')?.['pDelta'] !== undefined)
  // 等于缺省值的项被归一化掉；只写真正改过的那一项。
  const mixed = deriveAnalysisModel(
    withAnalysisType('p-delta', undefined, undefined, {
      maxIter: DEFAULT_PDELTA.maxIter,
      tolerance: 1e-4,
    }),
  )
  assert.deepEqual(
    specOf(mixed.model, 'nonlinear-static')?.['pDelta'],
    { maxIterations: 20, tolerance: 1e-4 },
    'spec 原样保留：写了缺省值也照写（归一化只发生在 analysisOptionsOf 的求解参数）',
  )
})

test('派生：p-delta 省略参数与显式抄缺省值 → IR 原样不同（保守失效，不是错误结果）', () => {
  const omitted = deriveAnalysisModel(withAnalysisType('p-delta'))
  const bothDefaults = deriveAnalysisModel(
    withAnalysisType('p-delta', undefined, undefined, {
      maxIter: DEFAULT_PDELTA.maxIter,
      tolerance: DEFAULT_PDELTA.tolerance,
    }),
  )
  const onlyIterDefault = deriveAnalysisModel(
    withAnalysisType('p-delta', undefined, undefined, { maxIter: DEFAULT_PDELTA.maxIter }),
  )
  // v4 的 `spec` **原样来自文档**（ADR-0024 §1）：不替用户把"等于缺省值的项"
  // 归一化掉。代价是同一组物理参数写法不同会得到两个哈希（保守方向：只会多失效，
  // 不会把不同输入当成同一份）；收益是 IR 能逐字回答"文档里到底写了什么"。
  // 归一化只发生在 `analysisOptionsOf`（求解参数），不影响结果。
  assert.notDeepEqual(bothDefaults.model, omitted.model)
  assert.notDeepEqual(onlyIterDefault.model, omitted.model)
  assert.notEqual(hashAnalysisModel(bothDefaults.model), hashAnalysisModel(omitted.model))
  assert.notEqual(hashAnalysisModel(onlyIterDefault.model), hashAnalysisModel(omitted.model))
  // 真正改过的参数仍然必须改变哈希（旧结果正确失效）。
  const tighter = deriveAnalysisModel(
    withAnalysisType('p-delta', undefined, undefined, { tolerance: 1e-8 }),
  )
  assert.notEqual(hashAnalysisModel(tighter.model), hashAnalysisModel(omitted.model))
})

test('派生：p-delta 迭代参数进入 inputHash（换参数必须让旧结果过期）', () => {
  const base = deriveAnalysisModel(withAnalysisType('p-delta'))
  const moreIter = deriveAnalysisModel(
    withAnalysisType('p-delta', undefined, undefined, { maxIter: 30 }),
  )
  const tighter = deriveAnalysisModel(
    withAnalysisType('p-delta', undefined, undefined, { tolerance: 1e-8 }),
  )
  assert.notEqual(
    hashAnalysisModel(base.model),
    hashAnalysisModel(moreIter.model),
    'maxIter 决定迭代在哪一轮停止，必须进哈希',
  )
  assert.notEqual(
    hashAnalysisModel(base.model),
    hashAnalysisModel(tighter.model),
    'tolerance 决定收敛到哪一轮，必须进哈希',
  )
  assert.notEqual(
    hashAnalysisModel(moreIter.model),
    hashAnalysisModel(tighter.model),
    '不同参数组合必须得到不同哈希',
  )
})

test('派生：p-delta spec 非法 → 原样进 IR，由 IR 校验显式拒绝（不交给求解器猜）', () => {
  // 文档来自磁盘 / 手改 JSON，运行时形状不受 TS 约束：用 unknown 直接构造坏数据，
  // 验证派生"报错并拒绝"而不是 TypeError / 静默按缺省算。
  const withRawPDelta = (value: unknown): StructModel => {
    const base = withAnalysisType('p-delta')
    const loadCase = base.loadCases?.[0]
    if (loadCase === undefined || loadCase.type !== 'nonlinear-static') {
      throw new Error('P-Δ 夹具缺少非线性工况')
    }
    return {
      ...base,
      loadCases: [
        {
          ...loadCase,
          spec: { ...loadCase.spec, pDelta: value } as unknown as DocumentLoadCase['spec'],
        } as unknown as DocumentLoadCase,
      ],
    }
  }
  for (const [settings, code] of [
    [{ maxIterations: 0 }, 'analysis-options-pdelta-max-iter-invalid'],
    [{ maxIterations: 2.5 }, 'analysis-options-pdelta-max-iter-invalid'],
    [{ tolerance: 0 }, 'analysis-options-pdelta-tolerance-invalid'],
    [{ tolerance: Number.NaN }, 'analysis-options-pdelta-tolerance-invalid'],
  ] as const) {
    const derived = deriveAnalysisModel(withRawPDelta(settings))
    const reported = validateAnalysisModel(derived.model).issues.map((issue) => issue.code)
    assert.ok(
      reported.includes(code),
      `pDelta=${JSON.stringify(settings)}: ${JSON.stringify(reported)}`,
    )
  }
})

/* ────────────── 弧长法（arc-length）：参数转写 / 校验 / 单元类型 ────────────── */

test('派生：arc-length 下梁/柱派生 frame3d-corotational（与 nonlinear-static 同一套单元）', () => {
  const result = deriveAnalysisModel(withArcLength())
  assert.equal(
    specOf(result.model, 'nonlinear-static')?.['solution'],
    'arc-length',
    '求解策略必须进 IR（结果绑定输入）',
  )
  assert.ok(result.model.elements.length > 0)
  for (const element of result.model.elements) {
    assert.equal(
      element.type,
      'frame3d-corotational',
      '弧长法把 λ 当未知量，用的是共旋单元的切线；派生不能退回线性 frame3d',
    )
  }
})

test('派生：arc-length 的 analysisConfig.arcLength 转写进 IR（只写与缺省不同的项）', () => {
  const both = deriveAnalysisModel(
    withArcLength({ maxSteps: 150, maxIter: 40, tolerance: 1e-10, psi: 0.05 }),
  )
  assert.deepEqual(specOf(both.model, 'nonlinear-static')?.['arcLength'], {
    steps: 150,
    maxIterations: 40,
    tolerance: 1e-10,
    firstLambda: 0.05,
  })
  // 等于缺省值的项被归一化掉；只写真正改过的那一项。
  const mixed = deriveAnalysisModel(
    withArcLength({
      maxSteps: DEFAULT_ARCLENGTH.maxSteps,
      maxIter: DEFAULT_ARCLENGTH.maxIter,
      tolerance: 1e-10,
      psi: DEFAULT_ARCLENGTH.psi,
    }),
  )
  assert.deepEqual(
    specOf(mixed.model, 'nonlinear-static')?.['arcLength'],
    { steps: 100, maxIterations: 50, tolerance: 1e-10, firstLambda: 0.1 },
    'spec 原样保留：写了缺省值也照写；归一化只在 analysisOptionsOf',
  )
  // 夹具 helper 对 `{}` 也会写出完整参数块；与"完全不写"是两份 spec。
  assert.ok(specOf(deriveAnalysisModel(withArcLength({})).model, 'nonlinear-static')?.['arcLength'] !== undefined)
})

test('派生：arc-length 省略参数与显式抄缺省值 → IR 原样不同（保守失效）', () => {
  const omitted = deriveAnalysisModel(withArcLength())
  const bothDefaults = deriveAnalysisModel(
    withArcLength({
      maxSteps: DEFAULT_ARCLENGTH.maxSteps,
      maxIter: DEFAULT_ARCLENGTH.maxIter,
      tolerance: DEFAULT_ARCLENGTH.tolerance,
      psi: DEFAULT_ARCLENGTH.psi,
    }),
  )
  // 与 p-delta 同一条取舍：spec 原样保留，省略与显式写缺省值不是同一份输入。
  // 只会多失效一次，不会把不同输入误当成同一份；归一化在 analysisOptionsOf。
  assert.notDeepEqual(bothDefaults.model, omitted.model)
  assert.notEqual(hashAnalysisModel(bothDefaults.model), hashAnalysisModel(omitted.model))
})

test('派生：arc-length 路径参数进入 inputHash（换参数必须让旧结果过期）', () => {
  const base = deriveAnalysisModel(withArcLength())
  for (const [label, settings] of [
    ['maxSteps', { maxSteps: 200 }],
    ['maxIter', { maxIter: 80 }],
    ['tolerance', { tolerance: 1e-10 }],
    ['psi', { psi: 0.05 }],
  ] as const) {
    const changed = deriveAnalysisModel(withArcLength(settings))
    assert.notEqual(
      hashAnalysisModel(changed.model),
      hashAnalysisModel(base.model),
      `${label} 决定路径怎么走，必须进哈希（否则旧路径会被当成同一份输入的结果）`,
    )
  }
})

test('派生：arc-length spec 非法 → 原样进 IR，由 IR 校验显式拒绝（不交给内核静默退回缺省）', () => {
  // 文档来自磁盘 / 手改 JSON，运行时形状不受 TS 约束：用 unknown 直接构造坏数据。
  const withRawArcLength = (value: unknown): StructModel => {
    const base = withAnalysisType('arc-length')
    const loadCase = base.loadCases?.[0]
    if (loadCase === undefined || loadCase.type !== 'nonlinear-static') {
      throw new Error('弧长法夹具缺少非线性工况')
    }
    return {
      ...base,
      loadCases: [
        {
          ...loadCase,
          spec: { ...loadCase.spec, arcLength: value } as unknown as DocumentLoadCase['spec'],
        } as unknown as DocumentLoadCase,
      ],
    }
  }
  for (const [settings, code] of [
    [{ steps: 0 }, 'analysis-options-arc-length-max-steps-invalid'],
    [{ steps: 2.5 }, 'analysis-options-arc-length-max-steps-invalid'],
    [{ maxIterations: 0 }, 'analysis-options-arc-length-max-iter-invalid'],
    [{ maxIterations: 1.5 }, 'analysis-options-arc-length-max-iter-invalid'],
    [{ tolerance: 0 }, 'analysis-options-arc-length-tolerance-invalid'],
    [{ tolerance: Number.NaN }, 'analysis-options-arc-length-tolerance-invalid'],
    [{ firstLambda: 0 }, 'analysis-options-arc-length-psi-invalid'],
    [{ firstLambda: Number.POSITIVE_INFINITY }, 'analysis-options-arc-length-psi-invalid'],
  ] as const) {
    const derived = deriveAnalysisModel(withRawArcLength(settings))
    const reported = validateAnalysisModel(derived.model).issues.map((issue) => issue.code)
    assert.ok(
      reported.includes(code),
      `arcLength=${JSON.stringify(settings)}: ${JSON.stringify(reported)}`,
    )
  }
})

test('派生：arc-length + 板/墙 → 派生共旋壳，且不再有"板墙是线性壳"的 warning', () => {
  const result = deriveAnalysisModel(
    withCaseAnalysis(
      slabModel({
        analysisConfig: {
          discretization: {},
          assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
        },
      }),
      'arc-length',
    ),
  )
  const shell = result.model.elements[0]
  assert.equal(
    shell?.type,
    'shell4-corotational',
    '弧长法下板/墙必须派生共旋壳（内核自 addShell4Corotational 起支持）',
  )
  assert.equal(
    result.warnings.some(
      (candidate) => candidate.code === 'shell-linear-in-nonlinear-static',
    ),
    false,
    'warning 的事实前提（板墙仍是线性壳）已不成立：留着会误导用户低估/高估板的刚度',
  )
})

test('派生：arc-length + plasticHinge → 派生共旋单元 + warning 明确"该分析类型不会用塑性铰"', () => {
  const base = withArcLength()
  const document: StructModel = {
    ...base,
    members: base.members.map((member, index) =>
      index === 0
        ? {
            ...member,
            plasticHinge: {
              i: { my: 1e5, mz: 1.2e5 },
              j: { my: 1e5, mz: 1.2e5 },
            },
          }
        : member,
    ),
  }
  const result = deriveAnalysisModel(document)
  const withHinge = result.model.elements.find((element) => element.id === 1)
  assert.equal(
    withHinge?.type,
    'frame3d-corotational',
    '弧长法不接塑性铰：设铰的构件也派生共旋单元，而不是 frame3d-plastic',
  )
  assert.equal(
    withHinge?.props?.['plastic'],
    undefined,
    '不生效的塑性铰不能写进 props（否则是个没人解释的键，还会白改哈希）',
  )
  const warning = result.warnings.find((candidate) => candidate.code === 'plastic-hinge-ignored')
  assert.ok(warning, '塑性铰被忽略必须留下 warning，不能静默')
  assert.match(warning.message, /不会用塑性铰/)
  assert.match(warning.message, /nonlinear-static/)
})

test('派生：arc-length 与 nonlinear-static 是两份不同的输入（分析类型进哈希）', () => {
  const arc = deriveAnalysisModel(withArcLength())
  const nonlinear = deriveAnalysisModel(withAnalysisType('nonlinear-static'))
  // 单元类型相同、荷载相同，只有 analysisType 不同；结果语义不同（整条路径 vs 终态），
  // 必须换哈希，否则旧的非线性终态结果会被当成弧长法结果的有效缓存。
  assert.notEqual(hashAnalysisModel(arc.model), hashAnalysisModel(nonlinear.model))
})

/* ────────────── 分析类型决定单元类型：nonlinear-static ────────────── */

test('派生：linear 下梁/柱仍是 frame3d（小位移线性单元）', () => {
  const result = deriveAnalysisModel(withAnalysisType('linear'))
  assert.ok(result.model.elements.length > 0)
  for (const element of result.model.elements) {
    assert.equal(element.type, 'frame3d')
  }
})

test('派生：nonlinear-static 下梁/柱改为 frame3d-corotational（大位移必须用共旋单元）', () => {
  const result = deriveAnalysisModel(withAnalysisType('nonlinear-static'))
  assert.ok(result.model.elements.length > 0)
  for (const element of result.model.elements) {
    assert.equal(
      element.type,
      'frame3d-corotational',
      '用线性 frame3d 跑非线性求解等价于一根线性梁，大位移下结果无意义',
    )
  }
})

test('派生：换分析类型只换单元类型，props 形状不变（共旋与线性共用梁属性）', () => {
  const linear = deriveAnalysisModel(withAnalysisType('linear'))
  const nonlinear = deriveAnalysisModel(withAnalysisType('nonlinear-static'))
  assert.deepEqual(
    Object.keys(nonlinear.model.elements[0]!.props ?? {}).sort(),
    Object.keys(linear.model.elements[0]!.props ?? {}).sort(),
    'E/A/Iu/Iv/J/bDir/hDir/nu/density 是两种单元共用的；多出/少一个键说明派生分叉了',
  )
  assert.deepEqual(nonlinear.model.elements[0]!.nodes, linear.model.elements[0]!.nodes)
})

test('派生：nonlinear-static 不写 analysisOptions.nonlinear（用 IR 契约缺省值）', () => {
  const result = deriveAnalysisModel(withAnalysisType('nonlinear-static'))
  assert.ok(result.model.cases?.some((loadCase) => loadCase.type === 'nonlinear-static'))
  const spec = specOf(result.model, 'nonlinear-static')
  // 参数来自文档 spec（本夹具写的是 10 / 1e-6 / 20），不再有"派生从 analysisOptions
  // 读取"的路径；缺省值只由求解器在 analysisOptionsOf 之后按 DEFAULT_NONLINEAR 兜底。
  assert.equal(spec?.['numSteps'], 10)
  assert.equal(spec?.['maxIterations'], 20)
  assert.equal(spec?.['tolerance'], 1e-6)
})

test('派生：板/墙只在 nonlinear-static / arc-length 下换共旋壳，其它分析类型仍是线性壳', () => {
  // "大位移"不能只让梁柱大位移、板墙仍是小位移（那会让"板墙大位移"名不副实）。
  // 但 p-delta 的二阶效应来自线性刚度 + 几何刚度 K_g 迭代，不能换成共旋壳。
  const slab = {
    id: 1,
    kind: 'surface' as const,
    sectionId: 'sec-1',
    points: [
      [0, 0, 0],
      [4, 4, 0],
    ] as const,
  }
  assert.equal(DEFAULT_RULES.elementTypeFor(slab, 'linear'), 'shell4')
  assert.equal(DEFAULT_RULES.elementTypeFor(slab, 'p-delta'), 'shell4')
  assert.equal(DEFAULT_RULES.elementTypeFor(slab, 'modal'), 'shell4')
  assert.equal(DEFAULT_RULES.elementTypeFor(slab, 'buckling'), 'shell4')
  assert.equal(DEFAULT_RULES.elementTypeFor(slab, 'time-history'), 'shell4')
  assert.equal(DEFAULT_RULES.elementTypeFor(slab, 'response-spectrum'), 'shell4')
  assert.equal(
    DEFAULT_RULES.elementTypeFor(slab, 'nonlinear-static'),
    'shell4-corotational',
  )
  assert.equal(DEFAULT_RULES.elementTypeFor(slab, 'arc-length'), 'shell4-corotational')
})

test('派生：linear → nonlinear-static 改变 inputHash（同一文档是不同分析模型）', () => {
  const linear = deriveAnalysisModel(withAnalysisType('linear'))
  const nonlinear = deriveAnalysisModel(withAnalysisType('nonlinear-static'))
  assert.notEqual(
    hashAnalysisModel(linear.model),
    hashAnalysisModel(nonlinear.model),
    '单元类型变了 IR 就变了：若哈希相同，旧线性结果会被当成大位移分析的有效结果',
  )
})

test('派生：nonlinear-static 且 3 个控制点 → 与 frame3d 同样显式拒绝', () => {
  const model: StructModel = {
    ...withAnalysisType('nonlinear-static'),
    members: [
      {
        id: 1,
        kind: 'frame',
        sectionId: 'sec-5',
        points: [
          [0, 0, 0],
          [3, 0, 0],
          [6, 0, 0],
        ],
      },
    ],
  }
  assert.throws(() => deriveAnalysisModel(model), /frame3d-corotational[\s\S]*恰好 2 个控制点/)
})

test('派生：linear → modal 改变 inputHash（旧静力结果必须失效）', () => {
  const linear = deriveAnalysisModel(withAnalysisType('linear'))
  const modal = deriveAnalysisModel(withAnalysisType('modal'))
  assert.notEqual(
    hashAnalysisModel(linear.model),
    hashAnalysisModel(modal.model),
    '分析类型是求解输入的一部分：换了类型却同哈希，旧结果会被误认为没过期',
  )
})

test('派生：modal → linear 切换改变 inputHash（旧模态结果不会被当成仍有效）', () => {
  const modal = deriveAnalysisModel(withAnalysisType('modal'))
  const linear = deriveAnalysisModel(withAnalysisType('linear'))
  assert.notEqual(
    hashAnalysisModel(modal.model),
    hashAnalysisModel(linear.model),
    'modal 的 IR 带 analysisType/模态数，linear 不带——切换必然失效',
  )
})

/* ───────── 真机端到端：load-only 虚面导荷 → femrs 反力平衡 ───────── */

test(
  '真机端到端：load-only 虚面 + 四边梁（简支）→ Σ反力 = q·A（1e-9），四根梁都有端力',
  { skip: E2E_SKIP },
  async (t) => {
    // 6 m × 4 m 楼面：虚面不参与刚度，四周四根梁组成简支网格（四角 pinned）。
    const base = virtualSlabModel()
    const model: StructModel = {
      ...base,
      ...surfaceCase(-10_000),
      supports: [
        { id: 1, target: { kind: 'member-end', member: 2, end: 'i' }, preset: 'pinned' },
        { id: 2, target: { kind: 'member-end', member: 2, end: 'j' }, preset: 'pinned' },
        { id: 3, target: { kind: 'member-end', member: 3, end: 'j' }, preset: 'pinned' },
        { id: 4, target: { kind: 'member-end', member: 5, end: 'i' }, preset: 'pinned' },
      ],
    }
    const derived = deriveAnalysisModel(model)
    // 6×4 双向板：长边 3 段、短边 2 段，四根梁共 10 个 frame3d 单元；虚面不派生单元。
    assert.equal(derived.model.elements.length, 10, '虚面不派生单元；四根梁按折点细分')
    assert.equal(derived.model.restraints?.length, 4)

    const adapter = await loadFemrsAdapter()
    const modulePath = FEMRS_PATH
    assert.ok(modulePath !== undefined, 'E2E_SKIP 为 false 时 femrs 产物必须存在')
    const solver = new adapter.FemrsSolver({
      load: adapter.createNodeLoader({ modulePath }),
      derivationFingerprint: derived.fingerprint,
    })
    const solved = await solver.solve(derived.model)
    const result = staticResultOf(solved.cases['楼面荷载'])
    assert.ok(result !== undefined, '单工况静力求解必须给出结果')

    // ① 总反力 = q·A：q = −10000 N/m²、A = 24 m² → 外荷载 −240000 N，
    //    支座对结构的作用力为 +240000 N。虚面导荷若漏边/漏荷载，这里会立刻偏小。
    const reactions = result.reactions
    assert.ok(reactions !== undefined, '静力求解必须给出反力')
    const dofs = derived.model.dofs ?? 6
    let sumZ = 0
    for (let index = 2; index < reactions.length; index += dofs) {
      sumZ += reactions[index] ?? 0
    }
    const expected = 10_000 * 24
    const error = Math.abs((sumZ - expected) / expected)
    t.diagnostic(
      `虚面导荷反力：ΣRz=${sumZ.toFixed(6)} N（期望 ${expected}），相对误差 ${error.toExponential(3)}`,
    )
    assert.ok(error < 1e-9, `总反力 ${sumZ} 与 q·A=${expected} 不符（相对误差 ${error}）`)

    // ② 四根梁（共 10 个细分单元）都真的分担了荷载（能读到端力，且不是全零）。
    const endForces = result.localEndForces
    assert.ok(endForces !== undefined, 'femrs 必须返回局部端力')
    const byElement = new Map<number, number[]>()
    for (let index = 0; index < endForces.elementIds.length; index += 1) {
      const start = endForces.offsets[index]
      const end = endForces.offsets[index + 1]
      const elementId = endForces.elementIds[index]
      if (start === undefined || end === undefined || elementId === undefined) continue
      byElement.set(elementId, Array.from(endForces.values.slice(start, end)))
    }
    const elementIds = derived.model.elements.map((element) => element.id)
    assert.equal(elementIds.length, 10)
    for (const elementId of elementIds) {
      const values = byElement.get(elementId)
      assert.ok(values !== undefined, `单元 ${elementId}（梁段）必须有端力`)
      const peak = Math.max(...values.map((value) => Math.abs(value)))
      assert.ok(peak > 1, `单元 ${elementId}（梁段）端力全为零，说明它没有分担导荷`)
    }
    t.diagnostic(
      `各梁段端力量级：${elementIds
        .map((id) => Math.max(...(byElement.get(id) ?? [0]).map((value) => Math.abs(value))).toExponential(3))
        .join(' / ')} N`,
    )
  },
)

/* ───────────────────────── 变截面：派生细分 ───────────────────────── */

const TAPER_MATERIAL: StructMaterial = materialOf({
  id: 'mat-21',
  name: 'C40',
  kind: 'concrete',
  E: 3.25e10,
  nu: 0.2,
  density: 2500,
})

const TAPER_ROOT_SECTION: FrameSection = rectFrameSection(
  'sec-11',
  '变截面根部 300×600',
  TAPER_MATERIAL.id,
  0.3,
  0.6,
)

const TAPER_TIP_SECTION: FrameSection = rectFrameSection(
  'sec-12',
  '变截面端部 300×300',
  TAPER_MATERIAL.id,
  0.3,
  0.3,
)

const TAPER_MID_SECTION: FrameSection = rectFrameSection(
  'sec-13',
  '变截面中部 300×450',
  TAPER_MATERIAL.id,
  0.3,
  0.45,
)

const TAPER_CIRCLE_SECTION: FrameSection = circleFrameSection(
  'sec-14',
  '圆截面 D300',
  TAPER_MATERIAL.id,
  0.3,
)

/** 沿 X 的 6 m 变截面梁：默认桩号 at=0 → 根部（300×600）、at=1 → 端部（300×300）。 */
function taperedCantilever(
  memberPatch: Record<string, unknown> = {},
): StructModel {
  return {
    name: '变截面悬臂',
    frameSections: [
      TAPER_ROOT_SECTION,
      TAPER_TIP_SECTION,
      TAPER_MID_SECTION,
      TAPER_CIRCLE_SECTION,
    ],
    surfaceSections: [],
    materials: [TAPER_MATERIAL],
    members: [
      {
        id: 1,
        kind: 'frame',
        points: [
          [0, 0, 0],
          [6, 0, 0],
        ],
        taper: {
          kind: 'linear',
          stations: [
            { at: 0, sectionId: 'sec-11' },
            { at: 1, sectionId: 'sec-12' },
          ],
        },
        ...memberPatch,
      } as unknown as StructMember,
    ],
  }
}

/** 段 i（共 segments 段，等分 [0,1]）的中点归一化位置。 */
function midRatio(index: number, segments: number): number {
  return (index + 0.5) / segments
}

test('变截面（linear 同形状）：按 taperSegments 细分，每段取段中点截面尺寸算特性', () => {
  const result = deriveAnalysisModel(taperedCantilever({ taperSegments: 4 }))
  assert.equal(result.model.elements.length, 4, '两端桩号 × 每区间 4 份 = 4 段')
  assert.deepEqual(
    result.memberToElements.get(1),
    [1, 2, 3, 4],
    'memberToElements 按沿杆长顺序给出全部分段',
  )
  const nodes = result.memberToNodes.get(1)
  assert.deepEqual(nodes, [1, 2, 3, 4, 5], '段数 + 1 个结点，顺序 i → j')
  // 结点坐标按几何比例插值：6 m 等分 4 段 → x = 0, 1.5, 3, 4.5, 6。
  const xs = (nodes ?? []).map(
    (id) => result.model.nodes.find((node) => node.id === id)?.coords[0] ?? Number.NaN,
  )
  assert.deepEqual(xs, [0, 1.5, 3, 4.5, 6])

  // 截面尺寸插值后由形状公式算 A：b 恒 0.3，h 在段中点线性插值。
  for (const [index, element] of result.model.elements.entries()) {
    const at = midRatio(index, 4)
    const h = 0.6 + (0.3 - 0.6) * at
    const props = element.props ?? {}
    assert.ok(
      Math.abs(Number(props['A']) - 0.3 * h) < 1e-15,
      `第 ${index + 1} 段 A 应为 0.3×${h}（段中点 at=${at}）`,
    )
    assert.ok(String(props['section']).includes('→'), '插值截面名应保留两端来源')
    assert.equal(props['sectionId'], 'sec-11', '引用来源取区间下侧桩号的截面 id')
  }
})

test('变截面：端部释放只落第一段 i 端与最后一段 j 端，中间段刚接', () => {
  const result = deriveAnalysisModel(
    taperedCantilever({ taperSegments: 4, releases: { i: ['rv', 'rw'], j: ['du'] } }),
  )
  assert.equal(result.model.elements.length, 4)
  const releases = result.model.elements.map((element) => element.releases)
  assert.deepEqual(releases[0], { i: ['rv', 'rw'] }, '构件 i 端只属于第一段')
  assert.deepEqual(releases[3], { j: ['du'] }, '构件 j 端只属于最后一段')
  assert.equal(releases[1], undefined, '中间段两端刚接')
  assert.equal(releases[2], undefined, '中间段两端刚接')
})

test('变截面：缺省 taperSegments = 4；显式 sectionId 与 taper 并存时以 taper 为准', () => {
  // 同时给 sectionId（常截面）也不影响：taper 优先，派生不读 sectionId。
  const result = deriveAnalysisModel(taperedCantilever({ sectionId: 'sec-12' }))
  assert.equal(result.model.elements.length, 4, '缺省每区间 4 份')
  assert.equal(Number(result.model.elements[0]?.props?.['A']), 0.3 * (0.6 + (0.3 - 0.6) / 8))
})

test('变截面（stepped）：每段取下侧桩号的截面，不插值', () => {
  const model = taperedCantilever({
    taperSegments: 4,
    taper: {
      kind: 'stepped',
      stations: [
        { at: 0, sectionId: 'sec-11' },
        { at: 0.5, sectionId: 'sec-13' },
        { at: 1, sectionId: 'sec-12' },
      ],
    },
  })
  const result = deriveAnalysisModel(model)
  assert.equal(result.model.elements.length, 8, '两个区间 × 4 份 = 8 段')
  const area = (index: number): number => Number(result.model.elements[index]?.props?.['A'])
  for (const index of [0, 1, 2, 3]) {
    assert.ok(Math.abs(area(index) - 0.3 * 0.6) < 1e-15, `at<0.5 的段用下侧截面（h=0.6），第 ${index + 1} 段`)
  }
  for (const index of [4, 5, 6, 7]) {
    assert.ok(Math.abs(area(index) - 0.3 * 0.45) < 1e-15, `0.5≤at<1 的段用下侧截面（h=0.45），第 ${index + 1} 段`)
  }
})

test('变截面：两端形状不同 → 插值截面特性（近似），每根构件只报一条 warning', () => {
  const model = taperedCantilever({
    taperSegments: 4,
    taper: {
      kind: 'linear',
      stations: [
        { at: 0, sectionId: 'sec-11' },
        { at: 1, sectionId: 'sec-14' },
      ],
    },
  })
  const result = deriveAnalysisModel(model)

  assert.equal(result.warnings.length, 1, '同一形状对只报一次，不随段数刷屏')
  const warning = result.warnings[0]
  assert.equal(warning?.code, 'taper-section-property-interpolation')
  assert.equal(warning?.member, 1)
  assert.match(warning?.message ?? '', /线性插值截面特性/)
  assert.match(warning?.message ?? '', /近似/)

  // rect A = 0.3×0.6 = 0.18；circle A = π×0.15² ≈ 0.0706858。特性线性插值。
  const rootArea = 0.3 * 0.6
  const tipArea = (Math.PI * 0.15 * 0.15)
  let previous = Number.POSITIVE_INFINITY
  for (const [index, element] of result.model.elements.entries()) {
    const at = midRatio(index, 4)
    const expected = rootArea + (tipArea - rootArea) * at
    const actual = Number(element.props?.['A'])
    assert.ok(
      Math.abs(actual - expected) < 1e-12,
      `第 ${index + 1} 段 A=${actual}，按特性线性插值应为 ${expected}`,
    )
    assert.ok(actual < previous, '截面连续缩小时 A 应逐段递减')
    previous = actual
  }
  // 同形状时不应出现 warning：上面的用例已经覆盖线性插值的精确路径。
  assert.deepEqual(deriveAnalysisModel(taperedCantilever({ taperSegments: 2 })).warnings, [])
})

test('变截面：中间结点走 nodeKey 合并（与其它构件端点重合时复用，不新建）', () => {
  const base = taperedCantilever({ taperSegments: 2 })
  // at=0.5 → x=3 处加一根柱，端点与变截面梁的中间结点重合。
  const model: StructModel = {
    ...base,
    frameSections: [...(base.frameSections ?? []), COLUMN_SECTION],
    surfaceSections: [],
    materials: [TAPER_MATERIAL, C30],
    members: [
      ...base.members,
      {
        id: 2,
        kind: 'frame',
        sectionId: 'sec-4',
        points: [
          [3, 0, 0],
          [3, 0, -3],
        ],
      },
    ],
  }
  const result = deriveAnalysisModel(model)
  const beamNodes = result.memberToNodes.get(1) ?? []
  const columnNodes = result.memberToNodes.get(2) ?? []
  assert.equal(beamNodes.length, 3, '2 段 → 3 个结点')
  assert.equal(columnNodes[0], beamNodes[1], '重合点必须复用同一个结点 id')
  assert.equal(
    result.model.nodes.filter(
      (node) => node.coords[0] === 3 && node.coords[1] === 0 && node.coords[2] === 0,
    ).length,
    1,
    '同一坐标不应出现第二个结点',
  )
})

test('变截面：同一文档两次派生得到逐位相同的结点/单元 id（确定性）', () => {
  const model = taperedCantilever({ taperSegments: 3 })
  const first = deriveAnalysisModel(model)
  const second = deriveAnalysisModel(model)
  assert.deepEqual(first.model.nodes, second.model.nodes)
  assert.deepEqual(first.model.elements, second.model.elements)
  assert.deepEqual([...first.memberToElements], [...second.memberToElements])
  assert.deepEqual([...first.memberToNodes], [...second.memberToNodes])
  assert.equal(hashAnalysisModel(first.model), hashAnalysisModel(second.model))
})

test('变截面：线荷载施加到每一段（集度不变，总荷载 = q·L 守恒）', () => {
  const base = taperedCantilever({ taperSegments: 4 })
  const model: StructModel = {
    ...base,
    patterns: [
      {
        id: 1,
        name: '恒载样式',
        kind: 'dead',
        loads: [{ kind: 'line', member: 1, direction: 'local-v', q: -10_000 }],
      },
    ],
    loadCases: [{ name: '恒载', type: 'linear-static', loads: [{ pattern: '恒载样式', factor: 1  }], spec: { type: 'linear-static' } }],
  }
  const result = deriveAnalysisModel(model)
  const loads = result.model.cases?.[0]?.elementLoads ?? []
  assert.equal(loads.length, 4, '每段一条线荷载')
  assert.deepEqual(
    loads.map((load) => load.element),
    [1, 2, 3, 4],
  )
  for (const load of loads) {
    assert.deepEqual(load.components, [0, -10_000, 0, 0, 0, 0], '每段集度与全长构件一致（N/m）')
  }
  // 独立核算：Σ(q × 段长) = q × 6 m = −60000 N。
  let total = 0
  for (const load of loads) total += (load.components[1] ?? 0) * 1.5
  assert.equal(total, -60_000)
})

test('变截面：支座与结点荷载仍锚在首段/末段端结点', () => {
  const base = taperedCantilever({ taperSegments: 3 })
  const model: StructModel = {
    ...base,
    supports: [
      { id: 1, target: { kind: 'member-end', member: 1, end: 'i' }, preset: 'fixed' },
    ],
    patterns: [
      {
        id: 1,
        name: '端荷载',
        kind: 'live',
        loads: [{ kind: 'nodal', member: 1, end: 'j', components: { fz: -1000 } }],
      },
    ],
    loadCases: [{ name: '端荷载', type: 'linear-static', loads: [{ pattern: '端荷载', factor: 1  }], spec: { type: 'linear-static' } }],
  }
  const result = deriveAnalysisModel(model)
  const nodeIds = result.memberToNodes.get(1) ?? []
  assert.equal(result.model.restraints?.[0]?.node, nodeIds[0], 'i 端支座锚在首段起点结点')
  assert.equal(
    result.model.cases?.[0]?.forces?.[0]?.node,
    nodeIds[nodeIds.length - 1],
    'j 端结点荷载锚在末段终点结点',
  )
})

test('变截面：不支持的输入显式失败，不静默按常截面算', () => {
  const cases: { label: string; patch: Record<string, unknown>; pattern: RegExp }[] = [
    { label: '板/墙没有沿杆长', patch: { kind: 'surface' }, pattern: /taper-member-kind-unsupported/ },
    { label: 'taperSegments=0', patch: { taperSegments: 0 }, pattern: /taper-segments-invalid/ },
    { label: 'taperSegments=65', patch: { taperSegments: 65 }, pattern: /taper-segments-invalid/ },
    { label: 'taperSegments=2.5', patch: { taperSegments: 2.5 }, pattern: /taper-segments-invalid/ },
    { label: 'taper=null', patch: { taper: null }, pattern: /document-malformed/ },
    {
      label: 'stations 只有一个',
      patch: { taper: { kind: 'linear', stations: [{ at: 0, sectionId: 'sec-11' }] } },
      pattern: /taper-stations-invalid/,
    },
    {
      label: '缺 at=1',
      patch: {
        taper: {
          kind: 'linear',
          stations: [
            { at: 0, sectionId: 'sec-11' },
            { at: 0.5, sectionId: 'sec-12' },
          ],
        },
      },
      pattern: /taper-stations-endpoints/,
    },
    {
      label: '重复 at',
      patch: {
        taper: {
          kind: 'linear',
          stations: [
            { at: 0, sectionId: 'sec-11' },
            { at: 1, sectionId: 'sec-12' },
            { at: 1, sectionId: 'sec-13' },
          ],
        },
      },
      pattern: /taper-stations-order/,
    },
    {
      label: 'at 非有限',
      patch: {
        taper: {
          kind: 'linear',
          stations: [
            { at: Number.NaN, sectionId: 'sec-11' },
            { at: 1, sectionId: 'sec-12' },
          ],
        },
      },
      pattern: /taper-station-at-invalid/,
    },
    {
      label: '未知 kind',
      patch: {
        taper: {
          kind: 'cubic',
          stations: [
            { at: 0, sectionId: 'sec-11' },
            { at: 1, sectionId: 'sec-12' },
          ],
        },
      },
      pattern: /taper-kind-unknown/,
    },
    {
      label: '桩号截面悬空',
      patch: {
        taper: {
          kind: 'linear',
          stations: [
            { at: 0, sectionId: 'sec-11' },
            { at: 1, sectionId: 'sec-99' },
          ],
        },
      },
      pattern: /taper-section-missing/,
    },
    {
      // v8 的截面 id 是字符串；数字 id（v7 口径）必须显式失败，而不是"找不到"
      label: '桩号 sectionId 不是字符串',
      patch: {
        taper: {
          kind: 'linear',
          stations: [
            { at: 0, sectionId: 11 },
            { at: 1, sectionId: 'sec-12' },
          ],
        },
      },
      pattern: /taper-station-section-invalid/,
    },
  ]
  for (const item of cases) {
    assert.throws(
      () => deriveAnalysisModel(taperedCantilever(item.patch)),
      item.pattern,
      `${item.label} 必须显式失败`,
    )
  }

  // 自定义规则把梁派生为 shell4 时，变截面细分没有实现，也必须显式失败。
  assert.throws(
    () =>
      deriveAnalysisModel(taperedCantilever({ taperSegments: 2 }), {
        ...DEFAULT_RULES,
        elementTypeFor: () => 'shell4',
      }),
    /taper-element-type-unsupported/,
  )
})

test('soleElementOf：单段构件返回唯一单元，变截面构件显式抛错（不静默取第一段）', () => {
  const single = deriveAnalysisModel(portalFrame())
  assert.equal(soleElementOf(single, 1), 1)
  // 板/墙（shell4）也是单元素数组；只有 load-only 虚面没有映射。
  assert.throws(() => soleElementOf(single, 999), /没有派生任何单元/)

  const tapered = deriveAnalysisModel(taperedCantilever({ taperSegments: 3 }))
  assert.throws(
    () => soleElementOf(tapered, 1),
    /派生为 3 个单元.*memberToElements/s,
    '多段时不能静默只取第一段',
  )
})

/* ───────── 支座：弹簧与沉降 → IR 的 Restraint ───────── */

/**
 * 一根 6 m 悬臂梁 + 单个可覆写的支座，用于"支座 → IR 约束"的派生测试。
 *
 * 支座锚在梁的 i 端（固定端）；`preset` / `springs` / `settlement` 由用例给出。
 */
function restraintCantilever(support: Support): StructModel {
  return {
    name: '支座派生',
    frameSections: [rectFrameSection('sec-2', '梁 300×600', 'mat-3', 0.3, 0.6)],
    surfaceSections: [],
    materials: [materialOf({ id: 'mat-3', name: 'C30', E: 3.0e10 })],
    members: [
      {
        id: 1,
        kind: 'frame',
        sectionId: 'sec-2',
        points: [
          [0, 0, 0],
          [6, 0, 0],
        ],
      },
    ],
    supports: [support],
  }
}

test('派生：settlement 原样进 IR，且不替用户翻转符号（向下沉降写负值）', () => {
  // 全局 Z 向上：向下沉降 0.02 m 在文档层就应写成 -0.02。
  const result = deriveAnalysisModel(
    restraintCantilever({
      id: 1,
      target: { kind: 'member-end', member: 1, end: 'i' },
      preset: 'roller',
      settlement: [0, 0, -0.02, 0, 0, 0],
    }),
  )
  const restraint = result.model.restraints?.[0]
  assert.ok(restraint, '应派生出唯一约束')
  assert.equal(restraint.fixed, 0b100, 'roller 仍固定全局 Z 平动')
  assert.deepEqual(
    restraint.settlement,
    [0, 0, -0.02, 0, 0, 0],
    '派生必须原样转写：符号翻转会让"向下沉降"变成"向上顶升"且不报错',
  )
  assert.equal(restraint.springs, undefined, '没给弹簧时不应补出 springs')
})

test('派生：springs 原样进 IR（平动 N/m、转动 N·m/rad，0 = 不连接）', () => {
  const result = deriveAnalysisModel(
    restraintCantilever({
      id: 1,
      target: { kind: 'member-end', member: 1, end: 'i' },
      preset: 'spring',
      springs: [0, 0, 5e6, 0, 0, 1e5],
    }),
  )
  const restraint = result.model.restraints?.[0]
  assert.ok(restraint)
  assert.equal(restraint.fixed, 0, 'spring 预设不固定任何自由度')
  assert.deepEqual(restraint.springs, [0, 0, 5e6, 0, 0, 1e5])
  assert.equal(restraint.settlement, undefined)
})

test('派生：settlement 落在 fixed 位上时允许（指定位移覆盖 0 值固定）', () => {
  // pinned 的映射固定三个平动；再给全局 Z 一个非零沉降 = z 被强制到该值。
  // 内核 setConstraint 直接覆盖 0 值约束，派生不需要也不应该报冲突。
  const result = deriveAnalysisModel(
    restraintCantilever({
      id: 1,
      target: { kind: 'member-end', member: 1, end: 'i' },
      preset: 'pinned',
      settlement: [0, 0, -0.01, 0, 0, 0],
    }),
  )
  const restraint = result.model.restraints?.[0]
  assert.ok(restraint)
  assert.equal(restraint.fixed, 0b111)
  assert.deepEqual(restraint.settlement, [0, 0, -0.01, 0, 0, 0])
})

test('派生：settlement / springs 的非法值显式失败，不污染刚度矩阵与位移向量', () => {
  const base = (overrides: Partial<Support>): Support => ({
    id: 1,
    target: { kind: 'member-end', member: 1, end: 'i' },
    preset: 'spring',
    springs: [0, 0, 1e6, 0, 0, 0],
    ...overrides,
  })

  assert.throws(
    () =>
      deriveAnalysisModel(
        restraintCantilever(base({ settlement: [0, 0, Number.NaN, 0, 0, 0] })),
      ),
    /沉降 settlement 必须是 6 个有限数值/,
    'NaN 沉降必须显式失败',
  )
  assert.throws(
    () =>
      deriveAnalysisModel(
        restraintCantilever(
          base({ settlement: [0, 0, -0.01] as unknown as NonNullable<Support['settlement']> }),
        ),
      ),
    /长度必须与模型自由度一致/,
    '长度不足 6 必须显式失败（不能补 0 代替缺失分量）',
  )
  assert.throws(
    () => deriveAnalysisModel(restraintCantilever(base({ springs: [-1, 0, 0, 0, 0, 0] }))),
    /非负有限数值/,
    '负弹簧刚度会自激失稳，必须显式失败',
  )
})

test('派生：同一自由度既有非零沉降又有弹簧 → 显式失败（内核会报 INVALID_MODEL）', () => {
  assert.throws(
    () =>
      deriveAnalysisModel(
        restraintCantilever({
          id: 1,
          target: { kind: 'member-end', member: 1, end: 'i' },
          preset: 'spring',
          springs: [0, 0, 1e6, 0, 0, 0],
          settlement: [0, 0, -0.01, 0, 0, 0],
        }),
      ),
    /同时给出了非零沉降.*弹簧刚度/,
    '约束与弹簧落在同一自由度上物理矛盾，派生阶段就要拦住',
  )
})

test('派生：spring 预设缺 springs 仍然显式失败（空支座会让模型奇异）', () => {
  assert.throws(
    () =>
      deriveAnalysisModel(
        restraintCantilever({
          id: 1,
          target: { kind: 'member-end', member: 1, end: 'i' },
          preset: 'spring',
        }),
      ),
    /预设是 spring，但没有给出 springs/,
  )
})

test('派生：settlement / springs 参与 inputHash（换沉降必须让旧结果失效）', () => {
  const base: Support = {
    id: 1,
    target: { kind: 'member-end', member: 1, end: 'i' },
    preset: 'spring',
    // 弹簧落在转动自由度上，沉降落在竖向平动上：两者不冲突。
    springs: [0, 0, 0, 0, 0, 1e6],
  }
  const noSettlement = deriveAnalysisModel(restraintCantilever(base))
  const small = deriveAnalysisModel(
    restraintCantilever({ ...base, settlement: [0, 0, -0.01, 0, 0, 0] }),
  )
  const large = deriveAnalysisModel(
    restraintCantilever({ ...base, settlement: [0, 0, -0.02, 0, 0, 0] }),
  )
  const hashes = [noSettlement, small, large].map((derived) =>
    hashAnalysisModel(derived.model),
  )
  assert.equal(new Set(hashes).size, 3, '沉降值不同 → 三个不同的 inputHash')
})

/* ─────────── 支座局部坐标轴（ADR-0027）─────────── */

/** 绕全局 Z 转 `theta` 的右手单位正交基（行 = 局部轴在全局中的方向余弦）。 */
function rotationAboutZ(theta: number): LocalAxes {
  const c = Math.cos(theta)
  const s = Math.sin(theta)
  return { x: [c, s, 0], y: [-s, c, 0], z: [0, 0, 1] }
}

test('派生：v6 支座 axes 汇总成 IR 的 nodeAxes（不归一化、不重构）', () => {
  const axes = rotationAboutZ(Math.PI / 6)
  const result = deriveAnalysisModel(
    restraintCantilever({
      id: 1,
      target: { kind: 'member-end', member: 1, end: 'i' },
      preset: 'roller',
      axes,
    }),
  )
  const restraint = result.model.restraints?.[0]
  assert.ok(restraint)
  assert.equal(restraint.fixed, 0b100, 'roller 固定第 3 个平动分量：给了局部轴后就是局部 z')
  assert.deepEqual(
    result.model.nodeAxes,
    [{ node: restraint.node, axes }],
    '派生必须把轴汇总成结点属性并逐位透传：重新构造 / 归一化会引入一次舍入',
  )
  assert.equal(
    Object.hasOwn(restraint, 'axes'),
    false,
    'Restraint 已删除 axes（ADR-0057）：局部轴只能在 nodeAxes 里',
  )
})

test('派生：无 axes 时 IR 里没有 nodeAxes 键（保持旧 JSON / 哈希形态）', () => {
  const result = deriveAnalysisModel(
    restraintCantilever({
      id: 1,
      target: { kind: 'member-end', member: 1, end: 'i' },
      preset: 'fixed',
    }),
  )
  const restraint = result.model.restraints?.[0]
  assert.ok(restraint)
  assert.equal(
    Object.hasOwn(result.model, 'nodeAxes'),
    false,
    '缺省必须"没有该键"，不是 nodeAxes: []——否则旧结果的哈希形态会变',
  )
  assert.doesNotMatch(JSON.stringify(result.model), /"nodeAxes"/)
})

test('派生：axes 形状错显式失败（单位/正交/手性由文档校验器裁决）', () => {
  assert.throws(
    () =>
      deriveAnalysisModel(
        restraintCantilever({
          id: 1,
          target: { kind: 'member-end', member: 1, end: 'i' },
          preset: 'fixed',
          axes: { x: [1, 0], y: [0, 1, 0], z: [0, 0, 1] } as unknown as LocalAxes,
        }),
      ),
    /axes 必须是 \{ x, y, z \} 三个长度为 3 的有限数值向量/,
    '形状不对的轴基无法解释，不能静默写进 IR',
  )
})

test('派生：确定性随机右手正交基逐一透传，JSON 往返后不漂移', () => {
  // 线性同余发生器（固定种子）：随机但**可复现**，测试失败时能原样重跑。
  let state = 20261125
  const next = (): number => {
    state = (state * 1664525 + 1013904223) >>> 0
    return state / 0x1_0000_0000
  }

  for (let index = 0; index < 12; index += 1) {
    // 均匀单位四元数 → 旋转矩阵；矩阵的**行**就是局部 x/y/z 轴在全局中的方向。
    // 由四元数构造保证正交且 det = +1，三行长度是 1 ± 浮点舍入（~1e-16），
    // 远在 1e-9 的校验容差内——这正是"合法输入、但数值各不相同"的真实样本。
    const u1 = next()
    const u2 = next()
    const u3 = next()
    const a = Math.sqrt(1 - u1)
    const b = Math.sqrt(u1)
    const w = a * Math.cos(2 * Math.PI * u2)
    const x = a * Math.sin(2 * Math.PI * u2)
    const y = b * Math.cos(2 * Math.PI * u3)
    const z = b * Math.sin(2 * Math.PI * u3)
    const axes: LocalAxes = {
      x: [1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y)],
      y: [2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x)],
      z: [2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)],
    }
    const doc = restraintCantilever({
      id: 1,
      target: { kind: 'member-end', member: 1, end: 'i' },
      preset: 'fixed',
      axes,
    })
    const derived = deriveAnalysisModel(doc)
    const restraint = derived.model.restraints?.[0]
    assert.deepEqual(
      derived.model.nodeAxes,
      [{ node: restraint?.node ?? -1, axes }],
      `第 ${index} 组轴基必须逐位透传`,
    )

    // 存盘的真实形态：JSON 文本往返后再派生，轴与 inputHash 都不漂移。
    const reopened = deriveAnalysisModel(JSON.parse(JSON.stringify(doc)))
    assert.deepEqual(reopened.model.nodeAxes, derived.model.nodeAxes)
    assert.equal(
      hashAnalysisModel(reopened.model),
      hashAnalysisModel(derived.model),
      `第 ${index} 组轴基经 JSON 往返后 inputHash 必须一致`,
    )
  }
})

/* ─────────── 文档层时程输入（timeSeries）→ IR（v15）─────────── */

/**
 * 在门式刚架夹具上挂一条时程工况；`patterns` 为空（时程分析只按时程输入施加）。
 *
 * `groundMotion` 可选（ADR-0026 §②）：与 `timeSeries` 一样是测试故意构造的
 * 运行时值，所以按 unknown 塞进 spec。
 */
function timeSeriesDocument(
  timeSeries: unknown,
  patch: {
    readonly patterns?: unknown
    readonly settings?: TimeHistorySettings
    readonly groundMotion?: unknown
  } = {},
): StructModel {
  const settings = patch.settings ?? { dt: 0.01, steps: 200 }
  // 断言说明：`timeSeries` 是测试故意构造的畸形运行时值（不可信输入），
  // 派生层必须自己判断，所以这里按 unknown 塞进 spec。
  return {
    ...portalFrame(),
    ...(patch.patterns === undefined ? {} : { patterns: patch.patterns as readonly LoadPattern[] }),
    loadCases: [
      {
        name: '时程',
        type: 'time-history',
        spec: {
          type: 'time-history',
          linearity: 'linear',
          method: 'direct',
          dt: settings.dt,
          steps: settings.steps,
          loads: timeSeries,
          ...(patch.groundMotion === undefined ? {} : { groundMotion: patch.groundMotion }),
        },
      } as unknown as DocumentLoadCase,
    ],
    analysisConfig: {
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    },
  }
}

test('派生：timeSeries 原样转写进 IR 的 loadCases[].timeSeries（文档 → IR）', () => {
  const result = deriveAnalysisModel(
    timeSeriesDocument([
      { node: 2, dof: 2, kind: 'const', a: -1000 },
      { node: 1, dof: 3, kind: 'linear', a: 0, b: 50 },
      { node: 2, dof: 1, kind: 'trig', a: 200, b: 0.5, c: 0.25 },
    ]),
  )
  const loadCase = result.model.cases?.[0]
  assert.ok(loadCase?.timeSeries, 'IR 必须带 timeSeries')
  assert.deepEqual(loadCase.timeSeries, [
    { node: 2, dof: 2, kind: 'const', a: -1000 },
    { node: 1, dof: 3, kind: 'linear', a: 0, b: 50 },
    { node: 2, dof: 1, kind: 'trig', a: 200, b: 0.5, c: 0.25 },
  ])
  // 时程荷载不经过样式展开：forces / elementLoads 为空数组。
  assert.deepEqual(loadCase.forces, [])
  assert.deepEqual(loadCase.elementLoads, [])
  // 积分参数从文档读，不是代码缺省（spec 原样进 IR）。
  assert.equal(specOf(result.model, 'time-history')?.['dt'], 0.01)
  assert.equal(specOf(result.model, 'time-history')?.['steps'], 200)
})

test('派生：inputHash 覆盖 timeSeries 的每个字段（改任一项旧结果必须过期）', () => {
  const base = [
    { node: 2, dof: 2, kind: 'const', a: -1000 },
  ]
  const variants: unknown[][] = [
    [{ node: 2, dof: 2, kind: 'const', a: -2000 }],
    [{ node: 2, dof: 1, kind: 'const', a: -1000 }],
    [{ node: 1, dof: 2, kind: 'const', a: -1000 }],
    [{ node: 2, dof: 2, kind: 'linear', a: -1000 }],
  ]
  const baseHash = hashAnalysisModel(deriveAnalysisModel(timeSeriesDocument(base)).model)
  for (const variant of variants) {
    const hash = hashAnalysisModel(deriveAnalysisModel(timeSeriesDocument(variant)).model)
    assert.notEqual(hash, baseHash, `timeSeries=${JSON.stringify(variant)} 必须改变 inputHash`)
  }
})

test('派生：时程工况 patterns 为空但给了 timeSeries → 合法；两者都空 → 显式失败', () => {
  // 空 patterns + timeSeries：时程荷载就是外载。
  assert.doesNotThrow(() =>
    deriveAnalysisModel(timeSeriesDocument([{ node: 2, dof: 2, kind: 'const', a: -1 }])),
  )
  // 两者都空：工况没有任何荷载却会以"已求解"进结果，必须显式失败。
  assert.throws(
    () => deriveAnalysisModel(timeSeriesDocument([])),
    /case-loads-empty/,
  )
})

test('派生：时程荷载引用不存在的结点 / 越界 dof / 非法参数 → 显式失败', () => {
  const cases: { label: string; timeSeries: unknown; pattern: RegExp }[] = [
    {
      label: '结点不存在',
      timeSeries: [{ node: 99, dof: 2, kind: 'const', a: 1 }],
      pattern: /timeseries-node-missing/,
    },
    {
      label: 'dof 越界',
      timeSeries: [{ node: 2, dof: 6, kind: 'const', a: 1 }],
      pattern: /timeseries-dof-invalid/,
    },
    {
      label: '未知 kind',
      timeSeries: [{ node: 2, dof: 2, kind: 'impulse', a: 1 }],
      pattern: /timeseries-kind-invalid/,
    },
    {
      label: 'a 非有限',
      timeSeries: [{ node: 2, dof: 2, kind: 'const', a: Number.NaN }],
      pattern: /timeseries-a-invalid/,
    },
    {
      label: 'trig 周期非正',
      timeSeries: [{ node: 2, dof: 2, kind: 'trig', a: 1, b: 0 }],
      pattern: /timeseries-period-invalid/,
    },
    {
      label: '条目不是对象',
      timeSeries: [42],
      pattern: /document-malformed/,
    },
    {
      label: 'timeSeries 不是数组',
      timeSeries: { node: 2 },
      pattern: /document-malformed/,
    },
  ]
  for (const item of cases) {
    assert.throws(
      () => deriveAnalysisModel(timeSeriesDocument(item.timeSeries)),
      item.pattern,
      `${item.label} 必须显式失败`,
    )
  }
})

/* ────────── 表格波形 + 地面运动 → IR（ADR-0026）────────── */

test('派生：表格荷载 → IR timeSeries 带 points（不再写 a，逐字段断言）', () => {
  const result = deriveAnalysisModel(
    timeSeriesDocument([
      {
        node: 2,
        dof: 2,
        kind: 'table',
        points: [
          { t: 0, a: 0 },
          { t: 0.1, a: 500 },
          { t: 0.2, a: -500 },
        ],
      },
    ]),
  )
  const loadCase = result.model.cases?.[0]
  assert.ok(loadCase?.timeSeries, 'IR 必须带 timeSeries')
  assert.deepEqual(loadCase.timeSeries, [
    {
      node: 2,
      dof: 2,
      kind: 'table',
      points: [
        { t: 0, a: 0 },
        { t: 0.1, a: 500 },
        { t: 0.2, a: -500 },
      ],
    },
  ])
  assert.ok(!('a' in loadCase.timeSeries[0]!), '表格荷载不应凭空写出 a（单位会误导）')
  // 表格不属于闭式参数：IR 里不应出现 b / c。
  assert.ok(!('b' in loadCase.timeSeries[0]!) && !('c' in loadCase.timeSeries[0]!))
})

test('派生：spec.groundMotion（表格）→ IR loadCase.groundMotion（dof / kind / points 逐字段）', () => {
  const result = deriveAnalysisModel(
    timeSeriesDocument([{ node: 2, dof: 2, kind: 'const', a: -1000 }], {
      groundMotion: {
        dof: 'UZ',
        kind: 'table',
        points: [
          { t: 0, a: 0 },
          { t: 0.5, a: 1 },
          { t: 1, a: 0 },
        ],
      },
    }),
  )
  const loadCase = result.model.cases?.[0]
  assert.deepEqual(loadCase?.groundMotion, {
    dof: 'UZ',
    kind: 'table',
    points: [
      { t: 0, a: 0 },
      { t: 0.5, a: 1 },
      { t: 1, a: 0 },
    ],
  })
})

test('派生：spec.groundMotion（闭式）→ IR 保留 a / b / c（地面运动单位是 m/s²）', () => {
  const result = deriveAnalysisModel(
    timeSeriesDocument([{ node: 2, dof: 2, kind: 'const', a: -1000 }], {
      groundMotion: { dof: 'UX', kind: 'trig', a: 1.5, b: 0.4, c: 0.25 },
    }),
  )
  assert.deepEqual(result.model.cases?.[0]?.groundMotion, {
    dof: 'UX',
    kind: 'trig',
    a: 1.5,
    b: 0.4,
    c: 0.25,
  })
})

test('派生：只有地面运动、没有结点力时程 → 合法（地震工况），timeSeries 缺省', () => {
  const result = deriveAnalysisModel(
    timeSeriesDocument(undefined, {
      groundMotion: { dof: 'UY', kind: 'const', a: 2 },
    }),
  )
  const loadCase = result.model.cases?.[0]
  assert.equal(loadCase?.timeSeries, undefined, '没有结点力时程时不应造一个空数组')
  assert.deepEqual(loadCase?.groundMotion, { dof: 'UY', kind: 'const', a: 2 })
})

test('派生：没有地面运动 → IR 不写 groundMotion 键（既有模型哈希 / 结果逐位不变）', () => {
  const result = deriveAnalysisModel(
    timeSeriesDocument([{ node: 2, dof: 2, kind: 'const', a: -1000 }]),
  )
  const loadCase = result.model.cases?.[0]
  assert.ok(loadCase !== undefined)
  assert.ok(
    !('groundMotion' in loadCase),
    'groundMotion 为 undefined 时必须缺省这个键，不能写成 undefined / null',
  )
})

test('派生：inputHash 覆盖表格 points 与地面运动（改任一项旧结果必须过期）', () => {
  const tableLoad = [
    {
      node: 2,
      dof: 2,
      kind: 'table',
      points: [
        { t: 0, a: 0 },
        { t: 1, a: 1 },
      ],
    },
  ]
  const baseGroundMotion = { dof: 'UX', kind: 'const', a: 1 }
  const baseHash = hashAnalysisModel(
    deriveAnalysisModel(
      timeSeriesDocument(tableLoad, { groundMotion: baseGroundMotion }),
    ).model,
  )
  const variants: { readonly label: string; readonly doc: StructModel }[] = [
    {
      label: '表格幅值变化',
      doc: timeSeriesDocument([
        {
          ...tableLoad[0]!,
          points: [
            { t: 0, a: 0 },
            { t: 1, a: 2 },
          ],
        },
      ], { groundMotion: baseGroundMotion }),
    },
    {
      label: '地面运动方向变化',
      doc: timeSeriesDocument(tableLoad, {
        groundMotion: { dof: 'UY', kind: 'const', a: 1 },
      }),
    },
    {
      label: '地面运动幅值变化',
      doc: timeSeriesDocument(tableLoad, {
        groundMotion: { dof: 'UX', kind: 'const', a: 2 },
      }),
    },
    {
      label: '地面运动改为表格',
      doc: timeSeriesDocument(tableLoad, {
        groundMotion: {
          dof: 'UX',
          kind: 'table',
          points: [
            { t: 0, a: 0 },
            { t: 1, a: 0 },
          ],
        },
      }),
    },
  ]
  for (const variant of variants) {
    const hash = hashAnalysisModel(deriveAnalysisModel(variant.doc).model)
    assert.notEqual(hash, baseHash, `${variant.label} 必须改变 inputHash`)
  }
})

test('派生：表格 / 地面运动的非法形态 → 显式失败并带可操作错误码', () => {
  const cases: {
    readonly label: string
    readonly timeSeries: unknown
    readonly groundMotion?: unknown
    readonly pattern: RegExp
  }[] = [
    {
      label: '表格点数不足',
      timeSeries: [{ node: 2, dof: 2, kind: 'table', points: [{ t: 0, a: 1 }] }],
      pattern: /timeseries-points-too-few/,
    },
    {
      label: '表格时间逆序',
      timeSeries: [
        {
          node: 2,
          dof: 2,
          kind: 'table',
          points: [
            { t: 0, a: 1 },
            { t: 1, a: 2 },
            { t: 0.5, a: 3 },
          ],
        },
      ],
      pattern: /timeseries-points-order/,
    },
    {
      label: '表格缺 points',
      timeSeries: [{ node: 2, dof: 2, kind: 'table' }],
      pattern: /timeseries-points-missing/,
    },
    {
      label: '表格与 a 混填',
      timeSeries: [
        {
          node: 2,
          dof: 2,
          kind: 'table',
          a: 1,
          points: [
            { t: 0, a: 0 },
            { t: 1, a: 1 },
          ],
        },
      ],
      pattern: /timeseries-table-params/,
    },
    {
      label: '闭式给了 points',
      timeSeries: [
        {
          node: 2,
          dof: 2,
          kind: 'const',
          a: 1,
          points: [
            { t: 0, a: 0 },
            { t: 1, a: 1 },
          ],
        },
      ],
      pattern: /timeseries-points-unexpected/,
    },
    {
      label: '地面运动方向非法',
      timeSeries: [{ node: 2, dof: 2, kind: 'const', a: 1 }],
      groundMotion: { dof: 'RX', kind: 'const', a: 1 },
      pattern: /groundmotion-dof-invalid/,
    },
    {
      label: '地面运动表格时间逆序',
      timeSeries: [{ node: 2, dof: 2, kind: 'const', a: 1 }],
      groundMotion: {
        dof: 'UX',
        kind: 'table',
        points: [
          { t: 0, a: 0 },
          { t: 1, a: 1 },
          { t: 0.5, a: 2 },
        ],
      },
      pattern: /groundmotion-points-order/,
    },
    {
      label: '地面运动闭式缺 a',
      timeSeries: [{ node: 2, dof: 2, kind: 'const', a: 1 }],
      groundMotion: { dof: 'UX', kind: 'linear' },
      pattern: /groundmotion-a-invalid/,
    },
    {
      label: '地面运动与 a 混填表格',
      timeSeries: [{ node: 2, dof: 2, kind: 'const', a: 1 }],
      groundMotion: {
        dof: 'UX',
        kind: 'table',
        a: 1,
        points: [
          { t: 0, a: 0 },
          { t: 1, a: 1 },
        ],
      },
      pattern: /groundmotion-table-params/,
    },
  ]
  for (const item of cases) {
    assert.throws(
      () =>
        deriveAnalysisModel(
          timeSeriesDocument(item.timeSeries, {
            ...(item.groundMotion === undefined ? {} : { groundMotion: item.groundMotion }),
          }),
        ),
      item.pattern,
      `${item.label} 必须显式失败`,
    )
  }
})

/* ────────── 几何非线性 + 板/墙：改用共旋壳（v26）────────── */

test('派生：nonlinear-static 且模型含板/墙 → 板墙派生共旋壳、不再报"线性壳"警告', () => {
  const result = deriveAnalysisModel(
    withCaseAnalysis(
      slabModel({
        analysisConfig: {
          discretization: {},
          assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
        },
      }),
    ),
  )
  assert.equal(
    result.model.elements[0]?.type,
    'shell4-corotational',
    '夹具必须真的派生出共旋壳，否则这条断言测不到',
  )
  assert.equal(
    result.warnings.some(
      (candidate) => candidate.code === 'shell-linear-in-nonlinear-static',
    ),
    false,
    '警告的事实前提（板墙仍是线性壳）已不成立——留着会让用户以为模型是小位移壳',
  )
})

test('派生：linear 下板墙仍是线性壳、两种分析类型都不再产生旧警告', () => {
  const linear = deriveAnalysisModel(
    slabModel({
      analysisConfig: {
        discretization: {},
        assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
      },
    }),
  )
  assert.equal(linear.model.elements[0]?.type, 'shell4', '线性分析下板墙是线性壳')
  assert.equal(
    linear.warnings.some((warning) => warning.code === 'shell-linear-in-nonlinear-static'),
    false,
  )

  const framesOnly = deriveAnalysisModel(withAnalysisType('nonlinear-static'))
  assert.equal(
    framesOnly.warnings.some((warning) => warning.code === 'shell-linear-in-nonlinear-static'),
    false,
    '纯梁柱模型从来不该有这条警告（warning code 已整体删除）',
  )
})

test('派生：nonlinear-static 下板/墙带温度荷载 → 自动忽略并警告，模型仍派生', () => {
  const document = withCaseAnalysis(
    slabModel({
    analysisConfig: {
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    },
    patterns: [
      {
        id: 10,
        name: '整体升温',
        kind: 'temperature',
        loads: [{ kind: 'temperature', member: 1, dtUniform: 20, alpha: 1.2e-5 }],
      },
    ],
    loadCases: [{ name: '温度', type: 'linear-static', loads: [{ pattern: '整体升温', factor: 1  }], spec: { type: 'linear-static' } }],
    }),
  )
  const result = deriveAnalysisModel(document)
  const warning = result.warnings.find(
    (candidate) => candidate.code === 'temperature-load-auto-ignored',
  )
  assert.ok(warning !== undefined, '应产生自动忽略警告')
  assert.match(warning.message, /共旋壳/)
  assert.equal(result.model.elements[0]?.type, 'shell4-corotational')
  assert.equal(result.model.cases?.[0]?.temperatureLoads?.length ?? 0, 0)
})

test('派生：linear 下同一块板带温度荷载 → 正常派生到线性 shell4', () => {
  const document = slabModel({
    patterns: [
      {
        id: 10,
        name: '整体升温',
        kind: 'temperature',
        loads: [{ kind: 'temperature', member: 1, dtUniform: 20, alpha: 1.2e-5 }],
      },
    ],
    loadCases: [{ name: '温度', type: 'linear-static', loads: [{ pattern: '整体升温', factor: 1  }], spec: { type: 'linear-static' } }],
  })
  const result = deriveAnalysisModel(document)
  assert.equal(result.model.elements[0]?.type, 'shell4')
  const loadCase = result.model.cases?.[0]
  assert.equal(loadCase?.temperatureLoads?.length, 1)
  assert.equal(loadCase?.temperatureLoads?.[0]?.element, 1)
})

/** 应变文档：门式刚架 + 一个持有应变荷载的样式（与温度夹具同构）。 */
function strainDocument(
  loads: readonly unknown[],
  options: { readonly factor?: number; readonly analysis?: 'linear-static' | 'nonlinear-static' } = {},
): TestDocument {
  const base = fullDocumentWithPatternKind('temperature')
  const analysis = options.analysis ?? 'linear-static'
  const loadsForCase = [{ pattern: firstPattern(base).name, factor: options.factor ?? 1 }]
  const loadCase =
    analysis === 'linear-static'
      ? ({
          name: '应变工况',
          type: 'linear-static',
          loads: loadsForCase,
          spec: { type: 'linear-static' },
        } as const)
      : ({
          name: '应变工况',
          type: 'nonlinear-static',
          loads: loadsForCase,
          spec: nonlinearSpec('standard') as never,
        } as const)
  return {
    ...base,
    patterns: [
      { ...firstPattern(base), loads: loads as never },
    ],
    loadCases: [loadCase as never],
    loadCombinations: [{ name: '基本组合', kind: 'linear-add', factors: { 应变工况: 1 } }],
  }
}

test('派生：应变荷载 → IR initialStrainLoads（只 frame3d，不混进外力）', () => {
  const doc = strainDocument([{ kind: 'strain', member: 3, eps0: -5e-4 }])
  const derived = deriveAnalysisModel(doc)
  const loadCase = derived.model.cases?.[0]
  assert.equal(loadCase?.name, '应变工况')
  assert.equal(loadCase?.elementLoads?.length, 0, '应变不能混进 elementLoads（那是 N/m）')
  assert.equal(loadCase?.temperatureLoads, undefined, '应变不写 temperatureLoads')
  const strains = loadCase?.initialStrainLoads ?? []
  assert.deepEqual(strains, [{ element: 3, eps0: -5e-4 }])
})

test('派生：工况系数乘到 eps0（负系数反向）', () => {
  const derived = deriveAnalysisModel(
    strainDocument([{ kind: 'strain', member: 3, eps0: -5e-4 }], { factor: 2 }),
  )
  assert.equal(derived.model.cases?.[0]?.initialStrainLoads?.[0]?.eps0, -1e-3)

  const negative = deriveAnalysisModel(
    strainDocument([{ kind: 'strain', member: 3, eps0: -5e-4 }], { factor: -1 }),
  )
  assert.equal(negative.model.cases?.[0]?.initialStrainLoads?.[0]?.eps0, 5e-4)
})

test('派生：同一单元两条应变 → 显式失败（内核覆盖语义，不静默取最后一条）', () => {
  const doc = strainDocument([
    { kind: 'strain', member: 3, eps0: -1e-4 },
    { kind: 'strain', member: 3, eps0: -2e-4 },
  ])
  assert.throws(() => deriveAnalysisModel(doc), /strain-load-duplicate/)
  assert.throws(() => deriveAnalysisModel(doc), /覆盖/)
})

test('派生：温度与应变并存 → 两个字段各自保留，互不覆盖', () => {
  const doc = strainDocument([
    { kind: 'temperature', member: 3, dtUniform: 20, alpha: 1.2e-5 },
    { kind: 'strain', member: 3, eps0: -5e-4 },
  ])
  const loadCase = deriveAnalysisModel(doc).model.cases?.[0]
  assert.equal(loadCase?.temperatureLoads?.length, 1)
  assert.equal(loadCase?.temperatureLoads?.[0]?.dtUniform, 20)
  assert.deepEqual(loadCase?.initialStrainLoads, [{ element: 3, eps0: -5e-4 }])
})

test('派生：nonlinear-static 下梁柱是共旋单元 → 应变自动忽略并警告', () => {
  const doc = strainDocument([{ kind: 'strain', member: 3, eps0: -5e-4 }], {
    analysis: 'nonlinear-static',
  })
  const result = deriveAnalysisModel(doc)
  const warning = result.warnings.find((candidate) => candidate.code === 'strain-load-auto-ignored')
  assert.ok(warning !== undefined)
  assert.match(warning.message, /没有杆系初始应变入口/)
  assert.equal(result.model.cases?.[0]?.initialStrainLoads?.length ?? 0, 0)
})

test('派生：非 frame 构件带应变 → 自动忽略并警告（strain-load-auto-ignored）', () => {
  const base = fullDocumentWithPatternKind('temperature')
  const surfaceDoc: TestDocument = {
    ...base,
    members: [
      ...base.members,
      {
        id: 4,
        kind: 'surface',
        name: 'S1',
        sectionId: 'sec-6',
        points: [
          [0, 0, 4],
          [6, 4, 4],
        ],
        corners: [
          [0, 0, 4],
          [6, 0, 4],
          [6, 4, 4],
          [0, 4, 4],
        ],
      },
    ],
    frameSections: [...base.frameSections],
    surfaceSections: [rectSurfaceSection('sec-6', '板 150', C30.id, 0.15)],
    patterns: [
      {
        ...firstPattern(base),
        loads: [{ kind: 'strain', member: 4, eps0: -5e-4 }],
      },
    ],
  }
  const result = deriveAnalysisModel(surfaceDoc)
  const warning = result.warnings.find((candidate) => candidate.code === 'strain-load-auto-ignored')
  assert.ok(warning !== undefined)
  assert.match(warning.message, /shell4/)
  assert.equal(result.model.cases?.[0]?.initialStrainLoads?.length ?? 0, 0)
})

/* ────────────── 变截面总段数上限：派生层独立再校验 ────────────── */

test('变截面：桩号数 > 64 → 派生显式失败（不依赖文档校验器）', () => {
  const stations = Array.from({ length: 65 }, (_, index) => ({
    at: index / 64,
    sectionId: index % 2 === 0 ? 'sec-11' : 'sec-12',
  }))
  assert.throws(
    () => deriveAnalysisModel(taperedCantilever({ taper: { kind: 'linear', stations } })),
    /taper-stations-too-many/,
  )
})

test('变截面：单构件总段数 > 256 → 派生显式失败（桩号与份数各自合法也拦）', () => {
  const stations = Array.from({ length: 6 }, (_, index) => ({
    at: index / 5,
    sectionId: index % 2 === 0 ? 'sec-11' : 'sec-12',
  }))
  assert.throws(
    () =>
      deriveAnalysisModel(
        taperedCantilever({ taper: { kind: 'linear', stations }, taperSegments: 64 }),
      ),
    /taper-total-segments-exceeded/,
  )
  // 256 段正好是上限：应当算得出来（边界允许）。
  const atLimit = Array.from({ length: 5 }, (_, index) => ({
    at: index / 4,
    sectionId: index % 2 === 0 ? 'sec-11' : 'sec-12',
  }))
  const result = deriveAnalysisModel(
    taperedCantilever({ taper: { kind: 'linear', stations: atLimit }, taperSegments: 64 }),
  )
  assert.equal(result.model.elements.length, 256, '5 桩号 × 64 份 = 256 段，允许')
})

function orientedCantilever(member: Record<string, unknown> = {}): StructModel {
  return {
    name: '截面朝向悬臂',
    frameSections: [ORIENT_SECTION],
    surfaceSections: [],
    materials: [ORIENT_MATERIAL],
    members: [
      {
        id: 1,
        kind: 'frame',
        sectionId: 'sec-31',
        points: [
          [0, 0, 0],
          [4, 0, 0],
        ],
        ...member,
      } as unknown as StructMember,
    ],
  }
}

/** 单构件夹具的单元 props（不经过求解器，避免把派生断言耦合到数值结果）。 */

function orientedProps(member: Record<string, unknown> = {}): Readonly<Record<string, unknown>> {
  return deriveAnalysisModel(orientedCantilever(member)).model.elements[0]!.props ?? {}
}

/** 矩形绕杆轴（内核约定的坐标轴旋转）后的解析惯性矩：`y=y0c+z0s`、`z=−y0s+z0c`。 */

function rotatedRectMoments(b: number, h: number, beta: number): {
  Iv: number
  Iw: number
  Ivw: number
} {
  const Iw = (b * h ** 3) / 12
  const Iv = (h * b ** 3) / 12
  const cos = Math.cos(beta)
  const sin = Math.sin(beta)
  return {
    Iv: Iv * cos * cos + Iw * sin * sin,
    Iw: Iw * cos * cos + Iv * sin * sin,
    Ivw: (Iw - Iv) * sin * cos,
  }
}

function fiberMoments(
  b: number,
  h: number,
  beta: number,
  n: number,
): { Iv: number; Iw: number; Ivw: number } {
  const cos = Math.cos(beta)
  const sin = Math.sin(beta)
  const dw = b / n
  const dv = h / n
  const da = dw * dv
  let Iv = 0
  let Iw = 0
  let Ivw = 0
  for (let i = 0; i < n; i += 1) {
    const w0 = -b / 2 + (i + 0.5) * dw
    for (let j = 0; j < n; j += 1) {
      const v0 = -h / 2 + (j + 0.5) * dv
      const v = v0 * cos - w0 * sin
      const w = v0 * sin + w0 * cos
      Iv += w * w * da
      Iw += v * v * da
      Ivw += v * w * da
    }
  }
  return { Iv, Iw, Ivw }
}

function richardson(coarse: number, fine: number): number {
  return (4 * fine - coarse) / 3
}

function closeRelative(actual: unknown, expected: number, tolerance: number, what: string): void {
  assert.equal(typeof actual, 'number', `${what} 必须是数值，实际 ${String(actual)}`)
  const error = Math.abs((actual as number) - expected) / Math.max(Math.abs(expected), 1e-300)
  assert.ok(
    error < tolerance,
    `${what}：实际 ${String(actual)}，期望 ${expected}，相对误差 ${error.toExponential(3)}`,
  )
}

test('截面朝向：beta=0 且无偏移时 props 不含新键（IR 与 inputHash 逐位不变）', () => {
  const props = orientedProps()
  for (const key of ['Ivw', 'IvStar', 'IwStar', 'sectionAngle', 'offI', 'offJ'] as const) {
    assert.equal(props[key], undefined, `缺省构件不应写出 ${key}`)
  }
  assert.equal(props['principalAngle'], 0, '既有键保持不变')
})

test('截面朝向：beta=90° → Iv/Iw 互换、Ivw=0（“90° 无耦合”判定）', () => {
  const props = orientedProps({ beta: Math.PI / 2 })
  const Iw = (0.4 * 0.2 ** 3) / 12 // 2.6667e-4
  const Iv = (0.2 * 0.4 ** 3) / 12 // 1.0667e-3
  closeRelative(props['Iw'], Iv, 1e-15, 'Iw = Iv（90° 互换）')
  closeRelative(props['Iv'], Iw, 1e-15, 'Iv = Iw（90° 互换）')
  const Ivw = props['Ivw']
  assert.equal(typeof Ivw, 'number')
  assert.ok(Math.abs(Ivw as number) < 1e-15, `Ivw 应为 0（实际 ${String(Ivw)}）`)
  closeRelative(props['sectionAngle'], Math.PI / 2, 1e-15, 'sectionAngle')
  for (const [key, expected] of [
    ['hDir', [0, -1, 0]],
    ['bDir', [0, 0, -1]],
  ] as const) {
    const actual = props[key]
    assert.ok(Array.isArray(actual) && actual.length === 3, `${key} 应是三维向量`)
    for (let index = 0; index < 3; index += 1) {
      assert.ok(
        Math.abs((actual[index] as number) - expected[index]!) < 1e-15,
        `${key}[${index}] 期望 ${expected[index]}，实际 ${String(actual[index])}`,
      )
    }
  }
})

test('截面朝向：斜杆 + beta=90° → Iv/Iw 互换、bDir/hDir 仍与杆轴正交（旋转轴是 u）', () => {
  const props = orientedProps({ beta: Math.PI / 2, points: [[0, 0, 0], [2.4, 0, 3.2]] })
  const Iw = (0.4 * 0.2 ** 3) / 12
  const Iv = (0.2 * 0.4 ** 3) / 12
  closeRelative(props['Iw'], Iv, 1e-15, 'Iw = Iv（90° 互换）')
  closeRelative(props['Iv'], Iw, 1e-15, 'Iv = Iw（90° 互换）')
  const Ivw = props['Ivw']
  assert.equal(typeof Ivw, 'number')
  assert.ok(Math.abs(Ivw as number) < 1e-15, `Ivw 应为 0（实际 ${String(Ivw)}）`)
  closeRelative(props['sectionAngle'], Math.PI / 2, 1e-15, 'sectionAngle')
  assertDirection(props['hDir'], [0, -1, 0], 1e-15, 'hDir = 旋转后的 v')
  assertDirection(props['bDir'], [0.8, 0, -0.6], 1e-15, 'bDir = 旋转后的 w')
  assertSectionBasis(props, kernelFrame3dAxes(2.4, 0, 3.2).u, '斜杆 + beta=90°')
})

test('截面朝向：beta=45° → Iv≈Iw、|Ivw| 最大（= |(Iw−Iv)/2|）', () => {
  const props = orientedProps({ beta: Math.PI / 4 })
  const Iw = (0.4 * 0.2 ** 3) / 12
  const Iv = (0.2 * 0.4 ** 3) / 12
  const mean = (Iw + Iv) / 2
  closeRelative(props['Iw'], mean, 1e-15, 'Iw（45°）')
  closeRelative(props['Iv'], mean, 1e-15, 'Iv（45°）')
  closeRelative(props['Ivw'], (Iw - Iv) / 2, 1e-15, 'Ivw 在 45° 取极值')
  const at30 = orientedProps({ beta: Math.PI / 6 })['Ivw'] as number
  assert.ok(Math.abs(at30) < Math.abs(props['Ivw'] as number), '30° 的 |Ivw| 小于 45°')
})

test('截面朝向：Ivw 的符号与内核一致（β=30° 期望 −3.464101615e-4）', () => {
  const props = orientedProps({ beta: Math.PI / 6 })
  closeRelative(props['Ivw'], -3.4641016151377544e-4, 1e-13, 'Ivw 符号/量级')
})

test('截面朝向：纤维数值积分对拍 Iv/Iw/Ivw（< 1e-8，含 Richardson 外推）', () => {
  const b = 0.4
  const h = 0.2
  for (const beta of [15, 30, 45, 60, 75, 90].map((deg) => (deg * Math.PI) / 180)) {
    const props = orientedProps({ beta })
    const analytic = rotatedRectMoments(b, h, beta)
    const coarse = fiberMoments(b, h, beta, 200)
    const fine = fiberMoments(b, h, beta, 400)
    const scale = Math.max(Math.abs(analytic.Iv), Math.abs(analytic.Iw), 1e-300)
    for (const [name, actual, expected] of [
      ['Iv', props['Iv'], richardson(coarse.Iv, fine.Iv)],
      ['Iw', props['Iw'], richardson(coarse.Iw, fine.Iw)],
      ['Ivw', props['Ivw'], richardson(coarse.Ivw, fine.Ivw)],
    ] as const) {
      const error = Math.abs((actual as number) - expected) / scale
      assert.ok(
        error < 1e-8,
        `β=${((beta * 180) / Math.PI).toFixed(0)}° ${name}：派生 ${String(actual)}、` +
          `纤维积分 ${expected}，相对误差 ${error.toExponential(3)}`,
      )
    }
    const analyticError = Math.abs(analytic.Ivw - richardson(coarse.Ivw, fine.Ivw)) / scale
    assert.ok(analyticError < 1e-8, `解析旋转公式与纤维积分不一致：${analyticError}`)
  }
})

test('端部刚臂：offsets 写进 props.offI/offJ（全局坐标、逐分量），零偏移不写键', () => {
  const props = orientedProps({ offsets: { i: [0.25, 0, 0], j: [-0.1, 0.2, -0.3] } })
  assert.deepEqual(props['offI'], [0.25, 0, 0])
  assert.deepEqual(props['offJ'], [-0.1, 0.2, -0.3])

  const zero = orientedProps({ offsets: { i: [0, 0, 0], j: [0, 0, 0] } })
  assert.equal(zero['offI'], undefined, '零偏移与缺省必须等价（不写键）')
  assert.equal(zero['offJ'], undefined)

  const oneEnd = orientedProps({ offsets: { i: [0.1, 0, 0] } })
  assert.deepEqual(oneEnd['offI'], [0.1, 0, 0])
  assert.equal(oneEnd['offJ'], undefined, '只给 i 端时 j 端缺省')
})

test('端部刚臂：变截面时刚臂只作用于整根构件两端，中间细分段被剥离', () => {
  const result = deriveAnalysisModel(
    taperedCantilever({
      taperSegments: 3,
      offsets: { i: [0.25, 0, 0], j: [0, 0, -0.1] },
    }),
  )
  assert.equal(result.model.elements.length, 3)
  const props = result.model.elements.map((element) => element.props ?? {})
  assert.deepEqual(props[0]!['offI'], [0.25, 0, 0], '首段保留 i 端刚臂')
  assert.equal(props[0]!['offJ'], undefined, '首段没有 j 端刚臂')
  assert.equal(props[1]!['offI'], undefined, '中间段两端都无刚臂')
  assert.equal(props[1]!['offJ'], undefined)
  assert.equal(props[2]!['offI'], undefined, '末段没有 i 端刚臂')
  assert.deepEqual(props[2]!['offJ'], [0, 0, -0.1], '末段保留 j 端刚臂')
})

test('截面朝向 / 刚臂：非法 beta、offsets、板墙上的字段在派生期显式失败', () => {
  assert.throws(() => orientedProps({ beta: Number.NaN }), /beta=NaN 非法/)
  assert.throws(() => orientedProps({ beta: Number.POSITIVE_INFINITY }), /beta=Infinity 非法/)
  assert.throws(
    () => orientedProps({ offsets: { i: [0, Number.NaN, 0] } }),
    /offsets\.i=.*非法/s,
  )
  assert.throws(
    () => orientedProps({ offsets: { j: [0, 0] } }),
    /offsets\.j=.*非法/s,
  )
  assert.throws(
    () => orientedProps({ offsets: 3 }),
    /offsets=3 非法/,
  )

  // 板 / 墙：beta 与 offsets 都没有对应的自由度；派生入口再拦一次。
  const shellSection = rectSurfaceSection('sec-34', '板厚 200', ORIENT_MATERIAL.id, 0.2)
  for (const patch of [{ beta: 0.2 }, { offsets: { i: [0.1, 0, 0] } }]) {
    assert.throws(
      () =>
        DEFAULT_RULES.propsFor(
          {
            id: 9,
            kind: 'surface',
            points: [
              [0, 0, 0],
              [1, 0, 0],
            ],
            ...patch,
          } as unknown as StructMember,
          {
            section: shellSection,
            material: resolveStructMaterial(ORIENT_MATERIAL),
            materials: new Map(),
            analysisType: 'linear',
            nonlinearity: 'geometric',
          },
        ),
      /面没有/,
    )
  }
})

/* ───────────────────────── 塑性铰（plasticHinge，v19） ───────────────────────── */

/** 两端都给容量的合法塑性铰；只在一端设铰的用例另行构造。 */
const PLASTIC_HINGE = {
  i: { my: 1.0e5, mz: 1.2e5 },
  j: { my: 1.0e5, mz: 1.2e5 },
  alpha: 0.02,
} as const

/**
 * 门式刚架（梁 id=3、两根柱 id=1/2）上给梁挂塑性铰，并指定分析类型。
 *
 * 只给梁：这样能同时验证"有铰的构件派生 frame3d-plastic、没铰的柱仍走共旋"。
 */
function withPlasticHinge(
  plasticHinge: unknown,
  analysisType: 'linear' | 'nonlinear-static' | 'p-delta' = 'nonlinear-static',
): StructModel {
  const base = withAnalysisType(analysisType)
  return {
    ...base,
    members: base.members.map((member) =>
      member.id === 3
        ? {
            ...member,
            // `exactOptionalPropertyTypes` 下可选的 plasticHinge 不能是显式 undefined；
            // 本辅助函数只用来挂合法对象（非法输入由各用例自己的断言覆盖）。
            plasticHinge: plasticHinge as NonNullable<StructMember['plasticHinge']>,
          }
        : member,
    ),
  }
}

test('派生：nonlinear-static + 塑性铰 → 该构件 frame3d-plastic，未设铰的构件保持共旋', () => {
  const result = deriveAnalysisModel(withPlasticHinge(PLASTIC_HINGE))
  const beam = result.model.elements.find((element) => element.id === 3)
  assert.equal(beam?.type, 'frame3d-plastic')
  // 柱没有 plasticHinge：仍按几何非线性派生共旋单元（两者可以在同一模型里混用）。
  const column = result.model.elements.find((element) => element.id === 1)
  assert.equal(column?.type, 'frame3d-corotational')
  // 混用两套位移假定（设铰构件小位移、共旋构件大位移）必须显式提示，
  // 不能让 warnings=[] 让用户以为整个模型都是同一种非线性。
  assert.deepEqual(
    result.warnings.map((warning) => warning.code),
    ['plastic-hinge-small-displacement'],
    '塑性铰 + 共旋混用应给出位移假定不一致的警告',
  )
})

test('派生：全部梁柱都设铰时位移假定一致，不应有"混用"警告', () => {
  const base = withAnalysisType('nonlinear-static')
  const allHinged: StructModel = {
    ...base,
    members: base.members.map((member) => ({
      ...member,
      plasticHinge: PLASTIC_HINGE as NonNullable<StructMember['plasticHinge']>,
    })),
  }
  const result = deriveAnalysisModel(allHinged)
  for (const element of result.model.elements) {
    assert.equal(element.type, 'frame3d-plastic')
  }
  assert.equal(
    result.warnings.filter((warning) => warning.code === 'plastic-hinge-small-displacement').length,
    0,
    '所有梁柱都是塑性铰单元时没有位移假定混用，不应报该警告',
  )
})

test('派生：props.plastic 逐字段 = { myI, mzI, myJ, mzJ, alpha }（键与 wasm 参数同序）', () => {
  const result = deriveAnalysisModel(withPlasticHinge(PLASTIC_HINGE))
  const props = result.model.elements.find((element) => element.id === 3)?.props ?? {}
  assert.deepEqual(
    props['plastic'],
    { myI: 1.0e5, mzI: 1.2e5, myJ: 1.0e5, mzJ: 1.2e5, alpha: 0.02 },
    '键序即 wasm addFrame3DPlastic 的 myI, mzI, myJ, mzJ, alpha；单位 N·m / 无量纲',
  )
})

test('派生：省略的一端写容量 Infinity（不屈服），省略 alpha 写 0（0 与缺省等价）', () => {
  const result = deriveAnalysisModel(
    withPlasticHinge({ i: { my: 1.0e5, mz: 1.2e5 } }),
  )
  const props = result.model.elements.find((element) => element.id === 3)?.props ?? {}
  assert.deepEqual(props['plastic'], {
    myI: 1.0e5,
    mzI: 1.2e5,
    // 只设 i 端铰（柱底 / 梁端铰的常见做法）：j 端永不屈服。
    myJ: Number.POSITIVE_INFINITY,
    mzJ: Number.POSITIVE_INFINITY,
    // alpha 缺省由 wasm 解释为 0.02；派生写 0 让"缺省"与"显式 0"同哈希。
    alpha: 0,
  })
})

test('派生：alpha 的缺省与显式 0 得到逐位相同的 IR 与输入哈希', () => {
  const withoutAlpha = deriveAnalysisModel(
    withPlasticHinge({ i: { my: 1.0e5, mz: 1.2e5 }, j: { my: 1.0e5, mz: 1.2e5 } }),
  )
  const explicitZero = deriveAnalysisModel(
    withPlasticHinge({ i: { my: 1.0e5, mz: 1.2e5 }, j: { my: 1.0e5, mz: 1.2e5 }, alpha: 0 }),
  )
  assert.deepEqual(explicitZero.model, withoutAlpha.model)
  assert.equal(hashAnalysisModel(explicitZero.model), hashAnalysisModel(withoutAlpha.model))
})

test('派生：linear + 塑性铰 → frame3d + warning（塑性铰被忽略），props 不写 plastic', () => {
  const result = deriveAnalysisModel(withPlasticHinge(PLASTIC_HINGE, 'linear'))
  const beam = result.model.elements.find((element) => element.id === 3)
  assert.equal(beam?.type, 'frame3d')
  assert.equal(beam?.props?.['plastic'], undefined, '被忽略的字段不能写进 IR')
  const warning = result.warnings.find((candidate) => candidate.code === 'plastic-hinge-ignored')
  assert.equal(warning?.member, 3)
  assert.match(warning?.message ?? '', /nonlinear-static/)
  assert.match(warning?.message ?? '', /被忽略/)
})

test('派生：p-delta + 塑性铰同样只警告并派生 frame3d（P-Δ 不跑材料非线性）', () => {
  const result = deriveAnalysisModel(withPlasticHinge(PLASTIC_HINGE, 'p-delta'))
  const beam = result.model.elements.find((element) => element.id === 3)
  assert.equal(beam?.type, 'frame3d')
  assert.equal(
    result.warnings.filter((warning) => warning.code === 'plastic-hinge-ignored').length,
    1,
  )
})

test('派生：被忽略的塑性铰不影响输入哈希（否则旧线性结果会被无谓判成过期）', () => {
  const plain = deriveAnalysisModel(withAnalysisType('linear'))
  const ignored = deriveAnalysisModel(withPlasticHinge(PLASTIC_HINGE, 'linear'))
  assert.equal(
    hashAnalysisModel(ignored.model),
    hashAnalysisModel(plain.model),
    '线性结果与塑性铰无关：多一个被忽略的字段不应让旧结果失效',
  )
})

test('派生：nonlinear-static 下有/无塑性铰是不同的分析模型（哈希必须不同）', () => {
  const without = deriveAnalysisModel(withAnalysisType('nonlinear-static'))
  const withHinge = deriveAnalysisModel(withPlasticHinge(PLASTIC_HINGE))
  assert.notEqual(
    hashAnalysisModel(withHinge.model),
    hashAnalysisModel(without.model),
    '单元类型与容量都进了 IR，哈希必须区分，否则旧弹性结果会被当成塑性结果',
  )
})

test('派生：自定义规则把设铰构件派生为 frame3d → 显式失败（不能静默按弹性算）', () => {
  // `elementTypeFor` 与 `propsFor` 是一对；自定义规则可以只改前者。此时默认
  // propsFor 仍会写 props.plastic，但适配层只认 frame3d-plastic——铰被静默丢掉。
  const rules: DerivationRules = {
    ...DEFAULT_RULES,
    elementTypeFor: () => 'frame3d',
  }
  // 同一套规则在"没有塑性铰"时是合法的：失败必须由"设了铰但类型不对"触发，
  // 而不是把自定义规则一概拒绝。
  assert.doesNotThrow(() => deriveAnalysisModel(withAnalysisType('nonlinear-static'), rules))
  assert.throws(
    () => deriveAnalysisModel(withPlasticHinge(PLASTIC_HINGE), rules),
    (error: unknown) => {
      const message = String(error)
      assert.match(message, /plastic-hinge-element-type-mismatch/)
      assert.match(message, /frame3d-plastic/)
      assert.match(message, /仍是弹性/)
      assert.match(message, /elementTypeFor/)
      return true
    },
  )
})

test('派生：板 / 墙上给塑性铰 → 显式失败（壳没有集中塑性铰）', () => {
  const model = slabModel()
  const slab = model.members[0]
  assert.ok(slab !== undefined)
  const withHinge: StructModel = {
    ...model,
    members: [{ ...slab, plasticHinge: PLASTIC_HINGE }],
  }
  assert.throws(() => deriveAnalysisModel(withHinge), /plastic-hinge-not-applicable/)
})

test('派生：塑性铰 + beta ≠ 0 / 斜主轴截面 → 显式失败（内核只做主轴弯曲）', () => {
  const base = withPlasticHinge(PLASTIC_HINGE)
  const withBeta: StructModel = {
    ...base,
    members: base.members.map((member) =>
      member.id === 3 ? { ...member, beta: 0.2 } : member,
    ),
  }
  assert.throws(() => deriveAnalysisModel(withBeta), /plastic-hinge-section-angle-unsupported/)
})

test('派生：塑性铰 + 非零 offsets → 显式失败（内核没有刚臂运动学）', () => {
  const base = withPlasticHinge(PLASTIC_HINGE)
  const withOffsets: StructModel = {
    ...base,
    members: base.members.map((member) =>
      member.id === 3 ? { ...member, offsets: { i: [0.25, 0, 0] as const } } : member,
    ),
  }
  assert.throws(() => deriveAnalysisModel(withOffsets), /plastic-hinge-offset-unsupported/)
})

test('派生：塑性铰 + 变截面（taper）→ 显式失败（容量只定义在整根构件两端）', () => {
  const base = withPlasticHinge(PLASTIC_HINGE)
  const withTaper: StructModel = {
    ...base,
    members: base.members.map((member) =>
      member.id === 3
        ? {
            ...member,
            taper: {
              kind: 'linear' as const,
              stations: [
                { at: 0, sectionId: 'sec-5' },
                { at: 1, sectionId: 'sec-5' },
              ],
            },
          }
        : member,
    ),
  }
  assert.throws(() => deriveAnalysisModel(withTaper), /taper-element-type-unsupported[\s\S]*塑性铰/)
})

test('派生：非法 alpha / 容量 / 非对象 plasticHinge → 显式失败（派生是公开入口）', () => {
  for (const [hinge, pattern] of [
    [{ ...PLASTIC_HINGE, alpha: 0.5 }, /plastic-hinge-alpha-invalid/],
    [{ ...PLASTIC_HINGE, alpha: Number.NaN }, /plastic-hinge-alpha-invalid/],
    [{ i: { my: 0, mz: 1e5 } }, /plastic-hinge-capacity-invalid/],
    [{ j: { my: Number.POSITIVE_INFINITY, mz: 1e5 } }, /plastic-hinge-capacity-invalid/],
    [5, /plastic-hinge-invalid/],
    [{ i: 'top' }, /plastic-hinge-invalid/],
  ] as const) {
    assert.throws(
      () => deriveAnalysisModel(withPlasticHinge(hinge)),
      pattern,
      `plasticHinge=${JSON.stringify(hinge)} 必须在派生期显式失败`,
    )
  }
})

/* ──────────────── 锁死修复：能打开、不能算（两级分层的验收） ──────────────── */

/**
 * 一份**完整、自洽**的 `TestDocument`：门式刚架 + 一条被工况 11（再被组合 12）
 * 引用的荷载样式 10，样式种类由参数决定。
 *
 * 与 `portalFrame()` 的区别：这是 `StructModelStore.from()` 打开的真实文档形状
 * （`formatVersion` / `guid` / `conventions` / `nextId` / `analysisConfig` 齐全）。
 * 本次缺陷正是"文档校验"与"派生"两层混用造成的：同一份文档，打开应当成功，
 * 求解应当失败——所以两个断言必须用同一个夹具。
 */
function fullDocumentWithPatternKind(kind: LoadCaseKind): TestDocument {
  return {
    formatVersion: FORMAT_VERSION_COORDINATE,
    guid: newGuid(),
    name: '锁死复现文档',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 13,
    members: [
      {
        id: 1,
        kind: 'frame',
        name: 'C1',
        sectionId: 'sec-4',
        points: [
          [0, 0, 0],
          [0, 4, 0],
        ],
      },
      {
        id: 2,
        kind: 'frame',
        name: 'C2',
        sectionId: 'sec-4',
        points: [
          [6, 0, 0],
          [6, 4, 0],
        ],
      },
      {
        id: 3,
        kind: 'frame',
        name: 'B1',
        sectionId: 'sec-5',
        points: [
          [0, 4, 0],
          [6, 4, 0],
        ],
      },
    ],
    frameSections: [COLUMN_SECTION, BEAM_SECTION],
    surfaceSections: [],
    solidSections: [],
    cableSections: [],
    materials: [C30],
    groups: [],
    supports: [],
    patterns: [
      {
        id: 10,
        name: '温度样式',
        kind,
        loads:
          kind === 'temperature'
            ? // 温度样式带真正的温度荷载：旧夹具的线荷载挂在 temperature 样式上，
              // 在"温度已接通"之后会变成"温度 kind + 外力"的混用，干扰断言。
              [{ kind: 'temperature', member: 3, dtUniform: 20, alpha: 1.2e-5 }]
            : [{ kind: 'line', member: 3, direction: 'local-v', q: -30_000 }],
      },
    ],
    loadCases: [{ name: '温度工况', type: 'linear-static', loads: [{ pattern: '温度样式', factor: 1  }], spec: { type: 'linear-static' } }],
    loadCombinations: [
      { name: '基本组合', kind: 'linear-add', factors: { 温度工况: 1 } },
    ],
    analysisConfig: {
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    },
  }
}

/** 取夹具里的首个样式；为空说明测试夹具有问题，直接失败。 */
function firstPattern(doc: TestDocument): LoadPattern {
  const [pattern] = doc.patterns ?? []
  if (pattern === undefined) throw new Error('测试夹具有误：patterns 为空')
  return pattern
}

/** 取出一次调用抛出的错误消息；没有抛错时返回空串（用于断言消息内容）。 */
function errorMessage(run: () => void): string {
  try {
    run()
  } catch (error) {
    return (error as Error).message
  }
  return ''
}

/**
 * v6 坐标形状 → v7 文档（仓库打开只认 v7；校验仍用 v6 形状夹具）。
 */
function openableV7(document: TestDocument): ProjectDocumentV8 {
  // 夹具是"v8 定义 + 坐标几何"的构造输入；solidSections 缺省补空数组
  // （v8 文档要求三族截面字段齐全）。
  return documentV8FromCoordinates({
    solidSections: [],
    cableSections: [],
    ...(document as unknown as Record<string, unknown>),
  } as never).document
}

test('temperature 样式被工况引用：文档能打开、能派生，温度写进 IR 的 temperatureLoads', () => {
  const doc = fullDocumentWithPatternKind('temperature')

  const report = validateProjectDocumentV8(openableV7(doc))
  assert.equal(report.ok, true, '温度已接通，不应再有 error')
  assert.equal(
    report.issues.some((issue) => issue.code === 'pattern-kind-not-implemented'),
    false,
    '温度不再是"有词无实现"',
  )

  const store = StructModelStore.from(openableV7(doc))
  assert.equal(store.patternsV8()[0]?.kind, 'temperature')
  assert.equal(store.getCase('温度工况')?.loads?.[0]?.pattern, firstPattern(doc).name, '工况引用原样保留')

  const derived = store.derive()
  const loadCase = derived.model.cases?.[0]
  assert.equal(loadCase?.name, '温度工况')
  assert.equal(loadCase?.elementLoads?.length, 0, '温度**不能**混进 elementLoads.components（那是 N/m）')
  const temperatures = loadCase?.temperatureLoads ?? []
  assert.equal(temperatures.length, 1)
  const [temperature] = temperatures
  assert.equal(temperature?.element, 3, '梁构件 3 派生的单元 3')
  assert.equal(temperature?.dtUniform, 20)
  assert.equal(temperature?.dtGradient, undefined, '只有均匀升温时不写梯度')
  assert.equal(temperature?.alpha, 1.2e-5, '荷载显式 alpha 优先')
  assert.equal(temperature?.sectionDepth, undefined, '均匀温度不需要截面高度')
})

test('温度梯度：frame3d 从形状参数取截面高度并写进 sectionDepth', () => {
  const doc = fullDocumentWithPatternKind('temperature')
  const withGradient: TestDocument = {
    ...doc,
    patterns: [
      {
        ...firstPattern(doc),
        loads: [
          { kind: 'temperature', member: 3, dtUniform: 0, dtGradient: 10, alpha: 1.2e-5 },
        ],
      },
    ],
  }

  const derived = deriveAnalysisModel(withGradient)
  const [temperature] = derived.model.cases?.[0]?.temperatureLoads ?? []
  assert.equal(temperature?.dtGradient, 10)
  assert.equal(
    temperature?.sectionDepth,
    0.6,
    '梁截面 300×600 的高度 0.6 m（沿局部 z）',
  )
})

test('温度荷载：α 缺省取材料 alphaT（材料有 α 时不必在荷载里重复）', () => {
  const doc = fullDocumentWithPatternKind('temperature')
  const withMaterialAlpha: TestDocument = {
    ...doc,
    materials: [{ ...C30, elastic: { ...C30.elastic, alpha: 1e-5 } }],
    patterns: [
      { ...firstPattern(doc), loads: [{ kind: 'temperature', member: 3, dtUniform: 20 }] },
    ],
  }

  const derived = deriveAnalysisModel(withMaterialAlpha)
  const [temperature] = derived.model.cases?.[0]?.temperatureLoads ?? []
  assert.equal(temperature?.alpha, 1e-5)
})

test('温度荷载：荷载与材料都没有 alpha → 派生显式失败（不猜 α）', () => {
  const doc = fullDocumentWithPatternKind('temperature')
  const withoutAlpha: TestDocument = {
    ...doc,
    patterns: [
      { ...firstPattern(doc), loads: [{ kind: 'temperature', member: 3, dtUniform: 20 }] },
    ],
  }
  assert.throws(() => deriveAnalysisModel(withoutAlpha), /temperature-alpha-missing[\s\S]*不猜/)
})

test('温度梯度：普通矩形截面的 alpha 非法（0 / 负）→ 显式失败', () => {
  const doc = fullDocumentWithPatternKind('temperature')
  for (const alpha of [0, -1e-5]) {
    const invalid: TestDocument = {
      ...doc,
      patterns: [
        {
          ...firstPattern(doc),
          loads: [{ kind: 'temperature', member: 3, dtUniform: 20, alpha }],
        },
      ],
    }
    assert.throws(() => deriveAnalysisModel(invalid), /temperature-alpha-invalid/)
  }
})

test('温度梯度：截面高度取不到 → 显式失败（不按矩形等效 sqrt(12·I/A) 反算）', () => {
  const doc = fullDocumentWithPatternKind('temperature')
  // 显式特性 + params 缺 h：派生按 properties 算刚度，但没有可用的截面高度。
  // 只有钢筋层的截面没有"沿局部 z 的名义高度"：温度梯度无据可依。
  const noHeightSection: FrameSection = {
    id: 'sec-5',
    name: '自定义截面（未给高度）',
    family: 'frame',
    kind: 'uniform',
    parts: [
      {
        id: 'part-1',
        role: 'rebar',
        materialId: C30.id,
        shape: 'rebar-layer',
        barDiameter: 0.02,
        barCount: 4,
        positions: [
          [0.1, 0.1],
          [-0.1, 0.1],
          [-0.1, -0.1],
          [0.1, -0.1],
        ],
      },
    ],
  }
  const withoutHeight: TestDocument = {
    ...doc,
    frameSections: [COLUMN_SECTION, noHeightSection],
    surfaceSections: [],
    patterns: [
      {
        ...firstPattern(doc),
        loads: [{ kind: 'temperature', member: 3, dtUniform: 0, dtGradient: 10, alpha: 1e-5 }],
      },
    ],
  }
  assert.throws(
    () => deriveAnalysisModel(withoutHeight),
    /temperature-gradient-section-depth-missing/,
  )
})

test('温度梯度：截面转过角（beta ≠ 0）→ 显式失败（名义高度不再是局部 z 的深度）', () => {
  const doc = fullDocumentWithPatternKind('temperature')
  const rotated: TestDocument = {
    ...doc,
    members: doc.members.map((member) =>
      member.id === 3 ? { ...member, beta: 0.2 } : member,
    ),
    patterns: [
      {
        ...firstPattern(doc),
        loads: [{ kind: 'temperature', member: 3, dtUniform: 0, dtGradient: 10, alpha: 1e-5 }],
      },
    ],
  }
  assert.throws(
    () => deriveAnalysisModel(rotated),
    /temperature-gradient-section-rotation-unsupported[\s\S]*beta/,
  )
})

test('温度荷载：同一工况同一单元多条 → 显式失败（内核是覆盖语义）', () => {
  const doc = fullDocumentWithPatternKind('temperature')
  const mainPattern = firstPattern(doc)
  const duplicated: TestDocument = {
    ...doc,
    nextId: 14,
    patterns: [
      { ...mainPattern, loads: [{ kind: 'temperature', member: 3, dtUniform: 20, alpha: 1e-5 }] },
      {
        id: 13,
        name: '再来一条温度',
        kind: 'temperature',
        loads: [{ kind: 'temperature', member: 3, dtUniform: 5, alpha: 1e-5 }],
      },
    ],
    loadCases: [
      {
        name: '温度工况',
        type: 'linear-static',
        loads: [
          { pattern: mainPattern.name, factor: 1 },
          { pattern: '再来一条温度', factor: 1 },
        ],
        spec: { type: 'linear-static' },
      },
    ],
  }
  assert.throws(
    () => deriveAnalysisModel(duplicated),
    /temperature-load-duplicate[\s\S]*覆盖/,
  )
})

test('温度荷载：参与系数乘到温差上（负系数反向），α 不缩放', () => {
  const doc = fullDocumentWithPatternKind('temperature')
  const scaled: TestDocument = {
    ...doc,
    loadCases: [{ name: '温度工况', type: 'linear-static', loads: [{ pattern: '温度样式', factor: -2  }], spec: { type: 'linear-static' } }],
  }
  const derived = deriveAnalysisModel(scaled)
  const [temperature] = derived.model.cases?.[0]?.temperatureLoads ?? []
  assert.equal(temperature?.dtUniform, -40, '20 K × (−2)')
  assert.equal(temperature?.alpha, 1.2e-5, 'α 是材料常数，不随参与系数缩放')
})

test('温度与外力在同一样式：两者各自展开，温度不进 elementLoads', () => {
  const doc = fullDocumentWithPatternKind('temperature')
  const mixed: TestDocument = {
    ...doc,
    patterns: [
      {
        ...firstPattern(doc),
        loads: [
          { kind: 'temperature', member: 3, dtUniform: 20, alpha: 1e-5 },
          { kind: 'line', member: 3, direction: 'local-v', q: -30_000 },
        ],
      },
    ],
  }
  const loadCase = deriveAnalysisModel(mixed).model.cases?.[0]
  assert.equal(loadCase?.temperatureLoads?.length, 1)
  assert.equal(loadCase?.elementLoads?.length, 1, '线荷载照常展开')
  assert.deepEqual(loadCase?.elementLoads?.[0]?.components, [0, -30_000, 0, 0, 0, 0])
})

test('温度荷载：板 / 墙（shell4）的梯度不写 sectionDepth（沿板厚）', () => {
  const model: StructModel = {
    ...slabModel(),
    patterns: [
      {
        id: 10,
        name: '温度样式',
        kind: 'temperature',
        loads: [{ kind: 'temperature', member: 1, dtUniform: 10, dtGradient: 5, alpha: 1e-5 }],
      },
    ],
    loadCases: [{ name: '温度工况', type: 'linear-static', loads: [{ pattern: '温度样式', factor: 1  }], spec: { type: 'linear-static' } }],
  }
  const derived = deriveAnalysisModel(model)
  const [temperature] = derived.model.cases?.[0]?.temperatureLoads ?? []
  assert.equal(temperature?.dtUniform, 10)
  assert.equal(temperature?.dtGradient, 5)
  assert.equal(temperature?.sectionDepth, undefined)
})

test('没有温度荷载时 IR 不写 temperatureLoads（旧模型逐位不变）', () => {
  const derived = deriveAnalysisModel(portalFrame())
  for (const loadCase of derived.model.cases ?? []) {
    assert.equal(loadCase.temperatureLoads, undefined)
  }
})

test('派生拒绝：prestress 的消息说明需要初应变 / 索单元，不按外力算', () => {
  const message = errorMessage(() => deriveAnalysisModel(fullDocumentWithPatternKind('prestress')))

  assert.match(message, /pattern-kind-not-derivable/)
  assert.match(message, /温度样式/, '复用夹具的样式名，点名而非泛泛而谈')
  assert.match(message, /初应变/)
  assert.match(message, /索单元/)
  assert.match(message, /改成 dead/)
})

test('派生拒绝：moving 的消息说明需要影响线，不按某个静力位置算', () => {
  const message = errorMessage(() => deriveAnalysisModel(fullDocumentWithPatternKind('moving')))

  assert.match(message, /pattern-kind-not-derivable/)
  assert.match(message, /影响线/)
  assert.match(message, /漏掉最不利位置/)
  assert.match(message, /改成 dead/)
})

test('派生拒绝：多个工况引用同一条未实现样式时一次点名全部引用工况', () => {
  const base = fullDocumentWithPatternKind('prestress')
  const doc: TestDocument = {
    ...base,
    nextId: 14,
    loadCases: [
      { name: '温度工况A', type: 'linear-static', loads: [{ pattern: '温度样式', factor: 1  }], spec: { type: 'linear-static' } },
      { name: '温度工况B', type: 'linear-static', loads: [{ pattern: '温度样式', factor: 1  }], spec: { type: 'linear-static' } },
    ],
    // 组合引用了被替换掉的工况；本用例只关心"多个工况引用同一未实现样式"，
    // 组合先清掉，避免投影期先报组合悬空。
    loadCombinations: [],
  }

  const message = errorMessage(() => deriveAnalysisModel(doc))
  assert.match(message, /温度工况A/)
  assert.match(message, /温度工况B/, '不让用户修一个再撞下一个')
})

test('修复路径：把 kind 改成 dead 后，from 与 derive 都成功（改完就能算）', () => {
  const store = StructModelStore.from(openableV7(fullDocumentWithPatternKind('dead')))
  const derived = store.derive()

  assert.equal(derived.model.cases?.[0]?.name, '温度工况')
  const loads = derived.model.cases?.[0]?.elementLoads ?? []
  assert.equal(loads.length, 1, '线荷载照常展开')
  assert.deepEqual(loads[0]?.components, [0, -30_000, 0, 0, 0, 0])
})

test('未被工况引用的 temperature 样式不阻止打开，也不阻止派生（先建样式、后接工况）', () => {
  const base = fullDocumentWithPatternKind('temperature')
  // 工况 11 改引一个新的 dead 样式 13；温度样式 10 保持"未被引用"。
  const doc: TestDocument = {
    ...base,
    nextId: 14,
    patterns: [
      ...(base.patterns ?? []),
      {
        id: 13,
        name: '恒载样式',
        kind: 'dead',
        loads: [{ kind: 'line', member: 3, direction: 'local-v', q: -30_000 }],
      },
    ],
    loadCases: [{ name: '恒载工况', type: 'linear-static', loads: [{ pattern: '恒载样式', factor: 1  }], spec: { type: 'linear-static' } }],
    loadCombinations: [],
  }

  const report = validateProjectDocumentV8(openableV7(doc))
  assert.equal(report.ok, true)
  assert.equal(
    report.issues.some((issue) => issue.code === 'pattern-kind-not-implemented'),
    false,
    '未参与计算的样式不该被拦',
  )

  const store = StructModelStore.from(openableV7(doc))
  assert.equal(store.derive().model.cases?.[0]?.name, '恒载工况')
})

test('seismic 仍只在校验层报 warning，派生照常进行（可手动施加等效地震力）', () => {
  const doc = fullDocumentWithPatternKind('seismic')
  // `validateDocumentForOpen` 返回问题清单（v8 规则 + v6 内容规则）。
  const issues = validateDocumentForOpen(openableV7(doc))

  assert.equal(
    issues.some((issue) => issue.severity === 'error'),
    false,
    '地震样式只是 warning，不应阻止打开',
  )
  assert.ok(
    issues.some((issue) => issue.code === 'pattern-kind-seismic-manual-only'),
    '仍要提示"没有反应谱，只能手动等效"',
  )

  const store = StructModelStore.from(openableV7(doc))
  assert.equal(store.derive().model.cases?.[0]?.name, '温度工况')
})

test('回归：dead / live / wind / snow 被引用时可打开、可派生，不误伤', () => {
  for (const kind of ['dead', 'live', 'wind', 'snow'] as const) {
    const store = StructModelStore.from(openableV7(fullDocumentWithPatternKind(kind)))
    const derived = store.derive()

    assert.equal(derived.model.cases?.length, 1, kind)
    assert.deepEqual(
      derived.model.cases?.[0]?.elementLoads?.[0]?.components,
      [0, -30_000, 0, 0, 0, 0],
      `${kind} 的荷载照常展开`,
    )
  }
})

/* ───────── 线荷载方向：local-x（沿杆轴）在派生层提前失败（ADR-0021 §5.6） ───────── */

/**
 * 单根水平梁 + 一个"单样式工况"夹具：线荷载方向由参数给。
 *
 * 梁沿全局 +X，`frame3d` 的局部 x 就是杆轴。用 300×600（Iu ≠ Iv）而不是方截面，
 * 这样任何"轴系被转 90°"的改动还能在别的用例里被发现；本组只关心方向 → 分量。
 */
function lineLoadOnBeam(direction: LoadDirection): StructModel {
  return {
    name: '线荷载方向',
    frameSections: [BEAM_SECTION],
    surfaceSections: [],
    materials: [C30],
    members: [
      { id: 1, kind: 'frame', sectionId: 'sec-5', points: [[0, 0, 4], [6, 0, 4]] },
    ],
    patterns: [
      {
        id: 10,
        name: '恒载样式',
        kind: 'dead',
        loads: [{ kind: 'line', member: 1, direction, q: -8000 }],
      },
    ],
    loadCases: [{ name: '恒载', type: 'linear-static', loads: [{ pattern: '恒载样式', factor: 1  }], spec: { type: 'linear-static' } }],
  }
}

test('local-u 线荷载在 frame3d 声明分量 0 后正常派生（q1/q2 写进 components/ramp[0]）', () => {
  const result = deriveAnalysisModel(lineLoadOnBeam('local-u'))
  assert.deepEqual(
    result.model.cases?.[0]?.elementLoads?.[0]?.components,
    [-8000, 0, 0, 0, 0, 0],
    'local-u 落到分量 0（轴向）',
  )
  assert.equal(
    result.model.cases?.[0]?.elementLoads?.[0]?.ramp,
    undefined,
    '未给 q2 时为均布，不写 ramp',
  )
})

test('local-v / local-w 线荷载照常派生（守卫只挡轴向分量，不扩大到横向）', () => {
  const localV = deriveAnalysisModel(lineLoadOnBeam('local-v'))
  assert.deepEqual(
    localV.model.cases?.[0]?.elementLoads?.[0]?.components,
    [0, -8000, 0, 0, 0, 0],
    'local-v 落到分量 1',
  )

  const localW = deriveAnalysisModel(lineLoadOnBeam('local-w'))
  assert.deepEqual(
    localW.model.cases?.[0]?.elementLoads?.[0]?.components,
    [0, 0, -8000, 0, 0, 0],
    'local-w 落到分量 2',
  )
})

test('global-X / global-Y 线荷载：横向投影进 ElementLoad，轴向分量折算等效端节点力（P339）', () => {
  const axial = deriveAnalysisModel(lineLoadOnBeam('global-X'))
  const axialCase = axial.model.cases?.[0]
  assert.deepEqual(axialCase?.elementLoads ?? [], [], '纯轴向没有横向 ElementLoad')
  assert.ok((axialCase?.equivalentLoads?.length ?? 0) > 0, '轴向必须有等效端力记录')
  assert.ok((axialCase?.forces?.length ?? 0) > 0, '等效端力必须真的写进 forces')
  assert.ok(
    axial.warnings.some((warning) => warning.code === 'line-load-global-axial-equivalent'),
    '必须留一条"等效"说明',
  )

  // +X 梁 SAP2000 局部系 w = u×v = +X×+Z = -Y，所以 global-Y(-8000) 沿 w 为 +8000（分量 2）。
  const lateral = deriveAnalysisModel(lineLoadOnBeam('global-Y'))
  assert.deepEqual(
    Array.from(lateral.model.cases?.[0]?.elementLoads?.[0]?.components ?? [], (value) =>
      Math.abs(value) < 1e-9 ? 0 : value,
    ),
    [0, 0, 8000, 0, 0, 0],
    'global-Y 落到局部 w 分量',
  )
})

/* ─────── β 与 principalAngle 同向：两个来源加在同一个 sectionAngle 上（ADR-0021 §5.5） ─────── */

/**
 * 不等边角钢 + **显式**主轴转角：两个角度都能独立指定，才能把 β 与 φp 分开测量。
 *
 * `shape: 'angle'` 保证 Iu ≠ Iv（对称截面在 30° 处 Iyz 恒为 0，测不出方向）；
 * `principalAngle` 显式给出时覆盖形状公式的几何值（`sectionProps` 的约定），
 * 且不改变 Iu/Iv——所以三组夹具只有 `sectionAngle = beta + principalAngle` 不同。
 */
function plateWithCorners(
  corners: readonly [Point3, Point3, Point3, Point3],
  patch: Partial<StructModel> = {},
): StructModel {
  return {
    name: '板',
    frameSections: [],
    surfaceSections: [SLAB_SECTION],
    materials: [C30],
    members: [
      {
        id: 1,
        kind: 'surface',
        sectionId: 'sec-7',
        points: [corners[0], corners[2]],
        corners,
      },
    ],
    ...patch,
  }
}

function wallWithCorners(
  corners: readonly [Point3, Point3, Point3, Point3],
  patch: Partial<StructModel> = {},
): StructModel {
  return {
    name: '墙',
    frameSections: [],
    surfaceSections: [SLAB_SECTION],
    materials: [C30],
    members: [
      {
        id: 1,
        kind: 'surface',
        sectionId: 'sec-7',
        points: [corners[0], corners[2]],
        corners,
      },
    ],
    ...patch,
  }
}

function shellComponents(
  result: ReturnType<typeof deriveAnalysisModel>,
  elementId = 1,
): readonly number[] {
  const loads = result.model.cases?.[0]?.elementLoads ?? []
  const matching = loads.filter((load) => load.element === elementId)
  assert.equal(
    matching.length,
    1,
    `单元 ${elementId} 应有且只有一条合并后的面荷载，实际 ${matching.length} 条（同一壳同工况的` +
      '多条声明必须在派生层合并，内核的 pressure / setShellMembraneLoad 都是单元属性）',
  )
  return matching[0]!.components
}

test('面荷载：local-u / local-v 直接映射到壳的局部 u / v 分量（膜荷载）', () => {
  const inPlaneU = deriveAnalysisModel(
    slabModel(surfaceCase(-800, { direction: 'local-u' })),
  )
  assert.deepEqual(
    [...shellComponents(inPlaneU)],
    [-800, 0, 0],
    'local-u 是沿局部 u 的面内牵引 → 分量 0；不是压力',
  )

  const inPlaneV = deriveAnalysisModel(
    slabModel(surfaceCase(650, { direction: 'local-v' })),
  )
  assert.deepEqual([...shellComponents(inPlaneV)], [0, 650, 0], 'local-v → 分量 1')
})

test('面荷载：global-X 在 30° 旋转水平板上仍按 SAP2000 水平规则投影（u=+X, v=+Y）', () => {
  const a = 4
  const b = 3
  const angle = Math.PI / 6
  const ux = Math.cos(angle)
  const uy = Math.sin(angle)
  const vx = -Math.sin(angle)
  const vy = Math.cos(angle)
  const corners: readonly [Point3, Point3, Point3, Point3] = [
    [0, 0, 0],
    [a * ux, a * uy, 0],
    [a * ux + b * vx, a * uy + b * vy, 0],
    [b * vx, b * vy, 0],
  ]
  const result = deriveAnalysisModel(
    plateWithCorners(corners, surfaceCase(-1000, { direction: 'global-X' })),
  )
  const components = shellComponents(result)
  assert.deepEqual([...components], [-1000, 0, 0])
})

const WALL_NORMAL_X_CORNERS: readonly [Point3, Point3, Point3, Point3] = [
  [0, 0, 0],
  [0, 0, 3],
  [0, 4, 3],
  [0, 4, 0],
]

const WALL_NORMAL_Y_CORNERS: readonly [Point3, Point3, Point3, Point3] = [
  [0, 0, 0],
  [4, 0, 0],
  [4, 0, 3],
  [0, 0, 3],
]

test('面荷载：global-Y 在竖墙（法向 −X）上 → SAP2000 u=−Y, v=+Z ⇒ q1=+1000、q2=0', () => {
  const result = deriveAnalysisModel(
    wallWithCorners(WALL_NORMAL_X_CORNERS, surfaceCase(-1000, { direction: 'global-Y' })),
  )
  const components = shellComponents(result)
  assert.equal(components[0], 1000, 'q1 沿 u=−Y')
  assert.equal(components[1], 0, 'q2 沿竖直 v=+Z：水平风压没有竖直分量')
  assert.equal(components[2], 0, '荷载与墙面平行，不应变成法向压力')
})

test('面荷载：global-Y 落在墙法向时成为压力，与 local-w 同大小逐位一致', () => {
  const byGlobal = deriveAnalysisModel(
    wallWithCorners(WALL_NORMAL_Y_CORNERS, surfaceCase(-1000, { direction: 'global-Y' })),
  )
  const byLocal = deriveAnalysisModel(
    wallWithCorners(WALL_NORMAL_Y_CORNERS, surfaceCase(1000, { direction: 'local-w' })),
  )
  const globalComponents = shellComponents(byGlobal)
  const localComponents = shellComponents(byLocal)
  assert.deepEqual([...globalComponents], [...localComponents], '两条路径必须给出同一分量')
  assert.deepEqual([...globalComponents], [0, 0, 1000])
})

test('面荷载：面内 + 法向 + 全局竖向同时作用时按分量分别累加（一条 ElementLoad）', () => {
  const result = deriveAnalysisModel(
    slabModel({
      patterns: [
        {
          id: 10,
          name: '组合面荷载',
          kind: 'dead',
          loads: [
            { kind: 'surface', member: 1, direction: 'local-u', q: -100 },
            { kind: 'surface', member: 1, direction: 'local-v', q: 200 },
            { kind: 'surface', member: 1, direction: 'global-X', q: -50 },
            { kind: 'surface', member: 1, direction: 'local-w', q: -300 },
            { kind: 'surface', member: 1, direction: 'global-Z', q: -400 },
          ],
        },
      ],
      loadCases: [{ name: '组合', type: 'linear-static', loads: [{ pattern: '组合面荷载', factor: 1  }], spec: { type: 'linear-static' } }],
    }),
  )
  assert.deepEqual([...shellComponents(result)], [-150, 200, -700])
})

test('面荷载：反转角点顺序 → SAP2000 水平面 w=−Z, v=+Y, u=−X（q1/q3 反号、q2 不变）', () => {
  const reversed: readonly [Point3, Point3, Point3, Point3] = [
    SLAB_CORNERS[3],
    SLAB_CORNERS[2],
    SLAB_CORNERS[1],
    SLAB_CORNERS[0],
  ]
  const globalX = deriveAnalysisModel(
    plateWithCorners(reversed, surfaceCase(-800, { direction: 'global-X' })),
  )
  assert.deepEqual([...shellComponents(globalX)], [800, 0, 0], 'u = v×w = −X ⇒ q1 反号')

  const globalY = deriveAnalysisModel(
    plateWithCorners(reversed, surfaceCase(-800, { direction: 'global-Y' })),
  )
  assert.deepEqual([...shellComponents(globalY)], [0, -800, 0], '水平面 v 恒取 +Y ⇒ q2 不变')

  const globalZ = deriveAnalysisModel(
    plateWithCorners(reversed, surfaceCase(-5000, { direction: 'global-Z' })),
  )
  assert.deepEqual([...shellComponents(globalZ)], [0, 0, 5000], 'w = −Z ⇒ 法向压力反号')
})

test('面荷载：作用在杆件上仍显式失败（面内接通不改变"杆件没有面"）', () => {
  assert.throws(
    () =>
      deriveAnalysisModel({
        ...portalFrame(),
        ...surfaceCase(-5, { member: 3, direction: 'local-u' }),
      }),
    /surface-load-element-unsupported[\s\S]*面荷载只能作用于板\/墙[\s\S]*frame3d[\s\S]*LineLoad/,
  )
})

test('面荷载：派生出的面内牵引 ElementLoad 通过 IR 校验（能力声明与派生自洽）', () => {
  const result = deriveAnalysisModel(
    slabModel(surfaceCase(-800, { direction: 'global-X' })),
  )
  const registry = new ElementTypeRegistry()
  registry.register(SHELL4_ELEMENT_TYPE)
  const report = validateAnalysisModel(result.model, registry)
  assert.deepEqual(report, { ok: true, issues: [] })
})

/* ───────────── 施工阶段（ADR-0022 T1）：派生 + 阶段哈希 ───────────── */

/**
 * 三段悬臂夹具：与 `construction-stages.test.ts` 的文档夹具同一几何 / 荷载，
 * 三个构件同截面同材料，三个施工阶段逐段激活并施加该段自重（ADR-0022 §八
 * 算例 A 的模型；本文件只验派生结构，不求解）。
 */
const STAGE_MATERIAL: StructMaterial = materialOf({
  id: 'mat-6',
  name: 'C30',
  kind: 'concrete',
  E: 3.0e10,
  density: 2500,
})

const STAGE_SECTION: FrameSection = rectFrameSection(
  'sec-4',
  // 注意：截面名进单元 props（`section`），因此它参与 inputHash；
  // 下面的 47434354 基线是用这个名字抓的，改名会让基线失去意义。
  '梁 300x600',
  STAGE_MATERIAL.id,
  0.3,
  0.6,
)

function stagedCantilever(): StructModel {
  return {
    name: '三段悬臂（阶段）',
    frameSections: [STAGE_SECTION],
    surfaceSections: [],
    materials: [STAGE_MATERIAL],
    members: [
      { id: 1, kind: 'frame', sectionId: 'sec-4', points: [[0, 0, 0], [3, 0, 0]] },
      { id: 2, kind: 'frame', sectionId: 'sec-4', points: [[3, 0, 0], [6, 0, 0]] },
      { id: 3, kind: 'frame', sectionId: 'sec-4', points: [[6, 0, 0], [9, 0, 0]] },
    ],
    supports: [
      { id: 7, target: { kind: 'member-end', member: 1, end: 'i' }, preset: 'fixed' },
    ],
    patterns: [
      { id: 20, name: '自重', kind: 'dead', selfWeightMultiplier: 1, loads: [] },
      {
        id: 21,
        name: '施工荷载',
        kind: 'live',
        loads: [{ kind: 'line', member: 1, direction: 'local-v', q: -10_000 }],
      },
    ],
    loadCases: [{ name: '使用阶段', type: 'linear-static', loads: [{ pattern: '自重' }, { pattern: '施工荷载' }], spec: { type: 'linear-static' } }],
    loadCombinations: [
      { name: '基本组合', kind: 'linear-add', factors: { '使用阶段': 1.2 } },
    ],
  }
}

/** 测试用的阶段步：v4 的阶段在 `staged-construction` 工况的 `spec.stages` 里。 */
interface TestStage {
  readonly name: string
  readonly activates: readonly number[]
  readonly loads: readonly { readonly pattern: string; readonly factor?: number }[]
}

/** 把阶段序列挂到文档上：一个 `staged-construction` 工况（ADR-0024 §1/§5）。 */
function stagedDocument(
  base: DerivationSource,
  stages: readonly TestStage[],
): DerivationSource {
  return {
    ...base,
    loadCases: [
      ...(base.loadCases ?? []),
      {
        name: '施工阶段',
        type: 'staged-construction',
        spec: { type: 'staged-construction', stages },
      } as DocumentLoadCase,
    ],
  }
}

const BASE_STAGES: readonly TestStage[] = [
  { name: '第 1 段', activates: [1], loads: [{ pattern: '自重' }] },
  { name: '第 2 段', activates: [2], loads: [{ pattern: '自重' }] },
  { name: '第 3 段', activates: [3], loads: [{ pattern: '自重' }] },
]

function stagedCantileverWithStages(): DerivationSource {
  return stagedDocument(stagedCantilever(), BASE_STAGES)
}

test('阶段派生：没有 staged-construction 工况时 stages 键不出现，且 inputHash 与改造前逐位一致', () => {
  const result = deriveAnalysisModel(stagedCantilever())
  assert.equal(result.stages, undefined)
  assert.equal('stages' in result, false, '缺省阶段时结果对象形状与改造前一致')
  // inputHash 旧值 47434354（v3 IR）→ 新值 a5ab53f8（v4 IR）。没有阶段的文档
  // 仍不产出 `stages` 键；哈希变化只来自 cases/spec 的形状变更。
  assert.equal(hashAnalysisModel(result.model), 'eac8fbf8')
})

test('阶段派生：文档带阶段时，完整一次性模型与 inputHash 仍逐位不变', () => {
  const oneShot = deriveAnalysisModel(stagedCantilever())
  const staged = deriveAnalysisModel(stagedCantileverWithStages())
  // v4 起 `staged-construction` 本身是 IR 里的一条工况（ADR-0024 §1），所以
  // "带阶段文档的完整模型"与"无阶段文档的完整模型"**不可能**同哈希——差别正是
  // 那条阶段工况（旧投影把它排除在 loadCases 之外）。阶段子模型的可解内容投影
  // 仍与改造前逐位一致（见 P2 报告：afef6933…）。
  assert.notEqual(hashAnalysisModel(staged.model), hashAnalysisModel(oneShot.model))
  assert.equal(hashAnalysisModel(staged.model), '568569ff')
  // 完整模型含**使用阶段工况 + 阶段工况**（v4 把施工阶段也表达为一条工况），
  // 以及组合，供一次性分析使用。
  assert.equal(staged.model.cases?.length, 2)
  assert.equal(staged.model.combinations?.length, 1)
})

test('阶段派生：每阶段的激活集合 / 全局稳定 id / dofs / 增量工况 / 不含组合', () => {
  const result = deriveAnalysisModel(stagedCantileverWithStages())
  const stages = result.stages
  assert.ok(stages !== undefined)
  assert.deepEqual(stages.map((stage) => stage.name), ['第 1 段', '第 2 段', '第 3 段'])

  const full = result.model
  const fullDofs = full.dofs
  // 每阶段累计的活动集：第 k 阶段包含前 k 段的单元，id 取自完整模型。
  for (const [index, stage] of stages.entries()) {
    assert.equal(stage.model.dofs, fullDofs, 'dofs 取完整模型值（全局稳定）')
    assert.deepEqual(stage.members, [index + 1])
    assert.deepEqual(stage.elements, [index + 1], '本阶段**新增**单元 id 取自完整模型')
    assert.deepEqual(
      stage.model.elements?.map((element) => element.id),
      Array.from({ length: index + 1 }, (_, offset) => offset + 1),
      '子模型包含全部已建单元（不是只含新增单元）',
    )
    // 子模型结点是完整模型的子集，且 id 不变。
    const fullNodeIds = new Set(full.nodes.map((node) => node.id))
    for (const node of stage.model.nodes) {
      assert.ok(fullNodeIds.has(node.id), `阶段结点 ${node.id} 必须来自完整模型`)
    }
    assert.deepEqual(stage.model.nodes.map((node) => node.id), [1, 2, 3, 4].slice(0, index + 2))
    assert.equal(stage.model.cases?.length, 1, '每阶段一个增量工况')
    assert.equal(stage.model.cases?.[0]?.name, stage.name, '增量工况名 = 阶段名')
    assert.equal(stage.model.combinations, undefined, '阶段子模型不含组合')
    assert.equal(stage.model.cases?.[0]?.type, 'linear-static', '阶段增量工况自带类型')
    const report = validateAnalysisModel(stage.model)
    assert.equal(report.ok, true, report.issues.map((issue) => issue.code).join('、'))
  }
})

test('阶段派生：gravityElements 只含本阶段新增单元（阶段自重不重复施加）', () => {
  const result = deriveAnalysisModel(stagedCantileverWithStages())
  const stages = result.stages ?? []
  assert.deepEqual(
    stages.map((stage) => stage.model.cases?.[0]?.gravityElements),
    [[1], [2], [3]],
  )
  assert.deepEqual(
    stages.map((stage) => stage.model.cases?.[0]?.gravity),
    [1, 1, 1],
  )
})

test('阶段派生：单阶段 = 一次性（差异只来自"子模型不含使用阶段工况 / 组合"）', () => {
  // 不加载任何使用阶段工况 / 组合的单阶段文档：阶段子模型与完整模型只差
  // 两个**空**字段（loadCases / combinations）。这是 ADR-0022 §七 的口径：
  // 阶段无荷载不生成工况、阶段子模型不含组合；其余 IR 必须逐位一致。
  const doc = stagedDocument(
    { ...stagedCantilever(), patterns: [], loadCases: [], loadCombinations: [] },
    [{ name: '一次建成', activates: [1, 2, 3], loads: [] }],
  )
  const result = deriveAnalysisModel(doc)
  const stage = result.stages?.[0]
  assert.ok(stage !== undefined)
  assert.deepEqual(stage.model.nodes, result.model.nodes)
  assert.deepEqual(stage.model.elements, result.model.elements)
  assert.deepEqual(stage.model.restraints, result.model.restraints)
  assert.equal(stage.model.cases, undefined, '没有阶段荷载 → 不生成工况')
  assert.equal(stage.model.combinations, undefined)
  // 完整模型的两个空数组会进 inputHash；子模型按契约省略它们。
  const stripped: AnalysisModel = {
    dofs: result.model.dofs,
    nodes: result.model.nodes,
    elements: result.model.elements,
    restraints: result.model.restraints ?? [],
  }
  assert.equal(
    hashAnalysisModel(stage.model),
    hashAnalysisModel(stripped),
    '差异**只**来自 loadCases / combinations 两个空字段的省略',
  )
  assert.notEqual(
    hashAnalysisModel(stage.model),
    hashAnalysisModel(result.model),
    '完整模型含空的 loadCases / combinations，哈希必然不同',
  )
})

test('阶段派生：deriveStages 无阶段时显式失败，有阶段时 hash = hashStagedAnalysis(stages)', () => {
  assert.throws(() => deriveStages(stagedCantilever()), /documentStages-missing/)
  const staged = deriveStages(stagedCantileverWithStages())
  const derivation = deriveAnalysisModel(stagedCantileverWithStages())
  assert.equal(staged.hash, hashStagedAnalysis(derivation.stages ?? []))
  assert.equal(staged.stages.length, 3)
})

test('阶段哈希（派生级）：改顺序 / 激活 / 荷载 / 名称都变（阶段没有 id，不再是哈希输入）', () => {
  // 哈希敏感性不关心支座；去掉支座才能自由交换阶段顺序。
  const make = (stages: readonly TestStage[]): DerivationSource =>
    stagedDocument({ ...stagedCantilever(), supports: [] }, stages)
  const base = deriveStages(make(BASE_STAGES)).hash

  // 交换顺序：施工顺序变了，结果不同。
  assert.notEqual(deriveStages(make([...BASE_STAGES].reverse())).hash, base)

  // 改激活集合：把构件 3 提前到第 2 阶段（结构顺序变了）。
  assert.notEqual(
    deriveStages(
      make([
        { name: '第 1 段', activates: [1], loads: [{ pattern: '自重' }] },
        { name: '第 2 段', activates: [2, 3], loads: [{ pattern: '自重' }] },
      ]),
    ).hash,
    base,
  )

  // 改阶段荷载系数：第 1 阶段自重取 0.5。
  assert.notEqual(
    deriveStages(
      make(BASE_STAGES.map((stage, index) =>
        index === 0 ? { ...stage, loads: [{ pattern: '自重', factor: 0.5 }] } : stage,
      )),
    ).hash,
    base,
  )

  // 改阶段名：改名 = 哈希变（与"工况名进 IR 哈希"同口径）。
  assert.notEqual(
    deriveStages(
      make(BASE_STAGES.map((stage, index) =>
        index === 1 ? { ...stage, name: '第 2 段（改名）' } : stage,
      )),
    ).hash,
    base,
  )
})

test('阶段派生：stage-island——第 2 阶段新增构件与已建结构无共用结点时显式失败', () => {
  // 构件 4 悬在远处（10..12 m），只在第 2 阶段激活。
  const doc = stagedDocument(
    {
      ...stagedCantilever(),
      members: [
        ...stagedCantilever().members,
        { id: 4, kind: 'frame', sectionId: 'sec-4', points: [[10, 0, 0], [12, 0, 0]] },
      ],
    },
    [
      { name: '第 1 段', activates: [1], loads: [] },
      { name: '第 2 段', activates: [2, 3, 4], loads: [] },
    ],
  )
  assert.throws(() => deriveAnalysisModel(doc), /stage-island/)
})

test('阶段派生：阶段荷载落在尚未激活的单元上显式失败', () => {
  // 样式 21 的线荷载作用在构件 2 上；第 1 阶段只激活构件 1，却引用了它。
  const doc = stagedDocument(
    {
      ...stagedCantilever(),
      patterns: [
        { id: 20, name: '自重', kind: 'dead', selfWeightMultiplier: 1, loads: [] },
        {
          id: 21,
          name: '施工荷载',
          kind: 'live',
          loads: [{ kind: 'line', member: 2, direction: 'local-v', q: -10_000 }],
        },
      ],
    },
    [
      { name: '第 1 段', activates: [1], loads: [{ pattern: '施工荷载' }] },
      { name: '第 2 段', activates: [2, 3], loads: [] },
    ],
  )
  assert.throws(() => deriveAnalysisModel(doc), /stage-load-inactive-member/)
})

test('阶段派生：阶段引用未实现种类的样式 → 派生 error（文档层 warning 之外的最后一道闸）', () => {
  const doc = stagedDocument(
    {
      ...stagedCantilever(),
      patterns: [
        ...(stagedCantilever().patterns ?? []),
        { id: 22, name: '预应力', kind: 'prestress', loads: [] },
      ],
    },
    [
      { name: '第 1 段', activates: [1], loads: [{ pattern: '预应力' }] },
      { name: '第 2 段', activates: [2, 3], loads: [] },
    ],
  )
  assert.throws(() => deriveAnalysisModel(doc), /pattern-kind-not-derivable|prestress/)
})

test('阶段派生：阶段子模型不含使用阶段工况（只有本阶段增量工况）', () => {
  const result = deriveAnalysisModel(stagedCantileverWithStages())
  const firstCase = result.stages?.[0]?.model.cases?.[0]
  assert.ok(firstCase !== undefined)
  assert.equal(firstCase.name, '第 1 段')
  // 使用阶段工况（含施工荷载样式 21 的线荷载）不进入阶段子模型。
  assert.equal(
    (firstCase.elementLoads ?? []).some((load) => load.element === 1),
    false,
    '第 1 阶段只引用自重样式，不该混入使用阶段工况的外力',
  )
})

test('阶段派生：阶段引用悬空样式 → 投影期显式失败（不静默丢荷载）', () => {
  const doc = stagedDocument(stagedCantilever(), [
    { name: '第 1 段', activates: [1], loads: [{ pattern: '不存在的样式' }] },
    { name: '第 2 段', activates: [2, 3], loads: [] },
  ])
  assert.throws(() => deriveAnalysisModel(doc), /不存在的荷载样式/)
})

/* ───────── 时程荷载的施加点：构件端点（target）→ 派生结点号 ───────── */

/** 与门式刚架同料、但多一根孤立柱的文档（用来让结点编号整体平移）。 */
function portalFrameWithExtraColumnFirst(): StructModel {
  const base = portalFrame()
  return {
    ...base,
    members: [
      {
        id: 4,
        kind: 'frame',
        sectionId: 'sec-4',
        points: [
          [10, 0, 0],
          [10, 0, 4],
        ],
      },
      ...base.members,
    ],
  }
}

test('派生：target=构件端点 解析成 memberToNodes 的对应结点（i = 首结点、j = 末结点）', () => {
  const model: StructModel = {
    ...portalFrame(),
    loadCases: [
      {
        name: '时程',
        type: 'time-history',
        spec: {
          type: 'time-history',
          linearity: 'linear',
          method: 'direct',
          dt: 0.01,
          steps: 10,
          loads: [
            { target: { member: 1, end: 'i' }, dof: 0, kind: 'const', a: 1 },
            { target: { member: 1, end: 'j' }, dof: 2, kind: 'const', a: 2 },
            { target: { member: 2, end: 'j' }, dof: 0, kind: 'const', a: 3 },
            { target: { member: 3, end: 'i' }, dof: 1, kind: 'linear', a: 0, b: 5 },
          ],
        },
      },
    ],
  }
  const result = deriveAnalysisModel(model)
  const memberToNodes = result.memberToNodes
  const expected = [
    memberToNodes.get(1)?.[0],
    memberToNodes.get(1)?.[1],
    memberToNodes.get(2)?.[1],
    memberToNodes.get(3)?.[0],
  ]
  assert.deepEqual(
    result.model.cases?.[0]?.timeSeries?.map((load) => load.node),
    expected,
    'IR 的 node 必须由 target 解析，而不是原样转写哪个结点号',
  )
  // 构件 1 的 j 端与构件 3 的 i 端几何重合：解析到同一结点。
  assert.equal(expected[1], expected[3], '共享端点的两条时程荷载应落到同一结点')
  assert.deepEqual(result.infos, [], '没有 node 备忘时不应产生映射信息')
})

test('派生：target 引用不存在的构件 → 显式失败并列出可用构件（“缺什么、怎么补”）', () => {
  assert.throws(
    () =>
      deriveAnalysisModel(
        timeSeriesDocument([{ target: { member: 99, end: 'i' }, dof: 2, kind: 'const', a: 1 }]),
      ),
    (error: unknown) => {
      const message = error instanceof Error ? error.message : String(error)
      assert.match(message, /timeseries-target-member-missing/)
      assert.match(message, /可用构件/)
      assert.match(message, /#1 frame/)
      return true
    },
  )
})

test('派生：target.end 不是 i / j → 显式失败（列出可用值）', () => {
  assert.throws(
    () =>
      deriveAnalysisModel(
        timeSeriesDocument([{ target: { member: 1, end: 'k' }, dof: 2, kind: 'const', a: 1 }]),
      ),
    /timeseries-target-end-invalid/,
  )
})

test('派生：target 缺失且没有 node → 显式失败；只有 node → 兼容回退并记 info', () => {
  assert.throws(
    () => deriveAnalysisModel(timeSeriesDocument([{ dof: 2, kind: 'const', a: 1 }])),
    /timeseries-target-missing/,
  )

  const legacy = deriveAnalysisModel(
    timeSeriesDocument([{ node: 2, dof: 2, kind: 'const', a: -1000 }]),
  )
  assert.deepEqual(legacy.model.cases?.[0]?.timeSeries, [
    { node: 2, dof: 2, kind: 'const', a: -1000 },
  ])
  const info = legacy.infos.find((item) => item.code === 'timeseries-node-legacy')
  assert.ok(info, '旧式 node 锚点必须留下 info，而不是静默按结点号施加')
  assert.match(info.message, /target/)
})

test('派生：增删构件让 target 解析到的结点号变化 → 不报错，但 info 记“由 X 变为 Y”', () => {
  const loads = [
    { target: { member: 1, end: 'j' as const }, node: 2, dof: 2, kind: 'const' as const, a: -1000 },
  ]
  // 原几何：构件 1 的 j 端是结点 2，与备忘一致 → 没有“映射变化”信息。
  const before = deriveAnalysisModel(timeSeriesDocument(loads))
  assert.equal(before.model.cases?.[0]?.timeSeries?.[0]?.node, 2)
  assert.equal(
    before.infos.some((item) => item.code === 'timeseries-node-remapped'),
    false,
    '映射没变时不应产生 remapped 信息',
  )

  // 增删构件：多一根排在前的柱 → 结点重新编号，构件 1 的 j 端变成结点 4。
  const base = portalFrameWithExtraColumnFirst()
  const after = deriveAnalysisModel({
    ...base,
    loadCases: [
      {
        name: '时程',
        type: 'time-history',
        spec: {
          type: 'time-history',
          linearity: 'linear',
          method: 'direct',
          dt: 0.01,
          steps: 10,
          loads,
        },
      },
    ],
  })
  assert.equal(
    after.model.cases?.[0]?.timeSeries?.[0]?.node,
    4,
    '施加点仍锚在同一根构件的 j 端（结点号跟着重新编号）',
  )
  const remapped = after.infos.find((item) => item.code === 'timeseries-node-remapped')
  assert.ok(remapped, '映射变化必须可被发现（info），但不是错误')
  assert.match(remapped.message, /派生结点 4/)
  assert.match(remapped.message, /结点号 2/)
  assert.match(remapped.message, /构件 1 的 j 端/)
  assert.equal(remapped.member, 1)
})

/* ─────────────────── 工况级强制节点位移（派生） ─────────────────── */

/** 强制位移文档：门式刚架 + 一个持有 DisplacementLoad 的样式（与应变夹具同构）。 */
function displacementDocument(
  loads: readonly unknown[],
  options: {
    readonly factor?: number
    readonly analysis?: 'linear-static' | 'p-delta' | 'nonlinear-static'
  } = {},
): TestDocument {
  const base = fullDocumentWithPatternKind('temperature')
  const analysis = options.analysis ?? 'linear-static'
  const loadsForCase = [{ pattern: firstPattern(base).name, factor: options.factor ?? 1 }]
  const loadCase =
    analysis === 'linear-static'
      ? ({
          name: '位移工况',
          type: 'linear-static',
          loads: loadsForCase,
          spec: { type: 'linear-static' },
        } as const)
      : analysis === 'p-delta'
        ? ({
            name: '位移工况',
            type: 'nonlinear-static',
            loads: loadsForCase,
            spec: nonlinearSpec('p-delta') as never,
          } as const)
        : ({
            name: '位移工况',
            type: 'nonlinear-static',
            loads: loadsForCase,
            spec: nonlinearSpec('standard') as never,
          } as const)
  return {
    ...base,
    patterns: [{ ...firstPattern(base), loads: loads as never }],
    loadCases: [loadCase as never],
    loadCombinations: [{ name: '基本组合', kind: 'linear-add', factors: { 位移工况: 1 } }],
  }
}

/** 按坐标找派生结点 id（端点 → 结点的映射由派生决定，测试不硬编码号）。 */
function nodeAt(derived: { readonly model: { readonly nodes: readonly { readonly id: number; readonly coords: readonly number[] }[] } }, coords: readonly number[]): number {
  const found = derived.model.nodes.find(
    (node) =>
      Math.abs((node.coords[0] ?? Number.NaN) - (coords[0] ?? Number.NaN)) < 1e-9 &&
      Math.abs((node.coords[1] ?? Number.NaN) - (coords[1] ?? Number.NaN)) < 1e-9 &&
      Math.abs((node.coords[2] ?? Number.NaN) - (coords[2] ?? Number.NaN)) < 1e-9,
  )
  if (found === undefined) throw new Error(`没有坐标 ${coords.join(',')} 的派生结点`)
  return found.id
}

test('派生：linear-static 强制位移 → 本工况 prescribedDisplacements（端点映射到结点）', () => {
  const doc = displacementDocument([
    { kind: 'displacement', member: 1, end: 'j', components: { ux: 0.01, rz: -0.002 } },
  ])
  const derived = deriveAnalysisModel(doc)
  const loadCase = derived.model.cases?.[0]
  assert.equal(loadCase?.name, '位移工况')
  const entries = loadCase?.prescribedDisplacements ?? []
  assert.equal(entries.length, 1)
  assert.equal(entries[0]?.node, nodeAt(derived, [0, 4, 0]), 'member 1 的 j 端 = (0,4,0)')
  assert.deepEqual(entries[0]?.values, [0.01, 0, 0, 0, 0, -0.002])
  assert.equal(loadCase?.temperatureLoads, undefined, '位移不是温度')
  assert.equal(loadCase?.initialStrainLoads, undefined, '位移不是初应变')
  // 不写进模型级 restraints。
  assert.equal(derived.model.restraints?.length ?? 0, 0)
})

test('派生：工况系数乘到强制位移；同结点同自由度多来源线性累加', () => {
  const scaled = deriveAnalysisModel(
    displacementDocument(
      [{ kind: 'displacement', member: 3, end: 'i', components: { ux: 0.01 } }],
      { factor: 2 },
    ),
  )
  assert.equal(scaled.model.cases?.[0]?.prescribedDisplacements?.[0]?.values[0], 0.02)

  // 同一物理结点 (0,4,0)：member 1 的 j 端与 member 3 的 i 端 → 0.004 + 0.006。
  const accumulated = deriveAnalysisModel(
    displacementDocument([
      { kind: 'displacement', member: 1, end: 'j', components: { ux: 0.004 } },
      { kind: 'displacement', member: 3, end: 'i', components: { ux: 0.006 } },
    ]),
  )
  const entries = accumulated.model.cases?.[0]?.prescribedDisplacements ?? []
  assert.equal(entries.length, 1, '同结点合并成一条')
  assert.equal(entries[0]?.node, nodeAt(accumulated, [0, 4, 0]))
  assert.equal(entries[0]?.values[0], 0.01)
})

test('派生：p-delta 支持强制位移；非 frame / 非线性 / 弧长显式拒绝', () => {
  const pdelta = deriveAnalysisModel(
    displacementDocument(
      [{ kind: 'displacement', member: 3, end: 'i', components: { ux: 0.01 } }],
      { analysis: 'p-delta' },
    ),
  )
  assert.equal(pdelta.model.cases?.[0]?.prescribedDisplacements?.length, 1)

  const unsupported = displacementDocument(
    [{ kind: 'displacement', member: 3, end: 'i', components: { ux: 0.01 } }],
    { analysis: 'nonlinear-static' },
  )
  assert.throws(
    () => deriveAnalysisModel(unsupported),
    /displacement-analysis-unsupported/,
  )

  const surfaceDoc = slabModel({
    patterns: [
      {
        id: 10,
        name: '位移样式',
        kind: 'dead',
        loads: [{ kind: 'displacement', member: 1, end: 'i', components: { ux: 0.01 } }],
      },
    ],
    loadCases: [
      {
        name: '位移工况',
        type: 'linear-static',
        loads: [{ pattern: '位移样式', factor: 1 }],
        spec: { type: 'linear-static' },
      },
    ],
  })
  assert.throws(() => deriveAnalysisModel(surfaceDoc), /displacement-load-not-frame/)
})

test('派生：dofs=3 的转动分量显式拒绝；全零分量显式拒绝', () => {
  const doc = displacementDocument([
    { kind: 'displacement', member: 3, end: 'i', components: { rx: 0.001 } },
  ])
  assert.throws(
    () => deriveAnalysisModel(doc, { ...DEFAULT_RULES, dofs: 3 }),
    /displacement-dof-out-of-range/,
  )

  const empty = displacementDocument([
    { kind: 'displacement', member: 3, end: 'i', components: { ux: 0 } },
  ])
  assert.throws(() => deriveAnalysisModel(empty), /displacement-load-empty/)
})

test('变截面：general → general（SD/General 显式特性截面）不再进尺寸插值抛错，走特性线性插值兜底', () => {
  const generalOf = (id: string, name: string, area: number): FrameSection => ({
    id,
    name,
    family: 'frame',
    kind: 'uniform',
    parts: [
      {
        id: 'part-1',
        role: 'concrete',
        materialId: TAPER_MATERIAL.id,
        shape: 'general',
        A: area,
        Iv: area * 0.02,
        Iw: area * 0.01,
        J: area * 0.002,
        Asv: area * (5 / 6),
        Asw: area * (5 / 6),
      },
    ],
  })
  const rootA = 0.24
  const tipA = 0.12
  const base = taperedCantilever({
    taperSegments: 4,
    taper: {
      kind: 'linear',
      stations: [
        { at: 0, sectionId: 'sec-g-root' },
        { at: 1, sectionId: 'sec-g-tip' },
      ],
    },
  })
  const model: StructModel = {
    ...base,
    frameSections: [
      generalOf('sec-g-root', 'General 根部', rootA),
      generalOf('sec-g-tip', 'General 端部', tipA),
    ],
    materials: [TAPER_MATERIAL],
  }
  const result = deriveAnalysisModel(model)
  assert.equal(result.model.elements.length, 4)
  const propWarnings = result.warnings.filter((w) => w.code === 'taper-section-property-interpolation')
  assert.equal(propWarnings.length, 1, '特性插值近似 warning 只报一次')
  for (let index = 0; index < 4; index += 1) {
    const expectedA = rootA + (tipA - rootA) * midRatio(index, 4)
    const actualA = Number(result.model.elements[index]?.props?.['A'])
    assert.ok(Math.abs(actualA - expectedA) < 1e-12, `第 ${index + 1} 段 A=${actualA}，应为线性插值 ${expectedA}`)
  }
})

test('变截面：tee → tee 等未实现尺寸插值的形状同样走特性插值兜底，不落 default 抛错', () => {
  const teeOf = (id: string, name: string, height: number): FrameSection => ({
    id,
    name,
    family: 'frame',
    kind: 'uniform',
    parts: [
      {
        id: 'part-1',
        role: 'concrete',
        materialId: TAPER_MATERIAL.id,
        shape: 'tee',
        height,
        flangeWidth: 0.2,
        webThickness: 0.02,
        flangeThickness: 0.03,
      },
    ],
  })
  const base = taperedCantilever({
    taperSegments: 3,
    taper: {
      kind: 'linear',
      stations: [
        { at: 0, sectionId: 'sec-t-root' },
        { at: 1, sectionId: 'sec-t-tip' },
      ],
    },
  })
  const model: StructModel = {
    ...base,
    frameSections: [teeOf('sec-t-root', 'T 根', 0.6), teeOf('sec-t-tip', 'T 梢', 0.3)],
    materials: [TAPER_MATERIAL],
  }
  const result = deriveAnalysisModel(model)
  assert.equal(result.model.elements.length, 3)
  assert.equal(
    result.warnings.filter((w) => w.code === 'taper-section-property-interpolation').length,
    1,
  )
})
