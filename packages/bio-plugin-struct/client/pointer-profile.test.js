/**
 * 鼠标映射的单元测试（node --test，无 DOM、无 three）。
 *
 * 钉住的都是**决策点**：与 CAD3D 同款映射下左键/中键/右键分别做什么、
 * 绘制态是否优先、拖多远才算拖拽、框选方向是窗口还是交叉。真实相机行为
 * 由视口 + 截图验收；这里只钉"映射表"，不冒充。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  boxMode,
  isDrag,
  orbitMouseButtons,
  selectionModeFor,
} from './pointer-profile.js'

test('默认映射与 CAD3D 同款：左键 null（选择/框选）、中键平移、右键旋转', () => {
  assert.deepEqual(orbitMouseButtons(), { LEFT: null, MIDDLE: 'pan', RIGHT: 'rotate' })
  // 修饰键**不改映射**：Shift/Ctrl/Meta 的互换交给 OrbitControls 自己。
  // 这只是同一条固定映射的重复断言，防止有人又把 Ctrl+右键改成 dolly。
  assert.deepEqual(orbitMouseButtons({}), { LEFT: null, MIDDLE: 'pan', RIGHT: 'rotate' })
  assert.deepEqual(orbitMouseButtons(null), { LEFT: null, MIDDLE: 'pan', RIGHT: 'rotate' })
})

test('绘制态优先：左键归点画（null），右键也不抢（右键=取消绘制）', () => {
  assert.deepEqual(orbitMouseButtons({ drawing: true }), {
    LEFT: null,
    MIDDLE: 'pan',
    RIGHT: null,
  })
  // 畸形 state（字符串 / 数字）不能把相机映射弄坏。
  assert.deepEqual(orbitMouseButtons('drawing'), {
    LEFT: null,
    MIDDLE: 'pan',
    RIGHT: 'rotate',
  })
})

test('isDrag：严格大于阈值才算拖拽', () => {
  assert.equal(isDrag({ x: 0, y: 0 }, { x: 4, y: 0 }, 4), false, '正好等于阈值不算')
  assert.equal(isDrag({ x: 0, y: 0 }, { x: 4.01, y: 0 }, 4), true)
  assert.equal(isDrag({ x: 0, y: 0 }, { x: 3, y: 4 }, 4), true, '3-4-5 斜拖')
  assert.equal(isDrag({ x: 10, y: 10 }, { x: 10, y: 10 }), false)
  assert.equal(isDrag({ x: 0, y: 0 }, { x: 1, y: 0 }, 0), true, '阈值 0 = 一动就算')
})

test('isDrag：缺坐标 / NaN / Infinity 一律 false（坏事件不能开始框选）', () => {
  assert.equal(isDrag(null, { x: 1, y: 1 }), false)
  assert.equal(isDrag({ x: 0, y: 0 }, undefined), false)
  assert.equal(isDrag({ x: Number.NaN, y: 0 }, { x: 100, y: 0 }), false)
  assert.equal(isDrag({ x: 0, y: 0 }, { x: Number.POSITIVE_INFINITY, y: 0 }), false)
  // 坏阈值回落到 4：3px 位移仍不算拖拽。
  assert.equal(isDrag({ x: 0, y: 0 }, { x: 3, y: 0 }, Number.NaN), false)
})

test('boxMode：左→右 window，右→左 crossing，等宽按更严格的 window', () => {
  assert.equal(boxMode(10, 100), 'window')
  assert.equal(boxMode(100, 10), 'crossing')
  assert.equal(boxMode(50, 50), 'window')
  assert.equal(boxMode(Number.NaN, 100), 'window')
  assert.equal(boxMode(100, Number.NaN), 'window')
})

test('selectionModeFor：Ctrl/Meta 切换 > Shift 追加 > 替换', () => {
  assert.equal(selectionModeFor({}), 'replace')
  assert.equal(selectionModeFor({ shift: true }), 'add')
  assert.equal(selectionModeFor({ ctrl: true }), 'toggle')
  assert.equal(selectionModeFor({ meta: true }), 'toggle')
  assert.equal(selectionModeFor({ shift: true, ctrl: true }), 'toggle')
  assert.equal(selectionModeFor(undefined), 'replace')
})

test('selectionModeFor：DOM 事件的 shiftKey/ctrlKey/metaKey 也认（视口直接传事件）', () => {
  assert.equal(selectionModeFor({ shiftKey: true }), 'add')
  assert.equal(selectionModeFor({ ctrlKey: true }), 'toggle')
  assert.equal(selectionModeFor({ metaKey: true }), 'toggle')
  assert.equal(selectionModeFor({ shiftKey: false }), 'replace')
  assert.equal(selectionModeFor({ shiftKey: true, ctrlKey: true }), 'toggle')
})
