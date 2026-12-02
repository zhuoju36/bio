/**
 * 框选几何的单元测试（node --test，无 DOM、无 three）。
 *
 * 钉住的是**决策点**：窗口选择要"完全包含"、交叉选择要"碰到就选"，
 * 以及退化情况（零面积矩形、退化成点的线段、完全在外、端点恰在边界）。
 * 这些错误在截图里看不出来（只是"多选了一根"），只能靠单测。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { pickScreenBox } from './picker.ts'
import {
  normalizeBox,
  pointInBox,
  segmentInsideBox,
  segmentIntersectsBox,
  selectInBox,
} from './box-select.ts'
import type { BoxActors } from './box-select.ts'

/** 100×100 的参考矩形。 */
const BOX = { left: 0, top: 0, right: 100, bottom: 100 }

const asActors = (value: unknown): BoxActors<number> => value as unknown as BoxActors<number>

test('normalizeBox：反向拖拽也得到同一个闭区间矩形', () => {
  assert.deepEqual(normalizeBox({ x: 10, y: 20 }, { x: 30, y: 50 }), {
    left: 10,
    top: 20,
    right: 30,
    bottom: 50,
  })
  assert.deepEqual(normalizeBox({ x: 30, y: 50 }, { x: 10, y: 20 }), {
    left: 10,
    top: 20,
    right: 30,
    bottom: 50,
  })
  assert.equal(normalizeBox(null, { x: 1, y: 1 }), null)
  assert.equal(normalizeBox({ x: Number.NaN, y: 0 }, { x: 1, y: 1 }), null)
})

test('pointInBox：点在内部/边界选中，外部不选，坏输入 false', () => {
  assert.equal(pointInBox([50, 50], BOX), true)
  assert.equal(pointInBox([0, 0], BOX), true, '左上角在闭区间内')
  assert.equal(pointInBox([100, 100], BOX), true, '右下角在闭区间内')
  assert.equal(pointInBox([-1, 50], BOX), false)
  assert.equal(pointInBox([50, 100.5], BOX), false)
  assert.equal(pointInBox([50], BOX), false, '缺 y 不猜 0')
  assert.equal(pointInBox([Number.NaN, 50], BOX), false)
  assert.equal(pointInBox([50, 50], null), false)
})

test('segmentIntersectsBox：完全在内 / 完全在外 / 穿过 / 端点在内', () => {
  assert.equal(segmentIntersectsBox([10, 10], [90, 90], BOX), true, '完全在内算相交')
  assert.equal(segmentIntersectsBox([-50, 50], [-10, 50], BOX), false, '完全在外')
  assert.equal(segmentIntersectsBox([-50, 50], [150, 50], BOX), true, '横穿')
  assert.equal(segmentIntersectsBox([-50, -50], [150, 150], BOX), true, '斜穿')
  assert.equal(segmentIntersectsBox([50, 50], [150, 50], BOX), true, '一端在内向外伸')
  assert.equal(segmentIntersectsBox([50, 50], [100, 50], BOX), true, '端点落在边界上')
  assert.equal(segmentIntersectsBox([101, 0], [101, 100], BOX), false, '贴边外侧不算')
})

test('segmentInsideBox：只有两端都在内才算（边界算内）', () => {
  assert.equal(segmentInsideBox([10, 10], [90, 90], BOX), true)
  assert.equal(segmentInsideBox([0, 0], [100, 100], BOX), true, '角点边界仍算包含')
  assert.equal(segmentInsideBox([50, 50], [150, 50], BOX), false, '一端在外 = 部分跨越')
  assert.equal(segmentInsideBox([-10, 50], [110, 50], BOX), false, '两端都在外但横穿')
})

test('退化：退化成点的线段按点判定', () => {
  assert.equal(segmentIntersectsBox([50, 50], [50, 50], BOX), true)
  assert.equal(segmentIntersectsBox([150, 150], [150, 150], BOX), false)
  assert.equal(segmentIntersectsBox([0, 0], [0, 0], BOX), true, '边界上的点')
  assert.equal(segmentInsideBox([50, 50], [50, 50], BOX), true)
  assert.equal(segmentInsideBox([150, 150], [150, 150], BOX), false)
})

test('退化：零面积矩形（只横向拖 / 只点一下）', () => {
  const horizontal = { left: 0, top: 50, right: 100, bottom: 50 }
  assert.equal(segmentIntersectsBox([50, 0], [50, 100], horizontal), true, '竖线穿过横线')
  assert.equal(segmentIntersectsBox([150, 0], [150, 100], horizontal), false, '交点 x 在范围外')
  assert.equal(segmentIntersectsBox([0, 60], [100, 60], horizontal), false, '平行且不在线上')
  assert.equal(segmentIntersectsBox([0, 50], [100, 50], horizontal), true, '与线重合')

  const pointBox = { left: 50, top: 50, right: 50, bottom: 50 }
  assert.equal(segmentIntersectsBox([40, 40], [60, 60], pointBox), true, '斜线正好过该点')
  assert.equal(segmentIntersectsBox([40, 41], [60, 61], pointBox), false, '差一点')
  assert.equal(segmentIntersectsBox([50, 50], [50, 50], pointBox), true)
  assert.equal(segmentInsideBox([50, 50], [50, 50], pointBox), true)
})

test('selectInBox：窗口要完全包含，交叉碰到就选', () => {
  const actors: BoxActors<number> = {
    nodes: [
      { id: 1, point: [50, 50] },
      { id: 2, point: [150, 50] },
      { id: 3, point: [0, 0] },
    ],
    segments: [
      { id: 10, a: [10, 10], b: [90, 90] }, // 完全在内
      { id: 11, a: [50, 50], b: [150, 50] }, // 一半在外（部分跨越）
    ],
  }
  const windowed = selectInBox(actors, BOX, 'window')
  assert.deepEqual(windowed.segments, [10], '窗口选择不选部分跨越的构件')
  assert.deepEqual(windowed.points, [1, 3], '结点只看投影点，边界点算内')

  const crossing = selectInBox(actors, BOX, 'crossing')
  assert.deepEqual(crossing.segments, [10, 11], '交叉会选择碰到的构件')
  assert.deepEqual(crossing.points, [1, 3], '结点两模式一致')
})

test('selectInBox：板的多条边必须一起判定（窗口要求全部在内）', () => {
  const actors: BoxActors<number> = {
    segments: [
      { id: 20, a: [10, 10], b: [90, 10] },
      { id: 20, a: [90, 10], b: [90, 90] },
      { id: 20, a: [90, 90], b: [10, 90] },
      { id: 20, a: [10, 90], b: [10, 10] },
      // 同样四条边，但整体跨出右边界。
      { id: 21, a: [50, 10], b: [150, 10] },
      { id: 21, a: [150, 10], b: [150, 90] },
      { id: 21, a: [150, 90], b: [50, 90] },
      { id: 21, a: [50, 90], b: [50, 10] },
    ],
  }
  assert.deepEqual(selectInBox(actors, BOX, 'window').segments, [20])
  assert.deepEqual(selectInBox(actors, BOX, 'crossing').segments, [20, 21])
})

test('selectInBox：非法 id 忽略、结果去重且保持输入顺序', () => {
  const actors = asActors({
    nodes: [
      { id: Number.NaN, point: [50, 50] },
      { id: 5, point: [50, 50] },
      { id: 5, point: [60, 60] },
      { id: 0, point: [50, 50] },
      { id: -3, point: [50, 50] },
      { id: 7, point: [50, 50] },
    ],
    segments: [
      { id: 2, a: [10, 10], b: [20, 20] },
      { id: 2, a: [20, 20], b: [30, 30] },
      { id: 1.5, a: [10, 10], b: [20, 20] },
      { id: 9, a: [10, 10], b: [20, 20] },
    ],
  })
  const result = selectInBox(actors, BOX, 'crossing')
  assert.deepEqual(result.points, [5, 7])
  assert.deepEqual(result.segments, [2, 9])
})

test('selectInBox：畸形输入不抛异常，返回空结果', () => {
  assert.deepEqual(selectInBox(null, BOX, 'window'), { points: [], segments: [] })
  assert.deepEqual(selectInBox(asActors({ nodes: 'nope', segments: 42 }), BOX, 'crossing'), {
    points: [],
    segments: [],
  })
  const actors = asActors({
    nodes: [{ id: 1, point: null }, { id: 2, point: [Number.POSITIVE_INFINITY, 0] }],
    segments: [{ id: 3, a: null, b: [10, 10] }, { id: 4, a: [1, 2], b: ['x', 4] }, null],
  })
  assert.deepEqual(selectInBox(actors, BOX, 'window'), { points: [], segments: [] })
  assert.deepEqual(selectInBox(actors, BOX, 'crossing'), { points: [], segments: [] })
  // 坏矩形（normalizeBox 返回 null）不选任何东西。
  assert.deepEqual(selectInBox(actors, null, 'window'), { points: [], segments: [] })
})

test('pickScreenBox：框中的候选再过一道统一可选性过滤', () => {
  const actors: BoxActors<number> = {
    nodes: [
      { id: 1, point: [50, 50] },
      { id: 2, point: [60, 60] },
    ],
    segments: [
      { id: 10, a: [10, 10], b: [90, 90] },
      { id: 11, a: [10, 20], b: [90, 20] },
    ],
  }
  const hiddenSegments = new Set([11])
  const hiddenPoints = new Set([2])
  const filtered = pickScreenBox(actors, BOX, 'window', (id, role) =>
    role === 'segment' ? !hiddenSegments.has(id) : !hiddenPoints.has(id),
  )
  assert.deepEqual(filtered, { points: [1], segments: [10] }, '隐藏的结点/构件被框选过滤掉')
  // 不传过滤回调 = 不过滤（内核不替领域层猜隐藏口径）。
  assert.deepEqual(pickScreenBox(actors, BOX, 'window'), {
    points: [1, 2],
    segments: [10, 11],
  })
})
