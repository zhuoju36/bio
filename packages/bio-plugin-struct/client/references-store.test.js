/**
 * 参照在视口 store 里的状态契约（node --test，无 DOM / three）。
 *
 * 钉住：`refreshReferences` 读清单 + 几何、失败有可读原因；工作区打开时
 * 参照一起加载（与文档快照并行）；显隐全局开关只改本地显示偏好、不碰文档。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { installResultNotice, store } from './store.js'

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
  store.axesGeometry = null
  store.references = null
  store.referencesGeometry = null
  store.referencesError = null
  store.referencesPersistent = false
  store.referencesToken = 0
  store.showReferences = true
  store.resultView = 'none'
  store.status = '就绪'
  store.selection = null
  store.selectedMembers = []
  store.selectedNodes = []
  store.selectedLink = null
  store.selectedAxisIds = []
  store.hiddenAxisIds = new Set()
  store.hiddenMemberIds = new Set()
  installResultNotice(() => {})
}

function jsonResponse(payload, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() {
      return payload
    },
  }
}

function workspaceState(id) {
  return {
    workspace: { id, name: id, description: '' },
    origin: 'workbench',
    document: { formatVersion: 3, name: '工程', guid: 'g' },
    projectDocument: { members: [] },
    nodes: [],
    members: [],
    restraints: [],
    loadCases: [],
    combinations: [],
  }
}

test('refreshReferences：并行读清单与几何，带 workspace query；成功后记录持久化标记', async () => {
  resetStore()
  store.workspaceId = 'test:proj'
  const requests = []
  const references = [
    { id: 'ref-1', name: '平面', visible: true, exists: true, persisted: true },
  ]
  const referencesGeometry = [
    { id: 'ref-1', status: 'ok', visible: true, layers: [] },
  ]
  globalThis.fetch = async (url, init = {}) => {
    requests.push({ url, method: init.method ?? 'GET' })
    if (url.startsWith('/api/struct/references/geometry')) {
      return jsonResponse({ ok: true, persistent: true, references: referencesGeometry })
    }
    if (url.startsWith('/api/struct/references')) {
      return jsonResponse({ ok: true, persistent: true, references })
    }
    throw new Error(`未预期的请求：${url}`)
  }

  const ok = await store.refreshReferences()
  assert.equal(ok, true)
  assert.deepEqual(store.references, references)
  assert.deepEqual(store.referencesGeometry, referencesGeometry)
  assert.equal(store.referencesPersistent, true)
  assert.equal(store.referencesError, null)
  assert.equal(
    requests.find((request) => request.url.startsWith('/api/struct/references?'))?.url,
    '/api/struct/references?workspace=test%3Aproj',
  )
  assert.equal(
    requests.find((request) => request.url.startsWith('/api/struct/references/geometry'))?.url,
    '/api/struct/references/geometry?workspace=test%3Aproj',
  )
})

test('refreshReferences：读不到时保留可读原因（不抛、不静默空白）', async () => {
  resetStore()
  store.workspaceId = 'test:proj'
  globalThis.fetch = async (url) => {
    if (url.startsWith('/api/struct/references/geometry')) {
      return jsonResponse({ ok: true, persistent: true, references: [] })
    }
    return jsonResponse({ ok: false, error: { code: 'references-sidecar-invalid', message: '清单损坏' } }, 422)
  }
  const ok = await store.refreshReferences()
  assert.equal(ok, false)
  assert.equal(store.references, null)
  assert.deepEqual(store.referencesGeometry, [])
  assert.match(store.referencesError, /清单损坏/u)

  globalThis.fetch = async () => {
    throw new Error('connection refused')
  }
  const failed = await store.refreshReferences()
  assert.equal(failed, false)
  assert.equal(store.references, null)
  assert.equal(store.referencesGeometry, null)
  assert.match(store.referencesError, /connection refused/u)
})

test('工作区打开时加载参照：openWorkspace 同时读 /api/state、快照与参照几何', async () => {
  resetStore()
  const requests = []
  globalThis.fetch = async (url) => {
    requests.push(url)
    if (url.startsWith('/api/state')) return jsonResponse(workspaceState('test:proj'))
    if (url === '/api/struct/state') {
      return jsonResponse({ document: null, documentError: '未打开' })
    }
    if (url.startsWith('/api/struct/references/geometry')) {
      return jsonResponse({
        ok: true,
        persistent: true,
        references: [{ id: 'ref-1', status: 'ok', visible: true, layers: [] }],
      })
    }
    if (url.startsWith('/api/struct/references')) {
      return jsonResponse({
        ok: true,
        persistent: true,
        references: [{ id: 'ref-1', name: '平面', visible: true, exists: true }],
      })
    }
    throw new Error(`未预期的请求：${url}`)
  }
  await store.openWorkspace('test:proj')
  assert.equal(store.workspaceId, 'test:proj')
  assert.equal(store.references[0].id, 'ref-1')
  assert.equal(store.referencesGeometry[0].status, 'ok')
  assert.equal(store.referencesPersistent, true)
  assert.equal(store.referencesError, null)
  assert.ok(requests.some((url) => url.startsWith('/api/struct/references?')))
  assert.ok(requests.some((url) => url.startsWith('/api/struct/references/geometry')))
})

test('setShowReferences：只改显示偏好、同值不 emit', () => {
  resetStore()
  let emitted = 0
  const originalEmit = store.emit.bind(store)
  store.emit = (...args) => {
    emitted += 1
    return originalEmit(...args)
  }
  try {
    assert.equal(store.showReferences, true)
    assert.equal(store.setShowReferences(false), true)
    assert.equal(store.showReferences, false)
    assert.equal(emitted, 1)
    assert.equal(store.setShowReferences(false), false)
    assert.equal(emitted, 1)
    assert.equal(store.setShowReferences(true), true)
    assert.equal(store.showReferences, true)
  } finally {
    store.emit = originalEmit
  }
})
