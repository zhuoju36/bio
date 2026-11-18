import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { createFileStore } from './file-store.ts'

async function withDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'bio-settings-'))
  try {
    await run(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

test('文件存储：写入后可读回', async () => {
  await withDir(async (dir) => {
    const store = createFileStore(dir)
    await store.write('bio-cad', { inkLayer: '梁' })
    assert.deepEqual(await store.read('bio-cad'), { inkLayer: '梁' })
  })
})

test('文件存储：未写过的命名空间返回 undefined', async () => {
  await withDir(async (dir) => {
    const store = createFileStore(dir)
    assert.equal(await store.read('没写过'), undefined)
  })
})

test('文件存储：remove 后回到 undefined', async () => {
  await withDir(async (dir) => {
    const store = createFileStore(dir)
    await store.write('x', { a: 1 })
    await store.remove('x')
    assert.equal(await store.read('x'), undefined)
  })
})

test('文件存储：容器名（含点）被正确落成文件名', async () => {
  await withDir(async (dir) => {
    const store = createFileStore(dir)
    await store.write('bio-struct-from-draft', { levels: 5 })
    const text = await readFile(join(dir, 'settings', 'bio-struct-from-draft.json'), 'utf8')
    assert.match(text, /"levels": 5/)
  })
})

test('文件存储：拒绝含路径穿越字符的命名空间', async () => {
  await withDir(async (dir) => {
    const store = createFileStore(dir)
    await assert.rejects(() => store.write('../逃逸', {}), /不安全的字符/)
  })
})

test('文件存储：写入不留临时文件', async () => {
  await withDir(async (dir) => {
    const store = createFileStore(dir)
    await store.write('x', { a: 1 })
    const { readdir } = await import('node:fs/promises')
    const files = await readdir(join(dir, 'settings'))
    assert.deepEqual(files, ['x.json'], '不应残留 .tmp')
  })
})
