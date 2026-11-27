/**
 * 视口 store 里**结果步 / 原始构形**状态的单元测试（`node --test`，直接 import 单例 store）。
 *
 * 钉住的决策点：
 *
 *  1. `resultStep` 默认 1；时程帧越界夹到最后一帧；非法值忽略；同值不 emit；
 *  2. `activeDisplacements()`：时程取第 `resultStep` 帧、静力取 `cases` 位移；
 *  3. 换工况 / 落地新求解结果 → 步号回到 1；**新的求解结果没有时程历史时清空**
 *     （不能沿用上一份的帧）；
 *  4. `hasAvailableResult('deformation')` 认时程结果（它没有 `cases` 条目）；
 *  5. `showUndeformed` 默认 **false**（用户 2026-11-27 裁决：变形视图默认不叠加原构架）。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { applySolutionPayload, store } from './store.js'

const DOCUMENT = {
  loadCases: [
    { name: '恒载', type: 'linear-static' },
    { name: '时程', type: 'time-history' },
    { name: '非线性', type: 'nonlinear-static' },
    { name: '模态', type: 'modal' },
  ],
}

const TIME_HISTORIES = {
  时程: {
    caseName: '时程',
    dt: 0.01,
    steps: 2,
    displacements: [
      [0.001, 0, 0, 0, 0, 0],
      [0.002, 0, 0, 0, 0, 0],
      [0.003, 0, 0, 0, 0, 0],
    ],
  },
}

function resetStore() {
  store.solution = null
  store.timeHistories = null
  store.modal = null
  store.buckling = null
  store.modeOrder = 1
  store.resultStep = 1
  store.caseName = null
  store.document = null
  store.resultView = 'deformation'
  store.geometry = null
  store.showUndeformed = false
}

function timeHistoryStore() {
  resetStore()
  store.document = DOCUMENT
  store.caseName = '时程'
  store.timeHistories = TIME_HISTORIES
  store.solution = { dofs: 6, cases: [] }
}

/** 统计 emit 次数（store 的订阅是全局的，测完必须退订）。 */
function countEmits() {
  const counter = { count: 0 }
  const off = store.subscribe(() => {
    counter.count += 1
  })
  counter.off = off
  return counter
}

/* ─────────────────────────── 默认值 / 帧切换 ─────────────────────────── */

test('默认：resultStep = 1；showUndeformed = false（变形视图默认不叠加原构架）', () => {
  resetStore()
  assert.equal(store.resultStep, 1)
  assert.equal(store.showUndeformed, false)
})

test('时程：activeDisplacements 取当前帧；切换 emit 一次；越界夹到最后一帧', () => {
  timeHistoryStore()
  const counter = countEmits()
  try {
    assert.deepEqual(store.activeDisplacements(), [0.001, 0, 0, 0, 0, 0])

    store.setResultStep(3)
    assert.equal(store.resultStep, 3)
    assert.deepEqual(store.activeDisplacements(), [0.003, 0, 0, 0, 0, 0])
    assert.equal(counter.count, 1, '换帧只重建一次')

    store.setResultStep(3)
    assert.equal(counter.count, 1, '同值重复设置不 emit')

    store.setResultStep(99)
    assert.equal(store.resultStep, 3, '越界夹到最后一帧')
    assert.equal(counter.count, 1, '夹完与当前值相同，不再 emit')

    for (const bad of [0, -1, 1.5, Number.NaN, '2', null, undefined, {}]) {
      store.setResultStep(bad)
    }
    assert.equal(store.resultStep, 3, '非法步号被忽略')
  } finally {
    counter.off()
  }
})

test('全部求解：默认工况按文档顺序取（恒载），不是求解器先算出的屈曲参考', () => {
  resetStore()
  store.document = {
    loadCases: [
      { name: '恒载', type: 'linear-static' },
      { name: '屈曲参考', type: 'linear-static' },
      { name: '风X', type: 'linear-static' },
    ],
  }
  // 求解器返回顺序把屈曲参考排在第一（它是屈曲分析的依赖工况）。
  applySolutionPayload({
    dofs: 6,
    cases: [
      { name: '屈曲参考', displacements: [0, 0, 0], reactions: [] },
      { name: '恒载', displacements: [0, 0, 0], reactions: [] },
      { name: '风X', displacements: [0, 0, 0], reactions: [] },
    ],
  })
  assert.equal(store.caseName, '恒载', '回退到文档里第一条有结果的工况')
})

test('时程：换工况 / 新求解结果把步号复位到 1；新结果没有时程历史就清空', () => {
  timeHistoryStore()
  store.setResultStep(3)
  store.setCase('恒载')
  assert.equal(store.resultStep, 1, '换工况回到第 1 步')

  timeHistoryStore()
  store.setResultStep(2)
  applySolutionPayload({
    dofs: 6,
    cases: [{ name: '恒载', displacements: [0, 0, 0], reactions: [] }],
    timeHistories: TIME_HISTORIES,
  })
  assert.equal(store.resultStep, 1, '新结果把步号复位')
  assert.equal(store.caseName, '恒载', '当前工况不在结果里时退到第一条')
  assert.ok(store.timeHistories !== null)

  applySolutionPayload({
    dofs: 6,
    cases: [{ name: '恒载', displacements: [0, 0, 0], reactions: [] }],
  })
  assert.equal(store.timeHistories, null, '新结果没有时程历史 → 清空上一份')
})

/* ─────────────────────── 可用性 / 静力 / 非线性 ─────────────────────── */

test('时程求解响应（cases 为空）不能把当前工况清成 null', () => {
  timeHistoryStore()
  applySolutionPayload({ dofs: 6, cases: [], timeHistories: TIME_HISTORIES })
  assert.equal(store.caseName, '时程', '时程结果的 cases 为空是正常的，不能据此清空 caseName')
  assert.equal(store.stepAvailability().kind, 'time')
  assert.equal(store.stepAvailability().count, 3)
})

test('hasAvailableResult：时程结果没有 cases 条目，变形视图仍算可用', () => {
  timeHistoryStore()
  assert.equal(store.hasAvailableResult('deformation'), true)

  // 只清历史、保留 solution：时程工况已经没有可画的变形数据。
  store.timeHistories = null
  assert.equal(store.hasAvailableResult('deformation'), false)
})

test('截断时程：没有可画帧，禁用下拉且不假装「第 1 步」', () => {
  timeHistoryStore()
  store.timeHistories = {
    时程: { dt: 0.01, steps: 500, truncated: true, truncatedReason: '历史过大，未下发' },
  }
  const availability = store.stepAvailability()
  assert.equal(availability.count, 0)
  assert.equal(availability.reason, '历史过大，未下发')
  assert.equal(store.activeDisplacements(), null)
  assert.equal(store.hasAvailableResult('deformation'), false)
})

test('线性静力：1 步；activeDisplacements 取 cases 位移', () => {
  resetStore()
  store.document = DOCUMENT
  store.caseName = '恒载'
  store.solution = {
    dofs: 6,
    cases: [{ name: '恒载', displacements: [0.001, 0, 0, 0, 0, 0], reactions: [] }],
  }
  const availability = store.stepAvailability()
  assert.deepEqual(availability, { kind: 'static', count: 1, reason: null })
  assert.deepEqual(store.activeDisplacements(), [0.001, 0, 0, 0, 0, 0])
})

test('非线性静力：1 步 + 仅末态原因；maxDisplacement 按当前帧算', () => {
  resetStore()
  store.document = DOCUMENT
  store.caseName = '非线性'
  store.solution = {
    dofs: 6,
    cases: [{ name: '非线性', displacements: [0.004, 0, 0, 0, 0, 0], reactions: [] }],
  }
  store.geometry = { nodes: [{ id: 1 }] }
  const availability = store.stepAvailability()
  assert.equal(availability.count, 1)
  assert.match(availability.reason, /只导出末态位移/)
  assert.equal(store.maxDisplacement().millimetres, 4)

  // 时程换帧后最大位移跟着换（自动放大倍数同口径）。
  timeHistoryStore()
  store.geometry = { nodes: [{ id: 1 }] }
  assert.equal(store.maxDisplacement().millimetres, 1)
  store.setResultStep(3)
  assert.equal(store.maxDisplacement().millimetres, 3)
})

test('非变形/振型视图：步 / 阶次下拉禁用并给出原因', () => {
  resetStore()
  store.resultView = 'momentY'
  store.document = DOCUMENT
  store.caseName = '恒载'
  const availability = store.stepAvailability()
  assert.equal(availability.kind, 'none')
  assert.match(availability.reason, /变形与振型/)
})
