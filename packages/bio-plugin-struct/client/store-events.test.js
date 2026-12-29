test('refreshGeometry：磁盘项目（origin=workspace）也采用新的 projectDocument（P339）', async () => {
  // 旧逻辑只在 origin==='workbench' 时更新文档；磁盘项目的 AI/脚本改截面后
  // 视口文档停在旧快照，实体模式画旧轮廓。这里钉住"状态响应里的 projectDocument
  // 就是画布几何的来源文档"，无论 origin 是什么。
  resetStore()
  const originalFetch = globalThis.fetch
  const originalWorkspace = store.workspaceId
  const originalDocument = store.document
  globalThis.fetch = async () => ({
    ok: true,
    json: async () => ({
      workspace: { id: 'disk-proj' },
      origin: 'workspace',
      projectDocument: {
        guid: 'g1',
        frameSections: [{ id: 5, shape: 'rect', params: { b: 0.3, h: 0.7 } }],
        members: [{ id: 1, kind: 'frame' }],
      },
      members: [{ id: 1, type: 'frame3d', from: [0, 0, 0], to: [1, 0, 0] }],
    }),
  })
  try {
    store.workspaceId = 'disk-proj'
    store.document = { guid: 'old', frameSections: [], members: [] }
    assert.equal(await store.refreshGeometry(), true)
    assert.equal(store.document.guid, 'g1', '磁盘项目的文档快照必须更新')
    assert.deepEqual(store.document.frameSections[0].params, { b: 0.3, h: 0.7 })
  } finally {
    store.workspaceId = originalWorkspace
    store.document = originalDocument
    globalThis.fetch = originalFetch
  }
})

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
  CASE_CHANGED_EVENT,
  COMBINATION_RESULT_EVENT,
  RESULTS_CLEARED_EVENT,
  SET_CASE_EVENT,
  SOLVED_EVENT,
  STAGE_INACTIVE_EVENT,
  applyCombinationResult,
  applyResultsCleared,
  applySetCaseRequest,
  applySolutionPayload,
  applyStageInactiveMembers,
  broadcastCaseChanged,
  store,
} from './store.js'

function resetStore() {
  store.solution = null
  store.modal = null
  store.buckling = null
  store.caseName = null
  store.status = '就绪'
  store.inactiveMemberIds = []
  store.resultView = 'deformation'
  store.modeOrder = 1
}

function solutionPayload(overrides = {}) {
  return {
    elapsedMs: 12,
    dofs: 6,
    inputHash: 'hash-abc',
    cases: {
      恒载: { kind: 'static', displacements: [], reactions: [] },
      风载: { kind: 'static', displacements: [], reactions: [] },
    },
    combinations: {},
    provenance: { solverId: 'femrs', solverVersion: '0.1.0', inputHash: 'hash-abc' },
    ...overrides,
  }
}

test('applySolutionPayload：落地结果、切默认工况、状态栏只报「求解 N ms」', () => {
  resetStore()
  const payload = solutionPayload()
  assert.equal(applySolutionPayload(payload), true)
  assert.equal(store.solution, payload)
  assert.equal(store.caseName, '恒载')
  assert.match(store.status, /^求解 12 ms$/)
  // 状态栏不再重复输入哈希/求解器版本（它们只在右栏结果面板出现一次）。
  assert.doesNotMatch(store.status, /输入哈希|femrs 0\.1\.0/)

  // 已有工况仍在结果里：不要换。
  store.caseName = '风载'
  assert.equal(applySolutionPayload(solutionPayload()), true)
  assert.equal(store.caseName, '风载')

  // 新结果里没有旧工况：回退到第一个。
  assert.equal(
    applySolutionPayload(
      solutionPayload({ cases: { 组合: { kind: 'static', displacements: [] } } }),
    ),
    true,
  )
  assert.equal(store.caseName, '组合')
})

test('applySolutionPayload：显式 caseName 优先（阶段结果默认最后阶段）', () => {
  resetStore()
  const originalDocument = store.document
  try {
    store.document = { loadCases: [{ name: '三阶段施工', type: 'staged-construction' }] }
    assert.equal(
      applySolutionPayload(
        solutionPayload({
          caseName: '楼面梁格与板自重',
          stages: ['一层施工', '楼面梁格与板自重'],
          cases: {
            一层施工: { kind: 'static', displacements: [] },
            楼面梁格与板自重: { kind: 'static', displacements: [] },
          },
        }),
      ),
      true,
    )
    assert.equal(store.caseName, '楼面梁格与板自重')
  } finally {
    store.document = originalDocument
  }
})

test('applySolutionPayload：拒绝畸形载荷，不覆盖旧结果', () => {
  resetStore()
  const previous = solutionPayload({ inputHash: 'old-hash' })
  assert.equal(applySolutionPayload(previous), true)

  for (const bad of [null, undefined, 'solution', [], {}, { cases: [] }, { cases: 'nope' }]) {
    assert.equal(applySolutionPayload(bad), false, `应拒绝 ${JSON.stringify(bad)}`)
  }
  assert.equal(store.solution, previous, '坏响应不得覆盖上一份结果')
})

test('applySolutionPayload：缺 elapsedMs 时用破折号而不是编造', () => {
  resetStore()
  assert.equal(
    applySolutionPayload({ cases: { A: { kind: 'static' } } }),
    true,
  )
  assert.match(store.status, /^求解 — ms$/)
})

test('applyCombinationResult：合并按需组合进当前结果并 emit，不改工况', () => {
  resetStore()
  assert.equal(applySolutionPayload(solutionPayload({ combinations: {} })), true)
  const previous = store.solution
  const previousCase = store.caseName
  let emits = 0
  const unsubscribe = store.subscribe(() => {
    emits += 1
  })
  try {
    assert.equal(
      applyCombinationResult({ name: '基本组合', result: { displacements: [1, 2] } }),
      true,
    )
  } finally {
    unsubscribe()
  }
  assert.deepEqual(store.solution.combinations['基本组合'], { displacements: [1, 2] })
  assert.notEqual(store.solution.combinations, previous.combinations, '不共用旧组合表')
  assert.notEqual(store.solution, previous, '替换 solution 以触发视口按新结果重建')
  assert.equal(store.caseName, previousCase, '加载组合结果不偷偷切换当前工况')
  assert.equal(emits, 1)

  // 组合名来自用户文档：__proto__ 不得改到组合表原型，也不得污染全局原型。
  assert.equal(
    applyCombinationResult({
      name: '__proto__',
      result: { kind: 'static', displacements: [3] },
    }),
    true,
  )
  assert.equal(Object.getPrototypeOf(store.solution.combinations), Object.prototype)
  assert.equal({}.polluted, undefined)
  assert.equal(Object.hasOwn(store.solution.combinations, '__proto__'), true)

  for (const bad of [null, undefined, {}, { name: '', result: {} }, { name: 'A', result: null }]) {
    assert.equal(applyCombinationResult(bad), false, `应拒绝 ${JSON.stringify(bad)}`)
  }
})

test('COMBINATION_RESULT_EVENT 与宿主侧同名（拼错事件结果不会到达视口）', () => {
  assert.equal(COMBINATION_RESULT_EVENT, 'bio:struct-combination-result')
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

test('applySetCaseRequest：切换当前工况，并广播 bio:struct-case-changed { caseName }', () => {
  resetStore()
  const dispatched = []
  const fakeWindow = {
    dispatchEvent(event) {
      dispatched.push(event)
      return true
    },
  }

  assert.equal(applySetCaseRequest({ caseName: '风载' }, fakeWindow), true)
  assert.equal(store.caseName, '风载')
  assert.equal(dispatched.length, 1)
  assert.equal(dispatched[0].type, CASE_CHANGED_EVENT)
  assert.deepEqual(dispatched[0].detail, { caseName: '风载' })
})

test('applySetCaseRequest：没有结果时也照常切换（视口显示"暂无结果"，不报错）', () => {
  resetStore()
  assert.equal(store.solution, null)
  const dispatched = []
  const fakeWindow = { dispatchEvent: (event) => dispatched.push(event) }

  assert.equal(applySetCaseRequest({ caseName: '基本组合' }, fakeWindow), true)
  assert.equal(store.caseName, '基本组合')
  assert.equal(store.solution, null, '切工况不是求解，不能伪造结果')
})

test('applySetCaseRequest：空/非字符串 caseName 一律忽略，不写坏当前工况', () => {
  resetStore()
  store.caseName = '恒载'
  const dispatched = []
  const fakeWindow = { dispatchEvent: (event) => dispatched.push(event) }

  for (const bad of [null, undefined, '风载', [], {}, { caseName: '' }, { caseName: '   ' }, { caseName: 3 }]) {
    assert.equal(applySetCaseRequest(bad, fakeWindow), false, `应拒绝 ${JSON.stringify(bad)}`)
  }
  assert.equal(store.caseName, '恒载')
  assert.equal(dispatched.length, 0)
})

test('broadcastCaseChanged：没有 window 时静默跳过（状态已在 store 里）', () => {
  assert.equal(broadcastCaseChanged('风载', undefined), false)
  assert.equal(broadcastCaseChanged('风载', null), false)
  assert.equal(broadcastCaseChanged('风载', {}), false)
})

test('事件名与工作台侧在同一套契约上（拼写错了工况切换不会生效）', () => {
  assert.equal(SET_CASE_EVENT, 'bio:struct-set-case')
  assert.equal(CASE_CHANGED_EVENT, 'bio:struct-case-changed')
})

test('applyResultsCleared：清空位移/模态/屈曲与附加显示，切回原始模型，不重拉快照', () => {
  resetStore()
  const geometry = { nodes: [{ id: 1 }], members: [] }
  store.geometry = geometry
  store.solution = solutionPayload()
  store.modal = { frequencies: [1.25] }
  store.buckling = { factors: [2.5] }
  store.caseName = '恒载'
  store.resultView = 'momentV'
  store.modeOrder = 2
  // P360：解锁是**完整还原视图**，不是只清结果数字。
  store.showPointLoads = true
  store.showFrameLoads = true
  store.showSurfaceLoads = true
  store.showGravity = true
  store.showLabels = true
  store.showUndeformed = true
  store.deformationContour = 'ux'
  store.frameStressComponent = 'vonMises'
  store.resultStep = 3
  store.hiddenMemberIds = new Set([2, 5])
  store.frameStress = { caseName: '恒载', members: [] }
  const revisionBefore = store.viewResetRevision

  // 解锁删结果**不改几何**：不允许重新请求 /api/state 或 /api/solve。
  const originalFetch = globalThis.fetch
  let fetches = 0
  globalThis.fetch = async () => {
    fetches += 1
    throw new Error('applyResultsCleared 不应发网络请求')
  }
  let emits = 0
  const unsubscribe = store.subscribe(() => {
    emits += 1
  })
  try {
    assert.equal(applyResultsCleared({ cleared: 2 }), true)
  } finally {
    globalThis.fetch = originalFetch
    unsubscribe()
  }

  assert.equal(store.solution, null)
  assert.equal(store.modal, null)
  assert.equal(store.buckling, null)
  assert.equal(store.caseName, null)
  assert.equal(store.modeOrder, 1)
  assert.equal(store.resultStep, 1)
  assert.equal(store.resultView, 'none', '结果视图回到原始模型（视口据此清结果层与色标）')
  assert.equal(store.frameStress, null, '框架应力 payload 必须一起清（旧工况分量不能留在新模型上）')
  assert.deepEqual(
    [store.showPointLoads, store.showFrameLoads, store.showSurfaceLoads],
    [false, false, false],
    '解锁清除荷载叠加（与「还原视图」同一口径）',
  )
  assert.equal(store.showGravity, false)
  assert.equal(store.showLabels, false)
  assert.equal(store.showUndeformed, false)
  assert.equal(store.deformationContour, 'magnitude')
  assert.equal(store.frameStressComponent, 'axial')
  assert.equal(store.hiddenMemberIds.size, 0, '隐藏集合清空，回到整栋结构')
  assert.equal(store.viewResetRevision, revisionBefore + 1, '请求视口 fit all')
  assert.match(store.status, /尚未求解/)
  assert.equal(emits, 1, '必须 emit 一次让视口重绘')
  assert.equal(fetches, 0, '几何没变，不重拉 /api/state')
  assert.equal(store.geometry, geometry, '几何保持原样')
})

test('applyResultsCleared：畸形载荷也照常清空（语义是"现在没有结果了"）', () => {
  resetStore()
  store.solution = solutionPayload()
  store.caseName = '恒载'
  for (const bad of [undefined, null, 'x', { cleared: 'nope' }]) {
    resetStore()
    store.solution = solutionPayload()
    assert.equal(applyResultsCleared(bad), true)
    assert.equal(store.solution, null)
    assert.equal(store.resultView, 'none')
  }
})

test('事件名与工作台侧在同一套契约上（清空结果）', () => {
  assert.equal(RESULTS_CLEARED_EVENT, 'bio:struct-results-cleared')
})

test('refreshGeometry：没有结果时改模型不再喊"结果已失效"（解锁后清过结果）', async () => {
  resetStore()
  const originalFetch = globalThis.fetch
  const originalWorkspace = store.workspaceId
  globalThis.fetch = async () => ({
    ok: true,
    json: async () => ({ workspace: { id: 'portal-frame' }, origin: 'workbench' }),
  })
  try {
    store.workspaceId = 'portal-frame'
    store.solution = null
    assert.equal(await store.refreshGeometry(), true)
    assert.doesNotMatch(store.status, /结果已失效/, '没有结果可失效，不能弹"结果失效"')
    assert.match(store.status, /尚未求解/)

    // 原本有结果时，改模型仍要如实说"结果已失效"。
    store.solution = solutionPayload()
    assert.equal(await store.refreshGeometry(), true)
    assert.match(store.status, /结果已失效/)
  } finally {
    store.workspaceId = originalWorkspace
    globalThis.fetch = originalFetch
  }
})

test('refreshGeometry 单飞 + scheduleGeometryRefresh 合并窗口：一拍内只读一次 /api/state', async () => {
  // P358 问题 3：一次编辑会同时触发"命令自己的显式刷新"与 SSE 广播的刷新。
  // 两路各读一次 => 画布重建两次；100 根逐根编辑时就是 200 次。这里钉住：
  // 同一拍里的两路刷新只发一个请求（也就只重建一次）。
  resetStore()
  const originalFetch = globalThis.fetch
  const originalWorkspace = store.workspaceId
  let fetches = 0
  globalThis.fetch = async () => {
    fetches += 1
    // 慢一拍，保证第二个调用一定落在"在飞"窗口里。
    await new Promise((done) => setTimeout(done, 10))
    return {
      ok: true,
      json: async () => ({ workspace: { id: 'merge' }, origin: 'workbench' }),
    }
  }
  try {
    store.workspaceId = 'merge'
    const first = store.refreshGeometry()
    const second = store.refreshGeometry()
    assert.equal(first, second, '在飞请求必须复用同一个 promise')
    assert.equal(await first, true)
    assert.equal(await second, true)
    assert.equal(fetches, 1, '单飞：两次刷新只读一次 /api/state')
  } finally {
    store.workspaceId = originalWorkspace
    globalThis.fetch = originalFetch
  }
})

test('scheduleGeometryRefresh：24ms 窗口内多次触发共享一次请求；窗口后重新触发', async () => {
  resetStore()
  const originalFetch = globalThis.fetch
  const originalWorkspace = store.workspaceId
  let fetches = 0
  globalThis.fetch = async () => {
    fetches += 1
    return { ok: true, json: async () => ({ workspace: { id: 'merge2' }, origin: 'workbench' }) }
  }
  try {
    store.workspaceId = 'merge2'
    const first = store.scheduleGeometryRefresh(5)
    const second = store.scheduleGeometryRefresh(5)
    assert.equal(first, second, '合并窗口内共享同一个 promise')
    assert.equal(await first, true)
    assert.equal(await second, true)
    assert.equal(fetches, 1)

    // 窗口结束后再触发是一次新请求（不是永久缓存）。
    assert.equal(await store.scheduleGeometryRefresh(0), true)
    assert.equal(fetches, 2)
  } finally {
    store.workspaceId = originalWorkspace
    globalThis.fetch = originalFetch
  }
})
