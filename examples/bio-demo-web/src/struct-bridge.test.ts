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

import { createWorkbenchStore } from '@zhuoju36/bio-plugin-struct-workbench/client/store.js'

import {
  STRUCT_EVENT_NAMES,
  createStructWorkbenchSource,
  parseAnalysisBlocked,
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

/** 造一个桥接数据源，并把传输层的事件入口暴露出来（模拟 SSE 收到一条事件）。 */
function createBridge(load: () => Promise<object>) {
  let transport: BridgeHandlers | undefined
  const source = createStructWorkbenchSource({
    load,
    subscribe(handlers: BridgeHandlers) {
      transport = handlers
      return () => {}
    },
  })
  return {
    source,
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
  const message = 'solid-not-implemented: 构件 2 是体块（solid）。'
  const { source, emit } = createBridge(async () => snapshotWith({ derivationError: message }))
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

test('桥/快照：读取失败后两个新方法都返回 undefined（不拿旧快照冒充）', async () => {
  const { source } = createBridge(async () => {
    throw new Error('HTTP 500')
  })
  await assert.rejects(source.ready())
  assert.equal(source.documentIssues(), undefined)
  assert.equal(source.memberToElements(), undefined)
})
