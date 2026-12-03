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
import type { BoxActors, ScreenBox } from './box-select.ts'

/** 100×100 的参考矩形。 */
const BOX = { left: 0, top: 0, right: 100, bottom: 100 }

const asActors = (value: unknown): BoxActors<number> => value as unknown as BoxActors<number>

/**
 * 参考实现（对照用）：**不带包围盒预筛**的 Liang–Barsky，逐行照搬 70777f52 的
 * 旧 `segmentIntersectsBox`。用来证明预筛只提前返回、不改变任何结论。
 */
function referenceIntersects(
  a: readonly [number, number],
  b: readonly [number, number],
  box: ScreenBox,
): boolean {
  const dx = b[0] - a[0]
  const dy = b[1] - a[1]
  const p = [-dx, dx, -dy, dy]
  const q = [a[0] - box.left, box.right - a[0], a[1] - box.top, box.bottom - a[1]]
  let t0 = 0
  let t1 = 1
  for (let index = 0; index < 4; index += 1) {
    const pi = p[index]
    const qi = q[index]
    if (pi === undefined || qi === undefined) continue
    if (pi === 0) {
      if (qi < 0) return false
      continue
    }
    const ratio = qi / pi
    if (pi < 0) {
      if (ratio > t1) return false
      if (ratio > t0) t0 = ratio
    } else {
      if (ratio < t0) return false
      if (ratio < t1) t1 = ratio
    }
  }
  return true
}

/** 参考实现（对照用）：旧 window 语义——两端点都在闭区间内。 */
function referenceInside(
  a: readonly [number, number],
  b: readonly [number, number],
  box: ScreenBox,
): boolean {
  return (
    a[0] >= box.left &&
    a[0] <= box.right &&
    a[1] >= box.top &&
    a[1] <= box.bottom &&
    b[0] >= box.left &&
    b[0] <= box.right &&
    b[1] >= box.top &&
    b[1] <= box.bottom
  )
}

/** 固定种子 PRNG（mulberry32）：对照测试必须可复现，不能每次跑不同线段。 */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let value = state
    value = Math.imul(value ^ (value >>> 15), value | 1)
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61)
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296
  }
}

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
  // 包围盒退化成 (x,y) 一个点：仍在闭区间内命中，差 0.001px 就不命中。
  assert.equal(segmentIntersectsBox([100, 100], [100, 100], BOX), true, '右下角点')
  assert.equal(segmentIntersectsBox([100.001, 100], [100.001, 100], BOX), false, '边界外 0.001px')
  assert.equal(segmentInsideBox([100, 100], [100, 100], BOX), true)
})

test('退化：零面积矩形（只横向拖 / 只点一下）', () => {
  const horizontal = { left: 0, top: 50, right: 100, bottom: 50 }
  assert.equal(segmentIntersectsBox([50, 0], [50, 100], horizontal), true, '竖线穿过横线')
  assert.equal(segmentIntersectsBox([150, 0], [150, 100], horizontal), false, '交点 x 在范围外')
  assert.equal(segmentIntersectsBox([0, 60], [100, 60], horizontal), false, '平行且不在线上')
  assert.equal(segmentIntersectsBox([0, 50], [100, 50], horizontal), true, '与线重合')

  const vertical = { left: 50, top: 0, right: 50, bottom: 100 }
  assert.equal(segmentIntersectsBox([0, 50], [100, 50], vertical), true, '横线穿过竖线')
  assert.equal(segmentIntersectsBox([0, 50], [49.5, 50], vertical), false, '差 0.5px 在竖线左侧')
  assert.equal(segmentIntersectsBox([49.5, 10], [49.5, 90], vertical), false, 'bbox 贴竖线但整体在左')
  assert.equal(segmentIntersectsBox([50, 10], [50, 90], vertical), true, '与竖线重合')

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

test('包围盒预筛：bbox 恰好贴框边/贴框角仍按真实关系判定', () => {
  // 竖线整个压在框的右边界上：bbox.maxX === right，闭区间内算命中/包含。
  assert.equal(segmentIntersectsBox([100, 10], [100, 90], BOX), true, '贴右边界的竖线相交')
  assert.equal(segmentInsideBox([100, 10], [100, 90], BOX), true, '贴右边界的竖线被包含')

  // 横线整个压在下边界上：bbox.maxY === bottom。
  assert.equal(segmentIntersectsBox([10, 100], [90, 100], BOX), true, '贴下边界的横线相交')
  assert.equal(segmentInsideBox([10, 100], [90, 100], BOX), true, '贴下边界的横线被包含')

  // 线段从框外伸到左上角，bbox 的 maxX/maxY 都恰好等于 0：只碰到角点也算相交。
  assert.equal(segmentIntersectsBox([-50, -50], [0, 0], BOX), true, 'bbox 贴左上角、真实只碰角点')
  assert.equal(segmentInsideBox([-50, -50], [0, 0], BOX), false, '部分在框外不算包含')

  // 端点恰好落在左边界（bbox.maxX === 0），相交；往里收 0.5px 就是 bbox 分离。
  assert.equal(segmentIntersectsBox([-10, 10], [0, 90], BOX), true, '端点落左边界')
  assert.equal(segmentIntersectsBox([-10, 10], [-0.5, 90], BOX), false, '同方向但差 0.5px 在框外')
})

test('包围盒预筛：bbox 与框重叠但线段实际不相交时不命中', () => {
  // 从左上角外侧掠过：bbox = [-10,5]×[-10,5] 与 BOX 重叠，但线段不进入框。
  assert.equal(segmentIntersectsBox([-10, 5], [5, -10], BOX), false, 'bbox 覆盖左上角但线段擦过外侧')
  // 右下角同理：bbox = [95,110]×[95,110] 与 BOX 重叠，线段从右下角外侧掠过。
  assert.equal(segmentIntersectsBox([95, 110], [110, 95], BOX), false, 'bbox 覆盖右下角但线段擦过外侧')

  // selectInBox 也不能因为 bbox 重叠就选中（crossing 仍要真实相交）。
  const actors: BoxActors<number> = {
    segments: [
      { id: 31, a: [-10, 5], b: [5, -10] },
      { id: 32, a: [95, 110], b: [110, 95] },
    ],
  }
  assert.deepEqual(selectInBox(actors, BOX, 'crossing').segments, [], 'bbox 重叠不等于相交')
  assert.deepEqual(selectInBox(actors, BOX, 'window').segments, [], '两端在外也不算包含')
})

test('包围盒预筛：反向端点与正向等价（bbox 与参数方向无关）', () => {
  assert.equal(segmentIntersectsBox([90, 90], [10, 10], BOX), true, '反向的完全在内')
  assert.equal(segmentIntersectsBox([10, 10], [90, 90], BOX), true, '正向的完全在内')
  assert.equal(segmentInsideBox([90, 90], [10, 10], BOX), true)
  assert.equal(segmentInsideBox([150, 50], [50, 50], BOX), false, '反向的一端在外')
  assert.equal(segmentIntersectsBox([150, 50], [50, 50], BOX), true, '反向的一半在外仍相交')
})

test('selectInBox：同一 id 的多条边在预筛后仍按 some/every 聚合', () => {
  const actors: BoxActors<number> = {
    segments: [
      // id 40：一条边与框相交，另一条完全在外 → crossing 选中、window 不选。
      { id: 40, a: [-50, 50], b: [50, 50] },
      { id: 40, a: [-50, -50], b: [-50, -10] },
      // id 41：所有边都在内 → 两模式都选。
      { id: 41, a: [10, 10], b: [90, 10] },
      { id: 41, a: [90, 10], b: [90, 90] },
      // id 42：所有边都在外 → 两模式都不选（预筛不能凭空造出 id）。
      { id: 42, a: [-50, -50], b: [-10, -10] },
      { id: 42, a: [-50, -10], b: [-10, -10] },
    ],
  }
  assert.deepEqual(selectInBox(actors, BOX, 'window').segments, [41])
  assert.deepEqual(selectInBox(actors, BOX, 'crossing').segments, [40, 41])
})

test('对照：包围盒预筛与旧的无预筛实现结果完全一致（2000 条随机线段 × 7 个矩形）', () => {
  // 固定种子：失败可复现；覆盖贴边（0/50/100/150）、框外、连续坐标。
  const random = mulberry32(20260703)
  const coordinate = (): number => {
    const pick = random()
    if (pick < 0.1) return 0
    if (pick < 0.18) return 100
    if (pick < 0.26) return 50
    if (pick < 0.32) return -50
    if (pick < 0.38) return 150
    return Math.round((random() * 240 - 70) * 1000) / 1000
  }

  // 每 10 条里安排一条退化点 / 水平 / 竖直线段，其余为任意方向。
  const lines: { a: readonly [number, number]; b: readonly [number, number] }[] = []
  for (let index = 0; index < 2000; index += 1) {
    const kind = index % 10
    if (kind === 0) {
      const x = coordinate()
      const y = coordinate()
      lines.push({ a: [x, y], b: [x, y] })
    } else if (kind === 1) {
      const y = coordinate()
      lines.push({ a: [coordinate(), y], b: [coordinate(), y] })
    } else if (kind === 2) {
      const x = coordinate()
      lines.push({ a: [x, coordinate()], b: [x, coordinate()] })
    } else {
      lines.push({ a: [coordinate(), coordinate()], b: [coordinate(), coordinate()] })
    }
  }

  // 普通矩形、点、零高、零宽、全覆盖（让裁剪真正跑）、全不覆盖。
  const boxes: readonly ScreenBox[] = [
    BOX,
    { left: 20, top: 30, right: 70, bottom: 80 },
    { left: 50, top: 50, right: 50, bottom: 50 },
    { left: 0, top: 50, right: 100, bottom: 50 },
    { left: 50, top: 0, right: 50, bottom: 100 },
    { left: -200, top: -200, right: 200, bottom: 200 },
    { left: 300, top: 300, right: 400, bottom: 400 },
  ]

  // 每 4 条线段共用一个 id（模拟板的四条边），同时覆盖 some/every 聚合。
  const actors: BoxActors<number> = {
    segments: lines.map((line, index) => ({
      id: Math.floor(index / 4) + 1,
      a: line.a,
      b: line.b,
    })),
  }

  for (const box of boxes) {
    const crossingExpected: number[] = []
    const windowExpected: number[] = []
    for (let start = 0; start < lines.length; start += 4) {
      const id = start / 4 + 1
      let any = false
      let all = true
      for (let offset = 0; offset < 4; offset += 1) {
        const line = lines[start + offset]
        if (line === undefined) continue
        any = any || referenceIntersects(line.a, line.b, box)
        all = all && referenceInside(line.a, line.b, box)
      }
      if (any) crossingExpected.push(id)
      if (all) windowExpected.push(id)
    }

    assert.deepEqual(
      selectInBox(actors, box, 'crossing').segments,
      crossingExpected,
      `crossing 聚合不一致 @ ${JSON.stringify(box)}`,
    )
    assert.deepEqual(
      selectInBox(actors, box, 'window').segments,
      windowExpected,
      `window 聚合不一致 @ ${JSON.stringify(box)}`,
    )

    // 单线段判定逐条对照：预筛只允许更早返回，不允许改变结论。
    for (const [index, line] of lines.entries()) {
      assert.equal(
        segmentIntersectsBox(line.a, line.b, box),
        referenceIntersects(line.a, line.b, box),
        `crossing 单线段不一致 @ ${JSON.stringify(box)} #${index}`,
      )
      assert.equal(
        segmentInsideBox(line.a, line.b, box),
        referenceInside(line.a, line.b, box),
        `window 单线段不一致 @ ${JSON.stringify(box)} #${index}`,
      )
    }
  }
})
