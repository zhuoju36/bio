/**
 * v10 Link 属性库与 Link 构件字段（ADR-0100）的校验测试。
 *
 * 覆盖：linkProperties 的 type 枚举 / id、name 唯一 / 方向字段范围 / 曲线升序 /
 * 6×6 对称矩阵 / 频变矩阵 / 按类型的关键字段；Link 构件的 linkPropertyId 引用、
 * stiffness 兼容简写、两者并存以 linkPropertyId 为准（warning）、linkAxes / beta /
 * linkGround 与 joints 数、同坐标两 joint 的零长 Link。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { encodeIfcGuid } from '@building-in-one/bio-core'

import { CONVENTIONS, FORMAT_VERSION } from './document.ts'
import type { ProjectDocumentV8 } from './document.ts'
import { validateDocumentForOpen } from './validate-document.ts'
import type { DocumentIssue } from './validate-document.ts'

const GUID = encodeIfcGuid('00000000-0000-4000-8000-000000000101')

const ANALYSIS_CONFIG = {
  discretization: {},
  assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
}

/** 最小 v10 文档：joint 1/2/3（2 与 3 同坐标但身份不同）。 */
function makeDoc(
  links: readonly unknown[],
  linkProperties?: readonly unknown[],
): ProjectDocumentV8 {
  return {
    formatVersion: FORMAT_VERSION,
    guid: GUID,
    name: 'Link 测试',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 10,
    nextJointId: 10,
    joints: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [1, 0, 0] },
      { id: 3, coords: [1, 0, 0] },
    ],
    members: links as unknown as ProjectDocumentV8['members'],
    frameSections: [],
    surfaceSections: [],
    solidSections: [],
    cableSections: [],
    materials: [],
    groups: [],
    patterns: [],
    loadCases: [],
    loadCombinations: [],
    analysisConfig: ANALYSIS_CONFIG,
    ...(linkProperties === undefined
      ? {}
      : { linkProperties: linkProperties as unknown as ProjectDocumentV8['linkProperties'] }),
  } as ProjectDocumentV8
}

function issuesOf(doc: ProjectDocumentV8): readonly DocumentIssue[] {
  return validateDocumentForOpen(doc)
}

function codesOf(doc: ProjectDocumentV8): readonly string[] {
  return issuesOf(doc).map((issue) => issue.code)
}

/** 一条最小的合法 linear 属性（只有 U1 有非零有效刚度）。 */
function linearProperty(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'lp-1',
    name: 'LP 1',
    type: 'linear',
    directions: { U1: { effectiveStiffness: 1000 } },
    ...overrides,
  }
}

/** 引用 lp-1 的两结点 Link。 */
function linkMember(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 1,
    kind: 'link',
    joints: [1, 2],
    linkPropertyId: 'lp-1',
    ...overrides,
  }
}

/** 与 lp-1 配套的文档。 */
function docWithProperty(
  property: Record<string, unknown>,
  links: readonly unknown[] = [linkMember()],
): ProjectDocumentV8 {
  return makeDoc(links, [property])
}

const DIAGONAL_MATRIX = Array.from({ length: 36 }, (_, index) =>
  index % 7 === 0 ? 1 : 0,
)

test('合法的最小线弹性 Link：linkPropertyId + linear 属性（U1 非零）通过', () => {
  assert.deepEqual(codesOf(docWithProperty(linearProperty())), [])
})

test('合法：多方向非线性 Link 混用线性 U1 与非线性 U2/U3（摩擦摆/阻尼器）通过校验', () => {
  const isolator = {
    id: 'lp-1',
    name: 'FPS',
    type: 'friction-isolator',
    directions: {
      U1: { effectiveStiffness: 1e9 },
      U2: {
        effectiveStiffness: 1e6,
        nonlinear: true,
        stiffness: 1e7,
        radius: 2.0,
        frictionCoefficientSlow: 0.05,
        frictionCoefficientFast: 0.08,
      },
      U3: {
        effectiveStiffness: 1e6,
        nonlinear: true,
        stiffness: 1e7,
        radius: 2.0,
        frictionCoefficientSlow: 0.05,
        frictionCoefficientFast: 0.08,
      },
      R1: { effectiveStiffness: 1e4 },
    },
  }
  assert.deepEqual(codesOf(docWithProperty(isolator)), [])

  // 反向：rubber-isolator 的非线性方向缺少 yieldStrength 必须报错
  const badRubber = {
    id: 'lp-1',
    name: 'LRB',
    type: 'rubber-isolator',
    directions: {
      U1: { effectiveStiffness: 1e9 },
      U2: { effectiveStiffness: 1e6, nonlinear: true, stiffness: 1e7 },
    },
  }
  assert.ok(codesOf(docWithProperty(badRubber)).includes('link-property-type-field-missing'))
})

test('合法：各类 Link 属性（gap/hook/damper/plastic-wen/隔震/MLE/coupled/frequency）通过', () => {
  const cases: readonly Record<string, unknown>[] = [
    linearProperty(),
    {
      id: 'lp-1',
      name: 'Gap',
      type: 'gap',
      directions: { U1: { effectiveStiffness: 1e5, stiffness: 1e5, opening: 0.01 } },
    },
    {
      id: 'lp-1',
      name: 'Hook',
      type: 'hook',
      directions: { U1: { effectiveStiffness: 1e5, stiffness: 1e5, opening: -0.01 } },
    },
    {
      id: 'lp-1',
      name: 'Damper',
      type: 'damper',
      directions: { U1: { effectiveStiffness: 0, damping: 1000, dampingExponent: 0.5 } },
    },
    {
      id: 'lp-1',
      name: 'Wen',
      type: 'plastic-wen',
      directions: {
        U1: { effectiveStiffness: 1e5, yieldStrength: 5000, postYieldStiffnessRatio: 0.05 },
      },
    },
    {
      id: 'lp-1',
      name: 'Rubber',
      type: 'rubber-isolator',
      directions: { U1: { effectiveStiffness: 1e5 }, U2: { effectiveStiffness: 1e5 } },
    },
    {
      id: 'lp-1',
      name: 'Friction',
      type: 'friction-isolator',
      directions: {
        U1: { effectiveStiffness: 1e5, radius: 2, frictionCoefficientSlow: 0.05, upliftClearance: 0 },
      },
    },
    {
      id: 'lp-1',
      name: 'MLE',
      type: 'multi-linear-elastic',
      directions: {
        U1: {
          effectiveStiffness: 1e5,
          curve: [
            { displacement: 0, force: 0 },
            { displacement: 0.01, force: 1000 },
            { displacement: 0.02, force: 1500 },
          ],
        },
      },
    },
    {
      id: 'lp-1',
      name: 'Coupled',
      type: 'coupled-linear',
      directions: {},
      coupledStiffness: DIAGONAL_MATRIX,
      coupledDamping: DIAGONAL_MATRIX,
      pDelta: [1, 2, 3, 4],
      rotInertia: [1, 2, 3],
    },
    {
      id: 'lp-1',
      name: 'Frequency',
      type: 'linear',
      directions: { U1: { effectiveStiffness: 1000 } },
      frequencyDependent: {
        frequencies: [0.5, 1, 2],
        stiffness: [DIAGONAL_MATRIX, DIAGONAL_MATRIX, DIAGONAL_MATRIX],
        damping: [DIAGONAL_MATRIX, DIAGONAL_MATRIX, DIAGONAL_MATRIX],
      },
    },
  ]
  for (const property of cases) {
    assert.deepEqual(
      codesOf(docWithProperty(property)),
      [],
      `${String(property['type'])} 的合法属性不应报 error`,
    )
  }
})

test('linkProperties：type 枚举、id / name 唯一且非空', () => {
  assert.ok(
    codesOf(docWithProperty(linearProperty({ type: 'weird' }))).includes('link-property-type-invalid'),
  )
  assert.ok(codesOf(docWithProperty(linearProperty({ id: '' }))).includes('link-property-id-invalid'))
  assert.ok(codesOf(docWithProperty(linearProperty({ name: 3 }))).includes('link-property-name-invalid'))

  const duplicateId = makeDoc([linkMember()], [linearProperty(), linearProperty({ name: 'LP 2' })])
  assert.ok(codesOf(duplicateId).includes('link-property-id-duplicate'))

  const duplicateName = makeDoc([linkMember()], [linearProperty(), linearProperty({ id: 'lp-2' })])
  assert.ok(codesOf(duplicateName).includes('link-property-name-duplicate'))
})

test('linkProperties：方向字段范围（有效刚度 / 阻尼 / 指数 / 屈服 / 摩擦 / 开口）', () => {
  const directionCase = (direction: Record<string, unknown>, type = 'linear') =>
    codesOf(
      docWithProperty(
        linearProperty({
          type,
          directions: { U1: { effectiveStiffness: 1000, ...direction } },
        }),
      ),
    )
  assert.ok(directionCase({ effectiveStiffness: -1 }).includes('link-property-direction-invalid'))
  assert.ok(
    codesOf(
      docWithProperty(linearProperty({ directions: { U1: {} } })),
    ).includes('link-property-direction-invalid'),
  )
  assert.ok(directionCase({ effectiveDamping: -0.1 }).includes('link-property-value-invalid'))
  assert.ok(directionCase({ dampingExponent: 0 }).includes('link-property-value-invalid'))
  assert.ok(directionCase({ stiffness: -1 }).includes('link-property-value-invalid'))
  assert.ok(directionCase({ opening: Number.NaN }).includes('link-property-value-invalid'))
  assert.ok(directionCase({ yieldStrength: 0 }).includes('link-property-value-invalid'))
  assert.ok(directionCase({ postYieldStiffnessRatio: -1 }).includes('link-property-value-invalid'))
  assert.ok(directionCase({ radius: 0 }).includes('link-property-value-invalid'))
  assert.ok(directionCase({ frictionCoefficientSlow: -0.1 }).includes('link-property-value-invalid'))
  assert.ok(directionCase({ upliftClearance: -1 }).includes('link-property-value-invalid'))
  assert.ok(
    codesOf(
      docWithProperty(linearProperty({ directions: { X1: { effectiveStiffness: 1 } } })),
    ).includes('link-property-direction-invalid'),
  )
  assert.ok(
    codesOf(docWithProperty(linearProperty({ directions: [] }))).includes(
      'link-property-direction-invalid',
    ),
  )
})

test('linkProperties：曲线位移严格升序、点字段有限；MLE / MLP 至少 2 点', () => {
  const curveCase = (curve: unknown) =>
    codesOf(
      docWithProperty(
        linearProperty({
          type: 'multi-linear-elastic',
          directions: { U1: { effectiveStiffness: 1000, curve } },
        }),
      ),
    )
  assert.ok(
    curveCase([
      { displacement: 0.01, force: 100 },
      { displacement: 0.01, force: 200 },
    ]).includes('link-property-curve-invalid'),
  )
  assert.ok(
    curveCase([
      { displacement: 0, force: 0 },
      { displacement: 0.01, force: Number.NaN },
    ]).includes('link-property-curve-invalid'),
  )
  assert.ok(
    curveCase([{ displacement: 0, force: 0 }]).includes('link-property-curve-invalid'),
  )
  assert.ok(
    codesOf(
      docWithProperty(
        linearProperty({
          type: 'multi-linear-plastic',
          directions: { U1: { effectiveStiffness: 1000 } },
        }),
      ),
    ).includes('link-property-type-field-missing'),
  )
})

test('linkProperties：按类型要求关键字段（gap/hook/damper/plastic-wen/friction/coupled）', () => {
  const missing = (type: string, direction: Record<string, unknown>) =>
    codesOf(
      docWithProperty(
        linearProperty({
          type,
          directions: { U1: { effectiveStiffness: 1000, ...direction } },
        }),
      ),
    )
  assert.ok(missing('gap', {}).includes('link-property-type-field-missing'))
  assert.ok(missing('gap', { stiffness: 1e5 }).includes('link-property-type-field-missing'))
  assert.ok(missing('hook', { stiffness: 1e5 }).includes('link-property-type-field-missing'))
  assert.ok(missing('damper', {}).includes('link-property-type-field-missing'))
  assert.ok(missing('plastic-wen', {}).includes('link-property-type-field-missing'))
  assert.ok(missing('friction-isolator', {}).includes('link-property-type-field-missing'))
  assert.ok(
    missing('friction-isolator', { radius: 2 }).includes('link-property-type-field-missing'),
  )

  assert.ok(
    codesOf(
      docWithProperty(linearProperty({ type: 'coupled-linear', directions: {} })),
    ).includes('link-property-type-field-missing'),
  )
})

test('linkProperties：coupledStiffness / coupledDamping 36 项、有限、对称', () => {
  const coupled = (overrides: Record<string, unknown>) =>
    codesOf(
      docWithProperty(
        linearProperty({
          type: 'coupled-linear',
          directions: {},
          coupledStiffness: DIAGONAL_MATRIX,
          ...overrides,
        }),
      ),
    )
  assert.ok(coupled({ coupledStiffness: DIAGONAL_MATRIX.slice(0, 35) }).includes('link-property-matrix-invalid'))
  assert.ok(
    coupled({
      coupledStiffness: DIAGONAL_MATRIX.map((value, index) =>
        index === 1 ? Number.NaN : value,
      ),
    }).includes('link-property-matrix-nonfinite'),
  )
  const asymmetric = DIAGONAL_MATRIX.slice()
  asymmetric[1] = 1
  asymmetric[6] = 0
  assert.ok(coupled({ coupledStiffness: asymmetric }).includes('link-property-matrix-asymmetric'))
  assert.ok(coupled({ coupledDamping: DIAGONAL_MATRIX.slice(0, 35) }).includes('link-property-matrix-invalid'))
})

test('linkProperties：frequencyDependent 频率升序、每频率 36 项对称矩阵', () => {
  const frequencyCase = (frequencyDependent: Record<string, unknown>) =>
    codesOf(
      docWithProperty(
        linearProperty({
          frequencyDependent: {
            frequencies: [1, 2],
            stiffness: [DIAGONAL_MATRIX, DIAGONAL_MATRIX],
            damping: [DIAGONAL_MATRIX, DIAGONAL_MATRIX],
            ...frequencyDependent,
          },
        }),
      ),
    )
  assert.ok(
    frequencyCase({ frequencies: [2, 1] }).includes('link-property-frequency-invalid'),
  )
  assert.ok(
    frequencyCase({ stiffness: [DIAGONAL_MATRIX] }).includes('link-property-frequency-invalid'),
  )
  assert.ok(
    frequencyCase({ stiffness: [DIAGONAL_MATRIX.slice(0, 35), DIAGONAL_MATRIX] }).includes(
      'link-property-matrix-invalid',
    ),
  )
  const asymmetric = DIAGONAL_MATRIX.slice()
  asymmetric[1] = 1
  asymmetric[6] = 0
  assert.ok(
    frequencyCase({ stiffness: [asymmetric, DIAGONAL_MATRIX] }).includes(
      'link-property-matrix-asymmetric',
    ),
  )
})

test('linkProperties：pDelta 必须 4 项有限数（PDM2I/PDM2J/PDM3I/PDM3J）；linear 全零被拒', () => {
  assert.ok(
    codesOf(docWithProperty(linearProperty({ pDelta: [1, 2] }))).includes(
      'link-property-value-invalid',
    ),
  )
  assert.ok(
    codesOf(
      docWithProperty(
        linearProperty({
          directions: { U1: { effectiveStiffness: 0 }, U2: { effectiveStiffness: 0 } },
        }),
      ),
    ).includes('link-property-stiffness-all-zero'),
  )
})

test('Link 构件：linkPropertyId 引用存在性；缺失时仍接受 stiffness 简写并校验非负 / 全零', () => {
  assert.ok(
    codesOf(
      makeDoc([linkMember({ linkPropertyId: 'missing' })], [linearProperty()]),
    ).includes('member-link-property-missing'),
  )
  assert.ok(
    codesOf(makeDoc([linkMember({ linkPropertyId: 3 })], [linearProperty()])).includes(
      'member-link-property-invalid',
    ),
  )
  // 没有 linkPropertyId、没有 stiffness。
  assert.ok(
    codesOf(makeDoc([linkMember({ linkPropertyId: undefined })])).includes(
      'member-stiffness-invalid',
    ),
  )
  // stiffness 兼容简写：合法通过。
  const shorthand = { id: 1, kind: 'link', joints: [1, 2], stiffness: [1000, 0, 0, 0, 0, 0] }
  assert.deepEqual(codesOf(makeDoc([shorthand])), [])
  assert.ok(
    codesOf(
      makeDoc([{ ...shorthand, stiffness: [1000, -1, 0, 0, 0, 0] }]),
    ).includes('member-stiffness-negative'),
  )
  assert.ok(
    codesOf(makeDoc([{ ...shorthand, stiffness: [0, 0, 0, 0, 0, 0] }])).includes(
      'member-stiffness-all-zero',
    ),
  )
})

test('Link 构件：linkPropertyId 与 stiffness 并存 → linkPropertyId 为准，stiffness 忽略并 warning', () => {
  const both = makeDoc(
    [linkMember({ stiffness: [1, 0, 0, 0, 0, 0] })],
    [linearProperty()],
  )
  const issues = issuesOf(both)
  assert.ok(
    issues.some((issue) => issue.code === 'member-link-property-stiffness-ignored'),
  )
  const warning = issues.find(
    (issue) => issue.code === 'member-link-property-stiffness-ignored',
  )
  assert.equal(warning?.severity, 'warning')
  assert.equal(
    issues.some((issue) => issue.severity === 'error'),
    false,
    '并存时不应升为 error',
  )

  // 被忽略的 stiffness 即使畸形也不报 error（linkPropertyId 权威）。
  const malformedStiffness = makeDoc(
    [linkMember({ stiffness: [1, 2, 3] })],
    [linearProperty()],
  )
  assert.equal(
    issuesOf(malformedStiffness).some((issue) => issue.severity === 'error'),
    false,
  )
})

test('Link 构件：linkAxes 形状 / 非零 / 不平行；beta 对 Link 生效', () => {
  const withAxes = (linkAxes: unknown) =>
    codesOf(docWithProperty(linearProperty(), [linkMember({ linkAxes })]))
  assert.deepEqual(
    withAxes({ x: [1, 0, 0], y: [0, 1, 0] }),
    [],
    '合法的显式局部轴不应报问题',
  )
  assert.ok(withAxes({ x: [1, 0, 0] }).includes('member-link-axes-invalid'))
  assert.ok(withAxes({ x: [0, 0, 0], y: [0, 1, 0] }).includes('member-link-axes-invalid'))
  assert.ok(withAxes({ x: [1, 0, 0], y: [2, 0, 0] }).includes('member-link-axes-invalid'))
  assert.ok(withAxes('oops').includes('member-link-axes-invalid'))

  const withBeta = codesOf(docWithProperty(linearProperty(), [linkMember({ beta: 0.1 })]))
  assert.equal(withBeta.includes('member-beta-not-applicable'), false)
  assert.equal(withBeta.includes('member-beta-invalid'), false)
  const badBeta = codesOf(
    docWithProperty(linearProperty(), [linkMember({ beta: Number.NaN })]),
  )
  assert.ok(badBeta.includes('member-beta-invalid'))
})

test('Link 构件：linkGround 与 joint 数（1 个必须 true；2 个不能 true）', () => {
  const groundDoc = (link: Record<string, unknown>) =>
    codesOf(docWithProperty(linearProperty(), [linkMember(link)]))
  assert.deepEqual(
    groundDoc({ joints: [1], linkGround: true }),
    [],
    '1-joint 落地 Link 合法',
  )
  assert.ok(groundDoc({ joints: [1] }).includes('member-link-ground-required'))
  assert.ok(
    groundDoc({ joints: [1, 2], linkGround: true }).includes('member-link-ground-not-applicable'),
  )
  assert.ok(groundDoc({ joints: [1], linkGround: 'yes' }).includes('member-link-ground-invalid'))
})

test('零长 Link：两个不同 joint id 同坐标不报重号 / 同坐标错误', () => {
  // joint 2 与 3 坐标相同、身份不同。
  const codes = codesOf(
    docWithProperty(linearProperty(), [linkMember({ joints: [2, 3] })]),
  )
  assert.equal(codes.includes('member-joint-duplicate'), false)
  assert.equal(codes.includes('member-degenerate'), false)
  assert.equal(codes.includes('link-self-connection'), false)
  assert.deepEqual(codes, [])
})

test('Link 专属字段用在其它构件上被显式拒绝（不静默忽略）', () => {
  const doc = makeDoc(
    [
      {
        id: 1,
        kind: 'frame',
        joints: [1, 2],
        sectionId: 'sec-1',
        linkPropertyId: 'lp-1',
        linkAxes: { x: [1, 0, 0], y: [0, 1, 0] },
        linkGround: true,
      },
    ],
    [linearProperty()],
  )
  const codes = codesOf(doc)
  assert.ok(codes.includes('member-link-property-not-applicable'))
  assert.ok(codes.includes('member-link-axes-not-applicable'))
  assert.ok(codes.includes('member-link-ground-not-applicable'))
})

test('linkProperties：非 coupled-linear 带耦合矩阵被拒；linear 纯阻尼合法、仅非线性 stiffness 仍判全零', () => {
  const coupledOnLinear = codesOf(
    docWithProperty(
      linearProperty({
        coupledStiffness: DIAGONAL_MATRIX,
        coupledDamping: DIAGONAL_MATRIX,
      }),
    ),
  )
  assert.ok(coupledOnLinear.includes('link-property-field-not-applicable'))

  const pureDampingLinear = codesOf(
    docWithProperty(
      linearProperty({
        directions: { U1: { effectiveStiffness: 0, effectiveDamping: 5000 } },
      }),
    ),
  )
  assert.deepEqual(pureDampingLinear, [], 'linear 纯阻尼方向合法')

  const unusedNonlinearStiffness = codesOf(
    docWithProperty(
      linearProperty({
        directions: { U1: { effectiveStiffness: 0, stiffness: 1e6 } },
      }),
    ),
  )
  assert.ok(
    unusedNonlinearStiffness.includes('link-property-stiffness-all-zero'),
    'linear 不应把未使用的非线性 stiffness 算作有效连接',
  )
})
