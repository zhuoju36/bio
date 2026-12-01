import assert from 'node:assert/strict'
import { after, describe, test } from 'node:test'

import { computeBounds, isMeshKernelError } from '@building-in-one/bio-mesh'
import type { MeshKernelError, MeshErrorCode, MeshKernel } from '@building-in-one/bio-mesh'

import { createManifoldMeshKernel } from './index.ts'
import { cylinderMesh, expandedCube, openCube, unitCube } from './test-support.ts'

const kernel = await createManifoldMeshKernel()

after(async () => {
  await kernel.close()
})

function close(actual: number, expected: number, tolerance = 1e-9): void {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `期望 ${expected}，实际 ${actual}（容差 ${tolerance}）`,
  )
}

async function expectKernelError(
  code: MeshErrorCode,
  run: () => Promise<unknown>,
): Promise<MeshKernelError> {
  try {
    await run()
  } catch (error) {
    assert.ok(isMeshKernelError(error), `期望 MeshKernelError，实际 ${String(error)}`)
    assert.equal(error.code, code)
    return error
  }
  assert.fail(`期望拒绝 ${code}，实际成功`)
}

function assertBoundsEqual(
  actual: { min: readonly [number, number, number]; max: readonly [number, number, number] } | null,
  expected: { min: readonly [number, number, number]; max: readonly [number, number, number] },
  tolerance = 1e-6,
): void {
  assert.ok(actual !== null)
  for (let axis = 0; axis < 3; axis += 1) {
    close(actual.min[axis] ?? 0, expected.min[axis] ?? 0, tolerance)
    close(actual.max[axis] ?? 0, expected.max[axis] ?? 0, tolerance)
  }
}

describe('manifold-3d 内核：建网格 / 测量', () => {
  test('版本与立方体测量（体积 1、面积 6、12 三角形）', async () => {
    assert.ok(kernel.version.includes('manifold-3d@3.5.5'))
    assert.ok(kernel.version.includes('meshoptimizer@1.3.0'))
    const info = await kernel.createMesh(unitCube())
    assert.equal(info.meshId, 'mesh-0')
    assert.equal(info.vertexCount, 8)
    assert.equal(info.triangleCount, 12)
    assert.equal(info.manifold, true)
    close(info.volume, 1)
    close(info.area, 6)
    assert.deepEqual(info.bounds, { min: [0, 0, 0], max: [1, 1, 1] })

    const measured = await kernel.measure(info.meshId)
    assert.equal(measured.manifold, true)
    assert.equal(measured.triangleCount, 12)
    close(measured.volume, 1)
    close(measured.area, 6)
    assert.deepEqual(measured.bounds, { min: [0, 0, 0], max: [1, 1, 1] })
  })

  test('readMesh 返回深拷贝，改返回值不影响会话', async () => {
    const info = await kernel.createMesh(unitCube())
    const mesh = await kernel.readMesh(info.meshId)
    assert.equal(mesh.indices.length / 3, 12)
    assert.deepEqual(computeBounds(mesh), { min: [0, 0, 0], max: [1, 1, 1] })
    mesh.positions[0] = 99
    mesh.indices[0] = 7
    assert.deepEqual((await kernel.measure(info.meshId)).bounds, {
      min: [0, 0, 0],
      max: [1, 1, 1],
    })
    await expectKernelError('mesh-not-found', () => kernel.readMesh('mesh-99999'))
  })

  test('坏索引 / NaN 在 createMesh 前被拒绝（不调 wasm）', async () => {
    const badIndex = unitCube()
    badIndex.indices[0] = 99
    const indexError = await expectKernelError('mesh-invalid-parameter', () =>
      kernel.createMesh(badIndex),
    )
    assert.ok(indexError.field?.startsWith('mesh.indices'))

    const nan = unitCube()
    nan.positions[0] = Number.NaN
    const nanError = await expectKernelError('mesh-invalid-parameter', () =>
      kernel.createMesh(nan),
    )
    assert.ok(nanError.field?.startsWith('mesh.positions'))
  })

  test('非流形网格允许进会话（info.manifold=false），方便先修复', async () => {
    const info = await kernel.createMesh(openCube())
    assert.equal(info.manifold, false)
    assert.equal(info.triangleCount, 11)
    const measured = await kernel.measure(info.meshId)
    assert.equal(measured.manifold, false)
    // 开放网格没有可定义的内外，体积必须是 0 而不是随便一个数。
    assert.equal(measured.volume, 0)
    assert.ok(measured.area > 0)
  })
})

describe('manifold-3d 内核：布尔', () => {
  test('两个 1m 立方体（重叠 0.5）：差集 0.5 / 并集 1.5 / 交集 0.5（±1e-9）', async () => {
    const a = await kernel.createMesh(unitCube())
    const b = await kernel.createMesh(unitCube([0.5, 0, 0]))
    const difference = await kernel.boolean('difference', a.meshId, b.meshId)
    const union = await kernel.boolean('union', a.meshId, b.meshId)
    const intersection = await kernel.boolean('intersection', a.meshId, b.meshId)

    close(difference.info.volume, 0.5)
    close(union.info.volume, 1.5)
    close(intersection.info.volume, 0.5)
    assert.ok(difference.info.triangleCount > 0)
    assert.ok(union.info.triangleCount > 0)
    assert.ok(intersection.info.triangleCount > 0)
    assert.equal(difference.info.manifold, true)
    assert.equal(union.info.manifold, true)
    assert.equal(intersection.info.manifold, true)
    // 差集是 0.5×1×1 的长方体：12 个三角形、面积 4。
    assert.equal(difference.info.triangleCount, 12)
    close(difference.info.area, 4)
    // M3/P250：布尔结果带统计，输入面数与结果水密检查都能直接回显。
    assert.deepEqual(difference.stats.beforeTriangles, [12, 12])
    assert.equal(difference.stats.op, 'difference')
    assert.equal(difference.stats.afterTriangles, difference.info.triangleCount)
    assert.equal(difference.stats.watertight.watertight, true)
    assert.equal(difference.stats.watertight.boundaryEdges, 0)
    assert.equal(union.stats.watertight.watertight, true)
    assert.equal(intersection.stats.watertight.watertight, true)
    // 输入保留：还能再量。
    close((await kernel.measure(a.meshId)).volume, 1)
    close((await kernel.measure(b.meshId)).volume, 1)
  })

  test('非流形输入不硬跑：open cube 的布尔/减面报 mesh-not-manifold', async () => {
    const open = await kernel.createMesh(openCube())
    const cube = await kernel.createMesh(unitCube())
    await expectKernelError('mesh-not-manifold', () =>
      kernel.boolean('union', open.meshId, cube.meshId),
    )
    await expectKernelError('mesh-not-manifold', () =>
      kernel.simplify(open.meshId, { targetRatio: 0.5 }),
    )
  })

  test('未知布尔运算 / 不存在 id 显式拒绝', async () => {
    const cube = await kernel.createMesh(unitCube())
    const opError = await expectKernelError('mesh-invalid-parameter', () =>
      kernel.boolean('xor' as never, cube.meshId, cube.meshId),
    )
    assert.equal(opError.field, 'op')
    await expectKernelError('mesh-not-found', () =>
      kernel.boolean('union', 'mesh-99999', cube.meshId),
    )
    await expectKernelError('mesh-not-found', () =>
      kernel.boolean('union', cube.meshId, 'mesh-99999'),
    )
  })
})

describe('manifold-3d 内核：M3 切割 / 修剪 / 合并 / 边线', () => {
  test('split：立方体 z=0.5 切成两个新 id，输入保留；cap 后两侧水密', async () => {
    const cube = await kernel.createMesh(unitCube())
    const result = await kernel.split(cube.meshId, {
      origin: [0, 0, 0.5],
      normal: [0, 0, 1],
    })
    assert.notEqual(result.positive.meshId, cube.meshId)
    assert.notEqual(result.negative.meshId, result.positive.meshId)
    assert.equal(result.stats.inputTriangles, 12)
    assert.equal(result.stats.positive.watertight, false)
    const positive = await kernel.readMesh(result.positive.meshId)
    const negative = await kernel.readMesh(result.negative.meshId)
    assert.ok(positive.indices.length > 0)
    assert.ok(negative.indices.length > 0)
    close((await kernel.measure(cube.meshId)).volume, 1, 1e-9)
    // 再切一次（cap）得到两个水密半块，体积各 0.5。
    const capped = await kernel.split(
      cube.meshId,
      { origin: [0, 0, 0.5], normal: [0, 0, 1] },
      { cap: true },
    )
    assert.equal(capped.stats.positive.watertight, true)
    assert.equal(capped.stats.negative.watertight, true)
    close(capped.positive.volume, 0.5, 1e-6)
    close(capped.negative.volume, 0.5, 1e-6)
  })

  test('trim 平面：保留正侧不封口（开放）；封口后是 0.5 m³ 水密实体', async () => {
    const cube = await kernel.createMesh(unitCube())
    const open = await kernel.trim(cube.meshId, {
      plane: { origin: [0, 0, 0.5], normal: [0, 0, 1] },
    })
    assert.equal(open.stats.mode, 'plane')
    assert.equal(open.stats.keepSide, 'positive')
    assert.equal(open.stats.watertight.watertight, false)
    assert.equal(open.info.triangleCount, open.stats.afterTriangles)
    const openMesh = await kernel.readMesh(open.meshId)
    assert.deepEqual(computeBounds(openMesh)?.min, [0, 0, 0.5])
    const capped = await kernel.trim(cube.meshId, {
      plane: { origin: [0, 0, 0.5], normal: [0, 0, 1] },
      keepSide: 'negative',
      cap: true,
    })
    assert.equal(capped.stats.keepSide, 'negative')
    assert.equal(capped.stats.cappedLoops, 1)
    assert.equal(capped.stats.watertight.watertight, true)
    close(capped.info.volume, 0.5, 1e-6)
  })

  test('trim 边界：闭合矩形拉伸成棱柱，按内部/外部取半个立方体', async () => {
    const cube = await kernel.createMesh(unitCube())
    const boundary = {
      closed: true,
      points: [
        [0, 0, 0],
        [0.5, 0, 0],
        [0.5, 1, 0],
        [0, 1, 0],
      ] as const,
    }
    const inside = await kernel.trim(cube.meshId, {
      mode: 'boundary',
      boundary,
      keepInside: true,
    })
    assert.equal(inside.stats.mode, 'boundary')
    assert.equal(inside.stats.keepSide, 'inside')
    assert.equal(inside.stats.watertight.watertight, true)
    close(inside.info.volume, 0.5, 1e-6)
    const insideMesh = await kernel.readMesh(inside.meshId)
    close(computeBounds(insideMesh)?.max[0] ?? Number.NaN, 0.5)

    const outside = await kernel.trim(cube.meshId, {
      mode: 'boundary',
      boundary,
      keepInside: false,
    })
    assert.equal(outside.stats.keepSide, 'outside')
    assert.equal(outside.stats.watertight.watertight, true)
    close(outside.info.volume, 0.5, 1e-6)
    close((await kernel.measure(cube.meshId)).volume, 1, 1e-9)
  })

  test('trim 边界：开口网格/非闭合折线显式拒绝', async () => {
    const open = await kernel.createMesh(openCube())
    await expectKernelError('mesh-not-manifold', () =>
      kernel.trim(open.meshId, {
        mode: 'boundary',
        boundary: {
          closed: true,
          points: [
            [0, 0, 0],
            [0.5, 0, 0],
            [0.5, 1, 0],
            [0, 1, 0],
          ],
        },
      }),
    )
    const cube = await kernel.createMesh(unitCube())
    const error = await expectKernelError('mesh-invalid-parameter', () =>
      kernel.trim(cube.meshId, {
        mode: 'boundary',
        boundary: {
          closed: false,
          points: [
            [0, 0, 0],
            [0.5, 0, 0],
            [0.5, 1, 0],
          ],
        },
      }),
    )
    assert.equal(error.field, 'boundary.closed')
  })

  test('trim 平面参数错误 / 不存在 id 显式拒绝', async () => {
    const cube = await kernel.createMesh(unitCube())
    await expectKernelError('mesh-invalid-parameter', () =>
      kernel.trim(cube.meshId, {
        plane: { origin: [0, 0, 0], normal: [0, 0, 0] },
      }),
    )
    await expectKernelError('mesh-not-found', () =>
      kernel.trim('mesh-99999', {
        plane: { origin: [0, 0, 0.5], normal: [0, 0, 1] },
      }),
    )
  })

  test('join：两个分离立方体合成 24 三角、体积 2、水密；输入保留', async () => {
    const first = await kernel.createMesh(unitCube())
    const second = await kernel.createMesh(unitCube([2, 0, 0]))
    const joined = await kernel.join([first.meshId, second.meshId])
    assert.equal(joined.stats.inputMeshes, 2)
    assert.equal(joined.stats.outputTriangles, 24)
    assert.equal(joined.stats.weldedVertices, 0)
    assert.equal(joined.stats.watertight.watertight, true)
    close(joined.info.volume, 2, 1e-6)
    close((await kernel.measure(first.meshId)).volume, 1, 1e-9)
    close((await kernel.measure(second.meshId)).volume, 1, 1e-9)

    await expectKernelError('mesh-invalid-parameter', () => kernel.join([first.meshId]))
    await expectKernelError('mesh-invalid-parameter', () =>
      kernel.join([first.meshId, first.meshId]),
    )
    await expectKernelError('mesh-not-found', () =>
      kernel.join([first.meshId, 'mesh-99999']),
    )
  })

  test('join 容差焊接共享面：非流形如实报告，不假装成功', async () => {
    const first = await kernel.createMesh(unitCube())
    const second = await kernel.createMesh(unitCube([1, 0, 0]))
    const joined = await kernel.join([first.meshId, second.meshId])
    assert.equal(joined.stats.weldedVertices, 4)
    assert.equal(joined.stats.outputVertices, 12)
    assert.equal(joined.stats.watertight.watertight, false)
    assert.ok(joined.stats.watertight.nonManifoldEdges >= 4)
  })

  test('extractEdges：立方体 12 条特征边；开口立方体 3 条边界边', async () => {
    const cube = await kernel.createMesh(unitCube())
    const edges = await kernel.extractEdges(cube.meshId)
    assert.equal(edges.boundaryEdges, 0)
    assert.equal(edges.featureEdges, 12)
    assert.ok(edges.lines.length > 0)
    assert.ok(edges.lines.every((line) => line.kind === 'feature'))

    const open = await kernel.createMesh(openCube())
    const openEdges = await kernel.extractEdges(open.meshId)
    assert.equal(openEdges.boundaryEdges, 3)
    assert.ok(openEdges.lines.some((line) => line.kind === 'boundary'))
    // 只读：不产生新网格、不改输入。
    assert.equal((await kernel.measure(cube.meshId)).triangleCount, 12)
  })

  test('边线/切割参数畸形输入不抛 TypeError', async () => {
    const cube = await kernel.createMesh(unitCube())
    await expectKernelError('mesh-invalid-parameter', () =>
      kernel.extractEdges(cube.meshId, { boundary: false, feature: false }),
    )
    await expectKernelError('mesh-invalid-parameter', () =>
      kernel.split(cube.meshId, { origin: [0, 0, 0], normal: [0, 0, 0] }),
    )
  })
})

describe('manifold-3d 内核：减面（meshoptimizer）', () => {
  test('圆柱减面 50%：三角数减半，体积误差 < 1%', async () => {
    const source = await kernel.createMesh(cylinderMesh(64))
    assert.equal(source.triangleCount, 256)
    // 64 边形圆柱离解析体积 πr²h 差 0.16%，仍应在 1% 内。
    close(source.volume, Math.PI * 0.25, Math.PI * 0.25 * 0.01)

    const simplified = await kernel.simplify(source.meshId, { targetRatio: 0.5 })
    assert.equal(simplified.info.triangleCount, 128)
    close(simplified.info.triangleCount / source.triangleCount, 0.5)
    assert.equal(simplified.info.manifold, true)
    const relativeError = Math.abs(simplified.info.volume - source.volume) / source.volume
    assert.ok(relativeError < 0.01, `体积相对误差 ${relativeError} 应 < 1%`)
    // 源网格保留。
    assert.equal((await kernel.measure(source.meshId)).triangleCount, 256)
  })

  test('只给 targetError 时按默认 50% 减面；非法参数显式拒绝', async () => {
    const source = await kernel.createMesh(cylinderMesh(64))
    const simplified = await kernel.simplify(source.meshId, { targetError: 0.005 })
    assert.ok(simplified.info.triangleCount < source.triangleCount)
    assert.ok(simplified.info.triangleCount > 0)
    assert.equal(simplified.info.manifold, true)

    await expectKernelError('mesh-invalid-parameter', () =>
      kernel.simplify(source.meshId, {}),
    )
    await expectKernelError('mesh-invalid-parameter', () =>
      kernel.simplify(source.meshId, { targetRatio: 0 }),
    )
    await expectKernelError('mesh-invalid-parameter', () =>
      kernel.simplify(source.meshId, { targetRatio: 1.5 }),
    )
    await expectKernelError('mesh-invalid-parameter', () =>
      kernel.simplify(source.meshId, { targetRatio: 0.5, targetError: -0.1 }),
    )
  })

  test('M2 目标面数：targetTriangleCount 6 命中目标，统计回显 before/target/after', async () => {
    const source = await kernel.createMesh(cylinderMesh(64))
    const reduced = await kernel.simplify(source.meshId, { targetTriangleCount: 6 })
    assert.equal(reduced.stats.beforeTriangles, 256)
    assert.equal(reduced.stats.targetTriangles, 6)
    assert.equal(reduced.stats.afterTriangles, reduced.info.triangleCount)
    assert.ok(reduced.info.triangleCount >= 4, `实际 ${reduced.info.triangleCount}`)
    assert.ok(reduced.info.triangleCount <= 12, `实际 ${reduced.info.triangleCount}`)
    assert.equal(reduced.info.manifold, true)
    assert.ok(Number.isFinite(reduced.stats.resultError))
    assert.notEqual(reduced.meshId, source.meshId)
    // 输入保留。
    assert.equal((await kernel.measure(source.meshId)).triangleCount, 256)
  })

  test('M2 目标驱动的比例在粗网格上也命中；显式 targetError 才收紧', async () => {
    const source = await kernel.createMesh(cylinderMesh(16))
    assert.equal(source.triangleCount, 64)
    const halved = await kernel.simplify(source.meshId, { targetRatio: 0.5 })
    assert.equal(halved.info.triangleCount, 32)
    assert.equal(halved.stats.targetTriangles, 32)
    // 显式误差 0：meshoptimizer 一步都不减（说明 targetError 仍然作数）。
    const stopped = await kernel.simplify(source.meshId, { targetRatio: 0.5, targetError: 0 })
    assert.ok(
      stopped.info.triangleCount >= 60,
      `误差 0 应几乎不减，实际 ${stopped.info.triangleCount}`,
    )
  })

  test('M2 目标面数：超过输入时封顶；比例与面数互斥、面数必须正整数', async () => {
    const source = await kernel.createMesh(cylinderMesh(8))
    assert.equal(source.triangleCount, 32)
    const capped = await kernel.simplify(source.meshId, { targetTriangleCount: 9999 })
    assert.equal(capped.stats.targetTriangles, 32)

    const both = await expectKernelError('mesh-invalid-parameter', () =>
      kernel.simplify(source.meshId, { targetRatio: 0.5, targetTriangleCount: 10 }),
    )
    assert.equal(both.field, 'targetTriangleCount')
    for (const targetTriangleCount of [0, -3, 2.5, Number.NaN]) {
      const error = await expectKernelError('mesh-invalid-parameter', () =>
        kernel.simplify(source.meshId, { targetTriangleCount }),
      )
      assert.equal(error.field, 'targetTriangleCount')
    }
  })
})

describe('manifold-3d 内核：平滑（M2/P248）', () => {
  test('立方体保特征平滑：新 id、统计、顶点不动、源保留', async () => {
    const source = await kernel.createMesh(unitCube())
    const smoothed = await kernel.smooth(source.meshId, { iterations: 5 })
    assert.notEqual(smoothed.meshId, source.meshId)
    assert.equal(smoothed.stats.method, 'laplacian')
    assert.equal(smoothed.stats.iterations, 5)
    assert.equal(smoothed.stats.pinnedFeatureVertices, 8, '立方体 8 个顶点都在折痕上')
    assert.equal(smoothed.stats.movedVertices, 0)
    assert.equal(smoothed.info.triangleCount, 12)
    assert.equal(smoothed.info.manifold, true)
    close(smoothed.info.volume, 1, 1e-9)
    // 源网格保留。
    assert.equal((await kernel.readMesh(source.meshId)).positions.length / 3, 8)
    assert.equal((await kernel.readMesh(smoothed.meshId)).positions.length / 3, 8)
  })

  test('关掉保特征：Laplacian 收缩、Taubin 更接近原体积；缺省参数可用', async () => {
    const source = await kernel.createMesh(unitCube())
    const laplacian = await kernel.smooth(source.meshId, {
      iterations: 10,
      preserveFeatures: false,
    })
    const taubin = await kernel.smooth(source.meshId, {
      method: 'taubin',
      iterations: 10,
      preserveFeatures: false,
    })
    assert.ok(
      laplacian.stats.volumeAfter < laplacian.stats.volumeBefore,
      `Laplacian 应收缩：${laplacian.stats.volumeBefore} → ${laplacian.stats.volumeAfter}`,
    )
    assert.ok(
      taubin.stats.volumeAfter > laplacian.stats.volumeAfter,
      'Taubin 应更接近原体积',
    )
    assert.equal(taubin.stats.manifold, true)

    const defaults = await kernel.smooth(source.meshId)
    assert.equal(defaults.stats.method, 'laplacian')
    assert.equal(defaults.stats.iterations, 10)
    assert.equal(defaults.stats.factor, 0.5)
  })

  test('非法方法/参数与不存在 id 显式拒绝', async () => {
    const source = await kernel.createMesh(unitCube())
    const method = await expectKernelError('mesh-invalid-parameter', () =>
      kernel.smooth(source.meshId, { method: 'bilateral' as never }),
    )
    assert.equal(method.field, 'method')
    const factor = await expectKernelError('mesh-invalid-parameter', () =>
      kernel.smooth(source.meshId, { factor: 2 }),
    )
    assert.equal(factor.field, 'factor')
    await expectKernelError('mesh-not-found', () => kernel.smooth('mesh-999999', {}))
  })
})

describe('manifold-3d 内核：修复', () => {
  test('按面展开立方体修复：焊接 28、0 边界/非流形边、体积 1', async () => {
    const expanded = await kernel.createMesh(expandedCube())
    assert.equal(expanded.vertexCount, 36)
    assert.equal(expanded.manifold, false)
    const repaired = await kernel.repair(expanded.meshId)
    assert.equal(repaired.weldedVertices, 28)
    assert.equal(repaired.removedTriangles, 0)
    assert.equal(repaired.flippedTriangles, 0)
    assert.equal(repaired.boundaryEdges, 0)
    assert.equal(repaired.nonManifoldEdges, 0)
    assert.equal(repaired.manifold, true)
    assert.equal(repaired.info.vertexCount, 8)
    assert.equal(repaired.info.triangleCount, 12)
    close(repaired.info.volume, 1)
    // 源网格保留（仍是按面展开的 36 顶点）。
    assert.equal((await kernel.measure(expanded.meshId)).triangleCount, 12)
    assert.equal(expanded.vertexCount, 36)
  })

  test('开放网格修复：统计 3 条边界边，不伪造补洞', async () => {
    const open = await kernel.createMesh(openCube())
    const repaired = await kernel.repair(open.meshId)
    assert.equal(repaired.boundaryEdges, 3)
    assert.equal(repaired.manifold, false)
    assert.equal(repaired.info.triangleCount, 11)
  })
})

describe('manifold-3d 内核：OBJ / STL / PLY 往返', () => {
  test('三种格式导出→导入：三角数 / bbox / 体积一致', async () => {
    const source = await kernel.createMesh(unitCube())
    for (const format of ['obj', 'stl', 'ply'] as const) {
      const exported = await kernel.exportMesh(source.meshId, format)
      assert.ok(exported.filename.endsWith(`.${format}`))
      assert.ok(exported.bytes.length > 0)

      const imported = await kernel.importMesh(format, exported.bytes)
      assert.equal(imported.triangleCount, 12)
      assertBoundsEqual(imported.bounds, { min: [0, 0, 0], max: [1, 1, 1] })
      close(imported.volume, 1)
      close(imported.area, 6)
      assert.equal(imported.manifold, true)
      // STL 解析时按面展开（36 顶点），内核导入时焊接回 8 个；OBJ/PLY 自带拓扑。
      assert.equal(imported.vertexCount, 8)
    }
  })

  test('非流形网格同样能导出（导出是数据交换，不是布尔）', async () => {
    const open = await kernel.createMesh(openCube())
    const exported = await kernel.exportMesh(open.meshId, 'ply')
    const imported = await kernel.importMesh('ply', exported.bytes)
    assert.equal(imported.triangleCount, 11)
    assert.equal(imported.manifold, false)
  })

  test('未知格式 / 损坏文件 / 非 Uint8Array 显式拒绝', async () => {
    const cube = await kernel.createMesh(unitCube())
    await expectKernelError('mesh-unsupported-format', () =>
      kernel.exportMesh(cube.meshId, 'gltf' as never),
    )
    await expectKernelError('mesh-unsupported-format', () =>
      kernel.importMesh('3dm' as never, new Uint8Array([1, 2, 3])),
    )
    await expectKernelError('mesh-invalid-parameter', () =>
      kernel.importMesh('stl', 'not bytes' as never),
    )
    await expectKernelError('mesh-invalid-parameter', () =>
      kernel.importMesh('obj', new TextEncoder().encode('v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 9')),
    )
    await expectKernelError('mesh-operation-failed', () =>
      kernel.importMesh('stl', new Uint8Array(10)),
    )
  })
})

describe('manifold-3d 内核：生命周期', () => {
  test('dispose 幂等；dispose 后所有引用报 mesh-not-found', async () => {
    const cube = await kernel.createMesh(unitCube())
    assert.equal(await kernel.disposeMesh(cube.meshId), true)
    assert.equal(await kernel.disposeMesh(cube.meshId), false)
    await expectKernelError('mesh-not-found', () => kernel.measure(cube.meshId))
    await expectKernelError('mesh-not-found', () => kernel.exportMesh(cube.meshId, 'obj'))
    await expectKernelError('mesh-not-found', () =>
      kernel.simplify(cube.meshId, { targetRatio: 0.5 }),
    )
    await expectKernelError('mesh-not-found', () => kernel.repair(cube.meshId))
  })

  test('close 之后所有操作报 mesh-operation-failed', async () => {
    const isolated: MeshKernel = await createManifoldMeshKernel()
    const cube = await isolated.createMesh(unitCube())
    assert.equal(cube.manifold, true)
    await isolated.close()
    await expectKernelError('mesh-operation-failed', () => isolated.createMesh(unitCube()))
    await expectKernelError('mesh-operation-failed', () => isolated.measure(cube.meshId))
    await expectKernelError('mesh-operation-failed', () => isolated.disposeMesh(cube.meshId))
    // computeBounds 是纯函数，不依赖内核；确认测试辅助函数与内核状态无关。
    assert.deepEqual(computeBounds(unitCube()), { min: [0, 0, 0], max: [1, 1, 1] })
  })
})

describe('manifold-3d 内核：M1 编辑（焊接/拆分/清理/法向/补洞/边界）', () => {
  test('weld 按角度：180 焊回 8 顶点、30 保住硬边 24 顶点；输入网格保留', async () => {
    const expanded = await kernel.createMesh(expandedCube())
    const all = await kernel.weld(expanded.meshId, { angleDeg: 180 })
    assert.equal(all.info.vertexCount, 8)
    assert.equal(all.stats.weldedVertices, 28)
    assert.equal(all.stats.manifold, true)
    close(all.info.volume, 1)

    const hard = await kernel.weld(expanded.meshId, { angleDeg: 30 })
    assert.equal(hard.info.vertexCount, 24)
    assert.equal(hard.stats.weldedVertices, 12)
    assert.equal((await kernel.readMesh(expanded.meshId)).positions.length / 3, 36)
    assert.notEqual(all.meshId, hard.meshId)
  })

  test('unweld：按角度 24 顶点 / 按顶面环边 12 顶点；非法参数 400', async () => {
    const cube = await kernel.createMesh(unitCube())
    const byAngle = await kernel.unweld(cube.meshId, { mode: 'angle', angleDeg: 30 })
    assert.equal(byAngle.info.vertexCount, 24)
    assert.equal(byAngle.stats.boundaryEdges, 24)

    const byEdges = await kernel.unweld(cube.meshId, {
      mode: 'edges',
      edges: [
        [4, 5],
        [5, 6],
        [6, 7],
        [4, 7],
      ],
    })
    assert.equal(byEdges.info.vertexCount, 12)
    assert.equal(byEdges.stats.boundaryEdges, 8)
    assert.equal(byEdges.stats.unweldedVertices, 4)

    await expectKernelError('mesh-invalid-parameter', () =>
      kernel.unweld(cube.meshId, { mode: 'edges', edges: [] }),
    )
    await expectKernelError('mesh-invalid-parameter', () =>
      kernel.weld(cube.meshId, { angleDeg: 0 }),
    )
  })

  test('cleanup 删重复/退化面；normals unify/flip 翻转计数；boundary 只读', async () => {
    const dirty = expandedCube()
    const indices = [...dirty.indices, dirty.indices[0] ?? 0, dirty.indices[1] ?? 1, dirty.indices[2] ?? 2]
    const cleanupSource = await kernel.createMesh({
      positions: dirty.positions,
      normals: dirty.normals,
      indices: new Uint32Array(indices),
      faceOfTriangle: new Uint32Array(indices.length / 3),
      edges: [],
    })
    const cleaned = await kernel.cleanup(cleanupSource.meshId)
    // expandedCube 每个面独立：重复面按"顶点集合"判重时不会跨面误伤，
    // 这里只删掉完全同下标的那一个。
    assert.equal(cleaned.stats.duplicateTriangles, 1)
    assert.equal(cleaned.info.triangleCount, 12)

    const cube = await kernel.createMesh(unitCube())
    const flipped = await kernel.normals(cube.meshId, 'flip')
    assert.equal(flipped.stats.flippedTriangles, 12)
    const unified = await kernel.normals(flipped.meshId, 'unify')
    assert.equal(unified.stats.flippedTriangles, 12)
    assert.equal(unified.stats.manifold, true)

    const boundary = await kernel.boundary(cube.meshId)
    assert.equal(boundary.boundaryEdges, 0)
    assert.equal(boundary.loops.length, 0)
    await expectKernelError('mesh-invalid-parameter', () =>
      kernel.normals(cube.meshId, 'twist' as never),
    )
  })

  test('fillHoles：缺一个三角形补 1 洞（3 三角），闭合后体积 1', async () => {
    const open = await kernel.createMesh(openCube())
    const filled = await kernel.fillHoles(open.meshId)
    assert.equal(filled.stats.filledHoles, 1)
    assert.equal(filled.stats.addedTriangles, 3)
    assert.equal(filled.stats.boundaryEdges, 0)
    assert.equal(filled.stats.manifold, true)
    close(filled.info.volume, 1)
    // 源网格保留：仍是 11 个三角形、3 条边界边。
    assert.equal((await kernel.measure(open.meshId)).triangleCount, 11)
  })
})
