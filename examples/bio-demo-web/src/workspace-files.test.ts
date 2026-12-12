/**
 * 工作区列目录的边界测试。
 *
 * 用 mkdtemp 造**真实**目录树：安全判定必须靠 `realpath` 而不是字符串规则，
 * 所以符号链接逃逸只能用真链接来测，替身测不出来。
 */

import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import {
  WORKSPACE_FILES_MAX_ENTRIES,
  WorkspaceFilesError,
  listWorkspaceDirectory,
} from './workspace-files.ts'
import { DIRECTORY_LINK_TYPE } from './test-platform.ts'

/** 造一个测试根目录；结束时由调用方 rm。 */
async function makeRoot(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'bio-workspace-files-'))
}

/** 断言异常是对外契约里的 `WorkspaceFilesError`，并返回它。 */
async function rejectionOf(promise: Promise<unknown>): Promise<WorkspaceFilesError> {
  try {
    await promise
  } catch (error) {
    assert.ok(error instanceof WorkspaceFilesError, `应抛 WorkspaceFilesError，实际：${String(error)}`)
    return error
  }
  assert.fail('预期抛错，但调用成功返回了')
}

test('列根目录：目录在前、同类按名字、大小与 mtime 来自 lstat', async () => {
  const root = await makeRoot()
  try {
    await mkdir(join(root, 'zeta'))
    await mkdir(join(root, 'alpha'))
    await writeFile(join(root, 'b.txt'), Buffer.alloc(1536))
    await writeFile(join(root, 'a.txt'), '')
    // 固定 mtime（UTC 秒级），断言用毫秒容差 1s，避免文件系统精度差异。
    const when = new Date('2024-01-02T03:04:05.000Z')
    await utimes(join(root, 'b.txt'), when, when)

    const listing = await listWorkspaceDirectory({ root })

    assert.equal(listing.root, root)
    assert.equal(listing.path, '')
    assert.equal(listing.truncated, false)
    assert.deepEqual(
      listing.entries.map((entry) => entry.name),
      ['alpha', 'zeta', 'a.txt', 'b.txt'],
      '两个目录按名字在前，文件按名字在后',
    )
    assert.deepEqual(
      listing.entries.map((entry) => entry.kind),
      ['dir', 'dir', 'file', 'file'],
    )

    const b = listing.entries.find((entry) => entry.name === 'b.txt')
    assert.ok(b !== undefined)
    assert.equal(b.size, 1536)
    assert.ok(Math.abs(b.mtimeMs - when.getTime()) < 1000, `mtime 应接近写入值，实际 ${b.mtimeMs}`)

    const a = listing.entries.find((entry) => entry.name === 'a.txt')
    assert.ok(a !== undefined)
    assert.equal(a.size, 0)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('列子目录：path 原样规范化，空目录返回空数组', async () => {
  const root = await makeRoot()
  try {
    await mkdir(join(root, 'sub', 'nested'), { recursive: true })
    await writeFile(join(root, 'sub', 'x.bin'), Buffer.alloc(3))
    const listing = await listWorkspaceDirectory({ root, path: './sub/' })
    assert.equal(listing.path, 'sub')
    assert.deepEqual(
      listing.entries.map((entry) => [entry.name, entry.kind, entry.size]),
      [
        ['nested', 'dir', listing.entries[0]?.size ?? -1],
        ['x.bin', 'file', 3],
      ],
    )

    const empty = await listWorkspaceDirectory({ root, path: 'sub/nested' })
    assert.deepEqual(empty.entries, [])
    assert.equal(empty.path, 'sub/nested')
    assert.equal(empty.truncated, false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('绝对路径与 .. 逃逸被拒（workspace-path-outside / 400）', async () => {
  const root = await makeRoot()
  try {
    for (const path of ['/etc', '/', '..', '../', 'sub/../../etc', 'sub/../..']) {
      const error = await rejectionOf(listWorkspaceDirectory({ root, path }))
      assert.equal(error.code, 'workspace-path-outside', `path=${path}`)
      assert.equal(error.status, 400, `path=${path}`)
      assert.match(error.message, /绝对路径|逃出工作区/)
    }

    // `sub/..` 规范化成 `.`：仍在 root 内，不是逃逸，应正常返回根目录。
    await mkdir(join(root, 'sub'))
    const inner = await listWorkspaceDirectory({ root, path: 'sub/..' })
    assert.equal(inner.path, '')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('空字节被拒（workspace-path-outside）', async () => {
  const root = await makeRoot()
  try {
    const error = await rejectionOf(listWorkspaceDirectory({ root, path: 'a\0b' }))
    assert.equal(error.code, 'workspace-path-outside')
    assert.match(error.message, /空字节/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('符号链接指向 root 外被拒（realpath 逃逸）', async () => {
  const root = await makeRoot()
  const outside = await makeRoot()
  try {
    await writeFile(join(outside, 'secret.txt'), 'secret')
    // 目录软链：Windows 上是 junction（创建不需要特权），Node 侧语义与 POSIX 目录软链一致。
    await symlink(outside, join(root, 'escape'), DIRECTORY_LINK_TYPE)
    // 正常软链接本身出现在列表里时只记为 other，不跟随。
    const listing = await listWorkspaceDirectory({ root })
    const escape = listing.entries.find((entry) => entry.name === 'escape')
    assert.ok(escape !== undefined)
    assert.equal(escape.kind, 'other', '符号链接不跟随，不能当文件夹展开')

    const error = await rejectionOf(listWorkspaceDirectory({ root, path: 'escape' }))
    assert.equal(error.code, 'workspace-path-outside')
    assert.equal(error.status, 400)
    assert.match(error.message, /符号链接|逃出/)
  } finally {
    await rm(root, { recursive: true, force: true })
    await rm(outside, { recursive: true, force: true })
  }
})

test('文件路径当目录 → workspace-not-directory / 404', async () => {
  const root = await makeRoot()
  try {
    await writeFile(join(root, 'a.txt'), 'hello')
    const error = await rejectionOf(listWorkspaceDirectory({ root, path: 'a.txt' }))
    assert.equal(error.code, 'workspace-not-directory')
    assert.equal(error.status, 404)
    assert.match(error.message, /不是目录/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('不存在的路径 → workspace-read-failed / 可读原因 / 404', async () => {
  const root = await makeRoot()
  try {
    const error = await rejectionOf(listWorkspaceDirectory({ root, path: 'missing/child' }))
    assert.equal(error.code, 'workspace-read-failed')
    assert.equal(error.status, 404)
    assert.match(error.message, /不存在/)
    assert.match(error.message, /missing\/child/)

    const rootMissing = await rejectionOf(
      listWorkspaceDirectory({ root: join(root, 'no-such-root') }),
    )
    assert.equal(rootMissing.code, 'workspace-read-failed')
    assert.match(rootMissing.message, /不存在/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test(`超过 ${WORKSPACE_FILES_MAX_ENTRIES} 项：截断为前 ${WORKSPACE_FILES_MAX_ENTRIES} 项且 truncated=true`, async () => {
  const root = await makeRoot()
  try {
    const total = WORKSPACE_FILES_MAX_ENTRIES + 1
    await Promise.all(
      Array.from({ length: total }, (_, index) =>
        writeFile(join(root, `f${String(index).padStart(3, '0')}.txt`), ''),
      ),
    )
    const listing = await listWorkspaceDirectory({ root })
    assert.equal(listing.truncated, true)
    assert.equal(listing.entries.length, WORKSPACE_FILES_MAX_ENTRIES)
    assert.equal(listing.entries[0]?.name, 'f000.txt')
    assert.equal(listing.entries.at(-1)?.name, 'f499.txt')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
