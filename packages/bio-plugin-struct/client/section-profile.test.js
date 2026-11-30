/**
 * 框架截面二维轮廓的单元测试（node --test，无 DOM、无 three）。
 *
 * 这里钉的是**几何真值**，不是渲染外观：
 *  - 每种形状的面积 / 包围盒 / 点数与文档 `section-shapes.ts` 的闭式公式对拍；
 *  - 形心必须平移到原点（内核杆轴 = 形心轴），`centroidOffset` 与形状公式同口径；
 *  - 圆环 / 箱形必须真的有孔（内圈朝向与外圈相反）；
 *  - 坏文档（缺参数 / NaN / 未知形状 / 退化轮廓）返回 issue 而不是抛异常。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  SECTION_CIRCLE_SEGMENTS,
  buildSectionProfile,
  nominalSectionSize,
  rectProfile,
  sectionProfileKey,
  taperSectionAt,
} from './section-profile.js'

const close = (actual, expected, tolerance = 1e-9) =>
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `期望 ${expected}，实际 ${actual}（容差 ${tolerance}）`,
  )

const closeRelative = (actual, expected, relative) =>
  assert.ok(
    Math.abs(actual - expected) <= Math.abs(expected) * relative,
    `期望 ${expected} ±${relative * 100}%，实际 ${actual}`,
  )

const closeVec = (actual, expected, tolerance = 1e-9) => {
  assert.equal(actual.length, expected.length)
  for (let index = 0; index < expected.length; index += 1) close(actual[index], expected[index], tolerance)
}

/** 环的有向面积（逆时针为正）：测试孔洞朝向用。 */
const signedArea = (points) => {
  let sum = 0
  for (let index = 0; index < points.length; index += 1) {
    const point = points[index]
    const next = points[(index + 1) % points.length]
    sum += point[0] * next[1] - next[0] * point[1]
  }
  return sum / 2
}

const profileOf = (section) => {
  const result = buildSectionProfile(section)
  assert.equal(result.issue, null, `截面应可构造：${JSON.stringify(section)} → ${result.issue?.detail}`)
  assert.notEqual(result.profile, null)
  return result.profile
}

test('rect：面积 / 包围盒 / 形心 / 无孔', () => {
  const profile = profileOf({ id: 1, shape: 'rect', params: { b: 0.3, h: 0.6 } })
  assert.equal(profile.outline.length, 4)
  assert.equal(profile.holeCount, 0)
  close(profile.area, 0.3 * 0.6)
  close(profile.width, 0.3)
  close(profile.height, 0.6)
  closeVec(profile.centroidOffset, [0, 0])
  closeVec([profile.bounds.minX, profile.bounds.maxX], [-0.15, 0.15])
  closeVec([profile.bounds.minY, profile.bounds.maxY], [-0.3, 0.3])
  assert.ok(signedArea(profile.outline) > 0, '外轮廓必须是逆时针')
})

test('circle：32 段、面积与内接正多边形一致、形心在原点', () => {
  const profile = profileOf({ id: 2, shape: 'circle', params: { d: 0.4 } })
  assert.equal(profile.outline.length, SECTION_CIRCLE_SEGMENTS)
  const radius = 0.2
  const expected = 0.5 * SECTION_CIRCLE_SEGMENTS * radius ** 2 * Math.sin((Math.PI * 2) / SECTION_CIRCLE_SEGMENTS)
  close(profile.area, expected)
  // 与外接圆面积的相对误差应小于 0.5%（32 段而不是 8 段）。
  closeRelative(profile.area, Math.PI * radius ** 2, 0.007)
  close(profile.width, 0.4)
  close(profile.height, 0.4)
  closeVec(profile.centroidOffset, [0, 0])
})

test('ring：真的有内孔，净面积 = 外圈 − 内圈，孔洞顺时针', () => {
  const d = 0.4
  const t = 0.02
  const profile = profileOf({ id: 3, shape: 'ring', params: { d, t } })
  assert.equal(profile.holeCount, 1)
  assert.equal(profile.holes[0].length, SECTION_CIRCLE_SEGMENTS)
  const outer = 0.5 * SECTION_CIRCLE_SEGMENTS * (d / 2) ** 2 * Math.sin((Math.PI * 2) / SECTION_CIRCLE_SEGMENTS)
  const inner = 0.5 * SECTION_CIRCLE_SEGMENTS * ((d - 2 * t) / 2) ** 2 * Math.sin((Math.PI * 2) / SECTION_CIRCLE_SEGMENTS)
  close(profile.area, outer - inner)
  // 圆管面积闭式 π/4·(d² − di²)：32 段下误差应小于 0.5%。
  closeRelative(profile.area, (Math.PI / 4) * (d ** 2 - (d - 2 * t) ** 2), 0.007)
  assert.ok(signedArea(profile.outline) > 0, '外轮廓逆时针')
  assert.ok(signedArea(profile.holes[0]) < 0, '孔洞必须顺时针（Earcut/Shape 约定）')
})

test('box：外矩形 + 内矩形孔，面积精确', () => {
  const b = 0.3
  const h = 0.5
  const t = 0.02
  const profile = profileOf({ id: 4, shape: 'box', params: { b, h, t } })
  assert.equal(profile.holeCount, 1)
  assert.equal(profile.outline.length, 4)
  assert.equal(profile.holes[0].length, 4)
  close(profile.area, b * h - (b - 2 * t) * (h - 2 * t))
  close(profile.width, b)
  close(profile.height, h)
  assert.ok(signedArea(profile.holes[0]) < 0, '内矩形必须顺时针')
})

test('h：矩形并集面积、总宽取两翼缘较宽者、形心偏移与公式一致', () => {
  const h = 0.4
  const b = 0.3
  const bb = 0.2
  const tw = 0.01
  const tf = 0.015
  const tb = 0.01
  const profile = profileOf({ id: 5, shape: 'h', params: { h, b, tw, tf, bb, tb } })
  assert.equal(profile.outline.length, 12)
  const area = b * tf + bb * tb + tw * (h - tf - tb)
  close(profile.area, area)
  close(profile.width, Math.max(b, bb))
  close(profile.height, h)
  // 形心（自底边）：与 section-shapes.ts 的 H_SHAPE 同一式。
  const yc =
    (b * tf * (h - tf / 2) + bb * tb * (tb / 2) + (h - tf - tb) * tw * (tb + (h - tf - tb) / 2)) / area
  close(profile.centroid[1], yc, 1e-12)
  close(profile.centroidOffset[1], yc - h / 2, 1e-12)
  closeVec([profile.centroidOffset[0]], [0], 1e-12)
  // 平移后形心在原点：包围盒相对形心。
  closeVec([profile.bounds.minY, profile.bounds.maxY], [-yc, h - yc], 1e-12)
})

test('tee：翼缘在上、面积 / 形心偏移与公式一致', () => {
  const bf = 0.2
  const tf = 0.015
  const h = 0.3
  const tw = 0.01
  const profile = profileOf({ id: 6, shape: 'tee', params: { bf, tf, h, tw } })
  assert.equal(profile.outline.length, 8)
  const hw = h - tf
  const area = bf * tf + tw * hw
  close(profile.area, area)
  close(profile.width, bf)
  close(profile.height, h)
  const yc = (bf * tf * (h - tf / 2) + hw * tw * (hw / 2)) / area
  close(profile.centroid[1], yc, 1e-12)
  close(profile.centroidOffset[1], yc - h / 2, 1e-12)
})

test('channel：腹板在左、面积 / 形心偏移与公式一致', () => {
  const h = 0.3
  const b = 0.1
  const tw = 0.008
  const tf = 0.012
  const profile = profileOf({ id: 7, shape: 'channel', params: { h, b, tw, tf } })
  assert.equal(profile.outline.length, 8)
  const hw = h - 2 * tf
  const area = hw * tw + 2 * b * tf
  close(profile.area, area)
  close(profile.width, b)
  close(profile.height, h)
  const xc = (hw * tw * (tw / 2) + 2 * b * tf * (b / 2)) / area
  close(profile.centroid[0], xc, 1e-12)
  close(profile.centroidOffset[0], xc - b / 2, 1e-12)
})

test('angle：L 形面积 / 两向形心偏移与公式一致', () => {
  const a = 0.1
  const b = 0.08
  const t = 0.01
  const profile = profileOf({ id: 8, shape: 'angle', params: { a, b, t } })
  assert.equal(profile.outline.length, 6)
  const area = t * (a + b - t)
  close(profile.area, area)
  close(profile.width, b)
  close(profile.height, a)
  const xc = (a * t * (t / 2) + (b - t) * t * ((b + t) / 2)) / area
  const yc = (a * t * (a / 2) + (b - t) * t * (t / 2)) / area
  close(profile.centroid[0], xc, 1e-12)
  close(profile.centroid[1], yc, 1e-12)
  close(profile.centroidOffset[0], xc - b / 2, 1e-12)
  close(profile.centroidOffset[1], yc - a / 2, 1e-12)
})

test('zed：点对称（形心在中心）、总宽 2b−tw', () => {
  const h = 0.3
  const b = 0.1
  const tw = 0.008
  const tf = 0.012
  const profile = profileOf({ id: 9, shape: 'zed', params: { h, b, tw, tf } })
  assert.equal(profile.outline.length, 9)
  const area = 2 * b * tf + tw * (h - 2 * tf)
  close(profile.area, area)
  close(profile.width, 2 * b - tw)
  close(profile.height, h)
  closeVec(profile.centroidOffset, [0, 0], 1e-12)
})

test('polygon：轮廓平移成形心、面积与包围盒来自 outline', () => {
  const outline = [
    [1, 1],
    [3, 1],
    [3, 2],
    [1, 2],
  ]
  const profile = profileOf({ id: 10, shape: 'polygon', outline, params: {} })
  close(profile.area, 2)
  close(profile.width, 2)
  close(profile.height, 1)
  closeVec(profile.centroid, [2, 1.5])
  closeVec(profile.centroidOffset, [0, 0], 1e-12)
  // 形心在原点：min/max 对称。
  closeVec([profile.bounds.minX, profile.bounds.maxX], [-1, 1])
  closeVec([profile.bounds.minY, profile.bounds.maxY], [-0.5, 0.5])
})

test('polygon：顺时针输入也统一成逆时针外轮廓', () => {
  const clockwise = [
    [1, 1],
    [1, 2],
    [3, 2],
    [3, 1],
  ]
  const profile = profileOf({ id: 11, shape: 'polygon', outline: clockwise, params: {} })
  assert.ok(signedArea(profile.outline) > 0, '外轮廓统一为逆时针')
  close(profile.area, 2)
})

test('坏文档：缺参数 / 尺寸自相矛盾 / 未知形状 / 退化轮廓返回 issue 而不抛异常', () => {
  const cases = [
    [{ shape: 'rect', params: { b: 0.3 } }, 'invalid-params'],
    [{ shape: 'rect', params: { b: 0.3, h: Number.NaN } }, 'invalid-params'],
    [{ shape: 'ring', params: { d: 0.3, t: 0.2 } }, 'invalid-params'],
    [{ shape: 'box', params: { b: 0.3, h: 0.3, t: 0.2 } }, 'invalid-params'],
    [{ shape: 'h', params: { h: 0.3, b: 0.2, tw: 0.01, tf: 0.2 } }, 'invalid-params'],
    [{ shape: 'polygon', outline: [[0, 0], [1, 1]] }, 'invalid-params'],
    [{ shape: 'polygon', outline: [[0, 0], [1, 1], [2, 2]], params: {} }, 'invalid-params'],
    [{ shape: 'composite', params: {} }, 'unsupported-shape'],
    [{ shape: 'nope', params: {} }, 'unsupported-shape'],
    [{ properties: { A: 1, Iu: 1, Iv: 1, J: 1 } }, 'missing-shape'],
    [null, 'missing-section'],
  ]
  for (const [section, code] of cases) {
    const result = buildSectionProfile(section)
    assert.equal(result.profile, null, `${JSON.stringify(section)} 不应有轮廓`)
    assert.equal(result.issue?.code, code, `${JSON.stringify(section)} 的 issue code`)
    assert.ok(typeof result.issue?.detail === 'string' && result.issue.detail.length > 0)
  }
})

test('sectionProfileKey：参数键顺序不同视为同一截面，形状/尺寸不同则不同', () => {
  const a = sectionProfileKey({ shape: 'rect', params: { b: 0.3, h: 0.6 } })
  const b = sectionProfileKey({ shape: 'rect', params: { h: 0.6, b: 0.3 } })
  assert.equal(a, b)
  assert.notEqual(a, sectionProfileKey({ shape: 'rect', params: { b: 0.3, h: 0.5 } }))
  assert.equal(sectionProfileKey({ properties: {} }), null)
})

test('缓存：同一截面参数复用同一个轮廓对象', () => {
  const section = { shape: 'tee', params: { bf: 0.2, tf: 0.015, h: 0.3, tw: 0.01 } }
  const first = buildSectionProfile(section).profile
  const second = buildSectionProfile({ shape: 'tee', params: { tw: 0.01, h: 0.3, tf: 0.015, bf: 0.2 } }).profile
  assert.equal(first, second)
})

test('rectProfile：兜底矩形与真实 rect 同形，尺寸非法返回 null', () => {
  const fallback = rectProfile(0.4, 0.2)
  assert.notEqual(fallback, null)
  close(fallback.area, 0.08)
  close(fallback.width, 0.4)
  assert.equal(rectProfile(0, 0.2), null)
  assert.equal(rectProfile(Number.NaN, 0.2), null)
})

test('nominalSectionSize：按形状取真实名义宽高（不是 b/h 字段硬编码）', () => {
  assert.deepEqual(nominalSectionSize({ shape: 'rect', params: { b: 0.3, h: 0.6 } }), { b: 0.3, h: 0.6 })
  assert.deepEqual(nominalSectionSize({ shape: 'circle', params: { d: 0.4 } }), { b: 0.4, h: 0.4 })
  assert.deepEqual(nominalSectionSize({ shape: 'ring', params: { d: 0.4, t: 0.02 } }), { b: 0.4, h: 0.4 })
  assert.deepEqual(nominalSectionSize({ shape: 'h', params: { h: 0.4, b: 0.2, bb: 0.3, tw: 0.01, tf: 0.01 } }), {
    b: 0.3,
    h: 0.4,
  })
  assert.deepEqual(nominalSectionSize({ shape: 'tee', params: { bf: 0.2, h: 0.3, tf: 0.01, tw: 0.008 } }), {
    b: 0.2,
    h: 0.3,
  })
  assert.deepEqual(nominalSectionSize({ shape: 'angle', params: { a: 0.1, b: 0.08, t: 0.01 } }), {
    b: 0.08,
    h: 0.1,
  })
  assert.deepEqual(nominalSectionSize({ shape: 'zed', params: { h: 0.3, b: 0.1, tw: 0.008, tf: 0.01 } }), {
    b: 0.192,
    h: 0.3,
  })
  assert.deepEqual(
    nominalSectionSize({ shape: 'polygon', params: {}, outline: [[0, 0], [2, 0], [2, 3], [0, 3]] }),
    { b: 2, h: 3 },
  )
  // 组合 / 显式特性没有单一宽高。
  assert.equal(nominalSectionSize({ shape: 'composite', params: {} }), null)
  assert.equal(nominalSectionSize({ shape: 'rect', params: { b: 0.3 } }), null)
})

const RECT_A = { id: 1, name: 'A', shape: 'rect', params: { b: 0.3, h: 0.6 } }
const RECT_B = { id: 2, name: 'B', shape: 'rect', params: { b: 0.3, h: 1.2 } }
const H_SECTION = { id: 3, name: 'H', shape: 'h', params: { h: 0.4, b: 0.2, tw: 0.01, tf: 0.015 } }
const SECTIONS = [RECT_A, RECT_B, H_SECTION]

test('taperSectionAt(linear)：同形状按尺寸插值（0.5 处是两端平均）', () => {
  const taper = {
    kind: 'linear',
    stations: [
      { at: 0, sectionId: 1 },
      { at: 1, sectionId: 2 },
    ],
  }
  const mid = taperSectionAt(taper, SECTIONS, 0.5)
  assert.equal(mid.shape, 'rect')
  close(mid.params.b, 0.3)
  close(mid.params.h, 0.9)
  assert.match(mid.name, /A → B/)
  const quarter = taperSectionAt(taper, SECTIONS, 0.25)
  close(quarter.params.h, 0.6 + (1.2 - 0.6) * 0.25)
})

test('taperSectionAt(stepped)：取下侧桩号截面', () => {
  const taper = {
    kind: 'stepped',
    stations: [
      { at: 0, sectionId: 1 },
      { at: 0.5, sectionId: 2 },
      { at: 1, sectionId: 2 },
    ],
  }
  assert.equal(taperSectionAt(taper, SECTIONS, 0.2).id, 1)
  // 恰好落在桩号上时取该区间的**下侧**桩号（0.5 处仍是 0→0.5 区间的起点截面）。
  assert.equal(taperSectionAt(taper, SECTIONS, 0.5).id, 1)
  assert.equal(taperSectionAt(taper, SECTIONS, 0.5001).id, 2)
  assert.equal(taperSectionAt(taper, SECTIONS, 0.9).id, 2)
})

test('taperSectionAt：不同形状/未知 id/坏 taper 退回下侧截面或 null', () => {
  const differentShape = {
    kind: 'linear',
    stations: [
      { at: 0, sectionId: 1 },
      { at: 1, sectionId: 3 },
    ],
  }
  assert.equal(taperSectionAt(differentShape, SECTIONS, 0.5).id, 1, '形状不同无法插值 → 下侧截面')
  const missing = {
    kind: 'linear',
    stations: [
      { at: 0, sectionId: 999 },
      { at: 1, sectionId: 2 },
    ],
  }
  assert.equal(taperSectionAt(missing, SECTIONS, 0.5), null)
  assert.equal(taperSectionAt(null, SECTIONS, 0.5), null)
  assert.equal(taperSectionAt({ kind: 'linear', stations: [{ at: 0, sectionId: 1 }] }, SECTIONS, 0.5), null)
})
