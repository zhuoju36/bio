/**
 * 参照客户端 HTTP 纯逻辑测试（node --test，不碰 DOM / 网络）。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  referenceSourceName,
  referenceSourcePayload,
  requestReferenceDelete,
  requestReferenceGeometry,
  requestReferenceImport,
  requestReferenceReload,
  requestReferencesList,
  requestReferenceScan,
  requestReferenceUpdate,
} from './references-api.js'

function mockResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async text() {
      return JSON.stringify(body)
    },
  }
}

function recordingFetch(handler) {
  const calls = []
  const fetchImpl = async (url, init = {}) => {
    calls.push({
      url,
      method: init.method ?? 'GET',
      headers: init.headers ?? {},
      body: typeof init.body === 'string' ? init.body : undefined,
    })
    return handler({ url, init })
  }
  return { fetchImpl, calls }
}

test('referenceSourcePayload：path / upload(bytes / base64) 折成 FileSource；坏来源返回 null', () => {
  assert.deepEqual(referenceSourcePayload({ kind: 'path', path: ' /allowed/a.dxf ' }), {
    kind: 'path',
    path: '/allowed/a.dxf',
  })
  assert.deepEqual(referenceSourcePayload({ kind: 'path', path: '/allowed/a.dxf', name: 'A' }), {
    kind: 'path',
    path: '/allowed/a.dxf',
    name: 'A',
  })
  assert.deepEqual(
    referenceSourcePayload({ kind: 'upload', name: 'plan.dxf', bytes: new Uint8Array([1, 2, 3]) }),
    { kind: 'upload', name: 'plan.dxf', bytesBase64: 'AQID' },
  )
  assert.deepEqual(
    referenceSourcePayload({ kind: 'upload', bytesBase64: 'AQID' }),
    { kind: 'upload', name: 'upload.dxf', bytesBase64: 'AQID' },
  )
  assert.equal(referenceSourcePayload(null), null)
  assert.equal(referenceSourcePayload({ kind: 'upload', name: 'x' }), null)
  assert.equal(referenceSourcePayload({ kind: 'path', path: '  ' }), null)
  assert.equal(referenceSourcePayload({ kind: 'other' }), null)
})

test('referenceSourceName：name 优先，否则取路径最后一段', () => {
  assert.equal(referenceSourceName({ kind: 'upload', name: 'plan.dxf' }), 'plan.dxf')
  assert.equal(referenceSourceName({ kind: 'path', path: '/a/b/plan.dxf' }), 'plan.dxf')
  assert.equal(referenceSourceName({ kind: 'path', path: 'C:\\a\\plan.dwg' }), 'plan.dwg')
  assert.equal(referenceSourceName(null), '')
})

test('requestReferencesList / geometry：带 workspace query 的 GET', async () => {
  const list = recordingFetch(() => mockResponse(200, { ok: true, references: [] }))
  const result = await requestReferencesList({
    workspace: 'test:proj',
    fetchImpl: list.fetchImpl,
  })
  assert.equal(result.ok, true)
  assert.equal(list.calls[0].url, '/api/struct/references?workspace=test%3Aproj')
  assert.equal(list.calls[0].method, 'GET')

  const geometry = recordingFetch(() =>
    mockResponse(200, { ok: true, references: [{ id: 'a', status: 'ok' }] }),
  )
  const geometryResult = await requestReferenceGeometry({
    workspace: 'test:proj',
    fetchImpl: geometry.fetchImpl,
  })
  assert.equal(geometryResult.ok, true)
  assert.equal(geometryResult.body.references[0].id, 'a')
  assert.equal(
    geometry.calls[0].url,
    '/api/struct/references/geometry?workspace=test%3Aproj',
  )
})

test('requestReferenceImport：POST JSON { source, mode, options }', async () => {
  const { fetchImpl, calls } = recordingFetch(() =>
    mockResponse(200, { ok: true, reference: { id: 'ref-1' } }),
  )
  const source = { kind: 'path', path: '/allowed/plan.dxf' }
  const result = await requestReferenceImport({
    workspace: 'test:proj',
    mode: 'link',
    source,
    options: { name: '平面', rotation: 1.5 },
    fetchImpl,
  })
  assert.equal(result.ok, true)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, '/api/struct/references/import?workspace=test%3Aproj')
  assert.equal(calls[0].method, 'POST')
  assert.equal(calls[0].headers['content-type'], 'application/json')
  assert.deepEqual(JSON.parse(calls[0].body), {
    source,
    mode: 'link',
    options: { name: '平面', rotation: 1.5 },
  })

  const noOptions = recordingFetch(() => mockResponse(200, { ok: true }))
  await requestReferenceImport({
    workspace: 'w',
    mode: 'bind',
    source: { kind: 'upload', name: 'a.dxf', bytesBase64: 'AQID' },
    fetchImpl: noOptions.fetchImpl,
  })
  assert.deepEqual(JSON.parse(noOptions.calls[0].body), {
    source: { kind: 'upload', name: 'a.dxf', bytesBase64: 'AQID' },
    mode: 'bind',
  })
})

test('requestReferenceUpdate / Delete：PATCH / DELETE 带 id 与 workspace', async () => {
  const update = recordingFetch(() => mockResponse(200, { ok: true, reference: {} }))
  const updated = await requestReferenceUpdate({
    workspace: 'test:proj',
    id: 'ref-1',
    patch: { visible: false, color: '#ff0000' },
    fetchImpl: update.fetchImpl,
  })
  assert.equal(updated.ok, true)
  assert.equal(update.calls[0].url, '/api/struct/references/ref-1?workspace=test%3Aproj')
  assert.equal(update.calls[0].method, 'PATCH')
  assert.deepEqual(JSON.parse(update.calls[0].body), {
    visible: false,
    color: '#ff0000',
  })

  const remove = recordingFetch(() => mockResponse(200, { ok: true, removed: true }))
  const removed = await requestReferenceDelete({
    workspace: 'test:proj',
    id: 'ref-1',
    fetchImpl: remove.fetchImpl,
  })
  assert.equal(removed.ok, true)
  assert.equal(remove.calls[0].url, '/api/struct/references/ref-1?workspace=test%3Aproj')
  assert.equal(remove.calls[0].method, 'DELETE')
})

test('失败响应：带服务端原文 + 文件来源稳定码提示', async () => {
  const { fetchImpl } = recordingFetch(() =>
    mockResponse(413, {
      ok: false,
      error: { code: 'file-too-large', message: '文件 250 MB，超过上限 200 MB。' },
    }),
  )
  const result = await requestReferenceImport({
    workspace: 'w',
    mode: 'bind',
    source: { kind: 'upload', name: 'big.dxf', bytesBase64: 'AQID' },
    fetchImpl,
  })
  assert.equal(result.ok, false)
  assert.match(result.message, /超过上限/u)
  assert.match(result.message, /请拆分图纸/u)

  const network = await requestReferencesList({
    workspace: 'w',
    fetchImpl: async () => {
      throw new Error('connection refused')
    },
  })
  assert.equal(network.ok, false)
  assert.match(network.message, /connection refused/u)
})

test('requestReferenceScan / Reload：POST JSON source、POST /:id/reload', async () => {
  const scan = recordingFetch(() =>
    mockResponse(200, { ok: true, file: { name: 'plan.dxf' }, layers: [] }),
  )
  const source = { kind: 'path', path: '/allowed/plan.dxf' }
  const scanResult = await requestReferenceScan({ source, fetchImpl: scan.fetchImpl })
  assert.equal(scanResult.ok, true)
  assert.equal(scan.calls[0].url, '/api/struct/references/scan')
  assert.equal(scan.calls[0].method, 'POST')
  assert.deepEqual(JSON.parse(scan.calls[0].body), { source })

  const reload = recordingFetch(() =>
    mockResponse(200, { ok: true, geometry: { status: 'ok' } }),
  )
  const reloadResult = await requestReferenceReload({
    workspace: 'test:proj',
    id: 'ref-1',
    fetchImpl: reload.fetchImpl,
  })
  assert.equal(reloadResult.ok, true)
  assert.equal(
    reload.calls[0].url,
    '/api/struct/references/ref-1/reload?workspace=test%3Aproj',
  )
  assert.equal(reload.calls[0].method, 'POST')
})
