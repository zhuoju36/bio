/**
 * 原生 OCCT 工厂（K2/K3）的契约测试。
 *
 * 锁的是**失败语义 + 打开路径**：没有 sidecar、路径不存在、探测失败、探测
 * 抛错、探测通过后打开内核失败——都以 `geometry-native-unavailable` 结束，
 * 且 message 能指出下一步；探测通过且打开成功时，返回的是真实
 * `NativeOcctKernel`（最小内核），不再以"K3 未实现"拒绝。
 *
 * 真机几何在 `@building-in-one/bio-occt-native` 的 `kernel.integration.test.ts`，
 * 本文件用内存传输替身，不替代它们。
 */

import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { describe, test } from 'node:test'

import { isSolidKernelError } from '@building-in-one/bio-solid'
import { NativeOcctKernel } from '@building-in-one/bio-occt-native'
import type {
  NativeOcctKernelTransport,
  NativeSidecarHandshake,
} from '@building-in-one/bio-occt-native'

import {
  NATIVE_BIN_ENV,
  NATIVE_SETUP_HINT,
  NativeOcctKernelFactory,
  probeNativeSidecarHandshake,
} from './solid-native.ts'

function expectNativeUnavailable(promise: Promise<unknown>): Promise<void> {
  return assert.rejects(
    promise,
    (error: unknown) =>
      isSolidKernelError(error) && error.code === 'geometry-native-unavailable',
  )
}

/** 只够打开 `NativeOcctKernel` 的内存传输；工厂测试不关心几何数值。 */
function fakeTransport(): NativeOcctKernelTransport {
  const handshake: NativeSidecarHandshake = {
    protocolVersion: 1,
    occtVersion: '7.9.1-test',
    pid: 1,
    capabilities: {
      status: true,
      tessellateBox: true,
      tessellateSphere: true,
      filletBox: true,
      createBsplineSurface: true,
      readSurfaceControlNet: true,
      setSurfacePole: true,
      rebuildFace: true,
      meshToBrep: true,
      importBrepJson: true,
      filletBrepEdges: true,
      untrimBrepFace: true,
      blendBrepEdges: true,
      blendBrepSurfaces: true,
      networkSurface: true,
      matchSurface: true,
      brepImport: false,
      brepExport: false,
      stlExport: false,
      stepImport: false,
      igesImport: false,
      stepExport: false,
      igesExport: false,
      bodyCreate: false,
      bodyBoolean: false,
      bodyTransform: false,
      bodyTessellate: false,
      bodyQuery: false,
      bodyDispose: false,
      solidKernel: false,
    },
    limits: {
      maxSessions: 4,
      maxShapesPerSession: 64,
      maxLineChars: 1024 * 1024,
      maxTriangles: 1000,
    },
  }
  return {
    async start() {
      return handshake
    },
    async createSession() {
      return 'session-1'
    },
    async disposeSession() {
      return true
    },
    async status() {
      return { occtVersion: '7.9.1-test', uptimeMs: 1, sessions: 1, shapes: 0 }
    },
    async createBsplineSurface() {
      throw new Error('工厂测试不调用控制网')
    },
    async readSurfaceControlNet() {
      throw new Error('工厂测试不调用控制网')
    },
    async setSurfacePole() {
      throw new Error('工厂测试不调用控制网')
    },
    async rebuildFace() {
      throw new Error('工厂测试不调用控制网')
    },
    async close() {
      // 幂等空实现。
    },
  } satisfies NativeOcctKernelTransport
}

describe('NativeOcctKernelFactory 骨架', () => {
  test('默认探测真的 spawn：路径不存在时返回可读原因（不抛）', async () => {
    const probed = await probeNativeSidecarHandshake('/nonexistent/bio-occt-sidecar')
    assert.equal(probed.ok, false)
    assert.match(probed.reason ?? '', /不存在|找不到/)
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

  test('探测通过（contract=minimal）：create 打开最小内核，不再以 K3 未实现拒绝', async () => {
    let openedPath: string | undefined
    const factory = new NativeOcctKernelFactory({
      binPath: '/opt/occt/sidecar',
      exists: () => true,
      probe: async () => ({
        ok: true,
        occtVersion: '7.9.1',
        contract: 'minimal',
      }),
      openKernel: async (binPath) => {
        openedPath = binPath
        return NativeOcctKernel.open(fakeTransport())
      },
    })
    const probed = await factory.probe()
    assert.deepEqual(probed, { ok: true, occtVersion: '7.9.1', contract: 'minimal' })
    const kernel = await factory.create()
    assert.equal(openedPath, '/opt/occt/sidecar')
    assert.equal(kernel.version, 'occt@7.9.1-test')
    assert.equal(kernel.capabilities.surfaceControlNet, true)
    assert.equal(kernel.capabilities.untrim, true)
    // 最小内核的 body 能力仍明确不可用。
    assert.equal(kernel.capabilities.curve, false)
    await kernel.close()
  })

  test('探测通过但打开内核失败：仍是 geometry-native-unavailable（不回退 wasm）', async () => {
    const factory = new NativeOcctKernelFactory({
      binPath: '/opt/occt/sidecar',
      exists: () => true,
      probe: async () => ({ ok: true, occtVersion: '7.9.1' }),
      openKernel: async () => {
        throw new Error('sidecar session 创建失败')
      },
    })
    await assert.rejects(factory.create(), (error: unknown) => {
      assert.ok(isSolidKernelError(error))
      assert.equal(error.code, 'geometry-native-unavailable')
      assert.ok(error.message.includes('sidecar session 创建失败'), error.message)
      assert.ok(error.message.includes(NATIVE_SETUP_HINT), error.message)
      return true
    })
  })

  test('name 用于溯源，与 wasm 工厂区分', () => {
    assert.equal(new NativeOcctKernelFactory({ binPath: '/x' }).name, 'occt-native')
  })

  const nativeBin = process.env[NATIVE_BIN_ENV]?.trim()
  const skip =
    nativeBin === undefined || nativeBin === ''
      ? `未设置 ${NATIVE_BIN_ENV}：工厂真机测试跳过（构建见 native/occt-sidecar/README.md）`
      : existsSync(nativeBin)
        ? undefined
        : `${NATIVE_BIN_ENV}=${nativeBin} 不存在`

  test(
    '真机：工厂 create 返回原生内核（status/capabilities/body 可读、可关闭）',
    { skip: skip ?? false },
    async () => {
      const factory = new NativeOcctKernelFactory({ sidecarOptions: { timeoutMs: 30_000 } })
      const kernel = await factory.create()
      try {
        const status = await kernel.status()
        assert.match(status.version, /^occt@\d+\.\d+/)
        assert.equal(status.bodies, 0)
        assert.equal(kernel.capabilities.backend, 'native')
        assert.equal(kernel.capabilities.surfaceControlNet, true)
        assert.equal(kernel.capabilities.untrim, true)
        // K3 完整核心：工厂返回的内核可直接建体/释放。
        const box = await kernel.create({ kind: 'box', size: [1, 1, 1] })
        assert.equal(box.faceCount, 6)
        assert.equal(await kernel.dispose(box.bodyId), true)
      } finally {
        await kernel.close()
      }
    },
  )
})
