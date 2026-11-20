import assert from 'node:assert/strict'
import { test } from 'node:test'

import { hashAnalysisModel } from './solver.ts'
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
    loadCases: [
      {
        name: '恒载',
        forces: [{ node: 2, dof: 2, value: -1000 }],
        elementLoads: [{ element: 1, components: [0, -8000, 0, 0, 0, 0] }],
      },
      { name: '活载', forces: [{ node: 2, dof: 2, value: -500 }] },
    ],
    combinations: [{ name: '基本组合', factors: { 恒载: 1.2, 活载: 1.4 } }],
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
    combinations: [{ factors: { 活载: 1.4, 恒载: 1.2 }, name: '基本组合' }],
    loadCases: [
      {
        elementLoads: [{ components: [0, -8000, 0, 0, 0, 0], element: 1 }],
        name: '恒载',
        forces: [{ value: -1000, dof: 2, node: 2 }],
      },
      { name: '活载', forces: [{ node: 2, dof: 2, value: -500 }] },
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

test('哈希：element.releases 参与哈希（含 i/j 端与组合的区别）', () => {
  const base = baseModel()
  const baseHash = hashAnalysisModel(base)
  const element = base.elements[0]!

  const iEnd: AnalysisModel = {
    ...base,
    elements: [{ ...element, releases: { i: ['ry', 'rz'] } }],
  }
  const jEnd: AnalysisModel = {
    ...base,
    elements: [{ ...element, releases: { j: ['ry', 'rz'] } }],
  }
  const bothEnds: AnalysisModel = {
    ...base,
    elements: [{ ...element, releases: { i: ['ry', 'rz'], j: ['ry', 'rz'] } }],
  }
  const singleAxis: AnalysisModel = {
    ...base,
    elements: [{ ...element, releases: { i: ['ry'] } }],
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

test('哈希：elementLoad.components 参与哈希', () => {
  const base = baseModel()
  const loadCase = base.loadCases![0]!
  const changed: AnalysisModel = {
    ...base,
    loadCases: [
      { ...loadCase, elementLoads: [{ element: 1, components: [0, 0, -9000, 0, 0, 0] }] },
      base.loadCases![1]!,
    ],
  }
  assert.notEqual(hashAnalysisModel(changed), hashAnalysisModel(base))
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
