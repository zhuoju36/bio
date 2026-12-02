import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  createCommandHistory,
  createCommandHistoryStore,
} from './index.ts'
import type { CommandHistoryPersistence } from './index.ts'

function memoryPersistence(): CommandHistoryPersistence & {
  readonly stores: Map<string, string[]>
  saves: number
} {
  const stores = new Map<string, string[]>()
  return {
    stores,
    saves: 0,
    load(context: string): readonly string[] | null {
      return stores.get(context) ?? null
    },
    save(context: string, texts: readonly string[]): void {
      this.saves += 1
      stores.set(context, [...texts])
    },
  }
}

test('历史：默认只去连续重复，空白不记录', () => {
  const history = createCommandHistory()
  assert.deepEqual(history.push('l'), ['l'])
  assert.deepEqual(history.push(' l '), ['l'])
  assert.deepEqual(history.push('   '), ['l'])
  assert.deepEqual(history.push('pl'), ['l', 'pl'])
  assert.deepEqual(history.push('pl'), ['l', 'pl'])
  assert.equal(history.size, 2)
})

test('历史：dedupe=none 保留连续重复，unique 移到末尾', () => {
  const none = createCommandHistory({ dedupe: 'none' })
  none.push('a')
  none.push('a')
  assert.deepEqual(none.texts(), ['a', 'a'])

  const unique = createCommandHistory({ dedupe: 'unique' })
  unique.push('a')
  unique.push('b')
  unique.push('a')
  assert.deepEqual(unique.texts(), ['b', 'a'])
})

test('历史：容量上限丢最旧，非法容量回退默认值', () => {
  const history = createCommandHistory({ limit: 3 })
  for (const text of ['a', 'b', 'c', 'd']) history.push(text)
  assert.deepEqual(history.texts(), ['b', 'c', 'd'])

  const invalid = createCommandHistory({ limit: 0 })
  for (let index = 0; index < 101; index += 1) invalid.push(`cmd${index}`)
  assert.equal(invalid.size, 100)
})

test('历史：↑/↓ 游标语义（越过末尾返回 null，reset 回到末尾）', () => {
  const history = createCommandHistory()
  history.push('a')
  history.push('b')
  history.push('c')

  assert.equal(history.previous(), 'c')
  assert.equal(history.previous(), 'b')
  assert.equal(history.next(), 'c')
  assert.equal(history.next(), null)
  history.reset()
  assert.equal(history.previous(), 'c')
})

test('历史：per-context 隔离，默认 context 为 default', () => {
  const store = createCommandHistoryStore()
  store.history('cad').push('line')
  store.history('cad3d').push('polyline')
  store.history().push('unknown')

  assert.deepEqual(store.history('cad').texts(), ['line'])
  assert.deepEqual(store.history('cad3d').texts(), ['polyline'])
  assert.deepEqual(store.history().texts(), ['unknown'])
  assert.deepEqual([...store.contexts()], ['cad', 'cad3d', 'default'])

  store.clear()
  assert.equal(store.history('cad').size, 0)
  assert.equal(store.history('cad3d').size, 0)
})

test('历史：持久化接口 load/save 生效且按 context 分开', () => {
  const persistence = memoryPersistence()
  persistence.stores.set('cad', ['old', 'older'])

  const history = createCommandHistory({ context: 'cad', persistence })
  assert.deepEqual(history.texts(), ['old', 'older'])

  history.push('line')
  assert.deepEqual(persistence.stores.get('cad'), ['old', 'older', 'line'])
  assert.equal(persistence.saves, 1)

  history.clear()
  assert.deepEqual(persistence.stores.get('cad'), [])
  assert.equal(persistence.saves, 2)
})

test('历史：坏持久化数据与抛错实现都不影响可用性', () => {
  const malformed = createCommandHistory({
    persistence: {
      load: () => [null, 42, ' x ', '', 'y'] as unknown as string[],
      save: () => {},
    },
  })
  assert.deepEqual(malformed.texts(), ['x', 'y'])

  const exploding = createCommandHistory({
    persistence: {
      load: () => {
        throw new Error('storage disabled')
      },
      save: () => {
        throw new Error('quota exceeded')
      },
    },
  })
  assert.doesNotThrow(() => exploding.push('l'))
  assert.doesNotThrow(() => exploding.clear())
  assert.deepEqual(exploding.texts(), [])
})

test('历史：注入时钟用于稳定时间戳，恢复条目 at=0', () => {
  const live = createCommandHistory({ now: () => 1234 })
  live.push('l')
  assert.equal(live.entries()[0]?.at, 1234)

  const restored = createCommandHistory({
    persistence: { load: () => ['saved'], save: () => {} },
  })
  assert.equal(restored.entries()[0]?.at, 0)
  assert.equal(restored.entries()[0]?.context, 'default')
})
