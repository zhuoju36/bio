/**
 * 布局模型（P314）的纯逻辑测试。
 *
 * 守的决策点：
 *  - 布局/视口矩形始终夹在纸面内（NaN、负宽高、越界不让画到纸外）；
 *  - 视口比例解析接受 `1:100` 与 `0.01` 两种写法，0/负数被拒绝；
 *  - 模型→纸面→模型互逆（渲染、拾取、比例显示共用同一套换算）；
 *  - 布局/视口的 DXF 落点写在唯一一句说明里（导出按钮与文档共用）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  DEFAULT_PAGE,
  createLayout,
  createViewport,
  fitViewportToBounds,
  layoutPersistenceNote,
  layoutNameTaken,
  modelToPaper,
  normalizeLayoutName,
  paperToModel,
  parseViewportScale,
  removeViewport,
  updateViewport,
  viewportAt,
  viewportScaleLabel,
} from '../client/layouts.js'

test('布局：名称规整/重名判定；新建布局带唯一 id 与默认纸张', () => {
  assert.equal(normalizeLayoutName('  布局  A \n'), '布局 A')
  assert.equal(normalizeLayoutName('   '), null)
  assert.equal(normalizeLayoutName(42), null)

  const first = createLayout('布局1')
  const second = createLayout('布局1')
  assert.notEqual(first.id, second.id, 'id 必须唯一')
  assert.equal(first.name, '布局1')
  assert.deepEqual(first.page, { width: DEFAULT_PAGE.width, height: DEFAULT_PAGE.height })
  assert.deepEqual(first.viewports, [])

  assert.equal(layoutNameTaken([first, second], '布局1'), true)
  assert.equal(layoutNameTaken([first, second], '布局1', second.id), true, '除了自己还有别人叫这个名')
  assert.equal(layoutNameTaken([first], '布局1', first.id), false)
  assert.equal(layoutNameTaken([first], '布局2'), false)
})

test('视口：默认铺满纸面并夹在页面内；非法矩形不产生 NaN', () => {
  const layout = createLayout('布局1')
  const viewport = createViewport(layout)
  assert.equal(viewport.id, 2, '用户视口从 2 开始（1 是 DXF 图纸空间整体视口）')
  assert.ok(viewport.width > 0 && viewport.height > 0)
  assert.ok(viewport.x >= 0 && viewport.y >= 0)
  assert.ok(viewport.x + viewport.width <= layout.page.width)
  assert.ok(viewport.y + viewport.height <= layout.page.height)
  assert.equal(viewport.autoFit, true)

  const wild = createViewport(layout, { x: -100, y: 9999, width: Number.NaN, height: -5 })
  assert.ok(Number.isFinite(wild.x) && Number.isFinite(wild.y))
  assert.ok(wild.width >= 5 && wild.height >= 5)
  assert.ok(wild.x + wild.width <= layout.page.width)
  assert.ok(wild.y + wild.height <= layout.page.height)
})

test('视口：更新夹取/删除/命中（后建的在上面）', () => {
  const layout = createLayout('布局1')
  const first = createViewport(layout)
  layout.viewports = [first]
  const updated = updateViewport(layout, first.id, { x: 9999, y: -5, width: 100 })
  assert.ok(updated !== null)
  const viewport = updated.viewports[0]
  assert.equal(viewport.y, 0)
  assert.ok(viewport.x + viewport.width <= updated.page.width)
  assert.equal(updateViewport(layout, 999, { x: 1 }), null)

  const second = createViewport(updated, { x: 0, y: 0, width: 100, height: 100 })
  updated.viewports = [...updated.viewports, second]
  assert.equal(viewportAt(updated, 10, 10)?.id, second.id, '后建的视口在上层')
  assert.equal(viewportAt(updated, 400, 290), null)
  const removed = removeViewport(updated, second.id)
  assert.equal(removed.viewports.length, 1)
  assert.equal(removeViewport(updated, 999), null)
})

test('视口：按模型包围盒定比例与中心；模型↔纸面互逆', () => {
  const layout = createLayout('布局1')
  const viewport = createViewport(layout, { x: 10, y: 10, width: 200, height: 100 })
  const bbox = { minX: 0, minY: 0, maxX: 1000, maxY: 500 }
  const fitted = fitViewportToBounds(layout, viewport, bbox)
  assert.equal(fitted.autoFit, false)
  assert.equal(fitted.centerX, 500)
  assert.equal(fitted.centerY, 250)
  assert.ok(fitted.scale > 0)

  const paper = modelToPaper(fitted, 500, 250)
  assert.ok(paper !== null)
  assert.ok(Math.abs(paper[0] - (fitted.x + fitted.width / 2)) < 1e-9)
  assert.ok(Math.abs(paper[1] - (fitted.y + fitted.height / 2)) < 1e-9)
  const model = paperToModel(fitted, paper[0], paper[1])
  assert.ok(model !== null)
  assert.ok(Math.abs(model[0] - 500) < 1e-9)
  assert.ok(Math.abs(model[1] - 250) < 1e-9)

  // 视口尚未解析比例时不做换算（返回 null，渲染跳过）
  assert.equal(modelToPaper({ ...fitted, scale: 0 }, 0, 0), null)
  assert.equal(fitViewportToBounds(layout, viewport, null).scale, 1, '空图按 1:1')
})

test('视口比例：1:n 与小数两种写法；非法值拒绝，标签可读', () => {
  assert.equal(parseViewportScale('1:100'), 0.01)
  assert.equal(parseViewportScale(' 1 : 50 '), 0.02)
  assert.equal(parseViewportScale('0.01'), 0.01)
  assert.equal(parseViewportScale('100'), 0.01, '大于 1 的裸数字按 1:n 解释')
  assert.equal(parseViewportScale('0'), null)
  assert.equal(parseViewportScale('-5'), null)
  assert.equal(parseViewportScale('abc'), null)
  assert.equal(parseViewportScale(''), null)
  assert.equal(parseViewportScale(null), null)

  assert.equal(viewportScaleLabel({ scale: 0.01 }), '1:100')
  assert.equal(viewportScaleLabel({ scale: 0.5 }), '1:2')
  assert.equal(viewportScaleLabel({ scale: 0 }), '—')
})

test('写 DXF 的口径只有一句（导出按钮/文档/AI 共用）', () => {
  assert.match(layoutPersistenceNote(), /LAYOUT/)
  assert.match(layoutPersistenceNote(), /VIEWPORT/)
  assert.match(layoutPersistenceNote(), /视口/)
})
