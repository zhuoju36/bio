/**
 * `/api/ifc/*` 纯函数路由单测（不起 HTTP 服务）。
 *
 * 用 M0 的静态 fixture 走真实解析链路（web-ifc WASM），因此这些测试同时
 * 钉住了三件事：
 *  1. 路由的 JSON 形状与状态码（open/summary/tree/elements/element/properties/close）；
 *  2. 几何二进制容器的可解码性（`geometry.ts` 的格式说明与实现一致）；
 *  3. 坏文件 / 未打开 / 方法错误都回可操作的 4xx，而不是 500 或空 200。
 */

import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import type { IfcApiResponse } from './http.ts'
import { handleIfcApi, IFC_GEOMETRY_MAGIC } from './index.ts'
import { IfcViewerService } from './service.ts'

const FIXTURE_PATH = fileURLToPath(
  new URL('../../bio-ifc-webifc/test/fixtures/minimal-IFC4.ifc', import.meta.url),
)
const FIXTURE_BYTES = new Uint8Array(readFileSync(FIXTURE_PATH))
const WALL_GUID = '7YvctVUKr0kugbFTf53O9L'

/** 静默日志 + 真实时钟/内存：测试关心契约，不关心日志噪声。 */
function createService(): IfcViewerService {
  // M3-P：单测不读全局 /tmp 缓存，避免测试之间互相命中（缓存行为在 cache.test.ts 专门覆盖）。
  return new IfcViewerService({ log: () => {}, workerLog: false, cacheDir: false })
}

async function request(
  service: IfcViewerService,
  method: string,
  pathname: string,
  options: { readonly search?: string; readonly body?: unknown } = {},
): Promise<IfcApiResponse> {
  return handleIfcApi(service, {
    method,
    pathname,
    search: new URLSearchParams(options.search ?? ''),
    body: options.body,
  })
}

/** 断言 JSON 响应并返回 `{status, body}`。 */
async function json(
  service: IfcViewerService,
  method: string,
  pathname: string,
  options: { readonly search?: string; readonly body?: unknown } = {},
): Promise<{ status: number; body: Record<string, any> }> {
  const response = await request(service, method, pathname, options)
  assert.ok('json' in response, `期望 JSON 响应（${method} ${pathname}）`)
  return { status: response.status, body: response.json as Record<string, any> }
}

async function binary(
  service: IfcViewerService,
  pathname: string,
  search: string,
): Promise<{ status: number; binary: Uint8Array; headers: Readonly<Record<string, string>> }> {
  const response = await request(service, 'GET', pathname, { search })
  assert.ok('binary' in response, `期望二进制响应（GET ${pathname}）`)
  return response
}

/** 打开 fixture；调用方负责 close。 */
async function openFixture(service: IfcViewerService): Promise<Record<string, any>> {
  const { status, body } = await json(service, 'POST', '/api/ifc/open', {
    body: { path: FIXTURE_PATH },
  })
  assert.equal(status, 200)
  assert.equal(body['ok'], true)
  return body
}

/**
 * 手工解码容器（与 `geometry.ts` 文件头的格式说明一一对应）。
 *
 * 刻意不在测试里调用服务端的私有解码器：客户端也要按同一份文档实现解码，
 * 用独立实现对照才能发现"两边一起错"。
 */
function decodeContainer(body: Uint8Array): {
  magic: string
  meta: Record<string, any>
  chunks: Array<{
    meta: Record<string, any>
    positions: Float32Array
    normals: Float32Array | undefined
    indices: Uint32Array
  }>
} {
  const buffer = body.buffer
  const view = new DataView(buffer, body.byteOffset, body.byteLength)
  const magic = Buffer.from(buffer, body.byteOffset, 6).toString('latin1')
  assert.equal(magic, IFC_GEOMETRY_MAGIC)
  const metaLength = view.getUint32(6, true)
  const payloadLength = view.getUint32(10, true)
  const meta = JSON.parse(
    Buffer.from(buffer, body.byteOffset + 14, metaLength).toString('utf8'),
  ) as Record<string, any>
  const payloadStart = body.byteOffset + 14 + metaLength + ((4 - ((14 + metaLength) % 4)) % 4)
  assert.equal(body.byteLength - (payloadStart - body.byteOffset), payloadLength)

  let cursor = payloadStart
  const chunks = (meta['chunks'] as Record<string, any>[]).map((chunkMeta) => {
    const positionCount = Number(chunkMeta['positionCount'])
    const normalCount = Number(chunkMeta['normalCount'])
    const indexCount = Number(chunkMeta['indexCount'])
    const positions = new Float32Array(buffer, cursor, positionCount)
    cursor += positionCount * 4
    const normals = normalCount === 0 ? undefined : new Float32Array(buffer, cursor, normalCount)
    cursor += normalCount * 4
    const indices = new Uint32Array(buffer, cursor, indexCount)
    cursor += indexCount * 4
    return { meta: chunkMeta, positions, normals, indices }
  })
  assert.equal(cursor - payloadStart, payloadLength)
  return { magic, meta, chunks }
}

/**
 * 独立解码 BIFC2（与 `geometry.ts` 的文件头说明对照，刻意不复用服务端编码器）。
 *
 * `hasNormals` 时 payload 是 positions + normals + indices 三段；`merged:false`
 * 时按 chunk 顺序逐块读 `positions, [normals], indices`。
 */
function decodeV2(body: Uint8Array): {
  meta: Record<string, any>
  chunks: Array<{
    meta: Record<string, any>
    positions: Float32Array
    indices: Uint32Array
    indicesLocal: Uint32Array
  }>
  rawPositions: Float32Array
  rawIndices: Uint32Array
  normals: Float32Array | undefined
} {
  assert.equal(body.byteOffset, 0, 'body 必须独立于 Node Buffer pool，保证视图对齐')
  const buffer = body.buffer
  const view = new DataView(buffer, body.byteOffset, body.byteLength)
  assert.equal(Buffer.from(buffer, body.byteOffset, 6).toString('latin1'), 'BIFC2\n')
  const metaLength = view.getUint32(6, true)
  const payloadLength = view.getUint32(10, true)
  const meta = JSON.parse(
    Buffer.from(buffer, body.byteOffset + 14, metaLength).toString('utf8'),
  ) as Record<string, any>
  const payloadStart = body.byteOffset + 14 + metaLength + ((4 - ((14 + metaLength) % 4)) % 4)
  assert.equal(payloadStart % 4, 0)
  assert.equal(body.byteLength - (payloadStart - body.byteOffset), payloadLength)

  const metas = meta['chunks'] as Array<Record<string, any>>
  let totalVertices = 0
  let totalIndices = 0
  for (const chunkMeta of metas) {
    totalVertices += Number(chunkMeta['vertexCount'])
    totalIndices += Number(chunkMeta['indexCount'])
  }
  const expectedPayload =
    totalVertices * 3 * 4 + (meta['hasNormals'] === true ? totalVertices * 3 * 4 : 0) + totalIndices * 4
  assert.equal(payloadLength, expectedPayload)

  if (meta['merged'] === true) {
    const rawPositions = new Float32Array(buffer, payloadStart, totalVertices * 3)
    const normalOffset = payloadStart + totalVertices * 3 * 4
    const normals =
      meta['hasNormals'] === true ? new Float32Array(buffer, normalOffset, totalVertices * 3) : undefined
    const indexOffset = normalOffset + (normals === undefined ? 0 : totalVertices * 3 * 4)
    const rawIndices = new Uint32Array(buffer, indexOffset, totalIndices)
    const chunks = metas.map((chunkMeta) => {
      const vertexStart = Number(chunkMeta['vertexStart'])
      const vertexCount = Number(chunkMeta['vertexCount'])
      const indexStart = Number(chunkMeta['indexStart'])
      const indexCount = Number(chunkMeta['indexCount'])
      const indices = rawIndices.slice(indexStart, indexStart + indexCount)
      return {
        meta: chunkMeta,
        positions: rawPositions.slice(vertexStart * 3, (vertexStart + vertexCount) * 3),
        indices,
        indicesLocal: indices.map((index) => index - vertexStart),
      }
    })
    return { meta, chunks, rawPositions, rawIndices, normals }
  }

  // merge=0：逐块布局。
  let cursor = payloadStart
  const chunks = metas.map((chunkMeta) => {
    const vertexCount = Number(chunkMeta['vertexCount'])
    const indexCount = Number(chunkMeta['indexCount'])
    const positions = new Float32Array(buffer, cursor, vertexCount * 3)
    cursor += vertexCount * 3 * 4
    if (meta['hasNormals'] === true) cursor += vertexCount * 3 * 4
    const indices = new Uint32Array(buffer, cursor, indexCount)
    cursor += indexCount * 4
    const chunk = {
      meta: chunkMeta,
      positions: positions.slice(),
      indices: indices.slice(),
      indicesLocal: indices.slice(),
    }
    return chunk
  })
  assert.equal(cursor - payloadStart, payloadLength)
  const rawPositions = new Float32Array(totalVertices * 3)
  const rawIndices = new Uint32Array(totalIndices)
  let vertexCursor = 0
  let indexCursor = 0
  for (const chunk of chunks) {
    rawPositions.set(chunk.positions, vertexCursor)
    rawIndices.set(chunk.indices, indexCursor)
    vertexCursor += chunk.positions.length
    indexCursor += chunk.indices.length
  }
  return { meta, chunks, rawPositions, rawIndices, normals: undefined }
}

test('POST /api/ifc/open（路径）：返回 sessionId / summary / diagnostics / elapsedMs', async () => {
  const service = createService()
  try {
    const body = await openFixture(service)
    assert.match(String(body['sessionId']), /^ifc-/)
    assert.equal(body['summary'].schema, 'IFC4')
    assert.equal(body['summary'].projectName, 'Minimal IFC4')
    assert.equal(body['summary'].storeys.length, 1)
    assert.equal(body['summary'].storeys[0].name, 'Level 1')
    assert.equal(body['summary'].elementCount, 1)
    assert.equal(body['summary'].units.length, 'm')
    assert.equal(body['summary'].sourceLengthUnit, 'mm')
    assert.equal(typeof body['elapsedMs'], 'number')
    assert.ok(body['elapsedMs'] >= 0)
    assert.deepEqual(body['source'], {
      kind: 'path',
      path: FIXTURE_PATH,
      name: 'minimal-IFC4.ifc',
      bytes: FIXTURE_BYTES.byteLength,
    })
    assert.ok(Array.isArray(body['diagnostics']))
    assert.equal(service.sessionId, body['sessionId'])
  } finally {
    service.close()
  }
})

test('POST /api/ifc/open（bytesBase64）：与路径打开得到同一模型', async () => {
  const service = createService()
  try {
    const first = await json(service, 'POST', '/api/ifc/open', {
      body: {
        bytesBase64: Buffer.from(FIXTURE_BYTES).toString('base64'),
        name: '拖进来的.ifc',
      },
    })
    assert.equal(first.status, 200)
    assert.equal(first.body['summary'].elementCount, 1)
    assert.equal(first.body['source'].kind, 'bytes')
    assert.equal(first.body['source'].name, '拖进来的.ifc')

    // 打开新文件替换旧会话：再打开一次，sessionId 必须变。
    const second = await openFixture(service)
    assert.notEqual(second['sessionId'], first.body['sessionId'])
  } finally {
    service.close()
  }
})

test('GET summary / tree / elements / element / properties：树与属性可读', async () => {
  const service = createService()
  try {
    const opened = await openFixture(service)

    const summary = await json(service, 'GET', '/api/ifc/summary')
    assert.equal(summary.status, 200)
    assert.equal(summary.body['sessionId'], opened['sessionId'])
    assert.equal(summary.body['summary'].elementCount, 1)
    assert.ok(Array.isArray(summary.body['diagnostics']))

    const treeBody = await json(service, 'GET', '/api/ifc/tree')
    const tree = treeBody.body['tree']
    assert.equal(tree.kind, 'project')
    // 从根走一条 project → site → building → storey → element 的路径。
    const kinds: string[] = []
    let node = tree
    while (node.children.length > 0) {
      node = node.children[0]
      kinds.push(node.kind)
    }
    assert.deepEqual(kinds, ['site', 'building', 'storey', 'element'])
    assert.equal(node.name, 'Wall 01')

    const elements = await json(service, 'GET', '/api/ifc/elements', { search: 'offset=0&limit=10' })
    assert.equal(elements.body['total'], 1)
    assert.equal(elements.body['offset'], 0)
    assert.equal(elements.body['limit'], 10)
    assert.equal(elements.body['elements'][0].id, '40')
    assert.equal(elements.body['elements'][0].storeyId, '22')
    const beyond = await json(service, 'GET', '/api/ifc/elements', { search: 'offset=1&limit=10' })
    assert.equal(beyond.body['elements'].length, 0)

    // expressID 与 GUID 两种键都能查。
    const byExpress = await json(service, 'GET', '/api/ifc/element/40')
    assert.equal(byExpress.body['element'].name, 'Wall 01')
    assert.equal(byExpress.body['element'].type, 'IFCWALL')
    const byGuid = await json(service, 'GET', `/api/ifc/element/${WALL_GUID}`)
    assert.equal(byGuid.body['element'].id, '40')

    const properties = await json(service, 'GET', '/api/ifc/properties/40')
    assert.equal(properties.body['element'].id, '40')
    const wallCommon = properties.body['propertySets'].find(
      (set: Record<string, any>) => set.name === 'Pset_WallCommon',
    )
    assert.ok(wallCommon !== undefined, '属性里必须有 Pset_WallCommon')
    const values = new Map(
      wallCommon.properties.map((property: Record<string, any>) => [property.name, property.value]),
    )
    assert.equal(values.get('IsExternal'), 'true')
    assert.equal(values.get('Reference'), 'Wall-01')
    // M2：后台索引完成后，第一次点击也接近 0 ms，并回传耗时字段。
    assert.equal(typeof properties.body['elapsedMs'], 'number')
    assert.equal(properties.body['elapsedMs'] >= 0, true)
    assert.equal(properties.body['indexReady'], true)

    // 未知构件：404，不是空属性集。
    const missing = await json(service, 'GET', '/api/ifc/properties/不存在')
    assert.equal(missing.status, 404)
    assert.equal(missing.body['error'].code, 'ifc-element-not-found')
  } finally {
    service.close()
  }
})

test('GET property-catalog / property-values：按属性着色的只读目录与值分页', async () => {
  const service = createService()
  try {
    await openFixture(service)

    const catalog = await json(service, 'GET', '/api/ifc/property-catalog')
    assert.equal(catalog.status, 200)
    assert.equal(catalog.body['totalElements'], 1)
    assert.equal(typeof catalog.body['elapsedMs'], 'number')
    assert.equal(catalog.body['indexReady'], true)
    const entries = catalog.body['entries'] as Array<Record<string, any>>
    const external = entries.find(
      (entry) =>
        entry['propertySet'] === 'Pset_WallCommon' && entry['propertyName'] === 'IsExternal',
    )
    assert.ok(external !== undefined, '目录里必须有 Pset_WallCommon / IsExternal')
    assert.equal(external['elementCount'], 1)
    assert.ok(
      entries.some((entry) => entry['propertyName'] === 'Reference'),
      '目录应列出同一属性集的其它属性',
    )

    const values = await json(service, 'GET', '/api/ifc/property-values', {
      search: 'propertySet=Pset_WallCommon&propertyName=IsExternal&offset=0&limit=10',
    })
    assert.equal(values.status, 200)
    assert.equal(values.body['total'], 1)
    assert.equal(values.body['offset'], 0)
    assert.equal(values.body['limit'], 10)
    assert.deepEqual(values.body['entries'], [{ elementId: '40', values: ['true'] }])

    // 缺失属性也给出条目（values: []），客户端不用猜"没返回的是缺失还是没翻到"。
    const missing = await json(service, 'GET', '/api/ifc/property-values', {
      search: 'propertySet=Pset_WallCommon&propertyName=NoSuch&offset=0&limit=10',
    })
    assert.equal(missing.status, 200)
    assert.deepEqual(missing.body['entries'], [{ elementId: '40', values: [] }])

    const beyond = await json(service, 'GET', '/api/ifc/property-values', {
      search: 'propertySet=Pset_WallCommon&propertyName=IsExternal&offset=1&limit=10',
    })
    assert.equal(beyond.status, 200)
    assert.equal(beyond.body['total'], 1)
    assert.deepEqual(beyond.body['entries'], [])

    const missingName = await json(service, 'GET', '/api/ifc/property-values', {
      search: 'propertySet=Pset_WallCommon',
    })
    assert.equal(missingName.status, 400)
    assert.equal(missingName.body['error'].code, 'ifc-query-invalid')

    const tooLarge = await json(service, 'GET', '/api/ifc/property-values', {
      search: 'propertySet=Pset_WallCommon&propertyName=IsExternal&limit=1001',
    })
    assert.equal(tooLarge.status, 400)
    assert.equal(tooLarge.body['error'].code, 'ifc-query-invalid')

    const method = await json(service, 'POST', '/api/ifc/property-catalog')
    assert.equal(method.status, 405)
  } finally {
    service.close()
  }
})

test('GET /api/ifc/geometry（无 format 参数）：仍是 BIFC1，旧客户端不受影响', async () => {
  const service = createService()
  try {
    await openFixture(service)

    const response = await binary(service, '/api/ifc/geometry', 'offset=0&limit=64')
    assert.equal(response.status, 200)
    assert.equal(response.headers['x-bio-ifc-offset'], '0')
    assert.equal(response.headers['x-bio-ifc-limit'], '64')
    assert.equal(response.headers['x-bio-ifc-geometry-format'], 'BIFC1')
    // v1 语义：请求会等后台完成，所以 total 是最终总数（不依赖首包时刻）。
    const total = Number(response.headers['x-bio-ifc-total'])
    assert.ok(total >= 1, 'fixture 的墙至少产生一个 chunk')
    // generated 表示"这次请求是否撞上后台还在三角化"，夹具很小所以两种都合法。
    assert.ok(['true', 'false'].includes(response.headers['x-bio-ifc-generated'] ?? ''))

    const decoded = decodeContainer(response.binary)
    assert.equal(decoded.meta['offset'], 0)
    assert.equal(decoded.meta['total'], total)
    assert.equal(decoded.chunks.length, total)
    const first = decoded.chunks[0]
    assert.ok(first !== undefined)
    assert.equal(first.meta['elementId'], '40')
    assert.equal(first.positions.length % 3, 0)
    assert.ok(first.positions.length > 0)
    assert.equal(first.indices.length % 3, 0)
    assert.ok(first.indices.length > 0)
    assert.ok(first.positions.every((value) => Number.isFinite(value)))
    if (first.normals !== undefined) {
      assert.equal(first.normals.length, first.positions.length)
    }

    // 墙 2000×200×3000 mm → 米制世界坐标 2 × 3 × 0.2（web-ifc 模型系 Y-up）。
    const span = (values: Float32Array, stride: number, offset: number): number => {
      let min = Number.POSITIVE_INFINITY
      let max = Number.NEGATIVE_INFINITY
      for (let index = offset; index < values.length; index += stride) {
        const value = values[index] ?? 0
        min = Math.min(min, value)
        max = Math.max(max, value)
      }
      return max - min
    }
    assert.ok(Math.abs(span(first.positions, 3, 0) - 2) < 0.01)
    assert.ok(Math.abs(span(first.positions, 3, 1) - 3) < 0.01)
    assert.ok(Math.abs(span(first.positions, 3, 2) - 0.2) < 0.001)

    // 显式 format=bifc1 也必须走 BIFC1（客户端可以钉死旧格式）。
    const explicitV1 = await binary(service, '/api/ifc/geometry', 'format=bifc1&offset=0&limit=1')
    assert.equal(explicitV1.headers['x-bio-ifc-geometry-format'], 'BIFC1')
    assert.equal(explicitV1.headers['x-bio-ifc-pending'], 'false')

    // 第二次请求命中会话缓存：offset 越界返回空 chunks，total 不变。
    const second = await binary(service, '/api/ifc/geometry', 'offset=1&limit=1')
    const secondDecoded = decodeContainer(second.binary)
    assert.equal(secondDecoded.chunks.length, 0)
    assert.equal(secondDecoded.meta['offset'], 1)
    assert.equal(secondDecoded.meta['total'], total)
    assert.equal(typeof secondDecoded.meta['elapsedMs'], 'number')
  } finally {
    service.close()
  }
})

test('GET /api/ifc/geometry（merge/normals）：BIFC2 可解码，默认丢 normals', async () => {
  const service = createService()
  try {
    await openFixture(service)

    const response = await binary(service, '/api/ifc/geometry', 'offset=0&limit=64&merge=1&normals=0')
    assert.equal(response.status, 200)
    assert.equal(response.headers['x-bio-ifc-geometry-format'], 'BIFC2')
    assert.equal(response.headers['x-bio-ifc-normals'], '0')
    assert.equal(response.headers['x-bio-ifc-pending'], 'false')
    assert.equal(response.headers['x-bio-ifc-merged'], '1')

    const decoded = decodeV2(response.binary)
    assert.equal(decoded.meta['format'], 'BIFC2')
    assert.equal(decoded.meta['hasNormals'], false)
    assert.equal(decoded.meta['pending'], false)
    assert.equal(decoded.meta['merged'], true)
    assert.equal(decoded.meta['offset'], 0)
    assert.equal(decoded.meta['limit'], 64)
    assert.ok(decoded.meta['total'] >= 1)
    assert.equal(decoded.chunks.length, decoded.meta['total'])
    assert.equal(decoded.normals, undefined, 'normals=0 时 payload 里不能有法线段')

    const first = decoded.chunks[0]
    assert.ok(first !== undefined)
    assert.equal(first.meta['elementId'], '40')
    assert.equal(first.meta['vertexStart'], 0)
    assert.ok(first.meta['vertexCount'] > 0)
    assert.equal(first.meta['indexStart'], 0)
    assert.equal(first.positions.length, first.meta['vertexCount'] * 3)
    assert.equal(first.indices.length, first.meta['indexCount'])
    // 单 chunk 页：索引原样（重定基 +0）。
    assert.deepEqual(Array.from(first.indices), Array.from(decoded.rawIndices))

    // format=bifc2 单独出现也必须走 v2（客户端可以显式指定）。
    const explicit = await binary(service, '/api/ifc/geometry', 'format=bifc2&offset=0&limit=1')
    assert.equal(explicit.headers['x-bio-ifc-geometry-format'], 'BIFC2')
  } finally {
    service.close()
  }
})

test('GET /api/ifc/geometry?normals=1：BIFC2 带法线段，长度与顶点一致', async () => {
  const service = createService()
  try {
    await openFixture(service)
    const response = await binary(service, '/api/ifc/geometry', 'offset=0&limit=64&merge=1&normals=1')
    assert.equal(response.headers['x-bio-ifc-normals'], '1')
    const decoded = decodeV2(response.binary)
    assert.equal(decoded.meta['hasNormals'], true)
    assert.ok(decoded.normals !== undefined)
    assert.equal(decoded.normals.length, decoded.rawPositions.length)
    assert.ok(decoded.normals.every((value) => Number.isFinite(value)))
  } finally {
    service.close()
  }
})

test('GET /api/ifc/geometry?storey=：按楼层过滤分页，默认协议不受影响', async () => {
  const service = createService()
  try {
    await openFixture(service)

    // 夹具只有 Level 1（#22）里的一堵墙 #40。
    const all = await binary(service, '/api/ifc/geometry', 'format=bifc1&offset=0&limit=64')
    const allTotal = Number(all.headers['x-bio-ifc-total'])
    assert.ok(allTotal >= 1)
    assert.equal(all.headers['x-bio-ifc-storey'], undefined, '不传 storey 时响应头保持原样')

    const matching = await binary(
      service,
      '/api/ifc/geometry',
      'format=bifc1&storey=22&offset=0&limit=64',
    )
    assert.equal(matching.headers['x-bio-ifc-storey'], '22')
    assert.equal(Number(matching.headers['x-bio-ifc-total']), allTotal)
    const matchingDecoded = decodeContainer(matching.binary)
    assert.equal(matchingDecoded.meta['storey'], '22')
    assert.equal(matchingDecoded.chunks.length, allTotal)
    assert.equal(matchingDecoded.chunks[0]?.meta['elementId'], '40')

    // 其它楼层返回 0 个 chunk（分页窗口按过滤后的数量算，不是稀疏页）。
    const other = await binary(
      service,
      '/api/ifc/geometry',
      'format=bifc1&storey=23&offset=0&limit=64',
    )
    assert.equal(other.headers['x-bio-ifc-storey'], '23')
    assert.equal(Number(other.headers['x-bio-ifc-total']), 0)
    assert.equal(decodeContainer(other.binary).chunks.length, 0)

    // storeyId 是别名；storey=none 只匹配无楼层构件（夹具里没有）。
    const alias = await binary(
      service,
      '/api/ifc/geometry',
      'format=bifc1&storeyId=22&offset=0&limit=64',
    )
    assert.equal(alias.headers['x-bio-ifc-storey'], '22')
    assert.equal(Number(alias.headers['x-bio-ifc-total']), allTotal)
    const none = await binary(
      service,
      '/api/ifc/geometry',
      'format=bifc1&storey=none&offset=0&limit=64',
    )
    assert.equal(none.headers['x-bio-ifc-storey'], 'none')
    assert.equal(decodeContainer(none.binary).chunks.length, 0)

    // BIFC2 同样透传过滤值（元数据 + 响应头），客户端按楼层懒加载可直接用。
    const v2 = await binary(
      service,
      '/api/ifc/geometry',
      'merge=1&normals=0&storey=22&offset=0&limit=64',
    )
    const v2Decoded = decodeV2(v2.binary)
    assert.equal(v2.headers['x-bio-ifc-storey'], '22')
    assert.equal(v2Decoded.meta['storey'], '22')
    assert.equal(Number(v2Decoded.meta['total']), allTotal)
    assert.equal(v2Decoded.meta['storey'], '22')

    // 参数校验：空值/冲突回 400，而不是静默当成全量。
    assert.equal(
      (await json(service, 'GET', '/api/ifc/geometry', { search: 'merge=1&storey=' })).status,
      400,
    )
    assert.equal(
      (
        await json(service, 'GET', '/api/ifc/geometry', {
          search: 'merge=1&storey=22&storeyId=23',
        })
      ).status,
      400,
    )
  } finally {
    service.close()
  }
})

test('GET /api/ifc/geometry?merge=0：逐块布局也能解码，索引是块内局部索引', async () => {
  const service = createService()
  try {
    await openFixture(service)
    const response = await binary(service, '/api/ifc/geometry', 'offset=0&limit=64&merge=0&normals=0')
    const decoded = decodeV2(response.binary)
    assert.equal(decoded.meta['merged'], false)
    const first = decoded.chunks[0]
    assert.ok(first !== undefined)
    assert.deepEqual(Array.from(first.indices), Array.from(decoded.rawIndices))
  } finally {
    service.close()
  }
})

test('GET /api/ifc/geometry/status：反映 ready/cached/complete，参数校验 400', async () => {
  const service = createService()
  try {
    await openFixture(service)
    // 等后台流跑完（fixture 很小，轮询几拍即可）。
    let status = await json(service, 'GET', '/api/ifc/geometry/status')
    for (let attempt = 0; attempt < 100 && status.body['complete'] !== true; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10))
      status = await json(service, 'GET', '/api/ifc/geometry/status')
    }
    assert.equal(status.status, 200)
    assert.equal(status.body['ready'], true)
    assert.ok(Number(status.body['cached']) >= 1)
    assert.equal(status.body['complete'], true)
    assert.equal(status.body['pending'], false)
    assert.equal(status.body['stats'].complete, true)

    assert.equal((await json(service, 'GET', '/api/ifc/geometry', { search: 'format=bifc3' })).status, 400)
    assert.equal((await json(service, 'GET', '/api/ifc/geometry', { search: 'normals=2' })).status, 400)
    assert.equal((await json(service, 'GET', '/api/ifc/geometry', { search: 'merge=x' })).status, 400)
  } finally {
    service.close()
  }
})

test('POST /api/ifc/close：关闭后读返回 409；重复 close 幂等', async () => {
  const service = createService()
  try {
    await openFixture(service)
    const first = await json(service, 'POST', '/api/ifc/close')
    assert.equal(first.body['ok'], true)
    assert.equal(first.body['closed'], true)
    assert.equal((await json(service, 'POST', '/api/ifc/close')).body['closed'], false)

    const after = await json(service, 'GET', '/api/ifc/summary')
    assert.equal(after.status, 409)
    assert.equal(after.body['error'].code, 'no-session')
    assert.equal((await json(service, 'GET', '/api/ifc/tree')).status, 409)
    assert.equal((await request(service, 'GET', '/api/ifc/geometry')).status, 409)
  } finally {
    service.close()
  }
})

test('坏文件 / 缺路径 / 坏 base64：都是带稳定 code 的 400', async () => {
  const service = createService()
  const dir = mkdtempSync(join(tmpdir(), 'bio-ifc-http-'))
  try {
    const bad = join(dir, 'bad.ifc')
    writeFileSync(bad, '这不是 IFC 文件')
    const badResponse = await json(service, 'POST', '/api/ifc/open', { body: { path: bad } })
    assert.equal(badResponse.status, 400)
    assert.equal(badResponse.body['error'].code, 'not-step-ifc')

    const missing = await json(service, 'POST', '/api/ifc/open', {
      body: { path: join(dir, 'missing.ifc') },
    })
    assert.equal(missing.status, 400)
    assert.equal(missing.body['error'].code, 'file-read-failed')

    const empty = await json(service, 'POST', '/api/ifc/open', { body: {} })
    assert.equal(empty.status, 400)
    assert.equal(empty.body['error'].code, 'ifc-open-input-missing')

    const both = await json(service, 'POST', '/api/ifc/open', {
      body: {
        path: FIXTURE_PATH,
        bytesBase64: Buffer.from(FIXTURE_BYTES).toString('base64'),
      },
    })
    assert.equal(both.status, 400)
    assert.equal(both.body['error'].code, 'ifc-open-input-ambiguous')

    const badBase64 = await json(service, 'POST', '/api/ifc/open', {
      body: { bytesBase64: '!!!!' },
    })
    assert.equal(badBase64.status, 400)
    assert.equal(badBase64.body['error'].code, 'ifc-open-base64-invalid')

    const notIfcBase64 = await json(service, 'POST', '/api/ifc/open', {
      body: { bytesBase64: Buffer.from('hello').toString('base64') },
    })
    assert.equal(notIfcBase64.status, 400)
    assert.equal(notIfcBase64.body['error'].code, 'not-step-ifc')
  } finally {
    rmSync(dir, { recursive: true, force: true })
    service.close()
  }
})

test('方法 / 参数 / 未知路由：405 / 400 / 404，且不改会话', async () => {
  const service = createService()
  try {
    assert.equal((await request(service, 'GET', '/api/ifc/open')).status, 405)
    assert.equal((await request(service, 'POST', '/api/ifc/summary')).status, 405)
    assert.equal((await request(service, 'POST', '/api/ifc/geometry')).status, 405)
    const unknown = await json(service, 'GET', '/api/ifc/nope')
    assert.equal(unknown.status, 404)
    assert.equal(unknown.body['error'].code, 'ifc-route-not-found')

    await openFixture(service)
    assert.equal((await json(service, 'GET', '/api/ifc/elements', { search: 'offset=-1' })).status, 400)
    assert.equal((await json(service, 'GET', '/api/ifc/elements', { search: 'limit=0' })).status, 400)
    assert.equal((await json(service, 'GET', '/api/ifc/elements', { search: 'limit=100000' })).status, 400)
    assert.equal((await json(service, 'GET', '/api/ifc/elements', { search: 'offset=abc' })).status, 400)
    assert.equal((await json(service, 'GET', '/api/ifc/geometry', { search: 'limit=9999' })).status, 400)

    assert.equal((await json(service, 'GET', '/api/ifc/element/999')).status, 404)
    assert.equal(
      (await json(service, 'GET', '/api/ifc/element/999')).body['error'].code,
      'ifc-element-not-found',
    )
    // 未知构件查属性也走 404（不是空属性集）。
    assert.equal((await json(service, 'GET', '/api/ifc/properties/999')).status, 404)
    // 会话仍然可用。
    const still = await json(service, 'GET', '/api/ifc/summary')
    assert.equal(still.body['summary'].elementCount, 1)
  } finally {
    service.close()
  }
})
