/**
 * `site.*` 客户端 AI 工具（ADR-0065 M2 §4）的语义测试。
 *
 * 用**假 session / 假视口**跑生产工具实现，钉住：
 *
 *  - 五条工具的名字/命名空间/impact/参数表，以及描述里必须写给模型的口径
 *    （Z 向上、mm、边界点不算超界、包络按红线挤出）；
 *  - `site.get_context` 返回 location / siteBoundary（净面积）/ constraints /
 *    遮挡体数量 / terrain；没有上下文时给可读错误而不是抛；
 *  - `site.set_location` 城市预设与自定义经纬度，越界**拒绝**且零写入；
 *  - `site.bind_boundary` 复用 `session.bindBoundary`，返回净面积；
 *  - `site.generate_setback` 复用 `session.generateSetback`，逐边规则透传，
 *    返回退界线 id / 面积 / undo 条数；
 *  - `site.check_envelope` 无视口/无快照返回 `{ok:false,error}` 不抛；有快照时
 *    返回超界 bodyId + reasons（height/horizontal），边界点不算超界。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createSiteClientTools, SITE_TOOL_NAMES } from '../tools.js'
import { createSiteSession } from '../site-session.js'
import { SITE_STRING_KEYS, serializeSiteContext } from '@building-in-one/bio-site-context'

/** 1 m² = 1e6 mm² 的正方形红线（10 m × 10 m）。 */
const SQUARE = [
  [0, 0],
  [10000, 0],
  [10000, 10000],
  [0, 10000],
]

const CONTEXT = {
  version: 1,
  location: { cityName: '上海市', lat: 31.23, lng: 121.47, trueNorthDeg: 10 },
  siteBoundary: { objectId: 'cv-1', netArea: 100_000_000, polygon2d: SQUARE },
  constraints: { maxHeight: 30000, setbackRules: { default: 1000 } },
  contextOccluders: ['body-a', 'body-b'],
  terrain: { kind: 'elevation', elevation: 12000 },
}

/** 假会话：记录调用了什么，返回可预测结果。 */
function createFakeSession({ context = CONTEXT } = {}) {
  const calls = { writeContext: [], bindBoundary: [], generateSetback: [] }
  let current = context
  return {
    calls,
    get: () => current,
    async readContext() {
      return current === null ? { ok: false, message: '没有场地上下文' } : { ok: true, context: current }
    },
    async writeContext(next) {
      calls.writeContext.push(next)
      current = next
      return { ok: true, context: current }
    },
    async bindBoundary(objectId) {
      calls.bindBoundary.push(objectId)
      if (objectId !== 'cv-1') return { ok: false, message: `找不到对象 ${objectId}` }
      current = {
        ...current,
        siteBoundary: { objectId, netArea: 100_000_000, polygon2d: SQUARE },
      }
      return { ok: true, context: current }
    },
    async generateSetback(options) {
      calls.generateSetback.push(options)
      if (options.rules?.default === 9999) return { ok: false, message: '退距生成失败：超过内切尺寸' }
      const next = {
        ...current,
        constraints: { ...current.constraints, setbackRules: options.rules },
      }
      current = next
      return {
        ok: true,
        context: next,
        objectId: 'cv-9',
        polygon: [
          [1000, 1000],
          [9000, 1000],
          [9000, 9000],
          [1000, 9000],
        ],
        area: 64_000_000,
        warnings: [{ kind: 'miter-truncated', message: '尖角截断' }],
        undoCount: 2,
        rules: options.rules,
      }
    },
  }
}

function createState() {
  let current = { context: null, cityId: 'beijing' }
  return {
    get: () => current,
    set(patch) {
      current = { ...current, ...patch }
      return true
    },
  }
}

function createTools({ context, viewport } = {}) {
  const session = createFakeSession({ context })
  const state = createState()
  const tools = createSiteClientTools({ session, state, viewport: viewport ?? null })
  const byName = new Map(tools.map((tool) => [tool.name, tool]))
  return { session, state, tools, byName }
}

async function call(byName, name, args) {
  const tool = byName.get(name)
  assert.ok(tool !== undefined, `没有注册工具 ${name}`)
  return tool.handler(args ?? {})
}

function meshOf(bodyId, points, triangles = [0, 1, 2]) {
  const flat = []
  for (const point of points) flat.push(point[0], point[1], point[2])
  return {
    bodyId,
    positions: new Float32Array(flat),
    indices: new Uint32Array(triangles),
  }
}

test('五条工具：名字/命名空间/impact/参数表 + 描述写清口径', () => {
  const { tools } = createTools()
  assert.deepEqual(
    tools.map((tool) => tool.name),
    [
      'site.get_context',
      'site.set_location',
      'site.bind_boundary',
      'site.generate_setback',
      'site.check_envelope',
    ],
  )
  assert.deepEqual(SITE_TOOL_NAMES.getContext, 'site.get_context')
  for (const tool of tools) {
    assert.equal(tool.namespace, 'site')
    assert.equal(typeof tool.title, 'string')
    assert.ok(tool.description.length > 40)
    assert.ok(tool.parameters !== null && typeof tool.parameters === 'object')
  }
  const impacts = Object.fromEntries(tools.map((tool) => [tool.name, tool.impact]))
  assert.deepEqual(impacts, {
    'site.get_context': 'read',
    'site.set_location': 'reversible',
    'site.bind_boundary': 'reversible',
    'site.generate_setback': 'reversible',
    'site.check_envelope': 'read',
  })

  const byName = new Map(tools.map((tool) => [tool.name, tool]))
  for (const name of ['site.get_context', 'site.set_location', 'site.bind_boundary', 'site.generate_setback']) {
    assert.match(byName.get(name).description, /Z 向上/)
    assert.match(byName.get(name).description, /mm/)
  }
  const check = byName.get('site.check_envelope')
  assert.match(check.description, /边界点不算超界/)
  assert.match(check.description, /红线/)
  assert.match(check.description, /挤出/)
  assert.match(byName.get('site.get_context').description, /Z 向上/)
  assert.match(byName.get('site.bind_boundary').description, /两条 undo/)
  assert.match(byName.get('site.set_location').description, /拒绝/)
  assert.match(byName.get('site.generate_setback').description, /undo/)
})

test('get_context：返回位置/红线净面积/控制/遮挡体数量/地形；没有上下文给可读错误', async () => {
  const { byName } = createTools()
  const result = await call(byName, 'site.get_context')
  assert.equal(result.ok, true)
  assert.equal(result.value.location.cityName, '上海市')
  assert.equal(result.value.location.trueNorthDeg, 10)
  assert.equal(result.value.siteBoundary.objectId, 'cv-1')
  assert.equal(result.value.siteBoundary.netArea, 100_000_000)
  assert.equal(result.value.siteBoundary.netAreaM2, 100)
  assert.equal(result.value.siteBoundary.polygonPointCount, 4)
  assert.equal(result.value.constraints.maxHeight, 30000)
  assert.equal(result.value.constraints.maxHeightM, 30)
  assert.equal(result.value.contextOccluders.count, 2)
  assert.deepEqual(result.value.contextOccluders.ids, ['body-a', 'body-b'])
  assert.match(result.value.contextOccluders.note, /全部场景网格/)
  assert.equal(result.value.terrain.kind, 'elevation')
  assert.equal(result.value.terrain.elevation, 12000)
  assert.match(result.value.terrain.text, /12000\.0 mm/)

  const empty = createTools({ context: null })
  const missing = await call(empty.byName, 'site.get_context')
  assert.equal(missing.ok, false)
  assert.match(missing.error, /还没有场地上下文/)
})

test('set_location：城市预设与自定义经纬度；越界拒绝且零写入', async () => {
  const { byName, session, state } = createTools()
  const shanghai = await call(byName, 'site.set_location', { city: '上海' })
  assert.equal(shanghai.ok, true)
  assert.equal(shanghai.value.location.cityName, '上海')
  const written = session.calls.writeContext.at(-1)
  assert.equal(written.location.lat, 31.23)
  assert.equal(written.location.trueNorthDeg, 10, '只改位置不该冲掉真北')
  assert.equal(written.terrain.kind, 'elevation', '改位置不该丢地形')
  assert.equal(state.get().context.location.cityName, '上海', '工具写成功要同步面板状态')

  const custom = await call(byName, 'site.set_location', {
    latitude: -33.86,
    longitude: 151.2,
    trueNorthDeg: 20,
    altitude: 30,
  })
  assert.equal(custom.ok, true)
  const customWritten = session.calls.writeContext.at(-1)
  assert.equal(customWritten.location.lat, -33.86)
  assert.equal(customWritten.location.trueNorthDeg, 20)
  assert.equal(customWritten.location.altitude, 30)
  assert.equal(customWritten.location.cityName, undefined, '自定义经纬度不带旧城市名')

  const before = session.calls.writeContext.length
  const badLatitude = await call(byName, 'site.set_location', { latitude: 91, longitude: 0 })
  assert.equal(badLatitude.ok, false)
  assert.match(badLatitude.error, /纬度必须落在 −90…90/)
  const badLongitude = await call(byName, 'site.set_location', { latitude: 0, longitude: -181 })
  assert.equal(badLongitude.ok, false)
  assert.match(badLongitude.error, /经度必须落在 −180…180/)
  const badNorth = await call(byName, 'site.set_location', {
    latitude: 0,
    longitude: 0,
    trueNorthDeg: 400,
  })
  assert.equal(badNorth.ok, false)
  assert.match(badNorth.error, /真北偏角/)
  const unknown = await call(byName, 'site.set_location', { city: '不存在的城市' })
  assert.equal(unknown.ok, false)
  assert.match(unknown.error, /没有找到城市/)
  const missing = await call(byName, 'site.set_location', { latitude: 30 })
  assert.equal(missing.ok, false)
  assert.match(missing.error, /latitude 与 longitude/)
  assert.equal(session.calls.writeContext.length, before, '所有失败都必须零写入')
})

test('set_location：没有上下文时也能建立（用默认城市打底），真北缺省 0', async () => {
  const { byName, session } = createTools({ context: null })
  const result = await call(byName, 'site.set_location', {
    latitude: 39.9,
    longitude: 116.4,
  })
  assert.equal(result.ok, true)
  const written = session.calls.writeContext.at(-1)
  assert.equal(written.location.trueNorthDeg, 0)
  assert.equal(written.location.lat, 39.9)
})

test('bind_boundary：复用 session.bindBoundary，返回净面积；失败透传原因', async () => {
  const { byName, session } = createTools()
  const bound = await call(byName, 'site.bind_boundary', { objectId: 'cv-1' })
  assert.equal(bound.ok, true)
  assert.deepEqual(session.calls.bindBoundary, ['cv-1'])
  assert.equal(bound.value.objectId, 'cv-1')
  assert.equal(bound.value.netArea, 100_000_000)
  assert.equal(bound.value.netAreaM2, 100)
  assert.equal(bound.value.polygonPointCount, 4)
  assert.equal(bound.value.undoCount, 2)

  const missingParam = await call(byName, 'site.bind_boundary', {})
  assert.equal(missingParam.ok, false)
  assert.match(missingParam.error, /objectId/)

  const notFound = await call(byName, 'site.bind_boundary', { objectId: 'cv-404' })
  assert.equal(notFound.ok, false)
  assert.match(notFound.error, /找不到对象/)
})

test('generate_setback：规则透传（default/bySide/byEdge），返回 id/面积/undo；未绑红线失败', async () => {
  const { byName, session } = createTools()
  const result = await call(byName, 'site.generate_setback', {
    default: 1000,
    bySide: { east: 2000 },
    byEdge: { 2: 3000 },
  })
  assert.equal(result.ok, true)
  assert.deepEqual(session.calls.generateSetback.at(-1), {
    objectId: 'cv-1',
    rules: { default: 1000, bySide: { east: 2000 }, byEdge: { 2: 3000 } },
  })
  assert.equal(result.value.objectId, 'cv-9')
  assert.equal(result.value.area, 64_000_000)
  assert.equal(result.value.areaM2, 64)
  assert.equal(result.value.undoCount, 2)
  assert.equal(result.value.warningCount, 1)
  assert.equal(result.value.warnings[0].kind, 'miter-truncated')

  const noRules = await call(byName, 'site.generate_setback', {})
  assert.equal(noRules.ok, false)
  assert.match(noRules.error, /至少给一个退距规则/)

  const badDefault = await call(byName, 'site.generate_setback', { default: 0 })
  assert.equal(badDefault.ok, false)
  assert.match(badDefault.error, /大于 0/)

  const failed = await call(byName, 'site.generate_setback', { default: 9999 })
  assert.equal(failed.ok, false)
  assert.match(failed.error, /内切尺寸/)

  const unbound = createTools({ context: { ...CONTEXT, siteBoundary: undefined } })
  const unboundResult = await call(unbound.byName, 'site.generate_setback', { default: 1000 })
  assert.equal(unboundResult.ok, false)
  assert.match(unboundResult.error, /先绑定用地红线/)
})

test('check_envelope：无视口/无快照返回 ok:false 不抛；有快照返回超界与原因', async () => {
  const noViewport = createTools()
  const noViewportResult = await call(noViewport.byName, 'site.check_envelope', {})
  assert.equal(noViewportResult.ok, false)
  assert.match(noViewportResult.error, /api\.viewport/)

  const nullSnapshot = createTools({ viewport: { sceneMesh: () => null } })
  const nullResult = await call(nullSnapshot.byName, 'site.check_envelope', {})
  assert.equal(nullResult.ok, false)
  assert.match(nullResult.error, /网格快照/)

  const snapshot = {
    revision: 1,
    lengthUnit: 'mm',
    meshes: [
      // 贴红线角点 + 正好等于控高：不算超界。
      meshOf('flush', [
        [0, 0, 0],
        [10000, 10000, 30000],
        [0, 10000, 30000],
      ]),
      // 高度超界。
      meshOf('tall', [
        [1000, 1000, 0],
        [2000, 2000, 36000],
        [1000, 2000, 1000],
      ]),
      // 水平越界（红线外）。
      meshOf('outside', [
        [12000, 1000, 0],
        [13000, 1000, 0],
        [12000, 2000, 1000],
      ]),
    ],
  }
  const { byName } = createTools({ viewport: { sceneMesh: () => snapshot } })
  const result = await call(byName, 'site.check_envelope', {})
  assert.equal(result.ok, true)
  assert.equal(result.value.ok, false)
  assert.equal(result.value.maxHeight, 30000, '缺省用上下文控高')
  assert.equal(result.value.horizontalChecked, true)
  assert.deepEqual(
    result.value.violations.map((violation) => [violation.bodyId, violation.reasons]),
    [
      ['tall', ['height']],
      ['outside', ['horizontal']],
    ],
  )
  assert.equal(result.value.violations[0].heightExcess, 6000)
  assert.equal(result.value.violations[1].outsideCount, 3)

  // 显式 maxHeight 覆盖上下文。
  const strict = await call(byName, 'site.check_envelope', { maxHeight: 20000 })
  assert.equal(strict.ok, true)
  assert.equal(strict.value.maxHeight, 20000)
  // 20000 < flush 的 30000：同一个体块现在真的高度超界。
  assert.deepEqual(
    strict.value.violations.find((violation) => violation.bodyId === 'flush')?.reasons,
    ['height'],
  )

  const noMaxHeight = createTools({ context: { ...CONTEXT, constraints: {} } })
  const noMax = await call(noMaxHeight.byName, 'site.check_envelope', {})
  assert.equal(noMax.ok, false)
  assert.match(noMax.error, /规划控高/)
})


/* ── 复用 M1 的写路径：工具 → 真实 site-session → 假 fetch ───────── */

/** 假后端：GET 返回带红线与场地的文档；script/document 记调用并返回成功。 */
function createFetchBackend() {
  const calls = []
  const document = {
    format: 'bio-arch',
    version: 6,
    units: 'mm',
    tolerance: 1e-6,
    layers: [{ id: 'ly-1', name: '默认', visible: true, locked: false }],
    currentLayerId: 'ly-1',
    counters: {
      point: 0,
      curve: 1,
      surface: 0,
      mesh: 0,
      annotation: 0,
      block: 0,
      layer: 1,
    },
    objects: [
      {
        kind: 'polyline',
        id: 'cv-1',
        layerId: 'ly-1',
        vertices: [
          [0, 0, 0],
          [10000, 0, 0],
          [10000, 10000, 0],
          [0, 10000, 0],
        ],
        closed: true,
        userStrings: { [SITE_STRING_KEYS.role]: 'site-boundary' },
      },
    ],
    userStrings: { [SITE_STRING_KEYS.context]: serializeSiteContext(CONTEXT) },
  }
  const json = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body })
  const fetch = async (url, init = {}) => {
    const method = init.method ?? 'GET'
    const body = init.body === undefined ? undefined : JSON.parse(init.body)
    calls.push({ url, method, body })
    if (method === 'GET' && url === '/api/geo/state') return json({ ok: true, document })
    if (method === 'POST' && url === '/api/geo/script') return json({ ok: true, ids: ['cv-2'], document })
    if (method === 'POST' && url === '/api/geo/document') return json({ ok: true, document })
    if (method === 'POST' && url === '/api/geo/update') return json({ ok: true })
    return json({ ok: false }, 404)
  }
  return { fetch, calls }
}

test('generate_setback：工具真的复用 M1 写路径（假 fetch 上是一条脚本 + 一条文档）', async () => {
  const backend = createFetchBackend()
  const session = createSiteSession({ fetch: backend.fetch })
  const tools = createSiteClientTools({ session, state: createState(), viewport: null })
  const byName = new Map(tools.map((tool) => [tool.name, tool]))
  const result = await call(byName, 'site.generate_setback', { default: 1000 })
  assert.equal(result.ok, true)
  assert.equal(result.value.objectId, 'cv-2')
  assert.equal(result.value.undoCount, 2)
  // 10 m × 10 m 内缩 1 m → 8 m × 8 m = 64 m²。
  assert.equal(result.value.area, 64_000_000)
  assert.equal(result.value.areaM2, 64)

  const posts = backend.calls.filter((entry) => entry.method === 'POST')
  assert.deepEqual(
    posts.map((entry) => entry.url),
    ['/api/geo/script', '/api/geo/document'],
    '与 M1 面板同一条写路径（脚本事务 + 文档规则）',
  )
  assert.deepEqual(
    posts[0].body.actions.map((action) => action.op),
    ['create', 'update'],
  )
  assert.equal(posts[0].body.actions[0].objects[0].kind, 'polyline')
  const written = JSON.parse(posts[1].body.userStrings[SITE_STRING_KEYS.context])
  assert.equal(written.constraints.setbackRules.default, 1000)
})
