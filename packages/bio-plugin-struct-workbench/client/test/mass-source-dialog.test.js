/**
 * 命名质量源对话框的**纯函数层**与模型树/工况下拉的决策点。
 *
 * 这里锁的是"用户能不能被静默改坏文档/结果"：
 *  - 保留名（dead / dead+live）与 legacy 混用必须被拒绝；
 *  - 节点荷载与 global-Z 的线/面荷载能转质量；local / 水平方向与其它种类
 *    必须显式报错而不是静默忽略；
 *  - selfWeight=false 且没有任何质量贡献必须被拦住（否则质量矩阵全零）；
 *  - 附加质量 6 个分量必须有限非负且至少一个非零。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  MASS_COMPONENT_KEYS,
  blankMassSourceDraft,
  massSourceDraftErrors,
  massSourceDraftOf,
  massSourceFromDraft,
  massSourceRowLabel,
} from '../mass-source-dialog.js'
import { buildModelTree } from '../model-tree.js'
import { draftFromCase, buildCaseDefinition, caseDraftErrors } from '../case-dialog.js'

/** 最小上下文：两个构件、节点 / 线 / 面（含 local 方向）荷载样式。 */
function context(overrides = {}) {
  return {
    patterns: [
      {
        id: 1,
        name: '节点荷载',
        kind: 'dead',
        loads: [{ kind: 'nodal', member: 1, end: 'j', components: { fz: -1000 } }],
      },
      {
        id: 2,
        name: '线荷载',
        kind: 'dead',
        loads: [{ kind: 'line', member: 1, direction: 'global-Z', q: -1000 }],
      },
      {
        id: 3,
        name: '局部线荷载',
        kind: 'dead',
        loads: [{ kind: 'line', member: 1, direction: 'local-y', q: -1000 }],
      },
      {
        id: 4,
        name: '面荷载',
        kind: 'dead',
        loads: [{ kind: 'surface', member: 2, direction: 'global-Z', q: -1000 }],
      },
      {
        id: 5,
        name: '局部面荷载',
        kind: 'dead',
        loads: [{ kind: 'surface', member: 2, direction: 'local-z', q: -1000 }],
      },
    ],
    members: [
      { id: 1, kind: 'frame' },
      { id: 2, kind: 'frame' },
    ],
    massSources: [],
    ...overrides,
  }
}

test('质量源草稿：合法定义通过校验，6 分量映射到文档形状', () => {
  const draft = {
    name: '设备质量源',
    selfWeight: false,
    loadPatterns: [{ pattern: '节点荷载', factor: '2' }],
    addedMasses: [
      {
        member: '2',
        end: 'i',
        components: ['1000', '1000', '1000', '0', '0', '0'],
      },
    ],
  }
  assert.deepEqual(massSourceDraftErrors(draft, context()), [])
  assert.deepEqual(massSourceFromDraft(draft), {
    name: '设备质量源',
    selfWeight: false,
    loadPatterns: [{ pattern: '节点荷载', factor: 2 }],
    addedMasses: [
      { target: { member: 2, end: 'i' }, components: [1000, 1000, 1000, 0, 0, 0] },
    ],
  })
})

test('质量源草稿：空名 / 重名 / 保留名各自报错', () => {
  const draft = blankMassSourceDraft()
  assert.ok(massSourceDraftErrors(draft, context()).some((error) => error.field === 'name'))

  const duplicate = { ...draft, name: '已有源' }
  assert.match(
    massSourceDraftErrors(duplicate, context({ massSources: [{ id: 9, name: '已有源' }] })).find(
      (error) => error.field === 'name',
    ).message,
    /已存在|唯一/,
  )

  for (const name of ['dead', 'dead+live']) {
    const reserved = { ...draft, name }
    assert.match(
      massSourceDraftErrors(reserved, context()).find((error) => error.field === 'name').message,
      /dead/,
    )
  }
})

test('质量源草稿：global-Z 线/面荷载可转质量；local 方向 / 不存在样式 / 非法系数 → 样式行报错', () => {
  const base = {
    name: '源',
    selfWeight: true,
    loadPatterns: [{ pattern: '线荷载', factor: '1' }],
    addedMasses: [],
  }
  // global-Z 线荷载：合力 |q|×长度/g，可转质量，不再报错。
  assert.deepEqual(massSourceDraftErrors(base, context()), [])
  // global-Z 面荷载同理。
  assert.deepEqual(
    massSourceDraftErrors(
      { ...base, loadPatterns: [{ pattern: '面荷载', factor: '1' }] },
      context(),
    ),
    [],
  )

  // local 方向（线 / 面）→ 明确报"只支持 global-Z"，而不是含混的"不支持"。
  for (const pattern of ['局部线荷载', '局部面荷载']) {
    const draft = { ...base, loadPatterns: [{ pattern, factor: '1' }] }
    const message = massSourceDraftErrors(draft, context()).find(
      (error) => error.field === 'loadPatterns.0.pattern',
    )?.message
    assert.match(message ?? '', /global-Z/)
    assert.match(message ?? '', /local/)
  }

  const missing = { ...base, loadPatterns: [{ pattern: '不存在', factor: '1' }] }
  assert.match(
    massSourceDraftErrors(missing, context()).find(
      (error) => error.field === 'loadPatterns.0.pattern',
    ).message,
    /不在当前文档/,
  )

  const negativeFactor = {
    ...base,
    loadPatterns: [{ pattern: '节点荷载', factor: '-1' }],
  }
  assert.match(
    massSourceDraftErrors(negativeFactor, context()).find(
      (error) => error.field === 'loadPatterns.0.factor',
    ).message,
    /非负/,
  )
})

test('质量源草稿：附加质量的分量必须有限非负、至少一个非零、构件存在', () => {
  const base = {
    name: '源',
    selfWeight: true,
    loadPatterns: [],
    addedMasses: [],
  }
  const noMember = {
    ...base,
    addedMasses: [{ member: '', end: 'j', components: ['1', '0', '0', '0', '0', '0'] }],
  }
  assert.ok(
    massSourceDraftErrors(noMember, context()).some(
      (error) => error.field === 'addedMasses.0.member',
    ),
  )

  const negative = {
    ...base,
    addedMasses: [{ member: '1', end: 'j', components: ['1', '-1', '0', '0', '0', '0'] }],
  }
  assert.ok(
    massSourceDraftErrors(negative, context()).some((error) =>
      error.field.startsWith('addedMasses.0.components.'),
    ),
  )

  const allZero = {
    ...base,
    addedMasses: [{ member: '1', end: 'j', components: ['0', '0', '0', '0', '0', '0'] }],
  }
  assert.ok(
    massSourceDraftErrors(allZero, context()).some(
      (error) => error.field === 'addedMasses.0.components.0',
    ),
  )
})

test('质量源草稿：selfWeight=false 且没有任何质量贡献 → 拦住（质量矩阵会全零）', () => {
  const draft = {
    name: '空源',
    selfWeight: false,
    loadPatterns: [],
    addedMasses: [],
  }
  const error = massSourceDraftErrors(draft, context()).find((item) => item.field === 'selfWeight')
  assert.ok(error)
  assert.match(error.message, /全为零|至少/)
})

test('质量源行标签：名称 + 自重开关 + 样式数 + 附加质量数', () => {
  const label = massSourceRowLabel({
    id: 7,
    name: '设备',
    selfWeight: false,
    loadPatterns: [{ pattern: '节点荷载' }],
    addedMasses: [{ target: { member: 1, end: 'j' }, components: [1, 0, 0, 0, 0, 0] }],
  })
  assert.match(label, /设备/)
  assert.match(label, /不计自重/)
  assert.match(label, /1 样式/)
  assert.match(label, /1 附加质量/)
})

test('质量源草稿回填：缺省 selfWeight = true；分量按 6 项补空串', () => {
  const draft = massSourceDraftOf({
    id: 3,
    name: '源',
    addedMasses: [{ target: { member: 1, end: 'j' }, components: [1, 2, 3, 4, 5, 6] }],
  })
  assert.equal(draft.selfWeight, true)
  assert.equal(MASS_COMPONENT_KEYS.length, 6)
  assert.deepEqual(draft.addedMasses[0].components, ['1', '2', '3', '4', '5', '6'])
})

test('模型树：质量源组出现并显示引用数；点击行带质量源对象', () => {
  const document = {
    formatVersion: 7,
    guid: '00000000-0000-4000-8000-000000000001',
    name: 't',
    units: 'SI',
    conventions: 'bio/v1',
    specializations: [],
    codes: [],
    nextId: 20,
    nextJointId: 1,
    joints: [],
    members: [],
    frameSections: [],
    surfaceSections: [],
    materials: [],
    groups: [],
    supports: [],
    patterns: [],
    massSources: [{ id: 10, name: '设备', selfWeight: false, addedMasses: [] }],
    loadCases: [],
    loadCombinations: [],
    analysisConfig: {
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    },
  }
  const model = buildModelTree({
    document,
    definitionsUsage: { materials: {}, frameSections: {}, functions: {}, massSources: { 10: 2 } },
  })
  const group = model.groups.find((candidate) => candidate.key === 'mass-sources')
  assert.ok(group, '模型树应有质量源分组')
  assert.equal(group.count, 1)
  assert.equal(group.items[0].detail, '被 2 个工况引用')
  assert.equal(group.items[0].massSource.name, '设备')
})

test('工况：模态下拉能选命名质量源并写出 massSourceName（不写 legacy）', () => {
  const document = {
    loadCases: [],
    patterns: [],
    members: [],
    massSources: [{ id: 10, name: '设备' }],
  }
  const draft = draftFromCase({
    name: '模态',
    type: 'modal',
    spec: { type: 'modal', numModes: 3, method: 'eigen' },
  })
  draft.params.massSourceName = '设备'
  assert.deepEqual(caseDraftErrors(draft, document), [])
  const definition = buildCaseDefinition(draft)
  assert.equal(definition.spec.massSourceName, '设备')
  assert.equal(definition.spec.massSource, undefined)
})

test('工况：选不存在的质量源 → 校验拒绝；legacy 与命名源不能同时生效', () => {
  const document = { loadCases: [], patterns: [], members: [], massSources: [] }
  const draft = draftFromCase({
    name: '模态',
    type: 'modal',
    spec: { type: 'modal', numModes: 3, method: 'eigen' },
  })
  draft.params.massSourceName = '不存在'
  assert.match(
    caseDraftErrors(draft, document).find((error) => error.field === 'spec.massSourceName').message,
    /不在当前文档/,
  )

  const legacy = draftFromCase({
    name: '旧模态',
    type: 'modal',
    spec: { type: 'modal', numModes: 3, massSource: 'dead', method: 'eigen' },
  })
  legacy.params.massSourceName = '设备'
  assert.match(
    caseDraftErrors(legacy, document).find((error) => error.field === 'spec.massSourceName')
      .message,
    /不能同时|只保留/,
  )
})
