import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import {
  SDF_KEY_VERSION,
  canonicalJson,
  formatCanonicalNumber,
  normalizeSdfNode,
  sdfKey,
} from './index.ts'
import type { SdfBounds, SdfNode } from './index.ts'
import { UNIT_BOUNDS } from './test-support.ts'

const BOUNDS: SdfBounds = UNIT_BOUNDS
const RESOLUTION = 64
const PADDING = 0.02
const KERNEL = 'libfive@test'

function keyOf(node: SdfNode, overrides: Partial<{ bounds: SdfBounds; resolution: number; padding: number; kernel: string }> = {}): string {
  return sdfKey(
    node,
    overrides.bounds ?? BOUNDS,
    overrides.resolution ?? RESOLUTION,
    overrides.padding ?? PADDING,
    overrides.kernel ?? KERNEL,
  )
}

describe('canonical：规范化与缓存键', () => {
  test('相同输入得到稳定 key（纯函数，不依赖调用次数）', () => {
    const node: SdfNode = { op: 'sphere', r: 1 }
    assert.equal(keyOf(node), keyOf(node))
    assert.equal(keyOf(node), keyOf({ op: 'sphere', r: 1 }))
    assert.match(keyOf(node), /^[0-9a-f]{64}$/)
  })

  test('字段顺序不同、语义相同 → 同 key', () => {
    const a: SdfNode = { op: 'sphere', r: 1 }
    const b: SdfNode = { r: 1, op: 'sphere' }
    assert.equal(keyOf(a), keyOf(b))

    const child: SdfNode = { op: 'sphere', r: 1 }
    const translatedA: SdfNode = { op: 'translate', child, by: [1, 2, 3] }
    const translatedB: SdfNode = { by: [1, 2, 3], op: 'translate', child }
    assert.equal(keyOf(translatedA), keyOf(translatedB))
  })

  test('改参数 key 变（半径 / 分辨率 / padding / bounds / kernel）', () => {
    const node: SdfNode = { op: 'sphere', r: 1 }
    const base = keyOf(node)
    assert.notEqual(keyOf({ op: 'sphere', r: 1.1 }), base)
    assert.notEqual(keyOf(node, { resolution: 128 }), base)
    assert.notEqual(keyOf(node, { padding: 0.03 }), base)
    assert.notEqual(
      keyOf(node, { bounds: { min: [-2, -2, -2], max: [2, 2, 2] } }),
      base,
    )
    assert.notEqual(keyOf(node, { kernel: 'libfive@other' }), base)
  })

  test('scale.by 数字与三分量数组是同一语义 → 同 key', () => {
    const uniform: SdfNode = { op: 'scale', by: 2, child: { op: 'sphere', r: 1 } }
    const broadcast: SdfNode = {
      op: 'scale',
      by: [2, 2, 2],
      child: { op: 'sphere', r: 1 },
    }
    assert.equal(keyOf(uniform), keyOf(broadcast))
    assert.notEqual(
      keyOf({ op: 'scale', by: [2, 1, 1], child: { op: 'sphere', r: 1 } }),
      keyOf(uniform),
    )
  })

  test('plane 的 normal 归一化、offset 默认 0 → 同 key', () => {
    const a: SdfNode = { op: 'plane', normal: [0, 1, 0] }
    const b: SdfNode = { op: 'plane', normal: [0, 5, 0], offset: 0 }
    assert.equal(keyOf(a), keyOf(b))
    assert.notEqual(keyOf({ op: 'plane', normal: [0, 1, 0], offset: 1 }), keyOf(a))
  })

  test('数字按 9 位有效数字归一（1 与 1.0000000001 同 key）', () => {
    const a: SdfNode = { op: 'sphere', r: 1 }
    const b: SdfNode = { op: 'sphere', r: 1.0000000001 }
    assert.equal(keyOf(a), keyOf(b))
    assert.equal(formatCanonicalNumber(-0), '0')
    assert.equal(formatCanonicalNumber(1), '1')
    assert.equal(formatCanonicalNumber(0.123456789123), '0.123456789')
  })

  test('canonicalJson：递归键排序、数字 9 位有效、丢弃 undefined', () => {
    const text = canonicalJson({
      b: 1,
      a: { d: 2, c: [3, 0.123456789123] },
      drop: undefined,
    })
    assert.equal(text, '{"a":{"c":[3,0.123456789],"d":2},"b":1}')
  })

  test('canonicalJson 对畸形值不抛：NaN / Infinity / null / 函数都有稳定表示', () => {
    const text = canonicalJson({
      nan: Number.NaN,
      inf: Number.POSITIVE_INFINITY,
      nil: null,
      fn: () => 1,
    })
    assert.match(text, /"nan":"NaN"/)
    assert.match(text, /"inf":"Infinity"/)
    assert.match(text, /"nil":null/)
    assert.match(text, /"fn":/)
  })

  test('normalizeSdfNode 默认值/广播/单位化符合契约', () => {
    assert.deepEqual(normalizeSdfNode({ op: 'plane', normal: [0, 2, 0] }), {
      op: 'plane',
      normal: [0, 1, 0],
      offset: 0,
    })
    assert.deepEqual(normalizeSdfNode({ op: 'scale', by: 2, child: { op: 'sphere', r: 1 } }), {
      op: 'scale',
      by: [2, 2, 2],
      child: { op: 'sphere', r: 1 },
    })
    assert.equal(SDF_KEY_VERSION, 'bio-sdf/1')
  })
})
