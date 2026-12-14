/**
 * 磁盘几何缓存单测（M3-P）。
 *
 * 覆盖格式与失效规则：
 *  1. key = sha256 + 大小（mtime 不参与）；
 *  2. manifest / .bin 的读写与区间表；
 *  3. 缓存会话的 summary/tree/elements/properties/geometry 分页；
 *  4. 损坏 manifest、版本不符、截断 .bin 都回退（返回 undefined 并删除条目）；
 *  5. 并发写同一份缓存只允许一个写者（进程内），最终条目完整可读。
 *
 * 这里直接 `import './cache.ts'`，不在测试里调服务端私有解码器；`.bin` 的
 * 头与表用 DataView 独立读，避免"实现和测试一起错"。
 */
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, statSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import type { IfcMeshChunk, IfcSession } from '@building-in-one/bio-ifc'

import {
  CachedIfcSession,
  IFC_CACHE_BIN_ENTRY_BYTES,
  IFC_CACHE_BIN_HEADER_BYTES,
  IFC_CACHE_BIN_MAGIC,
  IFC_CACHE_FORMAT_VERSION,
  hashBytes,
  hashFile,
  ifcCachePaths,
  openIfcCache,
  writeIfcCache,
} from './cache.ts'
import { createWebIfcParser } from './parser.ts'

const FIXTURE = new URL('../test/fixtures/minimal-IFC4.ifc', import.meta.url)
const FIXTURE_BYTES = new Uint8Array(readFileSync(FIXTURE))

async function openCompletedSession(): Promise<IfcSession> {
  const session = await createWebIfcParser().open(FIXTURE_BYTES)
  for await (const _chunk of session.streamGeometry()) {
    // 消费到底：缓存写入要求 complete。
  }
  return session
}

function chunksOf(session: IfcSession): IfcMeshChunk[] {
  const status = session.geometryStatus()
  return [...session.geometry(0, status.cached)]
}

function tempDir(label: string): string {
  return mkdtempSync(join(tmpdir(), `bio-ifc-cache-${label}-`))
}

test('key：sha256 + 大小；同内容稳定，改一个字节/改大小都不同', async () => {
  const first = hashBytes(FIXTURE_BYTES)
  assert.equal(first, hashBytes(new Uint8Array(FIXTURE_BYTES)))
  assert.match(first, /^[0-9a-f]{64}$/)

  const changed = new Uint8Array(FIXTURE_BYTES)
  changed[changed.length - 1] = (changed[changed.length - 1] ?? 0) ^ 0x01
  assert.notEqual(hashBytes(changed), first)

  // 文件版与内存版必须同 key：缓存写入用它做文件名，命中时主线程算的也是它。
  const dir = tempDir('hash')
  try {
    const file = join(dir, 'fixture.ifc')
    writeFileSync(file, FIXTURE_BYTES)
    const key = await hashFile(file)
    assert.equal(key.sha256, first)
    assert.equal(key.size, FIXTURE_BYTES.byteLength)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('manifest / .bin 读取：summary、tree、elements、properties、chunk 区间表都在', async () => {
  const dir = tempDir('write')
  const session = await openCompletedSession()
  const key = { sha256: hashBytes(FIXTURE_BYTES), size: FIXTURE_BYTES.byteLength }
  try {
    const result = await writeIfcCache({ dir, key, session })
    assert.equal(result.written, true, result.reason)
    const paths = ifcCachePaths(dir, key)
    assert.ok(result.jsonBytes !== undefined && result.jsonBytes > 0)
    assert.ok(result.binBytes !== undefined && result.binBytes > 0)
    assert.equal(statSync(paths.manifestPath).size, result.jsonBytes)
    assert.equal(statSync(paths.binPath).size, result.binBytes)

    const manifest = JSON.parse(readFileSync(paths.manifestPath, 'utf8')) as Record<string, any>
    assert.equal(manifest['formatVersion'], IFC_CACHE_FORMAT_VERSION)
    assert.deepEqual(manifest['key'], key)
    assert.equal(manifest['summary'].schema, 'IFC4')
    assert.equal(manifest['summary'].projectName, 'Minimal IFC4')
    assert.equal(manifest['summary'].elementCount, 1)
    assert.equal(manifest['elements'].length, 1)
    assert.equal(manifest['elements'][0].id, '40')
    assert.equal(manifest['tree'].kind, 'project')
    assert.ok(Array.isArray(manifest['properties']['40']))
    const wallCommon = manifest['properties']['40'].find(
      (set: Record<string, any>) => set.name === 'Pset_WallCommon',
    )
    assert.ok(wallCommon !== undefined)

    const geometry = manifest['geometry']
    assert.equal(geometry.bin, `${key.sha256}.bin`)
    assert.equal(geometry.chunkCount, session.geometryStatus().cached)
    assert.equal(geometry.chunks.length, geometry.chunkCount)
    for (const chunk of geometry.chunks) {
      // 每个 chunk 的 data 在 .bin 里连续：positions → [normals] → indices。
      assert.equal(chunk.positionsOffset % 4, 0)
      assert.equal(chunk.indicesOffset % 4, 0)
      const normalEnd =
        chunk.normalsOffset === undefined
          ? chunk.positionsOffset + chunk.positionCount * 4
          : chunk.normalsOffset + chunk.normalCount * 4
      assert.equal(chunk.indicesOffset, normalEnd)
      assert.ok(chunk.indicesOffset + chunk.indexCount * 4 <= geometry.binBytes)
      if (chunk.elementId === '40') {
        // fixture 的墙挂在 IFCBUILDINGSTOREY #22 下。
        assert.equal(chunk.storeyId, '22')
      }
    }

    // .bin 头 + 区间表：独立按字节读，确认格式与文档一致。
    const bin = readFileSync(paths.binPath)
    assert.equal(bin.subarray(0, 8).toString('latin1'), IFC_CACHE_BIN_MAGIC)
    const view = new DataView(bin.buffer, bin.byteOffset, bin.byteLength)
    assert.equal(view.getUint32(8, true), IFC_CACHE_FORMAT_VERSION)
    assert.equal(view.getUint32(12, true), geometry.chunkCount)
    assert.equal(view.getUint32(16, true), IFC_CACHE_BIN_ENTRY_BYTES)
    assert.equal(
      view.getUint32(20, true),
      IFC_CACHE_BIN_HEADER_BYTES + geometry.chunkCount * IFC_CACHE_BIN_ENTRY_BYTES,
    )
    assert.equal(view.getUint32(24, true), geometry.binBytes)

    const tableEntry = IFC_CACHE_BIN_HEADER_BYTES
    const firstMeta = geometry.chunks[0]
    assert.equal(view.getUint32(tableEntry, true), Number(firstMeta.elementId))
    assert.equal(view.getUint32(tableEntry + 4, true), firstMeta.positionsOffset)
    assert.equal(view.getUint32(tableEntry + 8, true), firstMeta.positionCount)
    assert.equal(view.getUint32(tableEntry + 20, true), firstMeta.indicesOffset)
    assert.equal(view.getUint32(tableEntry + 24, true), firstMeta.indexCount)
  } finally {
    session.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('缓存会话：summary/tree/elements/properties 由 manifest 供数，geometry 按页读且与冷路径一致', async () => {
  const dir = tempDir('read')
  const session = await openCompletedSession()
  const key = { sha256: hashBytes(FIXTURE_BYTES), size: FIXTURE_BYTES.byteLength }
  try {
    assert.equal((await writeIfcCache({ dir, key, session })).written, true)
    const opened = await openIfcCache({ dir, key })
    assert.ok(opened !== undefined)
    const cached = opened.session
    assert.ok(cached instanceof CachedIfcSession)
    try {
      assert.deepEqual(cached.summary(), session.summary())
      assert.deepEqual(cached.tree(), session.tree())
      assert.deepEqual(cached.elements(), session.elements())
      assert.deepEqual(cached.element('40'), session.element('40'))
      assert.deepEqual(cached.element('7YvctVUKr0kugbFTf53O9L'), session.element('40'))
      assert.deepEqual(cached.properties('40'), session.properties('40'))
      // 命中路径没有后台索引：两次调用都必须即时、结果稳定。
      assert.deepEqual(cached.properties('40'), cached.properties('40'))

      const status = cached.geometryStatus()
      assert.equal(status.ready, true)
      assert.equal(status.complete, true)
      assert.equal(status.cached, session.geometryStatus().cached)
      assert.equal(status.stats?.elapsedMs, 0)
      assert.equal(cached.diagnostics().length >= 0, true)

      const original = chunksOf(session)
      const cachedChunks = chunksOf(cached)
      assert.equal(cachedChunks.length, original.length)
      for (let index = 0; index < original.length; index += 1) {
        const left = original[index]
        const right = cachedChunks[index]
        assert.ok(left !== undefined && right !== undefined)
        assert.equal(right.elementId, left.elementId)
        assert.deepEqual(Array.from(right.positions), Array.from(left.positions))
        assert.deepEqual(Array.from(right.indices), Array.from(left.indices))
        assert.deepEqual(
          right.normals === undefined ? undefined : Array.from(right.normals),
          left.normals === undefined ? undefined : Array.from(left.normals),
        )
        assert.deepEqual(right.color, left.color)
      }

      // 按楼层过滤：只用 manifest 的 storeyId 元数据，命中楼层与全量逐块一致。
      const byStorey = cached.geometryByStorey?.('22')
      assert.ok(byStorey !== undefined)
      assert.equal(byStorey.cached, original.length)
      assert.equal(byStorey.chunks.length, original.length)
      assert.deepEqual(
        byStorey.chunks.map((chunk) => chunk.elementId),
        original.map((chunk) => chunk.elementId),
      )
      assert.equal(cached.geometryByStorey?.('23')?.cached, 0)
      assert.equal(cached.geometryByStorey?.('')?.cached, 0)

      // 分页：offset/limit 与契约同语义（越界给空页，不抛）。
      if (original.length > 1) {
        assert.equal(cached.geometry(1, 1).length, 1)
        assert.equal(cached.geometry(0, 1)[0]?.elementId, original[0]?.elementId)
      }
      assert.deepEqual(cached.geometry(original.length, 10), [])
      assert.deepEqual(cached.geometry(0, 0), [])

      // streamGeometry 由缓存供数，顺序与 geometry 一致。
      const streamed: string[] = []
      for await (const chunk of cached.streamGeometry()) streamed.push(chunk.elementId)
      assert.deepEqual(streamed, original.map((chunk) => chunk.elementId))
    } finally {
      cached.close()
    }
  } finally {
    session.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('manifest 损坏 / 版本不符 / 截断 .bin：回退 undefined，并删除坏条目', async () => {
  const dir = tempDir('corrupt')
  const session = await openCompletedSession()
  const key = { sha256: hashBytes(FIXTURE_BYTES), size: FIXTURE_BYTES.byteLength }
  const paths = ifcCachePaths(dir, key)
  try {
    assert.equal((await writeIfcCache({ dir, key, session })).written, true)

    // 1) JSON 语法坏。
    writeFileSync(paths.manifestPath, '{ not json')
    assert.equal(await openIfcCache({ dir, key }), undefined)
    assert.equal(statSync(paths.manifestPath, { throwIfNoEntry: false }), undefined)
    assert.equal(statSync(paths.binPath, { throwIfNoEntry: false }), undefined)

    // 2) 版本不符。
    assert.equal((await writeIfcCache({ dir, key, session })).written, true)
    const manifest = JSON.parse(readFileSync(paths.manifestPath, 'utf8')) as Record<string, any>
    manifest['formatVersion'] = IFC_CACHE_FORMAT_VERSION + 1
    writeFileSync(paths.manifestPath, JSON.stringify(manifest))
    assert.equal(await openIfcCache({ dir, key }), undefined)

    // 3) .bin 截断（size 对不上）。
    assert.equal((await writeIfcCache({ dir, key, session })).written, true)
    truncateSync(paths.binPath, Math.floor(statSync(paths.binPath).size / 2))
    assert.equal(await openIfcCache({ dir, key }), undefined)
    assert.equal(statSync(paths.manifestPath, { throwIfNoEntry: false }), undefined)

    // 4) 内容 key 不符也不能误命中（模拟把 A 的缓存改名成 B）。
    assert.equal((await writeIfcCache({ dir, key, session })).written, true)
    const wrongKey = { sha256: 'f'.repeat(64), size: key.size }
    assert.equal(await openIfcCache({ dir, key: wrongKey }), undefined)
  } finally {
    session.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('并发写同一份缓存：只有一个写者，最终条目完整可读', async () => {
  const dir = tempDir('concurrent')
  const session = await openCompletedSession()
  const key = { sha256: hashBytes(FIXTURE_BYTES), size: FIXTURE_BYTES.byteLength }
  try {
    const [first, second] = await Promise.all([
      writeIfcCache({ dir, key, session }),
      writeIfcCache({ dir, key, session }),
    ])
    const written = [first, second].filter((result) => result.written)
    assert.equal(written.length, 1, '进程内并发写只能有一个真正落盘')
    assert.equal(
      [first, second].filter((result) => result.reason === 'in-flight').length,
      1,
    )
    const opened = await openIfcCache({ dir, key })
    assert.ok(opened !== undefined)
    assert.equal(opened.session.summary().elementCount, 1)
    opened.session.close()
  } finally {
    session.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('写入前必须已完成三角化：半成品拒绝落盘', async () => {
  const dir = tempDir('incomplete')
  const session = await createWebIfcParser().open(FIXTURE_BYTES)
  const key = { sha256: hashBytes(FIXTURE_BYTES), size: FIXTURE_BYTES.byteLength }
  try {
    assert.equal(session.geometryStatus().complete, false)
    const result = await writeIfcCache({ dir, key, session })
    assert.equal(result.written, false)
    assert.match(result.reason ?? '', /尚未完成/)
    assert.equal(
      statSync(ifcCachePaths(dir, key).manifestPath, { throwIfNoEntry: false }),
      undefined,
    )
  } finally {
    session.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
