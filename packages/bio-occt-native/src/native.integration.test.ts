/**
 * 原生 OCCT sidecar 真机集成测试（K2）。
 *
 * ## 为什么默认 skip
 *
 * 仓库不提交 OCCT 二进制（LGPL + 体积）；没有 `BIO_OCCT_NATIVE_BIN` 的机器
 * 上这组测试**必须显式 skipped**，不能假装通过。构建方式见
 * `native/occt-sidecar/README.md`（`scripts/build-occt-minimal.sh` +
 * `scripts/build-sidecar.sh`）。
 *
 * ## 覆盖范围
 *
 * handshake / status / box / sphere / fillet / B 样条控制网读写 / 未修剪面重建 /
 * 崩溃重启。完整 `SolidKernel`（曲线/曲面/布尔/IO）是 K3，不在这里假装覆盖。
 */

import assert from 'node:assert/strict'
import { accessSync, constants, existsSync } from 'node:fs'
import { after, before, describe, test } from 'node:test'

import { validateMesh } from '@zhuoju36/bio-solid'

import { NativeOcctSidecar, isNativeOcctSidecarError } from './index.ts'

function nativeBin(): string | undefined {
  const raw = process.env['BIO_OCCT_NATIVE_BIN']
  return raw === undefined || raw.trim() === '' ? undefined : raw.trim()
}

function skipReason(): string | undefined {
  const bin = nativeBin()
  if (bin === undefined) {
    return (
      '未设置 BIO_OCCT_NATIVE_BIN：原生 OCCT sidecar 未构建/未安装；' +
      '传输层由 client.test.ts 的 fake sidecar 覆盖，真机几何需按 native/occt-sidecar/README.md 构建'
    )
  }
  if (!existsSync(bin)) {
    return `BIO_OCCT_NATIVE_BIN=${bin} 不存在`
  }
  try {
    accessSync(bin, constants.X_OK)
  } catch {
    return `BIO_OCCT_NATIVE_BIN=${bin} 不可执行`
  }
  return undefined
}

const skip = skipReason()

describe('原生 OCCT sidecar 真机', () => {
  if (skip !== undefined) {
    // 用一条显式 skipped 的测试而不是空 suite：node:test 的摘要必须把
    // "跳过几条/为什么"写出来，避免"0 tests = 通过"的假绿。
    test('原生 OCCT sidecar 真机（skipped）', { skip }, () => {
      assert.fail('存在 BIO_OCCT_NATIVE_BIN 时不应执行到这条占位测试')
    })
    return
  }

  let client: NativeOcctSidecar
  let sessionId: string

  before(async () => {
    const bin = nativeBin()
    if (bin === undefined) throw new Error('skip 判定失效：缺少 BIO_OCCT_NATIVE_BIN')
    client = new NativeOcctSidecar({ binPath: bin, timeoutMs: 30_000, startupTimeoutMs: 15_000 })
    await client.start()
    sessionId = await client.createSession()
  })

  after(async () => {
    if (client !== undefined) await client.close()
  })

  test('handshake：protocolVersion/occtVersion/能力/上限可用', async () => {
    const handshake = client.handshakeResult
    assert.ok(handshake !== null)
    assert.equal(handshake.protocolVersion, 1)
    assert.match(handshake.occtVersion, /^\d+\.\d+/)
    assert.ok((client.pid ?? 0) > 0)
    assert.equal(handshake.capabilities.status, true)
    assert.equal(handshake.capabilities.tessellateBox, true)
    assert.equal(handshake.capabilities.readSurfaceControlNet, true)
    assert.equal(handshake.capabilities.rebuildFace, true)
    // K2 明确不谎报完整 SolidKernel。
    assert.equal(handshake.capabilities.solidKernel, false)
    assert.ok(handshake.limits.maxTriangles > 0)
  })

  test('status：session 计数可读', async () => {
    const status = await client.status()
    assert.equal(status.sessions, 1)
    assert.match(status.occtVersion, /^\d+\.\d+/)
  })

  test('tessellateBox：faceCount/面积/体积/包围盒/网格自洽', async () => {
    const result = await client.tessellateBox(sessionId, { size: [2, 3, 4] })
    assert.equal(result.faceCount, 6)
    assert.ok(result.triangleCount >= 12)
    assert.equal(result.triangleCount, result.mesh.indices.length / 3)
    assert.ok(Math.abs(result.area - 52) < 1e-6, `area=${result.area}`)
    assert.ok(Math.abs((result.volume ?? 0) - 24) < 1e-6, `volume=${String(result.volume)}`)
    for (const axis of [0, 1, 2] as const) {
      assert.ok(Math.abs(result.bounds.min[axis] - 0) < 1e-9)
    }
    assert.ok(Math.abs(result.bounds.max[0] - 2) < 1e-9)
    assert.ok(Math.abs(result.bounds.max[1] - 3) < 1e-9)
    assert.ok(Math.abs(result.bounds.max[2] - 4) < 1e-9)
    assert.deepEqual(validateMesh(result.mesh, result.faceCount), [])
  })

  test('tessellateSphere：面积/体积逼近解析值，网格合法', async () => {
    const result = await client.tessellateSphere(sessionId, { radius: 1, deflection: 0.01 })
    assert.ok(result.triangleCount > 100)
    assert.ok(Math.abs(result.area - 4 * Math.PI) < 0.01, `area=${result.area}`)
    assert.ok(
      Math.abs((result.volume ?? 0) - (4 / 3) * Math.PI) < 0.01,
      `volume=${String(result.volume)}`,
    )
    assert.deepEqual(validateMesh(result.mesh, result.faceCount), [])
  })

  test('filletBox：倒圆角后体积小于原箱、面数增加、网格合法', async () => {
    const result = await client.filletBox(sessionId, { size: [2, 2, 2], radius: 0.2 })
    assert.ok(result.faceCount > 6, `faceCount=${result.faceCount}`)
    assert.ok(result.triangleCount > 0)
    assert.ok((result.volume ?? 0) > 0 && (result.volume ?? 0) < 8)
    assert.deepEqual(validateMesh(result.mesh, result.faceCount), [])
  })

  test('控制网：create → read → setPole → rebuildFace（未修剪面）', async () => {
    const poles = Array.from({ length: 4 }, (_, u) =>
      Array.from({ length: 4 }, (_, v) => [u, v, Math.sin(u) * Math.cos(v)] as const),
    )
    const created = await client.createBsplineSurface(sessionId, { poles })
    assert.equal(created.controlNet.degreeU, 3)
    assert.equal(created.controlNet.degreeV, 3)
    assert.equal(created.controlNet.poles.length, 4)
    assert.equal(created.controlNet.poles[2]?.[1]?.[0], 2)

    const read = await client.readSurfaceControlNet(sessionId, created.surfaceId)
    assert.deepEqual(read.poles, created.controlNet.poles)
    assert.equal(read.rational, false)
    assert.equal(read.weights, null)

    const changed = await client.setSurfacePole(
      sessionId,
      created.surfaceId,
      1,
      2,
      [1, 2, 3.5],
    )
    assert.deepEqual(changed.poles[1]?.[2], [1, 2, 3.5])

    const face = await client.rebuildFace(sessionId, created.surfaceId)
    assert.equal(face.faceCount, 1)
    assert.ok(face.area > 0, `area=${face.area}`)
    assert.ok(face.triangleCount > 0)
    assert.deepEqual(validateMesh(face.mesh, 1), [])
  })

  test('崩溃重启：在途请求拒绝、下一条调用自动重启、旧 session 失效', async () => {
    const crashClient = new NativeOcctSidecar({
      binPath: nativeBin() ?? '',
      timeoutMs: 30_000,
      startupTimeoutMs: 15_000,
    })
    try {
      await crashClient.start()
      await crashClient.createSession()
      const pid = crashClient.pid
      assert.ok(pid !== undefined)
      process.kill(pid, 'SIGKILL')
      await assert.rejects(
        crashClient.status(),
        (error: unknown) =>
          isNativeOcctSidecarError(error) && error.code === 'sidecar-crashed',
      )
      const status = await crashClient.status()
      assert.equal(status.sessions, 0)
      assert.equal(crashClient.generation, 2)
    } finally {
      await crashClient.close()
    }
  })

  test('disposeSession 幂等：第二次返回 false', async () => {
    const temp = await client.createSession()
    assert.equal(await client.disposeSession(temp), true)
    assert.equal(await client.disposeSession(temp), false)
  })
})
