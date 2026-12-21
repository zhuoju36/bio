/**
 * 线框（点线）纯几何的单元测试（node --test，无 DOM、无 three）。
 *
 * 这些断言钉住的是**决策点**：顶点数 = 2×构件数、颜色数组与顶点一一对应、
 * 选中颜色确实不同、板轮廓按角点数闭合、空/坏输入不抛。真实外观与 draw
 * call 由视口 + 截图验收，不在这里冒充。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { colorScale } from './geometry.js'
import {
  WIRE_LINE_PICK_PIXELS,
  WIRE_NODE_PICK_PIXELS,
  WIRE_STYLE,
  curveSegments,
  pickThreshold,
  polylineSegments,
  wireMemberGeometry,
  wireNodeGeometry,
  wirePickThresholds,
  wirePlateOutlineGeometry,
  wireSupportGeometry,
  worldPerPixel,
  writeWireMemberColors,
  writeWirePlateColors,
} from './wire.js'

const close = (actual, expected, tolerance = 1e-9) =>
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `期望 ${expected}，实际 ${actual}（容差 ${tolerance}）`,
  )

/**
 * 顶点色存在 `Float32Array` 里，0.195 会变成 0.19499999…；颜色比较按
 * 1e-6 容差，而不是拿浮点值做严格相等（那不是"颜色不同"该表达的语义）。
 */
const sameColor = (actual, expected, tolerance = 1e-6) => {
  if (actual.length !== expected.length) return false
  for (let index = 0; index < expected.length; index += 1) {
    if (Math.abs(actual[index] - expected[index]) > tolerance) return false
  }
  return true
}

const assertColor = (actual, expected, message) =>
  assert.ok(sameColor(actual, expected), `${message ?? '颜色不匹配'}：实际 ${[...actual]}`)

/** 三根构件：两根一维（frame）+ 一根二维（surface）；线框只取端点，尺寸无关。 */
const MEMBERS = [
  { id: 1, from: [0, 0, 0], to: [0, 0, 3], kind: 'frame' },
  { id: 2, from: [0, 0, 3], to: [4, 0, 3], kind: 'surface' },
  { id: 3, from: [4, 0, 0], to: [4, 0, 3], kind: 'frame' },
]

test('wireMemberGeometry：n 根构件 → 顶点数 2n、颜色长度 2n、ids 对齐', () => {
  const built = wireMemberGeometry(MEMBERS)
  assert.equal(built.count, 3)
  assert.equal(built.positions.length, 3 * 2 * 3, '顶点数必须是 2n')
  assert.equal(built.colors.length, 3 * 2 * 3, '每个顶点 3 个颜色分量')
  assert.equal(built.ids.length, 3)
  assert.equal(built.skipped, 0)

  // 第 i 根构件的两个顶点：from 在 2i、to 在 2i+1。
  assert.deepEqual([...built.positions.slice(0, 6)], [0, 0, 0, 0, 0, 3])
  assert.deepEqual([...built.positions.slice(6, 12)], [0, 0, 3, 4, 0, 3])
  assert.deepEqual([...built.ids], [1, 2, 3])
})

test('wireMemberGeometry：按维度分色（frame / surface），颜色数组逐顶点成对', () => {
  const built = wireMemberGeometry(MEMBERS)
  const colorAt = (vertex) => [...built.colors.slice(vertex * 3, vertex * 3 + 3)]
  // 顶点 0/1 是 frame、2/3 是 surface：不同色，但同一根构件两端同色。
  assert.ok(!sameColor(colorAt(0), colorAt(2)), '框架与面必须不同色')
  assertColor(colorAt(0), colorAt(1), '同一根构件两端同色')
  assertColor(colorAt(2), colorAt(3), '同一根构件两端同色')
  assertColor(colorAt(0), WIRE_STYLE.frame, 'frame 用框架色')
  assertColor(colorAt(2), WIRE_STYLE.plate, 'surface 用面轮廓色')
})

test('wireMemberGeometry：选中构件用青色，与普通构件不同', () => {
  const built = wireMemberGeometry(MEMBERS, { selectedId: 2 })
  const colorAt = (vertex) => [...built.colors.slice(vertex * 3, vertex * 3 + 3)]
  assertColor(colorAt(2), WIRE_STYLE.selected, '第 2 根构件的起点应为选中色')
  assertColor(colorAt(3), WIRE_STYLE.selected)
  assert.ok(!sameColor(colorAt(0), WIRE_STYLE.selected), '未选中的构件不能变青')
})

test('wireMemberGeometry：未激活构件压暗；kindOf 可覆盖维度判定', () => {
  const inactive = wireMemberGeometry(MEMBERS, { inactiveIds: [1, 3] })
  const colorAt = (built, vertex) => [...built.colors.slice(vertex * 3, vertex * 3 + 3)]
  assertColor(colorAt(inactive, 0), WIRE_STYLE.inactive, '未激活构件应压暗')
  assertColor(colorAt(inactive, 2), WIRE_STYLE.plate)

  // 没有 kind 字段时默认按 frame；kindOf 从文档成员推断时按返回值上色。
  const noKind = MEMBERS.map(({ id, from, to }) => ({ id, from, to }))
  const guessed = wireMemberGeometry(noKind, { kindOf: (member) => (member.id === 1 ? 'surface' : 'frame') })
  assertColor(colorAt(guessed, 0), WIRE_STYLE.plate)
  assertColor(colorAt(guessed, 2), WIRE_STYLE.frame)
})

test('wireMemberGeometry：云图颜色优先于维度分色（构件级标量）', () => {
  const cloud = { map: new Map([[1, 0], [2, 1]]), min: 0, max: 1 }
  const built = wireMemberGeometry(MEMBERS, { cloud })
  const colorAt = (vertex) => [...built.colors.slice(vertex * 3, vertex * 3 + 3)]
  assertColor(colorAt(0), colorAt(1), '构件级标量两端同色')
  assert.ok(!sameColor(colorAt(0), colorAt(2)))
  assert.ok(!sameColor(colorAt(0), WIRE_STYLE.frame))
})

test('wireMemberGeometry：两端数值 → 两个顶点不同色（沿长度渐变）', () => {
  const cloud = { map: new Map([[1, [0, 1]]]), min: 0, max: 1 }
  const built = wireMemberGeometry(MEMBERS, { cloud })
  const colorAt = (vertex) => [...built.colors.slice(vertex * 3, vertex * 3 + 3)]
  assert.ok(!sameColor(colorAt(0), colorAt(1)), '两端值不同时必须逐顶点渐变')
})

test('wireMemberGeometry：空数组 / 畸形构件 → 空数组且 skipped 计数，不抛', () => {
  for (const input of [[], null, undefined, [null, { from: [0, 0, 0] }, { from: [0, 0, 0], to: [0, 0, 0] }]]) {
    const built = wireMemberGeometry(input)
    assert.equal(built.count, 0)
    assert.equal(built.positions.length, 0)
    assert.equal(built.colors.length, 0)
    assert.equal(built.ids.length, 0)
  }
  const malformed = wireMemberGeometry([
    { id: 1, from: [0, 0, 0], to: [1, 0, 0] },
    { id: 2, from: [0, 0, 0], to: [Number.NaN, 0, 0] },
    { id: 3, from: [0, 0, 0], to: [0, 0, 0] },
  ])
  assert.equal(malformed.count, 1)
  assert.equal(malformed.skipped, 2)
})

test('wireMemberGeometry：1 万构件仍是一个批次的紧凑数组（顶点 2n）', () => {
  const members = Array.from({ length: 10000 }, (_, index) => ({
    id: index + 1,
    from: [index, 0, 0],
    to: [index, 0, 3],
    kind: 'frame',
  }))
  const built = wireMemberGeometry(members)
  assert.equal(built.count, 10000)
  assert.equal(built.positions instanceof Float32Array, true, '必须是紧凑 Float32Array，不是对象数组')
  assert.equal(built.colors instanceof Float32Array, true)
  assert.equal(built.positions.length, 10000 * 2 * 3, '1 万构件 = 2 万顶点 × 3 分量')
  assert.equal(built.colors.length, 10000 * 2 * 3)
  assert.equal(built.ids.length, 10000)
  assert.equal(built.skipped, 0)
})

test('writeWireMemberColors：就地改写同一份数组，选中切换不新增数组', () => {
  const built = wireMemberGeometry(MEMBERS)
  const before = built.colors
  // 与建几何时同一份构件数组：顶点顺序必须一致，否则高亮会串到别的构件。
  const written = writeWireMemberColors(before, MEMBERS, { selectedId: 2 })
  assert.equal(written, 3)
  assert.equal(built.colors, before, '必须写回同一个 Float32Array（不重建几何）')
  assertColor([...before.slice(6, 9)], WIRE_STYLE.selected)
  // 取消选中后回到普通色。
  writeWireMemberColors(before, MEMBERS, { selectedId: null })
  assertColor([...before.slice(6, 9)], WIRE_STYLE.plate)
  // 非法目标不抛。
  assert.equal(writeWireMemberColors(null, MEMBERS), 0)
  assert.equal(writeWireMemberColors([], MEMBERS), 0)
})

test('writeWireMemberColors：多选高亮后恢复原色（不串色）', () => {
  const original = wireMemberGeometry(MEMBERS).colors.slice()
  const target = wireMemberGeometry(MEMBERS).colors

  // 多选 {1,3}：两根都高亮，中间那根仍是普通色。
  const written = writeWireMemberColors(target, MEMBERS, { selectedIds: new Set([1, 3]) })
  assert.equal(written, 3)
  assertColor([...target.slice(0, 3)], WIRE_STYLE.selected, '构件 1 高亮')
  assertColor([...target.slice(6, 9)], WIRE_STYLE.plate, '构件 2 不串色')
  assertColor([...target.slice(12, 15)], WIRE_STYLE.selected, '构件 3 高亮')

  // 集合换成 {2}：1、3 必须**恢复原色**，不能留着上一次的选中色。
  writeWireMemberColors(target, MEMBERS, { selectedIds: new Set([2]) })
  assertColor([...target.slice(0, 3)], WIRE_STYLE.frame, '构件 1 恢复框架色')
  assertColor([...target.slice(6, 9)], WIRE_STYLE.selected, '构件 2 高亮')
  assertColor([...target.slice(12, 15)], WIRE_STYLE.frame, '构件 3 恢复框架色')

  // 取消全部选中：与建几何时逐字节一致。
  writeWireMemberColors(target, MEMBERS, { selectedIds: new Set() })
  assert.deepEqual([...target], [...original], '清空选中后颜色必须回到原值')
})

test('writeWireMemberColors：selectedIds 优先于旧 selectedId（不残留单选高亮）', () => {
  const target = wireMemberGeometry(MEMBERS).colors
  // 模拟 "上一次 options 里留着 selectedId=1，本次给多选集合 {3}"。
  writeWireMemberColors(target, MEMBERS, { selectedId: 1 })
  assertColor([...target.slice(0, 3)], WIRE_STYLE.selected)
  writeWireMemberColors(target, MEMBERS, { selectedId: 1, selectedIds: new Set([3]) })
  assertColor([...target.slice(0, 3)], WIRE_STYLE.frame, '集合优先，旧的 1 必须恢复')
  assertColor([...target.slice(12, 15)], WIRE_STYLE.selected, '新集合里的 3 高亮')
})

test('wirePlateOutlineGeometry：selectedIds 支持多块板同时高亮', () => {
  const plates = [
    { id: 1, corners: [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]] },
    { id: 2, corners: [[2, 0, 0], [3, 0, 0], [3, 1, 0], [2, 1, 0]] },
    { id: 3, corners: [[4, 0, 0], [5, 0, 0], [5, 1, 0], [4, 1, 0]] },
  ]
  const built = wirePlateOutlineGeometry(plates, { selectedIds: [1, 3] })
  assertColor([...built.colors.slice(0, 3)], WIRE_STYLE.plateSelected, '板 1 高亮')
  assertColor([...built.colors.slice(12, 15)], WIRE_STYLE.plate, '板 2 不串色')
  assertColor([...built.colors.slice(24, 27)], WIRE_STYLE.plateSelected, '板 3 高亮')
})

test('wirePlateOutlineGeometry：只导荷面固定灰色；选中 / 未激活仍优先，组色不覆盖', () => {
  const plates = [
    { id: 1, loadOnly: true, corners: [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]] },
    { id: 2, corners: [[2, 0, 0], [3, 0, 0], [3, 1, 0], [2, 1, 0]] },
  ]
  const base = wirePlateOutlineGeometry(plates)
  assertColor([...base.colors.slice(0, 3)], WIRE_STYLE.loadOnly, '只导荷面默认灰色')
  assertColor([...base.colors.slice(12, 15)], WIRE_STYLE.plate, '普通面仍用板色')
  assert.ok(!sameColor(WIRE_STYLE.loadOnly, WIRE_STYLE.plate), '灰色必须区别于板色')

  const grouped = wirePlateOutlineGeometry(plates, {
    groupColors: new Map([[1, [1, 0, 0]]]),
  })
  assertColor([...grouped.colors.slice(0, 3)], WIRE_STYLE.loadOnly, '组色不覆盖只导荷灰')

  const selected = wirePlateOutlineGeometry(plates, { selectedIds: [1] })
  assertColor([...selected.colors.slice(0, 3)], WIRE_STYLE.plateSelected, '选中高亮优先')

  const inactive = wirePlateOutlineGeometry(plates, { inactiveIds: [1] })
  assertColor([...inactive.colors.slice(0, 3)], WIRE_STYLE.inactive, '未激活压暗优先')
})

test('wireNodeGeometry：每个节点一个顶点；选中节点更亮', () => {
  const nodes = [
    { id: 1, coords: [0, 0, 0] },
    { id: 2, coords: [0, 0, 3] },
    { id: 3, coords: [4, 0, 3] },
  ]
  const built = wireNodeGeometry(nodes)
  assert.equal(built.count, 3)
  assert.equal(built.positions.length, 9)
  assert.equal(built.colors.length, 9)
  assert.deepEqual([...built.ids], [1, 2, 3])
  assert.deepEqual([...built.positions.slice(3, 6)], [0, 0, 3])

  const selected = wireNodeGeometry(nodes, { selectedIds: [2] })
  assertColor([...selected.colors.slice(3, 6)], WIRE_STYLE.nodeSelected, '选中节点应为高亮色')
  assert.ok(
    !sameColor([...selected.colors.slice(0, 3)], [...selected.colors.slice(3, 6)]),
    '选中节点与普通节点必须不同色',
  )
  // 空/坏输入不抛。
  const empty = wireNodeGeometry([null, { id: 1, coords: [0, 0, Number.NaN] }])
  assert.equal(empty.count, 0)
  assert.equal(empty.positions.length, 0)
})

test('wirePlateOutlineGeometry：矩形板外轮廓点数 = 角点数（4），四段闭合', () => {
  const plate = {
    id: 9,
    corners: [
      [0, 0, 3],
      [4, 0, 3],
      [4, 3, 3],
      [0, 3, 3],
    ],
  }
  const built = wirePlateOutlineGeometry([plate])
  assert.equal(built.plateCount, 1)
  assert.equal(built.positions.length / 3, 4, '矩形板必须只有 4 个轮廓点')
  assert.equal(built.indices.length, 8, '闭合轮廓 = 4 段 × 2 个索引')
  assert.deepEqual([...built.indices], [0, 1, 1, 2, 2, 3, 3, 0])
  assert.deepEqual([...built.segmentIds], [9, 9, 9, 9])

  // 选中板 → 轮廓变青。
  const selected = wirePlateOutlineGeometry([plate], { selectedId: 9 })
  assertColor([...selected.colors.slice(0, 3)], WIRE_STYLE.plateSelected, '选中板轮廓应变青')

  // 空 / 坏角点不抛。
  assert.equal(wirePlateOutlineGeometry([]).plateCount, 0)
  const bad = wirePlateOutlineGeometry([{ id: 1, corners: [[0, 0, 0]] }, { corners: null }])
  assert.equal(bad.plateCount, 0)
  assert.equal(bad.skipped, 2)
})

test('wireSupportGeometry：每处支座 6 段线（小方块 + 两条斜腿），坏节点跳过', () => {
  const coords = new Map([
    [1, [0, 0, 0]],
    [2, [3, 0, 0]],
  ])
  const built = wireSupportGeometry([{ joint: 1 }, { joint: 2 }, { joint: 99 }], coords, 0.4)
  assert.equal(built.count, 12, '2 处支座 × 6 段')
  assert.equal(built.positions.length, 12 * 6)
  assert.equal(built.skipped, 1)
  // 空/坏输入不抛。
  assert.equal(wireSupportGeometry(null, coords, 0.4).count, 0)
  assert.equal(wireSupportGeometry([{ joint: 1 }], null, 0.4).count, 0)
})

test('wireSupportGeometry：四棱锥基座高 = 底面半对角线（斜边与底面 45°）', () => {
  const coords = new Map([[1, [0, 0, 0]]])
  const built = wireSupportGeometry([{ joint: 1 }], coords, 0.4)
  const half = 0.4 * 0.5 * 0.5
  const expectedHeight = half * Math.SQRT2
  const baseZ = built.positions[2]
  assert.ok(Math.abs(baseZ + expectedHeight) < 1e-6, '基座高度 = 半对角线')
  const horizontal = Math.hypot(built.positions[0], built.positions[1])
  const angle = Math.atan2(-baseZ, horizontal)
  assert.ok(Math.abs(angle - Math.PI / 4) < 1e-6, '斜边与底面夹角为 45°')
  assert.ok(expectedHeight < 0.4 * 1.2, '比旧塔高 1.2u 更矮')
})

test('wireSupportGeometry：逐自由度符号（箭头 / 圆弧 / 锯齿）随掩码变化', () => {
  const coords = new Map([[1, [0, 0, 0]]])
  // 基线 6 段（小方块 4 + 斜腿 2）；没有 fixed / springs 的畸形支座仍然只画基座。
  const legacy = wireSupportGeometry([{ joint: 1 }], coords, 0.4)
  assert.equal(legacy.count, 6)
  assert.deepEqual(legacy.symbols, { translation: 0, rotation: 0, spring: 0 })

  // 仅 UZ：+1 支直箭头 +1 段端挡 = 8 段；没有转动环。
  const uz = wireSupportGeometry([{ joint: 1, support: { fixed: 0b000100 } }], coords, 0.4)
  assert.equal(uz.count, 8)
  assert.deepEqual(uz.symbols, { translation: 1, rotation: 0, spring: 0 })
  // 箭头朝下：存在低于节点 −unit 的顶点。
  const zValues = []
  for (let index = 2; index < uz.positions.length; index += 3) zValues.push(uz.positions[index])
  assert.ok(Math.min(...zValues) < -0.4 * 0.9, 'UZ 箭头应指向 −z')

  // 全固定：3 支箭头 ×2 段 + 3 个环 ×24 段（22 弧 + 2 箭头）= 6 + 6 + 72。
  const fixed = wireSupportGeometry([{ joint: 1, support: { fixed: 0b111111 } }], coords, 0.4)
  assert.equal(fixed.count, 6 + 3 * 2 + 3 * 24)
  assert.deepEqual(fixed.symbols, { translation: 3, rotation: 3, spring: 0 })

  // 弹簧：固定 0 + 一个正刚度 = 基座 6 + 锯齿 8 段。
  const spring = wireSupportGeometry(
    [{ joint: 1, support: { fixed: 0, springs: [0, 0, 1e6, 0, 0, 0] } }],
    coords,
    0.4,
  )
  assert.equal(spring.count, 14)
  assert.deepEqual(spring.symbols, { translation: 0, rotation: 0, spring: 1 })
  // 锯齿颜色来自 WIRE_STYLE.spring，与轴色不同。
  assertColor([...spring.colors.slice(spring.colors.length - 3)], WIRE_STYLE.spring)
})

test('polylineSegments / curveSegments：折线 → 线段对，非法输入跳过', () => {
  const polyline = [
    [0, 0, 0],
    [1, 0, 0],
    [2, 0, 0],
  ]
  const segments = polylineSegments([polyline])
  assert.equal(segments.length, 2 * 2 * 3, '2 段 × 2 顶点 × 3 分量')
  assert.deepEqual([...segments.slice(0, 6)], [0, 0, 0, 1, 0, 0])
  assert.deepEqual([...segments.slice(6, 12)], [1, 0, 0, 2, 0, 0])
  assert.equal(polylineSegments(null).length, 0)
  assert.equal(polylineSegments([[0, 1]]).length, 0, '只有一个点的折线画不出线段')

  const curve = new Float32Array([0, 0, 0, 1, 0, 0, 2, 0, 0])
  const curveSegs = curveSegments([curve])
  assert.equal(curveSegs.length, 12)
  assert.equal(curveSegments([null, []]).length, 0)
})

test('worldPerPixel / pickThreshold：屏幕像素 → 世界单位随距离线性增长', () => {
  const near = worldPerPixel(10, 45, 800)
  const far = worldPerPixel(20, 45, 800)
  close(far, near * 2, 1e-12)
  // 45° 视场、800px 高、10m 处：1px ≈ 2*10*tan(22.5°)/800
  close(worldPerPixel(10, 45, 800), (2 * 10 * Math.tan(Math.PI / 8)) / 800, 1e-12)
  // 非法输入返回 0 而不是 NaN。
  assert.equal(worldPerPixel(Number.NaN, Number.NaN, 0), 0)
  close(pickThreshold(6, 10, 45, 800), 6 * worldPerPixel(10, 45, 800), 1e-12)
})

test('wirePickThresholds：节点阈值大于线段阈值（节点优先），默认 6px / 9px', () => {
  const thresholds = wirePickThresholds({ distance: 10, fovDeg: 45, viewportHeightPixels: 800 })
  assert.ok(thresholds.node > thresholds.line, '节点阈值必须略大，否则节点抢不过线段')
  close(thresholds.line, pickThreshold(WIRE_LINE_PICK_PIXELS, 10, 45, 800), 1e-12)
  close(thresholds.node, pickThreshold(WIRE_NODE_PICK_PIXELS, 10, 45, 800), 1e-12)
  // 自定义像素也认。
  const custom = wirePickThresholds({
    distance: 10,
    fovDeg: 45,
    viewportHeightPixels: 800,
    linePixels: 3,
    nodePixels: 12,
  })
  close(custom.line, pickThreshold(3, 10, 45, 800), 1e-12)
  close(custom.node, pickThreshold(12, 10, 45, 800), 1e-12)
  // 畸形输入不抛。
  const broken = wirePickThresholds(null)
  assert.equal(broken.line, 0)
  assert.equal(broken.node, 0)
})

test('按组着色：组色覆盖维度默认色，但不覆盖选中 / 未激活 / 云图', () => {
  const members = [
    { id: 1, from: [0, 0, 0], to: [1, 0, 0], kind: 'frame' },
    { id: 2, from: [0, 1, 0], to: [1, 1, 0], kind: 'frame' },
    { id: 3, from: [0, 2, 0], to: [1, 2, 0], kind: 'frame' },
  ]
  const groupColors = new Map([[1, [1, 0, 0]], [2, [0, 1, 0]]])
  const built = wireMemberGeometry(members, {
    groupColors,
    selectedId: 2,
    inactiveIds: [3],
  })
  // 第 1 根用组色；第 2 根被选中 → 选中色（组色不盖选中）；第 3 根未激活。
  assertColor(built.colors.slice(0, 3), [1, 0, 0], '组色')
  assertColor(built.colors.slice(6, 9), WIRE_STYLE.selected, '选中优先于组色')
  assertColor(built.colors.slice(12, 15), WIRE_STYLE.inactive, '未激活优先于组色')

  // 云图优先于组色：结果视图里组色不参与（视口也不传 groupColors），
  // 但即便传了，也应以云图为准 —— "红 = 应力"不能被组色改写。
  const cloudy = wireMemberGeometry(members.slice(0, 1), {
    groupColors,
    cloud: { map: new Map([[1, 0.5]]), min: 0, max: 1 },
  })
  assertColor(cloudy.colors.slice(0, 3), colorScale(0.5, 0, 1), '云图优先于组色')

  // 没有映射的构件仍是维度默认色。
  const plain = wireMemberGeometry([members[0]], {})
  assertColor(plain.colors.slice(0, 3), WIRE_STYLE.frame, '无组色用维度默认色')
})

test('wirePlateOutlineGeometry：三角面 3 个角点 / 三条边，与四角面混排时索引与顶点数正确', () => {
  const built = wirePlateOutlineGeometry([
    {
      id: 5,
      corners: [
        [0, 0, 0],
        [4, 0, 0],
        [4, 3, 0],
      ],
    },
    {
      id: 6,
      corners: [
        [0, 0, 0],
        [5, 0, 0],
        [5, 4, 0],
        [0, 4, 0],
      ],
    },
  ])
  assert.equal(built.plateCount, 2)
  assert.equal(built.skipped, 0)
  assert.equal(built.positions.length, 21, '3 + 4 个顶点 × 3 个分量')
  assert.equal(built.indices.length, 14, '(3 + 4) 条边 × 2 个索引')
  assert.deepEqual([...built.segmentIds], [5, 5, 5, 6, 6, 6, 6])
  assert.equal(built.indices[0], 0)
  assert.equal(built.indices[4], 2)
  assert.equal(built.indices[5], 0, '三角面最后一条边回到第 0 个顶点')
  assert.equal(built.indices[6], 3, '第二块板的第一个顶点从累计顶点数开始')
})

test('writeWirePlateColors：就地改色结果与 fresh wirePlateOutlineGeometry 的 colors 相等', () => {
  const plates = [
    {
      id: 1,
      corners: [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]],
    },
    {
      id: 2,
      corners: [[2, 0, 0], [3, 0, 0], [3, 1, 0]],
    },
    {
      id: 3,
      corners: [[4, 0, 0], [5, 0, 0], [5, 1, 0], [4, 1, 0]],
      inactive: true,
    },
    { id: 99, corners: [[0, 0, 0], [1, 0, 0]] }, // 坏板：两角点，跳过
    { id: 98, corners: [[0, 0, 0], [Number.NaN, 0, 0], [1, 1, 0]] }, // NaN 角点，跳过
    {
      id: 4,
      corners: [[6, 0, 0], [7, 0, 0], [7, 1, 0], [6, 1, 0]],
    },
    {
      id: 5,
      corners: [[8, 0, 0], [9, 0, 0], [9, 1, 0]],
    },
  ]
  const groupColors = new Map([
    [1, [1, 0, 0]],
    [4, [0, 1, 0]],
    [5, [0, 0, 1]],
  ])
  const cases = [
    { label: '未选', options: {} },
    { label: '单选旧口径', options: { selectedId: 2 } },
    { label: '多选', options: { selectedIds: new Set([1, 4, 5]) } },
    { label: '集合优先于旧 selectedId', options: { selectedId: 1, selectedIds: new Set([2]) } },
    { label: '选中但未激活 → 未激活色', options: { selectedIds: new Set([3]) } },
    { label: '未激活列表 + 分组色', options: { inactiveIds: [1, 3], groupColors } },
    { label: '选中/未激活/组色混合', options: { selectedIds: new Set([2]), inactiveIds: [5], groupColors } },
    { label: '全部取消选中恢复', options: { selectedIds: new Set(), groupColors } },
  ]
  const freshBase = wirePlateOutlineGeometry(plates)
  const target = freshBase.colors.slice()
  for (const { label, options } of cases) {
    const expected = wirePlateOutlineGeometry(plates, options)
    // 先把整份数组写成哨兵值，确保每一块板（含 3/4 角点混排）都被重写。
    target.fill(9)
    const written = writeWirePlateColors(target, plates, options)
    assert.equal(written, expected.plateCount, `${label}：写入板数`)
    assert.deepEqual([...target], [...expected.colors], `${label}：就地颜色必须与新建批次相等`)
  }
  // 三角面只占 3 个顶点、四角面占 4 个：逐块颜色都取到自己的 id。
  const selectedTri = wirePlateOutlineGeometry(plates, { selectedIds: new Set([2]) })
  assertColor([...selectedTri.colors.slice(12, 15)], WIRE_STYLE.plateSelected, '三角板第 1 个顶点为选中色')
  assertColor([...selectedTri.colors.slice(18, 21)], WIRE_STYLE.plateSelected, '三角板第 3 个顶点为选中色')
  assertColor([...selectedTri.colors.slice(21, 24)], WIRE_STYLE.inactive, '四角未激活板第 1 个顶点为未激活色')
  assertColor([...selectedTri.colors.slice(30, 33)], WIRE_STYLE.inactive, '四角未激活板第 4 个顶点为未激活色')
  // 非法目标不抛，返回 0。
  assert.equal(writeWirePlateColors(null, plates), 0)
  assert.equal(writeWirePlateColors([], plates), 0)
  // 目标容量不足时只写放得下的整块板，不越界、不抛。
  const tiny = new Float32Array(12)
  assert.equal(writeWirePlateColors(tiny, plates, { selectedIds: new Set([1]) }), 1)
  assert.equal(tiny.length, 12)
})

test('writeWirePlateColors：同一数组反复选中/取消/分组切换不重建，颜色始终与 fresh 一致', () => {
  const plates = Array.from({ length: 12 }, (_, index) => ({
    id: index + 1,
    corners:
      index % 2 === 0
        ? [[index, 0, 0], [index + 1, 0, 0], [index + 1, 1, 0], [index, 1, 0]]
        : [[index, 0, 0], [index + 1, 0, 0], [index + 1, 1, 0]],
  }))
  const target = wirePlateOutlineGeometry(plates).colors
  const groupColors = new Map([[2, [0.5, 0.25, 0.125]], [7, [0.1, 0.2, 0.3]]])
  const options = { inactiveIds: [3], groupColors }

  writeWirePlateColors(target, plates, { ...options, selectedIds: new Set([1, 2, 7, 3]) })
  assert.deepEqual([...target], [...wirePlateOutlineGeometry(plates, { ...options, selectedIds: new Set([1, 2, 7, 3]) }).colors])
  assertColor([...target.slice(0, 3)], WIRE_STYLE.plateSelected, '板 1 选中')
  assertColor([...target.slice(12, 15)], WIRE_STYLE.plateSelected, '板 2（三角面）选中优先于组色')
  assertColor([...target.slice(21, 24)], WIRE_STYLE.inactive, '板 3 未激活优先于选中')
  // 取消选中：与同一组选项新建的批次颜色逐字节一致。
  writeWirePlateColors(target, plates, { ...options, selectedIds: new Set() })
  assert.deepEqual(
    [...target],
    [...wirePlateOutlineGeometry(plates, options).colors],
    '取消选中恢复组色/未激活色，不残留选中色',
  )
  // 取消选中后分组色回到轮廓上（选中/未激活仍是更强信号）。
  assertColor([...target.slice(12, 15)], [0.5, 0.25, 0.125], '板 2 未选时用组色')
  assertColor([...target.slice(63, 66)], [0.1, 0.2, 0.3], '板 7 未选时用组色')
  assertColor([...target.slice(21, 24)], WIRE_STYLE.inactive, '板 3 保持未激活色')
})
