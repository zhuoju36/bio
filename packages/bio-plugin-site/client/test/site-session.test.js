/**
 * `site-session.js` 的 HTTP 契约测试（ADR-0065 M0）。
 *
 * 用注入的假 `fetch` 钉住三件事：
 *
 *  1. **URL / body 形状**与 `bio-geo` 的真实端点一致（`GET /api/geo/state`、
 *     `POST /api/geo/update`、`POST /api/geo/document`）；
 *  2. **不丢别的 userStrings**：文档级接口是整体替换语义，写场地键不能把
 *     别的插件/用户的键清空；
 *  3. **失败不抛**：HTTP 500 / 网络错误返回 `{ok:false,message,status?}`，
 *     且失败不通知订阅方。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { SITE_STRING_KEYS, markRole, parseSiteContext, serializeSiteContext } from '@building-in-one/bio-site-context'
import { createSiteSession } from '../site-session.js'

/** 最小响应替身：只实现 session 用到的 ok/status/json。 */
function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  }
}

/** 记录每次请求的假 fetch；`respond` 按 (url, init, index) 返回响应。 */
function createHttp(respond) {
  const calls = []
  const fetch = async (url, init = {}) => {
    const call = {
      url,
      method: init.method ?? 'GET',
      headers: init.headers,
      body: init.body === undefined ? undefined : JSON.parse(init.body),
    }
    calls.push(call)
    return await respond(call, calls.length - 1)
  }
  return { fetch, calls }
}

/** 一个最小 `ArchDocument` 外壳。 */
function documentOf({ userStrings, objects = [] } = {}) {
  return {
    format: 'bio-arch',
    version: 6,
    units: 'm',
    tolerance: 1e-6,
    layers: [],
    currentLayerId: 'ly-1',
    counters: { point: 0, curve: 0, surface: 0, layer: 1, block: 0 },
    ...(userStrings === undefined ? {} : { userStrings }),
    objects,
  }
}

const CONTEXT = {
  version: 1,
  location: { cityName: '上海市', lat: 31.2, lng: 121.5, trueNorthDeg: 10 },
}

const RED_LINE = {
  kind: 'polyline',
  id: 'cv-1',
  layerId: 'ly-1',
  vertices: [[0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 10, 0]],
  closed: true,
  userStrings: { note: '红线对象' },
}

test('readContext：GET /api/geo/state → siteContextFromDocument，快照进 get()', async () => {
  const http = createHttp(() =>
    jsonResponse({
      ok: true,
      document: documentOf({
        userStrings: { [SITE_STRING_KEYS.context]: serializeSiteContext(CONTEXT), other: 'keep' },
      }),
    }),
  )
  const session = createSiteSession({ fetch: http.fetch })
  assert.equal(session.get(), null)

  const result = await session.readContext()
  assert.equal(result.ok, true)
  assert.deepEqual(result.context, CONTEXT)
  assert.deepEqual(session.get(), CONTEXT)
  assert.equal(http.calls.length, 1)
  assert.equal(http.calls[0].url, '/api/geo/state')
  assert.equal(http.calls[0].method, 'GET')
  assert.equal(http.calls[0].body, undefined)
})

test('readContext：HTTP 500 / 缺 document / 没有场地上下文都返回 ok:false（带状态码/可读原因）', async () => {
  const failing = createSiteSession({
    fetch: createHttp(() => jsonResponse({ ok: false }, 500)).fetch,
  })
  const failed = await failing.readContext()
  assert.equal(failed.ok, false)
  assert.equal(failed.status, 500)
  assert.match(failed.message, /HTTP 500/)

  const missingDocument = createSiteSession({
    fetch: createHttp(() => jsonResponse({ ok: true })).fetch,
  })
  const missing = await missingDocument.readContext()
  assert.equal(missing.ok, false)
  assert.match(missing.message, /缺少 document/)

  const noContext = createSiteSession({
    fetch: createHttp(() => jsonResponse({ ok: true, document: documentOf({ userStrings: { note: 'x' } }) })).fetch,
  })
  const none = await noContext.readContext()
  assert.equal(none.ok, false)
  assert.match(none.message, /bio\.site\.context\.v1/)
})

test('writeContext：先 GET 保留其它 userStrings，再一次 POST /api/geo/document；写后通知订阅方', async () => {
  const http = createHttp((call) => {
    if (call.method === 'GET' && call.url === '/api/geo/state') {
      return jsonResponse({
        ok: true,
        document: documentOf({ userStrings: { '项目编号': 'P-2026-001', other: 'keep' } }),
      })
    }
    return jsonResponse({ ok: true, document: documentOf() })
  })
  const session = createSiteSession({ fetch: http.fetch })
  const seen = []
  session.subscribe((context) => seen.push(context))

  const result = await session.writeContext(CONTEXT)
  assert.equal(result.ok, true)
  assert.deepEqual(result.context, CONTEXT)
  assert.deepEqual(seen, [CONTEXT], '写成功后通知一次')
  assert.deepEqual(session.get(), CONTEXT)

  assert.equal(http.calls.length, 2)
  assert.equal(http.calls[0].url, '/api/geo/state')
  assert.equal(http.calls[0].method, 'GET')
  const write = http.calls[1]
  assert.equal(write.url, '/api/geo/document')
  assert.equal(write.method, 'POST')
  assert.deepEqual(Object.keys(write.body), ['userStrings'])
  assert.equal(write.body.userStrings['项目编号'], 'P-2026-001', '不能清空别的文档 userStrings')
  assert.equal(write.body.userStrings.other, 'keep')
  const parsed = parseSiteContext(write.body.userStrings[SITE_STRING_KEYS.context])
  assert.equal(parsed.ok, true)
  assert.deepEqual(parsed.value, CONTEXT)
})

test('writeContext：非法结构在发请求前失败；HTTP 500 返回 ok:false 且不通知订阅方', async () => {
  const http = createHttp(() => jsonResponse({ ok: true, document: documentOf() }))
  const session = createSiteSession({ fetch: http.fetch })
  const seen = []
  session.subscribe((context) => seen.push(context))

  const invalid = await session.writeContext({ version: 1, location: { lat: 999 } })
  assert.equal(invalid.ok, false)
  assert.match(invalid.message, /lat/)
  assert.equal(http.calls.length, 0, '非法输入不应发请求')

  const failing = createHttp((call) =>
    call.method === 'GET'
      ? jsonResponse({ ok: true, document: documentOf() })
      : jsonResponse({ ok: false, error: { message: '服务端坏了' } }, 500),
  )
  const failingSession = createSiteSession({ fetch: failing.fetch })
  const failingSeen = []
  failingSession.subscribe((context) => failingSeen.push(context))
  const failed = await failingSession.writeContext(CONTEXT)
  assert.equal(failed.ok, false)
  assert.equal(failed.status, 500)
  assert.match(failed.message, /HTTP 500/)
  assert.deepEqual(failingSeen, [], '写失败不能假装成功并推送')
})

test('bindBoundary：GET 校验闭合 → 对象写 role → 文档写 siteBoundary；两次写都保留其它键', async () => {
  const http = createHttp((call) => {
    if (call.method === 'GET') {
      return jsonResponse({
        ok: true,
        document: documentOf({
          userStrings: {
            [SITE_STRING_KEYS.context]: serializeSiteContext(CONTEXT),
            '项目编号': 'P-2026-001',
          },
          objects: [RED_LINE],
        }),
      })
    }
    return jsonResponse({ ok: true })
  })
  const session = createSiteSession({ fetch: http.fetch })
  const seen = []
  session.subscribe((context) => seen.push(context))

  const result = await session.bindBoundary('cv-1')
  assert.equal(result.ok, true)
  assert.equal(http.calls.length, 3)
  assert.deepEqual(
    http.calls.map((call) => `${call.method} ${call.url}`),
    ['GET /api/geo/state', 'POST /api/geo/update', 'POST /api/geo/document'],
  )

  const update = http.calls[1]
  assert.deepEqual(update.body, {
    id: 'cv-1',
    patch: { userStrings: { note: '红线对象', [SITE_STRING_KEYS.role]: 'site-boundary' } },
  })

  const documentWrite = http.calls[2]
  assert.equal(documentWrite.body.userStrings['项目编号'], 'P-2026-001', '文档其它键必须保留')
  const parsed = parseSiteContext(documentWrite.body.userStrings[SITE_STRING_KEYS.context])
  assert.equal(parsed.ok, true)
  assert.deepEqual(parsed.value.siteBoundary, {
    objectId: 'cv-1',
    netArea: 100,
    polygon2d: [[0, 0], [10, 0], [10, 10], [0, 10]],
  })
  assert.deepEqual(seen, [parsed.value], '绑定成功后推送新快照')
  assert.deepEqual(session.get(), parsed.value)
})

test('bindBoundary：未闭合/缺上下文时在第一次写之前失败', async () => {
  const open = createSiteSession({
    fetch: createHttp(() =>
      jsonResponse({
        ok: true,
        document: documentOf({
          userStrings: { [SITE_STRING_KEYS.context]: serializeSiteContext(CONTEXT) },
          objects: [{ ...RED_LINE, closed: false }],
        }),
      }),
    ).fetch,
  })
  const openResult = await open.bindBoundary('cv-1')
  assert.equal(openResult.ok, false)
  assert.match(openResult.message, /未闭合/)

  const noContextCalls = []
  const noContext = createSiteSession({
    fetch: async (url, init = {}) => {
      noContextCalls.push(`${init.method ?? 'GET'} ${url}`)
      return jsonResponse({ ok: true, document: documentOf({ objects: [RED_LINE] }) })
    },
  })
  const noContextResult = await noContext.bindBoundary('cv-1')
  assert.equal(noContextResult.ok, false)
  assert.match(noContextResult.message, /场地上下文/)
  assert.deepEqual(noContextCalls, ['GET /api/geo/state'], '没有上下文时不应写对象角色')
})

test('bindBoundary：对象已经带角色时重复绑定是幂等的（角色键仍只有一个）', async () => {
  const marked = {
    ...RED_LINE,
    userStrings: markRole({ note: '红线对象' }, 'site-boundary'),
  }
  const http = createHttp(() =>
    jsonResponse({
      ok: true,
      document: documentOf({
        userStrings: { [SITE_STRING_KEYS.context]: serializeSiteContext(CONTEXT) },
        objects: [marked],
      }),
    }),
  )
  const session = createSiteSession({ fetch: http.fetch })
  const result = await session.bindBoundary('cv-1')
  assert.equal(result.ok, true)
  const update = http.calls[1]
  assert.deepEqual(update.body.patch.userStrings, {
    note: '红线对象',
    [SITE_STRING_KEYS.role]: 'site-boundary',
  })
})

test('subscribe：退订后不再回调；dispose 清空监听与快照', async () => {
  const http = createHttp(() =>
    jsonResponse({ ok: true, document: documentOf({ userStrings: {} }) }),
  )
  const session = createSiteSession({ fetch: http.fetch })
  const seen = []
  const off = session.subscribe((context) => seen.push(context))
  await session.writeContext(CONTEXT)
  assert.deepEqual(seen, [CONTEXT])

  off()
  await session.writeContext({ ...CONTEXT, location: { ...CONTEXT.location, lat: 30 } })
  assert.deepEqual(seen, [CONTEXT], '退订后不再收到')

  session.dispose()
  assert.equal(session.get(), null)
})

/* ───────────────────── M1：退界线生成（generateSetback） ───────────────────── */

/**
 * 带已绑定红线的文档（10 m × 10 m，mm）。
 *
 * `counters.curve` 置为 1（文档里已经有 `cv-1`）：真实 store 的新对象 id 是
 * `cv-{counters.curve+1}`，夹具若不跟着走会让新对象撞上红线 id。
 */
function documentWithBoundary() {
  const document = documentOf({
    userStrings: {
      [SITE_STRING_KEYS.context]: serializeSiteContext({
        ...CONTEXT,
        siteBoundary: { objectId: 'cv-1', netArea: 100, polygon2d: [[0, 0], [10, 0], [10, 10], [0, 10]] },
      }),
      '项目编号': 'P-2026-001',
    },
    objects: [RED_LINE],
  })
  document.counters = { ...document.counters, curve: 1 }
  return document
}

test('generateSetback：脚本一次事务（create + role）+ 文档 setbackRules，共 2 条 undo', async () => {
  const http = createHttp((call) => {
    if (call.method === 'GET') {
      return jsonResponse({ ok: true, document: documentWithBoundary() })
    }
    if (call.url === '/api/geo/script') return jsonResponse({ ok: true, ids: ['cv-2'] })
    return jsonResponse({ ok: true })
  })
  const session = createSiteSession({ fetch: http.fetch })
  const seen = []
  session.subscribe((context) => seen.push(context))

  const result = await session.generateSetback({ objectId: 'cv-1', rules: { default: 1 } })
  assert.equal(result.ok, true)
  assert.equal(result.undoCount, 2)
  assert.equal(result.objectId, 'cv-2', '新对象 id 由 counters 推算')
  assert.deepEqual(
    http.calls.map((call) => `${call.method} ${call.url}`),
    ['GET /api/geo/state', 'POST /api/geo/script', 'POST /api/geo/document'],
  )

  const script = http.calls[1].body
  assert.deepEqual(script.actions[0].op, 'create')
  assert.equal(script.actions[0].objects[0].kind, 'polyline')
  assert.equal(script.actions[0].objects[0].closed, true)
  // 10×10 退 1 → 8×8 = 64 mm²，且顶点带红线所在 Z。
  assert.deepEqual(script.actions[0].objects[0].vertices, [
    [1, 1, 0],
    [9, 1, 0],
    [9, 9, 0],
    [1, 9, 0],
  ])
  assert.deepEqual(script.actions[1].patches, [
    { id: 'cv-2', patch: { userStrings: { [SITE_STRING_KEYS.role]: 'setback' } } },
  ])

  const documentWrite = http.calls[2]
  assert.equal(documentWrite.body.userStrings['项目编号'], 'P-2026-001', '文档其它键必须保留')
  const parsed = parseSiteContext(documentWrite.body.userStrings[SITE_STRING_KEYS.context])
  assert.equal(parsed.ok, true)
  assert.deepEqual(parsed.value.constraints.setbackRules, { default: 1 })
  assert.deepEqual(seen, [parsed.value], '生成成功后推送新快照')
})

test('generateSetback：逐边退距落盘为 bySide[edge-N]，并保留其它约束', async () => {
  const http = createHttp((call) => {
    if (call.method === 'GET') {
      const document = documentWithBoundary()
      const context = JSON.parse(document.userStrings[SITE_STRING_KEYS.context])
      context.constraints = { maxHeight: 30 }
      document.userStrings[SITE_STRING_KEYS.context] = JSON.stringify(context)
      return jsonResponse({ ok: true, document })
    }
    if (call.url === '/api/geo/script') return jsonResponse({ ok: true, ids: ['cv-2'] })
    return jsonResponse({ ok: true })
  })
  const session = createSiteSession({ fetch: http.fetch })
  const result = await session.generateSetback({
    objectId: 'cv-1',
    rules: { default: 1, bySide: { east: 2 } },
  })
  assert.equal(result.ok, true)
  assert.deepEqual(result.rules, { default: 1, bySide: { 'edge-2': 2 } })
  const written = parseSiteContext(
    http.calls[2].body.userStrings[SITE_STRING_KEYS.context],
  )
  assert.deepEqual(written.value.constraints, {
    maxHeight: 30,
    setbackRules: { default: 1, bySide: { 'edge-2': 2 } },
  })
  assert.equal(result.warnings.length, 0)
  assert.ok(Math.abs(result.area - 8 * 7) <= 1e-9, '东侧多退 1 → 面积 64 - 8 = 56')
})

test('generateSetback：退距过大时只返回 reason，不创建对象', async () => {
  const http = createHttp(() =>
    jsonResponse({ ok: true, document: documentWithBoundary() }),
  )
  const session = createSiteSession({ fetch: http.fetch })
  const result = await session.generateSetback({ objectId: 'cv-1', rules: { default: 6 } })
  assert.equal(result.ok, false)
  assert.match(result.message, /退距生成失败/)
  assert.deepEqual(
    http.calls.map((call) => `${call.method} ${call.url}`),
    ['GET /api/geo/state'],
    '偏移失败时不得发任何写请求',
  )
})

test('generateSetback：脚本失败（id 落空）退回 create+update，undoCount 如实为 3', async () => {
  const http = createHttp((call) => {
    if (call.method === 'GET') {
      return jsonResponse({ ok: true, document: documentWithBoundary() })
    }
    if (call.url === '/api/geo/script') {
      return jsonResponse({ ok: false, error: { message: '未找到几何对象 cv-2' } }, 404)
    }
    if (call.url === '/api/geo/objects') return jsonResponse({ ok: true, id: 'cv-7' })
    return jsonResponse({ ok: true })
  })
  const session = createSiteSession({ fetch: http.fetch })
  const result = await session.generateSetback({ objectId: 'cv-1', rules: { default: 1 } })
  assert.equal(result.ok, true)
  assert.equal(result.objectId, 'cv-7')
  assert.equal(result.undoCount, 3)
  assert.deepEqual(
    http.calls.map((call) => `${call.method} ${call.url}`),
    [
      'GET /api/geo/state',
      'POST /api/geo/script',
      'POST /api/geo/objects',
      'POST /api/geo/update',
      'POST /api/geo/document',
    ],
  )
  assert.equal(http.calls[3].body.id, 'cv-7')
  assert.equal(
    http.calls[3].body.patch.userStrings[SITE_STRING_KEYS.role],
    'setback',
  )
})

test('generateSetback：未绑定红线 / 没有上下文 / 未闭合时在写之前失败', async () => {
  const noContext = createSiteSession({
    fetch: createHttp(() =>
      jsonResponse({ ok: true, document: documentOf({ objects: [RED_LINE] }) }),
    ).fetch,
  })
  const noContextResult = await noContext.generateSetback({ objectId: 'cv-1', rules: { default: 1 } })
  assert.equal(noContextResult.ok, false)
  assert.match(noContextResult.message, /场地上下文/)

  const missing = createSiteSession({
    fetch: createHttp(() =>
      jsonResponse({ ok: true, document: documentWithBoundary() }),
    ).fetch,
  })
  const missingResult = await missing.generateSetback({ objectId: '', rules: { default: 1 } })
  assert.equal(missingResult.ok, false)
  assert.match(missingResult.message, /objectId|红线/)

  const openLine = createSiteSession({
    fetch: createHttp(() =>
      jsonResponse({
        ok: true,
        document: { ...documentWithBoundary(), objects: [{ ...RED_LINE, closed: false }] },
      }),
    ).fetch,
  })
  const openResult = await openLine.generateSetback({ objectId: 'cv-1', rules: { default: 1 } })
  assert.equal(openResult.ok, false)
  assert.match(openResult.message, /未闭合/)
})

test('generateSetback：脚本与文档写都失败时不通知订阅方', async () => {
  const http = createHttp((call) => {
    if (call.method === 'GET') {
      return jsonResponse({ ok: true, document: documentWithBoundary() })
    }
    if (call.url === '/api/geo/script') return jsonResponse({ ok: false }, 500)
    if (call.url === '/api/geo/objects') return jsonResponse({ ok: true, id: 'cv-7' })
    return jsonResponse({ ok: false }, 500)
  })
  const session = createSiteSession({ fetch: http.fetch })
  const seen = []
  session.subscribe((context) => seen.push(context))
  const result = await session.generateSetback({ objectId: 'cv-1', rules: { default: 1 } })
  assert.equal(result.ok, false)
  assert.equal(result.status, 500)
  assert.deepEqual(seen, [], '写失败不能假装成功并推送')
})
