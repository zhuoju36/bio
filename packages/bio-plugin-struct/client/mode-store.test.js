/**
 * 视口 store 里**模态状态**的单元测试（`node --test`，直接 import 单例 store）。
 *
 * 钉住的决策点：
 *
 *  1. `modeOrder` 默认 1；非法值忽略；同值不 emit（避免重复重建振型图）；
 *  2. **越界回退**：模态结果换代后阶次变少 → 回退到第 1 阶（不夹到最后一阶，
 *     也不留在一个不存在的阶次上）；
 *  3. 求解结果 / 求解广播里的 `modal` / `buckling` 落地；**新结果没有 modal
 *     时必须清空**（不能沿用上一次模态分析的振型）；
 *  4. 畸形 `modal` 收敛成 `null`，不把坏对象留在 store 里让视口逐字段猜。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { applySolutionPayload, store } from './store.js'

const MODAL_3 = {
  frequencies: [8.2, 3.417, 12.5],
  modes: [[1], [2], [3]],
  converged: true,
}

function resetStore() {
  store.solution = null
  store.modal = null
  store.buckling = null
  store.modeOrder = 1
  store.caseName = null
  store.document = null
  store.resultView = 'deformation'
  store.status = '就绪'
}

function solutionPayload(overrides = {}) {
  return {
    elapsedMs: 12,
    dofs: 6,
    cases: { 恒载: { kind: 'static', displacements: [], reactions: [] } },
    combinations: {},
    provenance: { solverId: 'femrs', solverVersion: '0.1.0', inputHash: 'hash-abc' },
    ...overrides,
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

/* ────────────────────────────── modeOrder ────────────────────────────── */

test('modeOrder：默认第 1 阶；合法切换 emit 一次；同值/非法值不 emit', () => {
  resetStore()
  assert.equal(store.modeOrder, 1, '默认第 1 阶')

  const counter = countEmits()
  try {
    store.setModal(MODAL_3)
    store.setModeOrder(2)
    assert.equal(store.modeOrder, 2)
    assert.equal(counter.count, 1, '切换阶次只重建一次')

    store.setModeOrder(2)
    assert.equal(counter.count, 1, '同值重复设置不 emit')

    for (const bad of [0, -1, 2.5, Number.NaN, '2', null, undefined, {}]) {
      store.setModeOrder(bad)
    }
    assert.equal(store.modeOrder, 2, '非法阶次被忽略')
    assert.equal(counter.count, 1)
  } finally {
    counter.off()
  }
})

test('modeOrder：越界回退到第 1 阶（模态结果换代、阶次变少）', () => {
  resetStore()
  applySolutionPayload(
    solutionPayload({
      caseName: '模态',
      cases: { 模态: { kind: 'modal', modal: MODAL_3 } },
    }),
  )
  store.setModeOrder(3)
  assert.equal(store.modeOrder, 3)

  const counter = countEmits()
  try {
    // 新结果只有 1 阶：不能停在第 3 阶（dropdown 里根本没有这个选项）。
    store.setModal({ frequencies: [5], modes: [[1]], converged: true })
    assert.equal(store.modeOrder, 1)
    // setModal 不自己 emit：调用方（solve / 快照）随后本来就会 emit 一次。
    assert.equal(counter.count, 0)

    // 直接用 setModeOrder 越界：回退到第 1 阶并 emit。
    store.setModal(MODAL_3)
    store.setModeOrder(2)
    assert.equal(store.modeOrder, 2)
    counter.count = 0
    store.setModeOrder(5)
    assert.equal(store.modeOrder, 1)
    assert.equal(counter.count, 1)
  } finally {
    counter.off()
  }
})

/* ───────────────────── 求解结果里的 modal / buckling ───────────────────── */

test('applySolutionPayload：按工况落地 modal / buckling（收敛成前端形状）', () => {
  resetStore()
  assert.equal(
    applySolutionPayload(
      solutionPayload({
        caseName: '模态',
        cases: {
          模态: {
            kind: 'modal',
            modal: { ...MODAL_3, eigenvalues: [1, 2, 3] },
          },
        },
      }),
    ),
    true,
  )
  assert.equal(store.caseName, '模态')
  assert.equal(store.modal.converged, true)
  assert.deepEqual(store.modal.frequencies, [8.2, 3.417, 12.5])
  assert.deepEqual(store.modal.modes, [[1], [2], [3]])
  assert.equal(store.buckling, null)
  assert.equal(store.activeModeKind(), 'modal')

  assert.equal(
    applySolutionPayload(
      solutionPayload({
        caseName: '屈曲',
        cases: {
          屈曲: { kind: 'buckling', buckling: { factors: [2.31], referenceCase: '恒载' } },
        },
      }),
    ),
    true,
  )
  assert.deepEqual(store.buckling, {
    factors: [2.31],
    modes: [],
    referenceCase: '恒载',
    modesOmitted: false,
    modesOmittedReason: '',
  })
  assert.equal(store.activeModeKind(), 'buckling')
  assert.equal(store.modal, null)
})

test('applySolutionPayload：新结果没有 modal 时**清空**旧模态数据', () => {
  resetStore()
  applySolutionPayload(
    solutionPayload({
      caseName: '模态',
      cases: { 模态: { kind: 'modal', modal: MODAL_3 } },
    }),
  )
  assert.notEqual(store.modal, null)

  applySolutionPayload(solutionPayload({ caseName: '恒载' }))
  assert.equal(store.modal, null, '线性静力结果不能沿用上一次的振型')
  assert.equal(store.buckling, null)
  assert.equal(store.modeOrder, 1)
})

test('applySolutionPayload：畸形 modal 收敛成 null（不让坏对象进视口）', () => {
  resetStore()
  for (const bad of ['modal', 3, [], true]) {
    applySolutionPayload(
      solutionPayload({
        caseName: '模态',
        cases: { 模态: { kind: 'modal', modal: bad } },
      }),
    )
    assert.equal(store.modal, null, `应拒绝 ${JSON.stringify(bad)}`)
  }
  // `{}` 是"模态数据存在但什么字段都没有"：normalizeModal 仍返回对象，但没有
  // 可画的振型；视口据此给「modes 为空」而不是崩溃或画假图。
  assert.equal(
    applySolutionPayload(
      solutionPayload({
        caseName: '模态',
        cases: { 模态: { kind: 'modal', modal: { converged: false } } },
      }),
    ),
    true,
  )
  assert.equal(store.modal.modes.length, 0)
  assert.equal(store.modal.converged, false)
})

test('applySolutionPayload：按工况保留多条模态/屈曲结果，切换工况同步显示槽', () => {
  resetStore()
  store.document = {
    loadCases: [
      { name: '模态A', type: 'modal' },
      { name: '模态B', type: 'modal' },
    ],
  }
  const modalB = { frequencies: [2.5], modes: [[0, 1]], converged: true }
  assert.equal(
    applySolutionPayload({
      dofs: 6,
      cases: {
        模态A: { kind: 'modal', modal: { frequencies: [8.2], modes: [[1]], converged: true } },
        模态B: { kind: 'modal', modal: modalB },
      },
      combinations: {},
    }),
    true,
  )
  assert.equal(store.caseName, '模态A', '默认落到文档里第一条有结果的模态工况')
  assert.deepEqual(store.modal.frequencies, [8.2])
  assert.equal(store.activeModeKind(), 'modal')
  assert.equal(store.hasAvailableResult('deformation'), true)

  store.setCase('模态B')
  assert.deepEqual(store.modal.frequencies, [2.5], '切换模态工况必须换成该工况的振型')

  resetStore()
  store.document = {
    loadCases: [
      { name: '屈曲A', type: 'buckling' },
      { name: '屈曲B', type: 'buckling' },
    ],
  }
  applySolutionPayload({
    dofs: 6,
    cases: {
      屈曲A: { kind: 'buckling', buckling: { factors: [3.1], modes: [[1]], referenceCase: '恒载' } },
      屈曲B: { kind: 'buckling', buckling: { factors: [8.2], modes: [[0, 1]], referenceCase: '风载' } },
    },
    combinations: {},
  })
  assert.equal(store.caseName, '屈曲A')
  assert.equal(store.activeModeKind(), 'buckling')
  assert.equal(store.buckling.referenceCase, '恒载')
  assert.equal(store.hasAvailableResult('deformation'), true)
  store.setCase('屈曲B')
  assert.deepEqual(store.buckling.factors, [8.2])
  assert.equal(store.buckling.referenceCase, '风载')
  assert.equal(store.modeOrder <= 1, true)
})

test('hasAvailableResult：modesOmitted 时变形视图不可用（避免隐藏原构形后白屏）', () => {
  resetStore()
  store.document = { loadCases: [{ name: '模态', type: 'modal' }] }
  assert.equal(
    applySolutionPayload({
      dofs: 6,
      cases: {
        模态: {
          kind: 'modal',
          modal: {
            frequencies: [1, 2],
            eigenvalues: [1, 4],
            modes: [],
            modesOmitted: true,
            modesOmittedReason: '振型数据过大，未下发',
            converged: true,
          },
        },
      },
      combinations: {},
      caseName: '模态',
    }),
    true,
  )
  assert.equal(store.hasAvailableResult('deformation'), false)
  assert.match(store.resultUnavailableReason('deformation'), /振型数据过大/)
  const availability = store.stepAvailability()
  assert.equal(availability.kind, 'mode')
  assert.equal(availability.count, 2)
  assert.match(availability.reason, /振型数据过大/)
})
