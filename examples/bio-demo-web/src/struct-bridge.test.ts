/**
 * 客户端桥对 **`analysisBlocked`** 的最小接线测试。
 *
 * 背景：服务端已经把"只能编辑"的判定透出了两条通道（`struct/document-changed`
 * 载荷与 `/api/struct/state` 快照），但浏览器客户端 `store.applyEvent` 之前只读
 * `invalidated`，页面拿不到这个决策字段。这里锁三件事：
 *
 *  1. 桥接适配器把快照里的 `analysisBlocked` 暴露成数据源的同名属性；
 *  2. 事件载荷经桥接层时按**同款 fail-closed** 规则补齐（缺字段 / 非布尔 → true）；
 *  3. 客户端 `store` 只认这个字段，**不用 `documentIssues` 里的 error 自推可算性**
 *     ——展示口径与打开判定是两个口径。
 *
 * 这是传输边界的测试，不启动 HTTP：`createStructWorkbenchSource` 的 `load` /
 * `subscribe` 本来就是可注入的两个通道（浏览器与 Node 测试共用同一份实现）。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { setLocale } from '@building-in-one/bio-i18n'

import { createWorkbenchStore } from '@building-in-one/bio-plugin-struct-workbench/client/store.js'

import {
  COMBINATION_RESULT_EVENT,
  STRUCT_EVENT_NAMES,
  attachLockCommands,
  createStructWorkbenchSource,
  parseAnalysisBlocked,
  documentChangeEffects,
} from '../public/struct-workbench-bridge.js'

/* ────────────────────────────── 夹具 ────────────────────────────── */

/** 轮转一次事件循环：让适配器"读快照 → 通知"的串行队列跑完。 */
function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

/** 适配器传给传输层的处理器（与 `createStructWorkbenchSource` 的 JSDoc 对齐）。 */
interface BridgeHandlers {
  onEvent: (event: string, payload: object) => void
  onError?: (error: Error) => void
}

/**
 * 一份最小的 `/api/struct/state` 快照。
 *
 * 字段与 `src/struct-snapshot.ts` 的 `StructSnapshot` 同形；这里不 import 那个
 * 类型，是为了让用例能**故意**删掉 `analysisBlocked` 或塞入非布尔值——那正是
 * fail-closed 要处理的输入，类型系统不该替它挡掉。
 */
function snapshotWith(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    document: { name: 'demo' },
    documentError: null,
    documentIssues: [],
    analysisBlocked: false,
    run: undefined,
    resultError: null,
    stale: false,
    checkSpecs: [],
    checks: [],
    checksError: null,
    ...overrides,
  }
}

/**
 * 一份与 `solveResponseOf` 同形的求解响应。
 *
 * 这是新宿主 `acceptSolveResult` 的输入：cases/statuses/problems/等等在顶层，
 * `ranAt` 是“响应足以重建 run”的版本判据。
 */
function solvePayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    workspaceId: 'ws-1',
    origin: 'workbench',
    document: { formatVersion: 10, guid: 'guid-1', name: 'demo' },
    dofs: 6,
    nodes: [],
    derivationFingerprint: 'default/v1',
    elapsedMs: 12,
    ranAt: '2026-01-01T00:00:02.000Z',
    solverId: 'femrs',
    inputHash: 'hash-1',
    cases: { 恒载: { kind: 'static', displacements: [1] } },
    combinations: {},
    statuses: { 恒载: 'finished' },
    problems: {},
    provenance: {
      solverId: 'femrs',
      solverVersion: '0.4.1',
      inputHash: 'hash-1',
      elementTypes: ['frame3d'],
      timestamp: '2026-01-01T00:00:02.000Z',
    },
    notes: [],
    complete: true,
    runSummary: { totalCases: 1, solvedCases: 1, failedCases: 0, notRunCases: 0, skippedCombinations: 0, complete: true },
    combinationsDeferred: true,
    ...overrides,
  }
}

/** 造一个桥接数据源，并把传输层的事件入口暴露出来（模拟 SSE 收到一条事件）。 */
function createBridge(load: () => Promise<object>) {
  let transport: BridgeHandlers | undefined
  let loadCalls = 0
  const source = createStructWorkbenchSource({
    load: async () => {
      loadCalls += 1
      return await load()
    },
    subscribe(handlers: BridgeHandlers) {
      transport = handlers
      return () => {}
    },
  })
  return {
    source,
    loadCalls: () => loadCalls,
    emit(event: string, payload: object) {
      assert.ok(transport !== undefined, '事件通道尚未建立：先 await source.ready()')
      transport.onEvent(event, payload)
    },
  }
}

/* ─────────────────────── 解析规则（唯一口径） ─────────────────────── */

test('parseAnalysisBlocked：只有明确的 false 才是"可分析"', () => {
  assert.equal(parseAnalysisBlocked(false), false)
  assert.equal(parseAnalysisBlocked(true), true)
  // 以下都是"未知"，必须 fail-closed。
  assert.equal(parseAnalysisBlocked(undefined), true)
  assert.equal(parseAnalysisBlocked(null), true)
  assert.equal(parseAnalysisBlocked('false'), true, '字符串 "false" 不是布尔 false')
  assert.equal(parseAnalysisBlocked(0), true)
  assert.equal(parseAnalysisBlocked({}), true)
})

test('documentChangeEffects：geometryChanged=false 只标脏文档，不让视口重拉几何', () => {
  assert.deepEqual(
    documentChangeEffects({ invalidated: ['result'], geometryChanged: false }, false),
    { dirty: true, needsGeometryRefresh: false },
  )
  assert.deepEqual(
    documentChangeEffects({ invalidated: ['result'], geometryChanged: false }, true),
    { dirty: true, needsGeometryRefresh: false },
    '即使文档签名变了（例如新增样式），服务端明确说无几何变化也跳过',
  )
  assert.deepEqual(
    documentChangeEffects({ invalidated: ['member:1', 'result'], geometryChanged: false }, false),
    { dirty: true, needsGeometryRefresh: false },
    'geometryChanged 是权威字段；不过服务端仍会在几何变化时省略它',
  )
})

test('documentChangeEffects：旧宿主 / 缺字段 / 非布尔一律保守刷新几何', () => {
  for (const geometryChanged of [undefined, true, null, 'false', 0]) {
    assert.deepEqual(
      documentChangeEffects({ invalidated: ['result'], geometryChanged }, false),
      { dirty: true, needsGeometryRefresh: true },
      `geometryChanged=${String(geometryChanged)} 必须按几何可能变化处理`,
    )
  }
  assert.deepEqual(documentChangeEffects({ invalidated: [], geometryChanged: false }, false), {
    dirty: false,
    needsGeometryRefresh: false,
  })
})

/* ───────────────────── 快照通道（刷新页面也靠它） ───────────────────── */

test('桥/快照：analysisBlocked=false → 数据源暴露 false，store 读到 false', async () => {
  const { source } = createBridge(async () => snapshotWith({ analysisBlocked: false }))
  await source.ready()
  assert.equal(source.analysisBlocked, false)

  const store = createWorkbenchStore()
  store.connect(source)
  assert.equal(store.analysisBlocked, false)
  assert.equal(store.state.analysisBlocked, false)
})

test('桥/快照：缺 analysisBlocked → 视为 true（fail-closed）', async () => {
  const snapshot = snapshotWith()
  delete snapshot['analysisBlocked']
  const { source } = createBridge(async () => snapshot)

  await source.ready()
  assert.equal(source.analysisBlocked, true)

  const store = createWorkbenchStore()
  store.connect(source)
  assert.equal(store.analysisBlocked, true)
})

test('桥/快照：analysisBlocked 不是布尔 → 视为 true', async () => {
  const { source } = createBridge(async () => snapshotWith({ analysisBlocked: 'false' }))
  await source.ready()
  assert.equal(source.analysisBlocked, true)

  const store = createWorkbenchStore()
  store.connect(source)
  assert.equal(store.analysisBlocked, true)
})

test('桥/快照：刷新（事件触发的重读）用新快照更新 analysisBlocked', async () => {
  let current = snapshotWith({ analysisBlocked: true })
  const { source, emit } = createBridge(async () => current)
  await source.ready()

  const store = createWorkbenchStore()
  store.connect(source)
  assert.equal(store.analysisBlocked, true)

  // 用户重新以合法文档打开：事件到达 → 桥先重读快照 → store 再通知面板。
  current = snapshotWith({ analysisBlocked: false })
  emit(STRUCT_EVENT_NAMES.documentChanged, { invalidated: [] })
  await flush()
  assert.equal(store.analysisBlocked, false, '快照是刷新后的真相，必须覆盖旧值')
})

/* ───────────────────── 事件通道（fail-closed 补齐） ───────────────────── */

test('桥/事件：载荷缺 analysisBlocked → 订阅方收到 true', async () => {
  const { source, emit } = createBridge(async () => snapshotWith({ analysisBlocked: false }))
  const seen: { analysisBlocked?: unknown; issues?: unknown }[] = []
  source.on(STRUCT_EVENT_NAMES.documentChanged, (payload: { analysisBlocked?: unknown }) => {
    seen.push(payload)
  })
  await source.ready()
  await flush()
  // 首屏读完会补发一条合成事件；它同样走 fail-closed 补齐。
  seen.length = 0

  emit(STRUCT_EVENT_NAMES.documentChanged, {
    invalidated: [],
    issues: [{ code: 'material-E-invalid', message: 'E 为负', severity: 'error' }],
  })
  await flush()

  assert.equal(seen.length, 1, `应只收到一条事件，实际 ${seen.length}`)
  assert.equal(
    seen[0]?.analysisBlocked,
    true,
    '缺字段时不能默认可算——即使 issues 里只有 error，也不能拿它反推',
  )
})

test('桥/事件：载荷明确 analysisBlocked=false → 订阅方收到 false', async () => {
  const { source, emit } = createBridge(async () => snapshotWith({ analysisBlocked: false }))
  const seen: { analysisBlocked?: unknown }[] = []
  source.on(STRUCT_EVENT_NAMES.documentChanged, (payload: { analysisBlocked?: unknown }) => {
    seen.push(payload)
  })
  await source.ready()
  await flush()
  seen.length = 0

  emit(STRUCT_EVENT_NAMES.documentChanged, { invalidated: [], analysisBlocked: false })
  await flush()

  assert.equal(seen.length, 1)
  assert.equal(seen[0]?.analysisBlocked, false)
})

/* ───────────────────── store：决策字段，不从 issues 猜 ───────────────────── */

test('store：没有数据源时直接 applyEvent，缺字段 → true、明确 false → false', () => {
  const store = createWorkbenchStore()

  store.applyEvent(STRUCT_EVENT_NAMES.documentChanged, { invalidated: [] })
  assert.equal(store.analysisBlocked, true)

  store.applyEvent(STRUCT_EVENT_NAMES.documentChanged, {
    invalidated: [],
    analysisBlocked: false,
  })
  assert.equal(store.analysisBlocked, false)
})

test('store：documentIssues 里全是 error 也不影响 decision 字段（两个口径不互相推断）', async () => {
  const errorIssue = {
    code: 'material-E-invalid',
    message: '材料 E 为负',
    severity: 'error',
  }
  const { source } = createBridge(async () =>
    snapshotWith({ analysisBlocked: false, documentIssues: [errorIssue] }),
  )
  await source.ready()

  const store = createWorkbenchStore()
  store.connect(source)
  // 展示口径里有 error，但打开判定说"可分析"：只能信 decision 字段。
  assert.equal(store.analysisBlocked, false, '不能从 documentIssues 的 error 反推可算性')
})

test('store：读 analysisBlocked 抛错 → 按 true 处理（版本错配不误放求解）', () => {
  const store = createWorkbenchStore()
  store.connect({
    document() {
      return { name: 'demo' }
    },
    get analysisBlocked() {
      throw new Error('旧版数据源没有这个字段')
    },
  })
  assert.equal(store.analysisBlocked, true)
})

/* ───────────── 快照通道：documentIssues / memberToElements ───────────── */

test('桥/快照：documentIssues 原样暴露；读不到 → undefined（不补空数组）', async () => {
  const issues = [{ code: 'material-E-invalid', message: 'E 为负', severity: 'error' }]
  const { source } = createBridge(async () => snapshotWith({ documentIssues: issues }))
  await source.ready()
  assert.deepEqual(source.documentIssues(), issues)

  const snapshot = snapshotWith()
  delete snapshot['documentIssues']
  const missing = createBridge(async () => snapshot)
  await missing.source.ready()
  // 空数组的语义是"校验过、没有问题"；缺字段是"不知道"，界面不能显示成 OK。
  assert.equal(missing.source.documentIssues(), undefined)
})

test('桥/快照：derivationError 原样暴露；缺字段 / 空串 / 非字符串 → null', async () => {
  const message = 'surface-behavior-plate-not-implemented: 构件 3 是面，刚度行为 plate。'
  const { source } = createBridge(async () => snapshotWith({ derivationError: message }))
  await source.ready()
  assert.equal(source.derivationError(), message)

  const missing = createBridge(async () => snapshotWith())
  await missing.source.ready()
  assert.equal(missing.source.derivationError(), null, '缺字段 = 没有失败，不是编造一条')

  const empty = createBridge(async () => snapshotWith({ derivationError: '' }))
  await empty.source.ready()
  assert.equal(empty.source.derivationError(), null)

  const wrong = createBridge(async () => snapshotWith({ derivationError: 42 }))
  await wrong.source.ready()
  assert.equal(wrong.source.derivationError(), null)
})

test('store：derivationError 读入 state；缺字段 → null（不是空串）', async () => {
  const message = 'solid-analysis-unsupported: 构件 2 是体块（solid），当前分析类型不支持。'
  const { source } = createBridge(async () => snapshotWith({ derivationError: message }))
  await source.ready()

  const store = createWorkbenchStore()
  store.connect(source)
  assert.equal(store.state.derivationError, message)
  store.disconnect()

  const plain = createWorkbenchStore()
  plain.connect(createBridge(async () => snapshotWith()).source)
  assert.equal(plain.state.derivationError, null)
})

test('桥/快照：memberToElements 还原为 Map<number, number[]>；缺字段/坏形状 → undefined', async () => {
  const { source } = createBridge(async () =>
    snapshotWith({ memberToElements: { '1': [1, 2], '2': [3] } }),
  )
  await source.ready()
  const map = source.memberToElements()
  assert.ok(map instanceof Map, '面板按 Map 查表：数字键省一次 String(id) 转换')
  assert.deepEqual([...map], [
    [1, [1, 2]],
    [2, [3]],
  ])

  const snapshot = snapshotWith()
  delete snapshot['memberToElements']
  const missing = createBridge(async () => snapshot)
  await missing.source.ready()
  // 空 Map 会被显示成"每个构件都没有单元"，与"读不到"是两件事。
  assert.equal(missing.source.memberToElements(), undefined)

  const malformed = createBridge(async () => snapshotWith({ memberToElements: { oops: ['x'] } }))
  await malformed.source.ready()
  assert.equal(malformed.source.memberToElements(), undefined, '一条都解析不出来时按读不到处理')
})

test('桥/快照：nodeOrder 原样暴露并进入 store；缺字段/坏形状 → undefined', async () => {
  const nodeOrder = [9000002, 10001994]
  const { source } = createBridge(async () => snapshotWith({ nodeOrder }))
  await source.ready()
  assert.deepEqual(source.nodeOrder(), nodeOrder)
  const store = createWorkbenchStore()
  store.connect(source)
  assert.deepEqual(store.state.nodeOrder, nodeOrder, '结果面板从 store.state.nodeOrder 取映射')

  const missing = createBridge(async () => snapshotWith())
  await missing.source.ready()
  assert.equal(missing.source.nodeOrder(), undefined)

  const malformed = createBridge(async () =>
    snapshotWith({ nodeOrder: [9000002, 9000002] }),
  )
  await malformed.source.ready()
  assert.equal(malformed.source.nodeOrder(), undefined, '重复 id 会破坏下标映射，按读不到处理')

  const badItem = createBridge(async () => snapshotWith({ nodeOrder: [9000002, 'x'] }))
  await badItem.source.ready()
  assert.equal(badItem.source.nodeOrder(), undefined)
})

test('桥/快照：读取失败后可选桥接方法都返回 undefined（不拿旧快照冒充）', async () => {
  const { source } = createBridge(async () => {
    throw new Error('HTTP 500')
  })
  await assert.rejects(source.ready())
  assert.equal(source.documentIssues(), undefined)
  assert.equal(source.memberToElements(), undefined)
  assert.equal(source.nodeOrder(), undefined)
})

/* ───────────────────── P104：模型锁（服务端同步） ───────────────────── */

test('桥/快照：locked 原样暴露；缺字段/非布尔 → false（服务端默认未锁定）', async () => {
  const locked = createBridge(async () => snapshotWith({ locked: true }))
  await locked.source.ready()
  assert.equal(locked.source.locked, true)

  const missing = createBridge(async () => snapshotWith())
  await missing.source.ready()
  assert.equal(missing.source.locked, false, '缺字段时不能把"读不到"当成已锁定')

  const wrong = createBridge(async () => snapshotWith({ locked: 'true' }))
  await wrong.source.ready()
  assert.equal(wrong.source.locked, false, '非布尔不是锁状态')
})

test('桥/SSE：lock-changed 让 store 无需刷新就变锁（AI/脚本改锁）', async () => {
  let current = snapshotWith({ locked: false })
  const { source, emit } = createBridge(async () => current)
  await source.ready()

  const store = createWorkbenchStore()
  store.connect(source)
  assert.equal(store.state.locked, false)

  // 模拟 AI 在服务端 POST /api/struct/lock true：快照先变成 true，SSE 再推事件。
  current = snapshotWith({ locked: true })
  emit(STRUCT_EVENT_NAMES.lockChanged, { locked: true, at: '2026-01-01T00:00:00.000Z' })
  await flush()
  assert.equal(store.state.locked, true, 'SSE 锁事件到达后客户端无需刷新即变锁')
})

test('桥/requestLock：POST 成功返回服务端回执，并让内存快照立刻对齐', async () => {
  const requests: { url: string; init: RequestInit | undefined }[] = []
  const fetchImpl = async (input: string | URL | Request, init?: RequestInit) => {
    requests.push({ url: String(input), init })
    return new Response(JSON.stringify({ ok: true, locked: true, changed: true }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  }
  const { source } = createBridge(async () => snapshotWith({ locked: false }))
  await source.ready()
  const lockable = attachLockCommands(source, { fetch: fetchImpl })

  const result = await lockable.requestLock(true)
  assert.deepEqual(result, { ok: true, locked: true, changed: true })
  assert.equal(requests.length, 1)
  assert.match(requests[0]!.url, /\/api\/struct\/lock$/)
  assert.equal(requests[0]!.init?.method, 'POST')
  assert.deepEqual(JSON.parse(String(requests[0]!.init?.body)), { locked: true })
  assert.equal(source.locked, true, '写锁成功后内存快照必须立刻对齐（避免旧快照把锁改回去）')
})

test('桥/requestLock：服务端 400 原样透出 message，且不改快照', async () => {
  const fetchImpl = async () =>
    new Response(
      JSON.stringify({
        error: { code: 'lock-invalid', message: '请求体必须是 {"locked": true|false}。' },
      }),
      { status: 400, headers: { 'content-type': 'application/json' } },
    )
  const { source } = createBridge(async () => snapshotWith({ locked: false }))
  await source.ready()
  const lockable = attachLockCommands(source, { fetch: fetchImpl })

  const result = await lockable.requestLock(true)
  assert.equal(result.ok, false)
  assert.equal(result.error?.code, 'lock-invalid')
  assert.match(String(result.error?.message), /locked/)
  assert.equal(source.locked, false)
})

test('桥/requestLock：非布尔本地拒绝、不发请求；网络错误折成可读 failure', async () => {
  let calls = 0
  const fetchImpl = async () => {
    calls += 1
    throw new Error('connect ECONNREFUSED')
  }
  const { source } = createBridge(async () => snapshotWith())
  await source.ready()
  const lockable = attachLockCommands(source, { fetch: fetchImpl })

  for (const bad of [undefined, null, 'true', 1, {}]) {
    // 断言依据：这里就是要用畸形输入验证运行时校验，类型断言只用于越过编译期。
    const invalid = await lockable.requestLock(bad as unknown as boolean)
    assert.equal(invalid.ok, false)
    assert.equal(invalid.error?.code, 'lock-invalid')
  }
  assert.equal(calls, 0, '非法值不能发请求')

  const network = await lockable.requestLock(true)
  assert.equal(network.ok, false)
  assert.equal(network.error?.code, 'network-error')
  assert.match(String(network.error?.message), /ECONNREFUSED/)
})

test('桥/requestLock：读取在途时锁写入成功，旧快照的 locked 不覆盖新值', async () => {
  let release: ((value: object) => void) | undefined
  const load = () =>
    new Promise<object>((resolve) => {
      release = resolve
    })
  const source = createStructWorkbenchSource({ load, subscribe: () => () => {} })
  const readying = source.ready()
  // 先让第一次读取真正发出（`enqueueLoad` 的代数已捕获），再写锁。
  await flush()
  assert.equal(source.noteLock(true), true)
  release!(snapshotWith({ locked: false }))
  await readying
  assert.equal(source.locked, true, '在途旧读取的 locked=false 不能把刚写成功的锁改回去')
})

/* ────────────────── 按需组合：桥接只请求单条并回填本地快照 ────────────────── */

/** 一份只带工况、组合按需派生的结果快照。 */
function deferredSnapshot(inputHash = 'hash-1'): Record<string, unknown> {
  return snapshotWith({
    document: { name: 'demo', loadCombinations: [{ name: '基本组合' }] },
    run: {
      solverId: 'femrs',
      inputHash,
      dofs: 6,
      derivedFingerprint: 'default/v1',
      result: {
        cases: { 恒载: { kind: 'static', displacements: [1], reactions: [-1] } },
        combinations: {},
        statuses: { 恒载: 'finished' },
        problems: {},
        provenance: { solverId: 'femrs', inputHash },
      },
      elapsedMs: 5,
      ranAt: '2026-01-01T00:00:00.000Z',
      combinationsDeferred: true,
    },
  })
}

test('桥/combinationResult：首次请求宿主、回填本地快照；第二次命中本地缓存', async () => {
  const calls: string[] = []
  const result = { displacements: [2], reactions: [-2] }
  const source = createStructWorkbenchSource({
    load: async () => deferredSnapshot(),
    fetchCombination: async (name) => {
      calls.push(name)
      return { inputHash: 'hash-1', result }
    },
  })
  await source.ready()
  assert.deepEqual(Object.keys(source.result().result.combinations), [])

  assert.deepEqual(await source.combinationResult('基本组合'), result)
  assert.deepEqual(calls, ['基本组合'])
  assert.deepEqual(source.result().result.combinations['基本组合'], result)
  assert.equal(source.result().combinationsDeferred, true)
  assert.equal(source.result().inputHash, 'hash-1')

  assert.deepEqual(await source.combinationResult('基本组合'), result)
  assert.deepEqual(calls, ['基本组合'], '已缓存的组合不再请求宿主')
})

test('桥/combinationResult：响应 inputHash 不匹配 → 报错且不污染本地快照', async () => {
  const source = createStructWorkbenchSource({
    load: async () => deferredSnapshot('hash-old'),
    fetchCombination: async () => ({
      inputHash: 'hash-new',
      result: { displacements: [9] },
    }),
  })
  await source.ready()

  await assert.rejects(source.combinationResult('基本组合'), /另一份模型|已更新/)
  assert.deepEqual(Object.keys(source.result().result.combinations), [])
  assert.equal(source.result().inputHash, 'hash-old')
})

test('桥/combinationResult：宿主不支持 / 缺输入时显式失败', async () => {
  const source = createStructWorkbenchSource({ load: async () => deferredSnapshot() })
  await source.ready()
  await assert.rejects(source.combinationResult('基本组合'), /不支持计算组合/)
  await assert.rejects(source.combinationResult(''), /非空组合名/)
})

test('桥/combinationResult：广播 bio:struct-combination-result，视口据此接收', async () => {
  const globalWithWindow = globalThis as unknown as { window?: unknown }
  const originalWindow = globalWithWindow.window
  const dispatched: unknown[] = []
  globalWithWindow.window = {
    dispatchEvent(event: unknown) {
      dispatched.push(event)
      return true
    },
  }
  try {
    const result = { displacements: [7] }
    const source = createStructWorkbenchSource({
      load: async () => deferredSnapshot('hash-broadcast'),
      fetchCombination: async () => ({ inputHash: 'hash-broadcast', result }),
    })
    await source.ready()
    await source.combinationResult('基本组合')
    const event = dispatched[0] as { readonly type?: string; readonly detail?: unknown }
    assert.equal(event.type, COMBINATION_RESULT_EVENT)
    assert.deepEqual(event.detail, { name: '基本组合', result })
  } finally {
    globalWithWindow.window = originalWindow
  }
})

test('桥/lock-changed：只更新本地快照，不重读整份状态', async () => {
  const { source, loadCalls, emit } = createBridge(async () => snapshotWith())
  await source.ready()
  const seen: unknown[] = []
  const off = source.on(STRUCT_EVENT_NAMES.lockChanged, (payload: unknown) => {
    seen.push(payload)
  })
  const before = loadCalls()

  emit(STRUCT_EVENT_NAMES.lockChanged, { locked: true, at: '2026-01-01T00:00:03.000Z' })
  await flush()

  assert.equal(loadCalls(), before, '锁事件不应该触发 /api/struct/state 重读')
  assert.equal(source.locked, true)
  assert.deepEqual(seen, [{ locked: true, at: '2026-01-01T00:00:03.000Z' }])
  off()
})

test('桥/本地求解：期间 SSE 结果事件不重读，求解响应直接登记并去重迟到事件', async () => {
  const { source, loadCalls, emit } = createBridge(async () => snapshotWith())
  await source.ready()
  const events: unknown[] = []
  source.on(STRUCT_EVENT_NAMES.resultChanged, (payload: unknown) => {
    events.push(payload)
  })
  const before = loadCalls()
  const payload = solvePayload()
  const resultMeta = {
    inputHash: 'hash-1',
    solverId: 'femrs',
    dofs: 6,
    elapsedMs: 12,
    ranAt: payload.ranAt,
  }

  assert.equal(source.beginSolveTracking(), true)
  emit(STRUCT_EVENT_NAMES.resultChanged, resultMeta)
  await flush()
  assert.equal(loadCalls(), before, '求解期间的 result-changed 不应触发整份快照重读')
  assert.equal(events.length, 0, '结果由最终求解响应落地，期间先不通知面板')

  assert.equal(source.acceptSolveResult(payload), true)
  assert.equal(source.result().inputHash, 'hash-1')
  assert.equal(source.result().ranAt, payload.ranAt)
  assert.deepEqual(source.result().result.cases['恒载'], { kind: 'static', displacements: [1] })
  assert.equal(events.length, 1, '登记后通知一次 store')
  source.endSolveTracking()
  assert.equal(loadCalls(), before, '登记与结束都不需要重读快照')

  emit(STRUCT_EVENT_NAMES.resultChanged, resultMeta)
  await flush()
  assert.equal(loadCalls(), before, '迟到的同一次结果事件按 ranAt 去重')
  assert.equal(events.length, 1)
})

test('桥/本地求解：没有拿到结果时，结束时补发被压住的 result-changed', async () => {
  const { source, loadCalls, emit } = createBridge(async () => snapshotWith())
  await source.ready()
  const events: unknown[] = []
  source.on(STRUCT_EVENT_NAMES.resultChanged, (payload: unknown) => {
    events.push(payload)
  })
  const before = loadCalls()
  const meta = {
    inputHash: 'hash-1',
    solverId: 'femrs',
    dofs: 6,
    elapsedMs: 12,
    ranAt: '2026-01-01T00:00:02.000Z',
  }

  source.beginSolveTracking()
  emit(STRUCT_EVENT_NAMES.resultChanged, meta)
  await flush()
  assert.equal(loadCalls(), before)
  source.endSolveTracking()
  await flush()

  assert.equal(loadCalls(), before + 1, '失败/取消时应补一次正常快照读取')
  assert.equal(events.length, 1)
})

test('桥/结果事件：非本端求解的 result-changed 仍会重读快照', async () => {
  const { source, loadCalls, emit } = createBridge(async () => snapshotWith())
  await source.ready()
  const before = loadCalls()
  emit(STRUCT_EVENT_NAMES.resultChanged, {
    inputHash: 'other-hash',
    solverId: 'femrs',
    dofs: 6,
    elapsedMs: 7,
    ranAt: '2026-01-01T00:00:04.000Z',
  })
  await flush()
  assert.equal(loadCalls(), before + 1)
})

test('桥/本地求解：旧响应缺 ranAt 时拒绝直接登记，交给调用方回退重读', async () => {
  const { source } = createBridge(async () => snapshotWith())
  await source.ready()
  const payload = solvePayload()
  delete payload['ranAt']
  assert.equal(source.acceptSolveResult(payload), false)
  assert.equal(source.result(), undefined)
})

test('桥接文案：英文 locale 下快照/组合错误用英文，切回中文恢复', async () => {
  setLocale('en-US')
  try {
    const { source } = createBridge(async () =>
      snapshotWith({ document: null, documentError: null }),
    )
    await source.ready()
    assert.throws(() => source.document(), /No project document is open yet\./u)
    await assert.rejects(
      () => source.combinationResult(''),
      /needs a non-empty name/u,
    )
  } finally {
    setLocale('zh-CN')
  }
  const { source } = createBridge(async () =>
    snapshotWith({ document: null, documentError: null }),
  )
  await source.ready()
  assert.throws(() => source.document(), /尚未打开项目文档/u)
  await assert.rejects(() => source.combinationResult(''), /非空组合名/u)
})
