/**
 * B-rep 编辑操作解析器的纯单测（不加载 wasm）。
 *
 * 真机数字在 `examples/bio-demo-web/src/solid-brep-kernel.integration.test.ts`
 * 与 `solid-surface-edit-kernel.integration.test.ts`；这里只锁契约边界：
 * 畸形输入不抛异常、错误码/字段稳定、可选 `faceIds` / `tolerance` 只在
 * 给出时出现。
 */

import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import { httpStatusOf } from './errors.ts'
import {
  GEO_BREP_KINDS,
  parseGeoBrepOp,
  parseGeoBrepSew,
  parseGeoBrepTrim,
} from './geo-brep.ts'

describe('parseGeoBrepOp', () => {
  test('六种操作都解析成白名单字段', () => {
    assert.deepEqual(
      parseGeoBrepOp({ kind: 'fillet', bodyId: 'body-1', radius: 0.1, extra: true }),
      { ok: true, spec: { kind: 'fillet', bodyId: 'body-1', radius: 0.1 } },
    )
    assert.deepEqual(parseGeoBrepOp({ kind: 'chamfer', bodyId: 'body-1', distance: 0.1 }), {
      ok: true,
      spec: { kind: 'chamfer', bodyId: 'body-1', distance: 0.1 },
    })
    assert.deepEqual(parseGeoBrepOp({ kind: 'shell', bodyId: 'body-1', thickness: 0.05 }), {
      ok: true,
      spec: { kind: 'shell', bodyId: 'body-1', thickness: 0.05 },
    })
    assert.deepEqual(
      parseGeoBrepOp({ kind: 'shell', bodyId: 'body-1', thickness: 0.05, faceIds: [0, 2] }),
      {
        ok: true,
        spec: { kind: 'shell', bodyId: 'body-1', thickness: 0.05, faceIds: [0, 2] },
      },
    )
    assert.deepEqual(parseGeoBrepOp({ kind: 'offset', bodyId: 'body-1', distance: 0.1 }), {
      ok: true,
      spec: { kind: 'offset', bodyId: 'body-1', distance: 0.1 },
    })
    assert.deepEqual(parseGeoBrepOp({ kind: 'thicken', bodyId: 'shape-1', thickness: 0.1 }), {
      ok: true,
      spec: { kind: 'thicken', bodyId: 'shape-1', thickness: 0.1 },
    })
    assert.deepEqual(
      parseGeoBrepOp({ kind: 'section', bodyId: 'body-1', otherBodyId: 'body-2' }),
      { ok: true, spec: { kind: 'section', bodyId: 'body-1', otherBodyId: 'body-2' } },
    )
    assert.deepEqual([...GEO_BREP_KINDS], [
      'fillet',
      'chamfer',
      'shell',
      'offset',
      'thicken',
      'section',
    ])
  })

  test('畸形输入一律 solid-invalid-parameter + 精确 field，绝不抛异常', () => {
    const malformed: readonly { readonly value: unknown; readonly field: string }[] = [
      { value: null, field: 'spec' },
      { value: [], field: 'spec' },
      { value: 'fillet', field: 'spec' },
      { value: 42, field: 'spec' },
      { value: { kind: 'fuse', bodyId: 'body-1' }, field: 'spec.kind' },
      { value: { kind: 'fillet', radius: 0.1 }, field: 'bodyId' },
      { value: { kind: 'fillet', bodyId: 1, radius: 0.1 }, field: 'bodyId' },
      { value: { kind: 'fillet', bodyId: 'body-1', radius: '0.1' }, field: 'radius' },
      { value: { kind: 'fillet', bodyId: 'body-1', radius: 0 }, field: 'radius' },
      { value: { kind: 'chamfer', bodyId: 'body-1', distance: Number.NaN }, field: 'distance' },
      { value: { kind: 'shell', bodyId: 'body-1', thickness: -1 }, field: 'thickness' },
      {
        value: { kind: 'shell', bodyId: 'body-1', thickness: 0.05, faceIds: '0' },
        field: 'faceIds',
      },
      {
        value: { kind: 'shell', bodyId: 'body-1', thickness: 0.05, faceIds: [0.5] },
        field: 'faceIds[0]',
      },
      {
        value: { kind: 'shell', bodyId: 'body-1', thickness: 0.05, faceIds: [1, 1] },
        field: 'faceIds[1]',
      },
      { value: { kind: 'offset', bodyId: 'body-1', distance: Infinity }, field: 'distance' },
      { value: { kind: 'thicken', bodyId: 'body-1', thickness: 0 }, field: 'thickness' },
      { value: { kind: 'section', bodyId: 'body-1' }, field: 'otherBodyId' },
      { value: { kind: 'section', bodyId: 'body-1', otherBodyId: 'body-1' }, field: 'otherBodyId' },
    ]
    for (const { value, field } of malformed) {
      const parsed = parseGeoBrepOp(value)
      assert.equal(parsed.ok, false)
      if (!parsed.ok) {
        assert.equal(parsed.error.code, 'solid-invalid-parameter')
        assert.equal(parsed.error.field, field)
        assert.equal(httpStatusOf(parsed.error.code), 400)
      }
    }
  })
})

describe('parseGeoBrepSew（曲面缝合，M3 收尾）', () => {
  test('白名单字段；tolerance 只在给出时出现', () => {
    assert.deepEqual(
      parseGeoBrepSew({ surfaceIds: ['surface-1', 'surface-2'], extra: true }),
      { ok: true, spec: { surfaceIds: ['surface-1', 'surface-2'] } },
    )
    const withoutTolerance = parseGeoBrepSew({ surfaceIds: ['surface-1', 'surface-2'] })
    assert.equal(withoutTolerance.ok, true)
    if (withoutTolerance.ok) {
      // exactOptionalPropertyTypes：缺省时 spec 里不能有 tolerance 键。
      assert.equal(Object.hasOwn(withoutTolerance.spec, 'tolerance'), false)
    }
    assert.deepEqual(parseGeoBrepSew({ surfaceIds: ['surface-1', 'surface-2'], tolerance: 1e-4 }), {
      ok: true,
      spec: { surfaceIds: ['surface-1', 'surface-2'], tolerance: 1e-4 },
    })
    // 3 个及以上同样合法（缝合本来就是多张面）。
    assert.deepEqual(
      parseGeoBrepSew({ surfaceIds: ['surface-1', 'surface-2', 'surface-3'] }),
      { ok: true, spec: { surfaceIds: ['surface-1', 'surface-2', 'surface-3'] } },
    )
  })

  test('畸形输入一律 solid-invalid-parameter + 精确 field，绝不抛异常', () => {
    const malformed: readonly { readonly value: unknown; readonly field: string }[] = [
      { value: null, field: 'spec' },
      { value: [], field: 'spec' },
      { value: 'surface-1', field: 'spec' },
      { value: {}, field: 'surfaceIds' },
      { value: { surfaceIds: 'surface-1' }, field: 'surfaceIds' },
      { value: { surfaceIds: [] }, field: 'surfaceIds' },
      { value: { surfaceIds: ['surface-1'] }, field: 'surfaceIds' },
      { value: { surfaceIds: ['surface-1', 2] }, field: 'surfaceIds[1]' },
      { value: { surfaceIds: ['surface-1', ''] }, field: 'surfaceIds[1]' },
      { value: { surfaceIds: ['surface-1', '  '] }, field: 'surfaceIds[1]' },
      {
        value: { surfaceIds: ['surface-1', 'surface-1'] },
        field: 'surfaceIds[1]',
      },
      {
        value: { surfaceIds: ['surface-1', 'surface-2'], tolerance: 0 },
        field: 'tolerance',
      },
      {
        value: { surfaceIds: ['surface-1', 'surface-2'], tolerance: -1e-6 },
        field: 'tolerance',
      },
      {
        value: { surfaceIds: ['surface-1', 'surface-2'], tolerance: Number.NaN },
        field: 'tolerance',
      },
      {
        value: { surfaceIds: ['surface-1', 'surface-2'], tolerance: Infinity },
        field: 'tolerance',
      },
      {
        value: { surfaceIds: ['surface-1', 'surface-2'], tolerance: '0.01' },
        field: 'tolerance',
      },
    ]
    for (const { value, field } of malformed) {
      const parsed = parseGeoBrepSew(value)
      assert.equal(parsed.ok, false, `应拒绝 ${JSON.stringify(value)}`)
      if (!parsed.ok) {
        assert.equal(parsed.error.code, 'solid-invalid-parameter')
        assert.equal(parsed.error.field, field)
        assert.equal(httpStatusOf(parsed.error.code), 400)
      }
    }
  })
})

describe('parseGeoBrepTrim（按平面修剪，M3 收尾）', () => {
  test('白名单字段；origin / normal / keepSide 原样保留', () => {
    assert.deepEqual(
      parseGeoBrepTrim({
        surfaceId: 'surface-1',
        plane: { origin: [2, 0, 0], normal: [1, 0, 0], keepSide: 'positive' },
        extra: true,
      }),
      {
        ok: true,
        spec: {
          surfaceId: 'surface-1',
          plane: { origin: [2, 0, 0], normal: [1, 0, 0], keepSide: 'positive' },
        },
      },
    )
    assert.deepEqual(
      parseGeoBrepTrim({
        surfaceId: 'surface-2',
        plane: { origin: [0, 0, 0], normal: [0, 0, -2], keepSide: 'negative' },
      }),
      {
        ok: true,
        spec: {
          surfaceId: 'surface-2',
          plane: { origin: [0, 0, 0], normal: [0, 0, -2], keepSide: 'negative' },
        },
      },
    )
  })

  test('畸形输入一律 solid-invalid-parameter + 精确 field，绝不抛异常', () => {
    const plane = { origin: [2, 0, 0], normal: [1, 0, 0], keepSide: 'positive' }
    const malformed: readonly { readonly value: unknown; readonly field: string }[] = [
      { value: null, field: 'spec' },
      { value: [], field: 'spec' },
      { value: {}, field: 'surfaceId' },
      { value: { surfaceId: '', plane }, field: 'surfaceId' },
      { value: { surfaceId: 'surface-1' }, field: 'plane' },
      { value: { surfaceId: 'surface-1', plane: null }, field: 'plane' },
      { value: { surfaceId: 'surface-1', plane: [] }, field: 'plane' },
      { value: { surfaceId: 'surface-1', plane: { normal: [1, 0, 0], keepSide: 'positive' } }, field: 'plane.origin' },
      { value: { surfaceId: 'surface-1', plane: { origin: [2, 0], normal: [1, 0, 0], keepSide: 'positive' } }, field: 'plane.origin' },
      { value: { surfaceId: 'surface-1', plane: { origin: [2, Number.NaN, 0], normal: [1, 0, 0], keepSide: 'positive' } }, field: 'plane.origin[1]' },
      { value: { surfaceId: 'surface-1', plane: { origin: [2, 0, 0], keepSide: 'positive' } }, field: 'plane.normal' },
      // 零法向：裁切方向未定义，是参数错误而不是"几何做不出"。
      { value: { surfaceId: 'surface-1', plane: { origin: [2, 0, 0], normal: [0, 0, 0], keepSide: 'positive' } }, field: 'plane.normal' },
      { value: { surfaceId: 'surface-1', plane: { origin: [2, 0, 0], normal: [1, 0, 0], keepSide: 'POSITIVE' } }, field: 'plane.keepSide' },
      { value: { surfaceId: 'surface-1', plane: { origin: [2, 0, 0], normal: [1, 0, 0], keepSide: 'both' } }, field: 'plane.keepSide' },
      { value: { surfaceId: 'surface-1', plane: { origin: [2, 0, 0], normal: [1, 0, 0] } }, field: 'plane.keepSide' },
    ]
    for (const { value, field } of malformed) {
      const parsed = parseGeoBrepTrim(value)
      assert.equal(parsed.ok, false, `应拒绝 ${JSON.stringify(value)}`)
      if (!parsed.ok) {
        assert.equal(parsed.error.code, 'solid-invalid-parameter')
        assert.equal(parsed.error.field, field)
        assert.equal(httpStatusOf(parsed.error.code), 400)
      }
    }
  })
})
