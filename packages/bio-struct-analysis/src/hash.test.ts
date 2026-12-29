import assert from 'node:assert/strict'
import { test } from 'node:test'

import { hashAnalysisModel, hashCaseAnalysisModel } from './solver.ts'
import type { AnalysisModel } from './model.ts'

/** 一个覆盖全部 IR 字段的最小模型（6 自由度、frame3d）。 */
function baseModel(): AnalysisModel {
  return {
    dofs: 6,
    nodes: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [6, 0, 0] },
    ],
    elements: [
      {
        id: 1,
        type: 'frame3d',
        nodes: [1, 2],
        props: { E: 3.0e10, b: 0.3, h: 0.6 },
      },
    ],
    restraints: [{ node: 1, fixed: 0b111111 }],
    cases: [
      {
        name: '恒载',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        forces: [{ node: 2, dof: 2, value: -1000 }],
        elementLoads: [{ element: 1, components: [0, -8000, 0, 0, 0, 0] }],
      },
      {
        name: '活载',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        forces: [{ node: 2, dof: 2, value: -500 }],
      },
    ],
    combinations: [
      { name: '基本组合', kind: 'linear-add', factors: { 恒载: 1.2, 活载: 1.4 } },
    ],
  }
}

/**
 * 构造类型系统之外的数据，模拟 JSON / 第三方插件的产出。
 *
 * 断言在这里是安全的：本文件测的就是**运行时**规范化，
 * 而 JSON 能产生类型检查覆盖不到的键（如 `releases: undefined`）。
 */
function foreign<T>(value: unknown): T {
  return value as T
}

test('哈希：同一模型两次结果相同，且是 8 位十六进制', () => {
  const hash = hashAnalysisModel(baseModel())
  assert.match(hash, /^[0-9a-f]{8}$/)
  assert.equal(hashAnalysisModel(baseModel()), hash)
})

test('哈希：对象字面量的键顺序不影响结果', () => {
  const reordered: AnalysisModel = {
    // 顶层键、结点键、props 键、组合 factors 的键顺序都与 baseModel 不同
    combinations: [{ factors: { 活载: 1.4, 恒载: 1.2 }, kind: 'linear-add', name: '基本组合' }],
    cases: [
      {
        elementLoads: [{ components: [0, -8000, 0, 0, 0, 0], element: 1 }],
        name: '恒载',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        forces: [{ value: -1000, dof: 2, node: 2 }],
      },
      {
        name: '活载',
        type: 'linear-static',
        spec: { type: 'linear-static' },
        forces: [{ node: 2, dof: 2, value: -500 }],
      },
    ],
    restraints: [{ fixed: 0b111111, node: 1 }],
    elements: [
      {
        props: { h: 0.6, b: 0.3, E: 3.0e10 },
        nodes: [1, 2],
        type: 'frame3d',
        id: 1,
      },
    ],
    nodes: [
      { coords: [0, 0, 0], id: 1 },
      { coords: [6, 0, 0], id: 2 },
    ],
    dofs: 6,
  }

  assert.equal(hashAnalysisModel(reordered), hashAnalysisModel(baseModel()))
})

test('工况哈希：只由工况输入决定，组合定义变化不影响', () => {
  const base = baseModel()
  const changedCombination: AnalysisModel = {
    ...base,
    combinations: [
      { name: '基本组合', kind: 'linear-add', factors: { 恒载: 2.0, 活载: 0.5 } },
      { name: '新增组合', kind: 'envelope', factors: { 恒载: 1 } },
    ],
  }
  const { combinations: _combinations, ...caseOnly } = base

  assert.equal(
    hashCaseAnalysisModel(base),
    hashAnalysisModel(caseOnly),
    '工况哈希等价于完全删掉 combinations 后的完整 IR 哈希',
  )
  assert.equal(
    hashCaseAnalysisModel(base),
    hashCaseAnalysisModel(changedCombination),
    '改组合系数 / 增删组合不改变工况哈希',
  )
  assert.notEqual(
    hashAnalysisModel(base),
    hashAnalysisModel(changedCombination),
    '完整 IR 哈希仍包含组合定义（供 provenance / 显式绑定使用）',
  )

  const changedCase: AnalysisModel = {
    ...base,
    cases: base.cases!.map((loadCase, index) =>
      index === 0
        ? { ...loadCase, forces: [{ node: 2, dof: 2, value: -1001 }] }
        : loadCase,
    ),
  }
  assert.notEqual(
    hashCaseAnalysisModel(base),
    hashCaseAnalysisModel(changedCase),
    '工况输入变化仍必须改变工况哈希',
  )
})

test('哈希：initialStrainLoads（ε0）参与哈希，且与 temperatureLoads 互不覆盖', () => {
  const base = baseModel()
  const cases = base.cases ?? []
  const withStrain: AnalysisModel = {
    ...base,
    cases: [
      {
        ...cases[0]!,
        initialStrainLoads: [{ element: 1, eps0: -5e-4 }],
      },
      ...cases.slice(1),
    ],
  }
  const changedEps0: AnalysisModel = {
    ...base,
    cases: [
      {
        ...cases[0]!,
        initialStrainLoads: [{ element: 1, eps0: -6e-4 }],
      },
      ...cases.slice(1),
    ],
  }
  const withBoth: AnalysisModel = {
    ...base,
    cases: [
      {
        ...cases[0]!,
        temperatureLoads: [{ element: 1, dtUniform: 20, alpha: 1.2e-5 }],
        initialStrainLoads: [{ element: 1, eps0: -5e-4 }],
      },
      ...cases.slice(1),
    ],
  }

  assert.notEqual(hashAnalysisModel(base), hashAnalysisModel(withStrain))
  assert.notEqual(hashAnalysisModel(withStrain), hashAnalysisModel(changedEps0))
  assert.notEqual(hashAnalysisModel(withStrain), hashAnalysisModel(withBoth))
})

test('哈希：element.releases 参与哈希（含 i/j 端与组合的区别）', () => {
  const base = baseModel()
  const baseHash = hashAnalysisModel(base)
  const element = base.elements[0]!

  const iEnd: AnalysisModel = {
    ...base,
    elements: [{ ...element, releases: { i: ['rv', 'rw'] } }],
  }
  const jEnd: AnalysisModel = {
    ...base,
    elements: [{ ...element, releases: { j: ['rv', 'rw'] } }],
  }
  const bothEnds: AnalysisModel = {
    ...base,
    elements: [{ ...element, releases: { i: ['rv', 'rw'], j: ['rv', 'rw'] } }],
  }
  const singleAxis: AnalysisModel = {
    ...base,
    elements: [{ ...element, releases: { i: ['rv'] } }],
  }

  const hashes = [iEnd, jEnd, bothEnds, singleAxis].map(hashAnalysisModel)
  assert.ok(!hashes.includes(baseHash), '加释放后哈希必须变')
  assert.equal(new Set(hashes).size, hashes.length, '释放端/组合不同必须得到不同哈希')
})

test('哈希：restraint.springs 参与哈希（存在性与刚度值都要区分）', () => {
  const base = baseModel()
  const restraint = base.restraints![0]!
  const noSpring: AnalysisModel = { ...base, restraints: [{ ...restraint }] }
  const soft: AnalysisModel = {
    ...base,
    restraints: [{ ...restraint, springs: [0, 0, 0, 1000, 2000, 0] }],
  }
  const stiff: AnalysisModel = {
    ...base,
    restraints: [{ ...restraint, springs: [0, 0, 0, 1000, 3000, 0] }],
  }

  const hashes = [noSpring, soft, stiff].map(hashAnalysisModel)
  assert.equal(new Set(hashes).size, hashes.length, '无弹簧 / 软弹簧 / 硬弹簧必须哈希不同')
})

test('哈希：AnalysisModel.nodeAxes 参与 inputHash（换轴 = 换输入，转回即复原）', () => {
  const base = baseModel()
  // R45 基（45° 斜面滚动支座的轴基）：同一模型只换局部轴，约束方向就变了。
  const axes = {
    x: [Math.SQRT1_2, Math.SQRT1_2, 0] as const,
    y: [-Math.SQRT1_2, Math.SQRT1_2, 0] as const,
    z: [0, 0, 1] as const,
  }
  const rotate = (
    vector: readonly [number, number, number],
    angle: number,
  ): readonly [number, number, number] => {
    const c = Math.cos(angle)
    const s = Math.sin(angle)
    return [c * vector[0] - s * vector[1], s * vector[0] + c * vector[1], vector[2]]
  }

  const withAxes: AnalysisModel = { ...base, nodeAxes: [{ node: 1, axes }] }
  // 只把轴基绕全局 Z 转 1e-3 rad：几何上几乎一样，但约束方向已经变了。
  const turned: AnalysisModel = {
    ...base,
    nodeAxes: [
      { node: 1, axes: { x: rotate(axes.x, 1e-3), y: rotate(axes.y, 1e-3), z: axes.z } },
    ],
  }
  const hashes = {
    noAxes: hashAnalysisModel(base),
    original: hashAnalysisModel(withAxes),
    turned: hashAnalysisModel(turned),
  }
  assert.notEqual(hashes.original, hashes.noAxes, '有 nodeAxes 与无 nodeAxes 不是同一份输入')
  assert.notEqual(hashes.turned, hashes.original, '转 1e-3 rad 后旧结果必须失效')

  // 转回原轴基：哈希必须逐位复原（规范化按 toPrecision(12)，不引入随机盐）。
  const restored: AnalysisModel = { ...base, nodeAxes: [{ node: 1, axes }] }
  assert.equal(hashAnalysisModel(restored), hashes.original)
})

test('哈希：elementLoad.components 参与哈希', () => {
  const base = baseModel()
  const loadCase = base.cases![0]!
  const changed: AnalysisModel = {
    ...base,
    cases: [
      { ...loadCase, elementLoads: [{ element: 1, components: [0, 0, -9000, 0, 0, 0] }] },
      base.cases![1]!,
    ],
  }
  assert.notEqual(hashAnalysisModel(changed), hashAnalysisModel(base))
})

test('哈希：elementLoad.ramp（j 端集度）参与哈希', () => {
  // ramp 改变的是梁跨内的荷载分布（梯形 vs 均布），弯矩图完全不同；
  // 若哈希不覆盖它，把均布改成梯形后旧结果会被误判为仍然有效。
  const base = baseModel()
  const loadCase = base.cases![0]!
  const ramped: AnalysisModel = {
    ...base,
    cases: [
      {
        ...loadCase,
        elementLoads: [
          { element: 1, components: [0, -8000, 0, 0, 0, 0], ramp: [0, -4000, 0, 0, 0, 0] },
        ],
      },
      base.cases![1]!,
    ],
  }
  assert.notEqual(hashAnalysisModel(ramped), hashAnalysisModel(base))
  // 三角形（i 端 0、j 端非零）与「两端都是 0」必须区分：后者不是一条荷载。
  const triangle: AnalysisModel = {
    ...base,
    cases: [
      {
        ...loadCase,
        elementLoads: [{ element: 1, components: [0, 0, 0, 0, 0, 0], ramp: [0, -8000, 0, 0, 0, 0] }],
      },
      base.cases![1]!,
    ],
  }
  assert.notEqual(hashAnalysisModel(triangle), hashAnalysisModel(ramped))
})

test('哈希：dofs、结点坐标、截面 props 参与哈希', () => {
  const base = baseModel()
  const baseHash = hashAnalysisModel(base)
  const element = base.elements[0]!

  const changedDofs: AnalysisModel = { ...base, dofs: 3 }
  const changedCoords: AnalysisModel = {
    ...base,
    nodes: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [6, 0, 0.001] },
    ],
  }
  const changedProps: AnalysisModel = {
    ...base,
    elements: [{ ...element, props: { E: 3.0e10, b: 0.3, h: 0.7 } }],
  }

  for (const [label, model] of [
    ['dofs', changedDofs],
    ['坐标', changedCoords],
    ['props', changedProps],
  ] as const) {
    assert.notEqual(hashAnalysisModel(model), baseHash, `${label} 变化后哈希必须变`)
  }
})

test('哈希：显式 undefined 与缺省字段等价', () => {
  const base = baseModel()
  const withExplicitUndefined = foreign<AnalysisModel>({
    ...base,
    elements: [{ ...base.elements[0]!, releases: undefined }],
  })
  assert.equal(hashAnalysisModel(withExplicitUndefined), hashAnalysisModel(base))
})

test('哈希：数组顺序参与哈希（单元结点顺序定 i/j 端）', () => {
  const base = baseModel()
  const reorderedNodes: AnalysisModel = {
    ...base,
    elements: [{ ...base.elements[0]!, nodes: [2, 1] }],
  }
  assert.notEqual(hashAnalysisModel(reorderedNodes), hashAnalysisModel(base))
})

test('哈希：element.material 参与哈希', () => {
  const base = baseModel()
  const element = base.elements[0]!
  const c30: AnalysisModel = { ...base, elements: [{ ...element, material: 'C30' }] }
  const c40: AnalysisModel = { ...base, elements: [{ ...element, material: 'C40' }] }

  assert.notEqual(hashAnalysisModel(c30), hashAnalysisModel(base), '加 material 后哈希必须变')
  assert.notEqual(hashAnalysisModel(c40), hashAnalysisModel(c30), '改 material 值后哈希必须变')
})

test('哈希：非普通对象显式失败，不静默折成 {}', () => {
  class Section {}

  const values: readonly { label: string; value: unknown }[] = [
    { label: 'Date', value: new Date(0) },
    { label: 'Map', value: new Map([['b', 1]]) },
    { label: 'Set', value: new Set([1]) },
    { label: '类实例', value: new Section() },
  ]
  const base = baseModel()
  for (const { label, value } of values) {
    const model: AnalysisModel = {
      ...base,
      elements: [{ ...base.elements[0]!, props: { section: value } }],
    }
    // Map/Set/类实例的自有可枚举键通常为空，折成 {} 会让两个不同模型同哈希。
    assert.throws(() => hashAnalysisModel(model), /无法规范化的对象/, label)
  }

  // 错误信息要能指导修复：指出对象种类
  const withDate: AnalysisModel = {
    ...base,
    elements: [{ ...base.elements[0]!, props: { when: new Date(0) } }],
  }
  assert.throws(() => hashAnalysisModel(withDate), /Date/)
})

test('哈希：-0 与 0 归一为同一值', () => {
  const base = baseModel()
  const zero: AnalysisModel = {
    ...base,
    cases: [{ name: '零', type: 'linear-static', spec: { type: 'linear-static' }, forces: [{ node: 2, dof: 2, value: 0 }] }],
  }
  const negativeZero: AnalysisModel = {
    ...base,
    cases: [{ name: '零', type: 'linear-static', spec: { type: 'linear-static' }, forces: [{ node: 2, dof: 2, value: -0 }] }],
  }
  assert.equal(hashAnalysisModel(negativeZero), hashAnalysisModel(zero))
})

/* ────────────────────── 时程字段的哈希覆盖（T-timehistory） ────────────────────── */

/** 在 baseModel 上换成时程分析：积分参数与时间序列荷载都在 IR 里。 */
function timeHistoryModel(
  timeHistory: { dt: number; steps: number; rayleighMass?: number; rayleighStiffness?: number },
  timeSeries: readonly {
    node: number
    dof: number
    kind: 'const' | 'linear' | 'trig'
    a: number
    b?: number
    c?: number
  }[],
): AnalysisModel {
  return {
    ...baseModel(),
    cases: [
      {
        name: '时程',
        type: 'time-history',
        spec: {
          type: 'time-history',
          linearity: 'linear',
          method: 'direct',
          dt: timeHistory.dt,
          steps: timeHistory.steps,
          ...(timeHistory.rayleighMass === undefined && timeHistory.rayleighStiffness === undefined
            ? {}
            : {
                rayleigh: [
                  timeHistory.rayleighMass ?? 0,
                  timeHistory.rayleighStiffness ?? 0,
                ] as const,
              }),
        },
        timeSeries: [...timeSeries],
      },
    ],
    combinations: [],
  }
}

test('哈希：时程积分参数（dt / steps / Rayleigh）都改变 inputHash', () => {
  const series = [{ node: 2, dof: 2, kind: 'const' as const, a: -1000 }]
  const base = hashAnalysisModel(timeHistoryModel({ dt: 0.01, steps: 100 }, series))
  const variants = [
    timeHistoryModel({ dt: 0.02, steps: 100 }, series),
    timeHistoryModel({ dt: 0.01, steps: 200 }, series),
    timeHistoryModel({ dt: 0.01, steps: 100, rayleighMass: 0.5 }, series),
    timeHistoryModel({ dt: 0.01, steps: 100, rayleighStiffness: 0.001 }, series),
  ]
  for (const variant of variants) {
    assert.notEqual(
      hashAnalysisModel(variant),
      base,
      '积分参数改变结果：哈希必须区分，否则旧结果会被判为没过期',
    )
  }
})

test('哈希：时间序列荷载的结点 / 自由度 / 类型 / 幅值都改变 inputHash', () => {
  const base = hashAnalysisModel(
    timeHistoryModel({ dt: 0.01, steps: 100 }, [
      { node: 2, dof: 2, kind: 'const', a: -1000 },
    ]),
  )
  const variants = [
    [{ node: 1, dof: 2, kind: 'const' as const, a: -1000 }],
    [{ node: 2, dof: 1, kind: 'const' as const, a: -1000 }],
    [{ node: 2, dof: 2, kind: 'linear' as const, a: -1000 }],
    [{ node: 2, dof: 2, kind: 'const' as const, a: -2000 }],
    [{ node: 2, dof: 2, kind: 'trig' as const, a: -1000, b: 0.5, c: 0.25 }],
  ]
  for (const series of variants) {
    assert.notEqual(
      hashAnalysisModel(timeHistoryModel({ dt: 0.01, steps: 100 }, series)),
      base,
      '时间序列荷载是求解输入：任何一项不同都必须改变哈希',
    )
  }
})

test('哈希：同样的数值，timeSeries 与静态 forces 不是同一份输入', () => {
  const staticModel = baseModel()
  const timeSeriesModel = timeHistoryModel({ dt: 0.01, steps: 100 }, [
    { node: 2, dof: 2, kind: 'const', a: -1000 },
  ])
  assert.notEqual(
    hashAnalysisModel(staticModel),
    hashAnalysisModel(timeSeriesModel),
    'forces（静力常量）与 timeSeries（时程）语义不同，不能同哈希',
  )
})

test('哈希：温度荷载进入 inputHash（Δt / ΔT / α / 截面高度任一变化都改变哈希）', () => {
  const withTemperature = (entry: {
    dtUniform?: number
    dtGradient?: number
    alpha?: number
    sectionDepth?: number
  }): AnalysisModel => {
    const base = baseModel()
    return {
      ...base,
      cases: [
        { name: '恒载', type: 'linear-static', spec: { type: 'linear-static' }, temperatureLoads: [{ element: 1, dtUniform: 20, alpha: 1.2e-5, ...entry }] },
        base.cases![1]!,
      ],
    }
  }

  const baseHash = hashAnalysisModel(withTemperature({}))
  assert.notEqual(hashAnalysisModel(baseModel()), baseHash, '温度是求解输入：不能与无温度同哈希')

  const variants = [
    withTemperature({ dtUniform: 21 }),
    withTemperature({ dtGradient: 10, sectionDepth: 0.6 }),
    withTemperature({ dtGradient: -10, sectionDepth: 0.6 }),
    withTemperature({ alpha: 1.0e-5 }),
    withTemperature({ dtGradient: 10, sectionDepth: 0.5 }),
  ]
  for (const variant of variants) {
    assert.notEqual(hashAnalysisModel(variant), baseHash)
  }
})

test('哈希：工况级 prescribedDisplacements 参与 inputHash（结点 / 分量 / 有无都区分）', () => {
  const base = baseModel()
  const first = base.cases![0]!
  const withPrescribed = (entries: unknown): AnalysisModel => ({
    ...base,
    cases: [
      { ...first, prescribedDisplacements: entries as never },
      base.cases![1]!,
    ],
  })

  const none = hashAnalysisModel(base)
  const ux001 = hashAnalysisModel(
    withPrescribed([{ node: 2, values: [0.01, 0, 0, 0, 0, 0] }]),
  )
  const ux002 = hashAnalysisModel(
    withPrescribed([{ node: 2, values: [0.02, 0, 0, 0, 0, 0] }]),
  )
  const node1 = hashAnalysisModel(
    withPrescribed([{ node: 1, values: [0.01, 0, 0, 0, 0, 0] }]),
  )
  const rz = hashAnalysisModel(
    withPrescribed([{ node: 2, values: [0.01, 0, 0, 0, 0, 0.001] }]),
  )

  assert.notEqual(none, ux001, '新增字段必须改变哈希')
  assert.notEqual(ux001, ux002, '分量值必须进哈希')
  assert.notEqual(ux001, node1, '结点 id 必须进哈希')
  assert.notEqual(ux001, rz, '转动分量必须进哈希')
  assert.equal(
    ux001,
    hashAnalysisModel(withPrescribed([{ node: 2, values: [0.01, 0, 0, 0, 0, 0] }])),
    '同一输入必须得到同一哈希',
  )
})
