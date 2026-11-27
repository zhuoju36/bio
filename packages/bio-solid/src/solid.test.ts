import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import {
  SOLID_ERROR_CODES,
  base64LengthWithin,
  boundsOfPoints,
  boxVolume,
  decodeBase64,
  encodeBase64,
  errorFromUnknown,
  httpStatusOf,
  isSolidKernelError,
  isVec3,
  mergeBounds,
  normalizeVec3,
  rayTriangleIntersection,
  raycastMesh,
  solidError,
  triangleNormal,
  volumeOfBounds,
} from './index.ts'

describe('几何纯函数', () => {
  test('isVec3 拒绝 NaN / 短数组 / 非数组', () => {
    assert.equal(isVec3([1, 2, 3]), true)
    assert.equal(isVec3([1, 2, Number.NaN]), false)
    assert.equal(isVec3([1, 2]), false)
    assert.equal(isVec3(null), false)
    assert.equal(isVec3({ x: 1, y: 2, z: 3 }), false)
  })

  test('mergeBounds 逐轴取并集', () => {
    const merged = mergeBounds({ min: [0, 0, 0], max: [1, 1, 1] }, { min: [-1, 2, 0.5], max: [0.5, 3, 0.75] })
    assert.deepEqual(merged, { min: [-1, 0, 0], max: [1, 3, 1] })
    assert.equal(volumeOfBounds(merged), 2 * 3 * 1)
  })

  test('boundsOfPoints：空 / 非 3 倍数 / 非有限数返回 null', () => {
    assert.deepEqual(boundsOfPoints([0, 0, 0, 1, 2, 3]), { min: [0, 0, 0], max: [1, 2, 3] })
    assert.equal(boundsOfPoints([]), null)
    assert.equal(boundsOfPoints([0, 0]), null)
    assert.equal(boundsOfPoints([0, 0, Number.POSITIVE_INFINITY]), null)
    // stride=4（xyzw）也要能算
    assert.deepEqual(boundsOfPoints([0, 0, 0, 1, 2, 3, 4, 1], 4), { min: [0, 0, 0], max: [2, 3, 4] })
  })

  test('boxVolume 对退化尺寸返回 0 而不是负数', () => {
    assert.equal(boxVolume([10, 10, 10]), 1000)
    assert.equal(boxVolume([10, -1, 10]), 0)
    assert.equal(boxVolume([Number.NaN, 1, 1]), 0)
    assert.equal(boxVolume([]), 0)
  })

  test('triangleNormal：退化三角形返回 null', () => {
    assert.deepEqual(triangleNormal([0, 0, 0], [1, 0, 0], [0, 1, 0]), [0, 0, 1])
    assert.equal(triangleNormal([0, 0, 0], [1, 0, 0], [2, 0, 0]), null)
    assert.equal(triangleNormal([0, 0, 0], [0, 0, 0], [0, 0, 0]), null)
  })

  test('normalizeVec3：零向量返回 null，不产生 NaN', () => {
    assert.deepEqual(normalizeVec3([0, 3, 4]), [0, 0.6, 0.8])
    assert.equal(normalizeVec3([0, 0, 0]), null)
    assert.equal(normalizeVec3([Number.NaN, 0, 0]), null)
  })

  test('rayTriangleIntersection：命中距离 / 交点 / 法线', () => {
    const hit = rayTriangleIntersection(
      { origin: [0.25, 0.25, -1], direction: [0, 0, 2] },
      [0, 0, 0],
      [1, 0, 0],
      [0, 1, 0],
    )
    assert.ok(hit)
    // direction 长度 2，内部归一化后距离是米（1），不是参数 0.5。
    assert.equal(hit.distance, 1)
    assert.deepEqual(hit.point, [0.25, 0.25, 0])
    assert.deepEqual(hit.normal, [0, 0, 1])
    assert.ok(Math.abs(hit.u - 0.25) < 1e-12 && Math.abs(hit.v - 0.25) < 1e-12)
  })

  test('rayTriangleIntersection：未命中 / 平行 / 背后 / 退化都返回 null', () => {
    const triangle: [readonly [number, number, number], readonly [number, number, number], readonly [number, number, number]] = [
      [0, 0, 0],
      [1, 0, 0],
      [0, 1, 0],
    ]
    assert.equal(
      rayTriangleIntersection({ origin: [2, 2, 1], direction: [0, 0, -1] }, ...triangle),
      null,
    )
    assert.equal(
      rayTriangleIntersection({ origin: [0.2, 0.2, 1], direction: [1, 0, 0] }, ...triangle),
      null,
    )
    // 交点在射线背后（z=1 处向 -z，三角形在 z=0 之后）
    assert.equal(
      rayTriangleIntersection({ origin: [0.2, 0.2, 1], direction: [0, 0, 1] }, ...triangle),
      null,
    )
    assert.equal(
      rayTriangleIntersection({ origin: [0.2, 0.2, 1], direction: [0, 0, -1] }, [0, 0, 0], [1, 0, 0], [2, 0, 0]),
      null,
    )
    assert.equal(
      rayTriangleIntersection({ origin: [0.2, 0.2, 1], direction: [0, 0, 0] }, ...triangle),
      null,
    )
  })

  test('raycastMesh 取最近三角形并携带 faceId', () => {
    const mesh = {
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, -2, 1, 0, -2, 0, 1, -2]),
      indices: new Uint32Array([0, 1, 2, 3, 4, 5]),
      faceOfTriangle: new Uint32Array([7, 9]),
    }
    const nearest = raycastMesh(mesh, { origin: [0.25, 0.25, 1], direction: [0, 0, -1] })
    assert.ok(nearest)
    assert.equal(nearest.triangle, 0)
    assert.equal(nearest.faceId, 7)
    assert.equal(nearest.hit.distance, 1)
    const miss = raycastMesh(mesh, { origin: [9, 9, 1], direction: [0, 0, -1] })
    assert.equal(miss, null)
  })
})

describe('错误值', () => {
  test('solidError 只在 field 存在时带 field 键', () => {
    assert.deepEqual(solidError('solid-too-large', '太大'), { code: 'solid-too-large', message: '太大' })
    assert.deepEqual(solidError('solid-body-not-found', '没有', 'bodyId'), {
      code: 'solid-body-not-found',
      message: '没有',
      field: 'bodyId',
    })
  })

  test('isSolidKernelError 拒绝未知 code / 空 message / 非字符串 field', () => {
    assert.equal(isSolidKernelError(solidError('solid-timeout', '超时')), true)
    assert.equal(isSolidKernelError({ code: 'not-a-code', message: 'x' }), false)
    assert.equal(isSolidKernelError({ code: 'solid-timeout', message: '' }), false)
    assert.equal(isSolidKernelError({ code: 'solid-timeout', message: 'x', field: 3 }), false)
    assert.equal(isSolidKernelError(new Error('x')), false)
    assert.equal(isSolidKernelError(null), false)
  })

  test('errorFromUnknown 对 Error / 字符串 / 数字 / 畸形对象都不抛', () => {
    assert.equal(errorFromUnknown(new Error('炸了')).message, '炸了')
    assert.equal(errorFromUnknown('裸字符串').message, '裸字符串')
    assert.equal(errorFromUnknown(16971000).message, '16971000')
    const throwing = {
      toString() {
        throw new Error('toString 也炸')
      },
    }
    assert.equal(errorFromUnknown(throwing).message, '<无法显示的错误>')
    const existing = solidError('solid-invalid-parameter', '坏参数', 'size')
    assert.equal(errorFromUnknown(existing, 'solid-operation-failed', '兜底').code, existing.code)
    // 已有 field 的错误不被覆盖；没有 field 的才补。
    assert.equal(errorFromUnknown(existing, 'solid-operation-failed', '兜底', 'bodyId').field, 'size')
    const appended = errorFromUnknown(
      solidError('solid-timeout', '超时'),
      'solid-operation-failed',
      '兜底',
      'bodyId',
    )
    assert.equal(appended.field, 'bodyId')
  })

  test('httpStatusOf 覆盖每个错误码（400/404/413/422/503）', () => {
    const seen = new Set<number>()
    for (const code of SOLID_ERROR_CODES) {
      const status = httpStatusOf(code)
      seen.add(status)
      assert.ok([400, 404, 413, 422, 503].includes(status), `${code} → ${status}`)
    }
    assert.deepEqual([...seen].sort(), [400, 404, 413, 422, 503])
    assert.equal(httpStatusOf('solid-body-not-found'), 404)
    assert.equal(httpStatusOf('solid-too-large'), 413)
    assert.equal(httpStatusOf('solid-kernel-crashed'), 503)
    assert.equal(httpStatusOf('solid-operation-failed'), 422)
  })
})

describe('base64 边界', () => {
  test('空数据与 0..255 往返', () => {
    assert.equal(encodeBase64(new Uint8Array()), '')
    const bytes = Uint8Array.from({ length: 256 }, (_, index) => index)
    assert.deepEqual(decodeBase64(encodeBase64(bytes)), bytes)
  })

  test('大数组分块编码（> 32 KiB）', () => {
    const bytes = new Uint8Array(100_000)
    for (let index = 0; index < bytes.length; index += 1) bytes[index] = index % 251
    assert.deepEqual(decodeBase64(encodeBase64(bytes)), bytes)
  })

  test('接受无 padding 的输入', () => {
    assert.deepEqual(decodeBase64('aGk'), new TextEncoder().encode('hi'))
  })

  test('非法 base64 一律抛结构化 400（不静默忽略字符）', () => {
    for (const bad of ['!!!!', 'aG k', 'aGk-', '', ' aGk=']) {
      assert.throws(
        () => decodeBase64(bad),
        (error: unknown) => isSolidKernelError(error) && error.code === 'solid-invalid-parameter',
        `应拒绝：${JSON.stringify(bad)}`,
      )
    }
  })

  test('base64LengthWithin 按 4/3 膨胀判定', () => {
    assert.equal(base64LengthWithin(100, 100), true)
    assert.equal(base64LengthWithin(1024, 1024), true)
    assert.equal(base64LengthWithin(10_000, 100), false)
  })
})
