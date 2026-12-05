/**
 * B-Rep 显示网格磁盘缓存（M3）：命中/损坏/版本/容量/LRU/内存层。
 *
 * 用临时目录跑真实文件 I/O（缓存格式本身就是契约），不 mock fs：
 *  - 写→读逐字段一致（f32 量化后比较，positions 用 Float32 精度）；
 *  - 头/总字节/key/版本任一不符 → 删除条目、按未命中返回，不返回坏网格；
 *  - 容量上限按 mtime 淘汰旧条目，且命中会刷新 mtime（最近用过的留下）；
 *  - 进程内内存层第二次读不再读盘（memoryHits 增长）。
 */

import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import {
  BREP_MESH_CACHE_FORMAT_VERSION,
  BREP_MESH_CACHE_MAGIC,
  BREP_MESH_CACHE_SUFFIX,
  brepMeshCacheFilePath,
  createBrepMeshDiskCache,
  resolveBrepMeshCacheMaxBytes,
} from './mesh-cache.ts'
import type { BioGeomMesh } from './tessellate.ts'

function tempDir(name: string): string {
  return mkdtempSync(join(tmpdir(), `bio-brep-mesh-cache-${name}-`))
}

function mesh(triangleCount = 1, offset = 0): BioGeomMesh {
  const positions: number[] = []
  const normals: number[] = []
  const indices: number[] = []
  for (let triangle = 0; triangle < triangleCount; triangle += 1) {
    const base = triangle * 3
    positions.push(
      offset + triangle, 0, 0,
      1 + offset + triangle, 0, 0,
      0, 1, 0,
    )
    normals.push(0, 0, 1, 0, 0, 1, 0, 0, 1)
    indices.push(base, base + 1, base + 2)
  }
  return { positions, normals, indices, triangleCount }
}

function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 5))
}

function cacheFiles(dir: string): string[] {
  return readdirSync(dir).filter((name) => name.endsWith(BREP_MESH_CACHE_SUFFIX))
}

test('写→读：网格逐字段一致，文件名由 key 哈希决定，统计命中', async () => {
  const dir = tempDir('roundtrip')
  try {
    const cache = createBrepMeshDiskCache({ dir, memoryBytes: 0 })
    const key = 'bio-geom-mesh/v1;deflection=0.1;json=abc:123;tier=coarse'
    assert.equal(await cache.set(key, mesh(2), { tier: 'coarse' }), true)
    assert.equal(cacheFiles(dir).length, 1)
    assert.equal(await cache.has(key), true)

    // 关掉内存层再读，确保真的是从磁盘读回。
    const reopened = createBrepMeshDiskCache({ dir, memoryBytes: 0 })
    const loaded = await reopened.get(key)
    assert.ok(loaded !== undefined)
    assert.equal(loaded.triangleCount, 2)
    assert.equal(loaded.positions.length, 18)
    assert.deepEqual(loaded.indices, [0, 1, 2, 3, 4, 5])
    // f32 往返：整数坐标必须精确。
    assert.deepEqual(loaded.positions.slice(0, 9), [0, 0, 0, 1, 0, 0, 0, 1, 0])
    assert.equal(reopened.stats().hits, 1)
    assert.equal(reopened.stats().entries, 1)
    assert.ok(reopened.stats().bytes > 0)
    assert.equal((await reopened.get('not-exist')), undefined)
    assert.equal(reopened.stats().misses, 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('内存层：第二次读命中内存，不再读盘', async () => {
  const dir = tempDir('memory')
  try {
    const cache = createBrepMeshDiskCache({ dir, memoryBytes: 1 << 20 })
    const key = 'k-memory'
    await cache.set(key, mesh(1))
    const first = await cache.get(key)
    assert.ok(first !== undefined)
    // set 时已放进内存层，第一次 get 就是 memoryHits。
    assert.equal(cache.stats().memoryHits, 1)
    await cache.get(key)
    assert.equal(cache.stats().memoryHits, 2)
    assert.equal(cache.stats().hits, 2)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('损坏条目：magic/总字节/key 不符 → 删除并按未命中返回', async () => {
  const dir = tempDir('corrupt')
  try {
    const cache = createBrepMeshDiskCache({ dir, memoryBytes: 0 })
    const key = 'k-corrupt'
    await cache.set(key, mesh(1))
    const file = brepMeshCacheFilePath(dir, key)

    // 1) 截断：总字节与头不符。
    const good = readFileSync(file)
    writeFileSync(file, good.subarray(0, good.length - 4))
    assert.equal(await cache.get(key), undefined)
    assert.equal(cache.stats().corruptions, 1)
    assert.equal(cacheFiles(dir).length, 0, '损坏条目必须被删除')

    // 2) magic 坏。
    await cache.set(key, mesh(1))
    const buffer = readFileSync(file)
    buffer.write('XXXX', 0, 'latin1')
    writeFileSync(file, buffer)
    assert.equal(await cache.get(key), undefined)
    assert.equal(cache.stats().corruptions, 2)

    // 3) 版本不符。
    await cache.set(key, mesh(1))
    const versioned = readFileSync(file)
    versioned.writeUInt32LE(BREP_MESH_CACHE_FORMAT_VERSION + 1, 8)
    writeFileSync(file, versioned)
    assert.equal(await cache.get(key), undefined)
    assert.equal(cache.stats().corruptions, 3)

    // 4) 文件里 key 与请求不符（把 A 的文件内容覆盖到 B 的条目上）。
    const keyA = 'k-key-a'
    const keyB = 'k-key-b'
    await cache.set(keyA, mesh(1))
    await cache.set(keyB, mesh(1))
    const fileB = brepMeshCacheFilePath(dir, keyB)
    writeFileSync(fileB, readFileSync(brepMeshCacheFilePath(dir, keyA)))
    assert.equal(await cache.get(keyB), undefined, 'key 不符不得返回别人的网格')
    assert.equal(cache.stats().corruptions, 4)
    // A 的正常条目不受影响。
    assert.ok((await cache.get(keyA)) !== undefined)
    assert.ok(readFileSync(brepMeshCacheFilePath(dir, keyA)).length > 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('容量上限：按 mtime 淘汰最旧，命中刷新 mtime 保命', async () => {
  const dir = tempDir('capacity')
  try {
    // 每条约 (1KB 头 + 1 三角形 96B)；上限按条数模拟：只装 2 条时的字节。
    const one = createBrepMeshDiskCache({ dir: tempDir('sizing'), memoryBytes: 0 })
    await one.set('sizing', mesh(1))
    const entryBytes = statSync(brepMeshCacheFilePath(one.dir, 'sizing')).size
    rmSync(one.dir, { recursive: true, force: true })

    const maxBytes = entryBytes * 2 + Math.floor(entryBytes / 2)
    const cache = createBrepMeshDiskCache({ dir, maxBytes, memoryBytes: 0 })
    await cache.set('a', mesh(1))
    await flush()
    await cache.set('b', mesh(1))
    await flush()
    // 命中 a，刷新它的 mtime；再写 c 后应淘汰最旧的 b。
    assert.ok((await cache.get('a')) !== undefined)
    await flush()
    await cache.set('c', mesh(1))
    assert.equal(await cache.has('a'), true, '最近命中的 a 必须留下')
    assert.equal(await cache.has('b'), false, '最旧的 b 被淘汰')
    assert.equal(await cache.has('c'), true)
    assert.ok(cache.stats().evictions >= 1)
    assert.ok(cache.stats().bytes <= maxBytes)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('单条超容量不写；不自洽网格拒绝写入', async () => {
  const dir = tempDir('limits')
  try {
    const cache = createBrepMeshDiskCache({ dir, maxBytes: 1024, memoryBytes: 0 })
    assert.equal(await cache.set('big', mesh(50)), false)
    assert.equal(cache.stats().writes, 0)
    const broken: BioGeomMesh = {
      positions: [0, 0, 0, 1, 0, 0, 0, 1, 0],
      normals: [0, 0, 1],
      indices: [0, 1, 2],
      triangleCount: 1,
    }
    assert.equal(await cache.set('broken', broken), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('重新扫描目录：新实例能命中旧条目；clear 清空缓存文件', async () => {
  const dir = tempDir('scan')
  try {
    const first = createBrepMeshDiskCache({ dir, memoryBytes: 0 })
    await first.set('k1', mesh(2))
    await first.set('k2', mesh(1))
    assert.equal(cacheFiles(dir).length, 2)

    const second = createBrepMeshDiskCache({ dir, memoryBytes: 0 })
    await second.init()
    assert.equal(second.stats().entries, 2)
    assert.ok((await second.get('k1')) !== undefined)
    assert.ok((await second.get('k2')) !== undefined)

    const cleared = await second.clear()
    assert.equal(cleared.removed, 2)
    assert.equal(cacheFiles(dir).length, 0)
    assert.equal(second.stats().entries, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('损坏文件在启动扫描时被识别并删除（不进入索引）', async () => {
  const dir = tempDir('scan-corrupt')
  try {
    const cache = createBrepMeshDiskCache({ dir, memoryBytes: 0 })
    await cache.set('k', mesh(1))
    // 伪造一个坏文件 + 一个正常缓存文件。
    writeFileSync(join(dir, `deadbeef${BREP_MESH_CACHE_SUFFIX}`), 'not a mesh')
    const fresh = createBrepMeshDiskCache({ dir, memoryBytes: 0 })
    await fresh.init()
    assert.equal(fresh.stats().entries, 1, '坏文件不进入索引')
    assert.equal(
      cacheFiles(dir).some((name) => name.startsWith('deadbeef')),
      false,
      '启动扫描删除坏文件',
    )
    assert.equal(
      readdirSync(dir).filter((name) => name.startsWith('.')).length,
      0,
      '不留临时文件',
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('容量环境变量解析：非法/缺省回 2 GiB', () => {
  assert.equal(resolveBrepMeshCacheMaxBytes('1024'), 1024)
  assert.equal(resolveBrepMeshCacheMaxBytes('0'), 2 * 1024 * 1024 * 1024)
  assert.equal(resolveBrepMeshCacheMaxBytes('abc'), 2 * 1024 * 1024 * 1024)
  assert.equal(resolveBrepMeshCacheMaxBytes(undefined), 2 * 1024 * 1024 * 1024)
  assert.equal(BREP_MESH_CACHE_MAGIC, 'BGMESH1\0')
})
