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
