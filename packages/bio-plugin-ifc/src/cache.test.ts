/**
 * 磁盘几何缓存命中/回退的**服务级**测试（M3-P）。
 *
 * 与 `bio-ifc-webifc/src/cache.test.ts` 的分工：
 *  - 那边测格式、key、manifest 校验、分页与并发写；
 *  - 这边走真实 `IfcViewerService` + 真实 Worker，验证"缓存命中完全不启动
 *    web-ifc、summary/tree/elements/properties/geometryStatus 直接可用"和
 *    "缓存坏了回退冷路径、不 500"。
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  truncateSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import type { IfcGeometryV2Page, IfcOpenResult } from './service.ts'
import { IfcViewerService } from './service.ts'

const FIXTURE_PATH = fileURLToPath(
  new URL('../../bio-ifc-webifc/test/fixtures/minimal-IFC4.ifc', import.meta.url),
)
const FIXTURE_BYTES = new Uint8Array(readFileSync(FIXTURE_PATH))

function fixtureHash(): string {
  return createHash('sha256').update(FIXTURE_BYTES).digest('hex')
}

function createService(cacheDir: string): IfcViewerService {
  return new IfcViewerService({ log: () => {}, workerLog: false, cacheDir })
}

/** 等后台三角化完成（fixture 很小，正常 1–2 拍）。 */
async function waitComplete(service: IfcViewerService): Promise<void> {
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    const status = await service.geometryStatus()
    if (status.complete) return
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error('等待后台三角化完成超时')
}

/** 等缓存文件落盘（异步写，open 不等它）。 */
async function waitForFile(path: string, timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (existsSync(path)) return
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error(`等待缓存文件超时：${path}`)
}

function copyFixture(dir: string, name: string): string {
  const target = join(dir, name)
  copyFileSync(FIXTURE_PATH, target)
  return target
}

test('第一次冷打开写缓存；第二次新服务打开完全由缓存供数', async () => {
  const cacheDir = mkdtempSync(join(tmpdir(), 'bio-ifc-plugin-cache-'))
  const hash = fixtureHash()
  let first: IfcViewerService | undefined
  let second: IfcViewerService | undefined
  try {
    first = createService(cacheDir)
    const cold = await first.openPath(FIXTURE_PATH)
    assert.equal(cold.cacheHit, false)
    assert.equal(cold.summary.elementCount, 1)
    await waitComplete(first)
    await waitForFile(join(cacheDir, `${hash}.bin`))
    await waitForFile(join(cacheDir, `${hash}.json`))
    assert.ok(statSync(join(cacheDir, `${hash}.bin`)).size > 0)

    // 记下冷路径的几何与属性，命中后逐字节比对。
    const coldPage: IfcGeometryV2Page = await first.geometryPageV2(0, 64, { normals: true })
    const coldProperties = await first.properties('40')
    const coldCatalog = await first.propertyCatalog()
    assert.ok(
      coldCatalog.entries.some(
        (entry) => entry.propertySet === 'Pset_WallCommon' && entry.propertyName === 'IsExternal',
      ),
    )
    first.close()
    first = undefined

    second = createService(cacheDir)
    const hit: IfcOpenResult = await second.openPath(FIXTURE_PATH)
    assert.equal(hit.cacheHit, true, '第二次打开必须命中磁盘缓存')
    assert.equal(hit.cacheKey?.sha256, hash)
    assert.equal(hit.summary.projectName, 'Minimal IFC4')
    assert.equal(hit.summary.elementCount, 1)
    assert.deepEqual(hit.diagnostics, cold.diagnostics)

    // 命中时几何状态直接 complete，不需要等任何后台流。
    const status = await second.geometryStatus()
    assert.equal(status.ready, true)
    assert.equal(status.complete, true)
    assert.equal(status.pending, false)
    assert.equal(status.streaming, false)
    assert.equal(status.stats?.elapsedMs, 0)

    // 属性直接返回（manifest 里有 pset），没有后台索引。
    const hitProperties = await second.properties('40')
    assert.deepEqual(hitProperties.propertySets, coldProperties.propertySets)
    assert.equal(hitProperties.indexReady, true)
    // 属性目录/属性值同样由缓存供数（按属性着色不依赖 web-ifc 冷路径）。
    const hitCatalog = await second.propertyCatalog()
    assert.deepEqual(hitCatalog.entries, coldCatalog.entries)
    const hitValues = await second.propertyValues({
      propertySet: 'Pset_WallCommon',
      propertyName: 'IsExternal',
      offset: 0,
      limit: 10,
    })
    assert.deepEqual(hitValues.entries, [{ elementId: '40', values: ['true'] }])

    const hitPage = await second.geometryPageV2(0, 64, { normals: true })
    assert.equal(hitPage.pending, false)
    assert.equal(hitPage.chunks.length, coldPage.chunks.length)
    for (let index = 0; index < coldPage.chunks.length; index += 1) {
      const left = coldPage.chunks[index]
      const right = hitPage.chunks[index]
      assert.ok(left !== undefined && right !== undefined)
      assert.equal(right.elementId, left.elementId)
      assert.deepEqual(Array.from(right.positions), Array.from(left.positions))
      assert.deepEqual(Array.from(right.indices), Array.from(left.indices))
      assert.deepEqual(
        right.normals === undefined ? undefined : Array.from(right.normals),
        left.normals === undefined ? undefined : Array.from(left.normals),
      )
    }
  } finally {
    first?.close()
    second?.close()
    rmSync(cacheDir, { recursive: true, force: true })
  }
})

test('只改 mtime、内容不变：hash 相同仍命中', async () => {
  const root = mkdtempSync(join(tmpdir(), 'bio-ifc-plugin-mtime-'))
  const cacheDir = join(root, 'cache')
  const file = copyFixture(root, 'same-content.ifc')
  let first: IfcViewerService | undefined
  let second: IfcViewerService | undefined
  try {
    first = createService(cacheDir)
    assert.equal((await first.openPath(file)).cacheHit, false)
    await waitComplete(first)
    await waitForFile(join(cacheDir, `${fixtureHash()}.json`))
    first.close()
    first = undefined

    // 只动 mtime：内容寻址的 key 不含时间戳，必须命中。
    const changedTime = new Date(Date.now() - 60_000)
    utimesSync(file, changedTime, changedTime)

    second = createService(cacheDir)
    const opened = await second.openPath(file)
    assert.equal(opened.cacheHit, true)
    assert.equal(opened.summary.elementCount, 1)
  } finally {
    first?.close()
    second?.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test('内容追加一个换行（hash 变）：未命中并重建缓存', async () => {
  const root = mkdtempSync(join(tmpdir(), 'bio-ifc-plugin-hash-'))
  const cacheDir = join(root, 'cache')
  const file = copyFixture(root, 'changed.ifc')
  let first: IfcViewerService | undefined
  let second: IfcViewerService | undefined
  try {
    first = createService(cacheDir)
    const original = await first.openPath(file)
    assert.equal(original.cacheHit, false)
    await waitComplete(first)
    await waitForFile(join(cacheDir, `${fixtureHash()}.json`))
    first.close()
    first = undefined

    // 追加空行：仍是合法 STEP（END-ISO-10303-21 还在），但 sha256 变了。
    writeFileSync(file, new Uint8Array([...FIXTURE_BYTES, 0x0a]))
    const changedHash = createHash('sha256')
      .update(new Uint8Array([...FIXTURE_BYTES, 0x0a]))
      .digest('hex')
    assert.notEqual(changedHash, fixtureHash())

    second = createService(cacheDir)
    const reopened = await second.openPath(file)
    assert.equal(reopened.cacheHit, false, '内容变化必须未命中')
    assert.equal(reopened.cacheKey?.sha256, changedHash)
    assert.equal(reopened.summary.elementCount, 1)
    await waitComplete(second)
    await waitForFile(join(cacheDir, `${changedHash}.json`))
  } finally {
    first?.close()
    second?.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test('缓存损坏（截断 .bin / 坏 manifest）：回退冷路径、不 500，并重建', async () => {
  const root = mkdtempSync(join(tmpdir(), 'bio-ifc-plugin-corrupt-'))
  const cacheDir = join(root, 'cache')
  const hash = fixtureHash()
  let first: IfcViewerService | undefined
  let second: IfcViewerService | undefined
  let third: IfcViewerService | undefined
  try {
    first = createService(cacheDir)
    await first.openPath(FIXTURE_PATH)
    await waitComplete(first)
    const binPath = join(cacheDir, `${hash}.bin`)
    const manifestPath = join(cacheDir, `${hash}.json`)
    await waitForFile(binPath)
    await waitForFile(manifestPath)
    first.close()
    first = undefined
    const goodBinBytes = statSync(binPath).size

    // 1) 截断 .bin：open 必须回退冷路径，而不是 500。
    truncateSync(binPath, Math.floor(goodBinBytes / 2))
    second = createService(cacheDir)
    const recovered = await second.openPath(FIXTURE_PATH)
    assert.equal(recovered.cacheHit, false)
    assert.equal(recovered.summary.elementCount, 1)
    await waitComplete(second)
    // 冷路径重写后 .bin 应该恢复完整长度。
    await waitForFile(binPath)
    assert.equal(statSync(binPath).size, goodBinBytes)
    second.close()
    second = undefined

    // 2) manifest 变成垃圾：同样回退，不抛未捕获异常。
    writeFileSync(manifestPath, '{ broken manifest')
    third = createService(cacheDir)
    const fallback = await third.openPath(FIXTURE_PATH)
    assert.equal(fallback.cacheHit, false)
    assert.equal(fallback.summary.elementCount, 1)
    await waitComplete(third)
  } finally {
    first?.close()
    second?.close()
    third?.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test('bytesBase64/字节打开也走同一内容 key：第二次 openBytes 命中', async () => {
  const cacheDir = mkdtempSync(join(tmpdir(), 'bio-ifc-plugin-bytes-'))
  const hash = fixtureHash()
  let first: IfcViewerService | undefined
  let second: IfcViewerService | undefined
  try {
    first = createService(cacheDir)
    const cold = await first.openBytes(FIXTURE_BYTES, '拖进来的.ifc')
    assert.equal(cold.cacheHit, false)
    assert.equal(cold.source.kind, 'bytes')
    await waitComplete(first)
    await waitForFile(join(cacheDir, `${hash}.json`))
    first.close()
    first = undefined

    second = createService(cacheDir)
    const hit = await second.openBytes(FIXTURE_BYTES, '拖进来的.ifc')
    assert.equal(hit.cacheHit, true)
    assert.equal(hit.cacheKey?.sha256, hash)
    assert.equal(hit.summary.elementCount, 1)
  } finally {
    first?.close()
    second?.close()
    rmSync(cacheDir, { recursive: true, force: true })
  }
})
