/**
 * 链接坐标对齐纯逻辑单测（不 import three / DOM）。
 *
 * 钉住 M2 的文档口径与矩阵语义：
 *  - 缺省字段 = 单位变换（老文档能开）；
 *  - translate/rotateZ/scale/unitScale 的合法性与字段路径；
 *  - T·Rz·S 的列主序矩阵（rotateZ 用度）；
 *  - AABB 必须变换 8 角再取包络（旋转 90° 的 min/max 会换边）。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  IDENTITY_LINK_TRANSFORM,
  cloneLinkTransform,
  composeLinkMatrix,
  isIdentityLinkTransform,
  linkTransformDocFields,
  linkTransformKey,
  normalizeLinkTransform,
  transformAabbByMatrix,
  transformPointByMatrix,
} from './link-transform.js'

test('normalizeLinkTransform：缺省 = 单位变换，present=false', () => {
  const parsed = normalizeLinkTransform(undefined, undefined)
  assert.equal(parsed.ok, true)
  assert.equal(parsed.present, false)
  assert.deepEqual(parsed.transform, {
    translate: [0, 0, 0],
    rotateZ: 0,
    scale: 1,
    unitScale: 1,
  })
  // 只给单位缩放也是"写了字段"：present=true 但仍是单位变换。
  const onlyUnit = normalizeLinkTransform(undefined, 1)
  assert.equal(onlyUnit.ok, true)
  assert.equal(onlyUnit.present, true)
  assert.equal(isIdentityLinkTransform(onlyUnit.transform), true)
})

test('normalizeLinkTransform：部分字段按缺省补齐；unitScale 可在 transform 里', () => {
  const parsed = normalizeLinkTransform({ translate: [6, 0, 2], rotateZ: 30 })
  assert.equal(parsed.ok, true)
  assert.deepEqual(parsed.transform, {
    translate: [6, 0, 2],
    rotateZ: 30,
    scale: 1,
    unitScale: 1,
  })
  const scaled = normalizeLinkTransform({ translate: [0, 0, 0], scale: 2 }, 0.001)
  assert.equal(scaled.ok, true)
  assert.equal(scaled.transform.scale, 2)
  assert.equal(scaled.transform.unitScale, 0.001)
  // view 镜像把 unitScale 写在同一对象里（不为 1 时）。
  const mirrored = normalizeLinkTransform({
    translate: [1, 2, 3],
    rotateZ: -15,
    scale: 0.5,
    unitScale: 0.001,
  })
  assert.equal(mirrored.ok, true)
  assert.equal(mirrored.transform.unitScale, 0.001)
})

test('normalizeLinkTransform：数值必须有限、scale/unitScale > 0；字段路径可定位', () => {
  const bad = normalizeLinkTransform(
    { translate: [0, Number.NaN, 0], rotateZ: '30', scale: 0 },
    -1,
  )
  assert.equal(bad.ok, false)
  assert.deepEqual(
    bad.problems.map((item) => item.field),
    ['transform.translate', 'transform.rotateZ', 'transform.scale', 'unitScale'],
  )
  for (const problem of bad.problems) assert.equal(typeof problem.message, 'string')
  assert.equal(normalizeLinkTransform({ translate: [1, 2] }).ok, false, '缺一个分量也不合法')
  assert.equal(normalizeLinkTransform({ translate: [1, 2, Infinity] }).ok, false)
  assert.equal(normalizeLinkTransform({ scale: -2 }).ok, false)
  assert.equal(normalizeLinkTransform({ scale: 0 }).ok, false)
  assert.equal(normalizeLinkTransform({ unitScale: 0 }).ok, false)
  assert.equal(normalizeLinkTransform('bad').ok, false, '非对象不猜')
})

test('composeLinkMatrix：T·Rz·S（rotateZ 为度；scale 与 unitScale 相乘）', () => {
  // 平移 + 90° + 缩放 2：点 (1,0,0) → (0,2,5)。
  const matrix = composeLinkMatrix({
    translate: [5, 0, 0],
    rotateZ: 90,
    scale: 2,
    unitScale: 1,
  })
  assert.equal(matrix.length, 16)
  const point = transformPointByMatrix(matrix, [1, 0, 0])
  assert.ok(point !== null)
  assert.ok(Math.abs(point[0] - 5) < 1e-9)
  assert.ok(Math.abs(point[1] - 2) < 1e-9)
  assert.ok(Math.abs(point[2] - 0) < 1e-9)
  // 单位缩放参与相乘：scale=2 × unitScale=0.5 → 等价单位缩放。
  const folded = transformPointByMatrix(
    composeLinkMatrix({ translate: [0, 0, 0], rotateZ: 0, scale: 2, unitScale: 0.5 }),
    [3, 4, 5],
  )
  assert.deepEqual(folded, [3, 4, 5])
  assert.deepEqual(transformPointByMatrix(composeLinkMatrix(IDENTITY_LINK_TRANSFORM), [1, 2, 3]), [1, 2, 3])
  assert.equal(transformPointByMatrix([], [1, 2, 3]), null, '坏矩阵返回 null')
})

test('transformAabbByMatrix：旋转 90° 后 8 角包络（不是只变换 min/max）', () => {
  const world = transformAabbByMatrix(
    composeLinkMatrix({ translate: [0, 0, 0], rotateZ: 90, scale: 1, unitScale: 1 }),
    [0, 0, 0],
    [2, 1, 0],
  )
  assert.ok(world !== null)
  const round = (numbers) => numbers.map((value) => Math.round(value * 1e6) / 1e6)
  assert.deepEqual(round(world.min), [-1, 0, 0])
  assert.deepEqual(round(world.max), [0, 2, 0])

  // 平移不改变尺寸：x∈[6,9]。
  const moved = transformAabbByMatrix(
    composeLinkMatrix({ translate: [6, 0, 0], rotateZ: 0, scale: 1, unitScale: 1 }),
    [0, 0, 0],
    [3, 1, 0],
  )
  assert.deepEqual(moved, { min: [6, 0, 0], max: [9, 1, 0] })
  assert.equal(transformAabbByMatrix(null, [0, 0, 0], [1, 1, 1]), null)
  assert.equal(transformAabbByMatrix(composeLinkMatrix(IDENTITY_LINK_TRANSFORM), [0, 0], [1, 1]), null)
})

test('文档字段：单位变换不落盘；非单位变换写 transform + 仅必要时写 unitScale', () => {
  assert.deepEqual(linkTransformDocFields(IDENTITY_LINK_TRANSFORM), {})
  assert.deepEqual(
    linkTransformDocFields({ translate: [6, 0, 0], rotateZ: 30, scale: 1, unitScale: 1 }),
    { transform: { translate: [6, 0, 0], rotateZ: 30, scale: 1 } },
  )
  assert.deepEqual(
    linkTransformDocFields({ translate: [0, 0, 0], rotateZ: 0, scale: 1, unitScale: 0.001 }),
    {
      transform: { translate: [0, 0, 0], rotateZ: 0, scale: 1 },
      unitScale: 0.001,
    },
  )
})

test('clone / identity / key：快照不可被外部修改；键区分每个字段', () => {
  const source = { translate: [1, 2, 3], rotateZ: 45, scale: 2, unitScale: 0.5 }
  const copy = cloneLinkTransform(source)
  copy.translate[0] = 99
  assert.equal(source.translate[0], 1, 'clone 必须复制数组')
  assert.equal(isIdentityLinkTransform(null), true)
  assert.equal(isIdentityLinkTransform(source), false)
  assert.notEqual(linkTransformKey(source), linkTransformKey(IDENTITY_LINK_TRANSFORM))
  assert.equal(
    linkTransformKey({ translate: [1, 2, 3], rotateZ: 45, scale: 2, unitScale: 0.5 }),
    linkTransformKey(source),
  )
})
