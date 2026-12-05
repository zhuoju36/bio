/**
 * 面几何质量标准的**派生层**边界测试（P287）。
 *
 * 与 `bio-struct-analysis/src/surface-quality.test.ts`（文档 / IR）和
 * `examples/bio-demo-web/src/struct-edit.test.ts`（创建 / 更新）用**同一组**
 * 边界余弦 4e-10 / 6e-10 / 1.1e-9：
 *
 * | |e1·e3| | 建模（5e-10） | 文档校验 | 派生（1e-9） | 内核（1e-9） |
 * |---|---|---|---|---|
 * | 4e-10 | 通过 | 干净 | 通过 | 通过 |
 * | 6e-10 | **拒绝** | warning | 通过 | 通过 |
 * | 1.1e-9 | 拒绝 | error（纯板膜） | **拒绝** | 拒绝 |
 *
 * 建模接受 ⇒ 派生接受：这正是"消除创建能过、求解才炸"的一方向不变式。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { StructMaterial, Point3, SurfaceSection } from '@building-in-one/bio-struct-analysis'
import { inspectSurface as inspectFromAnalysis } from '@building-in-one/bio-struct-analysis'

import { deriveAnalysisModel } from './derive.ts'
import {
  SURFACE_MODELING_PLANARITY_TOLERANCE,
  SURFACE_SOLVER_PLANARITY_TOLERANCE,
  inspectSurface,
} from './surface-quality.ts'
import type { StructModel } from './model.ts'
import { rectSurfaceSection, materialOf } from './test-support.ts'

const SLAB_SECTION: SurfaceSection = rectSurfaceSection('sec-7', '板 t=200', 'mat-6', 0.2)
const C30: StructMaterial = materialOf({ id: 'mat-6', name: 'C30', kind: 'concrete', E: 3.0e10 })

/** 1 m 方板，第 4 个角点抬起 `height` 米：`|e1·e3| = height / 2`。 */
function quad(height: number): readonly [Point3, Point3, Point3, Point3] {
  return [
    [0, 0, 0],
    [1, 0, 0],
    [1, 1, 0],
    [0, 1, height],
  ]
}

const BOWTIE: readonly [Point3, Point3, Point3, Point3] = [
  [0, 0, 0],
  [4, 4, 0],
  [4, 0, 0],
  [0, 2, 0],
]

function surfaceModel(
  behavior: 'shell' | 'plate' | 'membrane',
  corners: readonly [Point3, Point3, Point3, Point3],
): StructModel {
  return {
    name: '面质量',
    frameSections: [],
    surfaceSections: [SLAB_SECTION],
    solidSections: [],
    materials: [C30],
    members: [
      {
        id: 1,
        kind: 'surface',
        sectionId: 'sec-7',
        points: [corners[0], corners[2]],
        corners,
        surface: { behavior },
      },
    ],
  }
}

test('模型包透出的判定与契约包是**同一个函数**（不是复制一份）', () => {
  assert.equal(inspectSurface, inspectFromAnalysis)
  assert.equal(SURFACE_MODELING_PLANARITY_TOLERANCE, 5e-10)
  assert.equal(SURFACE_SOLVER_PLANARITY_TOLERANCE, 1e-9)
})

test('派生：4e-10 / 6e-10 纯板膜通过（1e-9 以内），1.1e-9 显式失败', () => {
  for (const height of [8e-10, 1.2e-9]) {
    for (const behavior of ['plate', 'membrane'] as const) {
      const result = deriveAnalysisModel(surfaceModel(behavior, quad(height)))
      assert.ok(
        result.model.elements[0],
        `${behavior} 在 |e1·e3| = ${height / 2} 时必须派生成功`,
      )
    }
  }
  for (const behavior of ['plate', 'membrane'] as const) {
    assert.throws(
      () => deriveAnalysisModel(surfaceModel(behavior, quad(2.2e-9))),
      (error: unknown) => {
        assert.ok(error instanceof Error)
        assert.match(error.message, /surface-warped-unsupported/)
        assert.match(error.message, /构件 1/)
        assert.match(error.message, /\|e1·e3\|/)
        assert.match(error.message, /1e-9/)
        assert.match(error.message, /INCLINED_SURFACE_NOT_SUPPORTED/)
        return true
      },
      `${behavior} 在 |e1·e3| = 1.1e-9 时必须失败（与内核同界）`,
    )
  }
})

test('派生：恰好 1e-9 仍通过（判据是 `>`，与内核一致）', () => {
  // h = 2e-9 → |e1·e3| = 1e-9 恰好；等于阈值不做拒绝。
  const result = deriveAnalysisModel(surfaceModel('plate', quad(2e-9)))
  assert.ok(result.model.elements[0])
})

test('派生：建模容差内的全部采样（≤5e-10）都通过派生（一方向不变式）', () => {
  for (const height of [0, 2e-10, 5e-10, 8e-10, 1e-9] as const) {
    const cosine = height / 2
    assert.ok(cosine <= SURFACE_MODELING_PLANARITY_TOLERANCE)
    for (const behavior of ['shell', 'plate', 'membrane'] as const) {
      const result = deriveAnalysisModel(surfaceModel(behavior, quad(height)))
      assert.ok(result.model.elements[0], `${behavior}：${cosine} 必须通过派生`)
    }
  }
})

test('派生：完整壳允许投影——翘曲壳（含 1.1e-9 与 0.5 m 级）仍派生成功', () => {
  const warped = deriveAnalysisModel(
    surfaceModel('shell', [
      [0, 0, 0],
      [1, 0, 0],
      [1, 1, 0.5],
      [0, 1, 0],
    ]),
  )
  assert.equal(warped.model.elements[0]?.type, 'shell4')
  assert.ok(deriveAnalysisModel(surfaceModel('shell', quad(2.2e-9))).model.elements[0])
})

test('派生：病态几何（重复点 / 自交）显式失败；壳也不静默接受自交', () => {
  const duplicate = quad(0)
  const duplicated = [
    duplicate[0],
    duplicate[1],
    duplicate[1],
    duplicate[3],
  ] as const
  assert.throws(() => deriveAnalysisModel(surfaceModel('plate', duplicated)), /member-corners-degenerate/)
  for (const behavior of ['shell', 'plate', 'membrane'] as const) {
    assert.throws(
      () => deriveAnalysisModel(surfaceModel(behavior, BOWTIE)),
      /member-corners-self-intersecting/,
      `${behavior} 的自交四边形必须失败（Q4 面积 / 法向互相抵消）`,
    )
  }
})
