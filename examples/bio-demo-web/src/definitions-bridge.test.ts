/**
 * 定义命令客户端（`attachDefinitionCommands`）的传输边界测试。
 *
 * 它把浏览器与 `/api/struct/definitions*` 接起来，所以这里锁三件事：
 *
 *  1. 请求打到**正确的 URL 与方法**，请求体是 JSON（`action` / `material` / `section`）；
 *  2. 服务端 400 的 `{ error: { code, message, field } }` **原样**透出——
 *     对话框要拿这句中文去提醒用户（"材料 C30 被 4 根构件引用，不能删除"），
 *     任何改写都会让它变成泛泛的"保存失败"；
 *  3. 网络错误 / 非 JSON 响应也折成 `{ ok:false }`，**不抛异常**，且不污染
 *     数据源原有的 `stale` / `analysisBlocked` getter（展开对象会把它们固化）。
 *
 * 不启动 HTTP：`fetch` 是注入的。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  attachDefinitionCommands,
  createStructWorkbenchSource,
  createHttpStructWorkbenchSource,
} from '../public/struct-workbench-bridge.js'

/* ─────────────────────────── 夹具 ─────────────────────────── */

interface FakeResponse {
  readonly ok: boolean
  readonly status: number
  json(): Promise<unknown>
}

interface RecordedRequest {
  readonly url: string
  readonly init: RequestInit | undefined
}

/** 记录请求并返回预设响应的 fetch 替身。 */
function createFetch(handler: (url: string, init: RequestInit | undefined) => FakeResponse | Promise<FakeResponse>) {
  const requests: RecordedRequest[] = []
  const fetchImpl = async (url: string, init?: RequestInit): Promise<FakeResponse> => {
    requests.push({ url, init })
    return handler(url, init)
  }
  // 替身只实现本模块用到的形状；断言成 fetch 类型是为了传给被注入的接口。
  return { fetchImpl: fetchImpl as unknown as typeof fetch, requests }
}

/** 取记录下来的第 index 个请求（`noUncheckedIndexedAccess` 下显式断言存在）。 */
function requestAt(requests: readonly RecordedRequest[], index: number): RecordedRequest {
  const request = requests[index]
  assert.ok(request, `期望第 ${index + 1} 个请求存在，实际只有 ${requests.length} 个`)
  return request
}

function jsonResponse(status: number, payload: unknown): FakeResponse {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
  }
}

/** 一个最小的数据源（只为挂命令；不读快照）。 */
function createBaseSource() {
  return createStructWorkbenchSource({
    load: async () => ({ document: null }),
  })
}

/* ─────────────────────────── 用例 ─────────────────────────── */

test('定义命令：GET definitions / libraries 打到正确端点，返回载荷', async () => {
  const definitionsPayload = {
    materials: [{ id: 5, name: 'C30', kind: 'concrete', E: 3e10 }],
    frameSections: [],
    surfaceSections: [],
    usage: { materials: { 5: 4 }, frameSections: {} },
  }
  const { fetchImpl, requests } = createFetch((url) => {
    if (url.endsWith('/api/struct/definitions')) return jsonResponse(200, definitionsPayload)
    return jsonResponse(200, { libraries: [{ kind: 'material', id: 'gb-cn', label: 'GB', version: '1', entries: [] }] })
  })
  const source = attachDefinitionCommands(createBaseSource(), { fetch: fetchImpl })

  const definitions = await source.definitions()
  assert.equal(definitions.ok, true)
  assert.deepEqual(definitions.definitions, definitionsPayload)

  const libraries = await source.libraries()
  assert.equal(libraries.ok, true)
  assert.equal(libraries.libraries.length, 1)
  assert.equal(libraries.libraries[0].kind, 'material')

  assert.equal(requests.length, 2)
  assert.match(requestAt(requests, 0).url, /\/api\/struct\/definitions$/)
  assert.match(requestAt(requests, 1).url, /\/api\/struct\/libraries$/)
})

test('定义命令：saveMaterial / saveSection POST JSON，成功返回 {kind, action, id}', async () => {
  const { fetchImpl, requests } = createFetch((url) => {
    if (url.endsWith('/material')) return jsonResponse(200, { kind: 'material', action: 'create', id: 42 })
    return jsonResponse(200, { kind: 'section', action: 'update', id: 7 })
  })
  const source = attachDefinitionCommands(createBaseSource(), { fetch: fetchImpl })

  const material = await source.saveMaterial({
    action: 'create',
    material: { name: 'C40', kind: 'concrete', E: 3.25e10 },
  })
  assert.deepEqual(material, { ok: true, kind: 'material', action: 'create', id: 42 })
  assert.equal(requestAt(requests, 0).init?.method, 'POST')
  assert.deepEqual(JSON.parse(String(requestAt(requests, 0).init?.body)), {
    action: 'create',
    material: { name: 'C40', kind: 'concrete', E: 3.25e10 },
  })

  const section = await source.saveSection({
    action: 'update',
    id: 7,
    section: { name: '400×400', shape: 'rect', params: { b: 0.4, h: 0.4 } },
  })
  assert.deepEqual(section, { ok: true, kind: 'section', action: 'update', id: 7 })
  assert.match(requestAt(requests, 1).url, /\/api\/struct\/definitions\/frame-section$/)

  // 面截面走另一个资源：category 决定端点，而不是请求体里的 kind。
  await source.saveSection(
    { action: 'create', section: { name: '面 150', params: { thickness: 0.15 } } },
    'surface',
  )
  assert.match(requestAt(requests, 2).url, /\/api\/struct\/definitions\/surface-section$/)

  // 体块截面是 v8 第三族的独立资源（只有 name + materialId）。
  const solid = await source.saveSolidSection({
    action: 'create',
    section: { name: '体块 C30', materialId: 'mat-1' },
  })
  assert.deepEqual(solid, { ok: true, kind: 'section', action: 'update', id: 7 })
  assert.match(requestAt(requests, 3).url, /\/api\/struct\/definitions\/solid-section$/)
  assert.deepEqual(JSON.parse(String(requestAt(requests, 3).init?.body)), {
    action: 'create',
    section: { name: '体块 C30', materialId: 'mat-1' },
  })
})

test('定义命令：400 的 error 原样透出（code/message/field 都不改写）', async () => {
  const serverError = {
    code: 'definition-in-use',
    message: '材料 C30 被 4 根构件引用，不能删除。请先把这些构件的材料改到别的定义，再删除。',
    field: 'id',
  }
  const { fetchImpl } = createFetch(() => jsonResponse(400, { error: serverError }))
  const source = attachDefinitionCommands(createBaseSource(), { fetch: fetchImpl })

  const result = await source.saveMaterial({ action: 'delete', id: 5 })
  assert.deepEqual(result, { ok: false, error: serverError })
})

test('定义命令：非 JSON 的 400 给带状态码的兜底原因；网络错误折成 network-error', async () => {
  const broken = attachDefinitionCommands(createBaseSource(), {
    fetch: createFetch(() => ({
      ok: false,
      status: 500,
      json: async () => {
        throw new Error('not json')
      },
    })).fetchImpl,
  })
  const failed = await broken.saveSection({ action: 'create' })
  assert.equal(failed.ok, false)
  assert.equal(failed.error.code, 'http-error')
  assert.match(failed.error.message, /HTTP 500/)

  const offline = attachDefinitionCommands(createBaseSource(), {
    fetch: createFetch(() => {
      throw new Error('ECONNREFUSED')
    }).fetchImpl,
  })
  const network = await offline.definitions()
  assert.equal(network.ok, false)
  assert.equal(network.error.code, 'network-error')
  assert.match(network.error.message, /ECONNREFUSED/)
})

test('定义命令：没有 fetch 的环境显式报错，而不是 TypeError', async () => {
  // 把全局 fetch 暂时藏掉（Node 18+ 自带 fetch，`fetch: undefined` 会回退到它）。
  // 这是唯一能走到"环境没有 fetch"分支的办法；恢复放在 finally，失败也不会污染后续用例。
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'fetch')
  Object.defineProperty(globalThis, 'fetch', { value: undefined, configurable: true })
  try {
    const source = attachDefinitionCommands(createBaseSource(), {})
    const result = await source.definitions()
    assert.equal(result.ok, false)
    assert.equal(result.error.code, 'fetch-unavailable')
    assert.match(result.error.message, /没有 fetch/)
  } finally {
    if (descriptor === undefined) {
      delete (globalThis as { fetch?: unknown }).fetch
    } else {
      Object.defineProperty(globalThis, 'fetch', descriptor)
    }
  }
})

test('定义命令：importDefinition 调导入端点并返回新 id', async () => {
  const { fetchImpl, requests } = createFetch(() => jsonResponse(200, { kind: 'section', id: 77 }))
  const source = attachDefinitionCommands(createBaseSource(), { fetch: fetchImpl })

  const result = await source.importDefinition({ kind: 'section', libraryId: 'gb-cn', entryId: 'HW300' })
  assert.deepEqual(result, { ok: true, kind: 'section', id: 77 })
  assert.match(requestAt(requests, 0).url, /\/api\/struct\/definitions\/import$/)
  assert.deepEqual(JSON.parse(String(requestAt(requests, 0).init?.body)), {
    kind: 'section',
    libraryId: 'gb-cn',
    entryId: 'HW300',
  })
})

test('定义命令：挂方法不会把 stale / analysisBlocked 的 getter 固化成常量', () => {
  let stale = true
  let blocked = true
  const base = {
    document: () => ({ name: 'demo' }),
    get stale() {
      return stale
    },
    get analysisBlocked() {
      return blocked
    },
  }
  const attached = attachDefinitionCommands(base, { fetch: createFetch(() => jsonResponse(200, {})) .fetchImpl })
  assert.equal(attached.stale, true)
  assert.equal(attached.analysisBlocked, true)

  stale = false
  blocked = false
  assert.equal(attached.stale, false, 'getter 必须仍然现算，而不是首帧快照')
  assert.equal(attached.analysisBlocked, false)
  assert.equal(typeof attached.definitions, 'function')
})

test('HTTP 数据源：同时提供只读快照与定义写命令（同一个 api.structWorkbench）', async () => {
  const { fetchImpl } = createFetch((url) => {
    if (url.endsWith('/api/struct/state')) {
      return jsonResponse(200, { document: { name: 'demo' }, analysisBlocked: false, stale: false })
    }
    return jsonResponse(200, { materials: [], frameSections: [],
    surfaceSections: [], usage: { materials: {}, frameSections: {} } })
  })
  const source = createHttpStructWorkbenchSource({ fetch: fetchImpl })

  assert.equal(typeof source.document, 'function')
  assert.equal(typeof source.definitions, 'function')
  assert.equal(typeof source.saveMaterial, 'function')
  assert.equal(typeof source.saveSection, 'function')
  assert.equal(typeof source.saveSolidSection, 'function', '体块截面能力门靠这个方法探测')
  assert.equal(typeof source.saveLinkProperty, 'function', 'Link 属性库能力门靠这个方法探测')
  assert.equal(typeof source.importDefinition, 'function')
  // getter 仍由底层数据源提供（不是被展开固化的值）。
  assert.equal(source.stale, true)

  const result = await source.definitions()
  assert.equal(result.ok, true)
  assert.deepEqual(result.definitions, { materials: [], frameSections: [],
  surfaceSections: [], usage: { materials: {}, frameSections: {} } })
})

test('定义命令：saveMassSource 打到 /api/struct/definitions/mass-source 并保留服务端中文原因', async () => {
  let calls = 0
  const { fetchImpl, requests } = createFetch((url) => {
    calls += 1
    if (url.endsWith('/mass-source') && calls === 1) {
      return jsonResponse(200, { kind: 'mass-source', action: 'update', id: 12 })
    }
    return jsonResponse(400, {
      error: { code: 'mass-source-in-use', message: '质量源「设备」被 2 个工况引用，不能删除。', field: 'id' },
    })
  })
  const source = attachDefinitionCommands(createBaseSource(), { fetch: fetchImpl })

  const saved = await source.saveMassSource({ action: 'update', id: 12, massSource: { name: '设备' } })
  assert.deepEqual(saved, { ok: true, kind: 'mass-source', action: 'update', id: 12 })
  assert.match(requestAt(requests, 0).url, /\/api\/struct\/definitions\/mass-source$/)

  const blocked = await source.saveMassSource({ action: 'delete', id: 12 })
  assert.equal(blocked.ok, false)
  assert.equal(blocked.error.code, 'mass-source-in-use')
  assert.match(blocked.error.message, /2 个工况引用/)
})

test('定义命令：saveLinkProperty 打到 /api/struct/definitions/link-property，保留写后定义与 issues，错误原样透出', async () => {
  const linkProperty = {
    id: 'linkprop-1',
    name: '隔震垫',
    type: 'linear',
    directions: { U1: { effectiveStiffness: 1e6 } },
  }
  const issues = [
    {
      code: 'member-link-property-stiffness-ignored',
      message: '构件 2 同时给了 linkPropertyId 与 stiffness：以 linkPropertyId 为准。',
      field: 'members[1].stiffness',
      severity: 'warning',
    },
  ]
  const serverError = {
    code: 'link-property-in-use',
    message: 'Link 属性「隔震垫」（id linkprop-1）被 2 根 Link 构件引用，不能删除。',
    field: 'id',
  }
  const { fetchImpl, requests } = createFetch((url, init) => {
    assert.match(url, /\/api\/struct\/definitions\/link-property$/)
    const body = JSON.parse(String(init?.body))
    if (body.action === 'delete') return jsonResponse(400, { error: serverError })
    return jsonResponse(200, {
      ok: true,
      kind: 'link-property',
      action: 'create',
      id: 'linkprop-1',
      linkProperty,
      issues,
    })
  })
  const source = attachDefinitionCommands(createBaseSource(), { fetch: fetchImpl })

  const createPayload = {
    action: 'create',
    linkProperty: {
      name: '隔震垫',
      type: 'linear',
      directions: { U1: { effectiveStiffness: 1e6 } },
    },
  }
  const saved = await source.saveLinkProperty(createPayload)
  assert.deepEqual(saved, {
    ok: true,
    kind: 'link-property',
    action: 'create',
    id: 'linkprop-1',
    linkProperty,
    issues,
  })
  assert.equal(requestAt(requests, 0).init?.method, 'POST')
  assert.deepEqual(JSON.parse(String(requestAt(requests, 0).init?.body)), createPayload)

  const blocked = await source.saveLinkProperty({ action: 'delete', id: 'linkprop-1' })
  assert.deepEqual(blocked, { ok: false, error: serverError })
  assert.match(requestAt(requests, 1).url, /\/api\/struct\/definitions\/link-property$/)
})
