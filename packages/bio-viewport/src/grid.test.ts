/**
 * 网格 / 坐标轴内核的契约测试（Node，无 WebGL；three 的几何/场景是纯对象）。
 *
 * 覆盖：
 *  - `gridLayout` 的 1→2→5→10 加粗与上限（与结构旧 `workplaneGridLayout`
 *    逐位一致）；
 *  - `buildGrid` 的线段数 / 顶点色分组（次格 / 主格 / u、v 轴）；
 *  - `createGrid` 的生命周期：挂场景、显隐不重建、换布局只重建几何、
 *    外部材质不回收、释放幂等；
 *  - `buildAxes` 的三轴颜色与负半轴选项。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import * as THREE from 'three'

import {
  DEFAULT_AXES_COLORS,
  DEFAULT_GRID_COLORS,
  buildAxes,
  buildGrid,
  createGrid,
  gridLayout,
} from './grid.ts'

/** 读出某条线段（两个顶点）的第一个顶点色，用于断言颜色分组。 */
function segmentColor(geometry: THREE.BufferGeometry, index: number): number[] {
  const attribute = geometry.getAttribute('color')
  // `getX(index)` 的 index 是**顶点序号**（内部再乘 itemSize）。
  const vertex = index * 2
  return [
    attribute.getX(vertex),
    attribute.getY(vertex),
    attribute.getZ(vertex),
  ]
}

/** 顶点色是否等于某个十六进制色（按 three 的线性转换口径）。 */
function sameColor(actual: readonly number[], hex: number): boolean {
  const color = new THREE.Color(hex)
  return (
    Math.abs((actual[0] ?? Number.NaN) - color.r) < 1e-6 &&
    Math.abs((actual[1] ?? Number.NaN) - color.g) < 1e-6 &&
    Math.abs((actual[2] ?? Number.NaN) - color.b) < 1e-6
  )
}

test('gridLayout：1 m 格距随模型跨度取整，格距保持 1→2→5→10 序列', () => {
  const small = gridLayout(6, 1)
  assert.equal(small.cell, 1)
  assert.ok(small.divisions >= 4)
  const large = gridLayout(120, 1)
  assert.ok(large.cell > 1, '大模型必须放粗格距')
  assert.ok(large.half > 0)
  assert.equal(large.half, large.divisions * large.cell)
  assert.equal(gridLayout(600, 1).cell, 10)
  // 小于 1 m 的格距按输入保留（mm→m 之后 0.5 也合法）。
  assert.equal(gridLayout(6, 0.5).cell, 0.5)
  // 畸形输入不抛异常、不返回 NaN。
  const fallback = gridLayout(Number.NaN, Number.NaN)
  assert.ok(Number.isFinite(fallback.cell) && fallback.cell > 0)
  assert.ok(Number.isFinite(fallback.half) && fallback.half > 0)
  assert.ok(fallback.divisions >= 4)
  const tight = gridLayout(1000, 1, 10)
  assert.ok(tight.divisions <= 10, 'maxDivisions 是硬上限')
})

test('buildGrid：一张顶点色 LineSegments，轴线/主格/次格颜色正确', () => {
  const layout = { cell: 1, half: 5, divisions: 5 }
  const built = buildGrid({ layout })
  assert.ok(built !== null)
  if (built === null) return
  // 每个方向 (2*5+1)=11 条，两个方向 22 条；每条两个顶点。
  assert.equal(built.segmentCount, 22)
  assert.equal(built.object.geometry.getAttribute('position').count, 44)
  assert.equal(built.object.userData.workplaneGrid, true)
  assert.equal(built.object.name, 'bio-viewport-grid')

  // 线序：index=-5 先 push u 线再 push v 线。index=0 → 第 10、11 条。
  const geometry = built.object.geometry
  assert.ok(sameColor(segmentColor(geometry, 10), DEFAULT_GRID_COLORS.axisU))
  assert.ok(sameColor(segmentColor(geometry, 11), DEFAULT_GRID_COLORS.axisV))
  // index=-5 / 5 同时是 5 的倍数（主格），index=-4 是次格。
  assert.ok(sameColor(segmentColor(geometry, 0), DEFAULT_GRID_COLORS.major))
  assert.ok(sameColor(segmentColor(geometry, 2), DEFAULT_GRID_COLORS.minor))
  // 自定义颜色全部生效。
  const custom = buildGrid({
    layout,
    colors: { minor: 0x111111, major: 0x222222, axisU: 0x333333, axisV: 0x444444 },
  })
  assert.ok(custom !== null)
  if (custom !== null) {
    assert.ok(sameColor(segmentColor(custom.object.geometry, 0), 0x222222))
    assert.ok(sameColor(segmentColor(custom.object.geometry, 2), 0x111111))
    assert.ok(sameColor(segmentColor(custom.object.geometry, 10), 0x333333))
    assert.ok(sameColor(segmentColor(custom.object.geometry, 11), 0x444444))
  }
  // majorEvery=0 关闭主格（CAD3D 口径：只有普通线 + 中线两色）。
  const noMajor = buildGrid({
    layout,
    majorEvery: 0,
    colors: { minor: 0x010101, major: 0x020202, axisU: 0x030303, axisV: 0x040404 },
  })
  assert.ok(noMajor !== null)
  if (noMajor !== null) {
    assert.ok(sameColor(segmentColor(noMajor.object.geometry, 0), 0x010101))
    assert.ok(sameColor(segmentColor(noMajor.object.geometry, 10), 0x030303))
  }
  // 非法布局返回 null。
  assert.equal(buildGrid({ layout: { cell: 0, half: 5, divisions: 5 } }), null)
  assert.equal(buildGrid({ layout: { cell: 1, half: 0, divisions: 5 } }), null)
})

test('buildGrid：外部材质不被标记为自有；缺省材质是顶点色线材质', () => {
  const external = new THREE.LineBasicMaterial({ vertexColors: true })
  const built = buildGrid({ layout: { cell: 1, half: 2, divisions: 2 }, material: external })
  assert.ok(built !== null)
  if (built !== null) {
    assert.equal(built.ownsMaterial, false)
    assert.equal(built.object.material, external)
  }
  const own = buildGrid({ layout: { cell: 1, half: 2, divisions: 2 } })
  assert.ok(own !== null)
  if (own !== null) {
    assert.equal(own.ownsMaterial, true)
    assert.equal((own.object.material as THREE.LineBasicMaterial).vertexColors, true)
  }
})

test('buildAxes：三条轴 / 默认只画正半轴 / 颜色 X红 Y绿 Z蓝', () => {
  const axes = buildAxes({ size: 3 })
  const positions = axes.geometry.getAttribute('position')
  assert.equal(positions.count, 6, '三条线段 = 6 个顶点')
  assert.deepEqual(
    [positions.getX(0), positions.getY(0), positions.getZ(0)],
    [0, 0, 0],
    '默认从原点出发（不画负半轴）',
  )
  assert.deepEqual([positions.getX(1), positions.getY(1), positions.getZ(1)], [3, 0, 0])
  assert.ok(sameColor(segmentColor(axes.geometry, 0), DEFAULT_AXES_COLORS.x))
  assert.ok(sameColor(segmentColor(axes.geometry, 1), DEFAULT_AXES_COLORS.y))
  assert.ok(sameColor(segmentColor(axes.geometry, 2), DEFAULT_AXES_COLORS.z))
  assert.equal(axes.userData.viewportAxes, true)

  const negative = buildAxes({ size: 2, negative: true })
  const negativePositions = negative.geometry.getAttribute('position')
  assert.equal(negativePositions.getX(0), -2, 'negative 从 -size 开始')
})

test('createGrid：挂场景 / 显隐不重建 / 换布局只重建几何 / 摆位 / 释放幂等', () => {
  const scene = new THREE.Scene()
  const external = new THREE.LineBasicMaterial({ vertexColors: true })
  let externalDisposed = 0
  const originalExternalDispose = external.dispose.bind(external)
  external.dispose = () => {
    externalDisposed += 1
    originalExternalDispose()
  }
  const grid = createGrid({
    scene,
    layout: { cell: 1, half: 5, divisions: 5 },
    material: external,
    name: 'test-grid',
  })
  assert.equal(scene.children.length, 1)
  let info = grid.info()
  assert.equal(info.present, true)
  assert.equal(info.visible, true)
  assert.equal(info.generation, 1)
  assert.equal(info.segmentCount, 22)
  assert.equal(info.cell, 1)
  assert.equal(info.objectCount, 1)
  assert.equal(info.name, 'test-grid')

  // 显隐：只改 visible，不重建。
  assert.equal(grid.setVisible(false), false)
  info = grid.info()
  assert.equal(info.visible, false)
  assert.equal(info.generation, 1, '显隐不重建几何')
  grid.setVisible(true)

  // 摆位：写根对象的位置/四元数。
  grid.setTransform([1, 2, 3], [0, 0, 0, 1])
  assert.deepEqual(grid.object.position.toArray(), [1, 2, 3])
  assert.deepEqual(grid.object.quaternion.toArray(), [0, 0, 0, 1])
  // 坏值不写 NaN。
  grid.setTransform([Number.NaN, 0, 0], null)
  assert.deepEqual(grid.object.position.toArray(), [1, 2, 3])

  // 换布局：重建几何但保留显隐/摆位；旧几何被释放。
  const oldLines = grid.lines
  const oldGeometry = oldLines?.geometry
  assert.ok(oldGeometry !== undefined && oldGeometry !== null)
  let oldDisposed = 0
  const originalDispose = oldGeometry.dispose.bind(oldGeometry)
  oldGeometry.dispose = () => {
    oldDisposed += 1
    originalDispose()
  }
  assert.equal(grid.setLayout({ cell: 1, half: 3, divisions: 3 }), true)
  assert.equal(oldDisposed, 1, '旧几何必须释放')
  info = grid.info()
  assert.equal(info.generation, 2)
  assert.equal(info.segmentCount, 14)
  assert.deepEqual(grid.object.position.toArray(), [1, 2, 3], '摆位保留')
  assert.equal(externalDisposed, 0, '外部共享材质不能回收')

  // 释放：摘场景 + 释放几何 + 幂等；自有材质才回收。
  const lines = grid.lines
  assert.ok(lines !== null)
  let geometryDisposed = 0
  const disposeGeometry = lines.geometry.dispose.bind(lines.geometry)
  lines.geometry.dispose = () => {
    geometryDisposed += 1
    disposeGeometry()
  }
  grid.dispose()
  assert.equal(scene.children.length, 0)
  assert.equal(geometryDisposed, 1)
  assert.equal(grid.info().disposed, true)
  grid.dispose()
  assert.equal(geometryDisposed, 1, '第二次 dispose 不重复释放')
  assert.equal(grid.setLayout({ cell: 1, half: 1, divisions: 1 }), false, '释放后不再建')

  // 没有外部材质时，自有材质在释放时被回收。
  const ownGrid = createGrid({ layout: { cell: 1, half: 1, divisions: 1 } })
  const ownMaterial = (ownGrid.lines as THREE.LineSegments).material as THREE.Material
  let ownMaterialDisposed = 0
  const disposeMaterial = ownMaterial.dispose.bind(ownMaterial)
  ownMaterial.dispose = () => {
    ownMaterialDisposed += 1
    disposeMaterial()
  }
  ownGrid.dispose()
  assert.equal(ownMaterialDisposed, 1)
})

test('createGrid：axes 选项附带世界坐标轴；没有 layout 也能先建空网格', () => {
  const scene = new THREE.Scene()
  const grid = createGrid({ scene, axes: true, axesSize: 2 })
  const info = grid.info()
  assert.equal(info.present, false)
  assert.equal(info.axes, true)
  assert.equal(info.objectCount, 1, '只有坐标轴')
  assert.ok(grid.axes !== null)
  assert.equal(grid.setLayout({ cell: 1, half: 2, divisions: 2 }), true)
  assert.equal(grid.info().objectCount, 2)
  grid.dispose()
  assert.equal(scene.children.length, 0)
})
