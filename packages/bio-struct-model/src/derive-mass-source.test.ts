import assert from 'node:assert/strict'
import { test } from 'node:test'

import { STANDARD_GRAVITY } from '@building-in-one/bio-struct-analysis'
import type { Load, ProjectDocumentV8 } from '@building-in-one/bio-struct-analysis'

import { DEFAULT_RULES, deriveAnalysisModel } from './derive.ts'
import type { StructModel } from './model.ts'
import { StructModelStore } from './store.ts'
import { rectFrameSection, rectSurfaceSection, materialOf } from './test-support.ts'

/** 悬臂梁：构件 #1 从 (0,0,0) 到 (6,0,0)；材料有密度。 */
function cantileverDocument(overrides: Partial<StructModel> = {}): StructModel {
  return {
    name: '质量源派生用例',
    frameSections: [rectFrameSection('sec-2', '梁 300×600', 'mat-3', 0.3, 0.6)],
    surfaceSections: [],
    solidSections: [],
    cableSections: [],
    materials: [materialOf({ id: 'mat-3', name: 'C30', kind: 'concrete', E: 3e10, density: 2500 })],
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
    ...overrides,
  }
}

function deriveOf(overrides: Partial<StructModel>) {
  const store = new StructModelStore(cantileverDocument(overrides))
  return store.derive()
}

/**
 * 一块 6 m × 4 m 的水平板（构件 #4），用于面荷载转质量。
 *
 * 板只参与派生、不求解：本文件的断言只看 IR 的 `massSource.nodalMasses`，
 * 不需要支座或频率。corners 沿周边顺序给出，points 是对角角点（与文档契约一致）。
 */
function slabDocument(overrides: Partial<StructModel> = {}): StructModel {
  return {
    name: '面荷载质量源用例',
    frameSections: [rectFrameSection('sec-2', '梁 300×600', 'mat-3', 0.3, 0.6)],
    surfaceSections: [rectSurfaceSection('sec-7', '板 t=200', 'mat-3', 0.2)],
    solidSections: [],
    cableSections: [],
    materials: [materialOf({ id: 'mat-3', name: 'C30', kind: 'concrete', E: 3e10, density: 2500 })],
    members: [
      {
        id: 4,
        kind: 'surface',
        sectionId: 'sec-7',
        points: [
          [0, 0, 0],
          [6, 4, 0],
        ],
        corners: [
          [0, 0, 0],
          [6, 0, 0],
          [6, 4, 0],
          [0, 4, 0],
        ],
      },
    ],
    ...overrides,
  }
}

test('派生质量源：附加质量锚到构件端点 → IR 结点号；同结点多条求和（不是覆盖）', () => {
  const derived = deriveOf({
    massSources: [
      {
        id: 10,
        name: '设备',
        addedMasses: [
          { target: { member: 1, end: 'j' }, components: [1000, 0, 0, 0, 0, 0] },
          { target: { member: 1, end: 'j' }, components: [0, 2000, 0, 5, 0, 0] },
          { target: { member: 1, end: 'i' }, components: [100, 100, 100, 0, 0, 0] },
        ],
      },
    ],
    loadCases: [
      {
        name: '模态',
        type: 'modal',
        spec: { type: 'modal', numModes: 3, method: 'eigen', massSourceName: '设备' },
      },
    ],
  })
  const massSource = derived.model.cases?.[0]?.massSource
  assert.ok(massSource, '命名质量源应被派生进 IR')
  assert.equal(massSource.selfWeight, true, '缺省 selfWeight = true')
  // 结点 1 = 根端，结点 2 = 端部；按结点号升序。
  assert.deepEqual(massSource.nodalMasses, [
    { node: 1, values: [100, 100, 100, 0, 0, 0] },
    { node: 2, values: [1000, 2000, 0, 5, 0, 0] },
  ])
})

test('派生质量源：节点荷载样式按 |fz|/g 转质量，三个平动分量都加同一个 m', () => {
  const derived = deriveOf({
    patterns: [
      {
        id: 20,
        name: '设备荷载',
        kind: 'dead',
        loads: [{ kind: 'nodal', member: 1, end: 'j', components: { fz: -(STANDARD_GRAVITY * 1000) } }],
      },
    ],
    massSources: [
      {
        id: 10,
        name: '设备',
        selfWeight: false,
        loadPatterns: [{ pattern: '设备荷载', factor: 2 }],
      },
    ],
    loadCases: [
      {
        name: '模态',
        type: 'modal',
        spec: { type: 'modal', numModes: 3, method: 'eigen', massSourceName: '设备' },
      },
    ],
  })
  const massSource = derived.model.cases?.[0]?.massSource
  assert.equal(massSource?.selfWeight, false)
  // fz = g×1000 N → m = 1000 kg；factor 2 → 2000 kg；三个平动分量、转动 0。
  assert.deepEqual(massSource?.nodalMasses, [
    { node: 2, values: [2000, 2000, 2000, 0, 0, 0] },
  ])
})

test('派生质量源：legacy massSource 不产生 IR massSource（旧文档行为逐位不变）', () => {
  const derived = deriveOf({
    loadCases: [
      {
        name: '模态',
        type: 'modal',
        spec: { type: 'modal', numModes: 3, massSource: 'dead+live', method: 'eigen' },
      },
    ],
  })
  assert.equal(
    derived.model.cases?.[0]?.massSource,
    undefined,
    'legacy dead+live 不额外转质量，IR 不写 massSource',
  )
})

test('派生质量源：同名不存在 / legacy 与命名源混用 → 显式失败并给出可操作原因', () => {
  assert.throws(
    () =>
      deriveOf({
        massSources: [{ id: 10, name: '设备' }],
        loadCases: [
          {
            name: '模态',
            type: 'modal',
            spec: { type: 'modal', numModes: 3, method: 'eigen', massSourceName: '不存在' },
          },
        ],
      }),
    /mass-source-not-found.*设备/s,
  )

  assert.throws(
    () =>
      deriveOf({
        massSources: [{ id: 10, name: '设备' }],
        loadCases: [
          {
            name: '模态',
            type: 'modal',
            spec: {
              type: 'modal',
              numModes: 3,
              method: 'eigen',
              massSource: 'dead',
              massSourceName: '设备',
            },
          },
        ],
      }),
    /mass-source-conflict/,
  )
})

test('派生质量源：线荷载 global-Z → 合力 |q|×长度/g 按两端各一半', () => {
  const derived = deriveOf({
    patterns: [
      {
        id: 20,
        name: '隔墙线荷载',
        kind: 'dead',
        // 6 m 长、|q| = 10000 N/m → 合力 60000 N → 质量 60000/g，两端各一半。
        loads: [{ kind: 'line', member: 1, direction: 'global-Z', q: -10000 }],
      },
    ],
    massSources: [{ id: 10, name: '源', selfWeight: false, loadPatterns: [{ pattern: '隔墙线荷载' }] }],
    loadCases: [
      {
        name: '模态',
        type: 'modal',
        spec: { type: 'modal', numModes: 3, method: 'eigen', massSourceName: '源' },
      },
    ],
  })
  const share = (10000 * 6) / STANDARD_GRAVITY / 2
  assert.deepEqual(derived.model.cases?.[0]?.massSource?.nodalMasses, [
    { node: 1, values: [share, share, share, 0, 0, 0] },
    { node: 2, values: [share, share, share, 0, 0, 0] },
  ])
})

test('派生质量源：线荷载 factor 乘到合力上，本地/水平方向显式拒绝', () => {
  const derived = deriveOf({
    patterns: [
      {
        id: 20,
        name: '线荷载',
        kind: 'dead',
        loads: [{ kind: 'line', member: 1, direction: 'global-Z', q: -10000 }],
      },
    ],
    massSources: [
      { id: 10, name: '源', selfWeight: false, loadPatterns: [{ pattern: '线荷载', factor: 2 }] },
    ],
    loadCases: [
      {
        name: '模态',
        type: 'modal',
        spec: { type: 'modal', numModes: 3, method: 'eigen', massSourceName: '源' },
      },
    ],
  })
  const share = (10000 * 6 * 2) / STANDARD_GRAVITY / 2
  assert.deepEqual(derived.model.cases?.[0]?.massSource?.nodalMasses, [
    { node: 1, values: [share, share, share, 0, 0, 0] },
    { node: 2, values: [share, share, share, 0, 0, 0] },
  ])

  for (const direction of ['local-y', 'global-X'] as const) {
    assert.throws(
      () =>
        deriveOf({
          patterns: [
            {
              id: 20,
              name: '线荷载',
              kind: 'dead',
              loads: [{ kind: 'line', member: 1, direction, q: -10000 }],
            },
          ],
          massSources: [{ id: 10, name: '源', loadPatterns: [{ pattern: '线荷载' }] }],
          loadCases: [
            {
              name: '模态',
              type: 'modal',
              spec: { type: 'modal', numModes: 3, method: 'eigen', massSourceName: '源' },
            },
          ],
        }),
      (error: unknown) =>
        /mass-source-pattern-direction-unsupported/.test(String(error)) &&
        /global-Z/.test(String(error)) &&
        new RegExp(direction).test(String(error)),
    )
  }
})

test('派生质量源：面荷载 global-Z → |q|×面积/g 按角点均分；多边形面积用 Newell', () => {
  const derived = deriveAnalysisModel(
    slabDocument({
      patterns: [
        {
          id: 20,
          name: '楼面恒载',
          kind: 'dead',
          // 6 m × 4 m = 24 m²，|q| = 1000 N/m² → 24000 N → 24000/g，4 个角点各 1/4。
          loads: [{ kind: 'surface', member: 4, direction: 'global-Z', q: -1000 }],
        },
      ],
      massSources: [{ id: 10, name: '源', selfWeight: false, loadPatterns: [{ pattern: '楼面恒载' }] }],
      loadCases: [
        {
          name: '模态',
          type: 'modal',
          spec: { type: 'modal', numModes: 3, method: 'eigen', massSourceName: '源' },
        },
      ],
    }),
  )
  const share = (1000 * 24) / STANDARD_GRAVITY / 4
  const masses = derived.model.cases?.[0]?.massSource?.nodalMasses ?? []
  assert.equal(masses.length, 4, '四个角点各得一份质量')
  for (const entry of masses) {
    assert.deepEqual(entry.values, [share, share, share, 0, 0, 0])
  }
})

test('派生质量源：面荷载方向不是 global-Z → 显式拒绝（点名样式与荷载）', () => {
  assert.throws(
    () =>
      deriveAnalysisModel(
        slabDocument({
          patterns: [
            {
              id: 20,
              name: '墙面风压',
              kind: 'wind',
              loads: [{ kind: 'surface', member: 4, direction: 'local-z', q: -500 }],
            },
          ],
          massSources: [{ id: 10, name: '源', loadPatterns: [{ pattern: '墙面风压' }] }],
          loadCases: [
            {
              name: '模态',
              type: 'modal',
              spec: { type: 'modal', numModes: 3, method: 'eigen', massSourceName: '源' },
            },
          ],
        }),
      ),
    (error: unknown) =>
      /mass-source-pattern-direction-unsupported/.test(String(error)) &&
      /墙面风压/.test(String(error)) &&
      /local-z/.test(String(error)),
  )
})

test('派生质量源：混合合法/非法荷载 → 派生失败并点名非法的那条', () => {
  assert.throws(
    () =>
      deriveOf({
        patterns: [
          {
            id: 20,
            name: '混合样式',
            kind: 'dead',
            loads: [
              { kind: 'nodal', member: 1, end: 'j', components: { fz: -1000 } },
              { kind: 'line', member: 1, direction: 'local-y', q: -10000 },
            ],
          },
        ],
        massSources: [{ id: 10, name: '源', selfWeight: false, loadPatterns: [{ pattern: '混合样式' }] }],
        loadCases: [
          {
            name: '模态',
            type: 'modal',
            spec: { type: 'modal', numModes: 3, method: 'eigen', massSourceName: '源' },
          },
        ],
      }),
    (error: unknown) =>
      /mass-source-pattern-direction-unsupported/.test(String(error)) &&
      /混合样式/.test(String(error)) &&
      /loads\[1\]/.test(String(error)),
  )
})

test('派生质量源：零集度不产生节点质量（不制造 0 值噪声）', () => {
  const derived = deriveOf({
    patterns: [
      {
        id: 20,
        name: '零线荷载',
        kind: 'dead',
        loads: [{ kind: 'line', member: 1, direction: 'global-Z', q: 0 }],
      },
    ],
    massSources: [{ id: 10, name: '源', selfWeight: true, loadPatterns: [{ pattern: '零线荷载' }] }],
    loadCases: [
      {
        name: '模态',
        type: 'modal',
        spec: { type: 'modal', numModes: 3, method: 'eigen', massSourceName: '源' },
      },
    ],
  })
  assert.deepEqual(derived.model.cases?.[0]?.massSource?.nodalMasses, [])
})

test('派生质量源：温度 / 强制位移样式继续显式拒绝', () => {
  const nonWeightLoads: Load[] = [
    { kind: 'temperature', member: 1, dtUniform: 10 },
    { kind: 'strain', member: 1, eps0: 0.001 },
    { kind: 'displacement', member: 1, end: 'j', components: { ux: 0.01 } },
  ]
  for (const load of nonWeightLoads) {
    assert.throws(
      () =>
        deriveOf({
          patterns: [{ id: 20, name: '非重量', kind: 'dead', loads: [load] }],
          massSources: [{ id: 10, name: '源', loadPatterns: [{ pattern: '非重量' }] }],
          loadCases: [
            {
              name: '模态',
              type: 'modal',
              spec: { type: 'modal', numModes: 3, method: 'eigen', massSourceName: '源' },
            },
          ],
        }),
      (error: unknown) =>
        /mass-source-pattern-kind-unsupported/.test(String(error)) &&
        /不是重量/.test(String(error)),
    )
  }
})

test('派生质量源：selfWeight=false 且没有任何质量贡献 → 显式失败（质量矩阵会全零）', () => {
  assert.throws(
    () =>
      deriveOf({
        massSources: [{ id: 10, name: '空源', selfWeight: false }],
        loadCases: [
          {
            name: '模态',
            type: 'modal',
            spec: { type: 'modal', numModes: 3, method: 'eigen', massSourceName: '空源' },
          },
        ],
      }),
    /mass-source-empty/,
  )
})

test('派生质量源：3 自由度模型给转动惯量 → 显式失败（没有转动自由度可施加）', () => {
  assert.throws(
    () =>
      deriveAnalysisModel(
        cantileverDocument({
          massSources: [
            {
              id: 10,
              name: '设备',
              addedMasses: [{ target: { member: 1, end: 'j' }, components: [0, 0, 0, 0, 0, 5] }],
            },
          ],
          loadCases: [
            {
              name: '模态',
              type: 'modal',
              spec: { type: 'modal', numModes: 3, method: 'eigen', massSourceName: '设备' },
            },
          ],
        }),
        { ...DEFAULT_RULES, dofs: 3 },
      ),
    /mass-source-added-rotation-unsupported/,
  )
})

test('质量源改名：同一条撤销命令里把工况引用一起改掉；删除被引用源被拒绝', () => {
  const store = new StructModelStore(
    cantileverDocument({
      massSources: [{ id: 10, name: '设备', addedMasses: [{ target: { member: 1, end: 'j' }, components: [1, 0, 0, 0, 0, 0] }] }],
      loadCases: [
        {
          name: '模态',
          type: 'modal',
          spec: { type: 'modal', numModes: 3, method: 'eigen', massSourceName: '设备' },
        },
      ],
    }),
  )
  assert.throws(() => store.removeMassSource(10), /仍被 1 个工况引用/)

  store.updateMassSource(10, { name: '设备改名', addedMasses: [] })
  const document = store.documentV8()
  // 断言说明：用例只读 `spec.massSourceName`；工况类型由 store 保证是 modal，
  // 这里不为了读一个可选字符串字段去构造完整判别联合收窄。
  const specOf = (doc: ProjectDocumentV8) =>
    doc.loadCases[0]?.spec as { readonly massSourceName?: string } | undefined
  assert.equal(specOf(document)?.massSourceName, '设备改名')
  store.undo()
  assert.equal(specOf(store.documentV8())?.massSourceName, '设备')
  assert.equal(store.documentV8().massSources?.[0]?.name, '设备')
})

test('质量源 CRUD 可撤销、且占用 nextId 高水位（不会与其它实体撞号）', () => {
  const store = new StructModelStore(cantileverDocument())
  const before = store.documentV8().nextId
  const id = store.addMassSource({ name: '新源', addedMasses: [] })
  assert.equal(id, before)
  assert.equal(store.documentV8().nextId, before + 1)
  store.undo()
  assert.equal(store.documentV8().massSources?.length ?? 0, 0)
  assert.equal(store.documentV8().nextId, before)
})
