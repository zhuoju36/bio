/**
 * geom 后端射线求交的真机集成测试（协议 §9：`body.raycast` / `shape.raycast`）。
 *
 * ## 为什么只在显式配置时跑
 *
 * `resolveGeomSidecarBin()` 的发现顺序会命中兄弟目录 `../geom-rs/target/*`
 * 的构建产物——那是**主仓库**，不一定带本轮 worktree 的射线 op。射线接线是
 * 按 worktree（`geom-rs-rayops`，分支 `feat/raycast-ops`）验证的，所以本文件
 * 只在显式设置 `GEOM_SIDECAR_BIN` 时运行：
 *
 * ```sh
 * cd geom-rs-rayops && cargo build -p geom-sidecar
 * GEOM_SIDECAR_BIN=$PWD/target/debug/geom-sidecar \
 *   node --test examples/bio-demo-web/src/solid-geom-kernel-raycast.integration.test.ts
 * ```
 *
 * 未设置时整组 skip（并在 diagnostic 里print跳过原因），不假装通过，也不拿
 * 旧构建当失败报告。设置但无效时**不 skip**：直接按启动失败报错，避免部署方
 * 以为测的是自己指定的二进制。
 *
 * ## 数值口径
 *
 * 盒子的 +Z 面是 `brep.faces[1]`（`box_solid` 构造顺序：−Z、+Z、−Y、+X、+Y、
 * −X）。平面面走解析求交，`distance` 是沿归一化方向的米数，没有三角化误差，
 * 因此断言到 1e-12 的相对容差；`t.diagnostic` 打印实测 distance / face，便于
 * 与报告对照。`normal` 未定向（可能朝内），只断言方向轴，不断言符号。
 */

import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'

import { GEOM_SIDECAR_BIN_ENV } from '@building-in-one/bio-geom/node'
import { GeomRustKernelFactory } from '@building-in-one/bio-geom-kernel'
import type { GeomRustKernel } from '@building-in-one/bio-geom-kernel'
import { isSolidKernelError } from '@building-in-one/bio-solid'
import type { Vec3 } from '@building-in-one/bio-solid'

function codeOf(error: unknown): string | undefined {
  return isSolidKernelError(error) ? error.code : undefined
}

function fieldOf(error: unknown): string | undefined {
  return isSolidKernelError(error) ? error.field : undefined
}

/** 断言并返回相对误差（诊断用）。 */
function near(actual: number, expected: number, tolerance = 1e-12): number {
  const scale = Math.max(1, Math.abs(expected))
  const relative = Math.abs(actual - expected) / scale
  assert.ok(
    relative <= tolerance,
    `${actual} ≠ ${expected}（相对误差 ${relative} > ${tolerance}）`,
  )
  return relative
}

function nearVec3(actual: Vec3, expected: Vec3, tolerance = 1e-12): void {
  for (let axis = 0; axis < 3; axis += 1) {
    assert.ok(
      Math.abs((actual[axis] as number) - (expected[axis] as number)) <= tolerance,
      `point[${axis}]：实际 ${String(actual[axis])}，期望 ${String(expected[axis])}`,
    )
  }
}

const configuredBin = process.env[GEOM_SIDECAR_BIN_ENV]?.trim() ?? ''
const skip =
  configuredBin === ''
    ? `未设置 ${GEOM_SIDECAR_BIN_ENV}（真机射线测试需要显式指向 geom-rs-rayops 的构建产物；` +
      '构建：cd geom-rs-rayops && cargo build -p geom-sidecar）'
    : undefined

describe('geom 射线真机（geom-sidecar --model，协议 §9）', () => {
  if (skip !== undefined) {
    test('geom 射线真机（skipped）', { skip }, () => {
      assert.fail('设置了 GEOM_SIDECAR_BIN 时不应执行到这条占位测试')
    })
    return
  }

  let kernel: GeomRustKernel
  before(async () => {
    // 走真实发现顺序：环境变量正是本组测试的启用条件。
    kernel = await new GeomRustKernelFactory().create()
  })

  after(async () => {
    if (kernel !== undefined) await kernel.close()
  })

  test('body.raycast：单位盒 +Z 面，distance=2、face=1（1e-12）', async (t) => {
    // 契约 box 从原点起：z ∈ [0,1]，+Z 面是 faces[1]。
    const box = await kernel.create({ kind: 'box', size: [1, 1, 1] })
    try {
      const hit = await kernel.query(box.bodyId, {
        kind: 'ray',
        ray: { origin: [0.5, 0.5, 3], direction: [0, 0, -1] },
      })
      assert.ok(hit.kind === 'ray')
      const payload = hit.hit
      assert.ok(payload !== null, '从 z=3 沿 −Z 打必须命中 +Z 面')
      t.diagnostic(`body.raycast 命中：distance=${payload.distance} face=${payload.faceId}`)
      assert.equal(payload.faceId, 1, '+Z 面应是 brep.faces[1]')
      const relative = near(payload.distance, 2)
      t.diagnostic(`distance 相对误差=${relative}`)
      nearVec3(payload.point, [0.5, 0.5, 1])
      const normal = payload.normal
      assert.ok(normal !== undefined)
      near(normal[2], 1)
      t.diagnostic(`point=[${payload.point.join(', ')}] normal=[${normal.join(', ')}]`)

      // direction 不必归一：长度 2 的同一方向，distance 仍是米。
      const nonUnit = await kernel.query(box.bodyId, {
        kind: 'ray',
        ray: { origin: [0.5, 0.5, 3], direction: [0, 0, -2] },
      })
      assert.ok(nonUnit.kind === 'ray')
      assert.ok(nonUnit.hit !== null)
      near(nonUnit.hit.distance, 2)

      // 背向 → hit:null（成功语义，不是错误）。
      const miss = await kernel.query(box.bodyId, {
        kind: 'ray',
        ray: { origin: [0.5, 0.5, 3], direction: [0, 0, 1] },
      })
      assert.deepEqual(miss, { kind: 'ray', hit: null })

      // 零方向 → solid-invalid-parameter（不是 null）。
      await assert.rejects(
        kernel.query(box.bodyId, {
          kind: 'ray',
          ray: { origin: [0.5, 0.5, 3], direction: [0, 0, 0] },
        }),
        (error: unknown) => {
          assert.equal(codeOf(error), 'solid-invalid-parameter')
          assert.equal(fieldOf(error), 'query.ray.direction')
          return true
        },
      )
    } finally {
      await kernel.dispose(box.bodyId)
    }
  })

  test('shape.raycast：face 形状 distance=3、faceId=0；线状 shape → null', async (t) => {
    const face = await kernel.createGeoShape({
      kind: 'face',
      points: [
        [0, 0, 0],
        [2, 0, 0],
        [2, 2, 0],
        [0, 2, 0],
      ],
    })
    const edge = await kernel.createGeoShape({ kind: 'edge', start: [0, 0, 0], end: [2, 0, 0] })
    try {
      const hit = await kernel.raycastGeoShape(face.shapeId, {
        origin: [1, 1, 3],
        direction: [0, 0, -1],
      })
      assert.ok(hit !== null, '正方形面上方沿 −Z 必须命中')
      t.diagnostic(`shape.raycast 命中：distance=${hit.distance} faceId=${hit.faceId}`)
      assert.equal(hit.faceId, 0, '单面 shape 的 faceId 必为 0')
      near(hit.distance, 3)
      nearVec3(hit.point, [1, 1, 0])
      const normal = hit.normal
      assert.ok(normal !== undefined)
      near(Math.abs(normal[2]), 1)
      t.diagnostic(`point=[${hit.point.join(', ')}] normal=[${normal.join(', ')}]`)

      // 线状 shape 一律 hit:null（协议 §9 / wasm 口径）。
      assert.equal(
        await kernel.raycastGeoShape(edge.shapeId, {
          origin: [1, 0, 3],
          direction: [0, 0, -1],
        }),
        null,
      )

      // 零方向仍是参数错误。
      await assert.rejects(
        kernel.raycastGeoShape(edge.shapeId, {
          origin: [1, 0, 3],
          direction: [0, 0, 0],
        }),
        (error: unknown) => {
          assert.equal(codeOf(error), 'solid-invalid-parameter')
          assert.equal(fieldOf(error), 'ray.direction')
          return true
        },
      )

      // 不存在的 shape → solid-body-not-found + field shapeId。
      await assert.rejects(
        kernel.raycastGeoShape('shape-missing', {
          origin: [0, 0, 0],
          direction: [0, 0, 1],
        }),
        (error: unknown) => {
          assert.equal(codeOf(error), 'solid-body-not-found')
          assert.equal(fieldOf(error), 'shapeId')
          return true
        },
      )
    } finally {
      await kernel.disposeGeoShape(face.shapeId)
      await kernel.disposeGeoShape(edge.shapeId)
    }
  })

  test('shape.update 后命中跟随新平面（sidecar 场景缓存失效）', async (t) => {
    const face = await kernel.createGeoShape({
      kind: 'face',
      points: [
        [0, 0, 0],
        [2, 0, 0],
        [2, 2, 0],
        [0, 2, 0],
      ],
    })
    try {
      const before = await kernel.raycastGeoShape(face.shapeId, {
        origin: [1, 1, 5],
        direction: [0, 0, -1],
      })
      assert.ok(before !== null)
      near(before.distance, 5)

      await kernel.updateGeoShape(face.shapeId, {
        kind: 'face',
        points: [
          [0, 0, 1],
          [2, 0, 1],
          [2, 2, 1],
          [0, 2, 1],
        ],
      })
      const after = await kernel.raycastGeoShape(face.shapeId, {
        origin: [1, 1, 5],
        direction: [0, 0, -1],
      })
      assert.ok(after !== null)
      t.diagnostic(`update 后 distance=${after.distance}（update 前 ${before.distance}）`)
      near(after.distance, 4)
      nearVec3(after.point, [1, 1, 1])
    } finally {
      await kernel.disposeGeoShape(face.shapeId)
    }
  })
})
