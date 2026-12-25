import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, it } from 'node:test'

import {
  FEMRS_SIDECAR_BIN_ENV,
  FemrsSidecarClient,
  femrsNativePackageName,
  resolveDefaultFemrsSidecarPath,
  resolveFemrsSidecarBinary,
} from './sidecar-client.ts'

/** 轻量 Node NDJSON 假侧车脚本（不依赖 Rust 编译产物，CI 恒跑）。 */
const FAKE_SIDECAR_SCRIPT = [
  "const readline = require('node:readline');",
  "process.stdout.write(JSON.stringify({ type: 'ready', protocolVersion: 1, kernelVersion: 'fake-0.1.1', threads: 4 }) + '\\n');",
  'const rl = readline.createInterface({ input: process.stdin });',
  "rl.on('line', (line) => {",
  '  const req = JSON.parse(line);',
  "  if (req.type === 'ping') {",
  "    process.stdout.write(JSON.stringify({ type: 'pong', id: req.id }) + '\\n');",
  "  } else if (req.type === 'solve') {",
  "    if (req.model && req.model.ndf === 0) {",
  "      process.stdout.write(JSON.stringify({ type: 'error', id: req.id, message: 'invalid ndf' }) + '\\n');",
  '    } else {',
  "      process.stdout.write(JSON.stringify({ type: 'result', id: req.id, analysis: req.analysis, displacements: [0, -0.01] }) + '\\n');",
  '    }',
  "  } else if (req.type === 'batch_solve') {",
  "    const results = req.jobs.map((j, idx) => ({ id: j.id ?? String(idx), ok: true, index: idx }));",
  "    process.stdout.write(JSON.stringify({ type: 'batch_result', id: req.id, threads: 4, results }) + '\\n');",
  "  } else if (req.type === 'shutdown') {",
  "    process.stdout.write(JSON.stringify({ type: 'bye', id: req.id }) + '\\n');",
  '    process.exit(0);',
  '  }',
  '});',
].join('\n')

describe('resolveFemrsSidecarBinary', () => {
  it('resolves POSIX/Windows default paths and prefers config > env > cache', () => {
    const posix = resolveDefaultFemrsSidecarPath({ platform: 'linux', homeDir: '/home/u' })
    assert.equal(posix, join('/home/u', '.bio', 'runtime', 'femrs', 'femrs'))

    const win = resolveDefaultFemrsSidecarPath({
      platform: 'win32',
      homeDir: 'C:\\Users\\u',
      env: { APPDATA: 'C:\\Users\\u\\AppData\\Roaming' },
    })
    assert.equal(win, join('C:\\Users\\u\\AppData\\Roaming', 'BiO', 'runtime', 'femrs', 'femrs.exe'))

    const dir = mkdtempSync(join(tmpdir(), 'bio-femrs-bin-'))
    const bin = join(dir, 'femrs')
    try {
      const missing = resolveFemrsSidecarBinary({
        env: { [FEMRS_SIDECAR_BIN_ENV]: bin },
        homeDir: dir,
      })
      assert.equal(missing.source, 'missing')
      assert.equal(missing.binaryPath, null)

      writeFileSync(bin, '#!/bin/sh\nexit 0\n', 'utf8')
      chmodSync(bin, 0o755)
      const found = resolveFemrsSidecarBinary({
        env: { [FEMRS_SIDECAR_BIN_ENV]: bin },
        homeDir: dir,
      })
      assert.equal(found.source, 'env')
      assert.equal(found.binaryPath, bin)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('ADR-0080: resolves @building-in-one/fem-native-<platform>-<arch> from searchDirs as source=npm', () => {
    assert.equal(femrsNativePackageName('linux', 'x64'), '@building-in-one/fem-native-linux-x64')
    assert.equal(femrsNativePackageName('win32', 'x64'), '@building-in-one/fem-native-win32-x64')
    assert.equal(femrsNativePackageName('darwin', 'arm64'), '@building-in-one/fem-native-darwin-arm64')
    assert.equal(femrsNativePackageName('darwin', 'x64'), null)

    const dir = mkdtempSync(join(tmpdir(), 'bio-femrs-npm-'))
    const pkgDir = join(dir, 'node_modules', '@building-in-one', 'fem-native-linux-x64')
    const binDir = join(pkgDir, 'bin')
    const bin = join(binDir, 'femrs')
    try {
      mkdirSync(binDir, { recursive: true })
      writeFileSync(
        join(pkgDir, 'package.json'),
        JSON.stringify({ name: '@building-in-one/fem-native-linux-x64', version: '0.3.7' }),
      )
      writeFileSync(bin, '#!/bin/sh\nexit 0\n', 'utf8')
      chmodSync(bin, 0o755)

      const fromNpm = resolveFemrsSidecarBinary({
        platform: 'linux',
        arch: 'x64',
        env: {},
        homeDir: dir,
        searchDirs: [dir],
      })
      assert.equal(fromNpm.source, 'npm')
      assert.equal(fromNpm.binaryPath, bin)

      const overrideBin = join(dir, 'custom-femrs')
      writeFileSync(overrideBin, '#!/bin/sh\nexit 0\n', 'utf8')
      chmodSync(overrideBin, 0o755)
      const fromEnv = resolveFemrsSidecarBinary({
        platform: 'linux',
        arch: 'x64',
        env: { [FEMRS_SIDECAR_BIN_ENV]: overrideBin },
        homeDir: dir,
        searchDirs: [dir],
      })
      assert.equal(fromEnv.source, 'env')
      assert.equal(fromEnv.binaryPath, overrideBin)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('FemrsSidecarClient NDJSON protocol', () => {
  it('completes handshake, ping, solve, batchSolve, error handling, and clean shutdown', async () => {
    const client = new FemrsSidecarClient({
      binaryPath: process.execPath,
      args: ['-e', FAKE_SIDECAR_SCRIPT],
    })
    try {
      const info = await client.ensureStarted()
      assert.equal(info.protocolVersion, 1)
      assert.equal(info.kernelVersion, 'fake-0.1.1')
      assert.equal(info.threads, 4)
      assert.equal(client.isRunning, true)

      assert.equal(await client.ping(), true)

      const solved = await client.solve({
        analysis: 'linear',
        model: { ndf: 3, nodes: [{ id: 1, coords: [0, 0, 0] }] },
      })
      assert.equal(solved.type, 'result')

      await assert.rejects(
        () =>
          client.solve({
            analysis: 'linear',
            model: { ndf: 0, nodes: [] },
          }),
        /invalid ndf/,
      )

      const batch = await client.batchSolve({
        jobs: [
          { id: 'j1', model: { ndf: 3, nodes: [{ id: 1, coords: [0, 0, 0] }] } },
          { id: 'j2', model: { ndf: 3, nodes: [{ id: 1, coords: [1, 0, 0] }] } },
        ],
      })
      assert.equal(batch.type, 'batch_result')
      const results = batch['results'] as { id: string }[]
      assert.deepEqual(
        results.map((r) => r.id),
        ['j1', 'j2'],
      )
    } finally {
      await client.shutdown()
      assert.equal(client.isRunning, false)
    }
  })

  it('runs real native femrs --sidecar binary end-to-end when compiled locally', async (t) => {
    // 探测顺序：显式环境变量 → 与 bio 并列的 fem-rs 构建产物（monorepo 常见布局）。
    // 不再写死 /home/<某人>/workspace/... 的绝对路径：那种候选只在一台机器上成立，
    // 对其它环境等于永远不存在，反而让「跳过」看起来像是环境问题。
    const candidates = [
      process.env[FEMRS_SIDECAR_BIN_ENV],
      resolve(process.cwd(), '../fem-rs/target/release/femrs'),
      resolve(process.cwd(), '../fem-rs/target/debug/femrs'),
      resolve(process.cwd(), 'fem-rs/target/release/femrs'),
      resolve(process.cwd(), 'fem-rs/target/debug/femrs'),
    ].filter((p): p is string => typeof p === 'string' && p.length > 0 && existsSync(p))

    if (candidates.length === 0) {
      t.skip('native femrs binary not built locally')
      return
    }

    // 存在 ≠ 可用：fem-rs 早于 --sidecar 协议的构建（kernel 0.1.0）拿到 --sidecar
    // 会直接跑默认 demo 然后退出。所以按「能否真正握手」逐个探测，而不是取第一个
    // 存在的路径——否则一台机器上有旧构建就会把这条测试变成假失败。
    const startErrors: string[] = []
    let client: FemrsSidecarClient | undefined
    for (const binaryPath of candidates) {
      const attempt = new FemrsSidecarClient({ binaryPath })
      try {
        await attempt.ensureStarted()
        client = attempt
        break
      } catch (error) {
        startErrors.push(`${binaryPath}: ${(error as Error).message}`)
        await attempt.shutdown().catch(() => {})
      }
    }

    if (client === undefined) {
      t.skip(
        `没有支持 --sidecar 协议的原生 femrs 二进制（探测 ${candidates.length} 个均握手失败：${startErrors.join(' | ')}）`,
      )
      return
    }

    const activeClient = client
    try {
      const info = await activeClient.ensureStarted()
      assert.equal(info.protocolVersion, 1)
      assert.ok(info.threads >= 1)
      assert.equal(await activeClient.ping(), true)

      // 1D 轴力杆解析解校验：u = F * L / (E * A) = 1000 * 5 / (200e9 * 0.01) = 2.5e-6
      const makeTrussJob = (id: string, force: number) => ({
        id,
        analysis: 'linear' as const,
        options: { solver: 'ldlt' as const },
        model: {
          ndf: 1,
          nodes: [
            { id: 1, coords: [0, 0, 0] },
            { id: 2, coords: [5, 0, 0] },
          ],
          elements: [{ kind: 'truss', id: 1, nodes: [1, 2], e: 200e9, a: 0.01, dim: 1 }],
          restraints: [{ node: 1, dofs: [0] }],
        },
        loads: [{ node: 2, dof: 0, value: force }],
      })

      const solved = await activeClient.solve(makeTrussJob('truss-1', 1000))
      assert.equal(solved.type, 'result')
      const payload = solved['payload'] as { displacements: number[]; reactions: number[] }
      const analytic = (1000 * 5) / (200e9 * 0.01)
      assert.ok(
        Math.abs(payload.displacements[1]! - analytic) / analytic < 1e-12,
        `expected ${analytic}, got ${payload.displacements[1]}`,
      )
      assert.ok(Math.abs(payload.reactions[0]! + 1000) < 1e-9)

      // 原生多线程 batch_solve（4 工况并行且保序）
      const batch = await activeClient.batchSolve({
        jobs: [1, 2, 3, 4].map((scale) => makeTrussJob(`case-${scale}`, 1000 * scale)),
      })
      assert.equal(batch.type, 'batch_result')
      const batchResults = batch['results'] as {
        id: string
        payload: { displacements: number[] }
      }[]
      assert.equal(batchResults.length, 4)
      assert.deepEqual(
        batchResults.map((r) => r.id),
        ['case-1', 'case-2', 'case-3', 'case-4'],
      )
      assert.ok(Math.abs(batchResults[3]!.payload.displacements[1]! - analytic * 4) / (analytic * 4) < 1e-12)
    } finally {
      await activeClient.shutdown()
    }
  })
})
