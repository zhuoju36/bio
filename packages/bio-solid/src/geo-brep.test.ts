/**
 * B-rep 编辑操作解析器的纯单测（不加载 wasm）。
 *
 * 真机数字在 `examples/bio-demo-web/src/solid-brep-kernel.integration.test.ts`；
 * 这里只锁契约边界：畸形输入不抛异常、错误码/字段稳定、可选 `faceIds`
 * 只在给出时出现。
 */

import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import { httpStatusOf } from './errors.ts'
import { GEO_BREP_KINDS, parseGeoBrepOp } from './geo-brep.ts'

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
