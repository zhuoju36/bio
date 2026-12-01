/**
 * 界面语言持久化（`bio-ui/src/i18n.ts`）的单元测试。
 *
 * 钉住三件事：
 *
 *  1. **合法值原样读回**，非法值（拼错的 locale、空串、旧版本写坏的值）
 *     回退 `zh-CN`——启动路径不能因为一个坏存储值崩掉；
 *  2. **写入与读取用同一个 key**，且 `setLocale` 真的换了语言；
 *  3. **存储不可用**（隐私模式 / Node 里没有 localStorage）时降级为内存默认，
 *     读不抛、写不抛。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { getLocale, setLocale } from '@building-in-one/bio-i18n'

import {
  LOCALE_STORAGE_KEY,
  applyStoredLocale,
  readStoredLocale,
  writeStoredLocale,
} from './i18n.ts'
import type { LocaleStore } from './i18n.ts'

/** 内存替身：故意不实现 localStorage 的其它方法，钉住"只用 getItem/setItem"。 */
function createStore(initial?: Record<string, string>): LocaleStore & {
  readonly values: Map<string, string>
} {
  const values = new Map(Object.entries(initial ?? {}))
  return {
    values,
    getItem(key) {
      return values.get(key) ?? null
    },
    setItem(key, value) {
      values.set(key, value)
    },
  }
}

test('readStoredLocale：合法值原样返回', () => {
  assert.equal(readStoredLocale(createStore({ [LOCALE_STORAGE_KEY]: 'en-US' })), 'en-US')
  assert.equal(readStoredLocale(createStore({ [LOCALE_STORAGE_KEY]: 'zh-CN' })), 'zh-CN')
})

test('readStoredLocale：缺失 / 非法 / 空串一律回退 zh-CN（不漏成 key 界面）', () => {
  const cases = [undefined, '', 'en', 'en_US', 'EN-us', ' english ', 'fr-FR']
  for (const raw of cases) {
    const store = createStore(raw === undefined ? {} : { [LOCALE_STORAGE_KEY]: raw })
    assert.equal(readStoredLocale(store), 'zh-CN', `「${String(raw)}」应回退中文`)
  }
})

test('readStoredLocale：storage 抛错（隐私模式）时回退，不把异常抛给启动路径', () => {
  const broken: LocaleStore = {
    getItem() {
      throw new Error('SecurityError')
    },
    setItem() {
      throw new Error('SecurityError')
    },
  }
  assert.equal(readStoredLocale(broken), 'zh-CN')
})

test('writeStoredLocale 与 readStoredLocale 用同一个 key；非法写入抛 TypeError', () => {
  const store = createStore()
  writeStoredLocale('en-US', store)
  assert.equal(store.values.get(LOCALE_STORAGE_KEY), 'en-US')
  assert.equal(readStoredLocale(store), 'en-US')

  assert.throws(
    // 断言安全：`as never` 只用于把非法 JS 值喂给运行时校验，
    // 类型层面本来就不允许——这里要测的正是"JS 绕过类型时的行为"。
    () => writeStoredLocale('en' as never, store),
    /不支持的 locale/,
  )
})

test('applyStoredLocale：读取并 setLocale；返回最终生效值', () => {
  const store = createStore({ [LOCALE_STORAGE_KEY]: 'en-US' })
  try {
    const applied = applyStoredLocale(store)
    assert.equal(applied, 'en-US')
    assert.equal(getLocale(), 'en-US')
  } finally {
    setLocale('zh-CN')
  }
})

test('applyStoredLocale：存储里是坏值时按默认中文启动', () => {
  const store = createStore({ [LOCALE_STORAGE_KEY]: 'zh-Hans' })
  try {
    assert.equal(applyStoredLocale(store), 'zh-CN')
    assert.equal(getLocale(), 'zh-CN')
  } finally {
    setLocale('zh-CN')
  }
})
