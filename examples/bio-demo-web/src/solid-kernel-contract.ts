/**
 * `SolidKernel` 基础合约测试套件（可复用于 wasm 与未来的 native 后端）。
 *
 * ## 为什么抽成 Bundle
 *
 * K1 的目标是"换后端不改上层"。如果每个后端各写一份测试，两份断言会各自
 * 漂移：wasm 版本改宽松了、native 版本漏了某条，最终没有共同的契约。这里
 * 只描述**契约要求**，后端 runner 只负责 `createKernel()`（见
 * `solid-kernel-contract.test.ts` 的 wasm runner）；K2 加 native runner 时
 * 不应复制任何断言。
 *
 * ## 范围
 *
 * 只覆盖**两个后端都必须具备**的基础路径：body（create/query/tessellate/
 * dispose）、精确曲线（circle）、几何曲面（planar）、能力表、缺失对象错误。
 * 高级能力（NURBS 控制网、B-rep 编辑等）不属于基础契约，留在各自后端的
 * 扩展测试里，避免"native 还没实现 → Base Bundle 整片 skipped"。
 */

import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'

import { isSolidKernelError, validateMesh } from '@building-in-one/bio-solid'
import type {
  GeoCurveKernel,
  GeoSurfaceKernel,
  SolidBBox,
  SolidKernel,
  Vec3,
} from '@building-in-one/bio-solid'

/** 被测内核必须同时具备 body / 曲线 / 曲面三条基础路径。 */
export type ContractKernel = SolidKernel & GeoCurveKernel & GeoSurfaceKernel

export interface SolidKernelContractTarget {
  /** 用于 describe 标题与失败信息（`occt-wasm` / `occt-native`）。 */
  readonly name: string
  /** Bundle 开始时创建一个内核；实现方自己决定 worker / sidecar 生命周期。 */
  createKernel(): Promise<ContractKernel>
}

function near(actual: number, expected: number, tolerance = 1e-9): void {
  const scale = Math.max(1, Math.abs(expected))
  assert.ok(
    Math.abs(actual - expected) <= tolerance * scale,
    `${actual} ≠ ${expected}（相对误差 ${Math.abs(actual - expected) / scale}）`,
  )
}

function boundsNear(actual: SolidBBox, expected: SolidBBox, tolerance = 1e-9): void {
  for (const axis of [0, 1, 2] as const) {
    near(actual.min[axis], expected.min[axis], tolerance)
    near(actual.max[axis], expected.max[axis], tolerance)
  }
}

/**
 * 定义基础合约测试。
 *
 * 必须在模块顶层调用（`node:test` 的 `describe` 需要收集阶段注册）。
 */
export function defineSolidKernelContract(target: SolidKernelContractTarget): void {
  describe(`SolidKernel 基础合约（${target.name}）`, () => {
    let kernel: ContractKernel | undefined

    /** before 一定先执行；用它而不是 `!`，失败时给出可读信息。 */
    const current = (): ContractKernel => {
      if (kernel === undefined) throw new Error('内核未初始化（before 钩子未执行）')
      return kernel
    }

    before(async () => {
      kernel = await target.createKernel()
    })

    after(async () => {
      if (kernel !== undefined) {
        await kernel.close().catch(() => {
          // 收尾失败不改变测试结论：进程结束会释放 worker/sidecar。
        })
      }
    })

    test('capabilities：后端明确、基础三项可用、native-only 不得谎报', () => {
      const capabilities = current().capabilities
      assert.ok(
        capabilities.backend === 'wasm' || capabilities.backend === 'native',
        `未知 backend：${String(capabilities.backend)}`,
      )
      assert.ok(capabilities.occtVersion.length > 0, 'occtVersion 必须可溯源')
      assert.equal(capabilities.curve, true)
      assert.equal(capabilities.surface, true)
      assert.equal(capabilities.brep, true)
      // wasm 把 native-only 项报成 true 会让能力闸门放行不存在的功能；native
      // 可以按实际绑定打开（K3 的控制网/未修剪面），所以只对 wasm 断言恒 false。
      if (capabilities.backend === 'wasm') {
        for (const feature of capabilities.nativeOnly) {
          assert.equal(
            capabilities[feature],
            false,
            `${target.name} 的 ${feature} 与后端能力不一致`,
          )
        }
      }
    })

    test('body：create → query → tessellate → dispose', async () => {
      const created = await current().create({ kind: 'box', size: [2, 3, 4] })
      near(created.mass.volume, 24)
      boundsNear(created.mass.bounds, { min: [0, 0, 0], max: [2, 3, 4] })
      assert.equal(created.faceCount, 6)

      const bbox = await current().query(created.bodyId, { kind: 'bbox' })
      assert.deepEqual(bbox, { kind: 'bbox', bounds: { min: [0, 0, 0], max: [2, 3, 4] } })

      const tessellated = await current().tessellate(created.bodyId)
      assert.equal(tessellated.faceCount, 6)
      assert.equal(tessellated.triangleCount, tessellated.mesh.indices.length / 3)
      assert.deepEqual(validateMesh(tessellated.mesh, tessellated.faceCount), [])

      assert.equal(await current().dispose(created.bodyId), true)
      // dispose 幂等：第二次返回 false，而不是抛错。
      assert.equal(await current().dispose(created.bodyId), false)
    })

    test('curve：circle r=2 建 / 精确长度 / 采样 / 释放', async () => {
      const info = await current().createGeoCurve({
        kind: 'circle',
        center: [0, 0, 0],
        normal: [0, 0, 1],
        radius: 2,
      })
      assert.match(info.curveId, /^curve-\d+$/)
      assert.equal(info.kind, 'circle')
      near(info.length, 4 * Math.PI)

      const tessellated = await current().tessellateGeoCurve(info.curveId)
      assert.equal(tessellated.closed, true)
      assert.equal(tessellated.points.length, 64)
      near(tessellated.length, 4 * Math.PI)
      // 采样点必须在圆上（z=0）：这是"精确曲线"与折线的区别所在。
      for (const point of tessellated.points) {
        assert.ok(Math.abs(Math.hypot(point[0], point[1]) - 2) <= 1e-12)
      }

      assert.equal(await current().disposeGeoCurve(info.curveId), true)
    })

    test('surface：planar 4×2 建 / 精确面积 / 网格化 / 释放', async () => {
      const points: readonly Vec3[] = [
        [0, 0, 0],
        [4, 0, 0],
        [4, 2, 0],
        [0, 2, 0],
      ]
      const info = await current().createGeoSurface({ kind: 'planar', points })
      assert.match(info.surfaceId, /^surface-\d+$/)
      assert.equal(info.kind, 'planar')
      near(info.area, 8)
      assert.equal(info.faceCount, 1)
      boundsNear(info.bounds, { min: [0, 0, 0], max: [4, 2, 0] })

      const tessellated = await current().tessellateGeoSurface(info.surfaceId, {
        lod: 'medium',
      })
      assert.equal(tessellated.faceCount, 1)
      assert.equal(tessellated.mesh.indices.length / 3, 2)
      assert.deepEqual(validateMesh(tessellated.mesh, 1), [])

      assert.equal(await current().disposeGeoSurface(info.surfaceId), true)
    })

    test('缺失对象：solid-body-not-found（契约值，不是裸异常）', async () => {
      await assert.rejects(
        current().query('body-does-not-exist', { kind: 'bbox' }),
        (error: unknown) =>
          isSolidKernelError(error) && error.code === 'solid-body-not-found',
      )
    })
  })
}
