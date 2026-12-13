/**
 * 一等轴线对象的**文档契约测试**（ADR-0070 M0）。
 *
 * 钉住四件事：
 *  1. 六种曲线（line / polyline / arc / ellipse / nurbs-curve / polycurve）都能
 *     作为轴线打开；缺省 `axes` / 空数组合法（旧 v8 文档零迁移）；
 *  2. 四个稳定错误码各有一条用例，且错误信息带 `axis[<i>]` 下标；
 *  3. 校验失败 → 整份文档被拒（与 joints / members 同一条打开路径），不静默丢弃；
 *  4. 保存 → 重新打开逐字段 deepEqual（含 `nextAxisId`）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { encodeIfcGuid } from '@building-in-one/bio-core'
import type { GeoCurveShape } from '@building-in-one/bio-geo'

import { CONVENTIONS, FORMAT_VERSION_V8 } from './document.ts'
import type {
  FrameSection,
  ProjectDocumentV8,
  StructAxis,
  StructMaterial,
} from './document.ts'
import { AXIS_CURVE_KINDS, nextAxisIdOf, validateAxes } from './axis.ts'
import { validateDocumentForOpen, validateProjectDocumentV8 } from './validate-document.ts'

const GUID = encodeIfcGuid('00000000-0000-4000-8000-000000000070')

const C30: StructMaterial = {
  id: 'mat-1',
  name: 'C30',
  kind: 'concrete',
  elastic: { E: 3e7, nu: 0.2, density: 25 },
}

const SECTION: FrameSection = {
  id: 'sec-1',
  name: '300×600',
  family: 'frame',
  kind: 'uniform',
  parts: [{ id: 'part-1', role: 'concrete', materialId: 'mat-1', shape: 'rect', width: 0.3, height: 0.6 }],
}

/** 最小合法 v8 文档：一根梁 + 一条材料 + 一条截面；轴线字段按需附加。 */
function document(
  overrides: { readonly axes?: readonly StructAxis[]; readonly nextAxisId?: number } = {},
): ProjectDocumentV8 {
  return {
    formatVersion: FORMAT_VERSION_V8,
    guid: GUID,
    name: '轴线文档',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 2,
    nextJointId: 3,
    joints: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [6, 0, 0] },
    ],
    members: [{ id: 1, kind: 'frame', joints: [1, 2], sectionId: 'sec-1' }],
    frameSections: [SECTION],
    surfaceSections: [],
    solidSections: [],
    cableSections: [],
    materials: [C30],
    groups: [],
    patterns: [],
    loadCases: [],
    loadCombinations: [],
    analysisConfig: {
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    },
    ...(overrides.axes === undefined ? {} : { axes: overrides.axes }),
    ...(overrides.nextAxisId === undefined ? {} : { nextAxisId: overrides.nextAxisId }),
  }
}

/** 六种曲线的合法样例（与三维建模逐项一致）。 */
const CURVES: Readonly<Record<string, GeoCurveShape>> = {
  line: {
    kind: 'line',
    start: [0, 0, 0],
    end: [6, 0, 0],
  },
  polyline: {
    kind: 'polyline',
    vertices: [
      [0, 0, 0],
      [6, 0, 0],
      [6, 4, 0],
    ],
    closed: true,
  },
  arc: {
    kind: 'arc',
    center: [0, 0, 0],
    normal: [0, 0, 1],
    radius: 3,
    startAngle: 0,
    endAngle: Math.PI / 2,
  },
  ellipse: {
    kind: 'ellipse',
    center: [0, 0, 0],
    normal: [0, 0, 1],
    xAxis: [1, 0, 0],
    majorRadius: 5,
    minorRadius: 3,
    startAngle: 0,
    endAngle: 2 * Math.PI,
  },
  'nurbs-curve': {
    kind: 'nurbs-curve',
    degree: 2,
    controlPoints: [
      [0, 0, 0],
      [3, 3, 0],
      [6, 0, 0],
    ],
    knots: [0, 1],
    multiplicities: [3, 3],
    periodic: false,
  },
  polycurve: {
    kind: 'polycurve',
    segments: [
      { kind: 'line', start: [0, 0, 0], end: [6, 0, 0] },
      {
        kind: 'arc',
        center: [6, 0, 0],
        normal: [0, 0, 1],
        radius: 2,
        startAngle: 0,
        endAngle: Math.PI / 2,
      },
    ],
    continuity: 'g0',
    closed: false,
  },
}

function codesOf(doc: ProjectDocumentV8): readonly string[] {
  return validateProjectDocumentV8(doc).issues.map((issue) => issue.code)
}

function axisDocument(axes: readonly StructAxis[], nextAxisId?: number): ProjectDocumentV8 {
  return document({ axes, ...(nextAxisId === undefined ? {} : { nextAxisId }) })
}

test('AXIS_CURVE_KINDS 覆盖六种支持形式（与 bio-geo 的 GeoCurveShape 逐项一致）', () => {
  assert.deepEqual([...AXIS_CURVE_KINDS], [
    'line',
    'polyline',
    'arc',
    'ellipse',
    'nurbs-curve',
    'polycurve',
  ])
  for (const kind of Object.keys(CURVES)) {
    assert.ok((AXIS_CURVE_KINDS as readonly string[]).includes(kind), `${kind} 应在白名单里`)
  }
})

for (const [kind, curve] of Object.entries(CURVES)) {
  test(`打开：${kind} 轴线合法（一条轴线，水位线 2）`, () => {
    const doc = axisDocument([{ id: 1, curve }], 2)
    const report = validateProjectDocumentV8(doc)
    assert.deepEqual(codesOf(doc), [], `${kind} 不应有 error，实际 ${JSON.stringify(report.issues)}`)
    assert.equal(report.ok, true)
    // 打开路径（validateDocumentForOpen）与校验器同口径。
    assert.deepEqual(validateDocumentForOpen(doc), [])
  })
}

test('缺省 axes / 空数组都合法（旧 v8 文档零迁移）', () => {
  assert.equal(validateProjectDocumentV8(document()).ok, true, '完全没有 axes 字段')
  assert.equal(validateProjectDocumentV8(document({ axes: [] })).ok, true, 'axes: []')
  assert.equal(
    validateProjectDocumentV8(document({ axes: [], nextAxisId: 1 })).ok,
    true,
    '空轴线 + 初始水位线',
  )
})

test('缺省 nextAxisId 合法，水位线按 max(id)+1 推导', () => {
  const doc = axisDocument([
    { id: 3, curve: CURVES['line'] as GeoCurveShape },
    { id: 7, curve: CURVES['arc'] as GeoCurveShape },
  ])
  assert.equal(validateProjectDocumentV8(doc).ok, true, '没有水位线时正整数 id 合法')
  assert.equal(nextAxisIdOf(doc), 8, '水位线 = 现有最大 id + 1')
})

/* ─────────────────────────── 错误码 ─────────────────────────── */

test('axis-id-invalid：重复 id 拒绝', () => {
  const doc = axisDocument([
    { id: 1, curve: CURVES['line'] as GeoCurveShape },
    { id: 1, curve: CURVES['arc'] as GeoCurveShape },
  ], 3)
  const issues = validateAxes(doc.axes ?? [], doc.nextAxisId)
  const duplicate = issues.find((issue) => issue.code === 'axis-id-invalid')
  assert.ok(duplicate, `应报 axis-id-invalid，实际 ${JSON.stringify(issues)}`)
  assert.match(duplicate.message, /axis\[1\]/, '错误信息带出错条目下标')
  assert.match(duplicate.message, /重复/)
  assert.equal(validateDocumentForOpen(doc).some((issue) => issue.code === 'axis-id-invalid'), true)
})

test('axis-id-invalid：id ≥ nextAxisId 拒绝', () => {
  const doc = axisDocument([{ id: 2, curve: CURVES['line'] as GeoCurveShape }], 2)
  const issue = validateAxes(doc.axes ?? [], doc.nextAxisId)[0]
  assert.equal(issue?.code, 'axis-id-invalid')
  assert.match(issue?.message ?? '', /axis\[0\]/)
  assert.match(issue?.message ?? '', /nextAxisId/)
  assert.equal(validateProjectDocumentV8(doc).ok, false, '整份文档被拒，不是静默丢弃')
})

test('axis-id-invalid：nextAxisId 不是正整数拒绝', () => {
  for (const bad of [0, -1, 1.5, Number.NaN]) {
    const doc = axisDocument([], bad)
    const issue = validateAxes(doc.axes ?? [], doc.nextAxisId)[0]
    assert.equal(issue?.code, 'axis-id-invalid', `nextAxisId=${String(bad)} 应被拒绝`)
    assert.equal(validateProjectDocumentV8(doc).ok, false)
  }
})

test('axis-curve-unsupported：未知 kind 拒绝', () => {
  const curve = { kind: 'spline', start: [0, 0, 0], end: [1, 0, 0] } as unknown as GeoCurveShape
  const doc = axisDocument([{ id: 1, curve }], 2)
  const issue = validateAxes(doc.axes ?? [], doc.nextAxisId)[0]
  assert.equal(issue?.code, 'axis-curve-unsupported')
  assert.match(issue?.message ?? '', /axis\[0\]/)
  assert.match(issue?.message ?? '', /line \/ polyline/)
  assert.equal(validateProjectDocumentV8(doc).ok, false)
})

test('axis-curve-invalid：line 控制点 NaN 拒绝', () => {
  const curve: GeoCurveShape = {
    kind: 'line',
    start: [Number.NaN, 0, 0],
    end: [6, 0, 0],
  }
  const doc = axisDocument([{ id: 1, curve }], 2)
  const issue = validateAxes(doc.axes ?? [], doc.nextAxisId)[0]
  assert.equal(issue?.code, 'axis-curve-invalid')
  assert.match(issue?.message ?? '', /axis\[0\]/)
  assert.match(issue?.message ?? '', /start/)
  assert.equal(validateProjectDocumentV8(doc).ok, false)
})

test('axis-curve-invalid：NURBS 权重 0 拒绝', () => {
  const curve: GeoCurveShape = {
    ...(CURVES['nurbs-curve'] as GeoCurveShape & { kind: 'nurbs-curve' }),
    weights: [1, 0, 1],
  }
  const doc = axisDocument([{ id: 1, curve }], 2)
  const issue = validateAxes(doc.axes ?? [], doc.nextAxisId)[0]
  assert.equal(issue?.code, 'axis-curve-invalid')
  assert.match(issue?.message ?? '', /weights/)
  assert.equal(validateProjectDocumentV8(doc).ok, false)
})

test('axis-curve-invalid：圆弧半径 0 拒绝', () => {
  const curve: GeoCurveShape = {
    ...(CURVES['arc'] as GeoCurveShape & { kind: 'arc' }),
    radius: 0,
  }
  const doc = axisDocument([{ id: 1, curve }], 2)
  const issue = validateAxes(doc.axes ?? [], doc.nextAxisId)[0]
  assert.equal(issue?.code, 'axis-curve-invalid')
  assert.match(issue?.message ?? '', /radius/)
  assert.equal(validateProjectDocumentV8(doc).ok, false)
})

test('axis-curve-invalid：NURBS 节点口径不匹配拒绝', () => {
  const curve: GeoCurveShape = {
    ...(CURVES['nurbs-curve'] as GeoCurveShape & { kind: 'nurbs-curve' }),
    multiplicities: [2, 3],
  }
  const doc = axisDocument([{ id: 1, curve }], 2)
  const issues = validateAxes(doc.axes ?? [], doc.nextAxisId)
  assert.equal(issues[0]?.code, 'axis-curve-invalid')
  assert.match(issues[0]?.message ?? '', /节点口径/)
  assert.equal(validateProjectDocumentV8(doc).ok, false)
})

test('axis-name-invalid：name 非字符串拒绝', () => {
  const axis = { id: 1, name: 42, curve: CURVES['line'] } as unknown as StructAxis
  const doc = axisDocument([axis], 2)
  const issue = validateAxes(doc.axes ?? [], doc.nextAxisId)[0]
  assert.equal(issue?.code, 'axis-name-invalid')
  assert.match(issue?.message ?? '', /axis\[0\]/)
  assert.equal(validateProjectDocumentV8(doc).ok, false)
})

test('整份文档拒绝：坏轴线不会被静默丢弃（error 而非 warning）', () => {
  const doc = axisDocument([
    { id: 1, curve: CURVES['line'] as GeoCurveShape },
    { id: 2, curve: { kind: 'line', start: [0, 0, 0], end: [Number.POSITIVE_INFINITY, 0, 0] } },
  ], 3)
  const report = validateProjectDocumentV8(doc)
  assert.equal(report.ok, false)
  assert.equal(report.issues.some((issue) => issue.severity === 'warning'), false)
  const error = report.issues.find((issue) => issue.code === 'axis-curve-invalid')
  assert.ok(error)
  assert.match(error.message, /axis\[1\]/)
})

/* ─────────────────────── 保存 → 重新打开 ─────────────────────── */

test('保存 → 重新打开：axes 与 nextAxisId 逐字段一致（六种曲线 + NURBS）', () => {
  const axes: readonly StructAxis[] = Object.entries(CURVES).map(([, curve], index) => ({
    id: index + 1,
    name: `轴线 ${String.fromCharCode(65 + index)}`,
    curve,
    visible: index % 2 === 0,
  }))
  const original = axisDocument(axes, axes.length + 1)
  assert.equal(validateProjectDocumentV8(original).ok, true, '原始文档合法')

  // 保存路径就是 `JSON.stringify`（document.json 端点），打开路径是 parse +
  // `validateDocumentForOpen`（document/open 端点）。
  const saved = JSON.stringify(original)
  const reopened = JSON.parse(saved) as ProjectDocumentV8

  assert.deepEqual(validateDocumentForOpen(reopened), [], '重新打开零问题')
  assert.deepEqual(reopened.axes, original.axes, 'axes 逐字段一致')
  assert.equal(reopened.nextAxisId, axes.length + 1, 'nextAxisId 一致')
  assert.deepEqual(reopened, original, '整份文档逐字段一致')

  const nurbs = reopened.axes?.find((axis) => axis.curve.kind === 'nurbs-curve')
  assert.ok(nurbs, 'NURBS 轴线应存在')
  assert.deepEqual(nurbs.curve, CURVES['nurbs-curve'], 'NURBS 曲线逐字段往返')
})

test('保存 → 重新打开：缺省 axes 的旧 v8 文档往返后仍无 axes 字段', () => {
  const original = document()
  const reopened = JSON.parse(JSON.stringify(original)) as ProjectDocumentV8
  assert.equal(Object.hasOwn(reopened, 'axes'), false)
  assert.equal(Object.hasOwn(reopened, 'nextAxisId'), false)
  assert.equal(validateDocumentForOpen(reopened).length, 0)
})
