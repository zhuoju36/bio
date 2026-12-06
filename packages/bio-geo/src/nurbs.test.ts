/**
 * 真 NURBS 曲线文档对象（P206/阶段 B；P231/v3 曲线自带坐标）的契约测试。
 *
 * 锁的是决策点而不是行覆盖率：
 *  - 合法口径与内核 `Geom_BSplineCurve_1` 一致（非周期 sum=poles+degree+1；
 *    周期 sum-mults[0]=poles、首尾重数相等且 ≤ degree）；
 *  - `controlPoints` 是**极点坐标**（Vec3[]），非法矩阵（次数/极点数/权/节点/
 *    重数/重复极点/坐标形状）逐条报 `geo-nurbs-curve-invalid`，畸形输入不抛异常；
 *  - 查询：refsOf 为空、`resolveCurveChain` 解出坐标化 spec、改极点坐标后坐标跟随；
 *  - trim 接受 nurbs 作 source，offset 不接受（内核无 NURBS 偏移）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  cloneArchDocument,
  curveLength,
  documentBounds,
  evaluateNurbsCurve,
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
  controlPoints: [
    [0, 0, 0],
    [1, 1, 0],
    [2, 0, 0],
  ],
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
  controlPoints: [
    [0, 0, 0],
    [1, 1, 0],
    [2, 0, 0],
    [3, 1, 0],
    [4, 0, 0],
    [5, 1, 0],
    [6, 0, 0],
    [7, 1, 0],
  ],
  knots: [0, 1, 2, 3, 4, 5, 6],
  multiplicities: [3, 1, 1, 1, 1, 1, 3],
  periodic: true,
}

/**
 * 点对象夹具：v3 曲线不再引用它们，保留是为了覆盖“点与曲线共存”的文档
 * （曲面/注释仍引用点，包围盒也要把点算进来）。
 */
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
    version: 6,
    layers: [{ ...DEFAULT_LAYER }],
    currentLayerId: 'ly-1',
    units: 'm',
    tolerance: 1e-6,
    objects,
    counters: { point: 8, curve: 2, surface: 0, mesh: 0, annotation: 0, layer: 1, block: 0 },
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
      { ...QUADRATIC, controlPoints: [[0, 0, 0], [1, 1, 0]], multiplicities: [3, 2] },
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
  // 周期曲线：尾重数改成 4，sum 与首尾相等两条都不再成立。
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

test('极点坐标重复报 nurbs 码；坐标形状错误同样报 nurbs 码', () => {
  expectCode(
    dirtyDocument([
      ...points(),
      {
        ...QUADRATIC,
        controlPoints: [
          [0, 0, 0],
          [1, 1, 0],
          [0, 0, 0],
        ],
      },
    ]),
    'geo-nurbs-curve-invalid',
  )
  // 字符串点 id 是 v2 的旧格式；v3 校验器不接受，必须由 store/HTTP 先解析。
  expectCode(
    dirtyDocument([...points(), { ...QUADRATIC, controlPoints: ['pt-1', 'pt-2', 'pt-3'] }]),
    'geo-nurbs-curve-invalid',
  )
  expectCode(
    dirtyDocument([
      ...points(),
      {
        ...QUADRATIC,
        controlPoints: [[0, 0, 0], [1, 1], [2, 0, 0]],
      },
    ]),
    'geo-nurbs-curve-invalid',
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

test('refsOf/cloneArchDocument：曲线无对象引用，极点/节点/权数组深拷贝且保留有无', () => {
  const document = documentWith([
    ...points(),
    { ...QUADRATIC, weights: [1, 0.5, 1] },
  ])
  const def = findGeoObject(document, 'cv-1')
  assert.ok(def !== undefined && def.kind === 'nurbs-curve')
  // v3：极点自带坐标，曲线不引用 point。
  assert.deepEqual(refsOf(def), [])
  assert.deepEqual(referrersOf(document, 'pt-2'), [])

  const clone = cloneArchDocument(document)
  const clonedDef = findGeoObject(clone, 'cv-1')
  assert.ok(clonedDef !== undefined && clonedDef.kind === 'nurbs-curve')
  assert.notStrictEqual(clonedDef.controlPoints, def.controlPoints)
  assert.notStrictEqual(clonedDef.controlPoints[0], def.controlPoints[0])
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

test('resolveCurveChain：nurbs 基曲线返回坐标化 spec（poles = controlPoints）', () => {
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

test('坐标跟随：改极点坐标后 curve-spec 立即返回新坐标', () => {
  const document = documentWith([...points(), QUADRATIC])
  const moved: ArchDocument = {
    ...document,
    objects: document.objects.map((object) =>
      object.id === 'cv-1' && object.kind === 'nurbs-curve'
        ? {
            ...object,
            controlPoints: [
              object.controlPoints[0] ?? [0, 0, 0],
              [5, 1, 0] as const,
              object.controlPoints[2] ?? [0, 0, 0],
            ],
          }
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

test('采样/长度/包围盒：按 evaluateNurbsCurve 精确采样，不再用控制多边形', () => {
  const document = documentWith([...points(), QUADRATIC])
  const def = findGeoObject(document, 'cv-1')
  assert.ok(def !== undefined && def.kind === 'nurbs-curve')
  // 节点区间只有一段，次数 2 → 16 段；t=0/0.25/.../1 的精确求值点都在采样里。
  const samples = sampleCurve(document, def)
  assert.equal(samples.length, 17)
  assert.deepEqual(samples[0], [0, 0, 0])
  assert.deepEqual(samples[8], [1, 0.5, 0])
  assert.deepEqual(samples[16], [2, 0, 0])
  for (let index = 0; index < samples.length; index += 1) {
    const expected = evaluateNurbsCurve(def, index / 16)
    assert.ok(expected !== undefined)
    const actual = samples[index]
    assert.ok(actual !== undefined)
    for (let axis = 0; axis < 3; axis += 1) {
      assert.ok(Math.abs((actual[axis] ?? 0) - (expected[axis] ?? 0)) < 1e-15)
    }
  }
  // 控制点仍通过 nurbsControlPoints 可取（画控制网用），但不再冒充曲线上的点。
  assert.deepEqual(nurbsControlPoints(document, def), [
    [0, 0, 0],
    [1, 1, 0],
    [2, 0, 0],
  ])
  // 抛物线弧长约 2.2955871494（控制多边形 2√2 是上界，不是曲线长度）。
  const length = curveLength(document, def)
  assert.ok(length !== undefined)
  assert.ok(Math.abs(length - 2.2955871493690805) < 1e-9, `实际长度 ${length}`)
  // 点对象仍在文档里，包围盒取点与曲线采样点的并集。
  assert.deepEqual(documentBounds(document), {
    min: [0, 0, 0],
    max: [7, 1, 0],
  })
})

test('parseArchDocument：当前版本文档直接接受 NURBS，坐标原样保留', () => {
  const document = documentWith([...points(), QUADRATIC])
  const parsed = parseArchDocument(JSON.parse(JSON.stringify(document)) as unknown)
  assert.equal(parsed.ok, true)
  if (!parsed.ok) return
  assert.equal(parsed.document.version, 6)
  const def = findGeoObject(parsed.document, 'cv-1')
  assert.ok(def !== undefined && def.kind === 'nurbs-curve')
  assert.deepEqual(def.controlPoints, [
    [0, 0, 0],
    [1, 1, 0],
    [2, 0, 0],
  ])
})


/* ───────────────────── R3：polycurve 作 trim/offset base ───────────────────── */

/** 两段 line 组成的 polycurve（v6 类型化曲线）。 */
const POLYCURVE = {
  kind: 'polycurve',
  id: 'cv-1',
  layerId: 'ly-1',
  segments: [
    { kind: 'line', start: [0, 0, 0], end: [1, 0, 0] },
    { kind: 'line', start: [1, 0, 0], end: [1, 1, 0] },
  ],
  continuity: 'g0',
  closed: false,
} as const

test('resolveCurveChain：polycurve 返回逐段 base-polycurve（trim 可用）', () => {
  const document = documentWith([...points(), POLYCURVE as unknown as GeoObjectDef])
  assert.deepEqual(validateArchDocument(document), [])
  const resolution = resolveCurveChain(document, 'cv-1')
  assert.equal(resolution.ok, true)
  if (!resolution.ok) return
  const base = resolution.steps[0]
  assert.ok(base !== undefined && base.type === 'base-polycurve')
  assert.equal(base.segments.length, 2)
  assert.equal(base.segmentDomains.length, 2)
  // 每段都是精确 NURBS：一次曲线、两个极点。
  for (const spec of base.segments) {
    assert.equal(spec.kind, 'nurbs')
    assert.equal(spec.degree, 1)
    assert.equal(spec.poles.length, 2)
  }
  // 段域首尾相接、严格递增。
  const first = base.segmentDomains[0]
  const second = base.segmentDomains[1]
  assert.ok(first !== undefined && second !== undefined)
  assert.ok(second[0] >= first[1])
  assert.equal(base.closed, false)
})

test('resolveCurveChain：trimmed(polycurve) 的链是 base-polycurve → trim', () => {
  const trimmed = {
    kind: 'trimmed-curve',
    id: 'cv-2',
    layerId: 'ly-1',
    source: 'cv-1',
    start: 0.2,
    end: 0.8,
  } as const
  const document = documentWith([
    ...points(),
    POLYCURVE as unknown as GeoObjectDef,
    trimmed as unknown as GeoObjectDef,
  ])
  assert.deepEqual(validateArchDocument(document), [])
  const chain = resolveCurveChain(document, 'cv-2')
  assert.equal(chain.ok, true)
  if (!chain.ok) return
  assert.deepEqual(
    chain.steps.map((step) => step.type),
    ['base-polycurve', 'trim'],
  )
})

test('polycurve 不能作 offset base：校验器给可读改法', () => {
  const offset = {
    kind: 'offset-curve',
    id: 'cv-3',
    layerId: 'ly-1',
    source: 'cv-1',
    distance: 0.5,
  }
  const issues = validateArchDocument(
    dirtyDocument([...points(), POLYCURVE, offset]),
  )
  const issue = issues.find((item) => item.code === 'geo-offset-curve-invalid')
  assert.ok(issue !== undefined, JSON.stringify(issues.map((item) => item.code)))
  assert.match(issue.message, /polycurve|圆\/弧\/椭圆/)
})
