/**
 * 真 NURBS 曲线文档对象（P206/阶段 B）的契约测试。
 *
 * 锁的是决策点而不是行覆盖率：
 *  - 合法口径与内核 `Geom_BSplineCurve_1` 一致（非周期 sum=poles+degree+1；
 *    周期 sum-mults[0]=poles、首尾重数相等且 ≤ degree）；
 *  - 非法矩阵（次数/极点数/权/节点/重数/重复极点）逐条报 `geo-nurbs-curve-invalid`，
 *    引用缺失/非 point 复用 `geo-ref-*`，畸形输入绝不抛异常；
 *  - 查询：refsOf 含极点、`resolveCurveChain` 解出坐标化 spec、移动极点后坐标跟随；
 *  - trim 接受 nurbs 作 source，offset 不接受（内核无 NURBS 偏移）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  cloneArchDocument,
  curveLength,
  documentBounds,
  findGeoObject,
  nurbsControlPoints,
  parseArchDocument,
  refsOf,
  referrersOf,
  resolveCurveChain,
  sampleCurve,
  validateArchDocument,
} from './index.ts'
import type {
  ArchDocument,
  GeoIssueCode,
  GeoNurbsCurveDef,
  GeoObjectDef,
  LayerDef,
} from './index.ts'

const DEFAULT_LAYER: LayerDef = {
  id: 'ly-1',
  name: '默认图层',
  visible: true,
  locked: false,
  order: 0,
}

/** 非周期二次 NURBS：3 极点、knots [0,1]、mults [3,3]（sum = 3+2+1）。 */
const QUADRATIC: GeoNurbsCurveDef = {
  kind: 'nurbs-curve',
  id: 'cv-1',
  layerId: 'ly-1',
  degree: 2,
  controlPoints: ['pt-1', 'pt-2', 'pt-3'],
  knots: [0, 1],
  multiplicities: [3, 3],
  periodic: false,
}

/** 周期三次 NURBS：8 极点、首尾重数 3（sum-3 = 8）。 */
const PERIODIC: GeoNurbsCurveDef = {
  kind: 'nurbs-curve',
  id: 'cv-2',
  layerId: 'ly-1',
  degree: 3,
  controlPoints: ['pt-1', 'pt-2', 'pt-3', 'pt-4', 'pt-5', 'pt-6', 'pt-7', 'pt-8'],
  knots: [0, 1, 2, 3, 4, 5, 6],
  multiplicities: [3, 1, 1, 1, 1, 1, 3],
  periodic: true,
}

function points(): GeoObjectDef[] {
  return [
    { kind: 'point', id: 'pt-1', layerId: 'ly-1', point: [0, 0, 0] },
    { kind: 'point', id: 'pt-2', layerId: 'ly-1', point: [1, 1, 0] },
    { kind: 'point', id: 'pt-3', layerId: 'ly-1', point: [2, 0, 0] },
    { kind: 'point', id: 'pt-4', layerId: 'ly-1', point: [3, 1, 0] },
    { kind: 'point', id: 'pt-5', layerId: 'ly-1', point: [4, 0, 0] },
    { kind: 'point', id: 'pt-6', layerId: 'ly-1', point: [5, 1, 0] },
    { kind: 'point', id: 'pt-7', layerId: 'ly-1', point: [6, 0, 0] },
    { kind: 'point', id: 'pt-8', layerId: 'ly-1', point: [7, 1, 0] },
  ]
}

function documentWith(objects: readonly GeoObjectDef[]): ArchDocument {
  return {
    format: 'bio-arch',
    version: 2,
    layers: [{ ...DEFAULT_LAYER }],
    currentLayerId: 'ly-1',
    units: 'm',
    tolerance: 1e-6,
    objects,
    counters: { point: 8, curve: 2, surface: 0, mesh: 0, annotation: 0, layer: 1 },
  }
}

/** 校验专用：对象可以是任意脏数据，不强行满足 `GeoObjectDef`。 */
function dirtyDocument(objects: readonly unknown[]): unknown {
  return {
    ...documentWith([]),
    objects,
  }
}

function expectCode(value: unknown, code: GeoIssueCode): void {
  const issues = validateArchDocument(value)
  assert.ok(
    issues.some((issue) => issue.code === code),
    `期望包含 ${code}，实际：${issues.map((issue) => issue.code).join(', ') || '无问题'}`,
  )
}

test('合法 NURBS：二次三极点（knots [0,1]、mults [3,3]）零错误，有理/非有理都成立', () => {
  const nonRational = documentWith([...points(), QUADRATIC])
  assert.deepEqual(validateArchDocument(nonRational), [])

  const rational = documentWith([
    ...points(),
    { ...QUADRATIC, weights: [1, Math.SQRT1_2, 1] },
  ])
  assert.deepEqual(validateArchDocument(rational), [])
})

test('合法 NURBS：周期三次 8 极点（sum(mults)-mults[0]=poles）零错误', () => {
  const document = documentWith([...points(), PERIODIC])
  assert.deepEqual(validateArchDocument(document), [])
})

test('非法次数：0 / 非整数 / 超过 OCCT MaxDegree', () => {
  for (const degree of [0, 1.5, 26, Number.NaN]) {
    expectCode(
      dirtyDocument([
        ...points(),
        { ...QUADRATIC, degree },
      ]),
      'geo-nurbs-curve-invalid',
    )
  }
})

test('极点数不足 degree+1', () => {
  expectCode(
    dirtyDocument([
      ...points(),
      { ...QUADRATIC, controlPoints: ['pt-1', 'pt-2'], multiplicities: [3, 2] },
    ]),
    'geo-nurbs-curve-invalid',
  )
})

test('weights 长度不匹配 / 非正 / 非有限', () => {
  for (const weights of [[1, 1], [1, 0, 1], [1, -1, 1], [1, Number.NaN, 1], [1, Number.POSITIVE_INFINITY, 1]]) {
    expectCode(
      dirtyDocument([...points(), { ...QUADRATIC, weights }]),
      'geo-nurbs-curve-invalid',
    )
  }
})

test('knots/multiplicities 长度不一致、重数非正整数、节点非严格升序', () => {
  expectCode(
    dirtyDocument([...points(), { ...QUADRATIC, knots: [0, 1, 2], multiplicities: [3, 3] }]),
    'geo-nurbs-curve-invalid',
  )
  for (const multiplicities of [[3, 0], [3, 1.5], [3, -1]]) {
    expectCode(
      dirtyDocument([...points(), { ...QUADRATIC, multiplicities }]),
      'geo-nurbs-curve-invalid',
    )
  }
  expectCode(
    dirtyDocument([...points(), { ...QUADRATIC, knots: [1, 1] }]),
    'geo-nurbs-curve-invalid',
  )
  expectCode(
    dirtyDocument([...points(), { ...QUADRATIC, knots: [0, Number.NaN] }]),
    'geo-nurbs-curve-invalid',
  )
})

test('重数和不匹配：非周期少一、周期把首尾当两个', () => {
  expectCode(
    dirtyDocument([...points(), { ...QUADRATIC, multiplicities: [3, 2] }]),
    'geo-nurbs-curve-invalid',
  )
  // 周期曲线：sum=12，12 - 3 = 9 ≠ 8 极点（首尾节点被当成两个）。
  expectCode(
    dirtyDocument([
      ...points(),
      { ...PERIODIC, multiplicities: [3, 1, 1, 1, 1, 1, 4] },
    ]),
    'geo-nurbs-curve-invalid',
  )
})

test('周期首尾重数不相等或超过 degree', () => {
  expectCode(
    dirtyDocument([
      ...points(),
      // 首 3 尾 2：首尾不相等（sum=10，10-3=7 也错，两条都应可诊断）。
      { ...PERIODIC, multiplicities: [3, 1, 1, 1, 1, 1, 2] },
    ]),
    'geo-nurbs-curve-invalid',
  )
  expectCode(
    dirtyDocument([
      ...points(),
      // 首尾 4 超过 degree=3。
      { ...PERIODIC, multiplicities: [4, 1, 1, 1, 1, 1, 4] },
    ]),
    'geo-nurbs-curve-invalid',
  )
})

test('极点重复引用报 nurbs 码；缺失/非 point 复用 geo-ref-*', () => {
  expectCode(
    dirtyDocument([...points(), { ...QUADRATIC, controlPoints: ['pt-1', 'pt-2', 'pt-1'] }]),
    'geo-nurbs-curve-invalid',
  )
  expectCode(
    dirtyDocument([
      ...points(),
      { ...QUADRATIC, controlPoints: ['pt-1', 'pt-2', 'pt-9'] },
    ]),
    'geo-ref-missing',
  )
  expectCode(
    dirtyDocument([
      ...points(),
      { kind: 'line', id: 'cv-9', layerId: 'ly-1', start: 'pt-1', end: 'pt-2' },
      { ...QUADRATIC, controlPoints: ['pt-1', 'cv-9', 'pt-2'] },
    ]),
    'geo-ref-kind-invalid',
  )
})

test('畸形输入不抛异常：字段类型全错也逐条报 nurbs 码', () => {
  const broken = {
    kind: 'nurbs-curve',
    id: 'cv-1',
    layerId: 'ly-1',
    degree: '2',
    controlPoints: 'pt-1',
    weights: 5,
    knots: {},
    multiplicities: null,
    periodic: 'yes',
  }
  assert.doesNotThrow(() => validateArchDocument(dirtyDocument([broken])))
  const issues = validateArchDocument(dirtyDocument([broken]))
  assert.ok(issues.every((issue) => issue.code !== 'geo-document-invalid'))
  assert.ok(issues.filter((issue) => issue.code === 'geo-nurbs-curve-invalid').length >= 6)
})

test('refsOf/cloneArchDocument：极点参与引用，节点/权数组深拷贝且保留有无', () => {
  const document = documentWith([
    ...points(),
    { ...QUADRATIC, weights: [1, 0.5, 1] },
  ])
  const def = findGeoObject(document, 'cv-1')
  assert.ok(def !== undefined && def.kind === 'nurbs-curve')
  assert.deepEqual(refsOf(def), ['pt-1', 'pt-2', 'pt-3'])
  assert.deepEqual(
    referrersOf(document, 'pt-2').map((object) => object.id),
    ['cv-1'],
  )

  const clone = cloneArchDocument(document)
  const clonedDef = findGeoObject(clone, 'cv-1')
  assert.ok(clonedDef !== undefined && clonedDef.kind === 'nurbs-curve')
  assert.notStrictEqual(clonedDef.controlPoints, def.controlPoints)
  assert.notStrictEqual(clonedDef.weights, def.weights)
  assert.notStrictEqual(clonedDef.knots, def.knots)
  assert.notStrictEqual(clonedDef.multiplicities, def.multiplicities)

  // 缺省 weights 的“有无”语义不能被克隆补成空数组。
  const nonRational = cloneArchDocument(
    documentWith([...points(), QUADRATIC]),
  )
  const nonRationalDef = findGeoObject(nonRational, 'cv-1')
  assert.ok(nonRationalDef !== undefined && nonRationalDef.kind === 'nurbs-curve')
  assert.equal('weights' in nonRationalDef, false)
})

test('resolveCurveChain：nurbs 基曲线返回坐标化 spec（poles 从 controlPoints 解析）', () => {
  const document = documentWith([...points(), QUADRATIC])
  assert.deepEqual(resolveCurveChain(document, 'cv-1'), {
    ok: true,
    steps: [
      {
        type: 'base',
        spec: {
          kind: 'nurbs',
          degree: 2,
          poles: [
            [0, 0, 0],
            [1, 1, 0],
            [2, 0, 0],
          ],
          knots: [0, 1],
          multiplicities: [3, 3],
          periodic: false,
        },
      },
    ],
  })

  const rationalDocument = documentWith([
    ...points(),
    { ...QUADRATIC, weights: [1, 0.5, 1] },
  ])
  const resolution = resolveCurveChain(rationalDocument, 'cv-1')
  assert.equal(resolution.ok, true)
  if (!resolution.ok) return
  const base = resolution.steps[0]
  assert.ok(base !== undefined && base.type === 'base')
  assert.deepEqual(base.spec.kind === 'nurbs' ? base.spec.weights : undefined, [1, 0.5, 1])
})

test('引用跟随：移动极点后 curve-spec 立即返回新坐标', () => {
  const document = documentWith([...points(), QUADRATIC])
  const moved: ArchDocument = {
    ...document,
    objects: document.objects.map((object) =>
      object.id === 'pt-2' && object.kind === 'point'
        ? { ...object, point: [5, 1, 0] as const }
        : object,
    ),
  }
  assert.notDeepEqual(resolveCurveChain(document, 'cv-1'), resolveCurveChain(moved, 'cv-1'))
  const resolution = resolveCurveChain(moved, 'cv-1')
  assert.equal(resolution.ok, true)
  if (!resolution.ok) return
  const base = resolution.steps[0]
  assert.ok(base !== undefined && base.type === 'base' && base.spec.kind === 'nurbs')
  assert.deepEqual(base.spec.poles[1], [5, 1, 0])
})

test('trimmed-curve 接受 nurbs 作 source；offset-curve 拒绝（含 trim 包装）', () => {
  const trimmed = {
    kind: 'trimmed-curve',
    id: 'cv-2',
    layerId: 'ly-1',
    source: 'cv-1',
    start: 0.25,
    end: 0.75,
  } as const
  const trimmedDocument = documentWith([...points(), QUADRATIC, trimmed])
  assert.deepEqual(validateArchDocument(trimmedDocument), [])
  const chain = resolveCurveChain(trimmedDocument, 'cv-2')
  assert.equal(chain.ok, true)
  if (!chain.ok) return
  assert.equal(chain.steps.length, 2)
  assert.equal(chain.steps[0]?.type, 'base')
  assert.deepEqual(chain.steps[1], { type: 'trim', start: 0.25, end: 0.75 })

  // 直接以 nurbs 为 offset 源：白名单拒绝。
  expectCode(
    dirtyDocument([
      ...points(),
      QUADRATIC,
      { kind: 'offset-curve', id: 'cv-3', layerId: 'ly-1', source: 'cv-1', distance: 0.5 },
    ]),
    'geo-offset-curve-invalid',
  )
  // 包一层 trim 也换不出内核能执行的 offset base。
  expectCode(
    dirtyDocument([
      ...points(),
      QUADRATIC,
      trimmed,
      { kind: 'offset-curve', id: 'cv-3', layerId: 'ly-1', source: 'cv-2', distance: 0.5 },
    ]),
    'geo-offset-curve-invalid',
  )
})

test('采样/长度/包围盒：控制多边形近似且把极点纳入取景', () => {
  const document = documentWith([...points(), QUADRATIC])
  const def = findGeoObject(document, 'cv-1')
  assert.ok(def !== undefined && def.kind === 'nurbs-curve')
  assert.deepEqual(sampleCurve(document, def), [
    [0, 0, 0],
    [1, 1, 0],
    [2, 0, 0],
  ])
  assert.deepEqual(nurbsControlPoints(document, def), [
    [0, 0, 0],
    [1, 1, 0],
    [2, 0, 0],
  ])
  // 控制多边形长度 = 两段 √2（曲线本身落在凸包内，长度以内核为准）。
  assert.ok(Math.abs((curveLength(document, def) ?? 0) - 2 * Math.SQRT2) < 1e-12)
  assert.deepEqual(documentBounds(document), {
    min: [0, 0, 0],
    max: [7, 1, 0],
  })
})

test('parseArchDocument：v2 文档直接接受 nurbs 曲线，无需升版', () => {
  const document = documentWith([...points(), QUADRATIC])
  const parsed = parseArchDocument(JSON.parse(JSON.stringify(document)) as unknown)
  assert.equal(parsed.ok, true)
  if (!parsed.ok) return
  assert.equal(parsed.document.version, 2)
  const def = findGeoObject(parsed.document, 'cv-1')
  assert.ok(def !== undefined && def.kind === 'nurbs-curve')
})
