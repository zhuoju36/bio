import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import { parseGeoSurfaceSpec } from './geo-surface.ts'
import type { GeoSurfaceSpec } from './types.ts'

type Invalid = {
  readonly ok: false
  readonly error: { code: string; message: string; field?: string }
}

function parseOk(value: unknown): GeoSurfaceSpec {
  const parsed = parseGeoSurfaceSpec(value)
  assert.equal(parsed.ok, true, `应通过：${JSON.stringify(value)}`)
  if (!parsed.ok) throw new Error('unreachable')
  return parsed.spec
}

function parseError(value: unknown): Invalid {
  const parsed = parseGeoSurfaceSpec(value)
  assert.equal(parsed.ok, false, `应被拒绝：${JSON.stringify(value)}`)
  if (parsed.ok) throw new Error('unreachable')
  return parsed as Invalid
}

function expectField(value: unknown, field: string): void {
  const parsed = parseError(value)
  assert.equal(parsed.error.code, 'solid-invalid-parameter')
  assert.equal(parsed.error.field, field, `field 不符：${parsed.error.message}`)
}

const RECT: readonly (readonly [number, number, number])[] = [
  [0, 0, 0],
  [4, 0, 0],
  [4, 2, 0],
  [0, 2, 0],
]

const REVOLVE_PROFILE: readonly (readonly [number, number, number])[] = [
  [1, 0, 0],
  [3, 0, 0],
  [3, 0, 2],
  [1, 0, 2],
]

describe('几何曲面规格校验（纯函数）', () => {
  test('合法 planar / extrude / revolve / loft / sweep / patch 返回规范化 spec', () => {
    const planar = parseOk({ kind: 'planar', points: RECT })
    assert.deepEqual(planar, { kind: 'planar', points: RECT })

    const extrude = parseOk({ kind: 'extrude', profile: RECT, vector: [0, 0, 2] })
    assert.deepEqual(extrude, { kind: 'extrude', profile: RECT, vector: [0, 0, 2] })

    const revolve = parseOk({
      kind: 'revolve',
      profile: REVOLVE_PROFILE,
      axisOrigin: [0, 0, 0],
      axisDirection: [0, 0, 1],
      angle: 2 * Math.PI,
    })
    assert.deepEqual(revolve, {
      kind: 'revolve',
      profile: REVOLVE_PROFILE,
      axisOrigin: [0, 0, 0],
      axisDirection: [0, 0, 1],
      angle: 2 * Math.PI,
    })

    const loft = parseOk({ kind: 'loft', sections: [RECT, RECT] })
    assert.equal(loft.kind, 'loft')
    if (loft.kind === 'loft') assert.equal(loft.sections.length, 2)

    const sweep = parseOk({
      kind: 'sweep',
      profile: RECT,
      path: [
        [0, 0, 0],
        [0, 0, 5],
      ],
    })
    assert.equal(sweep.kind, 'sweep')
    if (sweep.kind === 'sweep') assert.equal(sweep.path.length, 2)

    const patch = parseOk({
      kind: 'patch',
      boundaries: [
        [
          [0, 0, 0],
          [4, 0, 0],
        ],
        [
          [4, 0, 0],
          [4, 2, 0],
        ],
        [
          [4, 2, 0],
          [0, 2, 0],
        ],
        [
          [0, 2, 0],
          [0, 0, 0],
        ],
      ],
    })
    assert.equal(patch.kind, 'patch')
    if (patch.kind === 'patch') assert.equal(patch.boundaries.length, 4)
  })

  test('多余字段被丢弃，只保留契约字段', () => {
    const spec = parseOk({ kind: 'planar', points: RECT, extra: 'x' })
    assert.deepEqual(Object.keys(spec).sort(), ['kind', 'points'])
  })

  test('planar：点数不足 / NaN / 共线 / 不共面 / 重复点都带精确 field', () => {
    expectField({ kind: 'planar', points: [[0, 0, 0], [1, 0, 0]] }, 'spec.points')
    expectField(
      {
        kind: 'planar',
        points: [
          [0, 0, 0],
          [Number.NaN, 0, 0],
          [1, 1, 0],
        ],
      },
      'spec.points[1][0]',
    )
    expectField(
      {
        kind: 'planar',
        points: [
          [0, 0, 0],
          [1, 0, 0],
          [2, 0, 0],
        ],
      },
      'spec.points',
    )
    expectField(
      {
        kind: 'planar',
        points: [
          [0, 0, 0],
          [1, 0, 0],
          [1, 1, 0],
          [0, 1, 0.5],
        ],
      },
      'spec.points[3]',
    )
    expectField(
      {
        kind: 'planar',
        points: [
          [0, 0, 0],
          [1, 0, 0],
          [1, 1, 0],
          [1, 0, 0],
        ],
      },
      'spec.points[3]',
    )
    // 闭合多边形重复首点：报在最后一个点上，提示"内核会自动补闭合段"。
    expectField({ kind: 'planar', points: [...RECT, [0, 0, 0]] }, 'spec.points[4]')
  })

  test('extrude：零向量 / 非有限分量 / 退化轮廓', () => {
    expectField({ kind: 'extrude', profile: RECT, vector: [0, 0, 0] }, 'spec.vector')
    expectField(
      { kind: 'extrude', profile: RECT, vector: [0, 0, Number.POSITIVE_INFINITY] },
      'spec.vector[2]',
    )
    expectField(
      {
        kind: 'extrude',
        profile: [
          [0, 0, 0],
          [1, 0, 0],
          [2, 0, 0],
        ],
        vector: [0, 0, 1],
      },
      'spec.profile',
    )
  })

  test('revolve：零轴 / NaN 轴原点 / 角度越界都拒绝', () => {
    expectField(
      {
        kind: 'revolve',
        profile: REVOLVE_PROFILE,
        axisOrigin: [0, 0, 0],
        axisDirection: [0, 0, 0],
        angle: Math.PI,
      },
      'spec.axisDirection',
    )
    expectField(
      {
        kind: 'revolve',
        profile: REVOLVE_PROFILE,
        axisOrigin: [0, Number.NaN, 0],
        axisDirection: [0, 0, 1],
        angle: Math.PI,
      },
      'spec.axisOrigin[1]',
    )
    for (const angle of [0, -1, 2 * Math.PI + 1e-6, Number.NaN]) {
      expectField(
        {
          kind: 'revolve',
          profile: REVOLVE_PROFILE,
          axisOrigin: [0, 0, 0],
          axisDirection: [0, 0, 1],
          angle,
        },
        'spec.angle',
      )
    }
  })

  test('loft：截面少于 2 个 / 点数不一致 / 单截面点非法', () => {
    expectField({ kind: 'loft', sections: [RECT] }, 'spec.sections')
    expectField({ kind: 'loft', sections: [RECT, RECT.slice(0, 3)] }, 'spec.sections[1]')
    expectField(
      {
        kind: 'loft',
        sections: [RECT, [...RECT.slice(0, 3), [0, 2, Number.NaN]]],
      },
      'spec.sections[1][3][2]',
    )
  })

  test('sweep：路径不足 2 点 / 相邻点重合 / 零面积轮廓', () => {
    expectField({ kind: 'sweep', profile: RECT, path: [[0, 0, 0]] }, 'spec.path')
    expectField(
      {
        kind: 'sweep',
        profile: RECT,
        path: [
          [0, 0, 0],
          [0, 0, 0],
        ],
      },
      'spec.path[1]',
    )
    expectField(
      {
        kind: 'sweep',
        profile: [
          [0, 0, 0],
          [1, 0, 0],
          [2, 0, 0],
        ],
        path: [
          [0, 0, 0],
          [0, 0, 1],
        ],
      },
      'spec.profile',
    )
  })

  test('patch：边界不在 2–4 条 / 单条边界点不足 / 边界自身闭合', () => {
    expectField(
      {
        kind: 'patch',
        boundaries: [
          [
            [0, 0, 0],
            [4, 0, 0],
          ],
        ],
      },
      'spec.boundaries',
    )
    expectField(
      {
        kind: 'patch',
        boundaries: [
          [[0, 0, 0]],
          [
            [4, 0, 0],
            [4, 2, 0],
          ],
          [
            [4, 2, 0],
            [0, 2, 0],
          ],
          [
            [0, 2, 0],
            [0, 0, 0],
          ],
        ],
      },
      'spec.boundaries[0]',
    )
    expectField(
      {
        kind: 'patch',
        boundaries: [
          [
            [0, 0, 0],
            [4, 0, 0],
          ],
          [
            [4, 0, 0],
            [4, 2, 0],
          ],
          [
            [4, 2, 0],
            [0, 2, 0],
            [4, 2, 0],
          ],
          [
            [0, 2, 0],
            [0, 0, 0],
          ],
        ],
      },
      'spec.boundaries[2]',
    )
    expectField(
      {
        kind: 'patch',
        boundaries: [
          [
            [0, 0, 0],
            [4, 0, 0],
          ],
          [
            [4, 0, 0],
            [4, 2, 0],
          ],
          [
            [4, 2, 0],
            [0, 2, 0],
          ],
          [
            [0, 2, 0],
            [0, 0, 0],
          ],
          [
            [1, 1, 0],
            [2, 1, 0],
          ],
        ],
      },
      'spec.boundaries',
    )
  })

  test('patch：2 / 3 条边界也合法（EdgeSrf 的 2–4 边语义）', () => {
    const two = parseOk({
      kind: 'patch',
      boundaries: [
        [
          [0, 0, 0],
          [4, 0, 0],
        ],
        [
          [0, 0, 2],
          [4, 0, 2],
        ],
      ],
    })
    assert.equal(two.kind, 'patch')
    if (two.kind === 'patch') assert.equal(two.boundaries.length, 2)
    const three = parseOk({
      kind: 'patch',
      boundaries: [
        [
          [0, 0, 0],
          [4, 0, 0],
        ],
        [
          [4, 0, 0],
          [2, 4, 0],
        ],
        [
          [2, 4, 0],
          [0, 0, 0],
        ],
      ],
    })
    assert.equal(three.kind, 'patch')
    if (three.kind === 'patch') assert.equal(three.boundaries.length, 3)
  })

  test('spec 不是对象 / kind 未知 → solid-invalid-parameter', () => {
    expectField(null, 'spec')
    expectField([], 'spec')
    expectField({ kind: 'surface', points: RECT }, 'spec.kind')
  })
})
