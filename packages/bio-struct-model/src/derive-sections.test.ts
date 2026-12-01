import assert from 'node:assert/strict'
import { test } from 'node:test'

import { deriveAnalysisModel } from './derive.ts'
import type { StructMember, StructModel } from './model.ts'

import { DEFAULT_RULES } from './derive.ts'
import type { MaterialDef, FrameSectionDef, SurfaceSectionDef } from '@building-in-one/bio-struct-analysis'

/**
 * 派生层的截面路径：形状公式、主轴转角、形心偏移、properties 优先级。
 *
 * 这里只验证**到了 props**：主轴转角在适配层怎么用是下一步任务，
 * 本期 `bDir/hDir` 仍是几何轴方向。
 */

const MATERIAL: MaterialDef = { id: 6, name: 'Q355', kind: 'steel', E: 2.06e11 }

function modelWith(section: FrameSectionDef): StructModel {
  const member: StructMember = {
    id: 1,
    kind: 'frame',
    sectionId: section.id,
    materialId: MATERIAL.id,
    points: [
      [0, 0, 4],
      [6, 0, 4],
    ],
  }
  return { name: '截面测试', frameSections: [section],
  surfaceSections: [], materials: [MATERIAL], members: [member] }
}

/** 派生一根梁并返回单元 props；失败时测试直接报错（不是静默返回空对象）。 */
function propsOf(section: FrameSectionDef): Readonly<Record<string, unknown>> {
  const element = deriveAnalysisModel(modelWith(section)).model.elements[0]
  if (element === undefined) throw new Error('派生结果里没有单元')
  return element.props ?? {}
}

/** 每个内置形状的一组合法参数（与形状公式的参数表一致）。 */
const SHAPE_FIXTURES: readonly (readonly [string, FrameSectionDef])[] = [
  ['rect', { id: 9, name: '矩形', shape: 'rect', params: { b: 0.3, h: 0.6 } }],
  ['circle', { id: 9, name: '圆', shape: 'circle', params: { d: 0.5 } }],
  ['ring', { id: 9, name: '圆管', shape: 'ring', params: { d: 0.4, t: 0.012 } }],
  ['h', { id: 9, name: 'H 型钢', shape: 'h', params: { h: 0.3, b: 0.3, tw: 0.01, tf: 0.015 } }],
  ['box', { id: 9, name: '箱形', shape: 'box', params: { b: 0.2, h: 0.2, t: 0.012 } }],
  ['tee', { id: 9, name: 'T 形', shape: 'tee', params: { bf: 0.2, tf: 0.015, h: 0.3, tw: 0.01 } }],
  ['channel', { id: 9, name: '槽钢', shape: 'channel', params: { h: 0.2, b: 0.073, tw: 0.007, tf: 0.011 } }],
  ['angle', { id: 9, name: '角钢', shape: 'angle', params: { a: 0.1, b: 0.1, t: 0.01 } }],
  ['zed', { id: 9, name: 'Z 形', shape: 'zed', params: { h: 0.2, b: 0.07, tw: 0.0025, tf: 0.0025 } }],
  [
    'polygon',
    {
      id: 9,
      name: '多边形',
      shape: 'polygon',
      params: {},
      outline: [
        [0, 0],
        [0.3, 0],
        [0.3, 0.6],
        [0, 0.6],
      ],
    },
  ],
]

test('派生：十个内置形状都能产出 A/Iu/Iv/J 与 principalAngle', () => {
  for (const [kind, section] of SHAPE_FIXTURES) {
    const props = propsOf(section)
    for (const key of ['A', 'Iu', 'Iv', 'J'] as const) {
      const value = props[key]
      assert.ok(
        typeof value === 'number' && Number.isFinite(value) && value > 0,
        `${kind} 的 props.${key} 必须是正数，实际 ${String(value)}`,
      )
    }
    const angle = props['principalAngle']
    assert.ok(
      typeof angle === 'number' && Number.isFinite(angle),
      `${kind} 的 props.principalAngle 必须是有限数，实际 ${String(angle)}`,
    )
    assert.equal(props['b'], undefined, `${kind} 按形状算时不应再输出 b/h`)
    assert.equal(props['h'], undefined)
  }
})

/** 方向向量比较（派生里会出现 −0，`deepEqual` 会把 −0 与 0 判为不同）。 */
function assertDirection(actual: unknown, expected: readonly [number, number, number], what: string) {
  assert.ok(Array.isArray(actual) && actual.length === 3, `${what} 应是三维向量，实际 ${String(actual)}`)
  for (let index = 0; index < 3; index += 1) {
    const value = actual[index]
    assert.ok(
      typeof value === 'number' && Math.abs(value - expected[index]!) < 1e-15,
      `${what}[${index}] 期望 ${expected[index]}，实际 ${String(value)}`,
    )
  }
}

test('派生：angle/zed 的几何主轴转角进入 props，bDir/hDir 仍是几何轴', () => {
  const angle = propsOf(SHAPE_FIXTURES.find(([kind]) => kind === 'angle')![1])
  // 等边角钢的主轴恒为 45°。
  assert.ok(Math.abs(Number(angle['principalAngle']) - Math.PI / 4) < 1e-12)

  // 本期**不**把转角叠加到 bDir/hDir：那是适配层的事（下一步任务）。
  // 水平梁（沿 +x）的几何轴：u = 水平横向（+y）、v = 全局 z。
  assertDirection(angle['bDir'], [0, 1, 0], 'bDir')
  assertDirection(angle['hDir'], [0, 0, 1], 'hDir')
})

test('派生：FrameSectionDef.principalAngle 显式值覆盖形状公式的几何值', () => {
  const angle: FrameSectionDef = {
    id: 9,
    name: '角钢（手工校准主轴）',
    shape: 'angle',
    params: { a: 0.1, b: 0.1, t: 0.01 },
    principalAngle: -0.1,
  }
  assert.equal(propsOf(angle)['principalAngle'], -0.1)
})

test('派生：tee/channel 的形心偏移写进 props，但本期不传给求解器', () => {
  const tee = propsOf(SHAPE_FIXTURES.find(([kind]) => kind === 'tee')![1])
  const offset = tee['centroidOffset']
  assert.ok(Array.isArray(offset) && offset.length === 2, 'centroidOffset 应是 [Δb, Δh]')
  assert.equal(offset[0], 0, 'T 形关于竖向轴对称，横向无偏移')
  assert.ok(Number(offset[1]) > 0, '翼缘在上 → 形心高于轮廓中心')

  const channel = propsOf(SHAPE_FIXTURES.find(([kind]) => kind === 'channel')![1])
  const channelOffset = channel['centroidOffset']
  assert.ok(Array.isArray(channelOffset))
  assert.ok(Number(channelOffset[0]) < 0, '槽钢形心偏向腹板（−u）')

  // bDir/hDir 不做偏心：内核没有单元偏心，偏移只备将来使用。
  assertDirection(channel['bDir'], [0, 1, 0], 'channel bDir')
})

test('派生：properties 优先，不再输出 b/h，主轴转角仍写进 props', () => {
  const section: FrameSectionDef = {
    id: 9,
    name: '显式特性 + 斜主轴',
    shape: 'rect',
    params: { b: 0.3, h: 0.6 },
    properties: { A: 1, Iu: 2, Iv: 3, J: 4 },
    principalAngle: 0.2,
  }
  const props = propsOf(section)
  assert.equal(props['A'], 1)
  assert.equal(props['Iu'], 2)
  assert.equal(props['Iv'], 3)
  assert.equal(props['J'], 4)
  assert.equal(props['b'], undefined, 'properties 是权威值时不得输出 b/h')
  assert.equal(props['h'], undefined)
  assert.equal(props['principalAngle'], 0.2, '主轴转角与特性来源无关，必须一并写进 props')
})

test('派生：缺少 principalAngle 时显式特性路径也输出 0（适配层不必猜缺字段含义）', () => {
  const section: FrameSectionDef = {
    id: 9,
    name: '只有特性',
    shape: 'circle',
    params: { d: 0.5 },
    properties: { A: 0.196, Iu: 0.00307, Iv: 0.00307, J: 0.00614 },
  }
  assert.equal(propsOf(section)['principalAngle'], 0)
})

test('派生：principalAngle 越界或非有限数时显式失败（不让它静默传进刚度矩阵）', () => {
  const base: FrameSectionDef = {
    id: 9,
    name: '坏转角',
    shape: 'angle',
    params: { a: 0.1, b: 0.1, t: 0.01 },
  }
  for (const value of [Number.NaN, Math.PI, -Math.PI / 2, 1e9]) {
    assert.throws(
      () => propsOf({ ...base, principalAngle: value }),
      /principalAngle/u,
      `principalAngle=${String(value)} 必须被拒绝`,
    )
  }
})

test('派生：params 里的非有限数在进入公式前被挡住', () => {
  const section = {
    id: 9,
    name: 'NaN 尺寸',
    shape: 'rect',
    params: { b: 0.3, h: Number.NaN },
  } as unknown as FrameSectionDef
  assert.throws(() => propsOf(section), /不是有限数值|缺失或不是正的有限数/u)
})

test('派生：polygon 用 outline 计算（参数表放不下点列）', () => {
  const section: FrameSectionDef = {
    id: 9,
    name: '多边形矩形',
    shape: 'polygon',
    params: {},
    outline: [
      [0, 0],
      [0.3, 0],
      [0.3, 0.6],
      [0, 0.6],
    ],
  }
  const props = propsOf(section)
  assert.ok(Math.abs(Number(props['A']) - 0.18) < 1e-14)
  assert.ok(Math.abs(Number(props['Iu']) - 0.0054) < 1e-14)
  assert.equal(props['principalAngle'], 0)
  assert.equal(props['centroidOffset'], undefined, '矩形轮廓的形心就在包围盒中心')
})

test('派生：properties 里的 A/Iu/Iv/J 仍是刚性要求（缺项显式失败）', () => {
  const section = {
    id: 9,
    name: '缺 J',
    shape: 'rect',
    params: { b: 0.3, h: 0.6 },
    properties: { A: 0.18, Iu: 0.0054, Iv: 0.00135 },
  } as unknown as FrameSectionDef
  assert.throws(() => propsOf(section), /J/u)
})

/* ─────────────── 截面类别（框架 / 面）的派生兜底 ─────────────── */

test('派生：框架构件引用了面截面 → fail-closed（两个集合不能混用）', () => {
  // 面截面只有厚度，派生不出框架需要的 A/Iu/Iv/J。拆成两个集合后，框架构件的
  // 解析器只查 frameSections——面截面的 id 在那里不存在，必须显式失败并
  // 指出"两类截面不能互换"，而不是按厚度猜一套刚度。
  const surfaceSection: SurfaceSectionDef = {
    id: 9,
    name: '面 150',
    params: { thickness: 0.15 },
  }
  const member: StructMember = {
    id: 1,
    kind: 'frame',
    sectionId: surfaceSection.id,
    materialId: MATERIAL.id,
    points: [
      [0, 0, 4],
      [6, 0, 4],
    ],
  }
  const model: StructModel = {
    name: '混用夹具',
    frameSections: [],
    surfaceSections: [surfaceSection],
    materials: [MATERIAL],
    members: [member],
  }
  assert.throws(
    () => deriveAnalysisModel(model),
    (error: unknown) => {
      const message = error instanceof Error ? error.message : String(error)
      assert.match(message, /不存在的框架截面 9/u)
      assert.match(message, /两类截面不能互换/u)
      return true
    },
  )
})

test('派生：自定义规则把面截面交给框架构件 → frame-section-category-mismatch', () => {
  // DerivationRules 是公开扩展点：自定义 propsFor 仍可能拿到联合类型的截面。
  // 默认规则按"有没有 shape"判别，并显式拒绝按厚度猜刚度。
  const surfaceSection: SurfaceSectionDef = {
    id: 9,
    name: '面 150',
    params: { thickness: 0.15 },
  }
  const member: StructMember = {
    id: 1,
    kind: 'frame',
    sectionId: surfaceSection.id,
    materialId: MATERIAL.id,
    points: [
      [0, 0, 4],
      [6, 0, 4],
    ],
  }
  assert.throws(
    () =>
      DEFAULT_RULES.propsFor(member, {
        section: surfaceSection,
        material: MATERIAL,
        materials: new Map([[MATERIAL.id, MATERIAL]]),
        analysisType: 'linear',
        nonlinearity: 'geometric',
      }),
    (error: unknown) => {
      const message = error instanceof Error ? error.message : String(error)
      assert.match(message, /frame-section-category-mismatch/u)
      assert.match(message, /构件 1/u)
      assert.match(message, /面截面/u)
      return true
    },
  )
})

test('派生：面构件引用面截面 → 壳 props 带 thickness（不再看形状尺寸）', () => {
  const section: SurfaceSectionDef = {
    id: 9,
    name: '面 150',
    params: { thickness: 0.15 },
  }
  const member: StructMember = {
    id: 1,
    kind: 'surface',
    sectionId: section.id,
    materialId: MATERIAL.id,
    // points 是两个**对角角点**（构件端部锚点身份），必须与 corners 首末点一致。
    points: [
      [0, 0, 0],
      [3, 3, 0],
    ],
    corners: [
      [0, 0, 0],
      [3, 0, 0],
      [3, 3, 0],
      [0, 3, 0],
    ],
  }
  const model: StructModel = {
    name: '面截面',
    frameSections: [],
    surfaceSections: [section],
    materials: [MATERIAL],
    members: [member],
  }
  const element = deriveAnalysisModel(model).model.elements[0]
  assert.ok(element)
  assert.equal(element.type, 'shell4')
  assert.equal(element.props?.['thickness'], 0.15)
  // 面不按形状算 A/Iu/Iv/J：props 里不该出现它们（否则会让人以为面按矩形算）。
  for (const key of ['A', 'Iu', 'Iv', 'J']) {
    assert.equal(key in (element.props ?? {}), false, `面 props 不应含 ${key}`)
  }
})
