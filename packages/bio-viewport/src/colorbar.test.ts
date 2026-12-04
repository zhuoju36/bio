/**
 * 色条 DOM 渲染器的单元测试（node --test + 最小 DOM 替身，无浏览器）。
 *
 * 钉住：
 *  1. P340 结构：标题 → 刻度列（左）→ 颜色条（右）→ 可选脚注；
 *     `children[1]` 仍是"刻度 + 条"的一行（旧验收脚本按这个下标读几何）；
 *  2. dataset 定位器：`tickSide` / `barHeight` / `barWidth` / `degraded`；
 *  3. 空刻度 / 空脚注 / NaN 尺寸：不抛异常、不把 NaN 写进 style；
 *  4. D/C 无脚注：`note:''` 时脚注 `display:none`，`innerText` 不会读到；
 *  5. 深浅色契约：所有颜色声明都是 CSS 变量，本文件不出现固定色值。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { COLORBAR_CLASS, createColorbar } from './colorbar.ts'
import { LEGEND_BAR_HEIGHT, LEGEND_BAR_HEIGHT_NARROW, LEGEND_TOKEN_VARS } from './legend.ts'
import {
  createFakeDocument,
  fakeStyleValue,
  type FakeDocument,
  type FakeElement,
} from './testing/fake-dom.ts'

interface Mounted {
  readonly doc: FakeDocument
  readonly parent: FakeElement
  readonly view: ReturnType<typeof createColorbar>
  readonly root: FakeElement
}

function mount(): Mounted {
  const doc = createFakeDocument()
  const parent = doc.createElement('div')
  const view = createColorbar({
    parent: parent as unknown as Element,
    document: doc as unknown as Document,
  })
  return { doc, parent, view, root: view.element as unknown as FakeElement }
}

const row = (root: FakeElement): FakeElement => root.children[1] as FakeElement
const ticks = (root: FakeElement): FakeElement => row(root).children[0] as FakeElement
const swatch = (root: FakeElement): FakeElement => row(root).children[1] as FakeElement
const note = (root: FakeElement): FakeElement => root.children[2] as FakeElement

/** 断言一段 style 文本只通过 CSS 变量给颜色。 */
function assertTokenOnly(styleText: string): void {
  assert.ok(!/#[0-9a-f]{3,8}\b/i.test(styleText), `出现固定色值：${styleText}`)
  assert.ok(!/\brgba?\(/i.test(styleText), `出现固定 rgb 色值：${styleText}`)
}

test('结构：标题、刻度列（左）、颜色条（右）、脚注；P340 下标不变', () => {
  const { view, root } = mount()
  const layout = view.render(
    {
      title: '位移 (mm)',
      ticks: ['12.000', '6.000', '0.000'],
      gradient: 'linear-gradient(to top, red, blue)',
      note: '',
    },
    { width: 1600, height: 900, windowWidth: 1600 },
  )
  assert.equal(root.className, COLORBAR_CLASS)
  assert.equal(root.children.length, 3)
  assert.equal(root.children[0]?.tagName, 'DIV', '标题')
  assert.equal(row(root).children.length, 2, '一行：刻度 + 条')
  assert.equal(ticks(root).tagName, 'DIV')
  assert.equal(swatch(root).tagName, 'DIV')
  assert.equal(view.visible, true)
  assert.equal(fakeStyleValue(root, 'display'), 'block')
  assert.equal(fakeStyleValue(root, 'left'), `${layout.left}px`)
  assert.equal(fakeStyleValue(root, 'top'), `${layout.top}px`)
  assert.equal(fakeStyleValue(root, 'width'), `${layout.titleWidth}px`)
  assert.equal(root.children[0]?.textContent, '位移 (mm)')
  assert.equal(ticks(root).children.length, 3)
  assert.equal(ticks(root).children[0]?.textContent, '12.000')
  // 需求 7：刻度标签右对齐（等宽数字已在基础样式里）。
  assert.match(ticks(root).style.cssText, /text-align:\s*right/, '刻度列右对齐')
  assert.match(ticks(root).style.cssText, /font-variant-numeric:\s*tabular-nums/, '等宽数字')
  for (const tick of ticks(root).children) {
    assert.match(tick.style.cssText, /text-align:\s*right/, '每个刻度也右对齐')
  }
  assert.equal(fakeStyleValue(swatch(root), 'height'), `${layout.barHeight}px`)
  assert.equal(fakeStyleValue(swatch(root), 'width'), `${layout.barWidth}px`)
  assert.equal(fakeStyleValue(swatch(root), 'background'), 'linear-gradient(to top, red, blue)')
  // P340 定位器
  assert.equal(root.dataset.tickSide, 'left')
  assert.equal(root.dataset.barHeight, String(LEGEND_BAR_HEIGHT))
  assert.equal(root.dataset.barWidth, '20')
  assert.equal(root.dataset.degraded, 'false')
  assert.equal(root.dataset.tickCount, '3')
  assert.equal(root.dataset.hasNote, 'false')
  assert.equal(fakeStyleValue(note(root), 'display'), 'none')
})

test('窄屏：传入窄窗口后条高 240，dataset 同步', () => {
  const { view, root } = mount()
  view.render({ title: 'D/C', ticks: ['1.0000'], gradient: 'linear-gradient(to top, red)' }, {
    width: 900,
    height: 700,
    windowWidth: 1000,
  })
  assert.equal(root.dataset.barHeight, String(LEGEND_BAR_HEIGHT_NARROW))
  assert.equal(fakeStyleValue(swatch(root), 'height'), `${LEGEND_BAR_HEIGHT_NARROW}px`)
})

test('脚注：非空时显示；D/C 传空串时隐藏且 innerText 无脚注', () => {
  const { view, root } = mount()
  view.render({ title: 't', ticks: [], gradient: '', note: '阶次 1 · 0.123 Hz' }, { width: 1600, height: 900 })
  assert.equal(fakeStyleValue(note(root), 'display'), 'block')
  assert.equal(note(root).textContent, '阶次 1 · 0.123 Hz')
  assert.equal(root.dataset.hasNote, 'true')

  view.render({ title: 't', ticks: [], gradient: '', note: '' }, { width: 1600, height: 900 })
  assert.equal(fakeStyleValue(note(root), 'display'), 'none')
  assert.equal(note(root).textContent, '')
  assert.equal(root.dataset.hasNote, 'false')
})

test('空 / NaN 输入：不抛异常、不写 NaN、退化仍可见', () => {
  const { view, root } = mount()
  const layout = view.render({}, { width: Number.NaN, height: Number.POSITIVE_INFINITY })
  assert.equal(view.visible, true)
  assert.equal(root.dataset.tickCount, '0')
  for (const [name, value] of Object.entries({
    left: fakeStyleValue(root, 'left'),
    top: fakeStyleValue(root, 'top'),
    width: fakeStyleValue(root, 'width'),
  })) {
    assert.ok(!value.includes('NaN'), `${name} 写入了 NaN：${value}`)
  }
  assert.ok(Number.isFinite(layout.left) && layout.left >= 0)
  // 空渐变回落到主题变量，而不是空 background。
  assert.ok(fakeStyleValue(swatch(root), 'background').includes('var('))
})

test('hide / destroy：幂等、移除元素、不再写内容', () => {
  const { view, root, parent } = mount()
  view.render({ title: 'x', ticks: ['1'] }, { width: 1600, height: 900 })
  view.hide()
  assert.equal(view.visible, false)
  assert.equal(fakeStyleValue(root, 'display'), 'none')

  view.destroy()
  assert.equal(view.visible, false)
  assert.equal(parent.children.includes(root), false)
  assert.equal(root.children.length, 0)
  assert.doesNotThrow(() => view.destroy())
  assert.doesNotThrow(() => view.render({ title: 'after' }, { width: 1600, height: 900 }))
})

test('深浅色契约：颜色全部来自 CSS 变量，不出现固定色值', () => {
  const { view, root } = mount()
  view.render({ title: 't', ticks: ['1'], gradient: 'linear-gradient(to top, red)' }, {
    width: 1600,
    height: 900,
  })
  const styles = [
    root.style.cssText,
    root.children[0]?.style.cssText ?? '',
    ticks(root).style.cssText,
    swatch(root).style.cssText,
    note(root).style.cssText,
  ]
  for (const text of styles) assertTokenOnly(text)
  for (const name of [
    LEGEND_TOKEN_VARS.title,
    LEGEND_TOKEN_VARS.tick,
    LEGEND_TOKEN_VARS.note,
    LEGEND_TOKEN_VARS.border,
  ]) {
    assert.ok(styles.some((text) => text.includes(`var(${name}`)), `样式缺少变量 ${name}`)
  }
  // 默认 background 也必须是变量（渐变由调用方给的时候才写具体值）。
  view.render({ title: 't', ticks: ['1'] }, { width: 1600, height: 900 })
  assert.ok(fakeStyleValue(swatch(root), 'background').includes(`var(${LEGEND_TOKEN_VARS.rampLow})`))
})

test('可注入 document：没有全局 document 的 Node 里也能建', () => {
  const doc = createFakeDocument()
  const parent = doc.createElement('div')
  const view = createColorbar({ parent: parent as unknown as Element, document: doc as unknown as Document })
  assert.equal(parent.children.length, 1)
  view.destroy()
  assert.equal(parent.children.length, 0)
})
