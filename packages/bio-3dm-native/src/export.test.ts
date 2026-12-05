/**
 * 中性 B-Rep 导出：原生 `--write-brep-json` + wasm 合并。
 *
 * 没有构建 `tools/3dm-sidecar` 时，Brep 写出用例 skip；无 Brep 的普通导出
 * 不依赖 sidecar，始终跑。
 */

import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { import3dm } from '@building-in-one/bio-3dm'
import { export3dm } from '@building-in-one/bio-3dm'
import { brepCounts, brepFromThreeDmRecord } from '@building-in-one/bio-geom'
import {
  ARCH_DOCUMENT_VERSION,
  emptyArchDocument,
  validateArchDocument,
} from '@building-in-one/bio-geo'
import type { ArchDocument, GeoBrepDef } from '@building-in-one/bio-geo'

import { export3dmWithBreps, writeBrepsTo3dm } from './export.ts'
import { import3dmFromPath } from './import.ts'
import { resolveNative3dmBinary } from './sidecar.ts'

function fixtureLine(): unknown {
  return JSON.parse(
    readFileSync(new URL('../test/fixtures/brep-topology.json', import.meta.url), 'utf8'),
  )
}

function brepObject(): GeoBrepDef {
  const imported = brepFromThreeDmRecord(fixtureLine())
  assert.equal(imported.ok, true, imported.ok ? '' : JSON.stringify(imported.issues))
  if (!imported.ok) throw new Error('unreachable')
  return {
    kind: 'brep',
    id: 'sf-1',
    layerId: 'ly-1',
    brep: imported.brep,
    bounds: { min: [-140, 150, 0], max: [-130, 165, 20] },
    topologyComplete: true,
    style: { name: '测试 Brep' },
  }
}

function documentWithBrep(): ArchDocument {
  const base = emptyArchDocument()
  return {
    ...base,
    version: ARCH_DOCUMENT_VERSION,
    counters: { ...base.counters, surface: 1, point: 1 },
    objects: [
      { kind: 'point', id: 'pt-1', layerId: 'ly-1', point: [0, 0, 0] },
      brepObject(),
    ],
  }
}

const binary = (() => {
  const resolution = resolveNative3dmBinary()
  return resolution.ok ? resolution.binPath : undefined
})()
const skip = binary === undefined ? '没有构建 tools/3dm-sidecar（3dm-sidecar）' : false

test('无 Brep 的文档导出与旧路径一致（不需要 sidecar）', async () => {
  const document = emptyArchDocument()
  const result = await export3dmWithBreps(document)
  assert.equal(result.stats.brepCount, 0)
  assert.equal(result.stats.brepWriterMs, 0)
  assert.ok(result.bytes.byteLength > 0)
  const imported = import3dm(result.bytes)
  assert.equal(imported.document.objects.length, 0)
})

test('缺少 brepBytes 时 export3dm 显式失败（不静默丢 brep）', () => {
  assert.throws(
    () => export3dm(documentWithBrep()),
    (error) =>
      error instanceof Error &&
      'code' in error &&
      (error as { code: string }).code === 'bio-3dm-brep-writer-missing',
  )
})

test('brepBytes 与文档 brep 数量不一致时显式失败', () => {
  const empty = export3dm(emptyArchDocument())
  assert.throws(
    () => export3dm(documentWithBrep(), { brepBytes: empty.bytes }),
    (error) =>
      error instanceof Error &&
      'code' in error &&
      (error as { code: string }).code === 'bio-3dm-invalid',
  )
})

test(
  '真实 sidecar：中性 Brep → 3dm → 重导入，拓扑计数一致',
  { skip },
  async () => {
    const document = documentWithBrep()
    assert.deepEqual(validateArchDocument(document), [])
    const dir = mkdtempSync(join(tmpdir(), 'bio-native-brep-export-test-'))
    try {
      const file = join(dir, 'roundtrip.3dm')
      const exported = await export3dmWithBreps(document, {
        ...(binary !== undefined ? { binPath: binary } : {}),
        timeoutMs: 120_000,
      })
      assert.equal(exported.stats.brepCount, 1)
      assert.ok(exported.stats.brepFileBytes > 0)
      assert.ok(exported.bytes.byteLength > exported.stats.brepFileBytes)
      writeFileSync(file, exported.bytes)
      assert.ok(exported.warnings.some((warning) => warning.includes('中性 B-Rep')))

      const reimported = await import3dmFromPath(file, {
        backend: 'native',
        ...(binary !== undefined ? { binaryPath: binary } : {}),
        timeoutMs: 300_000,
      })
      const breps = reimported.document.objects.filter((object) => object.kind === 'brep')
      assert.equal(breps.length, 1)
      const brep = breps[0]
      if (brep?.kind !== 'brep') assert.fail('重导入没有 brep')
      const original = brepObject()
      assert.deepEqual(brepCounts(brep.brep), brepCounts(original.brep))
      assert.equal(brep.topologyComplete, original.topologyComplete)
      assert.deepEqual(brep.brep.flags, original.brep.flags)
      // 普通几何仍在（曲线/点由 wasm 合并进同一文件）。
      assert.ok(reimported.document.objects.some((object) => object.kind === 'point'))
      assert.equal(reimported.stats.brepsTopology, 1)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  },
)

test(
  '真实 sidecar：writeBrepsTo3dm 只写 Brep，返回字节可被 sidecar 读回',
  { skip },
  async () => {
    const input = {
      objectId: 'sf-1',
      brep: brepObject().brep,
      name: '单独写出',
    }
    const written = await writeBrepsTo3dm([input], {
      ...(binary !== undefined ? { binPath: binary } : {}),
      timeoutMs: 120_000,
    })
    assert.equal(written.brepCount, 1)
    assert.ok(written.bytes.byteLength > 0)
    const dir = mkdtempSync(join(tmpdir(), 'bio-native-brep-write-test-'))
    try {
      const file = join(dir, 'brep.3dm')
      writeFileSync(file, written.bytes)
      const reimported = await import3dmFromPath(file, {
        backend: 'native',
        ...(binary !== undefined ? { binaryPath: binary } : {}),
        timeoutMs: 300_000,
      })
      const breps = reimported.document.objects.filter((object) => object.kind === 'brep')
      assert.equal(breps.length, 1)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  },
)
