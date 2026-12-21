/**
 * 框架应力在视口 store 里的状态机（`node --test`）。
 *
 * 钉住四条决策：
 *  1. `ensureFrameStress()` 只在视图是 frameStress 时取数，URL 带工况名；
 *  2. 同一 (工作区, 工况) 的并发/重复调用**只发一次请求**（在飞去重）；
 *  3. 失败**不抛**，写 `frameStressError` 并 emit（视口显示一行可读提示）；
 *  4. 换工况/换结果/清结果时 `frameStress` 清空（旧分量不能贴到新工况上）；
 *  5. 分量白名单 + 同值不 emit。
 *
 * 不启动浏览器：store 是纯 JS，fetch 用替身。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { applyResultsCleared, applySolutionPayload, store } from './store.js'

/* ─────────────────────────── 夹具 ─────────────────────────── */

const PAYLOAD = {
  ok: true,
  caseName: '恒载',
  units: 'Pa',
  members: [
    {
      member: 1,
      i: { axial: 1e6, shearV: 2e5, shearW: 3e5, vonMises: 1.2e6 },
      j: { axial: 1.1e6, shearV: 2.1e5, shearW: 3.1e5, vonMises: 1.3e6 },
      peak: { axial: 1.1e6, shearV: 2.1e5, shearW: 3.1e5, vonMises: 1.3e6 },
    },
  ],
  skipped: [],
  notes: ['应力单位 Pa'],
}

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() {
      return body
    },
  }
}

function resetStore() {
  store.workspaceId = 'portal-frame'
  store.caseName = '恒载'
  store.resultView = 'frameStress'
  store.solution = {
    dofs: 6,
    cases: { 恒载: { kind: 'static', displacements: [] } },
    combinations: {},
  }
  store.frameStress = null
  store.frameStressComponent = 'axial'
  store.frameStressError = null
  store.frameStressLoading = false
}

/** 假 fetch：按 URL 返回框架应力响应；记录请求。 */
function installFetch(handler = () => jsonResponse(PAYLOAD)) {
  const requests = []
  globalThis.fetch = async (input, init) => {
    const url = String(input)
    requests.push({ url, method: init?.method ?? 'GET' })
    return handler(url)
  }
  return requests
}

const frameStressRequests = (requests) =>
  requests.filter((item) => item.url.startsWith('/api/struct/frame-stress'))

/* ─────────────────────────── ensureFrameStress ─────────────────────────── */

test('ensureFrameStress：视图/工况不满足时不发请求', async () => {
  resetStore()
  const requests = installFetch()
  store.resultView = 'deformation'
  assert.equal(await store.ensureFrameStress(), false)
  assert.equal(frameStressRequests(requests).length, 0)

  store.resultView = 'frameStress'
  store.caseName = null
  assert.equal(await store.ensureFrameStress(), false)
  assert.equal(frameStressRequests(requests).length, 0)
})

test('ensureFrameStress：GET 带工况名 → 落地 payload，caseName 已命中就不重复请求', async () => {
  resetStore()
  const requests = installFetch()
  assert.equal(await store.ensureFrameStress(), true)
  assert.deepEqual(
    frameStressRequests(requests).map((item) => item.url),
    [`/api/struct/frame-stress?case=${encodeURIComponent('恒载')}`],
  )
  assert.equal(store.frameStress.caseName, '恒载')
  assert.equal(store.frameStress.members.length, 1)
  assert.equal(store.frameStressError, null)
  assert.equal(store.frameStressLoading, false)

  // 同一份 payload 已在：不再请求。
  assert.equal(await store.ensureFrameStress(), false)
  assert.equal(frameStressRequests(requests).length, 1)

  // 换工况后下一次 ensure 才重新取。
  store.caseName = '活载'
  await store.ensureFrameStress()
  assert.equal(frameStressRequests(requests).length, 2)
  assert.equal(
    frameStressRequests(requests)[1].url,
    `/api/struct/frame-stress?case=${encodeURIComponent('活载')}`,
  )
})

test('ensureFrameStress：并发调用共享同一条请求（在飞去重）', async () => {
  resetStore()
  let resolveResponse
  const gate = new Promise((resolve) => {
    resolveResponse = resolve
  })
  const requests = installFetch(() => gate)
  const first = store.ensureFrameStress()
  const second = store.ensureFrameStress()
  resolveResponse(jsonResponse(PAYLOAD))
  // async 函数每次返回不同的包装 promise，这里断言的是"底层只有一条请求"。
  assert.equal(await first, true)
  assert.equal(await second, true)
  assert.equal(frameStressRequests(requests).length, 1)
})

test('ensureFrameStress：HTTP 失败 → frameStressError 可读、不抛、清 payload、emit', async () => {
  resetStore()
  installFetch(() =>
    jsonResponse({ ok: false, error: { code: 'result-missing', message: '当前文档没有可用结果' } }, 409),
  )
  let emissions = 0
  const unsubscribe = store.subscribe(() => {
    emissions += 1
  })
  try {
    assert.equal(await store.ensureFrameStress(), false)
  } finally {
    unsubscribe()
  }
  assert.match(store.frameStressError, /当前文档没有可用结果/)
  assert.equal(store.frameStress, null)
  assert.equal(store.frameStressLoading, false)
  assert.ok(emissions >= 2, '开始（loading）与结束各 emit 一次')
})

test('ensureFrameStress：网络异常也被折成 frameStressError（不抛）', async () => {
  resetStore()
  globalThis.fetch = async () => {
    throw new Error('断网了')
  }
  assert.equal(await store.ensureFrameStress(), false)
  assert.match(store.frameStressError, /网络请求失败.*断网了/)
})

test('ensureFrameStress：响应缺 members 数组 → 错误，不把坏 payload 写进 store', async () => {
  resetStore()
  installFetch(() => jsonResponse({ ok: true, caseName: '恒载' }))
  assert.equal(await store.ensureFrameStress(), false)
  assert.match(store.frameStressError, /members/)
  assert.equal(store.frameStress, null)
})

test('setResultView(frameStress) 会触发取数（后台），失败不影响视图切换', async () => {
  resetStore()
  store.resultView = 'none'
  installFetch(() => jsonResponse({ ok: false, error: { message: '没有结果' } }, 409))
  store.setResultView('frameStress')
  assert.equal(store.resultView, 'frameStress', '视图切换是同步的')
  // 等后台请求收尾（ensure 自身不会抛）。
  for (let index = 0; index < 20 && store.frameStressLoading; index += 1) {
    await new Promise((done) => setTimeout(done, 0))
  }
  await new Promise((done) => setTimeout(done, 0))
  assert.match(String(store.frameStressError), /没有结果/)
})

/* ─────────────────────────── 分量 / 清空 ─────────────────────────── */

test('setFrameStressComponent：白名单 + 同值不 emit；非法值忽略', () => {
  resetStore()
  let emissions = 0
  const unsubscribe = store.subscribe(() => {
    emissions += 1
  })
  try {
    store.setFrameStressComponent('shearV')
    assert.equal(store.frameStressComponent, 'shearV')
    assert.equal(emissions, 1)

    store.setFrameStressComponent('shearV')
    assert.equal(emissions, 1, '同值不 emit')

    for (const bad of ['shear', 'axialStress', '', null, 1]) {
      store.setFrameStressComponent(bad)
      assert.equal(store.frameStressComponent, 'shearV', `非法值 ${String(bad)} 不得写坏状态`)
    }
    assert.equal(emissions, 1)
  } finally {
    unsubscribe()
  }
})

test('换结果 / 清结果会清空 frameStress（旧工况分量不贴到新结果上）', () => {
  resetStore()
  // 这条只验证"清空"：放到非框架应力视图，避免新结果触发的自动重取干扰。
  store.resultView = 'none'
  store.frameStress = { caseName: '恒载', members: [], skipped: [], notes: [] }
  store.frameStressError = '旧错误'
  store.frameStressLoading = true

  applySolutionPayload({ dofs: 6, cases: { 恒载: { kind: 'static' } } })
  assert.equal(store.frameStress, null)
  assert.equal(store.frameStressError, null)
  assert.equal(store.frameStressLoading, false)

  store.frameStress = { caseName: '恒载', members: [], skipped: [], notes: [] }
  applyResultsCleared()
  assert.equal(store.frameStress, null)
  assert.equal(store.resultView, 'none')
})

test('重新求解时停在框架应力视图：清空旧 payload 后立刻按当前工况重取', async () => {
  resetStore()
  const requests = installFetch()
  applySolutionPayload({ dofs: 6, cases: { 恒载: { kind: 'static' } } })
  // 清空与重取都是同步发起的；请求完成后 payload 应换成新结果。
  for (let index = 0; index < 20 && store.frameStress === null; index += 1) {
    await new Promise((done) => setTimeout(done, 0))
  }
  assert.equal(frameStressRequests(requests).length, 1, '只发一条请求')
  assert.equal(store.frameStress?.caseName, '恒载')
  assert.equal(store.frameStressError, null)
})

test('setCase 换工况会清空旧 payload，并（在框架应力视图下）重新取数', async () => {
  resetStore()
  store.frameStress = { caseName: '恒载', members: [], skipped: [], notes: [] }
  const requests = installFetch()
  store.setCase('活载')
  assert.equal(store.frameStress, null, '换工况立刻清空旧 payload')
  // 等后台请求。
  for (let index = 0; index < 20 && frameStressRequests(requests).length === 0; index += 1) {
    await new Promise((done) => setTimeout(done, 0))
  }
  assert.equal(frameStressRequests(requests).length, 1)
  assert.match(frameStressRequests(requests)[0].url, /case=%E6%B4%BB%E8%BD%BD/)
})

/* ─────────────────────────── 可用性 ─────────────────────────── */

test('hasAvailableResult(frameStress)：要有 solution 且当前工况有静力结果（时程/模态不算）', () => {
  resetStore()
  assert.equal(store.hasAvailableResult('frameStress'), true)

  store.caseName = '时程'
  assert.equal(store.hasAvailableResult('frameStress'), false, '当前工况不在静力 cases 里 → 没有框架应力')
  assert.equal(store.hasAvailableResult('deformation'), false)

  // 时程有逐帧位移：变形可用，但框架应力仍然不可用（没有端力）。
  store.solution = {
    dofs: 6,
    cases: {
      时程: { kind: 'time-history', timeHistory: { dt: 0.01, displacements: [[0, 0, 0]] } },
    },
    combinations: {},
  }
  assert.equal(store.hasAvailableResult('deformation'), true)
  assert.equal(store.hasAvailableResult('frameStress'), false)

  store.solution = null
  assert.equal(store.hasAvailableResult('frameStress'), false)
})
