/**
 * Gumball 开关状态 / 本机存储测试（P270）。
 *
 * 钉住的契约：
 *  - 存储 key 固定为 `bio.gumball.enabled`，值是 `"true"` / `"false"`；
 *  - 缺省 / 空值 / 未知值 / localStorage 不可用一律按**默认开**；
 *  - 读写在隐私模式（getItem/setItem 抛错）下不抛异常，只回报可读原因；
 *  - 状态机 set/toggle 只在值真变化时通知订阅者，订阅者异常不打断流程。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  GUMBALL_ENABLED_STORAGE_KEY,
  createGumballState,
  formatGumballState,
  readGumballEnabled,
  resolveGumballStorage,
  writeGumballEnabled,
} from '../geo-gumball-state.js'

/** 内存版 Storage：只实现这条开关用到的两个方法。 */
function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial))
  return {
    getItem(key) {
      return map.has(key) ? map.get(key) : null
    },
    setItem(key, value) {
      map.set(key, String(value))
    },
    raw(key) {
      return map.has(key) ? map.get(key) : null
    },
  }
}

test('存储 key 固定：bio.gumball.enabled', () => {
  assert.equal(GUMBALL_ENABLED_STORAGE_KEY, 'bio.gumball.enabled')
  const storage = memoryStorage()
  assert.equal(writeGumballEnabled(storage, false).ok, true)
  assert.equal(storage.raw(GUMBALL_ENABLED_STORAGE_KEY), 'false')
  assert.equal(writeGumballEnabled(storage, true).ok, true)
  assert.equal(storage.raw(GUMBALL_ENABLED_STORAGE_KEY), 'true')
})

test('读取：默认开；明确 false/0/off 才关；坏值回到默认开', () => {
  assert.equal(readGumballEnabled(null), true)
  assert.equal(readGumballEnabled(memoryStorage()), true)
  for (const raw of ['', '   ', 'true', 'TRUE', '1', 'yes', 'garbage', 'null', 'undefined']) {
    assert.equal(
      readGumballEnabled(memoryStorage({ [GUMBALL_ENABLED_STORAGE_KEY]: raw })),
      true,
      `raw=${JSON.stringify(raw)}`,
    )
  }
  for (const raw of ['false', 'FALSE', '0', 'off', '  false  ']) {
    assert.equal(
      readGumballEnabled(memoryStorage({ [GUMBALL_ENABLED_STORAGE_KEY]: raw })),
      false,
      `raw=${JSON.stringify(raw)}`,
    )
  }
})

test('读取：getItem 抛错（隐私模式）按默认开，不抛异常', () => {
  const broken = {
    getItem() {
      throw new Error('SecurityError')
    },
    setItem() {},
  }
  assert.equal(readGumballEnabled(broken), true)
})

test('写入：不可用 / 抛错时返回 ok:false + 可读原因，不抛异常', () => {
  assert.equal(writeGumballEnabled(null, false).ok, false)
  const broken = {
    getItem() {
      return null
    },
    setItem() {
      throw new Error('QuotaExceededError')
    },
  }
  const result = writeGumballEnabled(broken, true)
  assert.equal(result.ok, false)
  assert.equal(result.enabled, true)
  assert.match(result.message, /保存 Gumball 开关失败/)
})

test('resolveGumballStorage：显式注入优先；坏对象不通过校验', () => {
  const injected = memoryStorage()
  assert.equal(resolveGumballStorage(injected), injected)
  const fallback = resolveGumballStorage({ getItem() {} })
  assert.notEqual(fallback, injected)
  assert.ok(fallback === null || typeof fallback.getItem === 'function')
})

test('状态机：默认开；set 只在变化时通知；toggle 双向且可退订', () => {
  const state = createGumballState()
  assert.deepEqual(state.get(), { enabled: true })
  const seen = []
  const unsubscribe = state.subscribe((value) => seen.push(value.enabled))
  assert.deepEqual(state.setEnabled(true), { enabled: true })
  assert.deepEqual(seen, [], '同值不通知')
  assert.deepEqual(state.setEnabled(false), { enabled: false })
  assert.deepEqual(seen, [false])
  assert.deepEqual(state.toggle(), { enabled: true })
  assert.deepEqual(seen, [false, true])
  unsubscribe()
  state.setEnabled(false)
  assert.deepEqual(seen, [false, true], '退订后不再收到通知')
})

test('状态机：订阅者抛错不打断后续订阅者，也不让写入失败', () => {
  const state = createGumballState(false)
  const seen = []
  state.subscribe(() => {
    throw new Error('订阅者坏了')
  })
  state.subscribe((value) => seen.push(value.enabled))
  assert.deepEqual(state.setEnabled(true), { enabled: true })
  assert.deepEqual(seen, [true])
})

test('状态栏文案：开/关，非 true 一律关', () => {
  assert.equal(formatGumballState(true), 'Gumball：开')
  assert.equal(formatGumballState(false), 'Gumball：关')
  assert.equal(formatGumballState(undefined), 'Gumball：关')
})
