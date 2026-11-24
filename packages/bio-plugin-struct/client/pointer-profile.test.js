/**
 * 鼠标指针 profile 的单元测试（node --test，无 DOM、无 three）。
 *
 * 钉住的都是**决策点**：两个 profile 下左键/右键/修饰键分别做什么、
 * 绘制态是否优先、拖多远才算拖拽、框选方向是窗口还是交叉。真实相机行为
 * 由视口 + 截图验收；这里只钉"映射表"，不冒充。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  DEFAULT_POINTER_PROFILE,
  POINTER_PROFILES,
  boxMode,
  isDrag,
  isPointerProfile,
  mouseButtonsFor,
  selectionModeFor,
} from './pointer-profile.js'

test('POINTER_PROFILES：rhino 在前（默认），sap 保留', () => {
  assert.deepEqual([...POINTER_PROFILES], ['rhino', 'sap'])
  assert.equal(DEFAULT_POINTER_PROFILE, 'rhino')
  assert.equal(isPointerProfile('rhino'), true)
  assert.equal(isPointerProfile('sap'), true)
  assert.equal(isPointerProfile('autocad'), false)
  assert.equal(isPointerProfile(null), false)
})

test('rhino：左键恒为 null（点击拾取、拖拽框选，永不旋转）', () => {
  for (const modifiers of [{}, { shift: true }, { ctrl: true }, { meta: true }]) {
    const buttons = mouseButtonsFor('rhino', modifiers)
    assert.equal(buttons.LEFT, null, `LEFT 必须是 null：${JSON.stringify(modifiers)}`)
    assert.equal(buttons.MIDDLE, 'pan')
  }
})

test('rhino：右键拖＝旋转，Shift 仍给 rotate（OrbitControls 才会换成平移）', () => {
  assert.equal(mouseButtonsFor('rhino').RIGHT, 'rotate')
  // 关键：不能写成 'pan'——OrbitControls 的 PAN+Shift 会反变成旋转。
  assert.equal(mouseButtonsFor('rhino', { shift: true }).RIGHT, 'rotate')
  assert.equal(mouseButtonsFor('rhino', { ctrl: true }).RIGHT, 'dolly')
  assert.equal(mouseButtonsFor('rhino', { meta: true }).RIGHT, 'dolly')
})

test('sap：旧映射保留（左键旋转、Shift+左键改 PAN、右键无相机动作）', () => {
  assert.deepEqual(mouseButtonsFor('sap'), { LEFT: 'rotate', MIDDLE: 'pan', RIGHT: null })
  assert.deepEqual(mouseButtonsFor('sap', { shift: true }), {
    LEFT: 'pan',
    MIDDLE: 'pan',
    RIGHT: null,
  })
  // sap 下右键始终不做相机动作：右键是菜单（与旧方案一致）。
  assert.equal(mouseButtonsFor('sap', { ctrl: true }).RIGHT, null)
})

test('绘制态优先：左键归点画（null），右键也不抢（右键=取消绘制）', () => {
  for (const profile of POINTER_PROFILES) {
    for (const modifiers of [{}, { shift: true }, { ctrl: true }, { meta: true }]) {
      const buttons = mouseButtonsFor(profile, { ...modifiers, drawing: true })
      assert.equal(buttons.LEFT, null, `${profile} 绘制态 LEFT 必须 null`)
      assert.equal(buttons.RIGHT, null, `${profile} 绘制态 RIGHT 必须 null`)
      assert.equal(buttons.MIDDLE, 'pan')
    }
  }
})

test('坏 profile / 坏修饰键：不抛异常，按 rhino 默认处理', () => {
  assert.deepEqual(mouseButtonsFor('autocad'), mouseButtonsFor('rhino'))
  assert.deepEqual(mouseButtonsFor(null), mouseButtonsFor('rhino'))
  // 畸形 modifiers（字符串真值）不应被当成"按住了 Shift"。
  assert.deepEqual(mouseButtonsFor('rhino', { shift: 'yes', ctrl: 1 }), mouseButtonsFor('rhino'))
  assert.deepEqual(mouseButtonsFor('rhino', null), mouseButtonsFor('rhino'))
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
