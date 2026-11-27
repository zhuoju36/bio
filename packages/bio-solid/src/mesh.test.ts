import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import type { TessellationOptions } from './index.ts'
import {
  TESSELLATION_PRESETS,
  isSolidKernelError,
  meshBounds,
  meshTriangleCount,
  resolveTessellationOptions,
  validateMesh,
  writeStlAscii,
} from './index.ts'

function triangleMesh(): {
  positions: Float32Array
  normals: Float32Array
  indices: Uint32Array
  faceOfTriangle: Uint32Array
  edges: { points: Float32Array }[]
} {
  return {
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    indices: new Uint32Array([0, 1, 2]),
    faceOfTriangle: new Uint32Array([0]),
    edges: [{ points: new Float32Array([0, 0, 0, 1, 0, 0]) }],
  }
}

describe('validateMesh', () => {
  test('自洽网格无问题', () => {
    assert.deepEqual(validateMesh(triangleMesh(), 1), [])
  })

  test('缺字段 / null / 非 TypedArray：报问题并继续，不抛', () => {
    const issues = validateMesh({
      positions: [0, 0, 0],
      normals: null,
      indices: 'x',
      faceOfTriangle: {},
      edges: 'nope',
    })
    const codes = new Set(issues.map((issue) => issue.code))
    assert.ok(codes.has('positions-type'))
    assert.ok(codes.has('normals-type'))
    assert.ok(codes.has('indices-type'))
    assert.ok(codes.has('face-of-triangle-type'))
    assert.ok(codes.has('edge-type'))
    assert.deepEqual(validateMesh(null), [
      { code: 'mesh-not-object', field: 'mesh', message: '网格不是对象' },
    ])
    assert.deepEqual(validateMesh(undefined), [
      { code: 'mesh-not-object', field: 'mesh', message: '网格不是对象' },
    ])
  })

  test('长度 / 索引越界 / faceId 越界 / 非有限数', () => {
    const mesh = triangleMesh()
    mesh.positions = new Float32Array([0, 0, 0, 1])
    mesh.normals = new Float32Array([0, 0, 1])
    mesh.indices = new Uint32Array([0, 1, 2, 0, 1, 2])
    mesh.faceOfTriangle = new Uint32Array([0])
    const codes = new Set(validateMesh(mesh, 0).map((issue) => issue.code))
    assert.ok(codes.has('positions-length'))
    assert.ok(codes.has('normals-length'))
    assert.ok(codes.has('indices-range'))
    assert.ok(codes.has('face-id-range'))
    assert.ok(codes.has('face-of-triangle-length'))

    const shortIndices = triangleMesh()
    shortIndices.indices = new Uint32Array([0, 1, 2, 0])
    assert.ok(validateMesh(shortIndices).some((issue) => issue.code === 'indices-length'))

    const nanMesh = triangleMesh()
    nanMesh.positions[0] = Number.NaN
    assert.ok(validateMesh(nanMesh).some((issue) => issue.code === 'non-finite'))
  })

  test('每类问题最多报 5 条（坏网格不刷屏）', () => {
    const mesh = triangleMesh()
    mesh.indices = new Uint32Array(Array.from({ length: 60 }, () => 99))
    mesh.faceOfTriangle = new Uint32Array(20)
    const rangeIssues = validateMesh(mesh).filter((issue) => issue.code === 'indices-range')
    assert.equal(rangeIssues.length, 5)
  })

  test('meshBounds / meshTriangleCount', () => {
    const mesh = triangleMesh()
    assert.equal(meshTriangleCount(mesh), 1)
    assert.deepEqual(meshBounds(mesh), { min: [0, 0, 0], max: [1, 1, 0] })
    assert.equal(meshBounds({ positions: new Float32Array() }), null)
  })
})

describe('writeStlAscii', () => {
  test('一个三角形 → 一条 facet，首尾标记正确', () => {
    const stl = writeStlAscii(triangleMesh(), 'bio-test')
    const lines = stl.trim().split('\n')
    assert.equal(lines[0], 'solid bio-test')
    assert.equal(lines.at(-1), 'endsolid bio-test')
    assert.equal(lines.filter((line) => line.startsWith('  facet normal')).length, 1)
    assert.equal(lines.filter((line) => line.startsWith('      vertex')).length, 3)
    assert.match(stl, /facet normal 0\.000000000 0\.000000000 1\.000000000/)
  })

  test('结构不自洽时抛 solid-invalid-mesh（导出失败必须显式）', () => {
    const bad = triangleMesh()
    bad.indices = new Uint32Array([0, 1, 9])
    assert.throws(
      () => writeStlAscii(bad),
      (error: unknown) => isSolidKernelError(error) && error.code === 'solid-invalid-mesh',
    )
  })
})

describe('resolveTessellationOptions', () => {
  test('缺省 medium；LOD 覆盖；显式参数优先', () => {
    const medium = resolveTessellationOptions(undefined)
    assert.deepEqual(medium, { ok: true, value: TESSELLATION_PRESETS.medium })
    const coarse = resolveTessellationOptions({ lod: 'coarse' })
    assert.deepEqual(coarse, { ok: true, value: TESSELLATION_PRESETS.coarse })
    const override = resolveTessellationOptions({ lod: 'fine', chord: 0.02 })
    assert.deepEqual(override, {
      ok: true,
      value: { chord: 0.02, angle: TESSELLATION_PRESETS.fine.angle },
    })
  })

  test('非法 lod / chord / angle 返回结构化错误（不抛）', () => {
    for (const [options, field] of [
      [{ lod: 'ultra' }, 'lod'],
      [{ chord: 0 }, 'chord'],
      [{ chord: Number.NaN }, 'chord'],
      [{ angle: 0 }, 'angle'],
      [{ angle: Math.PI }, 'angle'],
      [{ angle: Number.POSITIVE_INFINITY }, 'angle'],
    ] as const) {
      // 这里故意传运行时的非法枚举（类型层不允许），验证解析器不抛异常。
      const result = resolveTessellationOptions(options as unknown as TessellationOptions)
      assert.equal(result.ok, false)
      if (!result.ok) {
        assert.equal(result.error.code, 'solid-invalid-parameter')
        assert.equal(result.error.field, field)
      }
    }
  })
})
