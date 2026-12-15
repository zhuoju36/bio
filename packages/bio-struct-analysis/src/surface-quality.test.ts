/**
 * 面几何质量标准的**单一来源**测试（P287）。
 *
 * 钉住三件事：
 *  1. 判据是单位法向方向余弦 `|e1·e3|`，不是离面距离；距离只做可读换算；
 *  2. 阈值：建模 5e-10 < 派生 / 求解 1e-9（模型略严，一方向不变式）；
 *  3. 文档校验 / IR 校验与同一模块的边界结论：4e-10 全放行、6e-10 只在
 *     建模层被拒（校验 warning、派生 / 内核仍通过）、1.1e-9 纯板膜在
 *     校验 / 派生 / 内核都拒绝、完整壳只 warning。
 *
 * 轴对齐 1 m 方板只把第 4 个角点抬起 h（米），则
 * `e3 = normalize((p3−p1)×(p4−p2)) = (h,−h,2)/√(2h²+4)`、`e1 = (1,0,0)`，
 * 因此 `|e1·e3| = h/2`（h ≪ 1 时 `√(4+2h²)` 舍入到 2）。取 h = 2×目标余弦。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { encodeIfcGuid } from '@building-in-one/bio-core'

import { CONVENTIONS, FORMAT_VERSION_COORDINATE } from './document.ts'
import type { ProjectDocument, SurfaceCorners } from './document.ts'
import {
  PLATE4_ELEMENT_TYPE,
  SHELL4_ELEMENT_TYPE,
  ElementTypeRegistry,
} from './element-types.ts'
import type { AnalysisModel } from './model.ts'
import {
  SURFACE_MAX_EDGE_LENGTH_RATIO,
  SURFACE_MODELING_PLANARITY_TOLERANCE,
  SURFACE_SHELL_WARNING_PLANARITY_TOLERANCE,
  SURFACE_SOLVER_PLANARITY_TOLERANCE,
  describeSurfacePlanarity,
  inspectSurface,
  surfacePlanarity,
  surfacePlanarityExceedsModelingTolerance,
  surfacePlanarityExceedsSolverTolerance,
} from './surface-quality.ts'
import type { SurfacePoint } from './surface-quality.ts'
import { validateAnalysisModel } from './validate.ts'
import { validateProjectDocument } from './validate-document.ts'
import { StructSpecializationRegistry } from './specialization.ts'

const GUID = encodeIfcGuid('00000000-0000-4000-8000-000000000287') as ProjectDocument['guid']

/** 1 m 方板，第 4 个角点抬起 `height`（米）；`|e1·e3| = height / 2`。 */
function quad(height: number): readonly [SurfacePoint, SurfacePoint, SurfacePoint, SurfacePoint] {
  return [
    [0, 0, 0],
    [1, 0, 0],
    [1, 1, 0],
    [0, 1, height],
  ]
}

/** 自交四边形（"蝴蝶结"，全平面）：非相邻边相交，Newell 面积非零。 */
const BOWTIE: readonly [SurfacePoint, SurfacePoint, SurfacePoint, SurfacePoint] = [
  [0, 0, 0],
  [4, 4, 0],
  [4, 0, 0],
  [0, 2, 0],
]

function surfaceDocument(
  behavior: 'shell' | 'plate' | 'membrane' | 'none',
  corners: readonly SurfacePoint[],
): ProjectDocument {
  const points = [corners[0], corners[2]] as const
  return {
    formatVersion: FORMAT_VERSION_COORDINATE,
    guid: GUID,
    name: `面质量 ${behavior}`,
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 20,
    members: [
      {
        id: 1,
        kind: 'surface',
        points: [points[0]!, points[1]!],
        corners: corners as unknown as SurfaceCorners,
        sectionId: 11,
        materialId: 1,
        surface: { behavior },
      },
    ],
    frameSections: [],
    surfaceSections: [{ id: 11, name: '板 t=200', params: { thickness: 0.2 } }],
    materials: [{ id: 1, name: 'C30', kind: 'concrete', E: 3e10, nu: 0.2, density: 2500 }],
    groups: [],
    supports: [],
    patterns: [],
    loadCases: [],
    loadCombinations: [],
    analysisConfig: {
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: false, slabInplaneStiffness: true },
    },
  }
}

function registries(): {
  readonly specializations: StructSpecializationRegistry
} {
  return { specializations: new StructSpecializationRegistry() }
}

function documentIssueCodes(document: ProjectDocument): readonly string[] {
  return validateProjectDocument(document, registries()).issues.map((issue) => issue.code)
}

function documentIssues(document: ProjectDocument) {
  return validateProjectDocument(document, registries()).issues
}

function registry(): ElementTypeRegistry {
  const types = new ElementTypeRegistry()
  types.register(PLATE4_ELEMENT_TYPE)
  types.register(SHELL4_ELEMENT_TYPE)
  return types
}

function surfaceModel(
  type: 'plate4' | 'shell4',
  corners: readonly SurfacePoint[],
): AnalysisModel {
  return {
    dofs: 6,
    nodes: corners.map((coords, index) => ({ id: index + 1, coords })),
    elements: [
      {
        id: 1,
        type,
        nodes: [1, 2, 3, 4],
        props: { E: 3e10, nu: 0.2, thickness: 0.2 },
      },
    ],
    cases: [{ name: '恒载', type: 'linear-static', spec: { type: 'linear-static' } }],
  }
}

function irIssueCodes(model: AnalysisModel): readonly string[] {
  return validateAnalysisModel(model, registry()).issues.map((issue) => issue.code)
}

test('阈值：建模 5e-10 略严于派生 / 求解 1e-9；壳 warning 与派生同口径', () => {
  assert.equal(SURFACE_MODELING_PLANARITY_TOLERANCE, 5e-10)
  assert.equal(SURFACE_SOLVER_PLANARITY_TOLERANCE, 1e-9)
  assert.ok(
    SURFACE_MODELING_PLANARITY_TOLERANCE < SURFACE_SOLVER_PLANARITY_TOLERANCE,
    '建模阈值必须比求解更严（一方向不变式：建模接受 ⇒ 派生 / 内核接受）',
  )
  assert.equal(SURFACE_SHELL_WARNING_PLANARITY_TOLERANCE, SURFACE_SOLVER_PLANARITY_TOLERANCE)
})

test('平面度：判据是 |e1·e3|，距离只做可读换算；严格平面 = 0', () => {
  const flat = surfacePlanarity(quad(0))
  assert.ok(flat)
  assert.equal(flat.cosine, 0)
  assert.equal(flat.edgeLength, 1)
  assert.equal(flat.offPlaneDistance, 0)

  const warped = surfacePlanarity(quad(8e-10))
  assert.ok(warped)
  assert.equal(warped.cosine, 4e-10, 'h = 8e-10 → |e1·e3| = h/2 = 4e-10')
  assert.equal(warped.offPlaneDistance, 4e-10, '1 m 边：离面距离 = 余弦 × 边长')
  const text = describeSurfacePlanarity(warped)
  assert.match(text, /\|e1·e3\|/)
  assert.match(text, /离面距离/)
  assert.match(text, /4e-10/)
  assert.equal(surfacePlanarityExceedsModelingTolerance(warped), false)
  assert.equal(surfacePlanarityExceedsSolverTolerance(warped), false)
})

test('平面度：全共线时算不出法向，返回 undefined（由病态判定接手）', () => {
  assert.equal(
    surfacePlanarity([[0, 0, 0], [1, 0, 0], [2, 0, 0], [3, 0, 0]]),
    undefined,
  )
  // 重复点本身不影响法向（1→2 边仍非零），由 `duplicate-corners` 病态拦下。
  assert.equal(
    inspectSurface([[0, 0, 0], [1, 0, 0], [1, 0, 0], [0, 1, 0]]).fatal,
    true,
  )
})

test('病态：重复点（含对角）/ 共线 / 零面积 / 自交都是 error；正常方板干净', () => {
  const clean = inspectSurface(quad(0))
  assert.deepEqual(clean.pathologies, [])
  assert.equal(clean.fatal, false)

  const duplicate = inspectSurface([[0, 0, 0], [1, 0, 0], [1, 0, 0], [0, 1, 0]])
  assert.equal(duplicate.fatal, true)
  assert.ok(duplicate.pathologies.some((entry) => entry.code === 'duplicate-corners'))

  // 对角重复（非相邻）也必须抓住：派生会把两点合并成同一结点。
  const diagonal = inspectSurface([[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 0, 0]])
  assert.ok(diagonal.pathologies.some((entry) => entry.code === 'duplicate-corners'))

  const collinear = inspectSurface([[0, 0, 0], [1, 0, 0], [2, 0, 0], [3, 0, 0]])
  assert.ok(collinear.pathologies.some((entry) => entry.code === 'degenerate-area'))

  const bowtie = inspectSurface(BOWTIE)
  assert.ok(bowtie.pathologies.some((entry) => entry.code === 'self-intersecting'))
})

test('病态提示（warning，不阻断）：极端内角 / 边长比给可解释默认', () => {
  // 尖角：p2 附近两条边一步之遥，夹角 < 1°；同时边长比也超 1e4。
  const sliver = inspectSurface([
    [0, 0, 0],
    [10, 0, 0],
    [10, 0.0001, 0],
    [5, 0.0002, 0],
  ])
  assert.equal(sliver.fatal, false)
  assert.ok(sliver.pathologies.some((entry) => entry.code === 'extreme-corner-angle'))
  assert.ok(sliver.pathologies.some((entry) => entry.code === 'extreme-edge-ratio'))
  assert.ok(sliver.measure.edgeLengthRatio > SURFACE_MAX_EDGE_LENGTH_RATIO)
  for (const entry of sliver.pathologies) {
    assert.equal(entry.severity, 'warning')
  }
  const angle = sliver.pathologies.find((entry) => entry.code === 'extreme-corner-angle')
  assert.match(angle?.message ?? '', /°/u)
  // 正常方板不报提示级问题（默认阈值不误伤合法模型）。
  assert.equal(inspectSurface(quad(0)).pathologies.length, 0)
})

test('文档：4e-10 纯板干净；6e-10 warning；1.1e-9 error（与派生 / 内核同界）', () => {
  const ok = surfaceDocument('plate', quad(8e-10))
  assert.deepEqual(documentIssueCodes(ok), [], '建模容差内（4e-10）不应有任何 corners 问题')
  assert.equal(validateProjectDocument(ok, registries()).ok, true)

  const boundary = surfaceDocument('plate', quad(1.2e-9))
  const warning = documentIssues(boundary).find(
    (issue) => issue.code === 'member-corners-non-planar',
  )
  assert.equal(warning?.severity, 'warning', '6e-10 超建模容差但仍在求解容差内')
  assert.match(warning?.message ?? '', /5e-10/)
  assert.match(warning?.message ?? '', /1e-9/)
  assert.match(warning?.message ?? '', /既有模型仍可打开/)
  assert.equal(validateProjectDocument(boundary, registries()).ok, true)

  const over = surfaceDocument('plate', quad(2.2e-9))
  const error = documentIssues(over).find((issue) => issue.code === 'member-corners-non-planar')
  assert.equal(error?.severity, 'error', '1.1e-9 超纯板膜求解上限：必须 error')
  assert.match(error?.message ?? '', /INCLINED_SURFACE_NOT_SUPPORTED/)
  assert.match(error?.message ?? '', /surface-warped-unsupported/)
  assert.equal(validateProjectDocument(over, registries()).ok, false)
})

test('文档：完整壳仍只 warning（既有导入的翘曲壳可打开）；6e-10 不告警', () => {
  const near = surfaceDocument('shell', quad(1.2e-9))
  assert.equal(
    documentIssueCodes(near).includes('member-corners-non-planar'),
    false,
    '6e-10 未到壳 warning 阈值（1e-9，与派生同口径）',
  )

  // 0.5 m 翘曲的既有壳：内核会投影抹平，文档只 warning、文档仍自洽（可打开）。
  const legacy = surfaceDocument('shell', [
    [0, 0, 0],
    [1, 0, 0],
    [1, 1, 0.5],
    [0, 1, 0],
  ])
  const warning = documentIssues(legacy).find(
    (issue) => issue.code === 'member-corners-non-planar',
  )
  assert.equal(warning?.severity, 'warning')
  assert.match(warning?.message ?? '', /不共面/)
  assert.match(warning?.message ?? '', /投影/)
  assert.equal(validateProjectDocument(legacy, registries()).ok, true, 'warning 不阻断打开')

  // 同一块几何改成纯板：文档层直接 error（求解必然失败，不该等点"运行分析"）。
  const plateLegacy = surfaceDocument('plate', legacy.members[0]!.corners as never)
  const plateError = documentIssues(plateLegacy).find(
    (issue) => issue.code === 'member-corners-non-planar',
  )
  assert.equal(plateError?.severity, 'error')
})

test('文档：自交四边形是 error（与编辑入口 / 派生同码）', () => {
  const bowtie = surfaceDocument('shell', BOWTIE)
  const issue = documentIssues(bowtie).find(
    (candidate) => candidate.code === 'member-corners-self-intersecting',
  )
  assert.equal(issue?.severity, 'error')
  assert.equal(validateProjectDocument(bowtie, registries()).ok, false)
})

test('IR：4e-10 / 6e-10 纯板通过；1.1e-9 显式拒绝；壳在 1.1e-9 仍通过', () => {
  for (const height of [8e-10, 1.2e-9]) {
    assert.deepEqual(
      irIssueCodes(surfaceModel('plate4', quad(height))),
      [],
      `|e1·e3| = ${height / 2} 在求解容差内，IR 不应报错`,
    )
  }
  const warped = irIssueCodes(surfaceModel('plate4', quad(2.2e-9)))
  assert.ok(warped.includes('surface-warped-unsupported'))

  assert.deepEqual(
    irIssueCodes(surfaceModel('shell4', quad(2.2e-9))),
    [],
    '完整壳允许投影，IR 不拦平面度',
  )
})

test('IR：重复点让 1→2 边为零时仍报 surface-orientation-degenerate（内核会报）', () => {
  const model: AnalysisModel = {
    dofs: 6,
    nodes: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [0, 0, 0] },
      { id: 3, coords: [1, 1, 0] },
      { id: 4, coords: [0, 1, 0] },
    ],
    elements: [
      {
        id: 1,
        type: 'plate4',
        nodes: [1, 2, 3, 4],
        props: { E: 3e10, nu: 0.2, thickness: 0.2 },
      },
    ],
    cases: [{ name: '恒载', type: 'linear-static', spec: { type: 'linear-static' } }],
  }
  assert.ok(irIssueCodes(model).includes('surface-orientation-degenerate'))
})

test('IR：自交四边形显式拒绝（内核会算，但 Q4 Jacobian 变号）', () => {
  assert.ok(irIssueCodes(surfaceModel('plate4', BOWTIE)).includes('surface-self-intersecting'))
})
