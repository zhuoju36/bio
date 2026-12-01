/**
 * 几何后端运行时选择（K1）的契约测试。
 *
 * 决策表：
 * - `auto` + 原生可用 → native；不可用 → wasm（原因必须记录）；
 * - `wasm` → 恒 wasm（不探测原生）；
 * - `native` + 不可用 → `geometry-native-unavailable`，**不回退**。
 *
 * 探测与文件系统全部注入：测试不依赖开发机上是否真的装了 sidecar。
 */

import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import { isSolidKernelError } from '@building-in-one/bio-solid'

import { SolidKernelClientFactory } from './solid-kernel.ts'
import { NATIVE_BIN_ENV, NativeOcctKernelFactory } from './solid-native.ts'
import {
  GEOMETRY_RUNTIME_ENV,
  parseGeometryRuntime,
  selectGeometryKernel,
} from './solid-runtime.ts'
import type { NativeProbeResult } from './solid-native.ts'

const PROBE_OK: NativeProbeResult = { ok: true, occtVersion: 'occt@7.9.0' }
const PROBE_FAIL: NativeProbeResult = { ok: false, reason: 'sidecar 退出码 127' }

/** sidecar 配置齐全的环境（探测结果由测试注入）。 */
const WITH_BIN = { [NATIVE_BIN_ENV]: '/opt/occt/sidecar' } as const
const WITHOUT_BIN = {} as const

describe('parseGeometryRuntime', () => {
  test('缺省/空串 → auto；三种取值原样接受（大小写/空白宽容）', () => {
    assert.equal(parseGeometryRuntime(undefined), 'auto')
    assert.equal(parseGeometryRuntime(''), 'auto')
    assert.equal(parseGeometryRuntime('   '), 'auto')
    assert.equal(parseGeometryRuntime('auto'), 'auto')
    assert.equal(parseGeometryRuntime('wasm'), 'wasm')
    assert.equal(parseGeometryRuntime('native'), 'native')
    assert.equal(parseGeometryRuntime(' NATIVE '), 'native')
  })

  test('未知值报 solid-invalid-parameter（拼错不能静默当 auto）', () => {
    for (const raw of ['nativ', 'gpu', '0']) {
      assert.throws(
        () => parseGeometryRuntime(raw),
        (error: unknown) =>
          isSolidKernelError(error) && error.code === 'solid-invalid-parameter',
      )
    }
  })
})

describe('selectGeometryKernel', () => {
  test('BIO_GEOMETRY_RUNTIME=wasm：显式 wasm，不探测原生', async () => {
    let probes = 0
    const selection = await selectGeometryKernel({
      env: { [GEOMETRY_RUNTIME_ENV]: 'wasm', ...WITH_BIN },
      exists: () => true,
      probe: async () => {
        probes += 1
        return PROBE_OK
      },
    })
    assert.equal(selection.runtime, 'wasm')
    assert.equal(selection.backend, 'wasm')
    assert.ok(selection.factory instanceof SolidKernelClientFactory)
    assert.equal(probes, 0, '显式 wasm 时不应探测原生')
    assert.match(selection.reason, /wasm/)
  })

  test('auto + 无 BIO_OCCT_NATIVE_BIN：用 wasm，原因记录"原生不可用"', async () => {
    const selection = await selectGeometryKernel({ env: WITHOUT_BIN, exists: () => true })
    assert.equal(selection.runtime, 'auto')
    assert.equal(selection.backend, 'wasm')
    assert.ok(selection.factory instanceof SolidKernelClientFactory)
    assert.ok(selection.reason.includes(NATIVE_BIN_ENV), selection.reason)
    assert.match(selection.reason, /auto/)
  })

  test('auto + 原生探测通过且完整契约：选 native', async () => {
    const selection = await selectGeometryKernel({
      env: WITH_BIN,
      exists: () => true,
      probe: async () => PROBE_OK,
    })
    assert.equal(selection.runtime, 'auto')
    assert.equal(selection.backend, 'native')
    assert.ok(selection.factory instanceof NativeOcctKernelFactory)
    assert.ok(selection.reason.includes('occt@7.9.0'), selection.reason)
  })

  test('auto + 原生探测失败：用 wasm，但原因必须带上探测失败细节', async () => {
    const selection = await selectGeometryKernel({
      env: WITH_BIN,
      exists: () => true,
      probe: async () => PROBE_FAIL,
    })
    assert.equal(selection.backend, 'wasm')
    assert.ok(selection.reason.includes('sidecar 退出码 127'), selection.reason)
    assert.ok(selection.reason.includes('非静默降级'), selection.reason)
  })

  test('native + 无 BIO_OCCT_NATIVE_BIN：geometry-native-unavailable，不回退 wasm', async () => {
    await assert.rejects(
      selectGeometryKernel({ env: { [GEOMETRY_RUNTIME_ENV]: 'native' }, exists: () => true }),
      (error: unknown) => {
        assert.ok(isSolidKernelError(error))
        assert.equal(error.code, 'geometry-native-unavailable')
        assert.ok(error.message.includes(NATIVE_BIN_ENV), error.message)
        return true
      },
    )
  })

  test('native + 路径不存在：geometry-native-unavailable', async () => {
    await assert.rejects(
      selectGeometryKernel({
        env: { [GEOMETRY_RUNTIME_ENV]: 'native', ...WITH_BIN },
        exists: () => false,
        probe: async () => PROBE_OK,
      }),
      (error: unknown) =>
        isSolidKernelError(error) && error.code === 'geometry-native-unavailable',
    )
  })

  test('native + 探测失败：带上探测原因，绝不返回 wasm 工厂', async () => {
    await assert.rejects(
      selectGeometryKernel({
        env: { [GEOMETRY_RUNTIME_ENV]: 'native', ...WITH_BIN },
        exists: () => true,
        probe: async () => PROBE_FAIL,
      }),
      (error: unknown) => {
        assert.ok(isSolidKernelError(error))
        assert.equal(error.code, 'geometry-native-unavailable')
        assert.ok(error.message.includes('sidecar 退出码 127'), error.message)
        return true
      },
    )
  })

  test('auto + 只有最小几何（contract=minimal）：继续用 wasm，原因写清旧 binary', async () => {
    const selection = await selectGeometryKernel({
      env: WITH_BIN,
      exists: () => true,
      probe: async () => ({ ...PROBE_OK, contract: 'minimal' }),
    })
    assert.equal(selection.backend, 'wasm')
    assert.ok(selection.reason.includes('旧 sidecar'), selection.reason)
    assert.ok(selection.reason.includes('非静默降级'), selection.reason)
  })

  test('native + 只有最小几何：仍按显式配置选 native（旧 binary 未绑方法由 create 拒绝）', async () => {
    const selection = await selectGeometryKernel({
      env: { [GEOMETRY_RUNTIME_ENV]: 'native', ...WITH_BIN },
      exists: () => true,
      probe: async () => ({ ...PROBE_OK, contract: 'minimal' }),
    })
    assert.equal(selection.backend, 'native')
    assert.ok(selection.reason.includes('旧 sidecar'), selection.reason)
  })

  test('native + 探测通过：选 native（RPC 的失败留给 create 报）', async () => {
    const selection = await selectGeometryKernel({
      env: { [GEOMETRY_RUNTIME_ENV]: 'native', ...WITH_BIN },
      exists: () => true,
      probe: async () => PROBE_OK,
    })
    assert.equal(selection.runtime, 'native')
    assert.equal(selection.backend, 'native')
    assert.ok(selection.factory instanceof NativeOcctKernelFactory)
  })

  test('未知 BIO_GEOMETRY_RUNTIME 值：solid-invalid-parameter（不默默用 wasm）', async () => {
    await assert.rejects(
      selectGeometryKernel({
        env: { [GEOMETRY_RUNTIME_ENV]: 'nativ' },
        exists: () => true,
      }),
      (error: unknown) =>
        isSolidKernelError(error) && error.code === 'solid-invalid-parameter',
    )
  })
})
