/**
 * `IfcLinkRegistry` 单测：多链接记录 + 懒打开会话 + LRU。
 *
 * 走真实解析链路（fixture + web-ifc WASM），钉住四件事：
 *  1. `add()` 的探测字段（size / mtime / sha256 回填 / summary）；
 *  2. 同路径重复导入幂等、冲突元数据回 `ifc-link-duplicate`；
 *  3. 打开失败不落地记录（缺失文件 / 非 IFC）；
 *  4. 活跃会话超上限时按 LRU 关闭，但记录保留、再访问能重开。
 */

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { IfcLinkRegistry } from './links.ts'
import { IfcApiError } from './service.ts'

const FIXTURE_PATH = fileURLToPath(
  new URL('../../bio-ifc-webifc/test/fixtures/minimal-IFC4.ifc', import.meta.url),
)

/** 断言错误 code；测试里只关心稳定机器码。 */
function hasCode(code: string): (error: unknown) => boolean {
  return (error: unknown) => error instanceof IfcApiError && error.code === code
}

/** 静默会话 + 临时缓存目录（用于验证 sha256 回填）。 */
function createRegistry(options: {
  readonly maxActiveSessions?: number
  readonly cacheDir: string | false
}): IfcLinkRegistry {
  return new IfcLinkRegistry({
    ...(options.maxActiveSessions === undefined
      ? {}
      : { maxActiveSessions: options.maxActiveSessions }),
    serviceOptions: { log: () => {}, workerLog: false, cacheDir: options.cacheDir },
  })
}

test('add/list/get/remove：探测 size/mtime，回填 sha256 与 summary', async () => {
  const cacheDir = mkdtempSync(join(tmpdir(), 'bio-ifc-links-cache-'))
  const registry = createRegistry({ cacheDir })
  try {
    const record = await registry.add(FIXTURE_PATH, {
      discipline: 'arch',
      displayName: '建筑',
    })
    assert.equal(record.id, 'lnk-1')
    assert.equal(record.path, FIXTURE_PATH)
    assert.equal(record.displayName, '建筑')
    assert.equal(record.discipline, 'arch')
    assert.equal(record.size, readFileSync(FIXTURE_PATH).byteLength)
    assert.ok(record.mtimeMs > 0)
    // 哈希复用 Worker 为磁盘缓存算的那一遍，注册表不重复算。
    const expected = createHash('sha256').update(readFileSync(FIXTURE_PATH)).digest('hex')
    assert.equal(record.sha256, expected)
    assert.equal(record.summary?.schema, 'IFC4')
    assert.equal(record.summary?.elementCount, 1)

    assert.deepEqual(registry.list().map((item) => item.id), ['lnk-1'])
    assert.equal(registry.get('lnk-1')?.displayName, '建筑')
    assert.equal(registry.get('lnk-404'), undefined)
    assert.equal(registry.activeSessionCount, 1)

    assert.equal(registry.remove('lnk-1'), 'lnk-1')
    assert.equal(registry.get('lnk-1'), undefined)
    assert.equal(registry.list().length, 0)
    assert.equal(registry.activeSessionCount, 0)
    assert.throws(() => registry.remove('lnk-1'), hasCode('ifc-link-not-found'))
  } finally {
    registry.closeAll()
    rmSync(cacheDir, { recursive: true, force: true })
  }
})

test('同一路径重复导入：幂等返回已有记录；冲突元数据回 ifc-link-duplicate', async () => {
  const registry = createRegistry({ cacheDir: false })
  try {
    const first = await registry.add(FIXTURE_PATH)
    assert.equal(first.discipline, 'other')
    // 默认显示名取文件名。
    assert.equal(first.displayName, 'minimal-IFC4.ifc')
    // 完全相同的重复导入不新建（并发/重试都安全）。
    const second = await registry.add(FIXTURE_PATH)
    assert.equal(second.id, first.id)
    assert.equal(registry.list().length, 1)
    assert.equal(registry.activeSessionCount, 1)

    await assert.rejects(
      registry.add(FIXTURE_PATH, { discipline: 'mep' }),
      hasCode('ifc-link-duplicate'),
    )
    await assert.rejects(
      registry.add(FIXTURE_PATH, { displayName: '另一个名字' }),
      hasCode('ifc-link-duplicate'),
    )
    assert.equal(registry.list().length, 1)
  } finally {
    registry.closeAll()
  }
})

test('不同路径的同一份文件是两条链接（拷贝/工作副本是正常用法）', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bio-ifc-links-copy-'))
  const registry = createRegistry({ cacheDir: false })
  try {
    const copy = join(dir, '建筑副本.ifc')
    copyFileSync(FIXTURE_PATH, copy)
    const first = await registry.add(FIXTURE_PATH)
    const second = await registry.add(copy)
    assert.notEqual(first.id, second.id)
    assert.deepEqual(registry.list().map((item) => item.id), ['lnk-1', 'lnk-2'])
    assert.equal(second.displayName, '建筑副本.ifc')
  } finally {
    registry.closeAll()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('缺失文件 / 非 IFC：ifc-link-open-failed，且不留下记录或会话', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bio-ifc-links-bad-'))
  const registry = createRegistry({ cacheDir: false })
  try {
    await assert.rejects(
      registry.add(join(dir, 'missing.ifc')),
      hasCode('ifc-link-open-failed'),
    )
    assert.equal(registry.list().length, 0)
    assert.equal(registry.activeSessionCount, 0)

    const bad = join(dir, 'bad.ifc')
    writeFileSync(bad, '这不是 IFC 文件', 'utf8')
    await assert.rejects(registry.add(bad), hasCode('ifc-link-open-failed'))
    assert.equal(registry.list().length, 0)
    assert.equal(registry.activeSessionCount, 0)

    // 目录不是文件：同样是可读的导入失败。
    await assert.rejects(registry.add(dir), hasCode('ifc-link-open-failed'))
  } finally {
    registry.closeAll()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('LRU：超过上限关闭最久未用的会话，记录保留，再访问重开', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bio-ifc-links-lru-'))
  const registry = createRegistry({ maxActiveSessions: 2, cacheDir: false })
  try {
    const pathA = join(dir, 'a.ifc')
    const pathB = join(dir, 'b.ifc')
    const pathC = join(dir, 'c.ifc')
    for (const path of [pathA, pathB, pathC]) copyFileSync(FIXTURE_PATH, path)

    const a = await registry.add(pathA)
    const sessionA = await registry.session(a.id)
    const firstSessionId = sessionA.sessionId
    assert.ok(firstSessionId !== undefined)
    assert.equal(registry.activeSessionCount, 1)

    const b = await registry.add(pathB)
    const c = await registry.add(pathC)
    assert.deepEqual(registry.list().map((item) => item.id), [a.id, b.id, c.id])
    assert.equal(registry.activeSessionCount, 2, '三条链接最多保持两个会话')

    // a 是最久未用的，已被回收；再访问要重新解析 → 新 sessionId。
    const reopened = await registry.session(a.id)
    assert.ok(reopened.sessionId !== undefined)
    assert.notEqual(reopened.sessionId, firstSessionId)
    assert.equal(registry.activeSessionCount, 2)

    // 第二次访问命中同一个会话（不会每次读都重开）。
    const again = await registry.session(a.id)
    assert.equal(again.sessionId, reopened.sessionId)
    assert.equal(registry.activeSessionCount, 2)
  } finally {
    registry.closeAll()
  }
  // closeAll 幂等；关闭后记录也不在了。
  assert.equal(registry.activeSessionCount, 0)
  assert.equal(registry.list().length, 0)
  registry.closeAll()
  rmSync(dir, { recursive: true, force: true })
})

test('文件在 LRU 回收期间变化：重开后 size/mtime/summary 跟着磁盘刷新', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bio-ifc-links-refresh-'))
  const registry = createRegistry({ maxActiveSessions: 1, cacheDir: false })
  try {
    const first = join(dir, 'first.ifc')
    const second = join(dir, 'second.ifc')
    copyFileSync(FIXTURE_PATH, first)
    copyFileSync(FIXTURE_PATH, second)

    const link = await registry.add(first)
    const originalSize = link.size
    // 追加一行注释（仍是合法 IFC），制造 size/mtime 变化。
    writeFileSync(first, `${readFileSync(first, 'utf8')}\n/* changed */\n`, 'utf8')
    // 再导入一条，把 first 挤出活跃会话（maxActiveSessions: 1）。
    await registry.add(second)

    const reopened = await registry.session(link.id)
    assert.ok(reopened.sessionId !== undefined)
    const refreshed = registry.get(link.id)
    assert.ok(refreshed !== undefined)
    assert.ok((refreshed.size ?? 0) > originalSize, 'size 必须跟着磁盘刷新')
    assert.ok((refreshed.mtimeMs ?? 0) > 0)
  } finally {
    registry.closeAll()
    rmSync(dir, { recursive: true, force: true })
  }
})
