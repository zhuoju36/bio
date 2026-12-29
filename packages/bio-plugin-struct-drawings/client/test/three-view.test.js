import assert from 'node:assert/strict'
import { test } from 'node:test'

import { projectPoint } from '../composition.js'
import {
  THREE_VIEWS,
  THREE_VIEW_AXONOMETRIC_VIEW,
  THREE_VIEW_DRAWING_NAME,
  THREE_VIEW_DRAWING_NO,
  buildThreeView,
} from '../three-view.js'
import { createFixtureDocument } from './fixtures.js'

const GROUP_ORDER = ['6011', '6012']

function viewById(result, id) {
  return result.layout.meta.views.find((view) => view.id === id)
}

function layerByName(result, name) {
  return result.layout.lineLayers.find((layer) => layer.name === name)
}

test('三视图：主/左/俯投影方向稳定，轴测为前左上方正等轴测', () => {
  const point = [1, 2, 3]
  const byId = new Map(THREE_VIEWS.map((view) => [view.id, view]))
  assert.deepEqual(byId.get('front').project(point), [1, 3])
  assert.deepEqual(byId.get('left').project(point), [-2, 3])
  assert.deepEqual(byId.get('top').project(point), [1, 2])
  assert.equal(byId.get('front').title, '主视图')
  assert.equal(byId.get('left').title, '左视图')
  assert.equal(byId.get('top').title, '俯视图')
  assert.equal(byId.get('iso').title, '轴测图')

  // 轴测：从前左上方看，+X 向右上、+Y 向左上、+Z 竖直向上。
  const iso = byId.get('iso')
  const xAxis = iso.project([1, 0, 0])
  const yAxis = iso.project([0, 1, 0])
  const zAxis = iso.project([0, 0, 1])
  assert.ok(xAxis[0] > 0 && xAxis[1] > 0)
  assert.ok(yAxis[0] < 0 && yAxis[1] > 0)
  assert.ok(Math.abs(zAxis[0]) < 1e-9 && zAxis[1] > 0)

  // 插件 projectPoint 的正俯角屏幕 u 与三视图左右相反；轴测必须取反 u。
  const raw = projectPoint(point, THREE_VIEW_AXONOMETRIC_VIEW)
  assert.deepEqual(iso.project(point), [-raw[0], raw[1]])
})

test('三视图：生成 2×2 四视图，共用比例，主/俯横向与主/左竖向对齐', () => {
  const result = buildThreeView({
    document: createFixtureDocument(),
    groupOrder: GROUP_ORDER,
    expression: 'centerline',
    title: '结构三视图',
    drawingNo: 'S-3V-01',
    date: '2026-12-27',
  })
  assert.equal(result.ok, true, result.error)
  assert.equal(result.layout.meta.views.length, 4)
  assert.deepEqual(
    result.layout.meta.views.map((view) => view.id),
    ['front', 'left', 'top', 'iso'],
  )
  assert.equal(result.stats.title, THREE_VIEW_DRAWING_NAME)
  assert.equal(result.stats.drawingNo, THREE_VIEW_DRAWING_NO)
  assert.equal(result.stats.date, '2026-12-27')
  assert.equal(result.stats.drawnGroups, 2)
  assert.equal(result.stats.drawnMembers, 5)
  assert.equal(result.stats.duplicateMembers, 1)
  assert.equal(result.layout.meta.svgTitle, '结构三视图（中心线）')
  assert.match(result.layout.meta.svgDescription, /结构三视图/)
  assert.match(result.layout.meta.svgDescription, /2×2/)

  const front = viewById(result, 'front')
  const left = viewById(result, 'left')
  const top = viewById(result, 'top')
  const iso = viewById(result, 'iso')
  assert.ok(front.panel.x < left.panel.x)
  assert.ok(front.panel.y < top.panel.y)
  assert.equal(front.panel.y, left.panel.y)
  assert.equal(top.panel.x, front.panel.x)
  assert.equal(iso.panel.x, left.panel.x)
  assert.equal(iso.panel.y, top.panel.y)
  assert.equal(new Set([front.panel.width, left.panel.width, top.panel.width, iso.panel.width]).size, 1)
  assert.equal(new Set([front.panel.height, left.panel.height, top.panel.height, iso.panel.height]).size, 1)

  // 主/俯共享 X 范围，主/左共享 Z 范围；同比例与相同单元格尺寸下应对齐。
  assert.ok(Math.abs(front.drawn.x - top.drawn.x) < 1e-9)
  assert.equal(front.drawn.width, top.drawn.width)
  assert.ok(Math.abs(front.drawn.y - left.drawn.y) < 1e-9)
  assert.equal(front.drawn.height, left.drawn.height)
  assert.equal(front.drawn.scale, left.drawn.scale)
  assert.equal(front.drawn.scale, top.drawn.scale)
  assert.equal(front.drawn.scale, iso.drawn.scale)

  // 中心线：每个视图各 5 根实际绘制的框架构件。
  for (const name of ['FRONT', 'LEFT', 'TOP', 'ISO']) {
    assert.equal(layerByName(result, name).lines.length, 5, `${name} 中心线数量`)
    assert.equal(layerByName(result, name).width, 0.45)
  }
  assert.equal(result.layout.meta.noteTop > front.panel.y + front.panel.height, true)

  // SVG 与 DXF 都包含四个视图标签、图名和独立图层。
  for (const label of ['主视图', '左视图', '俯视图', '轴测图']) {
    assert.ok(result.svg.includes(label), `SVG 缺少 ${label}`)
    assert.ok(result.dxf.includes(label), `DXF 缺少 ${label}`)
  }
  assert.ok(result.svg.includes('结构三视图'))
  assert.ok(!result.svg.includes('结构体系构成图'))
  for (const layer of ['FRONT', 'LEFT', 'TOP', 'ISO']) {
    assert.match(result.dxf, new RegExp(`\\n${layer}\\n`))
  }
  assert.ok(result.dxf.includes('钢柱'))
  assert.ok(result.dxf.includes('桁架'))
  assert.match(
    result.diagnostics.map((item) => item.message).join('\n'),
    /已归属先选中的编组/,
  )
})

test('三视图：真实截面外轮廓把每根构件展开为 12 条棱线投影', () => {
  const result = buildThreeView({
    document: createFixtureDocument(),
    groupOrder: GROUP_ORDER,
    expression: 'outline',
  })
  assert.equal(result.ok, true, result.error)
  assert.equal(result.stats.expression, 'outline')
  assert.equal(result.stats.drawnMembers, 5)
  for (const name of ['FRONT', 'LEFT', 'TOP', 'ISO']) {
    assert.equal(layerByName(result, name).lines.length, 5 * 12, `${name} 外轮廓棱线`)
    assert.equal(layerByName(result, name).width, 0.25)
  }
  assert.match(result.layout.meta.svgTitle, /真实截面外轮廓/)
  assert.match(result.svg, /未消隐/)
  assert.ok(!result.svg.includes('结构体系构成图'))
})

test('三视图：A4 横版仍为 2×2，页面尺寸与图签/备注随图纸重排', () => {
  const result = buildThreeView({
    document: createFixtureDocument(),
    groupOrder: GROUP_ORDER,
    pageSize: 'A4',
    orientation: 'landscape',
    date: '2026-12-27',
  })
  assert.equal(result.ok, true, result.error)
  assert.equal(result.page.size, 'A4')
  assert.equal(result.page.orientation, 'landscape')
  assert.equal(result.page.widthMm, 297)
  assert.equal(result.page.heightMm, 210)
  assert.match(result.svg, /width="297mm" height="210mm" viewBox="0 0 297 210"/)
  assert.match(result.svg, /A4 横版/)
  assert.ok(!result.svg.includes('A3 竖版'))
  assert.equal(result.layout.meta.views.length, 4)
  for (const view of result.layout.meta.views) {
    assert.ok(view.panel.x >= 0 && view.panel.y >= 0)
    assert.ok(view.panel.x + view.panel.width <= 297)
    assert.ok(view.panel.y + view.panel.height <= 210)
  }
  assert.match(result.layout.meta.svgDescription, /A4 横版/)
})

test('三视图：无文档、无编组、只有非框架构件时返回可读错误', () => {
  const noDocument = buildThreeView({ groupOrder: GROUP_ORDER })
  assert.equal(noDocument.ok, false)
  assert.match(noDocument.error, /没有可用的结构项目文档/)

  const noGroups = buildThreeView({
    document: createFixtureDocument(),
    groupOrder: [],
  })
  assert.equal(noGroups.ok, false)
  assert.match(noGroups.error, /请至少选择一个编组/)

  const nonFrameOnly = buildThreeView({
    document: createFixtureDocument(),
    groupOrder: ['6013'],
  })
  assert.equal(nonFrameOnly.ok, false)
  assert.ok(nonFrameOnly.diagnostics.length > 0)
})

test('三视图：长图名/工程名不溢出，SVG 元数据按三视图文案输出', () => {
  const document = createFixtureDocument()
  document.name = '一个非常非常长的结构项目名称'.repeat(8)
  const result = buildThreeView({
    document,
    groupOrder: GROUP_ORDER,
    expression: 'centerline',
    title: '很长的三视图图名'.repeat(12),
  })
  assert.equal(result.ok, true, result.error)
  assert.ok(result.layout.texts.some((text) => text.size < 3))
  assert.match(result.svg, /<title[^>]*>.*三视图/u)
  assert.match(result.svg, /A3 竖版/)
  assert.ok(!result.svg.includes('结构体系构成图'))
})
