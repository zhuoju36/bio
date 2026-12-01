import assert from 'node:assert/strict'
import { after, describe, test } from 'node:test'

import { computeArea } from '@building-in-one/bio-mesh'

import { createSdfKernel } from './index.ts'
import type { SdfNode } from './index.ts'
import {
  BOX,
  SPHERE,
  UNIT_BOUNDS,
  assertWatertight,
  boxBounds,
  close,
  deepChain,
  expectSdfError,
  nonUniformBounds,
  volumeOf,
  wideUnion,
} from './test-support.ts'

// 默认即 worker 模式：几何用例同时验证"真实 wasm + worker 协议"整条链路。
const kernel = await createSdfKernel()

after(async () => {
  await kernel.close()
})

describe('内核信息与句柄', () => {
  test('版本来自 wasm，heapBytes 合理（≥ 初始 64 MB）', async () => {
    assert.ok(kernel.version.includes('libfive@918387a'), kernel.version)
    assert.ok(kernel.version.includes('bio-sdf-wrapper@1'), kernel.version)
    const heap = await kernel.heapBytes()
    assert.ok(heap >= 64 * 1024 * 1024, `heap=${heap}`)
  })

  test('createTree 返回正句柄，dispose 幂等', async () => {
    const handle = await kernel.createTree(SPHERE)
    assert.ok(Number.isInteger(handle) && handle > 0)
    await kernel.dispose(handle)
    await kernel.dispose(handle)
    await kernel.dispose(999_999)
  })
})

describe('球（r=1, res=64）', () => {
  test('约 37k 三角形、体积 4.18976 ±0.1%、watertight', async () => {
    const result = await kernel.mesh(SPHERE, boxBounds(1), 64, 0.02)
    assert.ok(
      result.triangleCount >= 36_000 && result.triangleCount <= 39_000,
      `三角形数 ${result.triangleCount}`,
    )
    assert.equal(result.cells, 64)
    assert.equal(result.resolution, 64)
    assert.equal(result.padding, 0.02)
    close(result.minFeature, 0.031875, 1e-9, 'minFeature')
    close(volumeOf(result.mesh), 4.189764, 0.004189, '体积')
    close(computeArea(result.mesh), 12.569388, 0.01257, '面积')
    assertWatertight(result.mesh, '球')
    close(result.bounds.min[0], -1.02, 1e-9, 'bounds.min[0]')
    close(result.bounds.max[2], 1.02, 1e-9, 'bounds.max[2]')
  })

  test('MeshData 结构：索引连续、法线单位、无 B-Rep 边', async () => {
    const result = await kernel.mesh(SPHERE, boxBounds(1), 64, 0.02)
    const { mesh, triangleCount, vertexCount } = result
    assert.equal(mesh.positions.length, vertexCount * 3)
    assert.equal(mesh.normals.length, vertexCount * 3)
    assert.equal(mesh.indices.length, triangleCount * 3)
    assert.equal(mesh.faceOfTriangle.length, triangleCount)
    assert.deepEqual(mesh.edges, [])
    let maxIndex = -1
    for (let index = 0; index < mesh.indices.length; index += 1) {
      const vertex = mesh.indices[index] ?? -1
      assert.ok(vertex >= 0 && vertex < vertexCount)
      if (vertex > maxIndex) maxIndex = vertex
    }
    assert.ok(maxIndex >= 0)
    for (let vertex = 0; vertex < Math.min(200, vertexCount); vertex += 1) {
      const x = mesh.normals[vertex * 3] ?? 0
      const y = mesh.normals[vertex * 3 + 1] ?? 0
      const z = mesh.normals[vertex * 3 + 2] ?? 0
      close(Math.hypot(x, y, z), 1, 1e-4, `法线 ${vertex}`)
    }
  })

  test('省略 padding 时默认外扩 1.5 cell，仍 watertight', async () => {
    const result = await kernel.mesh(SPHERE, UNIT_BOUNDS, 64)
    assert.ok(result.padding > 0)
    assert.ok(result.padding >= 0.5 * result.minFeature)
    assert.ok(result.bounds.min[0] < UNIT_BOUNDS.min[0])
    assertWatertight(result.mesh, '默认 padding 球')
  })

  test('同参数命中 LRU（cached=true、key 不变），改参数 miss', async () => {
    const first = await kernel.mesh({ op: 'sphere', r: 0.75 }, boxBounds(0.8), 64, 0.02)
    assert.equal(first.cached, false)
    const second = await kernel.mesh({ op: 'sphere', r: 0.75 }, boxBounds(0.8), 64, 0.02)
    assert.equal(second.cached, true)
    assert.equal(second.key, first.key)
    assert.equal(second.triangleCount, first.triangleCount)

    const changed = await kernel.mesh({ op: 'sphere', r: 0.8 }, boxBounds(0.8), 64, 0.02)
    assert.equal(changed.cached, false)
    assert.notEqual(changed.key, first.key)
  })
})

describe('盒与包边', () => {
  test('2³ 盒 res=64：12 三角形、体积 8、面积 24、watertight', async () => {
    const result = await kernel.mesh(BOX, boxBounds(1), 64, 0.02)
    assert.equal(result.triangleCount, 12)
    assert.equal(result.vertexCount, 8)
    close(volumeOf(result.mesh), 8, 1e-5, '体积')
    close(computeArea(result.mesh), 24, 1e-5, '面积')
    assertWatertight(result.mesh, '盒')
  })

  test('显式 padding=0 时内部仍补至少半 cell', async () => {
    const result = await kernel.mesh(BOX, boxBounds(1), 64, 0)
    assert.ok(result.padding >= 0.5 * result.minFeature - 1e-9)
    assert.ok(result.bounds.min[0] <= -1 - 0.5 * result.minFeature + 1e-9)
    assert.equal(result.triangleCount, 12)
    assertWatertight(result.mesh, 'padding=0 盒')
  })
})

describe('布尔', () => {
  test('box ∪ smooth sphere：非空、体积量级合理、watertight', async () => {
    const node: SdfNode = {
      op: 'smoothUnion',
      k: 0.2,
      children: [BOX, { op: 'sphere', r: 1.2 }],
    }
    const result = await kernel.mesh(node, nonUniformBounds(1.3, 1.3, 1.3), 64, 0.02)
    assert.ok(result.triangleCount > 1_000)
    close(volumeOf(result.mesh), 9.1658, 0.01, '体积')
    assertWatertight(result.mesh, 'smooth union')
  })

  test('box − sphere：非空、体积 5.855 ±1%、watertight', async () => {
    const node: SdfNode = {
      op: 'subtract',
      children: [BOX, { op: 'sphere', r: 0.8 }],
    }
    const result = await kernel.mesh(node, boxBounds(1.1), 64, 0.02)
    assert.ok(result.triangleCount > 1_000)
    close(volumeOf(result.mesh), 5.8544, 0.01, '体积')
    assertWatertight(result.mesh, 'subtract')
  })

  test('无限平面单独 mesh → sdf-mesh-empty（field=bounds）', async () => {
    const plane: SdfNode = { op: 'plane', normal: [0, 1, 0] }
    const error = await expectSdfError('sdf-mesh-empty', () =>
      kernel.mesh(plane, boxBounds(1), 64, 0.02),
    )
    assert.equal(error.field, 'bounds')
  })

  test('plane ∩ box 有效：体积 4、watertight', async () => {
    const node: SdfNode = {
      op: 'intersect',
      children: [{ op: 'plane', normal: [0, 1, 0] }, BOX],
    }
    const result = await kernel.mesh(node, boxBounds(1), 64, 0.02)
    assert.ok(result.triangleCount > 0)
    close(volumeOf(result.mesh), 4, 1e-3, '体积')
    assertWatertight(result.mesh, 'plane∩box')
  })
})

describe('基元与变换', () => {
  test('圆柱：体积 πr²h ±1%、watertight', async () => {
    const result = await kernel.mesh(
      { op: 'cylinder', r: 0.5, h: 2 },
      nonUniformBounds(0.6, 0.6, 1.1),
      64,
      0.02,
    )
    close(volumeOf(result.mesh), Math.PI * 0.25 * 2, 0.02, '体积')
    assertWatertight(result.mesh, '圆柱')
  })

  test('圆台：体积 2.0944 ±1%、watertight', async () => {
    const result = await kernel.mesh(
      { op: 'cone', r1: 1, r2: 0, h: 2 },
      boxBounds(1.1),
      64,
      0.02,
    )
    close(volumeOf(result.mesh), (Math.PI * 2) / 3, 0.02, '体积')
    assertWatertight(result.mesh, '圆台')
  })

  test('圆环：体积 1.7773 ±1.5%、watertight（非立方 bounds 的 cells 台阶）', async () => {
    const result = await kernel.mesh(
      { op: 'torus', R: 1, r: 0.3 },
      nonUniformBounds(1.35, 1.35, 0.4),
      64,
      0.05,
    )
    assert.ok(result.triangleCount > 1_000)
    close(volumeOf(result.mesh), 1.7773, 0.027, '体积')
    assertWatertight(result.mesh, '圆环')
    assert.ok(result.cells > 0 && result.cells <= 64)
  })

  test('旋转盒：体积仍为 8（±1%）且 watertight', async () => {
    const node: SdfNode = {
      op: 'rotate',
      euler: [0.3, 0.5, 0.7],
      child: BOX,
    }
    const result = await kernel.mesh(node, boxBounds(1.75), 64, 0.05)
    close(volumeOf(result.mesh), 8, 0.01, '体积')
    assertWatertight(result.mesh, '旋转盒')
  })

  test('平移球：体积 4.18976 ±0.1%', async () => {
    const node: SdfNode = {
      op: 'translate',
      by: [0.5, 0, 0],
      child: SPHERE,
    }
    const result = await kernel.mesh(node, boxBounds(1.55), 64, 0.02)
    close(volumeOf(result.mesh), 4.189764, 0.004189, '体积')
    assertWatertight(result.mesh, '平移球')
  })

  test('非均匀缩放球：体积 ×2（±1%）', async () => {
    const node: SdfNode = {
      op: 'scale',
      by: [2, 1, 1],
      child: SPHERE,
    }
    const result = await kernel.mesh(node, nonUniformBounds(2, 1, 1, 0.05), 64, 0.02)
    close(volumeOf(result.mesh), 8.3776, 0.04, '体积')
    assertWatertight(result.mesh, '缩放球')
  })

  test('offset +0.1：体积 ≈ 4/3π·1.1³', async () => {
    const node: SdfNode = { op: 'offset', amount: 0.1, child: SPHERE }
    const result = await kernel.mesh(node, boxBounds(1.2), 64, 0.02)
    close(volumeOf(result.mesh), 5.5753, 0.02, '体积')
    assertWatertight(result.mesh, 'offset 球')
  })
})

describe('错误码（worker 透传）', () => {
  test('非法球半径 → sdf-invalid-tree / node.r', async () => {
    const error = await expectSdfError('sdf-invalid-tree', () =>
      kernel.mesh({ op: 'sphere', r: -1 } as unknown as SdfNode, boxBounds(1), 64, 0.02),
    )
    assert.equal(error.field, 'node.r')
  })

  test('深度超过 32 → sdf-invalid-tree', async () => {
    const error = await expectSdfError('sdf-invalid-tree', () =>
      kernel.mesh(deepChain(33), boxBounds(1), 64, 0.02),
    )
    assert.ok(error.field?.startsWith('node'), error.field)
    assert.ok(error.message.includes('深度'), error.message)
  })

  test('节点数超过 512 → sdf-invalid-tree', async () => {
    const error = await expectSdfError('sdf-invalid-tree', () =>
      kernel.mesh(wideUnion(512), boxBounds(1), 64, 0.02),
    )
    assert.ok(error.message.includes('512'), error.message)
  })

  test('resolution 越界 → sdf-invalid-tree / resolution', async () => {
    const error = await expectSdfError('sdf-invalid-tree', () =>
      kernel.mesh(SPHERE, boxBounds(1), 63, 0.02),
    )
    assert.equal(error.field, 'resolution')
  })

  test('padding 为负 → sdf-invalid-tree / padding', async () => {
    const error = await expectSdfError('sdf-invalid-tree', () =>
      kernel.mesh(SPHERE, boxBounds(1), 64, -1),
    )
    assert.equal(error.field, 'padding')
  })

  test('bounds 反向 → sdf-invalid-tree / bounds.max[0]', async () => {
    const error = await expectSdfError('sdf-invalid-tree', () =>
      kernel.mesh(SPHERE, { min: [1, 1, 1], max: [0, 2, 2] }, 64, 0.02),
    )
    assert.equal(error.field, 'bounds.max[0]')
  })

  test('未知 op → sdf-invalid-tree / node.op', async () => {
    const error = await expectSdfError('sdf-invalid-tree', () =>
      kernel.mesh({ op: 'blob' } as unknown as SdfNode, boxBounds(1), 64, 0.02),
    )
    assert.equal(error.field, 'node.op')
  })
})

describe('生命周期', () => {
  test('inline 内核关闭后所有操作拒绝，close 幂等', async () => {
    const inline = await createSdfKernel({ mode: 'inline' })
    const result = await inline.mesh(SPHERE, boxBounds(1), 64, 0.02)
    assert.ok(result.triangleCount > 0)
    await inline.close()
    await inline.close()
    const error = await expectSdfError('sdf-kernel-error', () =>
      inline.mesh(SPHERE, boxBounds(1), 64, 0.02),
    )
    assert.equal(error.field, 'kernel')
    await expectSdfError('sdf-kernel-error', () => inline.heapBytes())
  })
})
