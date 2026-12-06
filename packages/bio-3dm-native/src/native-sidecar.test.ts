/**
 * `bio-3dm-native` 的原生 C++ 后端单测：**不需要 OpenNURBS 构建**。
 *
 * 覆盖四类决策点：
 *  1. 二进制发现优先级：`BIO_3DM_NATIVE_BIN` → 仓库构建产物 → `PATH`；
 *  2. 显式配置不可用时**不静默回退**（这是验收“走的是 C++ 二进制”的前提）；
 *  3. spawn 参数：路径含空格/Unicode 时不经过 shell 二次解析；
 *  4. 超时 / 非零退出 / 坏 JSON 的错误码映射，以及 `stats.backend` 标记。
 *
 * 假二进制是 Node 脚本 + chmod +x（见 `test/fixtures/fake-native-sidecar.mjs`），
 * 真实二进制与真实 3dm 对拍在 `native.integration.test.ts`。
 */

import assert from 'node:assert/strict'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { findGeoObject, validateArchDocument } from '@building-in-one/bio-geo'

import { import3dmFromPath } from './import.ts'
import {
  NATIVE_3DM_BIN_ENV,
  native3dmBinaryCandidates,
  planNative3dmBinaryResolution,
  resolveNative3dmBinary,
} from './sidecar.ts'
import { Bio3dmNativeError } from './types.ts'
import type { Import3dmFromPathOptions } from './types.ts'

const FAKE_BINARY = fileURLToPath(
  new URL('../test/fixtures/fake-native-sidecar.mjs', import.meta.url),
)
const FAKE_PYTHON_SIDECAR = fileURLToPath(
  new URL('../test/fixtures/fake-sidecar.mjs', import.meta.url),
)

let tempDir = ''
let emptyRepoRoot = ''
let fakeBinaryPath = ''
let dummyFile = ''

/**
 * 造一个“目录名/文件名含空格与中文”的可执行文件：Linux 的 execve 接受任意
 * 字节路径，真正容易出问题的是 Node 的 spawn 参数拼接或 shell 解析，这里
 * 刻意把两类字符都塞进路径。
 */
function installFakeBinary(dir: string, name: string): string {
  const target = join(dir, name)
  copyFileSync(FAKE_BINARY, target)
  chmodSync(target, 0o755)
  return target
}

before(() => {
  tempDir = mkdtempSync(join(tmpdir(), 'bio-3dm-native-bin '))
  emptyRepoRoot = mkdtempSync(join(tmpdir(), 'bio-3dm-native-empty-repo-'))
  const unicodeDir = join(tempDir, '中文 bin 目录')
  // 建一个含空格/中文的子目录放二进制。
  mkdirSync(unicodeDir, { recursive: true })
  fakeBinaryPath = installFakeBinary(unicodeDir, '3dm-sidecar')
  dummyFile = join(tempDir, '带 空格 的模型.3dm')
  writeFileSync(dummyFile, 'fake 3dm payload')
})

after(() => {
  if (tempDir !== '') rmSync(tempDir, { recursive: true, force: true })
  if (emptyRepoRoot !== '') rmSync(emptyRepoRoot, { recursive: true, force: true })
})

function assertErrorCode(error: unknown, code: string): asserts error is Bio3dmNativeError {
  assert.ok(error instanceof Bio3dmNativeError, `期望 Bio3dmNativeError，实际 ${String(error)}`)
  assert.equal(error.code, code)
}

/** 在“没有二进制”的确定环境里跑：repoRoot 指向空目录、PATH 为空。 */
function noBinaryDiscovery(): { envValue: string; pathValue: string; repoRoot: string } {
  return { envValue: '', pathValue: '', repoRoot: emptyRepoRoot }
}

function runNative(
  mode: string | undefined,
  overrides: Import3dmFromPathOptions = {},
): ReturnType<typeof import3dmFromPath> {
  return import3dmFromPath(dummyFile, {
    backend: 'native',
    binaryPath: fakeBinaryPath,
    timeoutMs: 10_000,
    ...(mode !== undefined ? { env: { FAKE_NATIVE_BIN_MODE: mode } } : {}),
    ...overrides,
  })
}

/* ─────────────────────────── 二进制发现 ─────────────────────────── */

test('发现：候选顺序是 env → 构建产物 → PATH', () => {
  const candidates = native3dmBinaryCandidates({
    envValue: '/opt/bio/3dm-sidecar',
    repoRoot: '/repo',
    pathValue: '/usr/local/bin:/usr/bin',
    pathDelimiter: ':',
  })
  assert.deepEqual(
    candidates.map((candidate) => [candidate.source, candidate.path]),
    [
      ['env', '/opt/bio/3dm-sidecar'],
      ['build', '/repo/tools/3dm-sidecar/build/cmake/3dm-sidecar'],
      ['build', '/repo/tools/3dm-sidecar/build/3dm-sidecar'],
      ['build', '/repo/tools/3dm-sidecar/build/bin/3dm-sidecar'],
      ['path', '/usr/local/bin/3dm-sidecar'],
      ['path', '/usr/bin/3dm-sidecar'],
    ],
  )
})

test('发现：ENV 显式配置优先，且文件存在即可执行才算命中', () => {
  const envPath = '/custom dir/3dm-sidecar'
  const resolution = planNative3dmBinaryResolution({
    envValue: envPath,
    repoRoot: '',
    pathValue: '',
    exists: (path) => path === envPath,
    isExecutable: (path) => path === envPath,
  })
  assert.equal(resolution.ok, true)
  assert.equal(resolution.binPath, envPath)
  assert.equal(resolution.source, 'env')
  // 显式配置命中后不再探测构建产物/PATH。
  assert.equal(resolution.attempts.length, 0)
})

test('发现：ENV 不可用时立即失败，不回退构建产物或 PATH', () => {
  for (const problem of ['missing', 'not-executable'] as const) {
    const resolution = planNative3dmBinaryResolution({
      envValue: '/bad/3dm-sidecar',
      repoRoot: '/repo',
      pathValue: '/usr/bin',
      // 构建产物/PATH 都可用，但显式 env 配置有问题时必须立即失败。
      exists: (path) => path !== '/bad/3dm-sidecar' || problem === 'not-executable',
      isExecutable: (path: string) => path !== '/bad/3dm-sidecar',
    })
    assert.equal(resolution.ok, false)
    assert.equal(resolution.attempts.length, 1)
    assert.equal(resolution.attempts[0]?.source, 'env')
    assert.equal(resolution.attempts[0]?.problem, problem)
    assert.match(resolution.reason ?? '', new RegExp(NATIVE_3DM_BIN_ENV))
  }
})

test('发现：构建产物先于 PATH；不可执行的构建产物被跳过但不阻断后续', () => {
  const buildPath = '/repo/tools/3dm-sidecar/build/cmake/3dm-sidecar'
  const pathPath = '/opt/bi n/3dm-sidecar'
  const resolution = planNative3dmBinaryResolution({
    envValue: '',
    repoRoot: '/repo',
    pathValue: `/opt/bi n`,
    pathDelimiter: ':',
    exists: (path) => path === buildPath || path === pathPath,
    isExecutable: (path) => path === pathPath,
  })
  assert.equal(resolution.ok, true)
  assert.equal(resolution.binPath, pathPath)
  assert.equal(resolution.source, 'path')
  // 构建产物那条记成“存在但不可执行”，且 PATH 里的空格路径原样保留。
  assert.ok(
    resolution.attempts.some(
      (attempt) => attempt.path === buildPath && attempt.problem === 'not-executable',
    ),
  )
})

test('发现：真实文件系统上目录名/可执行位判定（含空格与中文）', () => {
  // repoRoot 里按 build/cmake 布局放一个可执行假二进制。
  const repoRoot = mkdtempSync(join(tmpdir(), 'bio-3dm-native-repo-'))
  try {
    const buildDir = join(repoRoot, 'tools', '3dm-sidecar', 'build', 'cmake')
    mkdirSync(buildDir, { recursive: true })
    installFakeBinary(buildDir, '3dm-sidecar')

    const resolution = resolveNative3dmBinary({ envValue: '', repoRoot, pathValue: '' })
    assert.equal(resolution.ok, true)
    assert.equal(resolution.source, 'build')
    assert.equal(resolution.binPath, join(buildDir, '3dm-sidecar'))

    // 同目录放一个没有执行位的文件 → 应被记为 not-executable。
    const noExec = join(buildDir, 'no-exec')
    writeFileSync(noExec, '#!/bin/sh\nexit 0\n')
    const noExecResolution = resolveNative3dmBinary({
      envValue: noExec,
      repoRoot,
      pathValue: '',
    })
    assert.equal(noExecResolution.ok, false)
    assert.equal(noExecResolution.attempts[0]?.problem, 'not-executable')
  } finally {
    rmSync(repoRoot, { recursive: true, force: true })
  }

  // 临时目录本身含空格；上面的 fakeBinaryPath 也含中文，确认直接解析可用。
  const direct = resolveNative3dmBinary({ envValue: fakeBinaryPath, repoRoot: '', pathValue: '' })
  assert.equal(direct.ok, true)
  assert.equal(direct.binPath, fakeBinaryPath)
})

test('发现：PATH 上的 3dm-sidecar（路径含空格与中文）', () => {
  const resolution = resolveNative3dmBinary({ envValue: '', repoRoot: '', pathValue: join(fakeBinaryPath, '..') })
  assert.equal(resolution.ok, true)
  assert.equal(resolution.binPath, fakeBinaryPath)
  assert.equal(resolution.source, 'path')
})

/* ─────────────────────────── spawn / 协议 ─────────────────────────── */

test('原生后端：spawn 参数与协议映射（路径含空格/Unicode）', async () => {
  const { document, warnings, stats } = await runNative(undefined)

  assert.equal(stats.backend, 'native-cpp')
  assert.equal(stats.sidecarBinaryPath, fakeBinaryPath)
  assert.equal(stats.importedObjects, 1)
  assert.equal(document.objects.length, 1)
  const point = findGeoObject(document, 'pt-1')
  if (point?.kind !== 'point') assert.fail(`期望 point，实际 ${point?.kind}`)
  assert.deepEqual(point.point, [1, 2, 3])
  // 假二进制把 argv[1] 原样回传：没有 shell 二次解析，空格/中文都完整。
  assert.ok(
    warnings.some((warning) => warning === `argv:${dummyFile}`),
    `argv 应原样传给二进制：${JSON.stringify(warnings)}`,
  )
  // 显式 backend='native' 时不应出现“回退 Python”的 warning。
  assert.ok(!warnings.some((warning) => warning.includes('回退 Python')))
})

test('原生后端：非零退出码 → exit，message 带退出码与 stderr', async () => {
  await assert.rejects(runNative('stderr-exit'), (error: unknown) => {
    assertErrorCode(error, 'bio-3dm-native-exit')
    assert.match(error.message, /退出码 3/)
    assert.match(error.message, /boom/)
    return true
  })
})

test('原生后端：解析中途崩溃（无 done 且非零退出）→ exit', async () => {
  // 进程先写了 header 再异常退出：没有 done 本身就是硬失败，exit 比 protocol
  // 更准确（protocol 留给“进程正常退出但输出结构不对”）。
  await assert.rejects(runNative('crash'), (error: unknown) => {
    assertErrorCode(error, 'bio-3dm-native-exit')
    assert.match(error.message, /退出码 7/)
    return true
  })
})

test('原生后端：坏 JSON → protocol，带行号', async () => {
  await assert.rejects(runNative('bad-json'), (error: unknown) => {
    assertErrorCode(error, 'bio-3dm-native-protocol')
    assert.match(error.message, /第 1 行/)
    return true
  })
})

test('原生后端：error 行 → sidecar-error，保留原始 code', async () => {
  await assert.rejects(runNative('error-record'), (error: unknown) => {
    assertErrorCode(error, 'bio-3dm-native-sidecar-error')
    assert.equal(error.details?.['sidecarCode'], 'read-failed')
    return true
  })
})

test('原生后端：超时 → timeout，并 SIGKILL 子进程', async () => {
  await assert.rejects(
    runNative('timeout', { timeoutMs: 300 }),
    (error: unknown) => {
      assertErrorCode(error, 'bio-3dm-native-timeout')
      assert.match(error.message, /300 ms/)
      return true
    },
  )
})

test('原生后端：显式 binaryPath 不存在 → unavailable（不静默回退 Python）', async () => {
  await assert.rejects(
    import3dmFromPath(dummyFile, {
      backend: 'native',
      binaryPath: join(tempDir, '不存在 的 sidecar'),
      env: { FAKE_NATIVE_BIN_MODE: 'default' },
    }),
    (error: unknown) => {
      assertErrorCode(error, 'bio-3dm-native-unavailable')
      assert.match(error.message, /找不到原生 3dm sidecar/)
      return true
    },
  )
})

test('原生后端：only env 配置不可用时 → unavailable，且原因说明显式配置', async () => {
  await assert.rejects(
    import3dmFromPath(dummyFile, {
      backend: 'native',
      binaryDiscovery: {
        envValue: join(tempDir, 'missing-binary'),
        pathValue: '',
        repoRoot: emptyRepoRoot,
      },
    }),
    (error: unknown) => {
      assertErrorCode(error, 'bio-3dm-native-unavailable')
      assert.match(error.message, new RegExp(NATIVE_3DM_BIN_ENV))
      assert.match(error.message, /不会静默回退/)
      return true
    },
  )
})

/* ─────────────────────────── 回退 ─────────────────────────── */

test('auto：找不到二进制时回退 Python，并把 backend/原因写进结果', async () => {
  const { stats, warnings, document } = await import3dmFromPath(dummyFile, {
    backend: 'auto',
    binaryDiscovery: noBinaryDiscovery(),
    pythonPath: process.execPath,
    sidecarPath: FAKE_PYTHON_SIDECAR,
    timeoutMs: 10_000,
    env: { FAKE_SIDECAR_MODE: 'default' },
  })
  assert.equal(stats.backend, 'python')
  assert.equal(stats.sidecarBinaryPath, undefined)
  assert.equal(document.objects.length, 7)
  assert.ok(
    warnings.some(
      (warning) => warning.includes('回退 Python') && warning.includes('3dm-sidecar'),
    ),
    `应有一条显式回退 warning：${JSON.stringify(warnings)}`,
  )
})

test('backend=python：不探测二进制，直接走 Python（旧调用语义）', async () => {
  const { stats, warnings } = await import3dmFromPath(dummyFile, {
    backend: 'python',
    pythonPath: process.execPath,
    sidecarPath: FAKE_PYTHON_SIDECAR,
    timeoutMs: 10_000,
    env: { FAKE_SIDECAR_MODE: 'default' },
  })
  assert.equal(stats.backend, 'python')
  assert.ok(!warnings.some((warning) => warning.includes('回退 Python')))
})

test('binaryPath 与 backend=auto 同时给出 → unavailable（避免意图不清）', async () => {
  await assert.rejects(
    import3dmFromPath(dummyFile, { backend: 'auto', binaryPath: fakeBinaryPath }),
    (error: unknown) => {
      assertErrorCode(error, 'bio-3dm-native-unavailable')
      return true
    },
  )
})

// 确认测试辅助文件真的存在（否则上面的 before 会在不同 Node 版本下静默跳过）。
test('测试夹具存在', () => {
  assert.ok(existsSync(FAKE_BINARY))
  assert.ok(existsSync(FAKE_PYTHON_SIDECAR))
})

test('binaryPath 与 backend=python 同时给出 → unavailable（意图冲突）', async () => {
  await assert.rejects(
    import3dmFromPath(dummyFile, { backend: 'python', binaryPath: fakeBinaryPath }),
    (error: unknown) => {
      assertErrorCode(error, 'bio-3dm-native-unavailable')
      return true
    },
  )
})

test('R3：native 顶层 typed 曲线按类型落文档（line/polyline/arc/circle→arc/ellipse/nurbs）', async () => {
  const result = await import3dmFromPath(dummyFile, {
    binaryPath: fakeBinaryPath,
    backend: 'native',
    timeoutMs: 10_000,
    maxBreps: 0,
    env: { FAKE_NATIVE_BIN_MODE: 'typed-curves' },
  })
  const kinds = result.document.objects.map((object) => object.kind).sort()
  assert.deepEqual(kinds, ['arc', 'arc', 'ellipse', 'line', 'nurbs-curve', 'polyline'])
  const ellipse = result.document.objects.find((object) => object.kind === 'ellipse')
  assert.ok(ellipse !== undefined && ellipse.kind === 'ellipse')
  // mm → m，半径 3000 mm / 2000 mm。
  assert.equal(ellipse.majorRadius, 3)
  assert.equal(ellipse.minorRadius, 2)
  assert.deepEqual(ellipse.xAxis, [1, 0, 0])
  assert.deepEqual(validateArchDocument(result.document), [])
})
