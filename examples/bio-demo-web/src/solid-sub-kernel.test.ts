/**
 * `unavailableSubKernel` 的契约测试：非 wasm 后端装配的 shape/surface/curve/brep
 * 服务必须是"每个方法明确 503"，而不是悄悄变成 undefined / 404。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { isSolidKernelError } from '@building-in-one/bio-solid'
import type { GeoShapeKernel } from '@building-in-one/bio-solid'

import { unavailableSubKernel } from './solid-sub-kernel.ts'

test('unavailableSubKernel：方法存在、调用回 solid-kernel-unavailable、不是 thenable', async () => {
  const kernel = unavailableSubKernel<GeoShapeKernel>('geom', 'shape')
  const create = kernel.createGeoShape
  assert.equal(typeof create, 'function')
  await assert.rejects(create({ kind: 'vertex', point: [0, 0, 0] }), (error: unknown) => {
    assert.ok(isSolidKernelError(error))
    assert.equal(error.code, 'solid-kernel-unavailable')
    // 文案要能定位：后端名 + 能力名 + 换后端的做法。
    assert.match(error.message, /geom/)
    assert.match(error.message, /shape/)
    return true
  })
  await assert.rejects(kernel.disposeGeoShape('missing'), (error: unknown) => {
    assert.ok(isSolidKernelError(error))
    assert.equal(error.code, 'solid-kernel-unavailable')
    return true
  })
  // 不能把替身当成 Promise（否则 `await 替身` 会挂起/误执行）。
  assert.equal((kernel as unknown as { then?: unknown }).then, undefined)
})
