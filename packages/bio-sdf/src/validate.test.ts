import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import { SDF_LIMITS, validateSdfMeshRequest, validateSdfNode } from './index.ts'
import type { SdfNode } from './index.ts'
import { BOX, SPHERE, UNIT_BOUNDS, deepChain, wideUnion } from './test-support.ts'

/** 涵盖全部 op 的合法树。 */
const FULL_TREE: SdfNode = {
  op: 'union',
  children: [
    { op: 'sphere', r: 1 },
    { op: 'box', size: [1, 1, 1] },
    { op: 'cylinder', r: 1, h: 2 },
    { op: 'cone', r1: 1, r2: 0, h: 2 },
    { op: 'torus', R: 1, r: 0.2 },
    { op: 'plane', normal: [0, 0, 1], offset: 1 },
    {
      op: 'smoothUnion',
      k: 0.1,
      children: [
        { op: 'sphere', r: 1 },
        { op: 'box', size: [2, 2, 2] },
      ],
    },
    {
      op: 'subtract',
      children: [
        { op: 'box', size: [2, 2, 2] },
        { op: 'sphere', r: 0.5 },
      ],
    },
    {
      op: 'intersect',
      children: [
        { op: 'plane', normal: [0, 1, 0] },
        { op: 'box', size: [2, 2, 2] },
      ],
    },
    {
      op: 'translate',
      by: [1, 2, 3],
      child: {
        op: 'rotate',
        euler: [0.1, 0.2, 0.3],
        child: {
          op: 'scale',
          by: 2,
          child: {
            op: 'offset',
            amount: 0.1,
            child: { op: 'sphere', r: 1 },
          },
        },
      },
    },
  ],
}

describe('validate：SDF 树', () => {
  test('覆盖全部 op 的合法树没有问题', () => {
    assert.deepEqual(validateSdfNode(FULL_TREE), [])
    assert.deepEqual(validateSdfNode(SPHERE), [])
    assert.deepEqual(validateSdfNode(BOX), [])
  })

  test('畸形根节点不抛异常：null / 数字 / 字符串 / 数组', () => {
    for (const value of [null, undefined, 42, 'sphere', [], true]) {
      const issues = validateSdfNode(value)
      assert.ok(issues.length > 0, `期望 ${String(value)} 有问题`)
    }
  })

  test('未知 op 与缺失 op 都报路径 node.op', () => {
    assert.equal(validateSdfNode({ op: 'blob' })[0]?.path, 'node.op')
    assert.equal(validateSdfNode({ r: 1 })[0]?.path, 'node.op')
  })

  test('球半径必须有限且 > 0', () => {
    for (const r of [undefined, Number.NaN, Number.POSITIVE_INFINITY, 0, -1]) {
      const issues = validateSdfNode({ op: 'sphere', r })
      assert.ok(issues.length > 0, `r=${String(r)} 应被拒绝`)
      assert.equal(issues[0]?.path, 'node.r')
    }
  })

  test('box.size 必须是三分量且各分量 > 0', () => {
    for (const size of [undefined, [2, 2], [2, 0, 2], [2, -1, 2], [2, Number.NaN, 2]]) {
      assert.ok(
        validateSdfNode({ op: 'box', size }).length > 0,
        `size=${JSON.stringify(size)} 应被拒绝`,
      )
    }
  })

  test('cylinder / cone / torus 的尺寸约束', () => {
    assert.ok(validateSdfNode({ op: 'cylinder', r: 1, h: 0 }).length > 0)
    assert.ok(validateSdfNode({ op: 'cone', r1: 0, r2: 0, h: 2 }).length > 0)
    assert.ok(validateSdfNode({ op: 'torus', R: 0, r: 0.2 }).length > 0)
    assert.deepEqual(validateSdfNode({ op: 'cone', r1: 0, r2: 0.5, h: 2 }), [])
  })

  test('plane.normal 不能是零向量，offset 必须是有限数', () => {
    assert.ok(validateSdfNode({ op: 'plane', normal: [0, 0, 0] }).length > 0)
    assert.ok(
      validateSdfNode({ op: 'plane', normal: [0, 1, 0], offset: Number.NaN }).length > 0,
    )
    assert.deepEqual(validateSdfNode({ op: 'plane', normal: [0, 1, 0] }), [])
  })

  test('组合节点的 children 数量与 smoothUnion.k', () => {
    assert.ok(validateSdfNode({ op: 'union', children: [] }).length > 0)
    assert.ok(
      validateSdfNode({
        op: 'subtract',
        children: [SPHERE, SPHERE, SPHERE],
      }).length > 0,
    )
    assert.ok(validateSdfNode({ op: 'smoothUnion', k: 0, children: [SPHERE] }).length > 0)
    assert.ok(validateSdfNode({ op: 'smoothUnion', k: 0.1, children: [] }).length > 0)
  })

  test('深度上限：32 层通过，33 层报错', () => {
    assert.deepEqual(validateSdfNode(deepChain(SDF_LIMITS.maxDepth)), [])
    const issues = validateSdfNode(deepChain(SDF_LIMITS.maxDepth + 1))
    assert.ok(issues.length > 0)
    assert.ok(issues[0]?.message.includes('深度'), issues[0]?.message)
  })

  test('节点数上限：512 通过，513 报错（wide union 的根也算一个节点）', () => {
    assert.deepEqual(validateSdfNode(wideUnion(SDF_LIMITS.maxNodes - 1)), [])
    const issues = validateSdfNode(wideUnion(SDF_LIMITS.maxNodes))
    assert.ok(issues.length > 0)
    assert.ok(issues[0]?.message.includes(String(SDF_LIMITS.maxNodes)), issues[0]?.message)
  })

  test('循环引用被拒绝且不抛 (不递归爆栈)', () => {
    const cycle: Record<string, unknown> = { op: 'translate', by: [0, 0, 0] }
    cycle.child = cycle
    const issues = validateSdfNode(cycle)
    assert.equal(issues.length, 1)
    assert.ok(issues[0]?.message.includes('循环引用'), issues[0]?.message)
  })
})

describe('validate：mesh 请求', () => {
  test('合法请求没有问题', () => {
    assert.deepEqual(
      validateSdfMeshRequest({
        node: FULL_TREE,
        bounds: UNIT_BOUNDS,
        resolution: 64,
        padding: 0.02,
      }),
      [],
    )
  })

  test('请求本身不是对象时返回 request 问题', () => {
    assert.equal(validateSdfMeshRequest(null)[0]?.path, 'request')
    assert.equal(validateSdfMeshRequest(42)[0]?.path, 'request')
  })

  test('bounds 分量必须有限、max 必须大于 min', () => {
    const nan = validateSdfMeshRequest({
      node: SPHERE,
      bounds: { min: [0, Number.NaN, 0], max: [1, 1, 1] },
      resolution: 64,
    })
    assert.equal(nan[0]?.path, 'bounds.min[1]')

    const inverted = validateSdfMeshRequest({
      node: SPHERE,
      bounds: { min: [1, 1, 1], max: [0, 1, 1] },
      resolution: 64,
    })
    assert.equal(inverted[0]?.path, 'bounds.max[0]')

    const missing = validateSdfMeshRequest({ node: SPHERE, resolution: 64 })
    assert.equal(missing[0]?.path, 'bounds')
  })

  test('resolution 必须是 64..256 的整数', () => {
    for (const resolution of [63, 257, 64.5, Number.NaN, '64']) {
      const issues = validateSdfMeshRequest({
        node: SPHERE,
        bounds: UNIT_BOUNDS,
        resolution,
      })
      assert.ok(issues.length > 0, `resolution=${String(resolution)} 应被拒绝`)
      assert.equal(issues[0]?.path, 'resolution')
    }
    for (const resolution of [64, 128, 256]) {
      assert.deepEqual(
        validateSdfMeshRequest({ node: SPHERE, bounds: UNIT_BOUNDS, resolution }),
        [],
      )
    }
  })

  test('padding 必须是 ≥ 0 的有限数', () => {
    for (const padding of [-1, Number.NaN, Number.POSITIVE_INFINITY, '0']) {
      const issues = validateSdfMeshRequest({
        node: SPHERE,
        bounds: UNIT_BOUNDS,
        resolution: 64,
        padding,
      })
      assert.equal(issues[0]?.path, 'padding')
    }
    assert.deepEqual(
      validateSdfMeshRequest({
        node: SPHERE,
        bounds: UNIT_BOUNDS,
        resolution: 64,
        padding: 0,
      }),
      [],
    )
  })
})
