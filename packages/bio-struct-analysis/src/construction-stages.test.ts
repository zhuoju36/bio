/**
 * 阶段哈希（IR 层）：`hashStagedAnalysis` 的敏感性矩阵。
 *
 * ⚠️ v3 的 `documentStages` 文档契约与阶段校验测试已在 ADR-0024 P1 中删除：
 * 施工阶段现在是一类工况（`staged-construction` 的 `spec.stages`），
 * 阶段荷载 / 构件激活的**深度校验**（壳的阶段化、支座 / Link 的阶段化、
 * 阶段自重缺材料等）属于 P2/P4 的工况步与状态传递，等内核能力落地后
 * 在校验器里重建。本文件保留不依赖文档 schema 的阶段哈希契约。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { hashAnalysisModel, hashStagedAnalysis } from './solver.ts'
import type { AnalysisModel } from './model.ts'

/* ─────────────────── 阶段哈希：敏感性矩阵 ─────────────────── */

/** 最小可独立哈希的阶段子 IR（stage 1）。 */
function stageOneModel(): AnalysisModel {
  return {
    dofs: 6,
    nodes: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [3, 0, 0] },
    ],
    elements: [
      { id: 1, type: 'frame3d', nodes: [1, 2], props: { E: 3.0e10, A: 0.18 } },
    ],
    restraints: [{ node: 1, fixed: 0b111111 }],
    cases: [{ name: '第 1 段', type: 'linear-static', spec: { type: 'linear-static' }, gravity: 1, gravityElements: [1] }],
  }
}

/** 最小可独立哈希的阶段子 IR（stage 2，多一个单元 / 结点）。 */
function stageTwoModel(): AnalysisModel {
  return {
    dofs: 6,
    nodes: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [3, 0, 0] },
      { id: 3, coords: [6, 0, 0] },
    ],
    elements: [
      { id: 1, type: 'frame3d', nodes: [1, 2], props: { E: 3.0e10, A: 0.18 } },
      { id: 2, type: 'frame3d', nodes: [2, 3], props: { E: 3.0e10, A: 0.18 } },
    ],
    restraints: [{ node: 1, fixed: 0b111111 }],
    cases: [{ name: '第 2 段', type: 'linear-static', spec: { type: 'linear-static' }, gravity: 1, gravityElements: [2] }],
  }
}

test('阶段哈希：同一阶段序列重复哈希逐位相同', () => {
  const stages = [
    { name: '第 1 段', model: stageOneModel() },
    { name: '第 2 段', model: stageTwoModel() },
  ]
  const first = hashStagedAnalysis(stages)
  assert.match(first, /^[0-9a-f]{8}$/)
  assert.equal(
    hashStagedAnalysis([
      { name: '第 1 段', model: stageOneModel() },
      { name: '第 2 段', model: stageTwoModel() },
    ]),
    first,
  )
})

test('阶段哈希：交换阶段顺序 → 哈希变（数组顺序 = 施工顺序）', () => {
  const one = { name: '第 1 段', model: stageOneModel() }
  const two = { name: '第 2 段', model: stageTwoModel() }
  assert.notEqual(hashStagedAnalysis([one, two]), hashStagedAnalysis([two, one]))
})

test('阶段哈希：激活集合变化 → 哈希变', () => {
  const base = { name: '第 1 段', model: stageOneModel() }
  const one = stageOneModel()
  const moreActive: AnalysisModel = {
    ...one,
    nodes: [...one.nodes, { id: 3, coords: [6, 0, 0] }],
    elements: [
      ...(one.elements ?? []),
      { id: 2, type: 'frame3d', nodes: [2, 3], props: { E: 3.0e10, A: 0.18 } },
    ],
  }
  assert.notEqual(
    hashStagedAnalysis([base]),
    hashStagedAnalysis([{ name: '第 1 段', model: moreActive }]),
  )
})

test('阶段哈希：阶段荷载（系数 / gravityElements）变化 → 哈希变', () => {
  const base = stageOneModel()
  const heavier: AnalysisModel = {
    ...base,
    cases: [{ name: '第 1 段', type: 'linear-static', spec: { type: 'linear-static' }, gravity: 2, gravityElements: [1] }],
  }
  const widerScope: AnalysisModel = {
    ...base,
    cases: [{ name: '第 1 段', type: 'linear-static', spec: { type: 'linear-static' }, gravity: 1, gravityElements: [1, 2] }],
  }
  assert.notEqual(
    hashStagedAnalysis([{ name: '第 1 段', model: base }]),
    hashStagedAnalysis([{ name: '第 1 段', model: heavier }]),
  )
  assert.notEqual(
    hashStagedAnalysis([{ name: '第 1 段', model: base }]),
    hashStagedAnalysis([{ name: '第 1 段', model: widerScope }]),
  )
})

test('阶段哈希：阶段名变化 → 哈希变', () => {
  const model = stageOneModel()
  assert.notEqual(
    hashStagedAnalysis([{ name: '第 1 段', model }]),
    hashStagedAnalysis([{ name: '改名', model }]),
  )
})

test('阶段哈希：阶段 id 不参与哈希（元组里只有 name + 子模型哈希）', () => {
  // 哈希输入里根本没有 id 字段：额外携带 stage 对象（含 id）不改变结果。
  const model = stageOneModel()
  const withId = {
    name: '第 1 段',
    model,
    // 断言说明：这些字段不在 hashStagedAnalysis 的入参类型里，运行时多传会被忽略。
    stage: { id: 51, name: '第 1 段', activates: [1], loads: [] },
  } as unknown as { readonly name: string; readonly model: AnalysisModel }
  assert.equal(
    hashStagedAnalysis([withId]),
    hashStagedAnalysis([{ name: '第 1 段', model }]),
  )
})

test('阶段哈希：与一次性模型哈希不同槽（阶段化 ≠ 一次性的 inputHash）', () => {
  const model = stageOneModel()
  assert.notEqual(hashStagedAnalysis([{ name: '第 1 段', model }]), hashAnalysisModel(model))
})

test('阶段哈希：子模型变化（任意影响结果的字段）都会传导到阶段哈希', () => {
  const base = stageOneModel()
  const changed: AnalysisModel = {
    ...base,
    elements: [{ id: 1, type: 'frame3d', nodes: [1, 2], props: { E: 4.0e10, A: 0.18 } }],
  }
  assert.notEqual(hashAnalysisModel(base), hashAnalysisModel(changed))
  assert.notEqual(
    hashStagedAnalysis([{ name: '第 1 段', model: base }]),
    hashStagedAnalysis([{ name: '第 1 段', model: changed }]),
  )
})
