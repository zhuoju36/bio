import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import {
  buildMeshData,
  computeArea,
  computeBounds,
  computeVolume,
  encodeText,
  errorFromUnknown,
  httpStatusOf,
  isMeshKernelError,
  meshError,
  parseObj,
  parsePly,
  parseStl,
  writeObj,
  writePly,
  writeStlAscii,
} from './index.ts'
import type { MeshData } from './index.ts'
import {
  encodeBinaryPly,
  encodeBinaryStl,
  expectMeshError,
  weldedCube,
} from './test-support.ts'

function close(actual: number, expected: number, tolerance = 1e-6): void {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `期望 ${expected}，实际 ${actual}（容差 ${tolerance}）`,
  )
}

function boundsClose(a: MeshData, b: MeshData): void {
  const boundsA = computeBounds(a)
  const boundsB = computeBounds(b)
  assert.ok(boundsA !== null && boundsB !== null)
  for (let axis = 0; axis < 3; axis += 1) {
    close(boundsA.min[axis] ?? 0, boundsB.min[axis] ?? 0)
    close(boundsA.max[axis] ?? 0, boundsB.max[axis] ?? 0)
  }
}

describe('OBJ', () => {
  test('写→读往返：三角数 / bbox / 体积一致', () => {
    const cube = weldedCube()
    const parsed = parseObj(writeObj(cube))
    assert.equal(parsed.indices.length / 3, 12)
    assert.equal(parsed.positions.length / 3, 8)
    boundsClose(parsed, cube)
    close(computeVolume(parsed), 1)
    assert.equal(parsed.faceOfTriangle.length, 12)
    assert.deepEqual(parsed.edges, [])
  })

  test('多边形扇形三角化与负索引', () => {
    const text = [
      'v 0 0 0',
      'v 1 0 0',
      'v 1 1 0',
      'v 0 1 0',
      'f -4 -3 -2 -1',
    ].join('\n')
    const parsed = parseObj(text)
    assert.equal(parsed.indices.length / 3, 2)
    close(computeArea(parsed), 1)
  })

  test('忽略 vt/vn/材质/分组行', () => {
    const text = [
      'mtllib cube.mtl',
      'o cube',
      'v 0 0 0',
      'v 1 0 0',
      'v 0 1 0',
      'vt 0 0',
      'vn 0 0 1',
      'usemtl red',
      's off',
      'f 1/1/1 2/1/1 3/1/1',
    ].join('\n')
    const parsed = parseObj(text)
    assert.equal(parsed.indices.length / 3, 1)
  })

  test('坏索引 / 少于 3 点 / 非有限坐标 → mesh-invalid-parameter', () => {
    const badIndex = parseObj.bind(null, 'v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 9')
    const error = expectMeshError('mesh-invalid-parameter', badIndex)
    assert.ok(error.message.includes('越界'))
    expectMeshError('mesh-invalid-parameter', () => parseObj('v 0 0 0\nv 1 0 0\nf 1 2'))
    expectMeshError('mesh-invalid-parameter', () => parseObj('v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 0'))
    expectMeshError('mesh-invalid-parameter', () => parseObj('v 0 0 0\nv NaN 0 0\nv 0 1 0\nf 1 2 3'))
  })

  test('空 OBJ 得到空网格（不是异常）', () => {
    const parsed = parseObj('# 只有注释\n')
    assert.equal(parsed.indices.length, 0)
    assert.equal(computeBounds(parsed), null)
  })

  test('ADR-0069 OBJ 多边形保真往返：保留四边与 8-gon（不强制降为纯三角写出）', () => {
    const polyObj = [
      'v 0 0 0',
      'v 1 0 0',
      'v 1 1 0',
      'v 0 1 0',
      'v 2 0 0',
      'v 2 1 0',
      'v 3 0.5 0',
      'v 2.5 1.5 0',
      'f 1 2 3 4',
      'f 2 5 6 3',
      'f 1 2 5 7 8 6 3 4',
    ].join('\n')
    const parsed = parseObj(polyObj)
    assert.ok(parsed.poly !== undefined)
    assert.deepEqual([...parsed.poly.faceOffsets], [0, 4, 8, 16])
    assert.equal(parsed.faceOfTriangle.length, parsed.indices.length / 3)
    const written = writeObj(parsed)
    assert.match(written, /^f 1 2 3 4$/m)
    assert.match(written, /^f 1 2 5 7 8 6 3 4$/m)
    const roundtrip = parseObj(written)
    assert.deepEqual([...roundtrip.poly!.faceOffsets], [0, 4, 8, 16])
    assert.deepEqual([...roundtrip.poly!.faceVertices], [...parsed.poly.faceVertices])
  })
})

describe('STL', () => {
  test('ASCII 写→读往返：三角数 / bbox / 体积一致', () => {
    const cube = weldedCube()
    const ascii = writeStlAscii(cube, 'unit-cube')
    assert.ok(ascii.startsWith('solid unit-cube'))
    const parsed = parseStl(encodeText(ascii))
    // STL 无拓扑：顶点按面展开，12 个三角形 → 36 个顶点。
    assert.equal(parsed.indices.length / 3, 12)
    assert.equal(parsed.positions.length / 3, 36)
    boundsClose(parsed, cube)
    close(computeVolume(parsed), 1)
  })

  test('二进制读（含以 "solid" 开头的头）', () => {
    const cube = weldedCube()
    const bytes = encodeBinaryStl(cube)
    bytes.set(new Uint8Array([115, 111, 108, 105, 100, 32]), 0) // "solid "
    const parsed = parseStl(bytes)
    assert.equal(parsed.indices.length / 3, 12)
    boundsClose(parsed, cube)
    close(computeVolume(parsed), 1)
  })

  test('损坏文件 → mesh-operation-failed', () => {
    expectMeshError('mesh-operation-failed', () => parseStl(new Uint8Array()))
    expectMeshError('mesh-operation-failed', () => parseStl(new Uint8Array(10)))
    expectMeshError('mesh-operation-failed', () =>
      parseStl(encodeText('solid broken\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nendsolid broken')),
    )
    const truncated = encodeBinaryStl(weldedCube()).subarray(0, 100)
    expectMeshError('mesh-operation-failed', () => parseStl(truncated))
  })

  test('ASCII STL 空实体得到空网格', () => {
    const parsed = parseStl(encodeText('solid empty\nendsolid empty\n'))
    assert.equal(parsed.indices.length, 0)
  })
})

describe('PLY', () => {
  test('ASCII 写→读往返：三角数 / bbox / 体积一致', () => {
    const cube = weldedCube()
    const text = writePly(cube)
    assert.ok(text.startsWith('ply\nformat ascii 1.0'))
    const parsed = parsePly(encodeText(text))
    assert.equal(parsed.indices.length / 3, 12)
    assert.equal(parsed.positions.length / 3, 8)
    boundsClose(parsed, cube)
    close(computeVolume(parsed), 1)
  })

  test('二进制小端读：三角数 / 体积一致', () => {
    const cube = weldedCube()
    const parsed = parsePly(encodeBinaryPly(cube))
    assert.equal(parsed.indices.length / 3, 12)
    assert.equal(parsed.positions.length / 3, 8)
    boundsClose(parsed, cube)
    close(computeVolume(parsed), 1)
  })

  test('损坏 / 未知格式 → mesh-operation-failed', () => {
    expectMeshError('mesh-operation-failed', () => parsePly(encodeText('not a ply file')))
    expectMeshError('mesh-operation-failed', () =>
      parsePly(encodeText('ply\nformat ascii 1.0\nelement vertex 3\nproperty float x\nend_header\n0 0 0\n')),
    )
    expectMeshError('mesh-operation-failed', () =>
      parsePly(encodeText('ply\nformat binary_little_endian 1.0\nend_header\n')),
    )
  })

  test('P322 0 属性自定义 element：数据区直接跳过，不按 count 空转', () => {
    // 10,000,000 行的无属性 element 不消费任何数据。旧实现会 for 到一千万次；
    // 现在必须直接跳过并正常读出后面的 vertex/face。
    const text = [
      'ply',
      'format ascii 1.0',
      'element custom 10000000',
      'element vertex 3',
      'property float x',
      'property float y',
      'property float z',
      'element face 1',
      'property list uchar int vertex_indices',
      'end_header',
      '0 0 0',
      '1 0 0',
      '0 1 0',
      '3 0 1 2',
      '',
    ].join('\n')
    const parsed = parsePly(encodeText(text))
    assert.equal(parsed.positions.length / 3, 3)
    assert.equal(parsed.indices.length / 3, 1)
  })

  test('P322 element count 上限：十亿级行数在头解析时就拒绝', () => {
    expectMeshError('mesh-operation-failed', () =>
      parsePly(
        encodeText(
          [
            'ply',
            'format ascii 1.0',
            'element custom 1000000000',
            'element vertex 3',
            'property float x',
            'property float y',
            'property float z',
            'end_header',
            '0 0 0',
            '1 0 0',
            '0 1 0',
            '',
          ].join('\n'),
        ),
      ),
    )
    expectMeshError('mesh-operation-failed', () =>
      parsePly(
        encodeText(
          ['ply', 'format ascii 1.0', 'element vertex 5000001', 'property float x', 'end_header', ''].join('\n'),
        ),
      ),
    )
    expectMeshError('mesh-operation-failed', () =>
      parsePly(
        encodeText(
          ['ply', 'format ascii 1.0', 'element face 5000001', 'property list uchar int vertex_indices', 'end_header', ''].join('\n'),
        ),
      ),
    )
  })

  test('ADR-0069 PLY 多边形保真往返：保留四边与 5-gon 面表', () => {
    const polyPly = [
      'ply',
      'format ascii 1.0',
      'element vertex 5',
      'property float x',
      'property float y',
      'property float z',
      'element face 2',
      'property list uchar int vertex_indices',
      'end_header',
      '0 0 0',
      '1 0 0',
      '1 1 0',
      '0 1 0',
      '0.5 1.5 0',
      '4 0 1 2 3',
      '5 0 1 2 4 3',
      '',
    ].join('\n')
    const parsed = parsePly(encodeText(polyPly))
    assert.ok(parsed.poly !== undefined)
    assert.deepEqual([...parsed.poly.faceOffsets], [0, 4, 9])
    const written = writePly(parsed)
    assert.match(written, /^4 0 1 2 3$/m)
    assert.match(written, /^5 0 1 2 4 3$/m)
    const roundtrip = parsePly(encodeText(written))
    assert.deepEqual([...roundtrip.poly!.faceOffsets], [0, 4, 9])
  })
})

describe('写出前的结构校验', () => {
  test('坏索引 / 非有限坐标在写之前显式失败', () => {
    const cube = weldedCube()
    cube.indices[0] = 99
    expectMeshError('mesh-invalid-parameter', () => writeObj(cube))
    expectMeshError('mesh-invalid-parameter', () => writeStlAscii(cube))
    expectMeshError('mesh-invalid-parameter', () => writePly(cube))

    expectMeshError('mesh-invalid-parameter', () =>
      buildMeshData([0, 0, 0, 1, 0, 0], [0, 1, 2]),
    )
    expectMeshError('mesh-invalid-parameter', () => buildMeshData([0, 0, 0, 1, 0, 0], [0, 1]))
  })
})

describe('错误值是契约的一部分', () => {
  test('构造 / 识别 / HTTP 映射', () => {
    const error = meshError('mesh-not-found', 'mesh-9 不存在', 'meshId')
    assert.equal(isMeshKernelError(error), true)
    assert.equal(error.field, 'meshId')
    assert.equal(httpStatusOf('mesh-invalid-parameter'), 400)
    assert.equal(httpStatusOf('mesh-unsupported-format'), 400)
    assert.equal(httpStatusOf('mesh-not-found'), 404)
    assert.equal(httpStatusOf('mesh-not-manifold'), 422)
    assert.equal(httpStatusOf('mesh-operation-failed'), 422)
    assert.equal(isMeshKernelError({ code: 'mesh-not-found' }), false)
    assert.equal(isMeshKernelError({ code: 'other', message: 'x' }), false)
  })

  test('未知异常归一化：保留契约错误，包装 Error', () => {
    const original = meshError('mesh-not-manifold', '边 3 个面', 'mesh')
    assert.equal(errorFromUnknown(original).code, 'mesh-not-manifold')
    const wrapped = errorFromUnknown(new Error('wasm trap'))
    assert.equal(wrapped.code, 'mesh-operation-failed')
    assert.equal(wrapped.message, 'wasm trap')
    const fallback = errorFromUnknown({ toString: () => '' })
    assert.ok(fallback.message.length > 0)
  })
})
