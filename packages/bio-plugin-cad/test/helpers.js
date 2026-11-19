/**
 * editor 测试共用的夹具与工具。
 */
import { DraftEditor } from '../client/editor.js'

export const DRAWING = {
  layers: ['0', '轴网', '梁'],
  entities: [
    { kind: 'line', rawType: 'LINE', layer: '梁', points: [0, 0, 6, 0] },
    { kind: 'line', rawType: 'LINE', layer: '梁', points: [6, 0, 6, 4] },
    { kind: 'circle', rawType: 'CIRCLE', layer: '轴网', points: [0, 4, 0.3] },
    { kind: 'text', rawType: 'TEXT', layer: '轴网', points: [3, 2], text: 'B1' },
  ],
}

export function makeEditor() {
  const editor = new DraftEditor()
  editor.load(DRAWING)
  return editor
}

export function makeTrimEditor(extra = []) {
  const editor = new DraftEditor()
  editor.load({
    layers: ['梁'],
    entities: [
      { kind: 'line', layer: '梁', points: [0, 0, 10, 0] },
      { kind: 'line', layer: '梁', points: [5, -5, 5, 5] },
      ...extra,
    ],
  })
  return editor
}

/** 坐标比较：圆角/倒角涉及三角函数，不能用严格相等。 */
export function nearPoints(actual, expected, tolerance = 1e-9) {
  return (
    actual.length === expected.length &&
    actual.every((value, index) => Math.abs(value - expected[index]) <= tolerance)
  )
}

export function makeCornerEditor() {
  const editor = new DraftEditor()
  editor.load({
    layers: ['梁'],
    entities: [
      { kind: 'line', layer: '梁', points: [0, 0, 10, 0] },
      { kind: 'line', layer: '梁', points: [0, 0, 0, 10] },
    ],
  })
  return editor
}

export function makeTransformEditor() {
  const editor = new DraftEditor()
  editor.load({
    layers: ['梁', '标注'],
    entities: [
      { kind: 'line', layer: '梁', points: [0, 0, 10, 0] },
      { kind: 'text', layer: '标注', points: [2, 3], text: 'B1' },
    ],
  })
  return editor
}

/** 角度近似比较。 */
export function near(actual, expected, tolerance = 1e-9) {
  return Math.abs(actual - expected) <= tolerance
}
