/**
 * 荷载命令客户端（`attachLoadCommands`）的传输边界测试。
 *
 * 对话框与右栏按钮都靠它把"加/改/删一条荷载"送到服务端 `edit()`。这里锁：
 *
 *  1. 请求打到**正确的 URL 与方法**，请求体带 `action` / `patternId` / `load`；
 *  2. 服务端 400 的 `{ error: { code, message, field } }` **原样**透出
 *     （"构件 #999 不存在"要能显示在对话框 footer 上）；
 *  3. 挂命令不污染数据源原有的 `stale` / `analysisBlocked` getter；
 *  4. HTTP 数据源同时提供只读快照与这五个写命令。
 *
 * 不启动 HTTP：`fetch` 是注入的。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  attachLoadCommands,
  COMBINATION_VIEW_FIELDS,
  createHttpStructWorkbenchSource,
  createStructWorkbenchSource,
} from '../public/struct-workbench-bridge.js'

interface FakeResponse {
  readonly ok: boolean
  readonly status: number
  json(): Promise<unknown>
}

interface RecordedRequest {
  readonly url: string
  readonly init: RequestInit | undefined
}

function createFetch(
  handler: (url: string, init: RequestInit | undefined) => FakeResponse | Promise<FakeResponse>,
) {
  const requests: RecordedRequest[] = []
  const fetchImpl = async (url: string, init?: RequestInit): Promise<FakeResponse> => {
    requests.push({ url, init })
    return handler(url, init)
  }
  return { fetchImpl: fetchImpl as unknown as typeof fetch, requests }
}

function requestAt(requests: readonly RecordedRequest[], index: number): RecordedRequest {
  const request = requests[index]
  assert.ok(request, `期望第 ${index + 1} 个请求存在，实际只有 ${requests.length} 个`)
  return request
}

function jsonResponse(status: number, payload: unknown): FakeResponse {
  return { ok: status >= 200 && status < 300, status, json: async () => payload }
}

function createBaseSource() {
  return createStructWorkbenchSource({ load: async () => ({ document: null }) })
}

function bodyOf(request: RecordedRequest): unknown {
  const body = request.init?.body
  assert.equal(typeof body, 'string', '写命令必须 POST JSON 字符串')
  return JSON.parse(body as string)
}

test('荷载命令：GET /api/struct/loads 返回 patterns；写命令打到对应端点', async () => {
  const patterns = [{ id: 10, name: '恒载', kind: 'dead', loads: [] }]
  const { fetchImpl, requests } = createFetch((url, init) => {
    // 同一个 URL 有 GET（读快照）与 POST（写）；按 method 区分，否则 GET 的载荷
    // 会被写命令误读成"没有 action"。
    if (url.endsWith('/api/struct/loads') && init?.method !== 'POST') {
      return jsonResponse(200, { patterns })
    }
    return jsonResponse(200, {
      action: 'add',
      patternId: 10,
      loadIndex: 1,
      caseId: 12,
      combinationId: 13,
    })
  })
  const source = attachLoadCommands(createBaseSource(), { fetch: fetchImpl })

  const snapshot = await source.loads()
  assert.deepEqual(snapshot, { ok: true, patterns })
  assert.match(requestAt(requests, 0).url, /\/api\/struct\/loads$/)
  assert.equal(requestAt(requests, 0).init?.method, undefined, 'GET 不带 method')

  const added = await source.saveLoad({
    action: 'add',
    patternId: 10,
    load: { kind: 'line', member: 1, direction: 'local-z', q: -10_000 },
  })
  assert.deepEqual(added, { ok: true, action: 'add', patternId: 10, loadIndex: 1 })
  const addRequest = requestAt(requests, 1)
  assert.match(addRequest.url, /\/api\/struct\/loads$/)
  assert.equal(addRequest.init?.method, 'POST')
  assert.deepEqual(bodyOf(addRequest), {
    action: 'add',
    patternId: 10,
    load: { kind: 'line', member: 1, direction: 'local-z', q: -10_000 },
  })

  await source.savePattern({ action: 'remove', patternId: 10 })
  assert.match(requestAt(requests, 2).url, /\/api\/struct\/patterns$/)
  await source.saveCase({ action: 'create', loadCase: { name: '恒', patterns: [{ patternId: 10 }] } })
  assert.match(requestAt(requests, 3).url, /\/api\/struct\/load-cases$/)
  await source.saveCombination({ action: 'remove', combinationId: 13 })
  assert.match(requestAt(requests, 4).url, /\/api\/struct\/load-combinations$/)
})

test('组合生成命令：生成器清单 GET、generate 请求体与返回字段（B-10）', async () => {
  const generators = [
    { id: 'gb50068-auto', label: 'GB 50068 自动组合', code: 'GB 50068-2018', codeVersion: '2018' },
  ]
  const { fetchImpl, requests } = createFetch((url, init) => {
    if (url.endsWith('/api/struct/combinations/generators')) {
      return jsonResponse(200, { ok: true, generators })
    }
    if (url.endsWith('/api/struct/combinations/generate')) {
      const body = JSON.parse(String(init?.body ?? '{}'))
      return jsonResponse(200, {
        ok: true,
        generatorId: body.generatorId,
        dryRun: body.dryRun === true,
        added: ['基本组合'],
        skipped: [{ name: '标准组合', reason: '重名' }],
        notes: ['按 GB 50068'],
      })
    }
    return jsonResponse(404, { error: { message: 'unexpected' } })
  })
  const source = attachLoadCommands(createBaseSource(), { fetch: fetchImpl })

  assert.deepEqual(await source.combinationGenerators(), generators)
  assert.match(requestAt(requests, 0).url, /\/api\/struct\/combinations\/generators$/)

  const generated = await source.generateCombinations('gb50068-auto')
  assert.deepEqual(generated, {
    ok: true,
    added: ['基本组合'],
    skipped: [{ name: '标准组合', reason: '重名' }],
    notes: ['按 GB 50068'],
  })
  const request = requestAt(requests, 1)
  assert.match(request.url, /\/api\/struct\/combinations\/generate$/)
  assert.equal(request.init?.method, 'POST')
  assert.deepEqual(bodyOf(request), { generatorId: 'gb50068-auto' })

  // dryRun 预览只透传、不改变字段形状；缺 generatorId 时不发请求。
  const preview = await source.generateCombinations('gb50068-auto', { dryRun: true })
  assert.equal(preview.ok, true)
  assert.equal(preview.dryRun, true)
  assert.deepEqual(bodyOf(requestAt(requests, 2)), { generatorId: 'gb50068-auto', dryRun: true })
  const missing = await source.generateCombinations('')
  assert.equal(missing.ok, false)
  assert.equal(requests.length, 3, '缺少 generatorId 不应发请求')
})

test('组合生成命令：服务端 4xx error 原样透出，清单读不到返回 undefined', async () => {
  const error = {
    code: 'combination-generation-failed',
    message: '生成器无法生成组合：缺少恒载样式',
  }
  const { fetchImpl } = createFetch((url) =>
    url.endsWith('/api/struct/combinations/generators')
      ? jsonResponse(500, { error: { code: 'boom', message: '列表读失败' } })
      : jsonResponse(422, { error }),
  )
  const source = attachLoadCommands(createBaseSource(), { fetch: fetchImpl })
  assert.equal(await source.combinationGenerators(), undefined, '读不到清单时让调用方退回 prompt/报错')
  assert.deepEqual(await source.generateCombinations('gb50068-auto'), {
    ok: false,
    error: { ...error, field: 'body' },
  })
})

test('荷载命令：服务端 400 的 error 原样透出（消息与 field 都不改写）', async () => {
  const error = {
    code: 'load-target-missing',
    message: '构件 #999 不存在：结点荷载必须施加在已有构件上，请从模型树里选一根构件。',
    field: 'load.member',
  }
  const { fetchImpl } = createFetch(() => jsonResponse(400, { error }))
  const source = attachLoadCommands(createBaseSource(), { fetch: fetchImpl })

  const result = await source.saveLoad({
    action: 'add',
    patternId: 10,
    load: { kind: 'line', member: 999, direction: 'local-z', q: -1 },
  })
  assert.deepEqual(result, { ok: false, error })
})

test('荷载命令：网络错误折成 { ok:false }，不抛异常', async () => {
  const { fetchImpl } = createFetch(() => {
    throw new Error('连接被拒绝')
  })
  const source = attachLoadCommands(createBaseSource(), { fetch: fetchImpl })
  const result = await source.loads()
  assert.equal(result.ok, false)
  assert.match(result.error.message, /连接被拒绝/)
})

test('荷载命令：挂方法不把 stale / analysisBlocked 的 getter 固化成常量', () => {
  const base = createBaseSource()
  let stale = true
  Object.defineProperty(base, 'stale', { get: () => stale, enumerable: true })
  Object.defineProperty(base, 'analysisBlocked', { get: () => stale, enumerable: true })

  const source = attachLoadCommands(base, { fetch: createFetch(() => jsonResponse(200, {})).fetchImpl })
  stale = false
  assert.equal(source.stale, false, 'getter 必须仍然活着')
  assert.equal(source.analysisBlocked, false)
  assert.equal(typeof source.saveLoad, 'function')
})

test('HTTP 数据源：同一个 api.structWorkbench 同时提供只读快照与荷载写命令', async () => {
  const { fetchImpl } = createFetch((url) => {
    if (url.endsWith('/api/struct/state')) {
      return jsonResponse(200, {
        document: { patterns: [] },
        documentError: null,
        documentIssues: [],
        analysisBlocked: false,
        run: null,
        resultError: null,
        stale: false,
        checkSpecs: [],
        checks: null,
        checksError: null,
      })
    }
    return jsonResponse(200, { patterns: [] })
  })
  // Node 里没有 EventSource：只影响事件订阅，不影响命令方法。
  const source = createHttpStructWorkbenchSource({ fetch: fetchImpl })
  assert.equal(typeof source.document, 'function')
  assert.equal(typeof source.saveLoad, 'function')
  assert.equal(typeof source.savePattern, 'function')
  assert.equal(typeof source.saveCase, 'function')
  assert.equal(typeof source.saveCombination, 'function')
  assert.equal(typeof source.loads, 'function')
  assert.equal(typeof source.combinationGenerators, 'function', '生成组合入口要能列生成器')
  assert.equal(typeof source.generateCombinations, 'function', '生成组合入口要能调用 generate')
  assert.equal(typeof source.clearResults, 'function', '解锁模型要能清空全部结果')
})

test('HTTP 数据源：保留本地求解结果登记方法（宿主桥接据此跳过整份快照重读）', () => {
  const { fetchImpl } = createFetch(() => jsonResponse(404, { error: { message: 'unused' } }))
  const source = createHttpStructWorkbenchSource({ fetch: fetchImpl })
  assert.equal(typeof source.beginSolveTracking, 'function')
  assert.equal(typeof source.acceptSolveResult, 'function')
  assert.equal(typeof source.endSolveTracking, 'function')
})

test('清空结果命令：POST /api/struct/results/clear，成功回 cleared，失败原样透出', async () => {
  let mode: 'ok' | 'fail' = 'ok'
  const { fetchImpl, requests } = createFetch((url) => {
    if (url.endsWith('/api/struct/results/clear')) {
      return mode === 'ok'
        ? jsonResponse(200, { ok: true, cleared: 2 })
        : jsonResponse(400, {
            error: {
              code: 'clear-results-failed',
              message: '正在计算（已 120 ms），请等它结束',
              field: 'result',
            },
          })
    }
    return jsonResponse(200, {})
  })
  const source = createHttpStructWorkbenchSource({ fetch: fetchImpl })

  const cleared = await source.clearResults()
  assert.deepEqual(cleared, { ok: true, cleared: 2 })
  const request = requestAt(requests, 0)
  assert.match(request.url, /\/api\/struct\/results\/clear$/)
  assert.equal(request.init?.method, 'POST')
  assert.deepEqual(bodyOf(request), {})

  // 服务端拒绝（求解进行中 / 未打开文档）要能区分成功：解锁命令据此保持锁定。
  mode = 'fail'
  const failed = await source.clearResults()
  assert.equal(failed.ok, false)
  if (!failed.ok) {
    assert.equal(failed.error.code, 'clear-results-failed')
    assert.match(failed.error.message, /正在计算/)
  }
})

test('清空结果命令：响应缺 cleared / 非数字 → 折成 0，不把 NaN 交给界面', async () => {
  const { fetchImpl } = createFetch(() => jsonResponse(200, { ok: true }))
  const source = createHttpStructWorkbenchSource({ fetch: fetchImpl })
  assert.deepEqual(await source.clearResults(), { ok: true, cleared: 0 })
})

test('按需组合：HTTP 数据源 POST /api/struct/combinations/result，成功回填、失败透出原因', async () => {
  const state = {
    document: { name: 'demo', loadCombinations: [{ name: '基本组合' }, { name: '标准组合' }] },
    analysisBlocked: false,
    run: {
      solverId: 'femrs',
      inputHash: 'hash-http',
      dofs: 6,
      derivedFingerprint: 'default/v1',
      result: {
        cases: { 恒载: { kind: 'static', displacements: [1] } },
        combinations: {},
        statuses: { 恒载: 'finished' },
        problems: {},
        provenance: { solverId: 'femrs', inputHash: 'hash-http' },
      },
      elapsedMs: 3,
      ranAt: '2026-01-01T00:00:00.000Z',
      combinationsDeferred: true,
    },
  }
  const { fetchImpl, requests } = createFetch((url, init) => {
    if (url.endsWith('/api/struct/state')) return jsonResponse(200, state)
    if (url.endsWith('/api/struct/combinations/result')) {
      const body = JSON.parse(String(init?.body ?? '{}')) as { readonly name?: string }
      if (body.name === '基本组合') {
        return jsonResponse(200, {
          ok: true,
          name: '基本组合',
          inputHash: 'hash-http',
          result: { displacements: [2], reactions: [-2] },
        })
      }
      return jsonResponse(422, {
        error: { code: 'combination-result-failed', message: '组合 "标准组合" 无法合成' },
      })
    }
    return jsonResponse(404, { error: { code: 'not-found', message: url } })
  })
  const source = createHttpStructWorkbenchSource({ fetch: fetchImpl })
  await source.reload()

  const result = await source.combinationResult('基本组合')
  assert.deepEqual(result, { displacements: [2], reactions: [-2] })
  assert.deepEqual(source.result().result.combinations['基本组合'], {
    displacements: [2],
    reactions: [-2],
  })

  const request = requestAt(requests, 1)
  assert.match(request.url, /\/api\/struct\/combinations\/result$/)
  assert.equal(request.init?.method, 'POST')
  assert.deepEqual(bodyOf(request), {
    name: '基本组合',
    fields: [...COMBINATION_VIEW_FIELDS],
  })

  await assert.rejects(source.combinationResult('标准组合'), /无法合成/)
  const failed = requestAt(requests, 2)
  assert.deepEqual(bodyOf(failed), {
    name: '标准组合',
    fields: [...COMBINATION_VIEW_FIELDS],
  })
  assert.deepEqual(
    Object.keys(source.result().result.combinations),
    ['基本组合'],
    '失败结果不得写进本地组合表',
  )
})
