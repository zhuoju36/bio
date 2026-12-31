/**
 * 截面轮廓纯模块的数值测试（无 DOM、无 three）。
 *
 * 锁的口径：
 *  - 十个单材料形状用 `SectionParamSpec.defaultValue` 作参数，轮廓面积必须与
 *    `registry.compute(params).A` 相对误差 < 0.5%——两份几何不能漂移；
 *  - 包围盒宽高与形状尺寸一致（< 1e-9）：`rect/circle/ring/box/channel/tee/angle`
 *    按 b/h/d 量，`h` 按 `max(b, bb)`，`zed` 按 `2b − tw`（b 从腹板外表面量起）；
 *  - 形心在原点、每条 contour ≥ 3 点、ring/box 有 2 条（外轮廓 + 空腔）；
 *  - 参数非法/缺键/NaN/空腔退化一律 `null`，**不抛异常**；
 *  - `polygon` 面积与 compute 一致；`composite` 读 parts，分区不足返回 null + 原因。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createBuiltinSectionShapeRegistry } from '@building-in-one/bio-struct-analysis'

import { sectionOutline, sectionOutlineReason, sectionPartOutline } from '../section-outline.js'

const registry = createBuiltinSectionShapeRegistry()

/** 形状的界面预填参数（就是新增的 `defaultValue`）。 */
function defaultParams(kind) {
  const spec = registry.get(kind)
  assert.ok(spec !== undefined, `注册表里应有形状 ${kind}`)
  const params = {}
  for (const [key, meta] of Object.entries(spec.params)) {
    if (typeof meta.defaultValue === 'number') params[key] = meta.defaultValue
  }
  return params
}

/** shoelace 有符号面积（正 = 逆时针）。 */
function signedArea(points) {
  let doubleArea = 0
  for (let index = 0; index < points.length; index++) {
    const point = points[index]
    const next = points[(index + 1) % points.length]
    doubleArea += point[0] * next[1] - next[0] * point[1]
  }
  return doubleArea / 2
}

/** 轮廓面积 = 最外轮廓面积 − 各空腔面积（空腔是第 2 条起的 contour）。 */
function outlineArea(outline) {
  const [outer, ...holes] = outline.contours
  return holes.reduce((sum, hole) => sum - Math.abs(signedArea(hole)), Math.abs(signedArea(outer)))
}

/** 全部轮廓的面积加权形心（带符号面积；应落在原点）。 */
function outlineCentroid(outline) {
  let area = 0
  let momentX = 0
  let momentY = 0
  for (const points of outline.contours) {
    let doubleArea = 0
    let sumX = 0
    let sumY = 0
    for (let index = 0; index < points.length; index++) {
      const point = points[index]
      const next = points[(index + 1) % points.length]
      const cross = point[0] * next[1] - next[0] * point[1]
      doubleArea += cross
      sumX += (point[0] + next[0]) * cross
      sumY += (point[1] + next[1]) * cross
    }
    const signed = doubleArea / 2
    area += signed
    momentX += (sumX / 6) * 1
    momentY += (sumY / 6) * 1
  }
  return { area, x: momentX / area, y: momentY / area }
}

function outlineBoundingBox(outline) {
  let minX = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY
  for (const contour of outline.contours) {
    for (const [x, y] of contour) {
      minX = Math.min(minX, x)
      maxX = Math.max(maxX, x)
      minY = Math.min(minY, y)
      maxY = Math.max(maxY, y)
    }
  }
  return { width: maxX - minX, height: maxY - minY }
}

/**
 * 每个形状一条：参数键、期望包围盒（米）、空腔条数。
 *
 * `zed` 的包围盒宽是 `2b − tw`：b 是"自腹板外表面量起"的翼缘宽，上翼缘
 * 向 +x、下翼缘向 −x，所以总宽不是 b。这个期望值本身也是与
 * `section-shapes.ts` 轴约定对齐的断言。
 */
const CASES = [
  { kind: 'rect', holes: 0, width: (p) => p.b, height: (p) => p.h },
  { kind: 'circle', holes: 0, width: (p) => p.d, height: (p) => p.d },
  { kind: 'ring', holes: 1, width: (p) => p.d, height: (p) => p.d },
  { kind: 'h', holes: 0, width: (p) => Math.max(p.b, p.bb), height: (p) => p.h },
  { kind: 'box', holes: 1, width: (p) => p.b, height: (p) => p.h },
  { kind: 'tee', holes: 0, width: (p) => p.bf, height: (p) => p.h },
  { kind: 'channel', holes: 0, width: (p) => p.b, height: (p) => p.h },
  { kind: 'angle', holes: 0, width: (p) => p.b, height: (p) => p.a },
  { kind: 'zed', holes: 0, width: (p) => 2 * p.b - p.tw, height: (p) => p.h },
]

for (const item of CASES) {
  const params = defaultParams(item.kind)
  const spec = registry.get(item.kind)
  assert.ok(spec !== undefined)
  const computed = spec.compute(params)

  test(`轮廓与 compute 对拍：${item.kind}（A 相对误差 < 0.5%、bbox 宽高 < 1e-9）`, () => {
    const outline = sectionOutline(item.kind, params)
    assert.ok(outline !== null, `${item.kind} 用默认参数应能画出轮廓`)

    // 1) 面积：shoelace 外轮廓减空腔，与注册表公式相对误差 < 0.5%。
    const area = outlineArea(outline)
    const relativeError = Math.abs(area - computed.A) / Math.abs(computed.A)
    assert.ok(
      relativeError < 0.005,
      `${item.kind} 轮廓面积 ${area} vs compute().A ${computed.A}，相对误差 ${relativeError}`,
    )

    // 2) 包围盒宽高与形状尺寸一致（< 1e-9）。
    const box = outlineBoundingBox(outline)
    assert.ok(
      Math.abs(box.width - item.width(params)) < 1e-9,
      `${item.kind} 包围盒宽 ${box.width}，期望 ${item.width(params)}`,
    )
    assert.ok(
      Math.abs(box.height - item.height(params)) < 1e-9,
      `${item.kind} 包围盒高 ${box.height}，期望 ${item.height(params)}`,
    )

    // 3) 空腔条数与每条 contour 的点数。
    assert.equal(outline.contours.length, 1 + item.holes, `${item.kind} 轮廓条数`)
    for (const contour of outline.contours) {
      assert.ok(contour.length >= 3, `${item.kind} 每条 contour 至少 3 点`)
      for (const [x, y] of contour) {
        assert.ok(Number.isFinite(x) && Number.isFinite(y), `${item.kind} 轮廓点必须有限`)
      }
    }

    // 4) 形心在原点（预览的 u/v 轴必须真的过形心）。
    const centroid = outlineCentroid(outline)
    assert.ok(
      Math.abs(centroid.x) < 1e-9 && Math.abs(centroid.y) < 1e-9,
      `${item.kind} 形心应在原点，实际 (${centroid.x}, ${centroid.y})`,
    )
  })
}

test('圆/圆管用 64 边形近似（预览近似，不是精确几何）', () => {
  const circle = sectionOutline('circle', defaultParams('circle'))
  assert.ok(circle !== null)
  assert.equal(circle.contours[0].length, 64)
  const ring = sectionOutline('ring', defaultParams('ring'))
  assert.ok(ring !== null)
  assert.equal(ring.contours[0].length, 64)
  assert.equal(ring.contours[1].length, 64)
})

test('非法参数/缺键/NaN/空腔退化 → null，不抛异常', () => {
  const cases = [
    ['rect', { h: 0.6 }],
    ['rect', { b: Number.NaN, h: 0.6 }],
    ['rect', { b: 0, h: 0.6 }],
    ['rect', { b: -0.3, h: 0.6 }],
    ['rect', { b: 0.3, h: Number.POSITIVE_INFINITY }],
    ['circle', {}],
    ['ring', { d: 0.3, t: 0.2 }],
    ['ring', { d: 0.3, t: Number.NaN }],
    ['box', { b: 0.3, h: 0.3, t: 0.2 }],
    ['h', { h: 0.3, b: 0.3, tw: 0.01, tf: 0.2 }],
    ['h', { h: 0.3, b: 0.3, tw: 0.01, tf: 0.015, bb: -0.1 }],
    ['tee', { bf: 0.2, tf: 0.3, h: 0.3, tw: 0.01 }],
    ['channel', { h: 0.3, b: 0.1, tw: 0.01, tf: 0.2 }],
    ['angle', { a: 0.1, b: 0.1, t: 0.2 }],
    ['angle', { a: 0.04, b: 0.1, t: 0.05 }],
    ['zed', { h: 0.3, b: 0.1, tw: 0.01, tf: 0.2 }],
    ['zed', { h: 0.3, b: 0.005, tw: 0.01, tf: 0.012 }],
    ['nope', {}],
  ]
  for (const [shape, params] of cases) {
    let outline
    assert.doesNotThrow(() => {
      outline = sectionOutline(shape, params)
    }, `${shape} ${JSON.stringify(params)} 不得抛异常`)
    assert.equal(outline, null, `${shape} ${JSON.stringify(params)} 应返回 null`)
  }
  assert.equal(sectionOutline('rect', null), null)
  assert.equal(sectionOutline(null, { b: 0.3, h: 0.6 }), null)
  assert.equal(sectionOutlineReason('rect', { b: 0.3, h: 0.6 }), null)
  assert.match(sectionOutlineReason('rect', { b: 0, h: 0.6 }), /rect-params/)
  assert.match(sectionOutlineReason('ring', { d: 0.3, t: 0.2 }), /ring-inner-non-positive/)
})

test('polygon：用 outline 点列；面积与 compute 一致，顺时针会归一成逆时针', () => {
  const points = [
    [0, 0],
    [0.4, 0],
    [0.4, 0.1],
    [0.1, 0.1],
    [0.1, 0.3],
    [0, 0.3],
  ]
  const params = { t: 0.01 }
  const spec = registry.get('polygon')
  assert.ok(spec !== undefined)
  const computed = spec.compute(params, { outline: points })
  const outline = sectionOutline('polygon', params, points)
  assert.ok(outline !== null)
  assert.equal(outline.contours.length, 1)
  const relativeError = Math.abs(outlineArea(outline) - computed.A) / computed.A
  assert.ok(relativeError < 1e-12, `polygon 面积应与 compute 一致，相对误差 ${relativeError}`)
  const box = outlineBoundingBox(outline)
  assert.ok(Math.abs(box.width - 0.4) < 1e-12)
  assert.ok(Math.abs(box.height - 0.3) < 1e-12)
  const centroid = outlineCentroid(outline)
  assert.ok(Math.abs(centroid.x) < 1e-12 && Math.abs(centroid.y) < 1e-12)

  // 第三个位置也可以直接给 SectionDef（带 outline 字段）：按形状取对应字段。
  const sectionDefOutline = sectionOutline('polygon', params, { shape: 'polygon', params, outline: points })
  assert.ok(sectionDefOutline !== null, 'SectionDef 形态的第三个参数也应可用')

  // 顺时针输入：几何不变（方向只影响 shoelace 符号，不影响形状）。
  const reversed = [...points].reverse()
  const reversedOutline = sectionOutline('polygon', params, reversed)
  assert.ok(reversedOutline !== null)
  assert.ok(Math.abs(outlineArea(reversedOutline) - computed.A) / computed.A < 1e-12)

  // 参数不全/非法：null，不抛。
  assert.equal(sectionOutline('polygon', params), null, '没有 outline 必须 null')
  assert.equal(sectionOutline('polygon', { t: -1 }, points), null)
  assert.equal(sectionOutline('polygon', {}, [[0, 0], [1, 1]]), null)
  assert.equal(sectionOutline('polygon', {}, [[0, 0], [1, 0], [0, 0]]), null)
  assert.equal(sectionOutline('polygon', {}, [[0, 0], [1, 0], [Number.NaN, 1]]), null)
})

test('composite：按 parts 画各分区轮廓并保持 offset；数据不足 null + 原因', () => {
  const parts = [
    { shape: 'rect', params: { b: 0.4, h: 0.3 } },
    { shape: 'circle', params: { d: 0.2 }, offset: [0, 0.25] },
  ]
  const outline = sectionOutline('composite', {}, parts)
  assert.ok(outline !== null)
  assert.equal(outline.contours.length, 2, '两个分区 → 两条轮廓')
  // 直接传 SectionDef（带 parts 字段）也接受，与传裸 parts 数组等价。
  const fromSectionDef = sectionOutline('composite', {}, { shape: 'composite', params: {}, parts })
  assert.ok(fromSectionDef !== null)
  assert.equal(fromSectionDef.contours.length, 2)
  const box = outlineBoundingBox(outline)
  // 矩形 x∈[−0.2,0.2]、y∈[−0.15,0.15]；圆整体上移到 y=0.25，半径 0.1。
  assert.ok(Math.abs(box.width - 0.4) < 1e-9, `composite 宽 ${box.width}`)
  assert.ok(Math.abs(box.height - 0.5) < 1e-9, `composite 高 ${box.height}`)
  const centroid = outlineCentroid(outline)
  assert.ok(Math.abs(centroid.x) < 1e-9)
  // 两块的面积加权形心不在原点（矩形在中、圆上移），模块必须把它平移到原点：
  // 矩形 A=0.12 在 y=0，圆 A≈π·0.1²=0.0314 在 y=0.25。
  assert.ok(Math.abs(centroid.y) < 1e-9, '平移后整体形心应在原点')

  assert.equal(sectionOutline('composite', {}, []), null)
  assert.match(sectionOutlineReason('composite', {}, []), /composite-needs-2-parts/)
  assert.match(
    sectionOutlineReason('composite', {}, [{ shape: 'rect', params: {} }]),
    /composite-needs-2-parts/,
  )
  const unknownPart = sectionOutlineReason('composite', {}, [
    { shape: 'rect', params: { b: 0.3, h: 0.3 } },
    { shape: 'star', params: {} },
  ])
  assert.match(unknownPart, /composite-part-outline.*unknown-shape/)
  const nested = sectionOutlineReason('composite', {}, [
    { shape: 'rect', params: { b: 0.3, h: 0.3 } },
    { shape: 'composite', params: {} },
  ])
  assert.match(nested, /composite-nested/)
})

test('composite 也接受 polygon 分区（outline 随分区传入）', () => {
  const parts = [
    { shape: 'rect', params: { b: 0.4, h: 0.3 } },
    {
      shape: 'polygon',
      params: {},
      outline: [[-0.1, 0.2], [0.1, 0.2], [0.1, 0.3], [-0.1, 0.3]],
    },
  ]
  const outline = sectionOutline('composite', {}, parts)
  assert.ok(outline !== null)
  assert.equal(outline.contours.length, 2)
  const box = outlineBoundingBox(outline)
  // 矩形 y∈[−0.15,0.15]，多边形分区 y∈[0.2,0.3] → 总高 0.45。
  assert.ok(Math.abs(box.height - 0.45) < 1e-9, `composite 高 ${box.height}`)
})

test('general part：预览用等面积圆占位，面积误差 < 0.5%', () => {
  const outline = sectionPartOutline({
    id: 'part-1',
    role: 'concrete',
    materialId: 'mat-1',
    shape: 'general',
    A: 0.18,
    Iv: 0.0054,
    Iw: 0.0024,
    J: 0.003,
  })
  assert.ok(outline !== null)
  const area = outlineArea(outline)
  assert.ok(Math.abs(area - 0.18) / 0.18 < 0.005, `预览面积 ${area} 应接近 A=0.18`)
})

test('I part 不等翼缘：轮廓面积 / 宽高包络按真实上下翼缘，形心落在真实形心', () => {
  const part = {
    id: 'part-1',
    role: 'steel',
    materialId: 'mat-2',
    shape: 'I',
    height: 0.5,
    flangeWidth: 0.3,
    flangeThickness: 0.02,
    webThickness: 0.012,
    bottomFlangeWidth: 0.2,
    bottomFlangeThickness: 0.016,
  }
  const outline = sectionPartOutline(part)
  assert.ok(outline !== null)
  const computed = registry.get('h').compute({
    h: 0.5,
    b: 0.3,
    tw: 0.012,
    tf: 0.02,
    bb: 0.2,
    tb: 0.016,
  })
  const area = outlineArea(outline)
  assert.ok(Math.abs(area - computed.A) / computed.A < 1e-9, `轮廓面积 ${area} 应等于 A=${computed.A}`)
  // 包络宽取上下翼缘较大者（上翼缘 0.3 > 下翼缘 0.2）。
  assert.ok(Math.abs(outline.width - 0.3) < 1e-9)
  assert.ok(Math.abs(outline.height - 0.5) < 1e-9)
  // 形心已平移到原点（outlineCentroid 带符号面积）。
  const centroid = outlineCentroid(outline)
  assert.ok(Math.abs(centroid.x) < 1e-9)
  assert.ok(Math.abs(centroid.y) < 1e-9)

  // 等翼缘 v8 part（缺省 bottom 字段）与旧参数完全一致。
  const equal = sectionPartOutline({
    ...part,
    bottomFlangeWidth: undefined,
    bottomFlangeThickness: undefined,
    flangeWidth: 0.3,
    flangeThickness: 0.02,
  })
  const legacy = sectionOutline('h', { h: 0.5, b: 0.3, tw: 0.012, tf: 0.02 })
  assert.ok(equal !== null && legacy !== null)
  assert.deepEqual(outlineBoundingBox(equal), outlineBoundingBox(legacy))
  assert.ok(Math.abs(outlineArea(equal) - outlineArea(legacy)) < 1e-12)
})
