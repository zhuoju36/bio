/**
 * 视口 store 的**打开工作区 / 结果视图**契约（`node --test`，直接 import 单例）。
 *
 * 钉住用户 2026-11-25 的三条裁决：
 *
 *  1. **打开工作区不自动求解**：`openWorkspace()` 只读 `/api/state` 与
 *     `/api/struct/state`，任何路径都不发 `POST /api/solve`；求解只由「分析」页
 *     的显式命令（F5）触发。
 *  2. **默认原始模型**：`resultView` 默认 `'none'`，不是 `'deformation'`。
 *  3. **切结果视图不求解**：切到需要结果的视图但没有结果时，不发请求，只沿
 *     注入的提示通道弹一次「暂无结果：请先在「分析」页点求解」；有结果时照常
 *     切换，也不重新求解。
 *
 * 另外锁住并行首屏引入的两条竞态保护：同一工作区重复 open 被抑制（`force`
 * 例外），旧 `/api/state` 响应不会覆盖后开工作区的几何。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { applySolutionPayload, installResultNotice, store } from './store.js'

/** 每次测试前把单例恢复到"刚打开、无结果"的干净状态。 */
function resetStore() {
  store.workspaceId = null
  store.workspace = null
  store.geometry = null
  store.solution = null
  store.modal = null
  store.buckling = null
  store.modeOrder = 1
  store.caseName = null
  store.document = null
  store.documentError = null
  store.documentOrigin = null
  store.resultView = 'none'
  store.status = '就绪'
  installResultNotice(() => {})
}

function jsonResponse(payload, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
  }
}

const WORKSPACE_STATE = (id) => ({
  workspace: { id, name: id, description: '' },
  origin: 'workbench',
  document: { formatVersion: 3, name: '工程', guid: 'g' },
  projectDocument: { members: [{ id: 1 }] },
  nodes: [{ id: 1, coords: [0, 0, 0] }],
  members: [{ id: 1, start: 1, end: 1 }],
  restraints: [],
  loadCases: [],
  combinations: [],
})

const SNAPSHOT = { document: null, documentError: '未打开' }

const SOLUTION = {
  elapsedMs: 12,
  dofs: 6,
  cases: [{ name: '恒载', displacements: [0, 0, 0], reactions: [] }],
  provenance: { solverId: 'femrs', solverVersion: '0.1.0', inputHash: 'hash' },
}

const MODAL = { frequencies: [8.2], modes: [[1]], converged: true }

/**
 * 假 `fetch`：记录每个请求；`/api/solve` 被调用时测试会看到（正是要证明它
 * **没有**被调用）。返回体按 URL 给最小可消费形状。
 *
 * @param {{ state?: (workspaceId: string) => unknown, snapshot?: unknown }} [options]
 */
function installFetch(options = {}) {
  const requests = []
  const fakeFetch = async (input, init) => {
    const url = String(input)
    requests.push({ url, method: init?.method ?? 'GET' })
    if (url.startsWith('/api/state')) {
      const workspaceId = new URL(url, 'http://x').searchParams.get('workspace') ?? ''
      return jsonResponse(options.state === undefined ? WORKSPACE_STATE(workspaceId) : options.state(workspaceId))
    }
    if (url === '/api/struct/state') {
      return jsonResponse(options.snapshot ?? SNAPSHOT)
    }
    if (url === '/api/solve') {
      return jsonResponse(SOLUTION)
    }
    if (url === '/api/workspaces') {
      return jsonResponse({ workspaces: [] })
    }
    throw new Error(`未预期的请求：${url}`)
  }
  globalThis.fetch = fakeFetch
  return requests
}

/** 是否有求解请求（只认 `POST /api/solve` 这条入口）。 */
function solveRequests(requests) {
  return requests.filter((item) => item.url === '/api/solve' || item.url.startsWith('/api/solve?'))
}

/* ─────────────────────────── 默认视图 ─────────────────────────── */

test('默认结果视图是「原始模型」：resultView = none、没有任何可用结果', () => {
  resetStore()
  assert.equal(store.resultView, 'none', '默认原始模型，不是变形')
  assert.equal(store.hasAvailableResult(), true, 'none 永远可用')
  assert.equal(store.hasAvailableResult('deformation'), false)
})

/* ─────────────────────────── 不自动求解 ─────────────────────────── */

test('openWorkspace：只读 /api/state + /api/struct/state，不 fetch /api/solve', async () => {
  resetStore()
  const requests = installFetch()

  await store.openWorkspace('portal-frame')

  assert.equal(store.geometry?.workspace.id, 'portal-frame')
  assert.equal(store.workspaceId, 'portal-frame')
  assert.equal(store.resultView, 'none', '打开后仍停在原始模型')
  assert.equal(store.status, '尚未求解', '打开后的事实是尚未求解')
  assert.equal(store.solution, null)
  assert.equal(solveRequests(requests).length, 0, '打开工作区不得自动求解')
  assert.equal(
    requests.filter((item) => item.url.startsWith('/api/state')).length,
    1,
    '几何只读一次',
  )
  assert.equal(
    requests.filter((item) => item.url === '/api/struct/state').length,
    1,
    '文档快照只读一次',
  )
})

test('openWorkspace：宿主预取的几何直接复用，不再发 /api/state（失败才回落）', async () => {
  resetStore()
  const requests = installFetch()

  await store.openWorkspace('portal-frame', {
    geometry: Promise.resolve(WORKSPACE_STATE('portal-frame')),
  })
  assert.equal(store.geometry?.workspace.id, 'portal-frame')
  assert.equal(
    requests.filter((item) => item.url.startsWith('/api/state')).length,
    0,
    '预取成功时不再发 /api/state',
  )

  // 预取失败（网络/形状坏）不是打开失败：回落到自己 fetch。
  resetStore()
  const fallbackRequests = installFetch()
  await store.openWorkspace('portal-frame', { geometry: Promise.reject(new Error('boom')) })
  assert.equal(store.geometry?.workspace.id, 'portal-frame')
  assert.equal(
    fallbackRequests.filter((item) => item.url.startsWith('/api/state')).length,
    1,
    '预取失败时回落一次 /api/state',
  )
})

test('openWorkspace：同一工作区重复打开被抑制；force 才重读几何', async () => {
  resetStore()
  const requests = installFetch()

  await store.openWorkspace('portal-frame')
  const afterFirst = requests.length
  await store.openWorkspace('portal-frame')
  assert.equal(requests.length, afterFirst, '同一工作区已打开：不再请求')

  await store.openWorkspace('portal-frame', { force: true })
  assert.equal(
    requests.filter((item) => item.url.startsWith('/api/state')).length,
    2,
    'force 用于文档整份替换后的强制重载',
  )
})

test('openWorkspace：旧 /api/state 响应不覆盖后开工作区的几何', async () => {
  resetStore()
  /** @type {Map<string, (value: unknown) => void>} */
  const resolvers = new Map()
  const requests = []
  globalThis.fetch = async (input) => {
    const url = String(input)
    requests.push(url)
    if (url.startsWith('/api/state')) {
      const workspaceId = new URL(url, 'http://x').searchParams.get('workspace') ?? ''
      return new Promise((resolve) => {
        resolvers.set(workspaceId, () => resolve(jsonResponse(WORKSPACE_STATE(workspaceId))))
      })
    }
    if (url === '/api/struct/state') return jsonResponse(SNAPSHOT)
    throw new Error(`未预期的请求：${url}`)
  }

  const first = store.openWorkspace('portal-frame')
  const second = store.openWorkspace('space-truss')
  // 后开的先回、先开的后回：先开的响应必须被代次检查丢弃。
  resolvers.get('space-truss')?.()
  await second
  assert.equal(store.geometry?.workspace.id, 'space-truss')
  resolvers.get('portal-frame')?.()
  await first
  assert.equal(store.geometry?.workspace.id, 'space-truss', '旧几何不能盖住新工作区')
  assert.equal(store.workspaceId, 'space-truss')
})

/* ─────────────────────── 切结果视图：无结果只提示 ─────────────────────── */

test('切到需要结果的视图且无结果：不发请求、只提示去「分析」页求解', () => {
  resetStore()
  const requests = installFetch()
  /** @type {string[]} */
  const notices = []
  installResultNotice((message) => notices.push(message))

  store.setResultView('deformation')
  assert.equal(store.resultView, 'deformation', '视图切换本身生效（不禁用按钮）')
  assert.equal(requests.length, 0, '切视图不触发任何请求（尤其不是 /api/solve）')
  assert.equal(notices.length, 1)
  assert.match(notices[0], /暂无结果/)
  assert.match(notices[0], /分析/)

  // 切回原始模型：什么都不做（不提示、不请求）。
  store.setResultView('none')
  assert.equal(notices.length, 1, '原始模型不需要结果，不提示')
  assert.equal(requests.length, 0)
})

test('振型视图：没有模态数据时提示；有模态数据时不提示', () => {
  resetStore()
  const requests = installFetch()
  /** @type {string[]} */
  const notices = []
  installResultNotice((message) => notices.push(message))

  store.setResultView('mode')
  assert.equal(notices.length, 1, '没有 modal 时提示')

  resetStore()
  installResultNotice((message) => notices.push(message))
  applySolutionPayload({ ...SOLUTION, modal: MODAL })
  store.setResultView('mode')
  assert.equal(notices.length, 1, '有模态数据时切振型不再提示')
  assert.equal(store.resultView, 'mode')
  assert.equal(solveRequests(requests).length, 0)
})

/* ─────────────────────── 有结果时切视图：不重新求解 ─────────────────────── */

test('有结果时切内力/变形视图：照常切换、不提示、不重新求解', () => {
  resetStore()
  const requests = installFetch()
  /** @type {string[]} */
  const notices = []
  installResultNotice((message) => notices.push(message))

  assert.equal(applySolutionPayload(SOLUTION), true)
  const accepted = requests.length

  store.setResultView('momentY')
  assert.equal(store.resultView, 'momentY')
  assert.equal(notices.length, 0, '有结果时不弹"暂无结果"')
  store.setResultView('deformation')
  assert.equal(notices.length, 0)
  assert.equal(requests.length, accepted, '切视图不重新求解、也不重读任何端点')
  assert.equal(solveRequests(requests).length, 0)
})

test('畸形的视图名被白名单拒绝：不改 resultView、不提示', () => {
  resetStore()
  const requests = installFetch()
  /** @type {string[]} */
  const notices = []
  installResultNotice((message) => notices.push(message))

  store.setResultView('bogus')
  assert.equal(store.resultView, 'none')
  assert.equal(notices.length, 0)
  assert.equal(requests.length, 0)
})

/* ─────────── AI 只加样式后：悬空的当前工况必须在重绘前清掉 ─────────── */

test('reconcileCaseName：新文档里没有该工况且没有结果时清空，有结果时保留', () => {
  resetStore()
  store.document = {
    patterns: [{ id: 10, name: '恒载', kind: 'dead', loads: [] }],
    loadCases: [],
    loadCombinations: [],
  }
  store.caseName = '恒载'
  assert.equal(store.reconcileCaseName(), true, '悬空工况被清掉')
  assert.equal(store.caseName, null)

  // 文档里有同名工况：保留用户的选择。
  store.document = { loadCases: [{ name: '恒载' }], loadCombinations: [] }
  store.caseName = '恒载'
  assert.equal(store.reconcileCaseName(), false)
  assert.equal(store.caseName, '恒载')

  // 时程工况不在静力 cases 里，但 timeHistories 有键：不能清。
  store.document = { loadCases: [], loadCombinations: [] }
  store.timeHistories = { 'TH-1': {} }
  store.caseName = 'TH-1'
  assert.equal(store.reconcileCaseName(), false)
  assert.equal(store.caseName, 'TH-1')

  // 有结果、但结果工况名不在文档里：这是真正的"结果与文档对不上"，
  // 保留名字让视口如实报告，不静默清掉。
  store.timeHistories = null
  store.solution = { cases: [{ name: '恒载' }] }
  store.document = { loadCases: [], loadCombinations: [] }
  store.caseName = '恒载'
  assert.equal(store.reconcileCaseName(), false)
  assert.equal(store.caseName, '恒载')
})
