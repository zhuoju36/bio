/**
 * 二维文字真实渲染：TEXT 对齐 / 旋转 / 宽高比 / 倾斜，MTEXT 多行 / 换行 /
 * 附着 / 行距，以及包围盒与命中。
 *
 * 排版逻辑是纯函数（`text-layout.js`），这里用**可预测的测量桩**断言
 * 绘制原点与文字块范围；绘制部分用记录调用的 canvas 桩断言变换顺序与
 * `fillText` 坐标。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { entityBounds } from '../geometry.js'
import { entityCrossesRect, entityPoints, entityWithinRect, rectFromPoints } from '../selection.js'
import {
  distanceToTextEntity,
  layoutTextEntity,
  nominalMeasure,
  splitMTextLines,
  textEntityBounds,
  textEntityCorners,
  wrapMTextLine,
} from '../text-layout.js'
import { strokeEntity } from '../viewport/paint.js'
import { installDom, mountViewport } from './helpers.js'

/** 可预测测量：每字符宽度 = 字号 × 0.6（中文用 nominalMeasure 单独测）。 */
function measureOf(text, size) {
  return {
    width: String(text ?? '').length * size * 0.6,
    ascent: size * 0.8,
    descent: size * 0.2,
  }
}

const STYLES = { dimStyles: [], textStyles: [] }

function textEntity(overrides = {}) {
  return {
    kind: 'text',
    layer: '标注',
    points: [0, 0],
    text: 'AB',
    textHeight: 10,
    ...overrides,
  }
}

test('TEXT 九种对齐：绘制原点由与对齐点 + 水平/垂直对齐决定', () => {
  const hOffset = [0, -6, -12]
  const vOffset = [0, -2, 3] // 基线 / 底 / 中
  for (let halign = 0; halign <= 2; halign += 1) {
    for (let valign = 0; valign <= 2; valign += 1) {
      const layout = layoutTextEntity(
        textEntity({ halign, valign, alignmentPoint: [100, 200, 0] }),
        { size: 10, measure: measureOf },
      )
      assert.deepEqual(layout.anchor, [100, 200], `halign=${halign} valign=${valign} 锚点`)
      assert.equal(layout.lines.length, 1)
      assert.equal(layout.lines[0].x, hOffset[halign])
      assert.equal(layout.lines[0].y, vOffset[valign])
      assert.equal(layout.lines[0].baseline, 'alphabetic')
      // 文字块范围：宽 12（measureOf 是每字符 0.6×字号=6）
      assert.equal(layout.extent.left, hOffset[halign])
      assert.equal(layout.extent.right, hOffset[halign] + 12)
    }
  }
})

test('TEXT 中间对齐（halign=4）覆盖垂直对齐，宽高比参与横向范围', () => {
  const layout = layoutTextEntity(
    textEntity({ halign: 4, valign: 3, alignmentPoint: [0, 0, 0], widthFactor: 2 }),
    { size: 10, measure: measureOf },
  )
  assert.equal(layout.halign, 4)
  assert.equal(layout.valign, 2)
  assert.equal(layout.lines[0].x, -6)
  assert.equal(layout.lines[0].y, 3)
  // 宽 12 × 宽高比 2 = 24，居中后左右各 12
  assert.equal(layout.extent.left, -12)
  assert.equal(layout.extent.right, 12)
})

test('TEXT 对齐 / 适应：两点定义跨度，插入点是起点', () => {
  const aligned = layoutTextEntity(
    textEntity({ halign: 3, points: [0, 0], alignmentPoint: [100, 0, 0] }),
    { size: 10, measure: measureOf, pixelsPerUnit: 1 },
  )
  assert.deepEqual(aligned.anchor, [0, 0])
  assert.equal(aligned.rotation, 0)
  assert.equal(aligned.size, 1000 / 12) // 10 × (100 / 12)
  assert.ok(Math.abs(aligned.extent.right - aligned.extent.left - 100) < 1e-9)

  const fitted = layoutTextEntity(
    textEntity({ halign: 5, points: [0, 0], alignmentPoint: [0, 100, 0] }),
    { size: 10, measure: measureOf, pixelsPerUnit: 1 },
  )
  assert.deepEqual(fitted.anchor, [0, 0])
  assert.equal(fitted.rotation, Math.PI / 2)
  assert.equal(fitted.widthFactor, 100 / 12)
  assert.ok(Math.abs(fitted.extent.right - fitted.extent.left - 100) < 1e-9)
})

test('TEXT 没有对齐点：alignmentPoint 缺省时用插入点', () => {
  const layout = layoutTextEntity(textEntity({ points: [7, 8], halign: 1 }), {
    size: 10,
    measure: measureOf,
  })
  assert.deepEqual(layout.anchor, [7, 8])
})

/* ───────────────────────── MTEXT ───────────────────────── */

test('MTEXT：\\P / 换行 / 空行都拆行，空行保留', () => {
  assert.deepEqual(splitMTextLines('甲\\P乙\\P\\P丁'), ['甲', '乙', '', '丁'])
  assert.deepEqual(splitMTextLines('甲\n乙\r\n丙'), ['甲', '乙', '丙'])
})

test('MTEXT：中文按字符、英文按词贪心换行', () => {
  const lines = wrapMTextLine('甲乙丙丁', 25, nominalMeasure, 10)
  assert.deepEqual(lines, ['甲乙', '丙丁'])
  const words = wrapMTextLine('AB CD EF', 25, nominalMeasure, 10)
  // 每个西文字符 6，空格 6；贪心：'AB ' / 'CD ' / 'EF'
  assert.deepEqual(words, ['AB ', 'CD ', 'EF'])
  // 超长单词按字符硬切（不会整段溢出）
  const hard = wrapMTextLine('ABCDEF', 20, nominalMeasure, 10)
  assert.deepEqual(hard, ['ABC', 'DEF'])
})

test('MTEXT：附着点 1–9 决定多行块锚点，行距 = 行距因子 × 字高', () => {
  const entity = {
    kind: 'mtext',
    layer: '标注',
    points: [50, 60],
    text: '甲\n乙\n丙',
    textHeight: 10,
    attachment: 1,
  }
  const topLeft = layoutTextEntity(entity, { size: 10, measure: nominalMeasure })
  assert.deepEqual(topLeft.anchor, [50, 60])
  assert.equal(topLeft.block.height, 30)
  assert.equal(topLeft.extent.top, 0)
  assert.equal(topLeft.extent.bottom, 30)
  assert.deepEqual(
    topLeft.lines.map((line) => line.y),
    [0, 10, 20],
  )
  assert.ok(topLeft.lines.every((line) => line.baseline === 'top'))

  const middleCenter = layoutTextEntity(
    { ...entity, attachment: 5 },
    { size: 10, measure: nominalMeasure },
  )
  assert.equal(middleCenter.extent.top, -15)
  assert.equal(middleCenter.extent.bottom, 15)
  assert.equal(middleCenter.extent.left, -5) // 块宽 10，居中
  assert.equal(middleCenter.extent.right, 5)

  const bottomRight = layoutTextEntity(
    { ...entity, attachment: 9, lineSpacing: 1.5 },
    { size: 10, measure: nominalMeasure },
  )
  assert.equal(bottomRight.block.height, 45)
  assert.equal(bottomRight.extent.top, -45)
  assert.equal(bottomRight.extent.bottom, 0)
  assert.equal(bottomRight.extent.left, -10)
  assert.equal(bottomRight.extent.right, 0)
  assert.deepEqual(
    bottomRight.lines.map((line) => line.y),
    [-45, -30, -15],
  )
})

test('MTEXT：附着点 1–9 的左右/上下偏移逐项正确', () => {
  const blockWidth = 10 // 一个 CJK 字符 × 字高 10
  const blockHeight = 30 // 3 行 × 字高 10
  for (let attachment = 1; attachment <= 9; attachment += 1) {
    const layout = layoutTextEntity(
      {
        kind: 'mtext',
        layer: '标注',
        points: [0, 0],
        text: '甲\n乙\n丙',
        textHeight: 10,
        attachment,
      },
      { size: 10, measure: nominalMeasure },
    )
    const column = (attachment - 1) % 3
    const row = Math.floor((attachment - 1) / 3)
    const left = column === 0 ? 0 : column === 1 ? -blockWidth / 2 : -blockWidth
    const top = row === 0 ? 0 : row === 1 ? -blockHeight / 2 : -blockHeight
    assert.ok(Math.abs(layout.extent.left - left) < 1e-9, `附着 ${attachment} 左边界`)
    assert.ok(Math.abs(layout.extent.right - (left + blockWidth)) < 1e-9, `附着 ${attachment} 右边界`)
    assert.ok(Math.abs(layout.extent.top - top) < 1e-9, `附着 ${attachment} 上边界`)
    assert.ok(Math.abs(layout.extent.bottom - (top + blockHeight)) < 1e-9, `附着 ${attachment} 下边界`)
  }
})

test('MTEXT：空行占一行高度，宽度为 0 时不自动换行', () => {
  const layout = layoutTextEntity(
    {
      kind: 'mtext',
      layer: '标注',
      points: [0, 0],
      text: '甲\n\n乙',
      textHeight: 10,
      attachment: 1,
    },
    { size: 10, measure: nominalMeasure },
  )
  assert.equal(layout.lines.length, 3)
  assert.equal(layout.lines[1].text, '')
  assert.equal(layout.block.height, 30)
})

test('MTEXT：参考宽度触发自动换行（图纸单位 × 比例）', () => {
  const entity = {
    kind: 'mtext',
    layer: '标注',
    points: [0, 0],
    text: '甲乙丙丁',
    textHeight: 10,
    width: 25,
    attachment: 1,
  }
  const world = layoutTextEntity(entity, {
    size: 10,
    measure: nominalMeasure,
    pixelsPerUnit: 1,
  })
  assert.deepEqual(
    world.lines.map((line) => line.text),
    ['甲乙', '丙丁'],
  )
  // 画布像素下：字高 20px、参考宽度 25 图纸单位 × 比例 2 = 50px → 仍两行。
  const screen = layoutTextEntity(entity, {
    size: 20,
    measure: nominalMeasure,
    pixelsPerUnit: 2,
  })
  assert.deepEqual(
    screen.lines.map((line) => line.text),
    ['甲乙', '丙丁'],
  )
})

/* ───────────────────── 画布变换与坐标 ───────────────────── */

function recordingContext() {
  const calls = []
  const context = {
    _fontSize: 10,
    set font(value) {
      this._font = value
      const match = /^([\d.]+)px/.exec(String(value))
      if (match !== null) this._fontSize = Number(match[1])
    },
    get font() {
      return this._font
    },
    strokeStyle: '',
    fillStyle: '',
    lineWidth: 1,
    textAlign: 'left',
    textBaseline: 'alphabetic',
    measureText(text) {
      const size = this._fontSize
      return {
        width: String(text ?? '').length * size * 0.6,
        actualBoundingBoxAscent: size * 0.8,
        actualBoundingBoxDescent: size * 0.2,
      }
    },
    setLineDash(value) {
      calls.push(['setLineDash', value])
    },
    save() {
      calls.push(['save'])
    },
    restore() {
      calls.push(['restore'])
    },
    translate(x, y) {
      calls.push(['translate', x, y])
    },
    rotate(angle) {
      calls.push(['rotate', angle])
    },
    scale(x, y) {
      calls.push(['scale', x, y])
    },
    transform(a, b, c, d, e, f) {
      calls.push(['transform', a, b, c, d, e, f])
    },
    fillText(text, x, y) {
      calls.push(['fillText', text, x, y, this.textBaseline])
    },
    beginPath() {},
    moveTo() {},
    lineTo() {},
    stroke() {},
  }
  return { context, calls }
}

test('绘制 TEXT：变换顺序 = 平移 → 旋转 → 宽高比 → 倾斜，fillText 用对齐后的原点', () => {
  const { context, calls } = recordingContext()
  const entity = textEntity({
    halign: 1,
    valign: 0,
    alignmentPoint: [100, 200, 0],
    rotation: Math.PI / 2,
    widthFactor: 2,
    oblique: 0.1,
  })
  strokeEntity(context, (x, y) => [x, y], 1, entity, '#fff', false, STYLES)
  assert.deepEqual(calls[0], ['setLineDash', []])
  assert.deepEqual(calls[1], ['save'])
  assert.deepEqual(calls[2], ['translate', 100, 200])
  assert.deepEqual(calls[3], ['rotate', -Math.PI / 2])
  assert.deepEqual(calls[4], ['scale', 2, 1])
  assert.equal(calls[5][0], 'transform')
  assert.ok(Math.abs(calls[5][3] - Math.tan(-0.1)) < 1e-12)
  // 字号 10，两字符宽 12 → 居中 x=-6；基线 y=0
  assert.deepEqual(calls[6], ['fillText', 'AB', -6, 0, 'alphabetic'])
  assert.deepEqual(calls[7], ['restore'])
})

test('绘制 MTEXT：多行逐行 fillText，baseline=top，空行也画', () => {
  const { context, calls } = recordingContext()
  const entity = {
    kind: 'mtext',
    layer: '标注',
    points: [10, 20],
    text: '甲\n\n乙',
    textHeight: 10,
    attachment: 5,
    lineSpacing: 1.5,
  }
  strokeEntity(context, (x, y) => [x, y], 1, entity, '#fff', false, STYLES)
  const fills = calls.filter((call) => call[0] === 'fillText')
  assert.equal(fills.length, 3)
  assert.deepEqual(
    fills.map((call) => call[1]),
    ['甲', '', '乙'],
  )
  assert.deepEqual(
    fills.map((call) => call[2]),
    [-3, -3, -3], // 画布测量下每字符 0.6em：块宽 6，正中 x=-3
  )
  assert.deepEqual(
    fills.map((call) => call[3]),
    [-22.5, -7.5, 7.5], // 3 行 × 15 高，正中：top=-22.5
  )
  assert.ok(fills.every((call) => call[4] === 'top'))
})

/* ───────────────────── 包围盒 / 命中 ───────────────────── */

test('包围盒：TEXT 按对齐点与行高计算（不再是插入点）', () => {
  const entity = textEntity({
    points: [0, 0],
    halign: 1,
    valign: 2,
    alignmentPoint: [100, 100, 0],
  })
  const bounds = entityBounds(entity)
  // 字号 10：宽 12（2×10×0.6），ascent 8 / descent 2；水平居中、垂直居中
  assert.ok(Math.abs(bounds.minX - 94) < 1e-9)
  assert.ok(Math.abs(bounds.maxX - 106) < 1e-9)
  assert.ok(Math.abs(bounds.minY - 95) < 1e-9)
  assert.ok(Math.abs(bounds.maxY - 105) < 1e-9)
})

test('包围盒：MTEXT 覆盖多行范围与旋转', () => {
  const entity = {
    kind: 'mtext',
    layer: '标注',
    points: [0, 0],
    text: '甲\n乙',
    textHeight: 10,
    attachment: 1,
    rotation: Math.PI / 2,
  }
  const bounds = entityBounds(entity)
  // 旋转 90°：局部 +x（块宽 10）→ 世界 +y，局部 +y（高 20）→ 世界 −x
  assert.ok(Math.abs(bounds.minX - 0) < 1e-9)
  assert.ok(Math.abs(bounds.maxX - 20) < 1e-9)
  assert.ok(Math.abs(bounds.minY - 0) < 1e-9)
  assert.ok(Math.abs(bounds.maxY - 10) < 1e-9)
})

test('命中：文字块内距离 0，块外按到矩形的距离', () => {
  const entity = textEntity({ halign: 0, valign: 0, alignmentPoint: [0, 0, 0] })
  assert.equal(distanceToTextEntity(entity, 5, 5), 0)
  assert.ok(Math.abs(distanceToTextEntity(entity, 20, 0) - 8) < 1e-9)
  assert.ok(Math.abs(distanceToTextEntity(entity, 0, 20) - 12) < 1e-9)
})

test('框选：文字使用真实文字块四角（窗口全包 / 交叉碰到）', () => {
  const entity = textEntity({ halign: 1, valign: 2, alignmentPoint: [100, 100, 0] })
  const corners = entityPoints(entity)
  assert.equal(corners.length, 4)
  const inside = rectFromPoints(90, 90, 110, 110)
  assert.equal(entityWithinRect(entity, inside), true)
  const cross = rectFromPoints(99, 99, 200, 200)
  assert.equal(entityCrossesRect(entity, cross), true)
  const outside = rectFromPoints(0, 0, 50, 50)
  assert.equal(entityCrossesRect(entity, outside), false)
  assert.deepEqual(textEntityCorners(entity), corners)
  assert.deepEqual(textEntityBounds(entity), entityBounds(entity))
})

/* ───────────────────── 编辑器 API / 属性 ───────────────────── */

test('属性 API：改对齐/字高/旋转写入文档并可撤销；非法值整体拒绝', async () => {
  installDom()
  const { api } = await mountViewport()
  const [id] = api.editor.addEntities([
    { kind: 'text', layer: '标注', points: [0, 0], text: '测试', textHeight: 10 },
  ])
  const changed = api.setTextLayout(id, {
    halign: 1,
    valign: 2,
    rotation: Math.PI / 4,
    textHeight: 20,
  })
  assert.equal(changed.ok, true)
  const entity = api.editor.entities.find((item) => item.id === id)
  assert.equal(entity.halign, 1)
  assert.equal(entity.valign, 2)
  assert.equal(entity.textHeight, 20)
  assert.ok(Math.abs(entity.rotation - Math.PI / 4) < 1e-12)

  // 非法对齐：整体拒绝，不改任何字段
  const rejected = api.setTextLayout(id, { halign: 9, valign: 1 })
  assert.equal(rejected.ok, false)
  assert.equal(entity.valign, 2)

  // 撤销回到初始（字段被删除，回到缺省）
  api.undo()
  const restored = api.editor.entities.find((item) => item.id === id)
  assert.equal(restored.halign, undefined)
  assert.equal(restored.textHeight, 10)
})

test('属性面板快照：TEXT/MTEXT 的排版字段可见', async () => {
  installDom()
  const { api } = await mountViewport()
  const [textId, mtextId] = api.editor.addEntities([
    {
      kind: 'text',
      layer: '标注',
      points: [0, 0],
      text: '居中',
      textHeight: 10,
      halign: 1,
      valign: 2,
      alignmentPoint: [5, 5, 0],
    },
    {
      kind: 'mtext',
      layer: '标注',
      points: [10, 10],
      text: '甲\n乙',
      textHeight: 10,
      width: 100,
      attachment: 5,
      lineSpacing: 1.5,
    },
  ])
  api.editor.setSelection([textId])
  const text = api.selectionInfo().entities[0]
  assert.equal(text.halign, 1)
  assert.equal(text.valign, 2)
  assert.deepEqual(text.alignmentPoint, [5, 5, 0])
  api.editor.setSelection([mtextId])
  const mtext = api.selectionInfo().entities[0]
  assert.equal(mtext.attachment, 5)
  assert.equal(mtext.width, 100)
  assert.equal(mtext.lineSpacing, 1.5)
  assert.equal(mtext.text, '甲\n乙')
})

/** 属性面板挂载需要 DOM 桩里的 querySelector 等；这里只断言纯函数部分。 */
test('属性快照描述：MTEXT 种类中文与排版行', async () => {
  const { describeEntity } = await import('../properties.js')
  const rows = describeEntity({
    id: 1,
    kind: 'mtext',
    layer: '标注',
    points: [0, 0],
    text: '甲\n乙',
    style: 'Standard',
    textHeight: 10,
    width: 100,
    attachment: 5,
    lineSpacing: 1.5,
    direction: 1,
  })
  const map = new Map(rows)
  assert.equal(map.get('种类'), '多行文字')
  assert.equal(map.get('附着点'), '正中')
  assert.equal(map.get('参考宽度'), '100')
  assert.equal(map.get('行距'), '1.5 倍')
  assert.equal(map.get('方向'), '左→右')
})
