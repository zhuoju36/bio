/**
 * 最近文件纯逻辑测试（M3）。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  RECENT_FILES_KEY,
  RECENT_FILES_LIMIT,
  addRecentFile,
  clearRecentFiles,
  invalidRecentPaths,
  normalizeRecentEntry,
  normalizeRecentFiles,
  readRecentFiles,
  recentFileKey,
  removeRecentFile,
} from '../public/recent-files.js'

class MemoryStorage {
  readonly map = new Map<string, string>()
  getItem(key: string): string | null {
    return this.map.has(key) ? this.map.get(key)! : null
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value)
  }
  removeItem(key: string): void {
    this.map.delete(key)
  }
}

test('normalizeRecentEntry：只接受绝对路径，name / at 归一化', () => {
  assert.equal(normalizeRecentEntry(null), null)
  assert.equal(normalizeRecentEntry({ kind: 'path', path: 'relative/a.json' }), null)
  assert.equal(normalizeRecentEntry({ kind: 'upload', path: '/a.json' }), null)
  assert.deepEqual(normalizeRecentEntry({ kind: 'path', path: ' /a/b.json ' }), {
    kind: 'path',
    path: '/a/b.json',
    name: 'b.json',
    at: 0,
  })
  assert.deepEqual(
    normalizeRecentEntry({ kind: 'path', path: 'C:\\data\\x.json', name: ' 项目 ', at: 12 }),
    { kind: 'path', path: 'C:\\data\\x.json', name: '项目', at: 12 },
  )
})

test('normalizeRecentFiles：丢弃畸形条目、按路径去重、截断上限', () => {
  const raw = [
    { kind: 'path', path: '/a.json', name: 'a' },
    { kind: 'path', path: '/a.json', name: '重复' },
    { kind: 'path', path: 'bad' },
    null,
    { kind: 'path', path: '/b.json' },
  ]
  const out = normalizeRecentFiles(raw)
  assert.deepEqual(
    out.map((item) => item.path),
    ['/a.json', '/b.json'],
  )
  const many = Array.from({ length: RECENT_FILES_LIMIT + 5 }, (_, index) => ({
    kind: 'path',
    path: `/p/${index}.json`,
  }))
  assert.equal(normalizeRecentFiles(many).length, RECENT_FILES_LIMIT)
})

test('addRecentFile：去重移到最前、上限、缺省 at', () => {
  const storage = new MemoryStorage()
  addRecentFile(storage, { kind: 'path', path: '/a.json' }, 1)
  addRecentFile(storage, { kind: 'path', path: '/b.json' }, 2)
  let list = addRecentFile(storage, { kind: 'path', path: '/a.json' }, 3)
  assert.deepEqual(
    list.map((item) => item.path),
    ['/a.json', '/b.json'],
  )
  assert.equal(list[0]!.at, 3)
  assert.equal(JSON.parse(storage.getItem(RECENT_FILES_KEY)!) instanceof Array, true)
  for (let index = 0; index < RECENT_FILES_LIMIT + 5; index++) {
    list = addRecentFile(storage, { kind: 'path', path: `/n/${index}.json` }, 10 + index)
  }
  assert.equal(list.length, RECENT_FILES_LIMIT)
  assert.equal(list[0]!.path, `/n/${RECENT_FILES_LIMIT + 4}.json`)
  assert.equal(storage.map.has(RECENT_FILES_KEY), true)
})

test('损坏 JSON / 非法存储：读取空表且不抛', () => {
  const storage = new MemoryStorage()
  storage.setItem(RECENT_FILES_KEY, '{bad')
  assert.deepEqual(readRecentFiles(storage), [])
  assert.deepEqual(readRecentFiles(null), [])
  const thrower = {
    getItem() {
      throw new Error('blocked')
    },
    setItem() {
      throw new Error('quota')
    },
  }
  assert.deepEqual(readRecentFiles(thrower as never), [])
  assert.deepEqual(addRecentFile(thrower as never, { kind: 'path', path: '/a.json' }, 1), [
    { kind: 'path', path: '/a.json', name: 'a.json', at: 1 },
  ])
})

test('remove / clear：按 key 或路径移除', () => {
  const storage = new MemoryStorage()
  addRecentFile(storage, { kind: 'path', path: '/a.json' }, 1)
  addRecentFile(storage, { kind: 'path', path: '/b.json' }, 2)
  assert.equal(recentFileKey({ kind: 'path', path: '/a.json' }), 'path:/a.json')
  let list = removeRecentFile(storage, '/a.json')
  assert.deepEqual(
    list.map((item) => item.path),
    ['/b.json'],
  )
  list = removeRecentFile(storage, recentFileKey({ kind: 'path', path: '/b.json' }))
  assert.deepEqual(list, [])
  addRecentFile(storage, { kind: 'path', path: '/c.json' }, 3)
  assert.deepEqual(clearRecentFiles(storage), [])
  assert.deepEqual(readRecentFiles(storage), [])
})

test('失效路径：按服务端结果列出，结果缺失不误判', () => {
  const entries = [
    { kind: 'path', path: '/a.json' },
    { kind: 'path', path: '/b.json' },
    { kind: 'path', path: '/c.json' },
  ]
  assert.deepEqual(
    invalidRecentPaths(entries, [
      { path: '/a.json', valid: true },
      { path: '/b.json', valid: false },
    ]),
    ['/b.json', '/c.json'],
  )
  assert.deepEqual(invalidRecentPaths(entries, undefined), [])
})
