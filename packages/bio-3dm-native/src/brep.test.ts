/**
 * `brep.ts`（P362）单测：OCCT 不可用/预算/转换失败/成功落成 polysurface。
 *
 * 真实 OCCT 集成在 `native.integration.test.ts`（没有构建时 skip）；这里用
 * 注入的 fake importer + 假原生 sidecar，覆盖协议与预算分支，CI 不需要 OCCT。
 */

import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { validateArchDocument } from '@building-in-one/bio-geo'
import type { NativeBrepImportResult } from '@building-in-one/bio-occt-native'

import {
  BREP_MAX_ENV,
  closeBrepImportConfig,
  convertBrepRecords,
  resolveBrepImportConfig,
} from './brep.ts'
import type { BrepImporter, BrepRecord } from './brep.ts'
import { import3dmFromPath } from './import.ts'

/** 原生 sidecar 是平台二进制：POSIX 假件在 Windows 上 spawn 会直接 EFTYPE。 */
const POSIX_FAKE_BINARY_SKIP = '需要 POSIX 可执行假件（Windows 需真实 .exe）'

let tempDir = ''
let fakeBinary = ''
let dummyFile = ''

before(() => {
  tempDir = mkdtempSync(join(tmpdir(), 'bio-3dm-brep-test-'))
  fakeBinary = join(tempDir, 'fake-native-sidecar.mjs')
  writeFileSync(
    fakeBinary,
    `#!${process.execPath}\n` +
      `import { readFileSync } from 'node:fs'\n` +
      `const source = ${JSON.stringify(
        fileURLToPath(new URL('../test/fixtures/fake-native-sidecar.mjs', import.meta.url)),
      )}\n` +
      `process.exitCode = 0\n` +
      `await import(source)\n`,
  )
  chmodSync(fakeBinary, 0o755)
  dummyFile = join(tempDir, 'dummy.3dm')
  writeFileSync(dummyFile, 'fake 3dm payload')
})

after(() => {
  if (tempDir !== '') rmSync(tempDir, { recursive: true, force: true })
})

/** 构造一个能通过文档校验的最小 polysurface 结果（单个单位三角形）。 */
function fakeResult(overrides: Partial<NativeBrepImportResult> = {}): NativeBrepImportResult {
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0])
  const normals = new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1])
  const indices = new Uint32Array([0, 1, 2])
  return {
    shapeId: 'brep-import',
    codec: 'occt-brep@1',
    bytes: new TextEncoder().encode('CASCADE Topology V1, (c) Matra-Datavision\n'),
    byteLength: 0,
    inputFaceCount: 1,
    faceCount: 1,
    edgeCount: 1,
    vertexCount: 3,
    solid: false,
    closed: false,
    freeEdgeCount: 1,
    nonManifoldEdgeCount: 0,
    valid: true,
    area: 0.5,
    bounds: { min: [0, 0, 0], max: [1, 1, 0] },
    mesh: {
      positions,
      normals,
      indices,
      faceOfTriangle: new Uint32Array([0]),
      edges: [],
    },
    topology: {
      faceCount: 1,
      edgeCount: 1,
      faces: [{ index: 0, area: 0.5, triangleCount: 1 }],
      edges: [
        {
          index: 0,
          length: 1,
          points: new Float32Array([0, 0, 0, 1, 0, 0]),
          faceIndices: new Uint32Array([0]),
        },
      ],
    },
    warnings: [],
    ...overrides,
  }
}

function record(index: number, faceCount = 1): BrepRecord {
  return { record: { type: 'object', kind: 'brep', index, faces: [] }, index, faceCount }
}

test('resolveBrepImportConfig：无 OCCT 时显式禁用并给出原因（不静默）', () => {
  const config = resolveBrepImportConfig({
    discover: () => ({ ok: false, reason: '没有 BIO_OCCT_NATIVE_BIN' }),
  })
  assert.equal(config.enabled, false)
  assert.match(config.reason, /没有 BIO_OCCT_NATIVE_BIN/)
  assert.equal(config.importer, null)
})

test('resolveBrepImportConfig：maxBreps=0 关闭转换（保持旧行为）', () => {
  const config = resolveBrepImportConfig({ maxBreps: 0, discover: () => ({ ok: true, binPath: '/x' }) })
  assert.equal(config.enabled, false)
  assert.match(config.reason, /BIO_3DM_MAX_BREPS/)
})

test(`${BREP_MAX_ENV} 环境变量控制默认预算`, () => {
  const previous = process.env[BREP_MAX_ENV]
  try {
    process.env[BREP_MAX_ENV] = '7'
    const config = resolveBrepImportConfig({ importer: { importBrepJson: async () => fakeResult() } })
    assert.equal(config.maxBreps, 7)
  } finally {
    if (previous === undefined) delete process.env[BREP_MAX_ENV]
    else process.env[BREP_MAX_ENV] = previous
  }
})

test('convertBrepRecords：单条失败不阻断其它 Brep，失败计入 failed', async () => {
  const calls: number[] = []
  const importer: BrepImporter = {
    async importBrepJson(spec) {
      const index = calls.push(calls.length) + 1
      if (index === 2) throw new Error('OCCT 模拟失败')
      assert.ok(Array.isArray(spec.faces))
      return fakeResult()
    },
  }
  const config = resolveBrepImportConfig({ importer, maxBreps: 10 })
  const outcome = await convertBrepRecords([record(1), record(2), record(3)], config, 0.001)
  assert.equal(outcome.converted.length, 2)
  assert.equal(outcome.failed, 1)
  assert.equal(outcome.budgetHit, false)
  assert.ok(outcome.warnings.some((warning) => warning.includes('OCCT 模拟失败')))
})

test('convertBrepRecords：maxBreps 截断 → budgetHit + 剩余未转换', async () => {
  let calls = 0
  const importer: BrepImporter = {
    async importBrepJson() {
      calls += 1
      return fakeResult()
    },
  }
  const config = resolveBrepImportConfig({ importer, maxBreps: 2 })
  const outcome = await convertBrepRecords([record(1), record(2), record(3)], config, 1)
  assert.equal(calls, 2)
  assert.equal(outcome.converted.length, 2)
  assert.equal(outcome.budgetStopped, 1)
  assert.equal(outcome.budgetHit, true)
})

test('convertBrepRecords：超 8 MB 的 B-Rep 跳过而不是写坏文档', async () => {
  const importer: BrepImporter = {
    async importBrepJson() {
      return fakeResult({ bytes: new Uint8Array(8 * 1024 * 1024 + 1) })
    },
  }
  const config = resolveBrepImportConfig({ importer })
  const outcome = await convertBrepRecords([record(1)], config, 1)
  assert.equal(outcome.converted.length, 0)
  assert.equal(outcome.failed, 1)
  assert.ok(outcome.warnings.some((warning) => warning.includes('超过文档上限')))
})

test('导入链路：假 sidecar 的 brep 记录 + fake importer → polysurface', async (t) => {
  // 假 sidecar 是 POSIX shebang 脚本；Windows 需真实 .exe，spawn 会 EFTYPE。
  if (process.platform === 'win32') { t.skip(POSIX_FAKE_BINARY_SKIP); return }
  const result = await import3dmFromPath(dummyFile, {
    binaryPath: fakeBinary,
    backend: 'native',
    timeoutMs: 10_000,
    brepImporter: { importBrepJson: async () => fakeResult() },
    // M1-B2 起默认走中性拓扑；这条用显式 OCCT 回退守住旧 P362 路径。
    brepFallback: 'occt',
    env: { FAKE_NATIVE_BIN_MODE: 'brep' },
  })
  const polysurface = result.document.objects.find((object) => object.kind === 'polysurface')
  assert.ok(polysurface !== undefined)
  assert.equal(polysurface.kind, 'polysurface')
  assert.equal(polysurface.mesh.triangleCount, 1)
  assert.equal(polysurface.topology.faces[0]?.triangleCount, 1)
  assert.equal(result.stats.brepsImported, 1)
  assert.equal(result.stats.brepsSkipped, 1)
  // 假 sidecar 的 done 报 brepsLimited=1 → 预算命中。
  assert.equal(result.stats.brepsBudgetHit, true)
  await closeBrepImportConfig(resolveBrepImportConfig({}))
})

test('导入链路：--breps-topology → 文档 brep 对象（不调用 OCCT）', async (t) => {
  // 假 sidecar 是 POSIX shebang 脚本；Windows 需真实 .exe，spawn 会 EFTYPE。
  if (process.platform === 'win32') { t.skip(POSIX_FAKE_BINARY_SKIP); return }
  let importerCalls = 0
  const result = await import3dmFromPath(dummyFile, {
    binaryPath: fakeBinary,
    backend: 'native',
    timeoutMs: 10_000,
    maxBreps: 0,
    // 注入的 OCCT 转换器一次都不该被调用；中性拓扑不探测/不需要 OCCT。
    brepImporter: {
      importBrepJson: async () => {
        importerCalls += 1
        return fakeResult()
      },
    },
    env: { FAKE_NATIVE_BIN_MODE: 'brep-topology' },
  })
  assert.equal(importerCalls, 0)
  assert.equal(result.stats.brepMode, 'neutral')
  assert.equal(result.stats.brepsTopology, 1)
  assert.equal(result.stats.brepsImported, 0)
  assert.ok(result.stats.brepsJsonBytes > 0)
  const breps = result.document.objects.filter((object) => object.kind === 'brep')
  assert.equal(breps.length, 1)
  const brep = breps[0]
  if (brep?.kind !== 'brep') assert.fail('没有 brep 对象')
  assert.equal(brep.topologyComplete, true)
  assert.equal(brep.brep.faces.length, 10)
  assert.equal(brep.brep.edges.length, 24)
  assert.equal(brep.bounds.min.length, 3)
  // 文档层面的校验必须通过（brep 结构/包围盒）。
  assert.deepEqual(validateArchDocument(result.document), [])
  assert.ok(result.warnings.some((warning) => warning.includes('中性 B-Rep')))
})

test('导入链路：R3 typed 曲线保持类型，edge 域换成类型参数域', async (t) => {
  // 假 sidecar 是 POSIX shebang 脚本；Windows 需真实 .exe，spawn 会 EFTYPE。
  if (process.platform === 'win32') { t.skip(POSIX_FAKE_BINARY_SKIP); return }
  const result = await import3dmFromPath(dummyFile, {
    binaryPath: fakeBinary,
    backend: 'native',
    timeoutMs: 10_000,
    maxBreps: 0,
    brepImporter: {
      importBrepJson: async () => {
        throw new Error('中性模式不该调用 OCCT')
      },
    },
    env: { FAKE_NATIVE_BIN_MODE: 'brep-typed' },
  })
  const breps = result.document.objects.filter((object) => object.kind === 'brep')
  assert.equal(breps.length, 1)
  const brep = breps[0]
  if (brep?.kind !== 'brep') assert.fail('没有 brep 对象')
  // sidecar 的 24 条 3D 曲线都是直线；导入后必须是 typed `line`，不能再压成 NURBS。
  const curve3d = brep.brep.curves.slice(0, 24)
  assert.equal(curve3d.every((curve) => curve.kind === 'line'), true)
  // edge.domain 换成了类型参数域 [0,1]（原 NURBS 域是 [0, 长度]）。
  for (const edge of brep.brep.edges) {
    assert.deepEqual(edge.domain, [0, 1])
  }
  assert.deepEqual(validateArchDocument(result.document), [])
})

test('导入链路：只有 faces 的旧 Brep 行按不完整中性 Brep 导入、不偷偷回退 OCCT', async (t) => {
  // 假 sidecar 是 POSIX shebang 脚本；Windows 需真实 .exe，spawn 会 EFTYPE。
  if (process.platform === 'win32') { t.skip(POSIX_FAKE_BINARY_SKIP); return }
  const result = await import3dmFromPath(dummyFile, {
    binaryPath: fakeBinary,
    backend: 'native',
    timeoutMs: 10_000,
    brepImporter: {
      importBrepJson: async () => {
        throw new Error('中性模式不该调用 OCCT')
      },
    },
    env: { FAKE_NATIVE_BIN_MODE: 'brep' },
  })
  assert.equal(result.stats.brepMode, 'neutral')
  assert.equal(result.stats.brepsTopology, 0)
  assert.equal(result.stats.brepsFacesOnly, 1)
  const breps = result.document.objects.filter((object) => object.kind === 'brep')
  assert.equal(breps.length, 1)
  const brep = breps[0]
  if (brep?.kind !== 'brep') assert.fail('应导入不完整中性 Brep')
  assert.equal(brep.topologyComplete, false)
  assert.equal(brep.brep.edges.length, 0)
  assert.ok(result.warnings.some((warning) => warning.includes('只有 faces')))
})

test('导入链路：没有 OCCT 时保留旧行为并明确告警', async (t) => {
  // 假 sidecar 是 POSIX shebang 脚本；Windows 需真实 .exe，spawn 会 EFTYPE。
  if (process.platform === 'win32') { t.skip(POSIX_FAKE_BINARY_SKIP); return }
  const previous = process.env[BREP_MAX_ENV]
  try {
    delete process.env[BREP_MAX_ENV]
    const result = await import3dmFromPath(dummyFile, {
      binaryPath: fakeBinary,
      backend: 'native',
      timeoutMs: 10_000,
      brepImporter: {
        importBrepJson: async () => {
          throw new Error('不该被调用')
        },
      },
      // 显式关闭 Brep 转换：等价于没装 OCCT sidecar 的路径。
      breps: false,
      env: { FAKE_NATIVE_BIN_MODE: 'brep' },
    })
    assert.equal(result.stats.brepsImported, 0)
    assert.ok(result.warnings.some((warning) => warning.includes('Brep') && warning.includes('未导入')))
  } finally {
    if (previous === undefined) delete process.env[BREP_MAX_ENV]
    else process.env[BREP_MAX_ENV] = previous
  }
})
