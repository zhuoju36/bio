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
  return new IfcViewerService({ log: () => {} })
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

    // 未知构件：404，不是空属性集。
    const missing = await json(service, 'GET', '/api/ifc/properties/不存在')
    assert.equal(missing.status, 404)
    assert.equal(missing.body['error'].code, 'ifc-element-not-found')
  } finally {
    service.close()
  }
})

test('GET /api/ifc/geometry：二进制容器可解码，分页单位是 chunk，首次标记 generated', async () => {
  const service = createService()
  try {
    await openFixture(service)

    const response = await binary(service, '/api/ifc/geometry', 'offset=0&limit=64')
    assert.equal(response.status, 200)
    assert.equal(response.headers['x-bio-ifc-offset'], '0')
    assert.equal(response.headers['x-bio-ifc-limit'], '64')
    assert.equal(response.headers['x-bio-ifc-generated'], 'true')
    assert.equal(response.headers['x-bio-ifc-geometry-format'], 'BIFC1')
    const total = Number(response.headers['x-bio-ifc-total'])
    assert.ok(total >= 1, 'fixture 的墙至少产生一个 chunk')

    const decoded = decodeContainer(response.binary)
    assert.equal(decoded.meta['offset'], 0)
    assert.equal(decoded.meta['total'], total)
    assert.equal(decoded.meta['generated'], true)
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

    // 第二次请求命中会话缓存：generated=false，且 offset 越界返回空 chunks。
    const second = await binary(service, '/api/ifc/geometry', 'offset=1&limit=1')
    assert.equal(second.headers['x-bio-ifc-generated'], 'false')
    const secondDecoded = decodeContainer(second.binary)
    assert.equal(secondDecoded.chunks.length, 0)
    assert.equal(secondDecoded.meta['offset'], 1)
    assert.equal(secondDecoded.meta['total'], total)
    assert.equal(typeof secondDecoded.meta['elapsedMs'], 'number')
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
