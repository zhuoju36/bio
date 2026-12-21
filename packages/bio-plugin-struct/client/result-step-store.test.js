/**
 * 视口 store 里**结果步 / 原始构形**状态的单元测试（`node --test`，直接 import 单例）。
 *
 * 钉住的决策点：
 *
 *  1. `resultStep` 默认 1；时程帧越界夹到最后一帧；非法值忽略；同值不 emit；
 *  2. `activeDisplacements()`：时程取第 `resultStep` 帧、非线性取 `stepHistory`
 *     的第 `resultStep` 步、静力取当前工况结果位移；
 *  3. 换工况 / 落地新求解结果 → 步号回到 1；新结果没有该工况 → 当前工况回退；
 *  4. `hasAvailableResult('deformation')` 认当前工况的模态/屈曲/时程/静力；
 *  5. `showUndeformed` 默认 **false**（变形视图默认不叠加原构架）。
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

const TIME_HISTORY = {
  caseName: '时程',
  dt: 0.01,
  steps: 2,
  displacements: [
    [0.001, 0, 0, 0, 0, 0],
    [0.002, 0, 0, 0, 0, 0],
    [0.003, 0, 0, 0, 0, 0],
  ],
}

function resetStore() {
  store.solution = null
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

/** 一份已经恢复的时程结果（按工况判别联合）。 */
function timeHistoryStore() {
  resetStore()
  store.document = DOCUMENT
  store.caseName = '时程'
  store.solution = {
    dofs: 6,
    cases: { 时程: { kind: 'time-history', timeHistory: TIME_HISTORY } },
    combinations: {},
  }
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
    cases: {
      屈曲参考: { kind: 'static', displacements: [0, 0, 0], reactions: [] },
      恒载: { kind: 'static', displacements: [0, 0, 0], reactions: [] },
      风X: { kind: 'static', displacements: [0, 0, 0], reactions: [] },
    },
    combinations: {},
  })
  assert.equal(store.caseName, '恒载', '回退到文档里第一条有结果的工况')
})

test('时程：换工况 / 新求解结果把步号复位到 1；新结果没有该工况就回退', () => {
  timeHistoryStore()
  store.setResultStep(3)
  store.setCase('恒载')
  assert.equal(store.resultStep, 1, '换工况回到第 1 步')

  timeHistoryStore()
  store.setResultStep(2)
  applySolutionPayload({
    dofs: 6,
    cases: {
      恒载: { kind: 'static', displacements: [0, 0, 0], reactions: [] },
      时程: { kind: 'time-history', timeHistory: TIME_HISTORY },
    },
    combinations: {},
  })
  assert.equal(store.resultStep, 1, '新结果把步号复位')
  assert.equal(store.caseName, '时程', '当前工况的时程结果还在新结果里，不能被切走')
  assert.notEqual(store.activeTimeHistory(), null)

  applySolutionPayload({
    dofs: 6,
    cases: { 恒载: { kind: 'static', displacements: [0, 0, 0], reactions: [] } },
    combinations: {},
  })
  assert.equal(store.activeTimeHistory(), null, '新结果没有时程历史 → 不再可读')
  assert.equal(store.caseName, '恒载', '当前工况不在结果里时退到第一条')
})

/* ─────────────────────── 可用性 / 静力 / 非线性 ─────────────────────── */

test('时程求解响应不把当前工况清成 null；步下拉按帧数', () => {
  timeHistoryStore()
  applySolutionPayload({
    dofs: 6,
    cases: { 时程: { kind: 'time-history', timeHistory: TIME_HISTORY } },
    combinations: {},
  })
  assert.equal(store.caseName, '时程')
  assert.equal(store.stepAvailability().kind, 'time')
  assert.equal(store.stepAvailability().count, 3)
})

test('hasAvailableResult：当前工况是时程时有结果；删掉历史后不可用', () => {
  timeHistoryStore()
  assert.equal(store.hasAvailableResult('deformation'), true)

  // 只清历史、保留工况：时程工况已经没有可画的变形数据。
  store.solution.cases.时程 = { kind: 'time-history' }
  assert.equal(store.hasAvailableResult('deformation'), false)
})

test('截断时程：没有可画帧，禁用下拉且不假装「第 1 步」', () => {
  timeHistoryStore()
  store.solution.cases.时程.timeHistory = {
    dt: 0.01,
    steps: 500,
    truncated: true,
    truncatedReason: '历史过大，未下发',
  }
  const availability = store.stepAvailability()
  assert.equal(availability.count, 0)
  assert.equal(availability.reason, '历史过大，未下发')
  assert.equal(store.activeDisplacements(), null)
  assert.equal(store.hasAvailableResult('deformation'), false)
})

test('线性静力：1 步；activeDisplacements 取当前工况位移', () => {
  resetStore()
  store.document = DOCUMENT
  store.caseName = '恒载'
  store.solution = {
    dofs: 6,
    cases: {
      恒载: { kind: 'static', displacements: [0.001, 0, 0, 0, 0, 0], reactions: [] },
    },
    combinations: {},
  }
  const availability = store.stepAvailability()
  assert.deepEqual(availability, { kind: 'static', modeKind: null, count: 1, reason: null })
  assert.deepEqual(store.activeDisplacements(), [0.001, 0, 0, 0, 0, 0])
})

test('非线性逐荷载步：activeDisplacements 取当前荷载步；结果步可切换', () => {
  resetStore()
  store.document = DOCUMENT
  assert.equal(
    applySolutionPayload({
      dofs: 6,
      cases: {
        非线性: {
          kind: 'nonlinear',
          displacements: [0.009, 0, 0, 0, 0, 0],
          reactions: [],
          stepHistory: {
            stepCount: 2,
            steps: [
              { loadFactor: 0.5, iterations: 1, displacements: [0.003, 0, 0, 0, 0, 0] },
              { loadFactor: 1, iterations: 2, displacements: [0.006, 0, 0, 0, 0, 0] },
            ],
          },
        },
      },
      combinations: {},
    }),
    true,
  )
  assert.equal(store.caseName, '非线性')
  const availability = store.stepAvailability()
  assert.equal(availability.kind, 'nonlinear')
  assert.equal(availability.count, 2)
  assert.deepEqual(store.activeDisplacements(), [0.003, 0, 0, 0, 0, 0])
  assert.equal(store.hasAvailableResult('deformation'), true)

  store.setResultStep(2)
  assert.equal(store.resultStep, 2)
  assert.deepEqual(store.activeDisplacements(), [0.006, 0, 0, 0, 0, 0])
})

test('非线性静力无逐步结果：1 步 + 仅末态原因；maxDisplacement 按当前帧算', () => {
  resetStore()
  store.document = DOCUMENT
  store.caseName = '非线性'
  store.solution = {
    dofs: 6,
    cases: {
      非线性: { kind: 'nonlinear', displacements: [0.004, 0, 0, 0, 0, 0], reactions: [] },
    },
    combinations: {},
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

test('非变形视图：仍按当前工况列出阶次/步（选中后由下拉切回变形）', () => {
  resetStore()
  store.resultView = 'momentV'
  store.document = DOCUMENT
  store.caseName = '恒载'
  const availability = store.stepAvailability()
  assert.equal(availability.kind, 'static')
  assert.equal(availability.count, 1)
})
