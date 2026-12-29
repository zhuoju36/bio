/**
 * P5.1 体块（solid）的**派生**契约（ADR-0030）：
 *
 *  - 4 点 → `tet4`、8 点 → `hex8`；顶点按 `nodeKey` 合并成分析结点；
 *  - props 只写 `nu`（E / density 由统一路径补）；
 *  - `points` 可省略（锚点取 vertices[0] / vertices[last]），显式给出时须与首末顶点一致；
 *  - 材料 / 密度 / 分析类型 / 线面荷载 / 温度 / 应变 / 强制位移 / 沉降 / 局部轴
 *    全部 fail-closed，且消息点名替代方案；
 *  - 实体-框架共结点 = 铰接（warning），实体结点转动分量自动约束（warning）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { LoadPattern, StructMaterial } from '@building-in-one/bio-struct-analysis'

import { DEFAULT_RULES, deriveAnalysisModel } from './derive.ts'
import type { DerivationRules } from './derive.ts'
import type { StructMember, StructModel } from './model.ts'
import { rectFrameSection, materialOf, solidSection } from './test-support.ts'

const C30: StructMaterial = materialOf({ id: 'mat-1', name: 'C30', kind: 'concrete', E: 3e10, nu: 0.2, density: 2500 })

/** 8 结点单位立方体（顺序 = 内核 HEX_SIGNS，体积 +1）。 */
const HEX_CUBE: readonly (readonly [number, number, number])[] = [
  [0, 0, 0],
  [1, 0, 0],
  [1, 1, 0],
  [0, 1, 0],
  [0, 0, 1],
  [1, 0, 1],
  [1, 1, 1],
  [0, 1, 1],
]

/** 标准四面体（体积 +1/6）。 */
const TET: readonly (readonly [number, number, number])[] = [
  [0, 0, 0],
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
]

function solidMember(patch: Readonly<Record<string, unknown>> = {}): StructMember {
  return {
    id: 1,
    kind: 'solid',
    sectionId: 'sec-solid-1',
    vertices: HEX_CUBE,
    ...patch,
  } as unknown as StructMember
}

/** 默认荷载样式：体块 i 端一个平动结点力（派生要求工况非空）。 */
const DEFAULT_PATTERN: LoadPattern = {
  id: 1,
  name: '恒载样式',
  kind: 'dead',
  selfWeightMultiplier: 0,
  loads: [{ kind: 'nodal', member: 1, end: 'i', components: { fx: 1000 } }],
} as unknown as LoadPattern

/** 一条线性静力工况（派生需要至少一条非空工况来确定分析类型）。 */
function linearCase(name = '恒载'): NonNullable<StructModel['loadCases']> {
  return [
    {
      name,
      type: 'linear-static',
      loads: [{ pattern: '恒载样式', factor: 1 }],
      spec: { type: 'linear-static' },
    },
  ] as never
}

function model(
  patch: {
    readonly members?: readonly unknown[]
    readonly materials?: readonly StructMaterial[]
    readonly loadCases?: NonNullable<StructModel['loadCases']>
    readonly patterns?: readonly LoadPattern[]
    readonly supports?: StructModel['supports']
    readonly frameSections?: StructModel['frameSections']
    readonly surfaceSections?: StructModel['surfaceSections']
  } = {},
): StructModel {
  return {
    name: 'solid 派生夹具',
    members: (patch.members ?? [solidMember()]) as readonly StructMember[],
    materials: patch.materials ?? [C30],
    solidSections: [solidSection('sec-solid-1', '体块 C30', 'mat-1')],
    loadCases: patch.loadCases ?? linearCase(),
    patterns: patch.patterns ?? [DEFAULT_PATTERN],
    supports: patch.supports ?? [],
    ...(patch.frameSections === undefined ? {} : { frameSections: patch.frameSections }),
    ...(patch.surfaceSections === undefined ? {} : { surfaceSections: patch.surfaceSections }),
  }
}

test('派生 solid：8 点 → hex8，顶点合并成 8 个结点、props 带 E / nu / density', () => {
  const result = deriveAnalysisModel(model())
  const element = result.model.elements[0]!
  assert.equal(element.type, 'hex8')
  assert.equal(element.nodes.length, 8)
  assert.equal(result.model.nodes.length, 8, '8 个不同顶点 = 8 个分析结点')
  assert.equal(element.props?.['E'], 3e10)
  assert.equal(element.props?.['nu'], 0.2)
  assert.ok(Math.abs(Number(element.props?.['density']) - 2500) < 1e-9)
  assert.equal(element.props?.['material'], 'C30')
  assert.equal(element.material, 'C30')
  // 体块没有截面特性，也没有面 / 框架字段。
  for (const key of ['thickness', 'bDir', 'hDir', 'A', 'Iv', 'Iw', 'J', 'sectionId']) {
    assert.equal(key in (element.props ?? {}), false, `体块 props 不应有 ${key}`)
  }
  assert.deepEqual(result.memberToElements.get(1), [element.id])
  assert.deepEqual(result.memberToNodes.get(1), element.nodes)
})

test('派生 solid：4 点 → tet4', () => {
  const result = deriveAnalysisModel(model({ members: [solidMember({ vertices: TET })] }))
  const element = result.model.elements[0]!
  assert.equal(element.type, 'tet4')
  assert.equal(element.nodes.length, 4)
  assert.equal(result.model.nodes.length, 4)
})

test('派生 solid：材料没给 nu → 显式写 0.2（不留给适配层猜）', () => {
  const noNu = { ...C30, elastic: { E: C30.elastic.E, density: C30.elastic.density } } as unknown as StructMaterial
  const result = deriveAnalysisModel(model({ materials: [noNu] }))
  assert.equal(result.model.elements[0]!.props?.['nu'], 0.2)
})

test('派生 solid：points 可省略；支座 / 结点荷载锚在 vertices[0] / vertices[last]', () => {
  const supports = [
    { id: 1, target: { kind: 'member-end', member: 1, end: 'i' }, preset: 'fixed', fixed: 0b111111 },
  ]
  const nodal: LoadPattern = {
    id: 1,
    name: '端点力',
    kind: 'live',
    loads: [{ kind: 'nodal', member: 1, end: 'j', components: { fx: 1000 } }],
  }
  const result = deriveAnalysisModel(
    model({
      supports: supports as never,
      patterns: [nodal],
      loadCases: [
        {
          name: '恒载',
          type: 'linear-static',
          loads: [{ pattern: '端点力', factor: 1 }],
          spec: { type: 'linear-static' },
        } as never,
      ],
    }),
  )
  const nodeIds = result.memberToNodes.get(1)!
  assert.equal(result.model.restraints?.[0]?.node, nodeIds[0], 'i 端锚点 = vertices[0] 的结点')
  const force = result.model.cases?.[0]?.forces?.[0]
  assert.equal(force?.node, nodeIds[nodeIds.length - 1], 'j 端锚点 = vertices[last] 的结点')
  assert.equal(force?.dof, 0)
  assert.equal(force?.value, 1000)
})

test('派生 solid：显式 points 与首末顶点一致时可用；不一致 / 个数不对显式失败', () => {
  const ok = deriveAnalysisModel(
    model({
      members: [
        solidMember({
          points: [
            [0, 0, 0],
            [0, 1, 1],
          ],
        }),
      ],
    }),
  )
  assert.equal(ok.model.elements[0]?.type, 'hex8')

  assert.throws(
    () =>
      deriveAnalysisModel(
        model({
          members: [
            solidMember({
              points: [
                [9, 9, 9],
                [0, 1, 1],
              ],
            }),
          ],
        }),
      ),
    /member-points-vertices-mismatch/,
  )
  assert.throws(
    () =>
      deriveAnalysisModel(
        model({
          members: [
            solidMember({
              points: [
                [0, 0, 0],
                [1, 1, 1],
                [0, 1, 1],
              ],
            }),
          ],
        }),
      ),
    /member-points-invalid/,
  )
})

test('派生 solid：缺 vertices / 点数非法 / 顶点重合 / 零体积 / 负体积 → 各自显式失败', () => {
  assert.throws(
    () => deriveAnalysisModel(model({ members: [solidMember({ vertices: undefined })] })),
    /member-vertices-required/,
  )
  assert.throws(
    () => deriveAnalysisModel(model({ members: [solidMember({ vertices: [...HEX_CUBE, [9, 9, 9]] })] })),
    /member-vertices-count-invalid/,
  )
  const duplicate = HEX_CUBE.map((point) => [...point])
  duplicate[1] = [...HEX_CUBE[0]!]
  assert.throws(
    () => deriveAnalysisModel(model({ members: [solidMember({ vertices: duplicate })] })),
    /member-vertices-duplicate/,
  )
  assert.throws(
    () =>
      deriveAnalysisModel(
        model({
          members: [
            solidMember({
              vertices: [
                [0, 0, 0],
                [1, 0, 0],
                [0, 1, 0],
                [1, 1, 0],
              ],
            }),
          ],
        }),
      ),
    /member-vertices-degenerate/,
  )
  const inverted = [...HEX_CUBE.slice(4), ...HEX_CUBE.slice(0, 4)]
  assert.throws(
    () => deriveAnalysisModel(model({ members: [solidMember({ vertices: inverted })] })),
    /member-vertices-degenerate[\s\S]*负|顺序反了/,
  )
})

test('派生 solid：材料缺失 / 模态缺密度 → 显式失败；有密度时模态可派生', () => {
  assert.throws(
    () => deriveAnalysisModel(model({ materials: [] })),
    /material-missing|材料/,
  )

  const modal = [
    { name: '模态', type: 'modal', loads: [], spec: { type: 'modal', numModes: 3 } },
  ] as never
  assert.throws(
    () =>
      deriveAnalysisModel(
        model({
          materials: [{ ...C30, elastic: { ...C30.elastic, density: undefined } } as unknown as StructMaterial],
          loadCases: modal,
        }),
      ),
    /density/,
  )
  const withDensity = deriveAnalysisModel(model({ loadCases: modal }))
  assert.ok(Math.abs(Number(withDensity.model.elements[0]?.props?.['density']) - 2500) < 1e-9)
})

test('派生 solid：8 顶点 + 非线性静力 → 派生 hex8-tl（P5.2）', () => {
  const derived = deriveAnalysisModel(
    model({
      loadCases: [
        {
          name: 'x',
          type: 'nonlinear-static',
          loads: [{ pattern: '恒载样式', factor: 1 }],
          spec: { type: 'nonlinear-static' },
        },
      ] as never,
    }),
  )
  assert.equal(derived.model.elements[0]?.type, 'hex8-tl')
})

test('派生 solid：4 顶点 + 非线性静力 → solid-tet4-nonlinear-unsupported（没有 TL 四面体）', () => {
  assert.throws(
    () =>
      deriveAnalysisModel(
        model({
          members: [
            {
              id: 1,
              kind: 'solid',
              sectionId: 'sec-solid-1',
    vertices: [
                [0, 0, 0],
                [1, 0, 0],
                [1, 1, 0],
                [0.5, 0.5, 1],
              ],
            },
          ] as never,
          loadCases: [
            { name: 'x', type: 'nonlinear-static', loads: [], spec: { type: 'nonlinear-static' } },
          ] as never,
        }),
      ),
    /solid-tet4-nonlinear-unsupported[\s\S]*六面体/,
  )
})

test('派生 solid：施工阶段 / 时程 / 屈曲 / P-Δ → solid-analysis-unsupported', () => {
  for (const type of ['staged-construction', 'time-history', 'buckling']) {
    assert.throws(
      () =>
        deriveAnalysisModel(
          model({
            loadCases: [{ name: 'x', type, loads: [], spec: { type } }] as never,
          }),
        ),
      /solid-analysis-unsupported|solid-geometric-element-analysis-unsupported/,
      `${type} 必须被拒绝`,
    )
  }
  // p-delta 是 nonlinear-static 的 solution：实体没有几何刚度 K_g 入口。
  assert.throws(
    () =>
      deriveAnalysisModel(
        model({
          loadCases: [
            {
              name: 'x',
              type: 'nonlinear-static',
              loads: [],
              spec: { type: 'nonlinear-static', solution: 'p-delta' },
            },
          ] as never,
        }),
      ),
    /solid-analysis-unsupported/,
  )
})

test('派生 solid：线荷载 / 面荷载 / 温度 / 应变指向体块 → 各自显式失败', () => {
  const patternWith = (load: Record<string, unknown>): LoadPattern =>
    ({ id: 1, name: '荷载', kind: 'live', loads: [load] }) as unknown as LoadPattern
  const caseWith = (name: string): NonNullable<StructModel['loadCases']> =>
    [
      { name: '恒载', type: 'linear-static', loads: [{ pattern: name, factor: 1 }], spec: { type: 'linear-static' } },
    ] as never

  assert.throws(
    () =>
      deriveAnalysisModel(
        model({
          patterns: [patternWith({ kind: 'line', member: 1, direction: 'local-v', q: -1000 })],
          loadCases: caseWith('荷载'),
        }),
      ),
    /solid-line-load-unsupported[\s\S]*结点力/,
  )

  assert.throws(
    () =>
      deriveAnalysisModel(
        model({
          patterns: [patternWith({ kind: 'surface', member: 1, direction: 'local-w', q: -1000 })],
          loadCases: caseWith('荷载'),
        }),
      ),
    /surface-load-element-unsupported[\s\S]*实体/,
  )

  // P5.2：线性实体的**均匀升温**是合法的，写进 IR 的 temperatureLoads。
  const thermal = deriveAnalysisModel(
    model({
      patterns: [patternWith({ kind: 'temperature', member: 1, dtUniform: 10, alpha: 1.2e-5 })],
      loadCases: caseWith('荷载'),
    }),
  )
  const thermalLoads = thermal.model.cases?.[0]?.temperatureLoads ?? []
  assert.equal(thermalLoads.length, 1)
  assert.equal(thermalLoads[0]?.dtUniform, 10)
  assert.equal(thermalLoads[0]?.alpha, 1.2e-5)
  // 梯度对实体没有定义 → 自动忽略并警告，其余模型仍可派生。
  const gradient = deriveAnalysisModel(
    model({
      patterns: [
        patternWith({ kind: 'temperature', member: 1, dtUniform: 10, dtGradient: 5, alpha: 1.2e-5 }),
      ],
      loadCases: caseWith('荷载'),
    }),
  )
  const gradientWarning = gradient.warnings.find(
    (candidate) => candidate.code === 'temperature-load-auto-ignored',
  )
  assert.ok(gradientWarning !== undefined)
  assert.match(gradientWarning.message, /温度梯度/)
  assert.equal(gradient.model.cases?.[0]?.temperatureLoads?.length ?? 0, 0)

  const strain = deriveAnalysisModel(
    model({
      patterns: [patternWith({ kind: 'strain', member: 1, eps0: -1e-3 })],
      loadCases: caseWith('荷载'),
    }),
  )
  const strainWarning = strain.warnings.find(
    (candidate) => candidate.code === 'strain-load-auto-ignored',
  )
  assert.ok(strainWarning !== undefined)
  assert.match(strainWarning.message, /没有杆系初始应变入口/)
  assert.equal(strain.model.cases?.[0]?.initialStrainLoads?.length ?? 0, 0)
})

test('派生 solid：体块端点转动荷载 → solid-rotational-load-unsupported；平动荷载正常', () => {
  const pattern = (components: Record<string, number>): LoadPattern =>
    ({
      id: 1,
      name: '端点力',
      kind: 'live',
      loads: [{ kind: 'nodal', member: 1, end: 'i', components }],
    }) as unknown as LoadPattern
  const caseWith = [
    { name: '恒载', type: 'linear-static', loads: [{ pattern: '端点力', factor: 1 }], spec: { type: 'linear-static' } },
  ] as never

  assert.throws(
    () =>
      deriveAnalysisModel(
        model({ patterns: [pattern({ my: 1000 })], loadCases: caseWith }),
      ),
    /solid-rotational-load-unsupported[\s\S]*平动/,
  )

  const ok = deriveAnalysisModel(
    model({ patterns: [pattern({ fx: 1000 })], loadCases: caseWith }),
  )
  assert.equal(ok.model.cases?.[0]?.forces?.[0]?.value, 1000)
})

test('派生 solid：支座沉降 / 局部轴与实体互斥 → 显式失败', () => {
  assert.throws(
    () =>
      deriveAnalysisModel(
        model({
          supports: [
            {
              id: 1,
              target: { kind: 'member-end', member: 1, end: 'i' },
              preset: 'custom',
              fixed: 0b111,
              settlement: [0.01, 0, 0, 0, 0, 0],
            },
          ] as never,
        }),
      ),
    /solid-settlement-unsupported[\s\S]*P5\.2/,
  )

  assert.throws(
    () =>
      deriveAnalysisModel(
        model({
          supports: [
            {
              id: 1,
              target: { kind: 'member-end', member: 1, end: 'i' },
              preset: 'custom',
              fixed: 0b111,
              axes: { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] },
            },
          ] as never,
        }),
      ),
    /solid-restraint-axes-unsupported[\s\S]*全局分量/,
  )
})

test('派生 solid：beta / offsets 与体块互斥 → 显式失败', () => {
  assert.throws(
    () => deriveAnalysisModel(model({ members: [solidMember({ beta: 0.2 })] })),
    /member-beta-not-applicable/,
  )
  assert.throws(
    () =>
      deriveAnalysisModel(
        model({ members: [solidMember({ offsets: { i: [0.1, 0, 0] } })] }),
      ),
    /member-offsets-not-applicable/,
  )
})

test('派生 solid：自动约束 / 铰接提示（warning）——纯实体与混合模型', () => {
  const pure = deriveAnalysisModel(model())
  assert.ok(
    pure.warnings.some((warning) => warning.code === 'solid-rotational-dof-auto-constrained'),
    '纯实体模型必须提示转动分量会被自动约束',
  )
  assert.equal(
    pure.warnings.some((warning) => warning.code === 'solid-frame-connection-hinged'),
    false,
    '没有框架共结点时不报铰接提示',
  )

  // 在 vertices[0] 上接一根框架 → 共结点，按铰接提示。
  const mixed = deriveAnalysisModel(
    model({
      members: [
        solidMember(),
        {
          id: 2,
          kind: 'frame',
          sectionId: 'sec-1',
          points: [
            [0, 0, 0],
            [-1, 0, 0],
          ],
        },
      ],
      // 框架需要截面：塞一个矩形截面定义（体块本身不读它）。
      frameSections: [rectFrameSection('sec-1', '梁', 'mat-1', 0.3, 0.3)],
      surfaceSections: [],
    }),
  )
  const hinged = mixed.warnings.find((warning) => warning.code === 'solid-frame-connection-hinged')
  assert.ok(hinged, '实体与框架共结点必须提示按铰接连接')
  assert.match(hinged.message, /铰接/)
  assert.match(hinged.message, /P5\.2/)
})

test('派生 solid：默认规则仍然可被自定义 propsFor 覆盖（体块没有 section）', () => {
  const rules: DerivationRules = {
    ...DEFAULT_RULES,
    propsFor: (_member, { section, material }) => ({
      // 断言：体块分支拿到的 section 是 undefined，不是伪造的空截面。
      nu: section === undefined ? 0.1 : material.nu ?? 0.2,
    }),
    fingerprint: 'custom-solid/v1',
  }
  const result = deriveAnalysisModel(model(), rules)
  assert.equal(result.model.elements[0]?.props?.['nu'], 0.1)
  assert.equal(result.fingerprint, 'custom-solid/v1')
})
