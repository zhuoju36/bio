/**
 * 事件桥的**契约测试**：`struct/document-changed` 载荷必须把
 * `analysisBlocked` 送到浏览器，且未知状态一律 fail-closed。
 *
 * 传输链是：宿主事件 → `serializeDocumentChanged` → `JSON.stringify`（SSE）
 * → 消费方 `JSON.parse` → `parseDocumentChanged`。两个方向都要测：
 *
 *  - 只测序列化，等于只保证"宿主写了"；浏览器拿到什么由解析口径决定；
 *  - 只测解析，等于只保证"读得懂"，不知道发出去的是不是同一份值。
 *
 * 这里刻意用**运行时畸形载荷**（`as unknown as ...`）覆盖缺失字段：事件载荷来自
 * 进程边界，TypeScript 只能约束本仓库里的调用方，约束不了线上正在跑的旧版本。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { DocumentIssue } from '@building-in-one/bio-struct-analysis'
import type {
  StructDocumentChangedPayload,
  StructResultChangedPayload,
} from '@building-in-one/bio-plugin-struct-workbench'

import type { StructEventSource } from './struct-events.ts'
import {
  STRUCT_EVENT_NAMES,
  StructEventHub,
  bridgeStructEvents,
  parseDocumentChanged,
  parseLockChanged,
  serializeDocumentChanged,
  serializeLockChanged,
} from './struct-events.ts'

/** 跑一遍 SSE 实际的线上形状：`JSON.stringify` → `JSON.parse` → 解析。 */
function throughWire(payload: StructDocumentChangedPayload) {
  const wire = JSON.stringify(serializeDocumentChanged(payload))
  return parseDocumentChanged(JSON.parse(wire))
}

/** 一个最小的 Cordis 风格事件源：只实现 `on`，供事件桥用例驱动。 */
class FakeStructEventSource implements StructEventSource {
  readonly #documentListeners = new Set<(payload: StructDocumentChangedPayload) => void>()
  readonly #resultListeners = new Set<(payload: StructResultChangedPayload) => void>()

  on(
    event: 'struct/document-changed',
    listener: (payload: StructDocumentChangedPayload) => void,
  ): () => unknown
  on(
    event: 'struct/result-changed',
    listener: (payload: StructResultChangedPayload) => void,
  ): () => unknown
  on(event: string, listener: (payload: never) => void): () => unknown {
    // 断言依据：`bridgeStructEvents` 只按这两个事件名调用 `on`；重载已把调用侧
    // 约束住，这里只做存储，命名分支保证 listener 与载荷一一对应。
    if (event === STRUCT_EVENT_NAMES.documentChanged) {
      const typed = listener as unknown as (payload: StructDocumentChangedPayload) => void
      this.#documentListeners.add(typed)
      return () => this.#documentListeners.delete(typed)
    }
    const typed = listener as unknown as (payload: StructResultChangedPayload) => void
    this.#resultListeners.add(typed)
    return () => this.#resultListeners.delete(typed)
  }

  emitDocument(payload: StructDocumentChangedPayload): void {
    for (const listener of [...this.#documentListeners]) listener(payload)
  }
}

/* ─────────────────────── 序列化 ↔ 反序列化 ─────────────────────── */

test('事件桥：analysisBlocked=false 经 JSON 往返后仍是 false（可分析不能被误禁）', () => {
  const issues: DocumentIssue[] = [
    { code: 'specialization-missing', message: '未装配 multistory', severity: 'warning' },
  ]
  const parsed = throughWire({
    invalidated: ['member:12', 'result'],
    issues,
    analysisBlocked: false,
  })

  assert.deepEqual(parsed, {
    invalidated: ['member:12', 'result'],
    issues,
    analysisBlocked: false,
  })
})

test('事件桥：analysisBlocked=true 经 JSON 往返后仍是 true（只能编辑不能丢）', () => {
  const issues: DocumentIssue[] = [
    { code: 'material-E-invalid', message: '材料 E 必须为正', severity: 'error', subject: 3 },
  ]
  const parsed = throughWire({ invalidated: [], issues, analysisBlocked: true })

  assert.deepEqual(parsed, { invalidated: [], issues, analysisBlocked: true })
})

test('事件桥：geometryChanged=false 经 JSON 往返后保留，缺省不伪造该字段', () => {
  const withFlag = throughWire({
    invalidated: ['result'],
    issues: [],
    analysisBlocked: false,
    geometryChanged: false,
  })
  assert.deepEqual(withFlag, {
    invalidated: ['result'],
    issues: [],
    analysisBlocked: false,
    geometryChanged: false,
  })

  const withoutFlag = throughWire({ invalidated: ['result'], issues: [], analysisBlocked: false })
  assert.equal('geometryChanged' in withoutFlag, false, '缺省表示几何可能变化，不能补 false')
})

test('事件桥：geometryChanged 非布尔时不采信，宿主按旧行为刷新几何', () => {
  const parsed = parseDocumentChanged({
    invalidated: [],
    issues: [],
    analysisBlocked: false,
    geometryChanged: 'false',
  })
  assert.equal('geometryChanged' in parsed, false)
})

test('事件桥：解析时缺 analysisBlocked → fail-closed 为 true，绝不默认 false', () => {
  // 模拟旧版宿主：线上 JSON 里根本没有这个字段。
  const parsed = parseDocumentChanged({ invalidated: ['result'], issues: [] })

  assert.equal(parsed.analysisBlocked, true)
  assert.deepEqual(parsed.invalidated, ['result'])
})

test('事件桥：解析时 analysisBlocked 非布尔（null/字符串/0）一律按 true', () => {
  for (const value of [null, undefined, 'false', 0, 1, {}]) {
    const parsed = parseDocumentChanged({ invalidated: [], issues: [], analysisBlocked: value })
    assert.equal(parsed.analysisBlocked, true, `analysisBlocked=${JSON.stringify(value)} 应 fail-closed`)
  }
  // 只有明确的 false 才放行——这是"可分析"的唯一可信来源。
  assert.equal(
    parseDocumentChanged({ invalidated: [], issues: [], analysisBlocked: false }).analysisBlocked,
    false,
  )
})

test('事件桥：解析非对象（null/字符串/数组）时给空清单 + true', () => {
  for (const value of [null, undefined, 'x', 42, []] as unknown[]) {
    assert.deepEqual(parseDocumentChanged(value), {
      invalidated: [],
      issues: [],
      analysisBlocked: true,
    })
  }
})

test('事件桥：解析时畸形 issues 逐条丢弃，但 analysisBlocked 不受影响', () => {
  const parsed = parseDocumentChanged({
    invalidated: ['member:1', 7, null],
    issues: [null, { code: 'a', message: '好的', severity: 'warning' }],
    analysisBlocked: true,
  })

  assert.deepEqual(parsed.invalidated, ['member:1'], '非字符串失效名丢弃，不猜')
  assert.deepEqual(parsed.issues, [{ code: 'a', message: '好的', severity: 'warning' }])
  assert.equal(parsed.analysisBlocked, true)
})

test('事件桥：序列化收到缺 analysisBlocked 的畸形宿主载荷 → 输出 true', () => {
  // 断言依据：旧版宿主/其它宿主可能没有这个字段，运行时形状不受类型约束。
  const malformed = { invalidated: ['result'], issues: [] } as unknown as StructDocumentChangedPayload
  const serialized = serializeDocumentChanged(malformed)

  assert.equal(serialized.analysisBlocked, true)
  assert.equal('analysisBlocked' in serialized, true, '字段必须出现在线上载荷里，不能省略')
})

/* ───────────────────────── Hub 与桥接 ───────────────────────── */

test('事件桥：经 bridgeStructEvents 的 analysisBlocked 原样到达 Hub（true 不被吞）', () => {
  const source = new FakeStructEventSource()
  const hub = new StructEventHub()
  const payloads: unknown[] = []
  const detach = hub.subscribe((event) => payloads.push(event.data))

  try {
    bridgeStructEvents(source, hub)
    source.emitDocument({
      invalidated: [],
      issues: [{ code: 'material-E-invalid', message: '材料 E 必须为正', severity: 'error' }],
      analysisBlocked: true,
    })
  } finally {
    detach()
  }

  assert.equal(payloads.length, 1)
  assert.deepEqual(payloads[0], {
    invalidated: [],
    issues: [{ code: 'material-E-invalid', message: '材料 E 必须为正', severity: 'error' }],
    analysisBlocked: true,
  })
})

test('事件桥：宿主运行时缺字段时，桥的输出仍是 true（fail-closed 贯穿传输层）', () => {
  const source = new FakeStructEventSource()
  const hub = new StructEventHub()
  const payloads: unknown[] = []
  hub.subscribe((event) => payloads.push(event.data))

  bridgeStructEvents(source, hub)
  // 断言依据：模拟旧版宿主事件的运行时形状，类型断言只为越过编译期检查。
  source.emitDocument({ invalidated: [], issues: [] } as unknown as StructDocumentChangedPayload)

  assert.deepEqual(payloads, [{ invalidated: [], issues: [], analysisBlocked: true }])
})


/* ───────────────────── P104：会话级锁事件 ───────────────────── */

test('锁事件：{locked, at} 经 JSON 往返后不变（false 不会被当成未知）', () => {
  const payload = { locked: false, at: '2026-01-01T00:00:00.000Z' }
  const wire = JSON.stringify(serializeLockChanged(payload))
  assert.deepEqual(parseLockChanged(JSON.parse(wire)), payload)

  const locked = { locked: true, at: '2026-01-01T00:00:01.000Z' }
  assert.deepEqual(parseLockChanged(JSON.parse(JSON.stringify(serializeLockChanged(locked)))), locked)
})

test('锁事件：序列化拒绝非布尔 locked（不能把"不知道"发成已解锁/已锁定）', () => {
  for (const bad of [undefined, null, 'true', 0, {}, []]) {
    assert.throws(
      () => serializeLockChanged({ locked: bad as unknown as boolean }),
      /布尔 locked/,
      `locked=${JSON.stringify(bad)} 应拒绝序列化`,
    )
  }
  // 缺 at 时补服务端时间（诊断字段，不影响判定）。
  const value = serializeLockChanged({ locked: true })
  assert.equal(value.locked, true)
  assert.match(value.at, /^\d{4}-\d{2}-\d{2}T/)
})

test('锁事件：解析畸形载荷返回 null（调用方保持旧状态，等快照校准）', () => {
  for (const bad of [null, undefined, 'x', 42, [], {}, { locked: 'true' }, { locked: 1 }]) {
    assert.equal(parseLockChanged(bad), null, `payload=${JSON.stringify(bad)} 应拒绝`)
  }
  assert.deepEqual(parseLockChanged({ locked: true }), { locked: true, at: '' })
})

test('锁事件：Hub 投递 {event, data}，事件名稳定、订阅者隔离', () => {
  const hub = new StructEventHub()
  const received: unknown[] = []
  const off = hub.subscribe((event) => {
    received.push(event)
    throw new Error('一个订阅者失败不影响其他订阅者')
  })
  const received2: unknown[] = []
  hub.subscribe((event) => received2.push(event))

  // 抛错的订阅者不计入 delivered，但**不会**挡住后面的订阅者。
  assert.equal(
    hub.publish({
      event: STRUCT_EVENT_NAMES.lockChanged,
      data: serializeLockChanged({ locked: true, at: '2026-01-01T00:00:00.000Z' }),
    }),
    1,
  )
  assert.equal(received2.length, 1, '第二个订阅者必须仍然收到事件')
  off()
  assert.deepEqual(received, [
    {
      event: 'struct/lock-changed',
      data: { locked: true, at: '2026-01-01T00:00:00.000Z' },
    },
  ])
  assert.deepEqual(received2, received)
  assert.equal(STRUCT_EVENT_NAMES.lockChanged, 'struct/lock-changed')
})
