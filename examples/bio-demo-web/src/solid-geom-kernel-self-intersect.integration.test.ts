/**
 * geom 后端曲线自交检测的真机集成测试（P5，协议 §12 `curve.self_intersect`）。
 *
 * ## 为什么只在显式配置时跑
 *
 * 找不到/装错二进制时不能假装通过：未设置 `GEOM_SIDECAR_BIN` 时整组 skip，
 * 设置了就按真实路径跑（与 `solid-geom-kernel-brep.integration.test.ts` 同口径）。
 *
 * ```sh
 * GEOM_SIDECAR_BIN=/path/to/geom-rs/target/debug/geom-sidecar \
 *   node --test examples/bio-demo-web/src/solid-geom-kernel-self-intersect.integration.test.ts
 * ```
 *
 * ## 几何口径
 *
 * Gerono 双纽线（8 字形）`(cos t, sin(2t)/2)` 在 `t = π/2` 与 `3π/2` 两次经过
 * 原点。这里用 128 个采样点建**闭合**拟合点样条（周期插值精确过每个点），
 * 自交检测应恰好得到 1 个横截自交点，坐标原点、参数满足 `a < b`、无 warning。
 * 它是 P5 内核 `crates/geom-nurbs/tests/self_intersect.rs` 同名用例在
 * bio 适配层 + sidecar 协议上的对应断言。
 */

import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'

import { GEOM_SIDECAR_BIN_ENV } from '@building-in-one/bio-geom/node'
import { GeomRustKernelFactory } from '@building-in-one/bio-geom-kernel'
import type { GeomRustKernel } from '@building-in-one/bio-geom-kernel'
import type { GeoCurveSelfIntersectPoint } from '@building-in-one/bio-solid'

/** Gerono 双纽线的闭合拟合点（末点不重复首点，由内核补周期首点）。 */
function figureEightFitPoints(count = 128): Array<readonly [number, number, number]> {
  return Array.from({ length: count }, (_, index) => {
    const t = (2 * Math.PI * index) / count
    return [Math.cos(t), 0.5 * Math.sin(2 * t), 0] as const
  })
}

const configuredBin = process.env[GEOM_SIDECAR_BIN_ENV]?.trim() ?? ''
const skip =
  configuredBin === ''
    ? `未设置 ${GEOM_SIDECAR_BIN_ENV}（真机自交测试需要显式指向 geom-rs 的构建产物；` +
      '构建：cd geom-rs && cargo build -p geom-sidecar）'
    : undefined

describe('geom 曲线自交真机（geom-sidecar --model，协议 §12）', () => {
  if (skip !== undefined) {
    test('geom 曲线自交真机（skipped）', { skip }, () => {
      assert.fail('设置了 GEOM_SIDECAR_BIN 时不应执行到这条占位测试')
    })
    return
  }

  let kernel: GeomRustKernel
  before(async () => {
    kernel = await new GeomRustKernelFactory().create()
  })

  after(async () => {
    if (kernel !== undefined) await kernel.close()
  })

  test('8 字形闭合样条：恰好 1 个横截自交点（原点）', async (t) => {
    assert.equal(kernel.capabilities.curveSelfIntersect, true)
    const curve = await kernel.createGeoCurve({
      kind: 'spline',
      fitPoints: figureEightFitPoints(),
      closed: true,
    })
    try {
      const result = await kernel.selfIntersectGeoCurve(curve.curveId)
      t.diagnostic(
        `自交：points=${result.points.length} warnings=${JSON.stringify(result.warnings)} ` +
          result.points
            .map(
              (hit: GeoCurveSelfIntersectPoint) =>
                `[point=${hit.point.map((value) => value.toFixed(6)).join(',')} ` +
                `a=${hit.parameterA.toFixed(6)} b=${hit.parameterB.toFixed(6)} ` +
                `transverse=${String(hit.transverse)}]`,
            )
            .join(' '),
      )
      assert.equal(result.points.length, 1, '8 字形应恰好一个自交点')
      const hit = result.points[0]
      assert.ok(hit !== undefined)
      // 参数是 sidecar 归一化到 [0,1] 的曲线参数；a < b 由内核保证。
      assert.ok(hit.parameterA >= 0 && hit.parameterA < hit.parameterB && hit.parameterB <= 1)
      assert.equal(hit.transverse, true)
      assert.ok(
        Math.hypot(hit.point[0], hit.point[1], hit.point[2]) <= 1e-6,
        `交点应在原点，实际 ${JSON.stringify(hit.point)}`,
      )
      // 横截自交不应有 warning（相切/重合才给）。
      assert.deepEqual(result.warnings, [])
    } finally {
      await kernel.disposeGeoCurve(curve.curveId)
    }
  })
})
