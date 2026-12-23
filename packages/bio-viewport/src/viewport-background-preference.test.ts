/**
 * 视口背景偏好契约测试（Node，无浏览器）。
 *
 * 覆盖：取值校验/规范化/非法回退、存储读写与抛错、首次订阅回调、同页写入
 * 通知、window 事件 detail、跨标签页 `storage` 同步、无 window 环境不崩、
 * 以及 tone 的亮度判定。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  VIEWPORT_BACKGROUND_EVENT,
  VIEWPORT_BACKGROUND_STORAGE_KEY,
  isViewportBackgroundHex,
  normalizeViewportBackgroundPreference,
  readViewportBackgroundPreference,
  subscribeViewportBackgroundPreference,
  viewportBackgroundTone,
  writeViewportBackgroundPreference,
} from './viewport-background-preference.ts'

/** 与 localStorage 同形状的内存替身。 */
function createMemoryStore(initial: Record<string, string> = {}) {
  const values = new Map<string, string>(Object.entries(initial))
  return {
    values,
    getItem(key: string): string | null {
      return values.get(key) ?? null
    },
    setItem(key: string, value: string): void {
      values.set(key, value)
    },
  }
}

type FakeListener = (event: unknown) => void

/** 只实现本模块用到的 add/remove/dispatch 的 window 替身。 */
function createFakeWindow() {
  const listeners = new Map<string, Set<FakeListener>>()
  const dispatched: { type: string; detail?: unknown }[] = []
  return {
    listeners,
    dispatched,
    addEventListener(type: string, listener: FakeListener): void {
      let set = listeners.get(type)
      if (set === undefined) {
        set = new Set()
        listeners.set(type, set)
      }
      set.add(listener)
    },
    removeEventListener(type: string, listener: FakeListener): void {
      listeners.get(type)?.delete(listener)
    },
    dispatchEvent(event: unknown): boolean {
      const record = event as { type?: unknown; detail?: unknown }
      dispatched.push({
        type: String(record.type ?? ''),
        ...(record.detail === undefined ? {} : { detail: record.detail }),
      })
      return true
    },
  }
}

/** 改写全局 window/localStorage 并在结束时恢复，避免测试互相污染。 */
const globals = globalThis as unknown as {
  window?: unknown
  localStorage?: unknown
}

function setGlobals(windowValue: unknown, localStorageValue: unknown): () => void {
  const previousWindow = globals.window
  const previousStorage = globals.localStorage
  globals.window = windowValue
  globals.localStorage = localStorageValue
  return () => {
    if (previousWindow === undefined) delete globals.window
    else globals.window = previousWindow
    if (previousStorage === undefined) delete globals.localStorage
    else globals.localStorage = previousStorage
  }
}

test('isViewportBackgroundHex：只接受六位十六进制', () => {
  assert.equal(isViewportBackgroundHex('#aBcDeF'), true)
  assert.equal(isViewportBackgroundHex('#000000'), true)
  assert.equal(isViewportBackgroundHex('#fff'), false)
  assert.equal(isViewportBackgroundHex('aabbcc'), false)
  assert.equal(isViewportBackgroundHex('#12345'), false)
  assert.equal(isViewportBackgroundHex('#1234567'), false)
  assert.equal(isViewportBackgroundHex('red'), false)
  assert.equal(isViewportBackgroundHex(null), false)
  assert.equal(isViewportBackgroundHex(0xaabbcc), false)
})

test('normalize：小写化、去空白，非法值回退 default', () => {
  assert.equal(normalizeViewportBackgroundPreference('#AABBCC'), '#aabbcc')
  assert.equal(normalizeViewportBackgroundPreference('  #aAbBcC  '), '#aabbcc')
  assert.equal(normalizeViewportBackgroundPreference('default'), 'default')
  assert.equal(normalizeViewportBackgroundPreference(' DEFAULT '), 'default')
  for (const invalid of [null, undefined, 42, {}, [], '', '#fff', 'red', '#gg0000', 'default#000000']) {
    assert.equal(
      normalizeViewportBackgroundPreference(invalid),
      'default',
      `非法值 ${String(invalid)} 必须回退 default`,
    )
  }
})

test('read：缺失/非法/读取抛错都回退 default，显式 store 优先', () => {
  assert.equal(readViewportBackgroundPreference(createMemoryStore()), 'default')
  assert.equal(
    readViewportBackgroundPreference(createMemoryStore({ [VIEWPORT_BACKGROUND_STORAGE_KEY]: '#AABBCC' })),
    '#aabbcc',
  )
  assert.equal(
    readViewportBackgroundPreference(createMemoryStore({ [VIEWPORT_BACKGROUND_STORAGE_KEY]: 'not-a-color' })),
    'default',
  )
  const broken = {
    getItem(): string | null {
      throw new Error('storage disabled')
    },
  }
  assert.equal(readViewportBackgroundPreference(broken), 'default')
})

test('read：无 store 且无 localStorage 时不崩', () => {
  const restore = setGlobals(undefined, undefined)
  try {
    assert.equal(readViewportBackgroundPreference(), 'default')
  } finally {
    restore()
  }
})

test('write：规范化后落存储，非法输入按 default 存储', () => {
  const store = createMemoryStore()
  writeViewportBackgroundPreference('#AABBCC', store)
  assert.equal(store.getItem(VIEWPORT_BACKGROUND_STORAGE_KEY), '#aabbcc')
  writeViewportBackgroundPreference('default', store)
  assert.equal(store.getItem(VIEWPORT_BACKGROUND_STORAGE_KEY), 'default')
  // `#${string}` 这个类型放行任意后缀，运行时仍必须校验；非法值不能写脏数据。
  writeViewportBackgroundPreference('#fff', store)
  assert.equal(store.getItem(VIEWPORT_BACKGROUND_STORAGE_KEY), 'default')
})

test('subscribe：首次立即回调当前值；write 通知本地订阅者并派发 window 事件', () => {
  const fakeWindow = createFakeWindow()
  const store = createMemoryStore({ [VIEWPORT_BACKGROUND_STORAGE_KEY]: '#112233' })
  const restore = setGlobals(fakeWindow, store)
  let unsubscribe: (() => void) | null = null
  try {
    const seen: string[] = []
    unsubscribe = subscribeViewportBackgroundPreference((preference) => seen.push(preference))
    assert.deepEqual(seen, ['#112233'], '订阅时必须立即收到当前值')

    writeViewportBackgroundPreference('#FFAA00', store)
    assert.deepEqual(seen, ['#112233', '#ffaa00'])

    const event = fakeWindow.dispatched.find((item) => item.type === VIEWPORT_BACKGROUND_EVENT)
    assert.ok(event !== undefined, 'write 必须在 window 上派发变化事件')
    assert.deepEqual(event?.detail, { preference: '#ffaa00' })

    // 同一值重复写入仍会通知（设置页失焦重渲染的幂等由应用层控制；偏好层不做假设）。
    writeViewportBackgroundPreference('#ffaa00', store)
    assert.equal(seen.length, 3)
  } finally {
    unsubscribe?.()
    restore()
  }
})

test('subscribe：storage 事件把其它标签页的改动同步过来，注销后摘监听', () => {
  const fakeWindow = createFakeWindow()
  const store = createMemoryStore()
  const restore = setGlobals(fakeWindow, store)
  let unsubscribe: (() => void) | null = null
  try {
    const seen: string[] = []
    unsubscribe = subscribeViewportBackgroundPreference((preference) => seen.push(preference))
    const listeners = fakeWindow.listeners.get('storage')
    assert.equal(listeners?.size ?? 0, 1, '首次订阅必须挂 storage 监听')

    for (const listener of [...(listeners ?? [])]) {
      listener({ key: VIEWPORT_BACKGROUND_STORAGE_KEY, newValue: '#00FF00' })
    }
    assert.equal(seen.at(-1), '#00ff00')

    // 其它 key 的改动不影响视口。
    for (const listener of [...(listeners ?? [])]) {
      listener({ key: 'bio-ui.theme.v1', newValue: 'light' })
    }
    assert.equal(seen.at(-1), '#00ff00')

    // clear() 时 key 为 null，偏好回到 default。
    for (const listener of [...(listeners ?? [])]) {
      listener({ key: null, newValue: null })
    }
    assert.equal(seen.at(-1), 'default')

    unsubscribe()
    unsubscribe = null
    assert.equal(fakeWindow.listeners.get('storage')?.size ?? 0, 0, '无订阅者后必须摘掉监听')
  } finally {
    unsubscribe?.()
    restore()
  }
})

test('subscribe：无 window 环境首次回调 + write 通知都不崩', () => {
  const restore = setGlobals(undefined, createMemoryStore())
  let unsubscribe: (() => void) | null = null
  try {
    const seen: string[] = []
    unsubscribe = subscribeViewportBackgroundPreference((preference) => seen.push(preference))
    writeViewportBackgroundPreference('#123456')
    assert.deepEqual(seen, ['default', '#123456'])
  } finally {
    unsubscribe?.()
    restore()
  }
})

test('viewportBackgroundTone：按相对亮度判定深浅，非法颜色回退 dark', () => {
  assert.equal(viewportBackgroundTone('#ffffff'), 'light')
  assert.equal(viewportBackgroundTone('#F0F0F0'), 'light')
  assert.equal(viewportBackgroundTone('#eef2f6'), 'light')
  assert.equal(viewportBackgroundTone('#808080'), 'light', '中灰用深字更清楚')
  assert.equal(viewportBackgroundTone('#0b1015'), 'dark')
  assert.equal(viewportBackgroundTone('#0d1218'), 'dark')
  assert.equal(viewportBackgroundTone('#000000'), 'dark')
  assert.equal(viewportBackgroundTone('#333333'), 'dark')
  assert.equal(viewportBackgroundTone('#fff'), 'light', '三位简写容错')
  assert.equal(viewportBackgroundTone('#  FFFFFF  '), 'light')
  // 非法输入不抛异常，回退深色画板（历史默认）。
  for (const invalid of ['', 'red', 'default', '#12', 'rgb(255,255,255)', '#gggggg']) {
    assert.equal(viewportBackgroundTone(invalid), 'dark', `非法颜色 ${invalid} 必须回退 dark`)
  }
})
