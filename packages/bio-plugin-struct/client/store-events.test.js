/**
 * 视口 store 的**跨包事件**测试：
 *
 *  - `bio:struct-solved`：功能区/宿主完成一次求解后把 `/api/solve` 响应直接
 *    交给视口（不再求解一次）；
 *  - `bio:struct-stage-inactive-members`：施工阶段幽灵的构件集合。
 *
 * 两条都拒绝畸形载荷：把坏响应写进 `solution` 会让视口下一帧崩掉，而且用户
 * 看不出是"结果没到"。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  SOLVED_EVENT,
  STAGE_INACTIVE_EVENT,
  applySolutionPayload,
  applyStageInactiveMembers,
  store,
} from './store.js'

function resetStore() {
  store.solution = null
  store.caseName = null
  store.status = '就绪'
  store.inactiveMemberIds = []
}

function solutionPayload(overrides = {}) {
  return {
    elapsedMs: 12,
    dofs: 6,
    inputHash: 'hash-abc',
    cases: [
      { name: '恒载', displacements: [], reactions: [] },
      { name: '风载', displacements: [], reactions: [] },
    ],
    provenance: { solverId: 'femrs', solverVersion: '0.1.0', inputHash: 'hash-abc' },
    ...overrides,
  }
}

test('applySolutionPayload：落地结果、切默认工况、状态栏报求解器/耗时/哈希', () => {
  resetStore()
  const payload = solutionPayload()
  assert.equal(applySolutionPayload(payload), true)
  assert.equal(store.solution, payload)
  assert.equal(store.caseName, '恒载')
  assert.match(store.status, /femrs 0\.1\.0 · 12 ms · 输入哈希 hash-abc/)

  // 已有工况仍在结果里：不要换。
  store.caseName = '风载'
  assert.equal(applySolutionPayload(solutionPayload()), true)
  assert.equal(store.caseName, '风载')

  // 新结果里没有旧工况：回退到第一个。
  assert.equal(
    applySolutionPayload(
      solutionPayload({ cases: [{ name: '组合', displacements: [] }] }),
    ),
    true,
  )
  assert.equal(store.caseName, '组合')
})

test('applySolutionPayload：拒绝畸形载荷，不覆盖旧结果', () => {
  resetStore()
  const previous = solutionPayload({ inputHash: 'old-hash' })
  assert.equal(applySolutionPayload(previous), true)

  for (const bad of [null, undefined, 'solution', [], {}, { cases: 'nope' }]) {
    assert.equal(applySolutionPayload(bad), false, `应拒绝 ${JSON.stringify(bad)}`)
  }
  assert.equal(store.solution, previous, '坏响应不得覆盖上一份结果')
})

test('applySolutionPayload：缺 provenance / 缺 elapsedMs 时用破折号而不是编造', () => {
  resetStore()
  assert.equal(
    applySolutionPayload({ cases: [{ name: 'A' }] }),
    true,
  )
  assert.match(store.status, /求解器 · — ms · 输入哈希 —/)
})

test('applyStageInactiveMembers：只接收有限数字 id；畸形输入清空幽灵', () => {
  resetStore()
  assert.equal(
    applyStageInactiveMembers({ stageId: 70, inactiveMemberIds: [3, 4] }),
    2,
  )
  assert.deepEqual(store.inactiveMemberIds, [3, 4])

  assert.equal(
    applyStageInactiveMembers({ inactiveMemberIds: [1, Number.NaN, '2', null, 3] }),
    2,
  )
  assert.deepEqual(store.inactiveMemberIds, [1, 3])

  // 畸形 detail：清空（"全部激活"），而不是保留上一次的幽灵。
  assert.equal(applyStageInactiveMembers({ inactiveMemberIds: 'nope' }), 0)
  assert.deepEqual(store.inactiveMemberIds, [])
  assert.equal(applyStageInactiveMembers(null), 0)
})

test('事件名与工作台侧在同一套契约上（拼写错了幽灵/结果都不会生效）', () => {
  assert.equal(SOLVED_EVENT, 'bio:struct-solved')
  assert.equal(STAGE_INACTIVE_EVENT, 'bio:struct-stage-inactive-members')
})
