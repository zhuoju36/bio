/**
 * `NativeOcctKernel` 真机集成测试（K3）。
 *
 * 没有 `BIO_OCCT_NATIVE_BIN` 时整组**明确 skipped**（打印构建方式），不假装
 * 通过；有 binary 时验证 OCCT 真实几何：控制网读/改、未修剪面面积/网格、
 * 能力表与状态。
 */

import assert from 'node:assert/strict'
import { accessSync, constants, existsSync } from 'node:fs'
import { after, before, describe, test } from 'node:test'

import { isSolidKernelError, validateMesh } from '@zhuoju36/bio-solid'

import { NativeOcctSidecar } from './client.ts'
import { NativeOcctKernel } from './kernel.ts'

function nativeBin(): string | undefined {
  const raw = process.env['BIO_OCCT_NATIVE_BIN']
  return raw === undefined || raw.trim() === '' ? undefined : raw.trim()
}

function skipReason(): string | undefined {
  const bin = nativeBin()
  if (bin === undefined) {
    return (
      '未设置 BIO_OCCT_NATIVE_BIN：原生 OCCT sidecar 未构建/未安装；' +
      '传输与适配映射由 kernel.test.ts 的替身覆盖，真机几何需按 native/occt-sidecar/README.md 构建'
    )
  }
  if (!existsSync(bin)) return `BIO_OCCT_NATIVE_BIN=${bin} 不存在`
  try {
    accessSync(bin, constants.X_OK)
  } catch {
    return `BIO_OCCT_NATIVE_BIN=${bin} 不可执行`
  }
  return undefined
}

const skip = skipReason()

describe('NativeOcctKernel 真机', () => {
  if (skip !== undefined) {
    test('NativeOcctKernel 真机（skipped）', { skip }, () => {
      assert.fail('存在 BIO_OCCT_NATIVE_BIN 时不应执行到这条占位测试')
    })
    return
  }

  let kernel: NativeOcctKernel

  before(async () => {
    const bin = nativeBin()
    if (bin === undefined) throw new Error('skip 判定失效：缺少 BIO_OCCT_NATIVE_BIN')
    const client = new NativeOcctSidecar({
      binPath: bin,
      timeoutMs: 30_000,
      startupTimeoutMs: 15_000,
    })
    kernel = await NativeOcctKernel.open(client)
  })

  after(async () => {
    if (kernel !== undefined) await kernel.close()
  })

  test('capabilities：控制网/未修剪面为 true，基础三项与其余 native-only 明确 false', () => {
    const caps = kernel.capabilities
    assert.equal(caps.backend, 'native')
    assert.match(caps.occtVersion, /^occt@\d+\.\d+/)
    assert.equal(caps.surfaceControlNet, true)
    assert.equal(caps.untrim, true)
    assert.equal(caps.curve, false)
    assert.equal(caps.surface, false)
    assert.equal(caps.brep, false)
    assert.equal(caps.trimHistory, false)
    assert.equal(caps.surfaceBlend, false)
  })

  test('status：版本/装载耗时/曲面计数可读，body 恒 0', async () => {
    const status = await kernel.status()
    assert.match(status.version, /^occt@\d+\.\d+/)
    assert.equal(status.wasmBytes, 0)
    assert.equal(status.bodies, 0)
    assert.deepEqual(status.bodyIds, [])
    assert.ok(status.loadMs >= 0)
    assert.ok(status.uptimeMs >= 0)
    assert.equal(status.sessions, 1)
    assert.ok(status.memory.rssBytes > 0, '真机 sidecar 的 /proc RSS 应可读')
  })

  test('控制网：create → read → setPole → 未修剪面（面积/网格/包围盒）', async () => {
    const poles = Array.from({ length: 4 }, (_, u) =>
      Array.from({ length: 4 }, (_, v) => [u, v, Math.sin(u) * Math.cos(v)] as const),
    )
    const created = await kernel.createGeoBsplineSurface({ poles })
    assert.equal(created.degreeU, 3)
    assert.equal(created.degreeV, 3)
    assert.equal(created.rational, false)
    assert.equal(created.weights, null)

    const read = await kernel.readGeoSurfaceControlNet(created.surfaceId)
    assert.deepEqual(read.poles, created.poles)

    const changed = await kernel.setGeoSurfacePole(created.surfaceId, {
      u: 1,
      v: 2,
      point: [1, 2, 3.5],
    })
    assert.deepEqual(changed.poles[1]?.[2], [1, 2, 3.5])

    const untrimmed = await kernel.untrimGeoSurface(created.surfaceId)
    assert.equal(untrimmed.surfaceId, created.surfaceId)
    assert.equal(untrimmed.faceCount, 1)
    assert.ok(untrimmed.area > 0, `area=${untrimmed.area}`)
    assert.equal(untrimmed.triangleCount, untrimmed.mesh.indices.length / 3)
    assert.deepEqual(validateMesh(untrimmed.mesh, untrimmed.faceCount), [])
    for (const axis of [0, 1, 2] as const) {
      assert.ok(untrimmed.bounds.max[axis] >= untrimmed.bounds.min[axis])
    }
  })

  test('真机未绑定方法：create/boolean 明确拒绝，不假成功', async () => {
    for (const call of [
      () => kernel.create({ kind: 'box', size: [1, 1, 1] }),
      () => kernel.boolean('union', 'body-1', 'body-2'),
      () => kernel.tessellate('body-1'),
    ]) {
      await assert.rejects(call(), (error: unknown) => {
        assert.ok(isSolidKernelError(error))
        assert.equal(error.code, 'solid-kernel-unavailable')
        return true
      })
    }
  })
})
