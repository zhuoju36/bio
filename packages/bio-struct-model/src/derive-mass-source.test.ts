import assert from 'node:assert/strict'
import { test } from 'node:test'

import { STANDARD_GRAVITY } from '@zhuoju36/bio-struct-analysis'
import type { ProjectDocument } from '@zhuoju36/bio-struct-analysis'

import { DEFAULT_RULES, deriveAnalysisModel } from './derive.ts'
import type { StructModel } from './model.ts'
import { StructModelStore } from './store.ts'

/** 悬臂梁：构件 #1 从 (0,0,0) 到 (6,0,0)；材料有密度。 */
function cantileverDocument(overrides: Partial<StructModel> = {}): StructModel {
  return {
    name: '质量源派生用例',
    sections: [{ id: 2, name: '梁 300×600', shape: 'rect', params: { b: 0.3, h: 0.6 } }],
    materials: [{ id: 3, name: 'C30', kind: 'concrete', E: 3e10, density: 2500 }],
    members: [
      {
        id: 1,
        kind: 'frame',
        sectionId: 2,
        materialId: 3,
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

test('派生质量源：线荷载样式 → 显式失败（不静默忽略质量）', () => {
  assert.throws(
    () =>
      deriveOf({
        patterns: [
          {
            id: 20,
            name: '线荷载',
            kind: 'dead',
            loads: [{ kind: 'line', member: 1, direction: 'global-Z', q: -10000 }],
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
    /mass-source-pattern-kind-unsupported.*节点荷载/s,
  )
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
  const document = store.snapshot()
  // 断言说明：用例只读 `spec.massSourceName`；工况类型由 store 保证是 modal，
  // 这里不为了读一个可选字符串字段去构造完整判别联合收窄。
  const specOf = (doc: ProjectDocument) =>
    doc.loadCases[0]?.spec as { readonly massSourceName?: string } | undefined
  assert.equal(specOf(document)?.massSourceName, '设备改名')
  store.undo()
  assert.equal(specOf(store.snapshot())?.massSourceName, '设备')
  assert.equal(store.snapshot().massSources?.[0]?.name, '设备')
})

test('质量源 CRUD 可撤销、且占用 nextId 高水位（不会与其它实体撞号）', () => {
  const store = new StructModelStore(cantileverDocument())
  const before = store.snapshot().nextId
  const id = store.addMassSource({ name: '新源', addedMasses: [] })
  assert.equal(id, before)
  assert.equal(store.snapshot().nextId, before + 1)
  store.undo()
  assert.equal(store.snapshot().massSources?.length ?? 0, 0)
  assert.equal(store.snapshot().nextId, before)
})
