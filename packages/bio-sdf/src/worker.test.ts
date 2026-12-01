import assert from 'node:assert/strict'
import { after, describe, test } from 'node:test'

import { computeVolume } from '@building-in-one/bio-mesh'

import { createSdfKernel, LibfiveSdfKernel, SdfWorkerKernel } from './index.ts'
import type { SdfNode } from './index.ts'
import {
  BOX,
  SPHERE,
  assertWatertight,
  boxBounds,
  expectSdfError,
} from './test-support.ts'

const kernel = await createSdfKernel()

after(async () => {
  await kernel.close()
})

describe('worker 实现与队列', () => {
  test('默认返回 SdfWorkerKernel；mode=inline 返回进程内实现', async () => {
    assert.ok(kernel instanceof SdfWorkerKernel)
    assert.ok(!(kernel instanceof LibfiveSdfKernel))

    const inline = await createSdfKernel({ mode: 'inline' })
    assert.ok(inline instanceof LibfiveSdfKernel)
    assert.ok(inline.version.includes('libfive@918387a'))
    await inline.close()
  })

  test('并发 Promise.all：请求被串行排队，结果互不串台', async () => {
    const [sphere, box, cylinder] = await Promise.all([
      kernel.mesh(SPHERE, boxBounds(1), 64, 0.02),
      kernel.mesh(BOX, boxBounds(1), 64, 0.02),
      kernel.mesh(
        { op: 'cylinder', r: 0.5, h: 2 },
        { min: [-0.6, -0.6, -1.1], max: [0.6, 0.6, 1.1] },
        64,
        0.02,
      ),
    ])
    assert.ok(sphere.triangleCount >= 36_000)
    assert.equal(box.triangleCount, 12)
    assert.ok(cylinder.triangleCount > 10_000)
    assert.equal(sphere.resolution, 64)
    assert.equal(box.resolution, 64)
    assertWatertight(sphere.mesh, '并发球')
    assertWatertight(box.mesh, '并发盒')
  })

  test('参数错误不杀 worker：错误透传后下一条请求正常', async () => {
    const error = await expectSdfError('sdf-invalid-tree', () =>
      kernel.mesh({ op: 'sphere', r: 0 } as unknown as SdfNode, boxBounds(1), 64, 0.02),
    )
    assert.equal(error.code, 'sdf-invalid-tree')
    assert.equal(error.field, 'node.r')
    assert.ok(error.message.includes('r 必须大于 0'), error.message)

    const subsequent = await kernel.mesh(BOX, boxBounds(1), 64, 0.02)
    assert.equal(subsequent.triangleCount, 12)
    assert.ok(Math.abs(computeVolume(subsequent.mesh) - 8) <= 1e-5)
  })

  test('createTree / dispose 经 worker 往返', async () => {
    const handle = await kernel.createTree(SPHERE)
    assert.ok(Number.isInteger(handle) && handle > 0)
    await kernel.dispose(handle)
    await kernel.dispose(handle)
    await kernel.dispose(999_999)
  })
})

describe('worker 超时与生命周期', () => {
  test('mesh 超时 → sdf-mesh-timeout，随后 heapBytes 自动重启 worker', async () => {
    // 只收紧 mesh 预算，且留出足够余量：5 ms 会让“超时”变成对 worker 启动/
    // 消息往返的竞态（并行全量测试时 heapBytes 探活自己也会超时）。探活操作走
    // 独立的 operationTimeoutMs（默认 10 s），不再受这个数值影响。
    const meshTimeoutMs = 50
    const timed = await createSdfKernel({ meshTimeoutMs })
    try {
      const error = await expectSdfError('sdf-mesh-timeout', () =>
        timed.mesh(SPHERE, boxBounds(1), 64, 0.02),
      )
      assert.equal(error.code, 'sdf-mesh-timeout')
      assert.equal(error.field, 'mesh')
      assert.ok(error.message.includes(`${meshTimeoutMs} ms`), error.message)

      // 超时丢弃了旧 worker；下一条请求应重新装载并成功。
      const heap = await timed.heapBytes()
      assert.ok(heap >= 64 * 1024 * 1024, `heap=${heap}`)
      assert.ok(timed.version.includes('libfive@918387a'))
    } finally {
      await timed.close()
    }
  })

  test('close 后请求以 sdf-kernel-error 拒绝，close 幂等', async () => {
    const closing = await createSdfKernel()
    await closing.close()
    await closing.close()
    const error = await expectSdfError('sdf-kernel-error', () =>
      closing.mesh(SPHERE, boxBounds(1), 64, 0.02),
    )
    assert.equal(error.field, 'kernel')
    await expectSdfError('sdf-kernel-error', () => closing.heapBytes())
  })
})
