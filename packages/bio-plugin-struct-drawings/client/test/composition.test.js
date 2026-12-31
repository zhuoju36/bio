import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  A3_PAGE,
  DEFAULT_DRAWING_NO,
  EXPRESSION,
  boxEdges3D,
  buildSystemComposition,
  cameraAxes,
  estimateTextWidth,
  fitText,
  formatLength,
  layerLabel,
  listExplicitGroups,
  normalizeView,
  pageForPaper,
  pageLabel,
  pageScaleOf,
  prepareLayers,
  projectPoint,
  wrapText,
} from '../composition.js'
import { createFixtureDocument, createFourGroupDocument, createManyGroupDocument } from './fixtures.js'

const CLOSE = 1e-9

function approx(actual, expected, message) {
  assert.ok(Math.abs(actual - expected) < 1e-6, `${message ?? ''} expected ${expected}, got ${actual}`)
}

test('投影：默认方位角 40°/俯角 35.3°、Z 保持竖向，相机轴方向正确', () => {
  const view = { azimuth: 40, elevation: 35.3 }
  const [ux, vx] = projectPoint([1, 0, 0], view)
  approx(ux, Math.sin((40 * Math.PI) / 180), 'X u')
  approx(vx, -Math.cos((40 * Math.PI) / 180) * Math.sin((35.3 * Math.PI) / 180), 'X v')

  const [uy, vy] = projectPoint([0, 1, 0], view)
  approx(uy, -Math.cos((40 * Math.PI) / 180), 'Y u')
  approx(vy, -Math.sin((40 * Math.PI) / 180) * Math.sin((35.3 * Math.PI) / 180), 'Y v')

  const [uz, vz] = projectPoint([0, 0, 1], view)
  approx(uz, 0, 'Z u')
  approx(vz, Math.cos((35.3 * Math.PI) / 180), 'Z v')

  const axes = cameraAxes(view)
  const x = axes.find((axis) => axis.name === 'X')
  const y = axes.find((axis) => axis.name === 'Y')
  const z = axes.find((axis) => axis.name === 'Z')
  assert.ok(x.u > 0 && x.v < 0)
  assert.ok(y.u < 0 && y.v < 0)
  assert.ok(Math.abs(z.u) < CLOSE && z.v > 0)

  const clamped = normalizeView({ azimuth: 400, elevation: -5, spacing: -2 })
  assert.equal(clamped.azimuth, 360)
  assert.equal(clamped.elevation, 0)
  assert.equal(clamped.spacing, 0)
})

test('外轮廓：每根杆 12 条盒体棱线，截面尺寸沿局部水平/竖向轴', () => {
  const vertical = boxEdges3D([0, 0, 0], [0, 0, 1], 0.5, 0.4)
  assert.equal(vertical.length, 12)
  for (const [from, to] of vertical) {
    for (const point of [from, to]) {
      assert.ok(point[0] >= -0.25 - CLOSE && point[0] <= 0.25 + CLOSE, '竖向杆水平轴取 X')
      assert.ok(point[1] >= -0.2 - CLOSE && point[1] <= 0.2 + CLOSE, '竖向杆另一水平轴取 Y')
      assert.ok(point[2] >= -CLOSE && point[2] <= 1 + CLOSE)
    }
  }

  const horizontal = boxEdges3D([0, 0, 0], [2, 0, 0], 0.5, 0.4)
  assert.equal(horizontal.length, 12)
  for (const [from, to] of horizontal) {
    for (const point of [from, to]) {
      assert.ok(point[1] >= -0.25 - CLOSE && point[1] <= 0.25 + CLOSE, '水平杆宽度沿水平轴 Y')
      assert.ok(point[2] >= -0.2 - CLOSE && point[2] <= 0.2 + CLOSE, '水平杆高度沿竖向轴 Z')
    }
  }
  assert.deepEqual(boxEdges3D([0, 0, 0], [0, 0, 0], 0.5, 0.5), [])
})

test('编组列表：只列 explicit，楼层 resolved 不出现；数量/非框架/空组可判定', () => {
  const document = createFixtureDocument()
  const groups = listExplicitGroups(document)
  assert.deepEqual(
    groups.map((group) => group.id),
    [6011, 6012, 6013, 6015, 6016],
  )
  const byId = new Map(groups.map((group) => [group.id, group]))
  assert.equal(byId.get(6011).frameCount, 4)
  assert.equal(byId.get(6011).memberCount, 4)
  assert.equal(byId.get(6012).frameCount, 2)
  assert.equal(byId.get(6012).nonFrameCount, 0)
  assert.equal(byId.get(6013).disabled, true)
  assert.equal(byId.get(6013).nonFrameCount, 1)
  assert.equal(byId.get(6015).disabled, true)
  assert.equal(byId.get(6016).frameCount, 1)
  assert.equal(byId.get(6016).hasNonFrame, true)
  assert.equal(document.members.length, 9)
})

test('去重与层序：重叠成员归属层序靠下的编组，且随层序调整归属', () => {
  const document = createFixtureDocument()
  const first = prepareLayers(document, [6011, 6012])
  assert.equal(first.ok, true)
  assert.deepEqual(
    first.layers.map((layer) => [layer.label, layer.name, layer.stats.drawnCount]),
    [
      ['A', '钢柱', 4],
      ['B', '桁架', 1],
    ],
  )
  assert.equal(first.totals.drawnMembers, 5)
  assert.equal(first.totals.duplicateMembers, 1)
  assert.ok(first.diagnostics.some((item) => item.type === 'overlap' && item.groupId === 6012))

  const reversed = prepareLayers(document, [6012, 6011])
  assert.deepEqual(
    reversed.layers.map((layer) => [layer.label, layer.name, layer.stats.drawnCount]),
    [
      ['A', '桁架', 2],
      ['B', '钢柱', 3],
    ],
  )
  assert.equal(reversed.totals.drawnMembers, 5)
  assert.equal(reversed.totals.duplicateMembers, 1)
})

test('非框架/空组/混合组：跳过并明确诊断，不静默当成 0', () => {
  const document = createFixtureDocument()
  const empty = prepareLayers(document, [6013])
  assert.equal(empty.ok, false)
  assert.equal(empty.layers.length, 0)
  assert.ok(empty.diagnostics.some((item) => item.type === 'empty-group' && item.groupId === 6013))
  assert.match(empty.error, /没有可绘制的框架构件/)

  const mixed = prepareLayers(document, [6016])
  assert.equal(mixed.ok, true)
  assert.equal(mixed.layers[0].stats.drawnCount, 1)
  assert.equal(mixed.layers[0].stats.nonFrameSkipped, 1)
  assert.ok(mixed.diagnostics.some((item) => item.type === 'non-frame' && item.groupId === 6016))
  assert.ok(mixed.layers[0].stats.nonFrameKinds.surface === 1)
})

test('生成：默认视角、A3 图面、4 组动态统计表、SVG/DXF 内容一致', () => {
  const document = createFourGroupDocument()
  const result = buildSystemComposition({
    document,
    groupOrder: [7000, 7001, 7002, 7003],
    date: '2026-12-25',
  })
  assert.equal(result.ok, true)
  const { stats, svg, dxf, layout } = result
  assert.equal(stats.azimuth, 40)
  assert.equal(stats.elevation, 35.3)
  assert.equal(stats.spacing, 30)
  assert.equal(stats.drawnGroups, 4)
  assert.equal(stats.drawnMembers, 4)
  assert.equal(stats.tableTop, 346)
  approx(stats.rowHeight, 11, '4 行时保持 44 mm 行区')
  assert.deepEqual(
    stats.layers.map((layer) => layer.label),
    ['A', 'B', 'C', 'D'],
  )
  assert.ok(svg.includes('width="297mm" height="420mm" viewBox="0 0 297 420"'))
  assert.ok(svg.includes('id="layer-A-FRAME"'))
  assert.ok(svg.includes('id="layer-D-FRAME"'))
  assert.ok(svg.includes('stroke-width="0.45"'))
  assert.ok(svg.includes('stroke-width="0.15"'))
  assert.ok(svg.includes('方位角 40° / 俯角 35.3°'))
  assert.ok(svg.includes('示意，不按比例'))
  assert.ok(svg.includes('BiO 自动生成'))
  assert.ok(svg.includes('不用于施工'))
  assert.ok(svg.includes('层序自下而上 A→D'))
  assert.ok(!svg.includes('样例'))
  for (const name of ['编组1', '编组2', '编组3', '编组4']) assert.ok(svg.includes(name), name)

  // DXF 与 SVG 的图元数同源。
  const lineEntities = (dxf.match(/\n0\nLINE\n/g) ?? []).length
  const expectedLines = layout.lineLayers.reduce((sum, layer) => sum + layer.lines.length, 0)
  assert.equal(lineEntities, expectedLines)
  const textEntities = (dxf.match(/\n0\nTEXT\n/g) ?? []).length
  assert.equal(textEntities, layout.texts.length)
  assert.ok(dxf.includes('AC1015'))
  assert.ok(dxf.includes('"A-FRAME"') || dxf.includes('\nA-FRAME\n'))
  assert.ok(dxf.includes('\nA-FRAME\n'))
  assert.ok(dxf.includes('\nD-FRAME\n'))
  assert.ok(dxf.endsWith('0\nEOF\n'))
  assert.ok(!dxf.includes('样例'))
})

test('动态表格：5 组压缩行高、8 组上移表格并保留全部行', () => {
  const five = buildSystemComposition({
    document: createManyGroupDocument(5),
    groupOrder: [8000, 8001, 8002, 8003, 8004],
    date: '2026-12-25',
  })
  assert.equal(five.ok, true)
  assert.equal(five.stats.tableTop, 346)
  approx(five.stats.rowHeight, 44 / 5, '5 组共享 44 mm 行区')
  for (const name of ['层1', '层2', '层3', '层4', '层5']) assert.ok(five.svg.includes(name), name)

  const eight = buildSystemComposition({
    document: createManyGroupDocument(8),
    groupOrder: [8000, 8001, 8002, 8003, 8004, 8005, 8006, 8007],
    date: '2026-12-25',
  })
  assert.equal(eight.ok, true)
  assert.equal(eight.stats.tableTop, 338)
  assert.equal(eight.stats.rowHeight, 6.5)
  for (const name of ['层1', '层2', '层3', '层4', '层5', '层6', '层7', '层8']) {
    assert.ok(eight.svg.includes(name), name)
  }
  assert.equal(eight.stats.layers.length, 8)
})

test('外轮廓：每杆 12 条棱线、线宽更细；非箱形截面在备注中说明', () => {
  const four = createFourGroupDocument()
  const centerline = buildSystemComposition({
    document: four,
    groupOrder: [7000],
    date: '2026-12-25',
  })
  const outline = buildSystemComposition({
    document: four,
    groupOrder: [7000],
    expression: EXPRESSION.outline,
    date: '2026-12-25',
  })
  assert.equal(centerline.ok, true)
  assert.equal(outline.ok, true)
  const centerLayer = centerline.layout.lineLayers.find((layer) => layer.name === 'A-FRAME')
  const outlineLayer = outline.layout.lineLayers.find((layer) => layer.name === 'A-FRAME')
  assert.equal(centerLayer.lines.length, 1)
  assert.equal(outlineLayer.lines.length, 12)
  assert.equal(centerLayer.width, 0.45)
  assert.equal(outlineLayer.width, 0.25)
  assert.ok(outlineLayer.width < centerLayer.width)
  assert.ok(outline.svg.includes('未消隐'))
  assert.ok(outline.svg.includes('按水平/竖向局部轴取方'))

  // 6011 里有一根 RC 矩形截面：外轮廓按外接矩形示意并在备注/统计中说明。
  const fixture = createFixtureDocument()
  const mixed = buildSystemComposition({
    document: fixture,
    groupOrder: [6011],
    expression: EXPRESSION.outline,
    date: '2026-12-25',
  })
  assert.equal(mixed.ok, true)
  assert.equal(mixed.stats.drawnMembers, 4)
  assert.equal(mixed.stats.fallbackSectionCount, 1)
  assert.equal(
    mixed.layout.lineLayers.find((layer) => layer.name === 'A-FRAME').lines.length,
    4 * 12,
  )
  assert.ok(mixed.svg.includes('非箱形/缺尺寸截面 1 种按外接矩形示意'))
})

test('统计：中心线长度/原标高/主要截面基于实际绘制的成员', () => {
  const document = createFixtureDocument()
  const result = buildSystemComposition({
    document,
    groupOrder: [6012, 6011],
    date: '2026-12-25',
  })
  assert.equal(result.ok, true)
  const [first, second] = result.stats.layers
  // 6012 先选：m103（z 0–3）+ m104（z 0–6）；6011 后选剩 m101/m102（z 0–3）与 m107（z 0–3）。
  assert.equal(first.drawnCount, 2)
  assert.equal(second.drawnCount, 3)
  assert.equal(first.zMin, 0)
  assert.equal(first.zMax, 6)
  assert.equal(second.zMin, 0)
  assert.equal(second.zMax, 3)
  assert.match(result.svg, /中心线总长约 18 m/)
  assert.equal(formatLength(22443.287), '22.4 km')
  // 主要截面按数量和截面号排序：6011 的 3 个箱柱在前、矩形柱在后（只取前 2 个）。
  assert.match(second.sectionCounts[0].name, /箱柱/)
  assert.ok(second.sectionCounts.length === 2)
})

test('长组名/长截面名/长项目名不溢出：文本被压缩或截断在页面内', () => {
  const document = createFixtureDocument()
  document.name = '这是一个特别特别长的工程名称'.repeat(6)
  const longGroup = document.groups.find((group) => group.id === 6011)
  longGroup.name = '这是一个特别特别长的编组名称'.repeat(8)
  document.frameSections.find((section) => section.id === 'sec-1').name =
    '这是一个特别特别长的截面名称'.repeat(8)
  const result = buildSystemComposition({
    document,
    groupOrder: [6011, 6012, 6016],
    date: '2026-12-25',
  })
  assert.equal(result.ok, true)
  let sawEllipsis = false
  for (const text of result.layout.texts) {
    const width = estimateTextWidth(text.text, text.size)
    if (text.anchor === 'end') {
      assert.ok(text.x - width >= 8 - 1e-6, `end 文本越界: ${text.text}`)
      assert.ok(text.x <= 289 + 1e-6, `end 文本 x 越界: ${text.text}`)
    } else if (text.anchor === 'middle') {
      assert.ok(text.x - width / 2 >= 8 - 1e-6, `middle 文本越界: ${text.text}`)
      assert.ok(text.x + width / 2 <= 289 + 1e-6, `middle 文本越界: ${text.text}`)
    } else {
      assert.ok(text.x >= 8 - 1e-6, `start 文本 x 越界: ${text.text}`)
      assert.ok(text.x + width <= 289 + 1e-6, `start 文本越界: ${text.text}`)
    }
    if (text.text.includes('…')) sawEllipsis = true
  }
  assert.ok(sawEllipsis, '超长名称应压缩字号后以省略号截断')
  assert.ok(result.svg.includes('…'))

  const fitted = fitText('一二三四五六七八九十', 12, 2.5, 1.5)
  assert.ok(estimateTextWidth(fitted.text, fitted.size) <= 12 + 1e-6)
  assert.ok(fitted.text.endsWith('…'))
  const lines = wrapText('这是一段很长的备注文字，用来验证自动换行不会超出备注宽度。', 40, 2.1)
  assert.ok(lines.length > 1)
  for (const line of lines) assert.ok(estimateTextWidth(line, 2.1) <= 40 + 1e-6)
})

test('SVG 转义：工程名/编组名中的标记按文本输出，不注入 HTML', () => {
  const document = createFixtureDocument()
  document.name = '<script>alert(1)</script>'
  document.groups.find((group) => group.id === 6011).name = 'A<B>&"C"'
  const result = buildSystemComposition({
    document,
    groupOrder: [6011],
    date: '2026-12-25',
  })
  assert.equal(result.ok, true)
  assert.ok(!result.svg.includes('<script>'))
  assert.ok(result.svg.includes('&lt;script&gt;'))
  assert.ok(result.svg.includes('A&lt;B&gt;&amp;'))
})

test('A3 与标签/长度格式化', () => {
  assert.deepEqual(A3_PAGE, { widthMm: 297, heightMm: 420 })
  assert.equal(layerLabel(0), 'A')
  assert.equal(layerLabel(25), 'Z')
  assert.equal(layerLabel(26), 'AA')
  assert.equal(DEFAULT_DRAWING_NO, 'S-COMP-01')
})

test('图纸规格/方向：A4 横版按比例重排版面，SVG/DXF 跟随页面尺寸且默认 A3 不变', () => {
  const document = createFourGroupDocument()
  const groupOrder = [7000, 7001, 7002, 7003]
  const a3 = buildSystemComposition({ document, groupOrder, date: '2026-12-25' })
  assert.equal(a3.ok, true)
  assert.equal(a3.stats.tableTop, 346, '默认 A3 竖版保持旧版面坐标')
  assert.equal(a3.page.size, 'A3')
  assert.equal(a3.page.orientation, 'portrait')

  const a4 = buildSystemComposition({
    document,
    groupOrder,
    pageSize: 'A4',
    orientation: 'landscape',
    date: '2026-12-25',
  })
  assert.equal(a4.ok, true)
  assert.equal(a4.page.size, 'A4')
  assert.equal(a4.page.orientation, 'landscape')
  assert.equal(a4.page.widthMm, 297)
  assert.equal(a4.page.heightMm, 210)
  assert.ok(a4.stats.tableTop < 346, '小图纸的统计表/图签随之重排')
  assert.match(a4.svg, /width="297mm" height="210mm" viewBox="0 0 297 210"/)
  assert.match(a4.svg, /A4 横版/)
  assert.ok(!a4.svg.includes('A3 竖版'))
  assert.ok(a4.dxf.includes('$EXTMAX'))
  assert.match(a4.dxf, /\$EXTMAX\n10\n297\.0\n20\n210\.0\n30\n0\.0/)

  assert.deepEqual(pageForPaper('A3', 'landscape'), {
    size: 'A3',
    orientation: 'landscape',
    widthMm: 420,
    heightMm: 297,
  })
  assert.equal(pageLabel(pageForPaper('A4', 'landscape')), 'A4 横版')
  assert.equal(pageScaleOf(pageForPaper('A3', 'landscape')), 1)
  assert.ok(pageScaleOf(pageForPaper('A4', 'portrait')) < 1)
})

test('ADR-0079 A-03：v8 标准截面字段（flangeWidth / outer / legA / legB）外轮廓尺寸准确', () => {
  const document = {
    name: '钢截面测试',
    units: { length: 'm' },
    joints: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [10, 0, 0] },
      { id: 3, coords: [0, 5, 0] },
      { id: 4, coords: [10, 5, 0] },
      { id: 5, coords: [0, 10, 0] },
      { id: 6, coords: [10, 10, 0] },
      { id: 7, coords: [0, 15, 0] },
      { id: 8, coords: [10, 15, 0] },
    ],
    frameSections: [
      { id: 'sec-i', name: 'H600x250', family: 'frame', kind: 'uniform', parts: [{ shape: 'I', height: 0.6, flangeWidth: 0.25, bottomFlangeWidth: 0.25, bottomFlangeThickness: 0.016 }] },
      { id: 'sec-p', name: 'P1000', family: 'frame', kind: 'uniform', parts: [{ shape: 'circle-tube', outer: 1.0 }] },
      { id: 'sec-b', name: 'B400x300', family: 'frame', kind: 'uniform', parts: [{ shape: 'rect-tube', outer: 0.3, height: 0.4 }] },
      { id: 'sec-l', name: 'L200x120', family: 'frame', kind: 'uniform', parts: [{ shape: 'angle', legA: 0.2, legB: 0.12 }] },
    ],
    members: [
      { id: 101, kind: 'frame', joints: [1, 2], sectionId: 'sec-i', groupIds: [1] },
      { id: 102, kind: 'frame', joints: [3, 4], sectionId: 'sec-p', groupIds: [1] },
      { id: 103, kind: 'frame', joints: [5, 6], sectionId: 'sec-b', groupIds: [1] },
      { id: 104, kind: 'frame', joints: [7, 8], sectionId: 'sec-l', groupIds: [1] },
    ],
    groups: [{ id: 1, kind: 'group', name: '钢梁', membership: 'explicit' }],
  }
  const result = buildSystemComposition({
    document,
    groupOrder: [1],
    expression: 'outline',
    date: '2026-12-25',
  })
  assert.equal(result.ok, true)
  const fallback = new Map(result.stats.fallbackSections.map((entry) => [entry.name, entry.reason]))
  // H600x250 / P1000 / L200x120 不应落入 missing-width 或 missing-size，B400x300 为 rect-tube 不算 fallback
  assert.equal(fallback.get('H600x250'), 'non-box')
  assert.equal(fallback.get('P1000'), 'non-box')
  assert.equal(fallback.has('B400x300'), false)
  assert.equal(fallback.get('L200x120'), 'non-box')
})

test('v10 不等翼缘 I：外轮廓包络宽度取上下翼缘较大者，不丢下翼缘', () => {
  const document = {
    name: '不等翼缘',
    units: 'SI',
    joints: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [5, 0, 0] },
    ],
    frameSections: [
      {
        id: 'sec-asym',
        name: 'H500 上200 / 下300',
        family: 'frame',
        kind: 'uniform',
        parts: [
          {
            shape: 'I',
            height: 0.5,
            flangeWidth: 0.2,
            webThickness: 0.01,
            flangeThickness: 0.012,
            bottomFlangeWidth: 0.3,
            bottomFlangeThickness: 0.02,
          },
        ],
      },
    ],
    members: [{ id: 1, kind: 'frame', joints: [1, 2], sectionId: 'sec-asym', groupIds: [1] }],
    groups: [{ id: 1, kind: 'group', name: '梁', membership: 'explicit' }],
  }
  const prepared = prepareLayers(document, [1], { expression: 'outline' })
  assert.equal(prepared.ok, true)
  const drawn = prepared.layers[0]?.members[0]
  assert.ok(drawn !== undefined)
  assert.equal(drawn.width, 0.3, '宽度应取下翼缘 0.3 m 而非上翼缘 0.2 m')
  assert.equal(drawn.height, 0.5)
})
