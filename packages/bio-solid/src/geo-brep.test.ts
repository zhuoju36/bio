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
  parseGeoBrepChain,
  parseGeoBrepOp,
  parseGeoBrepSew,
  parseGeoBrepTrim,
  parseGeoBrepTrimCurves,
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

describe('parseGeoBrepTrimCurves（按闭合曲线修剪）', () => {
  const square = [
    [0, 0, 0],
    [1, 0, 0],
    [1, 1, 0],
  ]

  test('白名单字段：surfaceId / cutters / keep；首尾重复点被去掉', () => {
    assert.deepEqual(
      parseGeoBrepTrimCurves({
        surfaceId: 'surface-1',
        cutters: [{ points: [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 0, 0]], objectId: 'cv-1' }],
        keep: 'inside',
        extra: true,
      }),
      {
        ok: true,
        spec: { surfaceId: 'surface-1', cutters: [{ points: square }], keep: 'inside' },
      },
    )
    assert.deepEqual(
      parseGeoBrepTrimCurves({
        surfaceId: 'surface-2',
        cutters: [{ points: square }, { points: [[2, 0, 0], [3, 0, 0], [3, 1, 0]] }],
        keep: 'outside',
      }),
      {
        ok: true,
        spec: {
          surfaceId: 'surface-2',
          cutters: [
            { points: square },
            { points: [[2, 0, 0], [3, 0, 0], [3, 1, 0]] },
          ],
          keep: 'outside',
        },
      },
    )
  })

  test('畸形输入一律 solid-invalid-parameter + 精确 field', () => {
    const cutters = [{ points: square }]
    const malformed: readonly { readonly value: unknown; readonly field: string }[] = [
      { value: null, field: 'spec' },
      { value: {}, field: 'surfaceId' },
      { value: { surfaceId: '' }, field: 'surfaceId' },
      { value: { surfaceId: 'surface-1' }, field: 'cutters' },
      { value: { surfaceId: 'surface-1', cutters: [] }, field: 'cutters' },
      { value: { surfaceId: 'surface-1', cutters: ['x'], keep: 'inside' }, field: 'cutters[0]' },
      {
        value: { surfaceId: 'surface-1', cutters: [{ points: [[0, 0, 0], [1, 0, 0]] }], keep: 'inside' },
        field: 'cutters[0].points',
      },
      {
        value: { surfaceId: 'surface-1', cutters: [{ points: [[0, 0, 0], [1, 0, 0], [1, Number.NaN, 0]] }], keep: 'inside' },
        field: 'cutters[0].points[2][1]',
      },
      { value: { surfaceId: 'surface-1', cutters }, field: 'keep' },
      { value: { surfaceId: 'surface-1', cutters, keep: 'positive' }, field: 'keep' },
      { value: { surfaceId: 'surface-1', cutters, keep: 'INSIDE' }, field: 'keep' },
    ]
    for (const { value, field } of malformed) {
      const parsed = parseGeoBrepTrimCurves(value)
      assert.equal(parsed.ok, false, `应拒绝 ${JSON.stringify(value)}`)
      if (!parsed.ok) {
        assert.equal(parsed.error.code, 'solid-invalid-parameter')
        assert.equal(parsed.error.field, field)
        assert.equal(httpStatusOf(parsed.error.code), 400)
      }
    }
  })
})

describe('parseGeoBrepChain（曲面重建链）', () => {
  const spec = {
    kind: 'planar',
    points: [
      [0, 0, 0],
      [4, 0, 0],
      [4, 4, 0],
      [0, 4, 0],
    ],
  }

  test('joined：两条基础面 + sew；trimmed：在来源链后追加 trim', () => {
    const joined = {
      steps: [
        { type: 'surface', spec },
        { type: 'surface', spec },
        { type: 'sew', sourceCount: 2 },
      ],
    }
    assert.deepEqual(parseGeoBrepChain(joined), {
      ok: true,
      spec: {
        steps: [
          { type: 'surface', spec },
          { type: 'surface', spec },
          { type: 'sew', sourceCount: 2 },
        ],
      },
    })

    const trimmed = {
      steps: [
        { type: 'surface', spec },
        {
          type: 'trim',
          keep: 'inside',
          cutters: [{ points: squareRing() }],
        },
      ],
    }
    assert.deepEqual(parseGeoBrepChain(trimmed), {
      ok: true,
      spec: {
        steps: [
          { type: 'surface', spec },
          { type: 'trim', keep: 'inside', cutters: [{ points: squareRing() }] },
        ],
      },
    })
  })

  test('畸形/重放不可能成立的链在参数层被拒，不 spawn wasm', () => {
    const malformed: readonly { readonly value: unknown; readonly field: string }[] = [
      { value: null, field: 'spec' },
      { value: {}, field: 'steps' },
      { value: { steps: [] }, field: 'steps' },
      { value: { steps: [null] }, field: 'steps[0]' },
      { value: { steps: [{ type: 'bogus' }] }, field: 'steps[0].type' },
      // trim 之前没有曲面。
      { value: { steps: [{ type: 'trim', keep: 'inside', cutters: [{ points: squareRing() }] }] }, field: 'steps[0].type' },
      // sew 的 sourceCount 不足/超过链上已有曲面。
      { value: { steps: [{ type: 'surface', spec }, { type: 'sew', sourceCount: 2 }] }, field: 'steps[1].sourceCount' },
      { value: { steps: [{ type: 'surface', spec }, { type: 'surface', spec }, { type: 'sew', sourceCount: 1 }] }, field: 'steps[2].sourceCount' },
      // 两个基础面但没有任何合并：链尾不是 trim/sew。
      { value: { steps: [{ type: 'surface', spec }, { type: 'surface', spec }] }, field: 'steps' },
      // 基础面 spec 非法，错误字段带 steps[i] 前缀。
      { value: { steps: [{ type: 'surface', spec: { kind: 'planar', points: [[0, 0, 0], [1, 0, 0]] } }] }, field: 'steps[0].spec.points' },
    ]
    for (const { value, field } of malformed) {
      const parsed = parseGeoBrepChain(value)
      assert.equal(parsed.ok, false, `应拒绝 ${JSON.stringify(value)}`)
      if (!parsed.ok) {
        assert.equal(parsed.error.code, 'solid-invalid-parameter')
        assert.equal(parsed.error.field, field)
        assert.equal(httpStatusOf(parsed.error.code), 400)
      }
    }
  })

  test('S4：offset / shell / flip 是弹 1 压 1 的链尾步骤', () => {
    assert.deepEqual(
      parseGeoBrepChain({ steps: [{ type: 'surface', spec }, { type: 'offset', distance: -0.5 }] }),
      {
        ok: true,
        spec: { steps: [{ type: 'surface', spec }, { type: 'offset', distance: -0.5 }] },
      },
    )
    assert.deepEqual(
      parseGeoBrepChain({ steps: [{ type: 'surface', spec }, { type: 'shell', thickness: 0.1 }] }),
      {
        ok: true,
        spec: { steps: [{ type: 'surface', spec }, { type: 'shell', thickness: 0.1 }] },
      },
    )
    assert.deepEqual(
      parseGeoBrepChain({ steps: [{ type: 'surface', spec }, { type: 'flip' }] }),
      { ok: true, spec: { steps: [{ type: 'surface', spec }, { type: 'flip' }] } },
    )
    // flip 之后还可以继续 offset/shell（一次链可以翻转后再偏移）。
    assert.deepEqual(
      parseGeoBrepChain({
        steps: [{ type: 'surface', spec }, { type: 'flip' }, { type: 'offset', distance: 0.2 }],
      }),
      {
        ok: true,
        spec: {
          steps: [{ type: 'surface', spec }, { type: 'flip' }, { type: 'offset', distance: 0.2 }],
        },
      },
    )
  })

  test('S4：offset 距离非零、shell 厚度为正、且必须有来源曲面', () => {
    const malformed: readonly { readonly value: unknown; readonly field: string }[] = [
      { value: { steps: [{ type: 'surface', spec }, { type: 'offset', distance: 0 }] }, field: 'steps[1].distance' },
      { value: { steps: [{ type: 'surface', spec }, { type: 'offset', distance: Number.NaN }] }, field: 'steps[1].distance' },
      { value: { steps: [{ type: 'surface', spec }, { type: 'shell', thickness: 0 }] }, field: 'steps[1].thickness' },
      { value: { steps: [{ type: 'surface', spec }, { type: 'shell', thickness: -1 }] }, field: 'steps[1].thickness' },
      { value: { steps: [{ type: 'offset', distance: 0.5 }] }, field: 'steps[0].type' },
      { value: { steps: [{ type: 'shell', thickness: 0.1 }] }, field: 'steps[0].type' },
      { value: { steps: [{ type: 'flip' }] }, field: 'steps[0].type' },
    ]
    for (const { value, field } of malformed) {
      const parsed = parseGeoBrepChain(value)
      assert.equal(parsed.ok, false, `应拒绝 ${JSON.stringify(value)}`)
      if (!parsed.ok) {
        assert.equal(parsed.error.code, 'solid-invalid-parameter')
        assert.equal(parsed.error.field, field)
      }
    }
  })

  test('P266：brep 底步骤必须在链首，且 codec/base64/大小受限', () => {
    const dataBase64 = Buffer.from('fake-brep-bytes').toString('base64')
    const brepStep = { type: 'brep', codec: 'occt-brep@1', dataBase64 }
    assert.deepEqual(
      parseGeoBrepChain({ steps: [brepStep, { type: 'offset', distance: 0.5 }] }),
      { ok: true, spec: { steps: [brepStep, { type: 'offset', distance: 0.5 }] } },
    )
    assert.deepEqual(
      parseGeoBrepChain({ steps: [brepStep, { type: 'shell', thickness: 0.1 }] }),
      {
        ok: true,
        spec: { steps: [brepStep, { type: 'shell', thickness: 0.1 }] },
      },
    )
    const malformed: readonly { readonly value: unknown; readonly field: string }[] = [
      // brep 不是链首（前面已经压了一个曲面）。
      {
        value: { steps: [{ type: 'surface', spec }, brepStep, { type: 'sew', sourceCount: 2 }] },
        field: 'steps[1].type',
      },
      // 没有 codec / 未知 codec / 空 data / 坏 base64 都是参数错误。
      { value: { steps: [{ type: 'brep', dataBase64 }] }, field: 'steps[0].codec' },
      {
        value: { steps: [{ type: 'brep', codec: 'nope@9', dataBase64 }] },
        field: 'steps[0].codec',
      },
      { value: { steps: [{ type: 'brep', codec: 'occt-brep@1' }] }, field: 'steps[0].dataBase64' },
      {
        value: { steps: [{ type: 'brep', codec: 'occt-brep@1', dataBase64: '' }] },
        field: 'steps[0].dataBase64',
      },
      {
        value: {
          steps: [{ type: 'brep', codec: 'occt-brep@1', dataBase64: 'not base64!!' }, { type: 'offset', distance: 0.5 }],
        },
        field: 'steps[0].dataBase64',
      },
      // 只有 brep 底、没有产生新结果的步骤：链尾不合规。
      { value: { steps: [brepStep] }, field: 'steps' },
    ]
    for (const { value, field } of malformed) {
      const parsed = parseGeoBrepChain(value)
      assert.equal(parsed.ok, false, `应拒绝 ${JSON.stringify(value)}`)
      if (!parsed.ok) {
        assert.equal(parsed.error.code, 'solid-invalid-parameter')
        assert.equal(parsed.error.field, field)
      }
    }
  })
})

/** 一个合法的闭合修剪边界（不与上面共享可变数组）。 */
function squareRing() {
  return [
    [0, 0, 0],
    [1, 0, 0],
    [1, 1, 0],
  ]
}
