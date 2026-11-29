/**
 * 原生 OCCT 工厂骨架（K1）的契约测试。
 *
 * 锁的是**失败语义**：没有 sidecar、路径不存在、探测失败、探测抛错、探测
 * 通过但 RPC 未实现——五种情况都必须以 `geometry-native-unavailable` 结束，
 * 且 message 能指出下一步。K1 不生产 native 内核，所以这里不测几何结果。
 */

import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import { isSolidKernelError } from '@zhuoju36/bio-solid'

import {
  NATIVE_BIN_ENV,
  NATIVE_SETUP_HINT,
  NativeOcctKernelFactory,
  probeNativeSidecarUnavailable,
} from './solid-native.ts'

function expectNativeUnavailable(promise: Promise<unknown>): Promise<void> {
  return assert.rejects(
    promise,
    (error: unknown) =>
      isSolidKernelError(error) && error.code === 'geometry-native-unavailable',
  )
}

describe('NativeOcctKernelFactory 骨架', () => {
  test('缺省探测明确报告"握手未实现"（不把文件存在当可用）', async () => {
    const probed = await probeNativeSidecarUnavailable()
    assert.equal(probed.ok, false)
    assert.match(probed.reason ?? '', /K2/)
  })

  test('未配置 BIO_OCCT_NATIVE_BIN：probe 返回原因，create 拒绝且可读', async () => {
    // 显式给空串，避免读到开发机上的真实 env。
    const factory = new NativeOcctKernelFactory({ binPath: '' })
    assert.equal(factory.binPath, undefined)
    const probed = await factory.probe()
    assert.equal(probed.ok, false)
    assert.ok((probed.reason ?? '').includes(NATIVE_BIN_ENV), probed.reason)

    await assert.rejects(factory.create(), (error: unknown) => {
      assert.ok(isSolidKernelError(error))
      assert.equal(error.code, 'geometry-native-unavailable')
      assert.ok(error.message.includes(NATIVE_BIN_ENV), error.message)
      assert.ok(error.message.includes(NATIVE_SETUP_HINT), error.message)
      return true
    })
  })

  test('路径不存在：不调用注入的探测，直接给"不存在"原因', async () => {
    let probedPaths = 0
    const factory = new NativeOcctKernelFactory({
      binPath: '/opt/occt/sidecar',
      exists: () => false,
      probe: async () => {
        probedPaths += 1
        return { ok: true }
      },
    })
    const probed = await factory.probe()
    assert.equal(probed.ok, false)
    assert.match(probed.reason ?? '', /不存在/)
    assert.equal(probedPaths, 0)
    await expectNativeUnavailable(factory.create())
  })

  test('探测握手失败：create 带上握手原因（不吞细节）', async () => {
    const factory = new NativeOcctKernelFactory({
      binPath: '/opt/occt/sidecar',
      exists: () => true,
      probe: async () => ({ ok: false, reason: 'sidecar 退出码 127' }),
    })
    await assert.rejects(factory.create(), (error: unknown) => {
      assert.ok(isSolidKernelError(error))
      assert.equal(error.code, 'geometry-native-unavailable')
      assert.ok(error.message.includes('sidecar 退出码 127'), error.message)
      return true
    })
  })

  test('探测实现抛错：探测结果收敛成值，create 以契约错误拒绝', async () => {
    const factory = new NativeOcctKernelFactory({
      binPath: '/opt/occt/sidecar',
      exists: () => true,
      probe: async () => {
        throw new Error('协议版本不匹配')
      },
    })
    const probed = await factory.probe()
    assert.equal(probed.ok, false)
    assert.ok((probed.reason ?? '').includes('协议版本不匹配'), probed.reason)
    await expectNativeUnavailable(factory.create())
  })

  test('探测通过但 RPC 未实现（K1）：明确报告 K2，不返回空壳内核', async () => {
    const factory = new NativeOcctKernelFactory({
      binPath: '/opt/occt/sidecar',
      exists: () => true,
      probe: async () => ({ ok: true, occtVersion: 'occt@7.9.0' }),
    })
    const probed = await factory.probe()
    assert.deepEqual(probed, { ok: true, occtVersion: 'occt@7.9.0' })
    await assert.rejects(factory.create(), (error: unknown) => {
      assert.ok(isSolidKernelError(error))
      assert.equal(error.code, 'geometry-native-unavailable')
      assert.match(error.message, /K2/)
      return true
    })
  })

  test('name 用于溯源，与 wasm 工厂区分', () => {
    assert.equal(new NativeOcctKernelFactory({ binPath: '/x' }).name, 'occt-native')
  })
})
