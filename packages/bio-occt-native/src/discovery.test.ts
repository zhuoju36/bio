/**
 * 运行时发现与版本闸门测试（K4）。
 *
 * 全部是纯函数/注入探测：候选顺序、显式配置不回退、随包路径、缺文件错误
 * 文案、协议/OCCT 版本判定都不需要真实 sidecar。另有一条用
 * `test/fake-sidecar.mjs` 的客户端集成测试，验证版本闸门真的接进了
 * `start()`（不需要 native binary，也不联网）。
 */

import assert from 'node:assert/strict'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { NativeOcctSidecar } from './client.ts'
import {
  NATIVE_BIN_ENV,
  checkNativeSidecarVersions,
  nativeSidecarCandidates,
  nativeTargetOf,
  planNativeSidecarResolution,
  resolveNativeSidecarBinary,
} from './discovery.ts'
import type { NativeDiscoveryProbe, NativeDiscoverySpec } from './discovery.ts'
import { isNativeOcctSidecarError } from './errors.ts'
import { NATIVE_SIDECAR_PROTOCOL_VERSION } from './protocol-version.ts'

const ROOT = '/opt/bio/packages/bio-occt-native'
const FAKE_SIDECAR = fileURLToPath(new URL('../test/fake-sidecar.mjs', import.meta.url))

function plan(
  overrides: Partial<NativeDiscoverySpec & NativeDiscoveryProbe> = {},
): ReturnType<typeof planNativeSidecarResolution> {
  return planNativeSidecarResolution({
    platform: 'linux',
    arch: 'x64',
    packageRoot: ROOT,
    exists: () => true,
    isExecutable: () => true,
    ...overrides,
  })
}

function codeOf(error: unknown): string | undefined {
  return isNativeOcctSidecarError(error) ? error.code : undefined
}

describe('目标平台（nativeTargetOf）', () => {
  test('linux-x64 是唯一随包发布目标；其它平台明确不支持', () => {
    assert.equal(nativeTargetOf('linux', 'x64'), 'linux-x64')
    assert.equal(nativeTargetOf('darwin', 'arm64'), null)
    assert.equal(nativeTargetOf('win32', 'x64'), null)
    assert.equal(nativeTargetOf('linux', 'arm64'), null)
  })
})

describe('候选路径（nativeSidecarCandidates）', () => {
  test('未设置 env：四条随包路径，顺序固定，路径在包根下', () => {
    const candidates = nativeSidecarCandidates({
      platform: 'linux',
      arch: 'x64',
      packageRoot: ROOT,
    })
    assert.deepEqual(
      candidates.map((candidate) => candidate.path),
      [
        join(ROOT, 'native', 'bin', 'linux-x64', 'bio-occt-sidecar'),
        join(ROOT, 'native', 'bin', 'bio-occt-sidecar'),
        join(ROOT, 'vendor', 'bio-occt-sidecar', 'linux-x64', 'bin', 'bio-occt-sidecar'),
        join(ROOT, 'vendor', 'bio-occt-sidecar', 'bin', 'bio-occt-sidecar'),
      ],
    )
    assert.ok(candidates.every((candidate) => candidate.source === 'package'))
  })

  test('设置了 env：显式候选排在最前且带环境变量名', () => {
    const candidates = nativeSidecarCandidates({
      envValue: '/deploy/bio-occt-sidecar',
      platform: 'linux',
      arch: 'x64',
      packageRoot: ROOT,
    })
    assert.equal(candidates[0]?.path, '/deploy/bio-occt-sidecar')
    assert.equal(candidates[0]?.source, 'env')
    assert.match(candidates[0]?.label ?? '', /BIO_OCCT_NATIVE_BIN/)
  })

  test('不支持的目标平台不生成随包候选（发布包不存在）', () => {
    const candidates = nativeSidecarCandidates({
      platform: 'darwin',
      arch: 'arm64',
      packageRoot: ROOT,
    })
    assert.deepEqual(candidates, [])
  })
})

describe('发现解析（planNativeSidecarResolution）', () => {
  test('显式 env 存在且可执行：选中 env，标记 source=env', () => {
    const resolution = plan({ envValue: '/deploy/bio-occt-sidecar' })
    assert.equal(resolution.ok, true)
    assert.equal(resolution.binPath, '/deploy/bio-occt-sidecar')
    assert.equal(resolution.source, 'env')
    assert.equal(resolution.target, 'linux-x64')
    assert.deepEqual(resolution.attempts, [])
  })

  test('env 指向不存在的文件：失败且**不**回退随包路径', () => {
    const resolution = plan({
      envValue: '/deploy/missing-sidecar',
      exists: (path) => path !== '/deploy/missing-sidecar',
    })
    assert.equal(resolution.ok, false)
    assert.equal(resolution.attempts.length, 1)
    assert.equal(resolution.attempts[0]?.path, '/deploy/missing-sidecar')
    assert.equal(resolution.attempts[0]?.problem, 'missing')
    assert.match(resolution.reason ?? '', /\/deploy\/missing-sidecar/)
    assert.match(resolution.reason ?? '', /不会静默回退/)
  })

  test('env 存在但不可执行：错误提示 chmod +x，而不是笼统"找不到"', () => {
    const resolution = plan({
      envValue: '/deploy/bio-occt-sidecar',
      isExecutable: () => false,
    })
    assert.equal(resolution.ok, false)
    assert.equal(resolution.attempts[0]?.problem, 'not-executable')
    assert.match(resolution.reason ?? '', /chmod \+x/)
  })

  test('未设置 env：命中第一条随包路径', () => {
    const resolution = plan()
    assert.equal(resolution.ok, true)
    assert.equal(
      resolution.binPath,
      join(ROOT, 'native', 'bin', 'linux-x64', 'bio-occt-sidecar'),
    )
    assert.equal(resolution.source, 'package')
  })

  test('第一条随包路径不存在：继续尝试下一条', () => {
    const flat = join(ROOT, 'native', 'bin', 'bio-occt-sidecar')
    const resolution = plan({ exists: (path) => path === flat })
    assert.equal(resolution.ok, true)
    assert.equal(resolution.binPath, flat)
    assert.equal(resolution.attempts.length, 1)
    assert.equal(resolution.attempts[0]?.problem, 'missing')
  })

  test('存在但不可执行的候选被跳过，后面的可执行候选仍然可用', () => {
    const target = join(ROOT, 'native', 'bin', 'linux-x64', 'bio-occt-sidecar')
    const flat = join(ROOT, 'native', 'bin', 'bio-occt-sidecar')
    const resolution = plan({ isExecutable: (path) => path !== target })
    assert.equal(resolution.ok, true)
    assert.equal(resolution.binPath, flat)
    assert.equal(resolution.attempts[0]?.problem, 'not-executable')
  })

  test('全部缺失：失败原因列出每条路径与修复指引', () => {
    const resolution = plan({ exists: () => false })
    assert.equal(resolution.ok, false)
    assert.equal(resolution.attempts.length, 4)
    const reason = resolution.reason ?? ''
    // 路径用 join 拼，分隔符随主机（Windows 是 \），断言不能把 / 写死。
    assert.match(reason, /native[\\/]bin/)
    assert.match(reason, /BIO_OCCT_NATIVE_BIN/)
    assert.match(reason, /package-sidecar\.mjs/)
    assert.match(reason, /docs[\\/]native-occt-packaging\.md/)
  })

  test('不支持的平台且未显式配置：明确说只发布 linux-x64', () => {
    const resolution = plan({
      platform: 'darwin',
      arch: 'arm64',
      packageRoot: '/opt/bio',
    })
    assert.equal(resolution.ok, false)
    assert.equal(resolution.attempts.length, 0)
    assert.match(resolution.reason ?? '', /darwin-arm64/)
    assert.match(resolution.reason ?? '', /linux-x64/)
    assert.match(resolution.reason ?? '', /BIO_OCCT_NATIVE_BIN/)
  })

  test('不支持的平台 + 显式 env 可用：尊重用户自己的构建', () => {
    const resolution = plan({
      envValue: '/usr/local/bin/bio-occt-sidecar',
      platform: 'darwin',
      arch: 'arm64',
    })
    assert.equal(resolution.ok, true)
    assert.equal(resolution.target, undefined)
  })

  test('空字符串 env 视为未设置（不要生成空路径候选）', () => {
    const resolution = plan({ envValue: '   ' })
    assert.equal(resolution.ok, true)
    assert.equal(resolution.source, 'package')
  })
})

describe('真实文件系统解析（resolveNativeSidecarBinary）', () => {
  test('包目录不存在且未配置 env：返回可读失败原因（失败是值，不抛）', () => {
    const resolution = resolveNativeSidecarBinary({
      envValue: '',
      platform: 'linux',
      arch: 'x64',
      packageRoot: '/nonexistent/bio-occt-native',
    })
    assert.equal(resolution.ok, false)
    const reason = resolution.reason ?? ''
    assert.match(reason, /找不到/)
    assert.match(reason, /BIO_OCCT_NATIVE_BIN/)
    assert.match(reason, /native\/occt-sidecar\/README\.md|packaging/)
  })
})

describe('版本/协议闸门（checkNativeSidecarVersions）', () => {
  test('协议与 OCCT 版本都匹配：ok，无问题', () => {
    const check = checkNativeSidecarVersions({
      handshakeProtocolVersion: NATIVE_SIDECAR_PROTOCOL_VERSION,
      actualOcctVersion: '7.9.1',
      expectedOcctVersion: '7.9',
    })
    assert.equal(check.ok, true)
    assert.deepEqual(check.problems, [])
  })

  test('握手没报协议版本：protocol-missing（不是悄悄放行）', () => {
    const check = checkNativeSidecarVersions({
      handshakeProtocolVersion: undefined,
      actualOcctVersion: '7.9.1',
    })
    assert.equal(check.ok, false)
    assert.equal(check.problems[0]?.code, 'protocol-missing')
  })

  test('协议版本不一致：消息同时给出双方版本与升级提示', () => {
    const check = checkNativeSidecarVersions({
      handshakeProtocolVersion: 2,
      actualOcctVersion: '7.9.1',
    })
    assert.equal(check.ok, false)
    assert.equal(check.problems[0]?.code, 'protocol-mismatch')
    assert.match(check.problems[0]?.message ?? '', /2/)
    assert.match(check.problems[0]?.message ?? '', new RegExp(String(NATIVE_SIDECAR_PROTOCOL_VERSION)))
    assert.match(check.problems[0]?.message ?? '', /升级/)
  })

  test('握手没报 OCCT 版本：occt-version-missing', () => {
    const check = checkNativeSidecarVersions({
      handshakeProtocolVersion: 1,
      actualOcctVersion: undefined,
    })
    assert.equal(check.ok, false)
    assert.equal(check.problems[0]?.code, 'occt-version-missing')
  })

  test('OCCT 版本不是合法版本号：occt-version-invalid', () => {
    const check = checkNativeSidecarVersions({
      handshakeProtocolVersion: 1,
      actualOcctVersion: 'opencascade',
    })
    assert.equal(check.ok, false)
    assert.equal(check.problems[0]?.code, 'occt-version-invalid')
  })

  test('OCCT 主次版本不一致：occt-version-mismatch，给期望/实际', () => {
    const check = checkNativeSidecarVersions({
      handshakeProtocolVersion: 1,
      actualOcctVersion: '7.8.2',
      expectedOcctVersion: '7.9.1',
    })
    assert.equal(check.ok, false)
    const message = check.problems[0]?.message ?? ''
    assert.equal(check.problems[0]?.code, 'occt-version-mismatch')
    assert.match(message, /7\.8\.2/)
    assert.match(message, /7\.9\.1/)
  })

  test('期望值本身非法：occt-version-invalid（配置错误与构建错误分开报）', () => {
    const check = checkNativeSidecarVersions({
      handshakeProtocolVersion: 1,
      actualOcctVersion: '7.9.1',
      expectedOcctVersion: 'latest',
    })
    assert.equal(check.ok, false)
    assert.equal(check.problems[0]?.code, 'occt-version-invalid')
  })

  test('客户端协议常量与打包脚本共用同一来源（=1）', () => {
    assert.equal(NATIVE_SIDECAR_PROTOCOL_VERSION, 1)
  })
})

describe('客户端接入（start 的版本闸门）', () => {
  test('expectedOcctVersion 与握手不符：拒绝启动，错误码 sidecar-version-mismatch', async () => {
    const client = new NativeOcctSidecar({
      binPath: process.execPath,
      args: [FAKE_SIDECAR, 'normal'],
      expectedOcctVersion: '7.8',
      timeoutMs: 2_000,
      startupTimeoutMs: 2_000,
      closeGraceMs: 500,
    })
    try {
      await assert.rejects(client.start(), (error: unknown) => {
        assert.equal(codeOf(error), 'sidecar-version-mismatch')
        assert.match(error instanceof Error ? error.message : '', /OCCT/)
        return true
      })
      assert.equal(client.started, false)
    } finally {
      await client.close()
    }
  })

  test('expectedOcctVersion 为 7.9（次版本）时接受 7.9.1-test 替身', async () => {
    const client = new NativeOcctSidecar({
      binPath: process.execPath,
      args: [FAKE_SIDECAR, 'normal'],
      expectedOcctVersion: '7.9',
      timeoutMs: 2_000,
      startupTimeoutMs: 2_000,
      closeGraceMs: 500,
    })
    try {
      const handshake = await client.start()
      assert.equal(handshake.occtVersion, '7.9.1-test')
      assert.equal(client.started, true)
    } finally {
      await client.close()
    }
  })

  test('显式空 binPath 仍立刻报错（不静默改走发现）', () => {
    assert.throws(
      () => new NativeOcctSidecar({ binPath: '' }),
      (error: unknown) => {
        assert.equal(codeOf(error), 'sidecar-missing')
        assert.ok((error instanceof Error ? error.message : '').includes(NATIVE_BIN_ENV))
        return true
      },
    )
  })
})
