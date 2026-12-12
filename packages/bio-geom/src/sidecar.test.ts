/**
 * `geom-sidecar` 发现 + 批量三角化 runner（M2-B）。
 *
 * 用临时目录里的**假 sidecar 脚本**跑真实 spawn：锁住输入行格式（3dm-sidecar
 * 记录而非 bio-geom 文档）、逐行解析、批内失败二分定位、超时/不可用错误码。
 * 真实 geom-sidecar 的三角化精度由 geom-rs 的 M2-A 测试覆盖，这里只测接线。
 */

import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { after, test } from 'node:test'

import {
  GeomSidecarError,
  geomSidecarCandidates,
  planGeomSidecarResolution,
  resolveGeomSidecarBin,
  runGeomTessellate,
} from './node.ts'
import { emptyBrep, brepFromThreeDmRecord } from './index.ts'
import type { BioGeomBrep } from './index.ts'

const tempDirs: string[] = []

after(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true })
})

/** 假 sidecar 是 POSIX shebang 脚本：Windows 需真实 .exe，spawn 直接 EFTYPE。 */
const POSIX_FAKE_SIDECAR_SKIP = '需要 POSIX 可执行假件（Windows 需真实 .exe）'

function fixture(name: string): unknown {
  const url = new URL(`../test/fixtures/${name}`, import.meta.url)
  return JSON.parse(readFileSync(url, 'utf8')) as unknown
}

function importFixture(name: string): BioGeomBrep {
  const result = brepFromThreeDmRecord(fixture(name))
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.issues))
  if (!result.ok) throw new Error('unreachable')
  return result.brep
}

const MESH = {
  format: 'bio-geom-mesh',
  version: 1,
  positions: [
    [0, 0, 0],
    [1, 0, 0],
    [0, 1, 0],
  ],
  normals: [
    [0, 0, 1],
    [0, 0, 1],
    [0, 0, 1],
  ],
  indices: [[0, 1, 2]],
  triangleCount: 1,
}

/** 写一个可执行假 sidecar；行为由 body 决定（测试各自注入）。 */
function writeFakeSidecar(body: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'bio-geom-sidecar-'))
  tempDirs.push(dir)
  const path = join(dir, 'geom-sidecar')
  writeFileSync(path, `#!/usr/bin/env node\n${body}\n`)
  chmodSync(path, 0o755)
  return path
}

function fakeEchoSidecar(options: { readonly exact?: boolean } = {}): string {
  return writeFakeSidecar(`
const { readFileSync } = require('node:fs')
const lines = readFileSync(0, 'utf8').split('\\n').filter((line) => line.trim() !== '')
const mesh = ${JSON.stringify(MESH)}
let emitted = 0
for (const line of lines) {
  if (!${options.exact === true ? 'true' : 'line.includes(\'"topology"\')'}) continue
  process.stdout.write(JSON.stringify(mesh) + '\\n')
  emitted += 1
}
if (process.argv.includes('--stats')) {
  console.error(JSON.stringify({ breps: emitted, triangles: emitted, meshVertices: 3 * emitted, tessellationMs: 1, elapsedMs: 2, peakMemoryMb: 3.5 }))
}
process.exit(emitted === lines.length ? 0 : 1)
`)
}

test('候选顺序：env 最前，仓库构建产物/随包 bin/PATH 依次', () => {
  // `dedupeCandidates` 用 `resolve()` 规范化路径：Windows 上 `/custom/...` 会
  // 变成带盘符的路径，所以断言也走 `resolve()`，不把主机根形式/分隔符写死。
  const candidates = geomSidecarCandidates({
    envValue: '/custom/geom-sidecar',
    repoRoot: '/repo',
    packageRoot: '/repo/packages/bio-geom',
    cwd: '/work',
    pathEnv: '/usr/bin:/bin',
    binaryName: 'geom-sidecar',
  })
  assert.equal(candidates[0]?.source, 'env')
  assert.equal(candidates[0]?.path, resolve('/custom/geom-sidecar'))
  assert.ok(
    candidates.some(
      (candidate) =>
        candidate.source === 'repo-build' &&
        candidate.path === resolve('/repo/geom-rs/target/release/geom-sidecar'),
    ),
  )
  assert.ok(
    candidates.some(
      (candidate) =>
        candidate.source === 'package-bin' &&
        candidate.path === resolve('/repo/packages/bio-geom/bin/geom-sidecar'),
    ),
  )
  assert.ok(candidates.some((candidate) => candidate.source === 'path'))
})

test('显式 GEOM_SIDECAR_BIN 无效时立即失败（不回退其它候选）', () => {
  const resolution = planGeomSidecarResolution({
    envValue: '/nope/geom-sidecar',
    repoRoot: '/repo',
    packageRoot: '/repo/packages/bio-geom',
    cwd: '/work',
    pathEnv: '/usr/bin',
    exists: (path) => path === '/repo/geom-rs/target/release/geom-sidecar',
    isExecutable: () => true,
  })
  assert.equal(resolution.ok, false)
  assert.equal(resolution.attempts.length, 1)
  assert.equal(resolution.attempts[0]?.problem, 'missing')
  assert.match(resolution.reason ?? '', /GEOM_SIDECAR_BIN=/)
  assert.match(resolution.reason ?? '', /cargo build --release/)
})

test('真实探测：env 指向假 sidecar 时可解析', () => {
  const bin = fakeEchoSidecar()
  const resolution = resolveGeomSidecarBin({ envValue: bin, pathEnv: '' })
  assert.equal(resolution.ok, true)
  assert.equal(resolution.binPath, bin)
  assert.equal(resolution.source, 'env')
})

test('批量三角化：一次 spawn、按输入顺序返回网格与统计', async (t) => {
  // 假件是 POSIX shebang 脚本；Windows 需真实 .exe，spawn 会 EFTYPE。
  if (process.platform === 'win32') { t.skip(POSIX_FAKE_SIDECAR_SKIP); return }
  const brep = importFixture('brep-topology.json')
  const bin = fakeEchoSidecar({ exact: true })
  const result = await runGeomTessellate([brep, brep], { binPath: bin })
  assert.equal(result.source, 'explicit')
  assert.equal(result.results.length, 2)
  for (const entry of result.results) {
    assert.equal(entry.ok, true)
    if (entry.ok) assert.equal(entry.mesh.triangleCount, 1)
  }
  // 两条输入只 spawn 一次（sidecar 批处理）。
  assert.equal(result.stats.spawns, 1)
  assert.equal(result.stats.breps, 2)
  assert.equal(result.stats.triangles, 2)
  assert.equal(result.stats.peakMemoryMb, 3.5)
})

test('批内坏 Brep：二分定位，好的成功、坏的给可读错误', async (t) => {
  // 假件是 POSIX shebang 脚本；Windows 需真实 .exe，spawn 会 EFTYPE。
  if (process.platform === 'win32') { t.skip(POSIX_FAKE_SIDECAR_SKIP); return }
  const topology = importFixture('brep-topology.json')
  const facesOnly = importFixture('brep-faces-only.json')
  // 假 sidecar 只对含 topology 的记录输出网格；faces-only 行会被“校验失败”。
  const bin = fakeEchoSidecar({ exact: false })
  const result = await runGeomTessellate([topology, facesOnly], {
    binPath: bin,
    maxTriangles: 1000,
  })
  assert.equal(result.results.length, 2)
  assert.equal(result.results[0]?.ok, true)
  assert.equal(result.results[1]?.ok, false)
  if (result.results[1]?.ok === false) {
    assert.equal(result.results[1].error.code, 'geo-geom-tessellate-failed')
    assert.match(result.results[1].error.message, /geom-sidecar/)
  }
})

test('单条超时：返回该条超时错误而不是整批 500', async (t) => {
  // 假件是 POSIX shebang 脚本；Windows 需真实 .exe，spawn 会 EFTYPE。
  if (process.platform === 'win32') { t.skip(POSIX_FAKE_SIDECAR_SKIP); return }
  const brep = importFixture('brep-topology.json')
  const bin = writeFakeSidecar(`
process.stdin.resume()
setTimeout(() => process.exit(0), 5000)
`)
  const result = await runGeomTessellate([brep], { binPath: bin, timeoutMs: 60 })
  assert.equal(result.results[0]?.ok, false)
  if (result.results[0]?.ok === false) {
    assert.equal(result.results[0].error.code, 'geo-geom-tessellate-timeout')
  }
})

test('二进制不存在：抛 geo-geom-sidecar-unavailable', async () => {
  const brep = importFixture('brep-topology.json')
  await assert.rejects(
    () => runGeomTessellate([brep], { binPath: '/nonexistent/geom-sidecar' }),
    (error: unknown) =>
      error instanceof GeomSidecarError && error.code === 'geo-geom-sidecar-unavailable',
  )
})

test('坏 Brep 在 spawn 之前折成逐条错误（不拖累同批）', async (t) => {
  // 假件是 POSIX shebang 脚本；Windows 需真实 .exe，spawn 会 EFTYPE。
  if (process.platform === 'win32') { t.skip(POSIX_FAKE_SIDECAR_SKIP); return }
  const good = importFixture('brep-topology.json')
  const bin = fakeEchoSidecar({ exact: true })
  const result = await runGeomTessellate([emptyBrep(), good], { binPath: bin })
  assert.equal(result.results.length, 2)
  assert.equal(result.results[0]?.ok, false)
  if (result.results[0]?.ok === false) {
    assert.equal(result.results[0].error.code, 'geo-geom-invalid-brep')
  }
  assert.equal(result.results[1]?.ok, true)
  // 只有好的那条进 sidecar。
  assert.equal(result.stats.spawns, 1)
  assert.equal(result.stats.breps, 1)
})
