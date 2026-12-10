/**
 * `GeomRustKernel` 的契约适配测试（协议替身，不依赖 geom-rs 二进制）。
 *
 * 锁的是 `bio-solid` 契约与 sidecar 字段/语义之间的**映射**：box 原点修正、
 * 布尔三 op 的体积、transform 就地替换（bodyId 不变、旧 sidecar id 释放）、
 * tessellate 的 TypedArray 布局、`query.ray` 的 `face → faceId` 映射与零方向
 * 参数错误，以及 import/export 的明确不可用。
 *
 * 真实几何数值（解析体积对拍、容差 1e-9）由
 * `examples/bio-demo-web/src/solid-geom-kernel.integration.test.ts` 在真机构建
 * 存在时覆盖；替身的盒体积只是解析公式，不代表 geom-rs 的数值。
 */

import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { isSolidKernelError, validateMesh } from '@building-in-one/bio-solid'

import { GeomRustKernel } from './kernel.ts'

const FAKE_SIDECAR = fileURLToPath(new URL('../test/fake-sidecar.mjs', import.meta.url))

function codeOf(error: unknown): string | undefined {
  return isSolidKernelError(error) ? error.code : undefined
}

function near(actual: number, expected: number, tolerance = 1e-9): void {
  const scale = Math.max(1, Math.abs(expected))
  assert.ok(
    Math.abs(actual - expected) <= tolerance * scale,
    `${actual} ≠ ${expected}（相对误差 ${Math.abs(actual - expected) / scale}）`,
  )
}

describe('GeomRustKernel（geom-sidecar --model 协议替身）', () => {
  let kernel: GeomRustKernel

  before(() => {
    kernel = new GeomRustKernel({
      binPath: process.execPath,
      args: [FAKE_SIDECAR, 'normal'],
      timeoutMs: 5_000,
      startupTimeoutMs: 5_000,
    })
  })

  after(async () => {
    await kernel.close()
  })

  test('capabilities/status：backend=geom，brep 可用，curve/surface 与高级能力 false', async () => {
    const capabilities = kernel.capabilities
    assert.equal(capabilities.backend, 'geom')
    assert.equal(capabilities.brep, true)
    assert.equal(capabilities.curve, false)
    assert.equal(capabilities.surface, false)
    assert.equal(capabilities.surfaceControlNet, false)
    assert.equal(capabilities.brepFillet, false)

    const status = await kernel.status()
    assert.match(status.version, /^geom-sidecar@/)
    assert.equal(status.wasmBytes, 0)
    assert.ok(status.loadMs >= 0)
    assert.ok(Array.isArray(status.bodyIds))
  })

  test('create box：从原点起（contract 口径），体积/面积/面数正确', async () => {
    const box = await kernel.create({ kind: 'box', size: [1, 1, 1] })
    near(box.mass.volume, 1)
    near(box.mass.area, 6)
    assert.equal(box.faceCount, 6)
    assert.deepEqual(box.mass.bounds, { min: [0, 0, 0], max: [1, 1, 1] })
    assert.equal(await kernel.dispose(box.bodyId), true)
    // dispose 幂等：第二次返回 false，而不是抛错。
    assert.equal(await kernel.dispose(box.bodyId), false)
  })

  test('boolean：两盒错位 0.5 的 union / common / cut 体积', async () => {
    const a = await kernel.create({ kind: 'box', size: [1, 1, 1] })
    const b = await kernel.create({ kind: 'box', size: [1, 1, 1], position: [0.5, 0, 0] })
    try {
      const union = await kernel.boolean('union', a.bodyId, b.bodyId)
      near(union.mass.volume, 1.5)
      const common = await kernel.boolean('common', a.bodyId, b.bodyId)
      near(common.mass.volume, 0.5)
      const cut = await kernel.boolean('cut', a.bodyId, b.bodyId)
      near(cut.mass.volume, 0.5)
      // 输入 body 保留（调用方自己 dispose）。
      assert.equal((await kernel.query(a.bodyId, { kind: 'valid' })).kind, 'valid')
      for (const result of [union, common, cut]) {
        assert.equal(await kernel.dispose(result.bodyId), true)
      }
    } finally {
      await kernel.dispose(a.bodyId)
      await kernel.dispose(b.bodyId)
    }
  })

  test('transform：就地替换（bodyId 不变）、平移/负缩放、零缩放报参数错误', async () => {
    const box = await kernel.create({ kind: 'box', size: [1, 1, 1] })
    try {
      const moved = await kernel.transform({ bodyId: box.bodyId, translate: [2, 0, 0] })
      assert.equal(moved.bodyId, box.bodyId)
      near(moved.mass.volume, 1)
      assert.deepEqual(moved.mass.bounds, { min: [2, 0, 0], max: [3, 1, 1] })
      // sidecar 的 transform 产生新 id：旧 id 必须已释放，状态里仍只有 1 个 body。
      const status = await kernel.status()
      assert.equal(status.bodies, 1)
      assert.deepEqual(status.bodyIds, [box.bodyId])

      const mirrored = await kernel.transform({ bodyId: box.bodyId, scale: -1 })
      near(mirrored.mass.volume, 1)

      await assert.rejects(
        kernel.transform({ bodyId: box.bodyId, scale: 0 }),
        (error: unknown) => {
          assert.equal(codeOf(error), 'solid-invalid-parameter')
          return true
        },
      )
    } finally {
      await kernel.dispose(box.bodyId)
    }
  })

  test('tessellate：positions/normals/indices/faceOfTriangle 长度自洽、无 NaN', async () => {
    const box = await kernel.create({ kind: 'box', size: [2, 3, 4] })
    try {
      const result = await kernel.tessellate(box.bodyId)
      assert.equal(result.faceCount, 6)
      assert.equal(result.triangleCount, result.mesh.indices.length / 3)
      assert.equal(result.triangleCount, result.mesh.faceOfTriangle.length)
      assert.equal(result.mesh.normals.length, result.mesh.positions.length)
      for (const value of result.mesh.positions) assert.ok(Number.isFinite(value))
      for (const value of result.mesh.normals) assert.ok(Number.isFinite(value))
      assert.deepEqual(validateMesh(result.mesh, result.faceCount), [])
    } finally {
      await kernel.dispose(box.bodyId)
    }
  })

  test('query：mass / bbox / valid / ray 可用；零方向是参数错误（不是 hit:null）', async () => {
    const box = await kernel.create({ kind: 'box', size: [1, 1, 1] })
    try {
      const bbox = await kernel.query(box.bodyId, { kind: 'bbox' })
      assert.deepEqual(bbox, { kind: 'bbox', bounds: { min: [0, 0, 0], max: [1, 1, 1] } })
      const valid = await kernel.query(box.bodyId, { kind: 'valid' })
      assert.deepEqual(valid, { kind: 'valid', valid: true })

      // body.raycast 的映射：hit 对象 → RayHit{faceId←face, point, distance, normal}。
      const rayHit = await kernel.query(box.bodyId, {
        kind: 'ray',
        ray: { origin: [0.5, 0.5, 3], direction: [0, 0, -1] },
      })
      assert.deepEqual(rayHit, {
        kind: 'ray',
        hit: { faceId: 0, point: [0.5, 0.5, 1], distance: 2, normal: [0, 0, 1] },
      })

      // 背向 → 无交（成功语义，不是错误）。
      const rayMiss = await kernel.query(box.bodyId, {
        kind: 'ray',
        ray: { origin: [0.5, 0.5, 3], direction: [0, 0, 1] },
      })
      assert.deepEqual(rayMiss, { kind: 'ray', hit: null })

      // 零方向 → solid-invalid-parameter（与 wasm/native 同口径）。
      await assert.rejects(
        kernel.query(box.bodyId, {
          kind: 'ray',
          ray: { origin: [0, 0, 0], direction: [0, 0, 0] },
        }),
        (error: unknown) => {
          assert.equal(codeOf(error), 'solid-invalid-parameter')
          assert.equal((error as { field?: string }).field, 'query.ray.direction')
          return true
        },
      )

      // 不存在的 body 仍走 body-not-found（射线不改变既有错误语义）。
      await assert.rejects(
        kernel.query('body-missing', {
          kind: 'ray',
          ray: { origin: [0, 0, 0], direction: [0, 0, 1] },
        }),
        (error: unknown) => codeOf(error) === 'solid-body-not-found',
      )
    } finally {
      await kernel.dispose(box.bodyId)
    }
  })

  test('create：cone 尖锥可用；圆台/球明确参数错误；torus 按后端扩展映射', async () => {
    const cone = await kernel.create({ kind: 'cone', size: [0.5, 0, 1] })
    near(cone.mass.volume, Math.PI * 0.25 * 1 / 3)
    const cylinderLike = await kernel.create({ kind: 'cone', size: [0.5, 0.5, 1] })
    near(cylinderLike.mass.volume, Math.PI * 0.25 * 1)
    await assert.rejects(
      kernel.create({ kind: 'cone', size: [0.5, 0.25, 1] }),
      (error: unknown) => {
        assert.equal(codeOf(error), 'solid-invalid-parameter')
        return true
      },
    )
    await assert.rejects(
      kernel.create({ kind: 'sphere', size: [1] }),
      (error: unknown) => {
        assert.equal(codeOf(error), 'solid-invalid-parameter')
        assert.match((error as { message: string }).message, /sphere/)
        return true
      },
    )
    const torus = await kernel.create({ kind: 'torus', size: [1, 0.25] })
    near(torus.mass.volume, 1.2337005501361697)
    for (const body of [cone, cylinderLike, torus]) await kernel.dispose(body.bodyId)
  })

  test('import/export：本阶段显式 solid-kernel-unavailable（不假成功）', async () => {
    const box = await kernel.create({ kind: 'box', size: [1, 1, 1] })
    try {
      await assert.rejects(
        kernel.import('step', new Uint8Array([1, 2, 3])),
        (error: unknown) => {
          assert.equal(codeOf(error), 'solid-kernel-unavailable')
          return true
        },
      )
      await assert.rejects(kernel.export(box.bodyId, 'stl'), (error: unknown) => {
        assert.equal(codeOf(error), 'solid-kernel-unavailable')
        return true
      })
    } finally {
      await kernel.dispose(box.bodyId)
    }
  })

  test('close 之后所有操作 solid-kernel-unavailable', async () => {
    const local = new GeomRustKernel({
      binPath: process.execPath,
      args: [FAKE_SIDECAR, 'normal'],
      timeoutMs: 5_000,
    })
    await local.status()
    await local.close()
    await assert.rejects(local.create({ kind: 'box', size: [1, 1, 1] }), (error: unknown) => {
      assert.equal(codeOf(error), 'solid-kernel-unavailable')
      return true
    })
  })
})
