/**
 * 视口纯几何的单元测试（node --test，无 DOM、无 three）。
 *
 * 这些断言只钉**决策点**：正交基是否真的正交、箭头在不在表面上、
 * 内力旗的顶点/符号/零退化、色标的夹紧、包围盒是否吃进板。真机外观
 * 由人工截图验收，不在这里冒充。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  COLOR_STOPS,
  FLAG_NEGATIVE_COLOR,
  FLAG_POSITIVE_COLOR,
  arrowLineSegments,
  arrowsAlong,
  arrowsOnQuad,
  colorScale,
  fallbackThicknessNote,
  fitDistance,
  forceArrow,
  forceFlagQuads,
  hermiteCurvePoints,
  internalForceFlag,
  defaultSectionWidth,
  memberBasis,
  memberFrame,
  memberSolidFrame,
  modelBounds,
  niceGridSize,
  parseSectionNotation,
  perpendicular,
  plateAxes,
  plateFlat,
  plateSolid,
  plateSolidFlat,
  plateThickness,
  rotateAroundAxis,
  sectionEndFlags,
  sectionEndOffsets,
  sectionSize,
  SUPPORT_AXES_COLORS,
  SUPPORT_AXES_LENGTH,
  supportAxesTriad,
} from './geometry.js'

const close = (actual, expected, tolerance = 1e-9) =>
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `期望 ${expected}，实际 ${actual}（容差 ${tolerance}）`,
  )

const closeVec = (actual, expected, tolerance = 1e-9) => {
  assert.equal(actual.length, expected.length)
  for (let index = 0; index < expected.length; index += 1) {
    close(actual[index], expected[index], tolerance)
  }
}

const dotOf = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const normOf = (a) => Math.hypot(a[0], a[1], a[2])

test('memberBasis：任意方向都是单位正交右手基（u×v = w, 即 axis×height = width）', () => {
  const cases = [
    {
      from: [0, 0, 0],
      to: [3, 0, 0],
      widthDir: [0, -1, 0],
      expected: { axis: [1, 0, 0], height: [0, 0, 1], width: [0, -1, 0] },
    },
    {
      from: [0, 0, 0],
      to: [0, 0, 4],
      widthDir: [0, 1, 0],
      expected: { axis: [0, 0, 1], height: [1, 0, 0], width: [0, 1, 0] },
    },
  ]
  for (const item of cases) {
    const basis = memberBasis(item.from, item.to, item.widthDir)
    closeVec(basis.axis, item.expected.axis)
    closeVec(basis.width, item.expected.width)
    closeVec(basis.height, item.expected.height)
    close(basis.length, normOf([item.to[0] - item.from[0], item.to[1] - item.from[1], item.to[2] - item.from[2]]))
  }

  // 斜杆：只断言"单位 + 两两正交 + 右手 (axis × height = width)"，不钉具体数值。
  const basis = memberBasis([1, 2, 3], [4, 6, 9], [0, 1, 0])
  for (const vector of [basis.axis, basis.width, basis.height]) {
    close(normOf(vector), 1, 1e-12)
  }
  close(dotOf(basis.axis, basis.width), 0, 1e-12)
  close(dotOf(basis.axis, basis.height), 0, 1e-12)
  close(dotOf(basis.width, basis.height), 0, 1e-12)
  const rightHanded = [
    basis.axis[1] * basis.height[2] - basis.axis[2] * basis.height[1],
    basis.axis[2] * basis.height[0] - basis.axis[0] * basis.height[2],
    basis.axis[0] * basis.height[1] - basis.axis[1] * basis.height[0],
  ]
  closeVec(rightHanded, basis.width, 1e-12)
})

test('memberBasis：宽度方向与杆轴共线时换一个确定的垂直方向', () => {
  const basis = memberBasis([0, 0, 0], [5, 0, 0], [1, 0, 0])
  close(dotOf(basis.axis, basis.width), 0, 1e-12)
  close(normOf(basis.width), 1, 1e-12)
  // 两次调用必须给出同一方向：否则每次重建截面都会翻一下。
  const again = memberBasis([0, 0, 0], [5, 0, 0], [1, 0, 0])
  closeVec(basis.width, again.width)
  closeVec(basis.height, again.height)
})

test('memberBasis：零长构件退化但不产生 NaN', () => {
  const basis = memberBasis([1, 2, 3], [1, 2, 3], [0, 1, 0])
  for (const value of [...basis.axis, ...basis.width, ...basis.height]) {
    assert.ok(Number.isFinite(value), '退化基不能含 NaN')
  }
  close(normOf(basis.axis), 1, 1e-12)
})

test('perpendicular：与给定轴垂直且确定', () => {
  for (const axis of [[1, 0, 0], [0, 0, 1], [0.6, 0.8, 0]]) {
    const candidate = perpendicular(axis)
    close(dotOf(axis, candidate), 0, 1e-12)
    close(normOf(candidate), 1, 1e-12)
  }
})

test('memberFrame：中心在两端中点', () => {
  const frame = memberFrame({ from: [0, 0, 0], to: [6, 0, 4], bDir: [0, 1, 0] })
  assert.notEqual(frame, null)
  closeVec(frame.center, [3, 0, 2])
  close(frame.length, Math.hypot(6, 4))
  assert.equal(memberFrame({ from: [0, 0, 0] }), null)
})

test('parseSectionNotation：毫米与米两种记号都能认', () => {
  closeVec([parseSectionNotation('300x600').b, parseSectionNotation('300x600').h], [0.3, 0.6])
  closeVec([parseSectionNotation('400 × 400').b, parseSectionNotation('400 × 400').h], [0.4, 0.4])
  closeVec([parseSectionNotation('0.3x0.6').b, parseSectionNotation('0.3x0.6').h], [0.3, 0.6])
  assert.equal(parseSectionNotation('截面'), null)
  assert.equal(parseSectionNotation('0x600'), null)
  assert.equal(parseSectionNotation(null), null)
})

test('sectionSize：来源优先级 member > section > 名称 > 兜底', () => {
  const sections = [{ id: 7, name: '截面 300×600', params: { b: 0.35, h: 0.7 } }]
  assert.deepEqual(
    sectionSize({ b: 0.2, h: 0.4, sectionId: 7 }, sections),
    { b: 0.2, h: 0.4, source: 'member' },
  )
  assert.deepEqual(sectionSize({ sectionId: 7 }, sections), { b: 0.35, h: 0.7, source: 'section' })
  assert.deepEqual(
    sectionSize({ section: '截面 300×600' }, sections),
    { b: 0.3, h: 0.6, source: 'name' },
  )
  assert.deepEqual(sectionSize({ section: '??' }, sections), { b: 0.3, h: 0.5, source: 'fallback' })
  // 坏文档也不能抛异常
  assert.equal(sectionSize(null, null).source, 'fallback')
})

test('plateThickness：文档 Slab 的截面厚度能送到棱柱（0.15 m，不是默认 0.2）', () => {
  // 这份 doc 与 examples/bio-demo-web 的四边简支方板同形：板构件引用
  // sectionId=3，截面的 params.thickness=0.15；`/api/state` 的构件行没有
  // sectionId，必须靠 documentMember 接回文档。
  const document = {
    members: [{ id: 1, kind: 'surface', sectionId: 3 }],
    // 面截面进 surfaceSections（ADR-0045）：只有厚度、没有 shape。
    surfaceSections: [{ id: 3, name: '板 150', params: { thickness: 0.15 } }],
  }
  const member = { id: 1, type: 'shell4' }
  const thickness = plateThickness(member, document.surfaceSections, document.members[0])
  assert.deepEqual(thickness, { thickness: 0.15, source: 'section' })
  // 棱柱真的用了 0.15（plateSolid 的默认值同样是 0.2，单独断言它不吃默认值）。
  const solid = plateSolid([[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]], thickness.thickness)
  close(solid.thickness, 0.15)
})

test('plateThickness：壳单元 props.thickness 优先于文档（更贴近求解器实际值）', () => {
  const document = {
    surfaceSections: [{ id: 3, params: { thickness: 0.15 } }],
  }
  assert.deepEqual(
    plateThickness({ thickness: 0.12 }, document.surfaceSections, { sectionId: 3 }),
    { thickness: 0.12, source: 'unit' },
  )
  assert.deepEqual(
    plateThickness({ props: { thickness: 0.18 } }, document.surfaceSections, { sectionId: 3 }),
    { thickness: 0.18, source: 'unit' },
  )
})

test('plateThickness：空 doc / 坏数据兜底 0.2 并给一条可操作 note', () => {
  assert.deepEqual(plateThickness({}, []), { thickness: 0.2, source: 'fallback' })
  // 缺字段、NaN、非正厚度都继续往下找来源，不抛异常。
  assert.deepEqual(plateThickness(null, null, null), { thickness: 0.2, source: 'fallback' })
  assert.equal(plateThickness({ thickness: Number.NaN }, []).source, 'fallback')
  assert.equal(plateThickness({ thickness: 0 }, []).source, 'fallback')
  assert.match(fallbackThicknessNote(16), /16 块面缺少面厚度（按 0\.2 m 显示）/)
  assert.equal(fallbackThicknessNote(0), '', '没有缺失时不能push一条空提示')
  assert.equal(fallbackThicknessNote(Number.NaN), '')
})

test('plateAxes / plateSolid：法向、面积与 8 顶点棱柱', () => {
  const corners = [
    [0, 0, 0],
    [2, 0, 0],
    [2, 1, 0],
    [0, 1, 0],
  ]
  const axes = plateAxes(corners)
  closeVec(axes.u, [1, 0, 0])
  closeVec(axes.v, [0, 1, 0])
  closeVec(axes.w, [0, 0, 1])

  const solid = plateSolid(corners, 0.2)
  assert.notEqual(solid, null)
  assert.equal(solid.positions.length, 24)
  assert.equal(solid.indices.length, 36)
  close(solid.area, 2)
  close(solid.thickness, 0.2)
  // 底面在 -0.1、顶面在 +0.1：是真三维薄片，不是平面。
  // position 是 Float32Array，比较容差放到 1e-6。
  close(solid.positions[2], -0.1, 1e-6)
  close(solid.positions[14], 0.1, 1e-6)
  for (const index of solid.indices) assert.ok(index < 8)

  // 退化（共线角点）返回 null，而不是 NaN 几何。
  assert.equal(plateAxes([[0, 0, 0], [1, 0, 0], [2, 0, 0], [3, 0, 0]]), null)
  assert.equal(plateSolid([[0, 0, 0], [1, 0, 0], [2, 0, 0], [3, 0, 0]], 0.2), null)
})

test('plateSolidFlat：逐三角形展开，顶面 / 侧面的法向不再被共享顶点平均', () => {
  const corners = [
    [0, 0, 0],
    [2, 0, 0],
    [2, 1, 0],
    [0, 1, 0],
  ]
  const solid = plateSolid(corners, 0.2)
  const flat = plateSolidFlat(solid)
  assert.notEqual(flat, null)
  assert.equal(flat.positions.length, solid.indices.length * 3, '每个索引顶点独立展开')
  assert.equal(flat.normals.length, flat.positions.length)
  // 12 个三角形 × 3 个顶点。每个三角形三个顶点的法向必须一致（平面着色），
  // 且法向为单位向量。
  assert.equal(flat.normals.length / 9, 12)
  for (let offset = 0; offset < flat.normals.length; offset += 9) {
    const a = [...flat.normals.slice(offset, offset + 3)]
    const b = [...flat.normals.slice(offset + 3, offset + 6)]
    const c = [...flat.normals.slice(offset + 6, offset + 9)]
    assert.deepEqual(a, b)
    assert.deepEqual(a, c)
    close(Math.hypot(...a), 1, 1e-6)
  }
  // 顶面法向 +Z、底面法向 -Z（取每个面第一个三角形检查）。
  const normalsByTriangle = []
  for (let offset = 0; offset < flat.normals.length; offset += 9) {
    normalsByTriangle.push([...flat.normals.slice(offset, offset + 3)])
  }
  const topNormals = normalsByTriangle.filter((normal) => normal[2] > 0.99)
  const bottomNormals = normalsByTriangle.filter((normal) => normal[2] < -0.99)
  assert.equal(topNormals.length, 2, '顶面两个三角形法向都朝 +Z')
  assert.equal(bottomNormals.length, 2, '底面两个三角形法向都朝 -Z')
  // 顶点位置按 indices 顺序展开，便于渲染侧直接替换索引几何。
  for (let corner = 0; corner < 3; corner += 1) {
    const source = solid.indices[corner] * 3
    assert.equal(flat.positions[corner * 3], solid.positions[source])
    assert.equal(flat.positions[corner * 3 + 1], solid.positions[source + 1])
    assert.equal(flat.positions[corner * 3 + 2], solid.positions[source + 2])
  }
  assert.equal(plateSolidFlat(null), null)
  assert.equal(plateSolidFlat({ positions: new Float32Array(0), indices: new Uint32Array(0) }), null, '空几何不伪造')
})

test('arrowsAlong：数量、轴向分布、尖端贴面、长度按荷载缩放', () => {
  const arrows = arrowsAlong({
    from: [0, 0, 4],
    to: [6, 0, 4],
    dir: [0, 0, -1],
    count: 4,
    length: 0.5,
    tipOffset: 0.3,
  })
  assert.equal(arrows.length, 4)
  const xs = arrows.map((arrow) => arrow.tip[0])
  closeVec(xs, [0.75, 2.25, 3.75, 5.25])
  for (const arrow of arrows) {
    closeVec(arrow.direction, [0, 0, -1])
    // 尖端在梁顶（z = 4 + 0.3），杆身向上伸 0.5
    close(arrow.tip[2], 4.3, 1e-12)
    close(arrow.origin[2], 4.8, 1e-12)
    close(normOf([arrow.tip[0] - arrow.origin[0], 0, arrow.tip[2] - arrow.origin[2]]), 0.5)
  }
  // 荷载为 0 或负长度时不画（比例缩放为 0 → 没有箭头）
  assert.deepEqual(arrowsAlong({ from: [0, 0, 0], to: [1, 0, 0], dir: [0, 0, -1], length: 0 }), [])
  assert.deepEqual(arrowsAlong({ from: [0, 0, 0], to: [1, 0, 0], dir: [0, 0, 0], length: 1 }), [])
})

test('arrowsOnQuad：网格数量、点都在板面内、尖端沿法向抬到真实表面', () => {
  const corners = [
    [0, 0, 0],
    [4, 0, 0],
    [4, 3, 0],
    [0, 3, 0],
  ]
  const arrows = arrowsOnQuad({
    corners,
    dir: [0, 0, -1],
    rows: 2,
    cols: 3,
    length: 0.6,
    thickness: 0.2,
  })
  assert.equal(arrows.length, 6)
  for (const arrow of arrows) {
    close(arrow.tip[2], 0.1) // 板顶面
    close(arrow.origin[2], 0.7)
    assert.ok(arrow.tip[0] > 0 && arrow.tip[0] < 4)
    assert.ok(arrow.tip[1] > 0 && arrow.tip[1] < 3)
  }
  // 面内荷载不抬高尖端（没有法向分量）
  const inPlane = arrowsOnQuad({ corners, dir: [1, 0, 0], rows: 1, cols: 1, length: 0.5, thickness: 0.2 })
  close(inPlane[0].tip[2], 0)
})

test('forceArrow：尖端落在节点、杆身反向', () => {
  const arrow = forceArrow({ point: [0, 0, 4], dir: [0, 0, -1], length: 1.2 })
  closeVec(arrow.tip, [0, 0, 4])
  closeVec(arrow.origin, [0, 0, 5.2])
  assert.equal(forceArrow({ point: [0, 0, 4], dir: [0, 0, 0], length: 1 }), null)
  assert.equal(forceArrow({ point: [0, 0, 4], dir: [0, 0, 1], length: 0 }), null)
})

test('colorScale：端点、中点与超界夹紧', () => {
  const low = colorScale(0, 0, 1)
  const high = colorScale(1, 0, 1)
  closeVec(low, [0.12, 0.36, 0.86], 1e-6)
  closeVec(high, [0.9, 0.22, 0.18], 1e-6)
  // 超界（NaN、负值、超过 max）都不返回 NaN
  for (const value of [-10, NaN, 10, Infinity]) {
    for (const component of colorScale(value, 0, 1)) {
      assert.ok(Number.isFinite(component))
    }
  }
  closeVec(colorScale(-10, 0, 1), low, 1e-6)
  closeVec(colorScale(10, 0, 1), high, 1e-6)
  // min === max：给中间色（绿），不除零
  closeVec(colorScale(5, 5, 5), COLOR_STOPS[1], 1e-6)
  // 0.5 附近应落在绿/黄之间（蓝→绿→黄→红），红分量单调上升
  assert.ok(colorScale(0.9, 0, 1)[0] > colorScale(0.1, 0, 1)[0])
})

test('internalForceFlag：顶点数 = 2×桩号、两色分号、零内力退化', () => {
  const stations = [
    { s: 0, value: 0 },
    { s: 0.25, value: 30 },
    { s: 0.5, value: 50 },
    { s: 0.75, value: -20 },
    { s: 1, value: 0 },
  ]
  const flag = internalForceFlag({
    from: [0, 0, 4],
    to: [6, 0, 4],
    planeDir: [0, 0, 1],
    stations,
    maxOffset: 1.2,
  })
  assert.notEqual(flag, null)
  assert.equal(flag.positions.length, stations.length * 2 * 3)
  assert.equal(flag.curve.length, stations.length * 3)
  assert.equal(flag.indices.length, (stations.length - 1) * 6)
  close(flag.maxAbs, 50)
  assert.equal(flag.zero, false)

  // 基线在构件轴上；偏移点沿 planeDir，最大值处恰好 maxOffset。
  close(flag.positions[0], 0)
  close(flag.positions[3], 0) // 桩号 0 的偏移点仍在轴上
  // 每个桩号占 6 个 float（基线顶点 + 偏移顶点各 3 个）。
  const peak = 2
  close(flag.positions[peak * 6 + 0], 3)
  close(flag.positions[peak * 6 + 1], 0)
  close(flag.positions[peak * 6 + 2], 4)
  close(flag.positions[peak * 6 + 3], 3)
  close(flag.positions[peak * 6 + 5], 4 + 1.2, 1e-5)
  // 正/负号颜色：s=0.25 为正、s=0.75 为负。
  const positive = flag.colors.slice(1 * 6 + 3, 1 * 6 + 6)
  const negative = flag.colors.slice(3 * 6 + 3, 3 * 6 + 6)
  closeVec(positive, FLAG_POSITIVE_COLOR, 1e-6)
  closeVec(negative, FLAG_NEGATIVE_COLOR, 1e-6)

  // 零内力：偏移全为 0、still 有完整顶点/索引（三角退化，不是空几何）
  const zero = internalForceFlag({
    from: [0, 0, 0],
    to: [1, 0, 0],
    planeDir: [0, 0, 1],
    stations: [
      { s: 0, value: 0 },
      { s: 0.5, value: 0 },
      { s: 1, value: 0 },
    ],
    maxOffset: 1,
  })
  assert.equal(zero.zero, true)
  assert.equal(zero.positions.length, 18)
  for (let index = 0; index < zero.positions.length; index += 1) {
    assert.ok(Number.isFinite(zero.positions[index]))
  }
  close(zero.positions[5], 0, 1e-6)
  close(zero.positions[8], 0, 1e-6)

  // 少于 2 个有效桩号 → null（画不出带状图）
  assert.equal(internalForceFlag({ from: [0, 0, 0], to: [1, 0, 0], planeDir: [0, 0, 1], stations: [], maxOffset: 1 }), null)
  // 非有限值被过滤，不产生 NaN 顶点
  const dirty = internalForceFlag({
    from: [0, 0, 0],
    to: [1, 0, 0],
    planeDir: [0, 0, 1],
    stations: [
      { s: 0, value: NaN },
      { s: 0.5, value: 10 },
      { s: 1, value: 0 },
    ],
    maxOffset: 1,
  })
  assert.equal(dirty.positions.length, 12)
  for (const value of dirty.positions) assert.ok(Number.isFinite(value))
})

test('forceFlagQuads：非索引 6×(n−1)、颜色逐点对应、zero 退化重合', () => {
  // 三类旗面：两点直线、三点折线、五点正负混合。
  const cases = [
    { stations: [{ s: 0, value: 0 }, { s: 1, value: 50 }] },
    {
      stations: [
        { s: 0, value: 0 },
        { s: 0.5, value: 30 },
        { s: 1, value: 0 },
      ],
    },
    {
      stations: [
        { s: 0, value: 0 },
        { s: 0.25, value: 30 },
        { s: 0.5, value: -20 },
        { s: 0.75, value: 40 },
        { s: 1, value: 0 },
      ],
    },
  ]
  for (const { stations } of cases) {
    const n = stations.length
    const flag = internalForceFlag({
      from: [0, 0, 4],
      to: [6, 0, 4],
      planeDir: [0, 0, 1],
      stations,
      maxOffset: 1.2,
    })
    assert.notEqual(flag, null)
    const quads = forceFlagQuads(flag)
    // 每个四边形摊成 2 个三角形 = 6 个顶点，非索引。
    assert.equal(quads.positions.length, 6 * (n - 1) * 3)
    assert.equal(quads.colors.length, 6 * (n - 1) * 3)
    // 位置/颜色逐点等于 internalForceFlag 中被索引引用的那个顶点：
    // 颜色不是"按构件重算"，而是原样搬过来（基线淡、偏移端饱和）。
    for (let vertex = 0; vertex < quads.positions.length / 3; vertex += 1) {
      const source = flag.indices[vertex]
      for (let axis = 0; axis < 3; axis += 1) {
        close(quads.positions[vertex * 3 + axis], flag.positions[source * 3 + axis])
        close(quads.colors[vertex * 3 + axis], flag.colors[source * 3 + axis])
      }
    }
    // 正负两色都要出现（正暖 / 负冷），否则说明颜色映射丢了符号。
    if (stations.some((station) => station.value > 0) && stations.some((station) => station.value < 0)) {
      const hasColor = (target) => {
        for (let vertex = 0; vertex < quads.colors.length / 3; vertex += 1) {
          const offset = vertex * 3
          if (
            Math.abs(quads.colors[offset] - target[0]) < 1e-6 &&
            Math.abs(quads.colors[offset + 1] - target[1]) < 1e-6 &&
            Math.abs(quads.colors[offset + 2] - target[2]) < 1e-6
          ) {
            return true
          }
        }
        return false
      }
      assert.ok(hasColor(FLAG_POSITIVE_COLOR), '正号暖色必须出现在填充带顶点里')
      assert.ok(hasColor(FLAG_NEGATIVE_COLOR), '负号冷色必须出现在填充带顶点里')
    }
  }

  // 零内力：顶点数不减少、全部有限；同一桩号的基线/偏移点重合（相对误差 1e-12）。
  const zero = internalForceFlag({
    from: [-3, 2, 0],
    to: [5, 2, 4],
    planeDir: [0, 0, 1],
    stations: [
      { s: 0, value: 0 },
      { s: 0.5, value: 0 },
      { s: 1, value: 0 },
    ],
    maxOffset: 1,
  })
  assert.equal(zero.zero, true)
  const zeroQuads = forceFlagQuads(zero)
  assert.equal(zeroQuads.positions.length, 12 * 3)
  for (const value of zeroQuads.positions) assert.ok(Number.isFinite(value))
  const closeRel = (a, b, tolerance = 1e-12) => {
    const scale = Math.max(Math.abs(a), Math.abs(b), 1)
    assert.ok(Math.abs(a - b) <= tolerance * scale, `相对误差过大：${a} vs ${b}`)
  }
  // 每个四边形：v0/v1 是同一桩号的基线/偏移点；v4/v5 是下一桩号的两点。
  for (let quad = 0; quad < zeroQuads.positions.length / 18; quad += 1) {
    const base = quad * 18
    for (let axis = 0; axis < 3; axis += 1) {
      closeRel(zeroQuads.positions[base + axis], zeroQuads.positions[base + 3 + axis])
      closeRel(zeroQuads.positions[base + 12 + axis], zeroQuads.positions[base + 15 + axis])
    }
  }

  // 畸形输入：返回空数组，不抛。
  assert.deepEqual(forceFlagQuads(null).positions.length, 0)
  assert.deepEqual(
    forceFlagQuads({ positions: new Float32Array(9), colors: new Float32Array(6), indices: [0, 1, 2, 0, 1, 2] }).positions.length,
    0,
  )
})

test('hermiteCurvePoints：端点精确、样点数正确、无 NaN', () => {
  const points = hermiteCurvePoints([0, 0, 0], [6, 0, 0], [0, 1, 0], [0, -1, 0], 10)
  assert.equal(points.length, 11)
  closeVec(points[0], [0, 0, 0])
  closeVec(points[10], [6, 0, 0])
  for (const point of points) {
    for (const value of point) assert.ok(Number.isFinite(value))
  }
})

test('niceGridSize：随跨度增大、取整、格子数落在夹紧范围', () => {
  const small = niceGridSize(6)
  assert.ok(small.size >= 6 * 1.5)
  assert.ok(Number.isInteger(small.divisions))
  assert.ok(small.divisions >= 8 && small.divisions <= 60)
  const large = niceGridSize(120)
  assert.ok(large.size >= 120 * 1.5)
  assert.ok(large.size > small.size)
  assert.ok(large.divisions <= 60)
  // 畸形输入返回可用网格，不抛
  assert.ok(niceGridSize(NaN).size > 0)
})

test('fitDistance：视场与宽高比都装得下包围球', () => {
  const distance = fitDistance(3, 45, 1.6)
  assert.ok(distance > 3 / Math.sin((45 * Math.PI) / 180 / 2))
  // 宽屏时水平方向更宽松，竖直方向控制距离
  assert.ok(fitDistance(3, 45, 0.4) > fitDistance(3, 45, 2))
  assert.ok(Number.isFinite(fitDistance(0, 45, 1)))
})

test('modelBounds：包围盒包含板/墙角点（不只构件）', () => {
  const bounds = modelBounds({
    members: [{ from: [0, 0, 0], to: [0, 0, 4], b: 0.4, h: 0.4 }],
    plates: [
      {
        corners: [
          [3, 0, 4],
          [6, 0, 4],
          [6, 2, 4],
          [3, 2, 4],
        ],
        thickness: 0.2,
      },
    ],
  })
  assert.notEqual(bounds, null)
  // 板把 x 从 0 拉到 6、y 拉到 2；再各扩半截面（0.2）
  close(bounds.min[0], -0.2)
  close(bounds.max[0], 6.2)
  close(bounds.max[1], 2.2)
  close(bounds.center[0], 3)
  close(bounds.extent, 6.4)
  assert.ok(bounds.radius > bounds.extent / 2)
  // 空的/坏输入返回 null，而不是 +/-Infinity
  assert.equal(modelBounds({}), null)
  assert.equal(modelBounds(null), null)
})

/* ───────────────────── 支座局部三轴（ADR-0027） ───────────────────── */

/** 绕全局 Z 转 45° 的右手单位正交基。 */
const TRIAD_45 = {
  x: [Math.SQRT1_2, Math.SQRT1_2, 0],
  y: [-Math.SQRT1_2, Math.SQRT1_2, 0],
  z: [0, 0, 1],
}

test('supportAxesTriad：三支方向 = 三行、逐支长度 = 0.25 m、颜色固定', () => {
  const triad = supportAxesTriad(TRIAD_45, [1, 2, 0])
  assert.notEqual(triad, null)
  if (triad === null) return
  assert.deepEqual(triad.origin, [1, 2, 0])
  close(triad.length, SUPPORT_AXES_LENGTH)
  assert.equal(triad.arrows.length, 3)
  for (const [index, name] of ['x', 'y', 'z'].entries()) {
    const arrow = triad.arrows[index]
    assert.equal(arrow.axis, name)
    closeVec(arrow.dir, TRIAD_45[name])
    closeVec(arrow.from, [1, 2, 0])
    // 斜轴不能按投影缩短：到节点距离必须正好是 length。
    close(Math.hypot(arrow.to[0] - 1, arrow.to[1] - 2, arrow.to[2] - 0), SUPPORT_AXES_LENGTH)
    assert.equal(arrow.color, SUPPORT_AXES_COLORS[name])
  }
})

test('supportAxesTriad：三支两两正交、右手（det = +1），换长度不动方向', () => {
  const short = supportAxesTriad(TRIAD_45, [0, 0, 0], 0.5)
  assert.notEqual(short, null)
  if (short === null) return
  const dirs = short.arrows.map((arrow) => arrow.dir)
  for (const [a, b] of [
    [dirs[0], dirs[1]],
    [dirs[1], dirs[2]],
    [dirs[2], dirs[0]],
  ]) {
    close(dotOf(a, b), 0, 1e-12)
  }
  const det = dotOf(dirs[0], [
    dirs[1][1] * dirs[2][2] - dirs[1][2] * dirs[2][1],
    dirs[1][2] * dirs[2][0] - dirs[1][0] * dirs[2][2],
    dirs[1][0] * dirs[2][1] - dirs[1][1] * dirs[2][0],
  ])
  close(det, 1, 1e-12)
  for (const arrow of short.arrows) {
    close(normOf(arrow.dir), 1, 1e-12)
    close(Math.hypot(arrow.to[0] - arrow.from[0], arrow.to[1] - arrow.from[1], arrow.to[2] - arrow.from[2]), 0.5)
  }
})

test('supportAxesTriad：坏轴 / 坏节点 / 非法长度不抛异常', () => {
  // 非单位
  assert.equal(
    supportAxesTriad({ x: [2, 0, 0], y: [0, 1, 0], z: [0, 0, 1] }, [0, 0, 0]),
    null,
  )
  // 左手
  assert.equal(
    supportAxesTriad({ x: [1, 0, 0], y: [0, 0, 1], z: [0, 1, 0] }, [0, 0, 0]),
    null,
  )
  // 缺行 / NaN 坐标
  assert.equal(supportAxesTriad({ x: [1, 0, 0], y: [0, 1] }, [0, 0, 0]), null)
  assert.equal(supportAxesTriad(TRIAD_45, [0, Number.NaN, 0]), null)
  assert.equal(supportAxesTriad(null, [0, 0, 0]), null)
  // 非法长度退回默认值，而不是画出 0 长 / NaN 箭头。
  const fallback = supportAxesTriad(TRIAD_45, [0, 0, 0], 0)
  assert.notEqual(fallback, null)
  if (fallback === null) return
  close(fallback.length, SUPPORT_AXES_LENGTH)
  assert.equal(supportAxesTriad(TRIAD_45, [0, 0, 0], Number.NaN).length, SUPPORT_AXES_LENGTH)
})

test('internalForceFlag：colorSign 让所有桩号（含零点）用同一侧纯色', () => {
  const stations = [
    { s: 0, value: 40_000 },
    { s: 0.5, value: 0 },
    { s: 1, value: 0 },
  ]
  const positive = internalForceFlag({
    from: [0, 0, 0],
    to: [6, 0, 0],
    planeDir: [0, 0, 1],
    stations,
    maxOffset: 1,
    colorSign: 1,
  })
  assert.notEqual(positive, null)
  // 零点（value=0）不再按 flagColor(0)=正色，而是跟随本段符号。
  for (let index = 0; index < stations.length; index += 1) {
    const offset = index * 6 + 3
    closeVec(
      Array.from(positive.colors.slice(offset, offset + 3)),
      FLAG_POSITIVE_COLOR,
      1e-6,
    )
  }
  const negative = internalForceFlag({
    from: [0, 0, 0],
    to: [6, 0, 0],
    planeDir: [0, 0, 1],
    stations,
    maxOffset: 1,
    colorSign: -1,
  })
  for (let index = 0; index < stations.length; index += 1) {
    const offset = index * 6 + 3
    closeVec(
      Array.from(negative.colors.slice(offset, offset + 3)),
      FLAG_NEGATIVE_COLOR,
      1e-6,
    )
  }

  // 不给 colorSign：0 仍按旧口径（>=0 为正）上色，行为逐位不变。
  const legacy = internalForceFlag({ from: [0, 0, 0], to: [6, 0, 0], planeDir: [0, 0, 1], stations, maxOffset: 1 })
  closeVec(Array.from(legacy.colors.slice(0 * 6 + 3, 0 * 6 + 6)), FLAG_POSITIVE_COLOR, 1e-6)
  closeVec(Array.from(legacy.colors.slice(1 * 6 + 3, 1 * 6 + 6)), FLAG_POSITIVE_COLOR, 1e-6)
})

test('internalForceFlag：maxAbs 让分段共用同一归一化，振幅比例不失真', () => {
  const segment = [
    { s: 0.5, value: 0 },
    { s: 1, value: -10_000 },
  ]
  // 本段最大值 10k；整根构件最大值 40k（在另一段）→ 本段只应有 1/4 的最大偏移。
  const shared = internalForceFlag({
    from: [0, 0, 0],
    to: [6, 0, 0],
    planeDir: [0, 0, 1],
    stations: segment,
    maxOffset: 1.2,
    maxAbs: 40_000,
  })
  assert.notEqual(shared, null)
  assert.equal(shared.maxAbs, 40_000)
  close(shared.positions[1 * 6 + 5], -1.2 * (10_000 / 40_000), 1e-6)

  // 不传 maxAbs：仍是本段自己的最大值 → 顶到 maxOffset（旧行为）。
  const own = internalForceFlag({
    from: [0, 0, 0],
    to: [6, 0, 0],
    planeDir: [0, 0, 1],
    stations: segment,
    maxOffset: 1.2,
  })
  assert.equal(own.maxAbs, 10_000)
  close(own.positions[1 * 6 + 5], -1.2, 1e-6)

  // 顶点/索引形状不因 colorSign / maxAbs 改变。
  const quads = forceFlagQuads(shared)
  assert.equal(quads.positions.length, 6 * (segment.length - 1) * 3)
})


test('memberBasis：缺 bDir 时默认基与 SAP2000 frameAxes 同式（水平梁 w=-Y/v=+Z、竖柱 v=+X/w=+Y）', () => {
  const horizontal = memberBasis([0, 0, 0], [4, 0, 0], undefined)
  closeVec(horizontal.height, [0, 0, 1])
  closeVec(horizontal.width, [0, -1, 0])
  const vertical = memberBasis([0, 0, 0], [0, 0, 3], undefined)
  closeVec(vertical.height, [1, 0, 0])
  closeVec(vertical.width, [0, 1, 0])
  // 斜杆（3-4-5）：u=[0.6,0,0.8]，v=[-0.8,0,0.6] 指向 +Z 上方，w=u×v=[0,-1,0]。
  const diagonal = memberBasis([0, 0, 0], [2.4, 0, 3.2], undefined)
  closeVec(diagonal.height, [-0.8, 0, 0.6])
  closeVec(diagonal.width, [0, -1, 0])
  closeVec(defaultSectionWidth([0, 0, 0], [4, 0, 0]), [0, -1, 0])
  closeVec(defaultSectionWidth([0, 0, 0], [0, 0, 4]), [0, 1, 0])
})

test('memberBasis：hDir 参与定基并校正为右手基；正交化坏数据', () => {
  const basis = memberBasis([0, 0, 0], [4, 0, 0], [0, -1, 0], [0, 0, 1])
  closeVec(basis.width, [0, -1, 0])
  closeVec(basis.height, [0, 0, 1])
  // 反向 hDir：翻回右手基（w × u = [0,0,1]），不让截面上下颠倒。
  const flipped = memberBasis([0, 0, 0], [4, 0, 0], [0, -1, 0], [0, 0, -1])
  closeVec(flipped.height, [0, 0, 1])
  // 带沿轴分量的 hDir 先做 Gram–Schmidt。
  const skewed = memberBasis([0, 0, 0], [4, 0, 0], [0, -1, 0], [0.5, 0, 1])
  close(dotOf(skewed.height, skewed.axis), 0, 1e-12)
  close(dotOf(skewed.height, skewed.width), 0, 1e-12)
})

test('rotateAroundAxis：绕 X 轴转 90° 把 Y 转到 Z（右手定则）', () => {
  closeVec(rotateAroundAxis([0, 1, 0], [1, 0, 0], Math.PI / 2), [0, 0, 1])
  closeVec(rotateAroundAxis([0, 0, 1], [1, 0, 0], Math.PI / 2), [0, -1, 0])
})

test('memberSolidFrame：beta 在缺 bDir 时绕杆轴右手旋转默认 (v0, w0)', () => {
  const frame = memberSolidFrame(
    { from: [0, 0, 0], to: [4, 0, 0] },
    { beta: Math.PI / 6 },
  )
  assert.notEqual(frame, null)
  const cos = Math.cos(Math.PI / 6)
  const sin = Math.sin(Math.PI / 6)
  // 初始 v0=[0,0,1], w0=[0,-1,0]；绕 +X 转 30°：
  // v' = cos*Z + sin*(-Y) = [0, -sin, cos], w' = cos*(-Y) + sin*(-Z) = [0, -cos, -sin]
  closeVec(frame.basis.height, [0, -sin, cos], 1e-12)
  closeVec(frame.basis.width, [0, -cos, -sin], 1e-12)
  close(frame.length, 4)
})

test('memberSolidFrame：派生 bDir 已含 beta，再传 beta 也不重复旋转', () => {
  const frame = memberSolidFrame(
    { from: [0, 0, 0], to: [4, 0, 0], bDir: [0, Math.cos(0.3), Math.sin(0.3)] },
    { beta: 0.3 },
  )
  close(frame.basis.width[1], Math.cos(0.3), 1e-12)
  close(frame.basis.width[2], Math.sin(0.3), 1e-12)
})

test('memberSolidFrame：i/j 全局偏移只挪端面，不整体平移', () => {
  const frame = memberSolidFrame(
    { from: [0, 0, 0], to: [4, 0, 0], bDir: [0, 1, 0] },
    { offsetI: [0.25, 0, 0], offsetJ: [-0.1, 0.2, -0.3] },
  )
  closeVec(frame.from, [0.25, 0, 0])
  closeVec(frame.to, [3.9, 0.2, -0.3])
  closeVec(frame.center, [2.075, 0.1, -0.15])
  close(frame.length, Math.hypot(3.65, 0.2, -0.3))
  closeVec(frame.offsetI, [0.25, 0, 0])
  closeVec(frame.offsetJ, [-0.1, 0.2, -0.3])
  // 端部偏移改变轴向：截面宽向要重新对轴正交化。
  close(dotOf(frame.basis.width, frame.basis.axis), 0, 1e-12)
  close(normOf(frame.basis.width), 1, 1e-12)
})

test('sectionEndOffsets：文档 offsets 优先于派生 offI/offJ，坏向量不吞掉兜底', () => {
  assert.deepEqual(
    sectionEndOffsets(
      { offI: [9, 9, 9], offJ: [8, 8, 8] },
      { offsets: { i: [0.1, 0, 0], j: [0, 0.2, 0] } },
    ),
    { i: [0.1, 0, 0], j: [0, 0.2, 0] },
  )
  assert.deepEqual(sectionEndOffsets({ offI: [0.3, 0, 0] }, undefined), {
    i: [0.3, 0, 0],
    j: [0, 0, 0],
  })
  assert.deepEqual(sectionEndOffsets({}, { offsets: { i: [Number.NaN, 0, 0] } }), {
    i: [0, 0, 0],
    j: [0, 0, 0],
  })
  assert.deepEqual(sectionEndOffsets(null, null), { i: [0, 0, 0], j: [0, 0, 0] })
})

test('sectionEndFlags：只有整根构件的首末段吃 i/j 偏移', () => {
  const document = { joints: [{ id: 1, coords: [0, 0, 0] }, { id: 2, coords: [4, 0, 0] }] }
  const documentMember = { id: 7, kind: 'frame', joints: [1, 2] }
  const first = { from: [0, 0, 0], to: [2, 0, 0] }
  const middle = { from: [1, 0, 0], to: [3, 0, 0] }
  const last = { from: [2, 0, 0], to: [4, 0, 0] }
  assert.deepEqual(sectionEndFlags(first, documentMember, document), { i: true, j: false })
  assert.deepEqual(sectionEndFlags(middle, documentMember, document), { i: false, j: false })
  assert.deepEqual(sectionEndFlags(last, documentMember, document), { i: false, j: true })
  assert.deepEqual(sectionEndFlags(first, undefined, document), { i: true, j: true })
})

test('sectionSize：非矩形按形状公式给名义宽高（圆 / 圆管 / T / 角钢 / Z / 多边形）', () => {
  const sections = [
    { id: 1, shape: 'circle', params: { d: 0.4 } },
    { id: 2, shape: 'ring', params: { d: 0.5, t: 0.02 } },
    { id: 3, shape: 'tee', params: { bf: 0.2, tf: 0.015, h: 0.3, tw: 0.01 } },
    { id: 4, shape: 'angle', params: { a: 0.1, b: 0.08, t: 0.01 } },
    { id: 5, shape: 'zed', params: { h: 0.3, b: 0.1, tw: 0.008, tf: 0.012 } },
    { id: 6, shape: 'polygon', params: {}, outline: [[0, 0], [2, 0], [2, 3], [0, 3]] },
  ]
  assert.deepEqual(sectionSize({ sectionId: 1 }, sections), { b: 0.4, h: 0.4, source: 'section' })
  assert.deepEqual(sectionSize({ sectionId: 2 }, sections), { b: 0.5, h: 0.5, source: 'section' })
  assert.deepEqual(sectionSize({ sectionId: 3 }, sections), { b: 0.2, h: 0.3, source: 'section' })
  assert.deepEqual(sectionSize({ sectionId: 4 }, sections), { b: 0.08, h: 0.1, source: 'section' })
  assert.deepEqual(sectionSize({ sectionId: 5 }, sections), { b: 0.192, h: 0.3, source: 'section' })
  assert.deepEqual(sectionSize({ sectionId: 6 }, sections), { b: 2, h: 3, source: 'section' })
  // 显式 properties（无几何）仍走名称 / 兜底，不伪造尺寸。
  assert.deepEqual(sectionSize({ sectionId: 7, section: '300x600' }, []), {
    b: 0.3,
    h: 0.6,
    source: 'name',
  })
})


test('arrowLineSegments：箭头 = 杆 + 四支倒刺的线段，且全部落在箭头包围盒内', () => {
  const arrow = forceArrow({ point: [2, 3, 4], dir: [1, 0, 0], length: 0.8 })
  const segments = arrowLineSegments(arrow)
  assert.equal(segments.length, 5, '1 根杆 + 4 支倒刺')
  for (const [from, to] of segments) {
    assert.equal(from.length, 3)
    assert.equal(to.length, 3)
    for (const value of [...from, ...to]) assert.equal(Number.isFinite(value), true)
    // 线段必须落在箭头起点 → 尖端之间（倒刺最多向两侧膨出 radius）。
    const low = arrow.origin[0] - 1e-9
    const high = arrow.tip[0] + 1e-9
    assert.ok(from[0] >= low && from[0] <= high)
    assert.ok(to[0] >= low && to[0] <= high)
  }
  // 杆从 origin 到尖端前 headLength，方向与箭头一致。
  assert.deepEqual(segments[0][0], arrow.origin)
  assert.ok(segments[0][1][0] < arrow.tip[0], '杆不越过尖端')
})

test('arrowLineSegments：坏输入返回空数组，不抛异常', () => {
  for (const bad of [null, {}, { origin: [0, 0, 0], direction: [0, 0, 0], length: 1 }]) {
    assert.deepEqual(arrowLineSegments(bad), [])
  }
})


test('plateFlat / plateSolid：三角面（3 角点）也能画平面与有厚度的棱柱（P339 面实体）', () => {
  const triangle = [
    [0, 0, 0],
    [2, 0, 0],
    [0, 2, 0],
  ]
  const axes = plateAxes(triangle)
  closeVec(axes.w, [0, 0, 1])

  const flat = plateFlat(triangle)
  assert.notEqual(flat, null)
  assert.equal(flat.positions.length, 9, '3 个角点原样进平面')
  assert.equal(flat.indices.length, 3, '一个三角形')
  assert.equal(flat.thickness, 0, '填充面零厚度')
  close(flat.area, 2)

  const solid = plateSolid(triangle, 0.3)
  assert.notEqual(solid, null)
  assert.equal(solid.positions.length, 18, '上下两层共 6 个顶点')
  assert.equal(solid.indices.length, 24, '上下各 1 + 3 个侧面 × 2 = 8 个三角形')
  for (const index of solid.indices) assert.ok(index < 6)
})
