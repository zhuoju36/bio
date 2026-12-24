/**
 * 证据：`inputHash` 必须随**该工况的 spec** 变化（ADR-0024 §2：换 numModes /
 * referenceCase / dt 必须让旧结果过期）。
 *
 * 这几条是 P2 的硬门之一：若哈希只看荷载、不看 spec，把模态阶数从 3 改成 10
 * 后旧频率结果会被判为"仍然有效"——用户看到的是"改了设置但结果没变"。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { hashAnalysisModel } from './solver.ts'
import { analysisOptionsOf } from './model.ts'
import type { AnalysisCase, AnalysisModel } from './model.ts'

function modelWith(loadCase: AnalysisCase): AnalysisModel {
  return {
    dofs: 6,
    nodes: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [1, 0, 0] },
    ],
    elements: [
      { id: 1, type: 'frame3d', nodes: [1, 2], props: { E: 2e11, A: 0.01, Iu: 1e-4, Iv: 1e-4, J: 1e-4 } },
    ],
    cases: [loadCase],
  }
}

const MODAL_3: AnalysisCase = {
  name: '模态',
  type: 'modal',
  spec: { type: 'modal', numModes: 3, massSource: 'dead', method: 'eigen' },
}

test('inputHash：换模态阶数必须变哈希', () => {
  const ten: AnalysisCase = {
    ...MODAL_3,
    spec: { type: 'modal', numModes: 10, massSource: 'dead', method: 'eigen' },
  }
  assert.notEqual(hashAnalysisModel(modelWith(MODAL_3)), hashAnalysisModel(modelWith(ten)))
})

test('inputHash：换屈曲参考工况必须变哈希', () => {
  const base: AnalysisCase = {
    name: '屈曲',
    type: 'buckling',
    spec: { type: 'buckling', numModes: 2, referenceCase: '恒载' },
  }
  const other: AnalysisCase = {
    ...base,
    spec: { type: 'buckling', numModes: 2, referenceCase: '风载' },
  }
  assert.notEqual(hashAnalysisModel(modelWith(base)), hashAnalysisModel(modelWith(other)))
})

test('inputHash：换时程步长 / 步数必须变哈希', () => {
  const base: AnalysisCase = {
    name: '时程',
    type: 'time-history',
    spec: { type: 'time-history', linearity: 'linear', method: 'direct', dt: 0.01, steps: 100 },
    timeSeries: [{ node: 1, dof: 0, kind: 'const', a: 1000 }],
  }
  const otherDt: AnalysisCase = { ...base, spec: { ...base.spec, dt: 0.02 } } as AnalysisCase
  const otherSteps: AnalysisCase = { ...base, spec: { ...base.spec, steps: 200 } } as AnalysisCase
  assert.notEqual(hashAnalysisModel(modelWith(base)), hashAnalysisModel(modelWith(otherDt)))
  assert.notEqual(hashAnalysisModel(modelWith(base)), hashAnalysisModel(modelWith(otherSteps)))
})

test('inputHash：组合的 kind 参与哈希（叠加方式本身是输入）', () => {
  const model = modelWith({
    name: '恒载',
    type: 'linear-static',
    spec: { type: 'linear-static' },
    forces: [{ node: 1, dof: 2, value: -1000 }],
  })
  const withLinear: AnalysisModel = {
    ...model,
    combinations: [{ name: 'C', kind: 'linear-add', factors: { 恒载: 1 } }],
  }
  const withEnvelope: AnalysisModel = {
    ...model,
    combinations: [{ name: 'C', kind: 'envelope', factors: { 恒载: 1 } }],
  }
  assert.notEqual(hashAnalysisModel(withLinear), hashAnalysisModel(withEnvelope))
})

test('inputHash：组合的 responseSpectrumRule 参与哈希（B-09）', () => {
  const model = modelWith({
    name: '恒载',
    type: 'linear-static',
    spec: { type: 'linear-static' },
    forces: [{ node: 1, dof: 2, value: -1000 }],
  })
  const withRule = (rule?: 'linear-sum-abs' | 'srss' | 'srss-0.85') =>
    ({
      ...model,
      combinations: [
        {
          name: 'C',
          kind: 'linear-add',
          ...(rule === undefined ? {} : { responseSpectrumRule: rule }),
          factors: { 恒载: 1 },
        },
      ],
    }) as AnalysisModel
  const unset = hashAnalysisModel(withRule())
  const l1 = hashAnalysisModel(withRule('linear-sum-abs'))
  const srss = hashAnalysisModel(withRule('srss'))
  const bidi = hashAnalysisModel(withRule('srss-0.85'))
  assert.equal(new Set([unset, l1, srss, bidi]).size, 4, '缺省 / L1 / SRSS / 0.85 必须是四个不同哈希')
})

test('inputHash：组合的规范类别 category 参与哈希（P3 新增字段）', () => {
  const model = modelWith({
    name: '恒载',
    type: 'linear-static',
    spec: { type: 'linear-static' },
    forces: [{ node: 1, dof: 2, value: -1000 }],
  })
  const fundamental: AnalysisModel = {
    ...model,
    combinations: [
      { name: 'C', kind: 'envelope', category: 'fundamental', factors: { 恒载: 1 } },
    ],
  }
  const characteristic: AnalysisModel = {
    ...model,
    combinations: [
      { name: 'C', kind: 'envelope', category: 'characteristic', factors: { 恒载: 1 } },
    ],
  }
  const unclassified: AnalysisModel = {
    ...model,
    combinations: [{ name: 'C', kind: 'envelope', factors: { 恒载: 1 } }],
  }
  // 类别不进结果数值，但它决定规范口径（验算/出书按哪一档），因此按"输入"处理，
  // 与 kind 同口径进哈希：改类别必须让旧结果过期，避免"拿旧结果套新类别"。
  assert.notEqual(hashAnalysisModel(fundamental), hashAnalysisModel(characteristic))
  // 缺省（未分类）与显式类别是两种声明，哈希也必须区分——否则"补上类别"
  // 会让旧结果看起来仍然有效。
  assert.notEqual(hashAnalysisModel(fundamental), hashAnalysisModel(unclassified))
})

test('inputHash：解析后的 massSource（自重开关 / 节点质量）必须进哈希', () => {
  const base: AnalysisCase = {
    name: '模态',
    type: 'modal',
    spec: { type: 'modal', numModes: 3, massSourceName: '设备', method: 'eigen' },
    massSource: { selfWeight: true, nodalMasses: [] },
  }
  const withMass: AnalysisCase = {
    ...base,
    massSource: {
      selfWeight: true,
      nodalMasses: [{ node: 2, values: [1000, 1000, 1000, 0, 0, 0] }],
    },
  }
  const noSelfWeight: AnalysisCase = {
    ...base,
    massSource: { selfWeight: false, nodalMasses: [] },
  }
  assert.notEqual(hashAnalysisModel(modelWith(base)), hashAnalysisModel(modelWith(withMass)))
  assert.notEqual(hashAnalysisModel(modelWith(base)), hashAnalysisModel(modelWith(noSelfWeight)))
  // 同一输入（对象键序无关）必须得到同一哈希。
  const reordered: AnalysisCase = {
    ...base,
    massSource: {
      nodalMasses: [{ values: [1000, 1000, 1000, 0, 0, 0], node: 2 }],
      selfWeight: true,
    },
  }
  assert.equal(hashAnalysisModel(modelWith(withMass)), hashAnalysisModel(modelWith(reordered)))
})

test('inputHash：模态收敛参数 tolerance / maxIter / subspaceExtra 必须变哈希', () => {
  for (const spec of [
    { tolerance: 1e-8 },
    { maxIter: 120 },
    { subspaceExtra: 12 },
  ]) {
    const changed: AnalysisCase = {
      name: '模态',
      type: 'modal',
      spec: { ...(MODAL_3.spec as { type: 'modal'; numModes: number; method: 'eigen' }), ...spec },
    }
    assert.notEqual(
      hashAnalysisModel(modelWith(MODAL_3)),
      hashAnalysisModel(modelWith(changed)),
      `${JSON.stringify(spec)} 必须让旧模态结果过期，而不是复用旧频率`,
    )
  }
})

test('IR：模态收敛参数进入 analysisOptions.modal；反应谱继承所引用模态工况的同一组参数', () => {
  const modal: AnalysisCase = {
    name: '模态',
    type: 'modal',
    spec: {
      type: 'modal',
      numModes: 3,
      massSource: 'dead',
      method: 'eigen',
      tolerance: 1e-8,
      maxIter: 120,
      subspaceExtra: 12,
    },
  }
  const spectrum: AnalysisCase = {
    name: '反应谱',
    type: 'response-spectrum',
    spec: {
      type: 'response-spectrum',
      modalCase: '模态',
      spectrum: {
        kind: 'inline',
        points: [
          { period: 0.1, value: 2 },
          { period: 2, value: 0.5 },
        ],
        valueKind: 'acceleration',
      },
      combination: 'srss',
      damping: 0.05,
      maxModes: 3,
    },
  }

  assert.deepEqual(analysisOptionsOf(modal).modal, {
    tolerance: 1e-8,
    maxIter: 120,
    subspaceExtra: 12,
  })
  // 反应谱 spec 不重复声明参数；IR 里必须继承所引用模态工况的那一组，
  // 否则 RSA 内部求模态 / 复用 seed 时会悄悄退回内核缺省。
  assert.deepEqual(analysisOptionsOf(spectrum, [modal, spectrum]).modal, {
    tolerance: 1e-8,
    maxIter: 120,
    subspaceExtra: 12,
  })
  // 模态工况没给参数时，反应谱也不凭空补（IR 缺省 = 内核缺省）。
  const modalWithoutOptions: AnalysisCase = {
    name: '模态',
    type: 'modal',
    spec: { type: 'modal', numModes: 3, massSource: 'dead', method: 'eigen' },
  }
  assert.equal(
    analysisOptionsOf(spectrum, [modalWithoutOptions, spectrum]).modal,
    undefined,
  )
})
