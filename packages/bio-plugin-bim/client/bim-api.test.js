/**
 * `/api/ifc/*` 客户端单测：几何请求的 v2 参数与 BIFC1/BIFC2 自动分流。
 *
 * 用假 fetch 返回手工构造的字节流，不需要起 HTTP 服务；这样"客户端先于
 * 服务端落地"的兼容承诺（旧服务端仍工作）可以在 CI 里被钉住。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createBimProjectClient, createIfcClient } from './bim-api.js'
import {
  GEOMETRY_HEADER_BYTES,
  GEOMETRY_MAGIC,
  GEOMETRY_MAGIC_V2,
} from './geometry-codec.js'

function container(magic, meta, parts) {
  const metaBytes = Buffer.from(JSON.stringify(meta), 'utf8')
  const header = Buffer.alloc(GEOMETRY_HEADER_BYTES)
  header.write(magic, 0, 'latin1')
  const payload = Buffer.concat(parts)
  const padding = (4 - ((GEOMETRY_HEADER_BYTES + metaBytes.length) % 4)) % 4
  header.writeUInt32LE(metaBytes.length, 6)
  header.writeUInt32LE(payload.length, 10)
  return Buffer.concat([header, metaBytes, Buffer.alloc(padding), payload])
}

function bytesOf(view) {
  return Buffer.from(view.buffer, view.byteOffset, view.byteLength)
}

function v1Body() {
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0])
  const normals = new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1])
  const indices = new Uint32Array([0, 1, 2])
  return container(
    GEOMETRY_MAGIC,
    {
      offset: 0,
      limit: 512,
      total: 1,
      elapsedMs: 1,
      generated: true,
      chunks: [{ elementId: '40', positionCount: 9, normalCount: 9, indexCount: 3 }],
      diagnostics: [],
    },
    [bytesOf(positions), bytesOf(normals), bytesOf(indices)],
  )
}

function v2Body() {
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0])
  const indices = new Uint32Array([0, 1, 2])
  return container(
    GEOMETRY_MAGIC_V2,
    {
      format: 'BIFC2',
      offset: 0,
      limit: 512,
      total: 1,
      pending: false,
      hasNormals: false,
      chunks: [{ elementId: '40', vertexStart: 0, vertexCount: 3, indexStart: 0, indexCount: 3 }],
      diagnostics: [],
    },
    [bytesOf(positions), bytesOf(indices)],
  )
}

function fakeFetch(body, calls) {
  return async (url) => {
    calls.push(url)
    return {
      ok: true,
      status: 200,
      headers: new Headers(),
      arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength),
    }
  }
}

test('geometry：默认请求带 merge=1&normals=0，响应按魔数识别为 BIFC2', async () => {
  const calls = []
  const client = createIfcClient({ fetchImpl: fakeFetch(v2Body(), calls) })
  const page = await client.geometry(512, 512)
  assert.equal(calls.length, 1)
  assert.match(calls[0], /offset=512/)
  assert.match(calls[0], /limit=512/)
  assert.match(calls[0], /merge=1/)
  assert.match(calls[0], /normals=0/)
  assert.equal(page.format, 'BIFC2')
  assert.equal(page.chunks[0].elementId, '40')
})

test('geometry：旧服务端忽略 merge 参数返回 BIFC1，客户端仍走旧路径', async () => {
  const calls = []
  const client = createIfcClient({ fetchImpl: fakeFetch(v1Body(), calls) })
  const page = await client.geometry(0, 512)
  assert.equal(page.format, 'BIFC1')
  assert.equal(page.chunks.length, 1)
  assert.equal(page.chunks[0].positions.length, 9)
})

test('geometry：显式关掉 merge / 打开 normals 时参数同步变化', async () => {
  const calls = []
  const client = createIfcClient({ fetchImpl: fakeFetch(v1Body(), calls) })
  await client.geometry(0, 64, { merge: false, normals: true })
  assert.doesNotMatch(calls[0], /merge=1/)
  assert.doesNotMatch(calls[0], /normals=0/)
})

test('geometry：storey 参数透传（含 none）；geometryStatus 只读查询带 link', async () => {
  const calls = []
  const client = createIfcClient({ fetchImpl: fakeFetch(v2Body(), calls) }).withLink('lnk-7')
  await client.geometry(0, 512, { storey: '22' })
  assert.match(calls[0], /storey=22/)
  assert.match(calls[0], /link=lnk-7$/)
  await client.geometry(0, 512, { storey: 'none' })
  assert.match(calls[1], /storey=none/)
  await client.geometry(0, 512)
  assert.doesNotMatch(calls[2], /storey=/)

  const statusCalls = []
  const statusClient = createIfcClient({
    fetchImpl: async (url) => {
      statusCalls.push(url)
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ ok: true, cached: 3, complete: false }),
      }
    },
  }).withLink('lnk-7')
  const status = await statusClient.geometryStatus()
  assert.equal(status.cached, 3)
  assert.equal(statusCalls[0], '/api/ifc/geometry/status?link=lnk-7')
})

test('多链接：绑定 link 后读接口带 ?link=，几何 URL 也带', async () => {
  const calls = []
  const client = createIfcClient({ fetchImpl: fakeFetch(v2Body(), calls) }).withLink('lnk-7')
  assert.equal(client.link, 'lnk-7')
  await client.geometry(0, 512)
  assert.match(calls[0], /\?offset=0&limit=512&merge=1&normals=0&link=lnk-7$/)
  const treeCalls = []
  const treeClient = createIfcClient({
    link: 'lnk-7',
    fetchImpl: async (url) => {
      treeCalls.push(url)
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, tree: { id: '1' } }) }
    },
  })
  const payload = await treeClient.tree()
  assert.deepEqual(payload.tree, { id: '1' })
  assert.equal(treeCalls[0], '/api/ifc/tree?link=lnk-7')
})

test('按属性着色读取：属性目录与属性值分页的 URL 带 link 与查询参数', async () => {
  const calls = []
  const client = createIfcClient({
    link: 'lnk-7',
    fetchImpl: async (url) => {
      calls.push(url)
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true }) }
    },
  })
  await client.propertyCatalog()
  await client.propertyValues({
    propertySet: 'Pset_Wall Common',
    propertyName: 'IsExternal',
    offset: 500,
    limit: 500,
  })
  await client.propertyValues({ propertySet: 'P', propertyName: 'N' })
  assert.equal(calls[0], '/api/ifc/property-catalog?link=lnk-7')
  assert.equal(
    calls[1],
    '/api/ifc/property-values?propertySet=Pset_Wall+Common&propertyName=IsExternal&offset=500&limit=500&link=lnk-7',
  )
  assert.equal(
    calls[2],
    '/api/ifc/property-values?propertySet=P&propertyName=N&offset=0&limit=500&link=lnk-7',
  )
})

test('链接管理：列表 GET、导入 POST、移除 DELETE 的 URL/方法', async () => {
  const calls = []
  const client = createIfcClient({
    fetchImpl: async (url, init) => {
      calls.push({ url, method: init?.method ?? 'GET', body: init?.body })
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ ok: true, links: [], link: { id: 'lnk-1' }, removed: true }),
      }
    },
  })
  await client.listLinks()
  await client.addLink('/tmp/a.ifc', { discipline: 'arch', displayName: '建筑' })
  await client.removeLink('lnk-1')
  assert.deepEqual(calls.map((call) => call.method), ['GET', 'POST', 'DELETE'])
  assert.equal(calls[0].url, '/api/ifc/links')
  assert.equal(calls[1].url, '/api/ifc/links')
  assert.deepEqual(JSON.parse(calls[1].body), { path: '/tmp/a.ifc', discipline: 'arch', displayName: '建筑' })
  assert.equal(calls[2].url, '/api/ifc/links/lnk-1')
})

test('项目客户端：save/open/probe 的端点与 body', async () => {
  const calls = []
  const client = createBimProjectClient({
    fetchImpl: async (url, init) => {
      calls.push({ url, method: init?.method ?? 'GET', body: JSON.parse(init?.body ?? '{}') })
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true }) }
    },
  })
  await client.saveProject('/tmp/p.json', { kind: 'bim-project' })
  await client.openProject('/tmp/p.json')
  await client.probeLinks([{ path: '/tmp/a.ifc' }])
  assert.deepEqual(calls.map((call) => call.url), [
    '/api/bim/project/save',
    '/api/bim/project/open',
    '/api/bim/project/probe',
  ])
  assert.deepEqual(calls[0].body, { path: '/tmp/p.json', doc: { kind: 'bim-project' } })
  assert.deepEqual(calls[1].body, { path: '/tmp/p.json' })
  assert.deepEqual(calls[2].body, { links: [{ path: '/tmp/a.ifc' }] })
})

test('统一文件 IO：上传来源走 source 字段（链接导入 / 项目打开）', async () => {
  const calls = []
  const fetchImpl = async (url, init) => {
    calls.push({ url, body: JSON.parse(init?.body ?? '{}') })
    return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true }) }
  }
  const source = { kind: 'upload', name: '建筑.ifc', bytesBase64: 'AAAA' }
  const ifcClient = createIfcClient({ fetchImpl })
  await ifcClient.addLinkSource(source, { discipline: 'arch', displayName: '建筑' })
  assert.equal(calls[0].url, '/api/ifc/links')
  assert.deepEqual(calls[0].body, {
    source,
    reuseExisting: true,
    discipline: 'arch',
    displayName: '建筑',
  })

  const projectClient = createBimProjectClient({ fetchImpl })
  await projectClient.openProjectSource(source)
  assert.equal(calls[1].url, '/api/bim/project/open')
  assert.deepEqual(calls[1].body, { source })
})

test('业务错误：服务端 error.code 透出到 BimApiError', async () => {
  const client = createIfcClient({
    link: 'lnk-1',
    fetchImpl: async () => ({
      ok: false,
      status: 409,
      text: async () => JSON.stringify({ ok: false, error: { code: 'ifc-link-ambiguous', message: '多链接' } }),
    }),
  })
  await assert.rejects(client.tree(), (error) => {
    assert.equal(error.code, 'ifc-link-ambiguous')
    assert.equal(error.status, 409)
    assert.match(error.message, /多链接/)
    return true
  })
})
