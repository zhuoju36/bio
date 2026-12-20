/**
 * 选中发光胖线的单元测试（node --test，无 DOM、无 three）。
 *
 * 钉住的决策点：
 *  - 端点数组只含选中构件，多选/去重/非法 id 跳过；
 *  - 板轮廓按 4 个角点闭合；
 *  - 发光参数落在任务裁决的范围内；
 *  - 选择变化时**旧几何被 dispose**（用替身计数），空选择不建任何对象。
 * 真实外观（线宽、additive 混合、遮挡）由截图验收，不在这里冒充。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  FAT_LINE,
  FAT_LINE_LAYERS,
  createFatLineIndex,
  createFatLineLayer,
  mergeFatLineSegments,
  selectedFatLineSegments,
  selectedFatLineSegmentsFromIndex,
} from './fat-line.js'

const MEMBERS = [
  { id: 1, from: [0, 0, 0], to: [0, 0, 3] },
  { id: 2, from: [0, 0, 3], to: [4, 0, 3] },
  { id: 3, from: [4, 0, 0], to: [4, 0, 3] },
]

test('fatLine：发光参数落在任务裁决的范围内，光晕比核心宽', () => {
  assert.ok(FAT_LINE.coreLineWidthPx >= 4 && FAT_LINE.coreLineWidthPx <= 6, '核心线宽 4–6px')
  assert.ok(
    FAT_LINE.glowLineWidthPx >= 10 && FAT_LINE.glowLineWidthPx <= 14,
    '光晕线宽 10–14px',
  )
  assert.ok(FAT_LINE.glowLineWidthPx > FAT_LINE.coreLineWidthPx, '光晕必须比核心宽')
  assert.ok(FAT_LINE.glowOpacity >= 0.18 && FAT_LINE.glowOpacity <= 0.28, '光晕 opacity 0.18–0.28')
  assert.deepEqual([...FAT_LINE_LAYERS], ['glow', 'core'], '先画光晕再画核心')
  assert.equal(FAT_LINE.selectedLineWidthPx, 3, '当前选中单层粗线 3 CSS px')
})

test('fatLine：选中 1 根 → 只有 1 段端点，数值逐位一致', () => {
  const positions = selectedFatLineSegments(MEMBERS, new Set([2]))
  assert.ok(positions instanceof Float32Array)
  assert.deepEqual([...positions], [0, 0, 3, 4, 0, 3])
})

test('fatLine：多选顺序跟随描述符顺序，未选中的不出现', () => {
  const positions = selectedFatLineSegments(MEMBERS, [3, 1])
  assert.deepEqual(
    [...positions],
    [0, 0, 0, 0, 0, 3, 4, 0, 0, 4, 0, 3],
    '按 entries 顺序（1 再 3），而不是 selectedIds 的顺序',
  )
})

test('fatLine：重复 id 只画一次（selectedIds 重复 / 描述符重复都去重）', () => {
  const duplicated = [...MEMBERS, { id: 2, from: [9, 9, 9], to: [8, 8, 8] }]
  const positions = selectedFatLineSegments(duplicated, [2, 2, 2])
  assert.deepEqual([...positions], [0, 0, 3, 4, 0, 3], '第二次出现的 id=2 不再画')
})

test('fatLine：未选中 / 未激活 / 畸形条目一律跳过，不抛异常', () => {
  const broken = [
    null,
    undefined,
    'member',
    { id: Number.NaN, from: [0, 0, 0], to: [1, 0, 0] }, // 非法 id
    { id: 4, from: [0, 0, 0], to: [1, 0, 0], inactive: true }, // 未激活
    { id: 5, from: [0, 0, 0], to: [0, 0, 0] }, // 零长
    { id: 6, from: [0, 0, 0], to: [Number.NaN, 0, 0] }, // NaN 坐标
    { id: 7, from: [0, 0, 0] }, // 缺 to
    { id: 8, corners: [[0, 0, 0], [1, 0, 0], [1, 1, 0]] }, // 角点不足 4 个
    { id: 9, corners: [[0, 0, 0], [1, 0, 0], [1, 1, 0], [Number.POSITIVE_INFINITY, 0, 0]] },
  ]
  const positions = selectedFatLineSegments(broken, [1, 2, 3, 4, 5, 6, 7, 8, 9])
  assert.equal(positions.length, 0, '没有一条可画')
  // 畸形输入整体不抛。
  assert.equal(selectedFatLineSegments(null, null).length, 0)
  assert.equal(selectedFatLineSegments(MEMBERS, null).length, 0)
  assert.equal(selectedFatLineSegments(MEMBERS, 42).length, 0, '非可迭代 selectedIds 视为空')
  assert.equal(selectedFatLineSegments(MEMBERS, ['abc', {}, null]).length, 0, '非法 id 元素被忽略')
})

test('fatLine：板按前 4 个角点闭合（与 wirePlateOutlineGeometry 同一判据）', () => {
  const plates = [
    {
      id: 11,
      corners: [
        [0, 0, 0],
        [2, 0, 0],
        [2, 2, 0],
        [0, 2, 0],
        [9, 9, 9], // 多出来的角点不参与（线框板也只画前 4 个）
      ],
    },
  ]
  const positions = selectedFatLineSegments(plates, [11])
  assert.equal(positions.length, 4 * 6, '4 段 × 2 顶点 × 3 分量')
  assert.deepEqual(
    [...positions],
    [
      0, 0, 0, 2, 0, 0,
      2, 0, 0, 2, 2, 0,
      2, 2, 0, 0, 2, 0,
      0, 2, 0, 0, 0, 0,
    ],
  )
})

test('fatLine：mergeFatLineSegments 拼接多块，丢弃半段与非有限值归零', () => {
  const merged = mergeFatLineSegments([
    new Float32Array([0, 0, 0, 1, 0, 0]),
    [2, 0, 0, 3, 0, 0, 4, 0, 0], // 半段（9 个数）只取前 6 个
    null,
  ])
  assert.deepEqual([...merged], [0, 0, 0, 1, 0, 0, 2, 0, 0, 3, 0, 0])
  const sanitized = mergeFatLineSegments([new Float32Array([Number.NaN, 1, 2, 3, 4, 5])])
  assert.deepEqual([...sanitized], [0, 1, 2, 3, 4, 5], 'NaN 写 0，避免上传坏坐标')
  assert.equal(mergeFatLineSegments(null).length, 0)
})

test('fatLine layer：选择变化时旧几何全部 dispose，新的一层替换它', () => {
  const created = []
  const added = []
  const removed = []
  let disposedCount = 0
  const layer = createFatLineLayer({
    create: (kind, positions) => {
      const entry = { kind, positions, object: { kind } }
      created.push(entry)
      return {
        ...entry,
        dispose: () => {
          disposedCount += 1
          entry.disposed = true
        },
      }
    },
    add: (object) => added.push(object),
    remove: (object) => removed.push(object),
  })

  const first = selectedFatLineSegments(MEMBERS, [1])
  assert.equal(layer.update(first), 2, '光晕 + 核心两层')
  assert.deepEqual(
    created.map((entry) => entry.kind),
    ['glow', 'core'],
    '先建光晕层（renderOrder 在下）',
  )
  assert.equal(added.length, 2)
  assert.equal(disposedCount, 0)

  const second = selectedFatLineSegments(MEMBERS, [1, 2])
  assert.equal(layer.update(second), 2)
  assert.equal(disposedCount, 2, '上一次的两层几何都被释放')
  assert.equal(removed.length, 2, '先从场景摘掉再释放')
  assert.ok(created[0].disposed && created[1].disposed)
  assert.equal(created[2].positions, second, '新几何用新端点数组')
  assert.equal(layer.size(), 2)

  layer.clear()
  assert.equal(disposedCount, 4)
  assert.equal(layer.size(), 0)
  assert.equal(layer.update(second), 2, 'clear 之后还能重建')
  layer.dispose()
  assert.equal(disposedCount, 6, 'dispose 与 clear 同一实现，可重复调用')
  layer.dispose()
  assert.equal(disposedCount, 6, '空层再 dispose 不重复释放')
})

test('fatLine layer：layers 只传 core 时只建单层实线（无光晕）', () => {
  const created = []
  const layer = createFatLineLayer({
    layers: ['core'],
    create: (kind) => {
      created.push(kind)
      return { object: { kind }, dispose: () => {} }
    },
  })
  assert.equal(layer.update(selectedFatLineSegments(MEMBERS, [1])), 1)
  assert.deepEqual(created, ['core'])
  assert.equal(layer.size(), 1)
})

test('fatLine layer：无选中 / 空端点不创建任何对象', () => {
  let createCalls = 0
  const layer = createFatLineLayer({
    create: () => {
      createCalls += 1
      return { object: {}, dispose: () => {} }
    },
  })
  assert.equal(layer.update(new Float32Array(0)), 0)
  assert.equal(layer.update(null), 0)
  assert.equal(layer.update(undefined), 0)
  assert.equal(layer.update([1, 2, 3]), 0, '不足一段（6 个数）不建对象')
  assert.equal(createCalls, 0)
  assert.equal(layer.size(), 0)
})

test('fatLine layer：某一层创建失败时另一层仍然保留（不整层清空）', () => {
  const layer = createFatLineLayer({
    create: (kind) => (kind === 'glow' ? null : { object: { kind }, dispose: () => {} }),
  })
  assert.equal(layer.update(selectedFatLineSegments(MEMBERS, [1])), 1)
  assert.equal(layer.size(), 1)
})

test('fatLine index：只按选中 id 取描述符，结果与全量扫描逐项一致', () => {
  const plates = [
    { id: 10, corners: [[0, 0, 0], [2, 0, 0], [2, 2, 0], [0, 2, 0]] },
    { id: 11, corners: [[3, 0, 0], [4, 0, 0], [4, 1, 0]] }, // 三角面：无发光线（旧口径只认 ≥4）
  ]
  const visuals = [
    { id: 20, corners: [[5, 0, 0], [6, 0, 0], [6, 1, 0], [5, 1, 0]], inactive: false },
    // 同一 id 既有板轮廓又有面视觉行：板轮廓在前，优先。
    { id: 10, corners: [[9, 9, 9], [8, 8, 8], [7, 7, 7], [6, 6, 6]] },
  ]
  const allEntries = [...MEMBERS, ...plates, ...visuals]
  const index = createFatLineIndex(allEntries)

  for (const selected of [
    [1],
    [3, 1],
    [10, 1, 20],
    [11],
    [1, 2, 3, 10, 20, 999],
    [],
  ]) {
    const fromIndex = selectedFatLineSegmentsFromIndex(index, new Set(selected))
    const scanned = selectedFatLineSegments(allEntries, new Set(selected))
    assert.deepEqual(
      [...fromIndex],
      [...scanned],
      `选中 ${JSON.stringify(selected)}：按 id 取与全量扫描必须一致`,
    )
  }

  // 同一 id 只出现一次：index 里板轮廓的 10 压过面视觉行的重复 10。
  const plateOnly = selectedFatLineSegmentsFromIndex(index, [10])
  assert.deepEqual([...plateOnly], [
    0, 0, 0, 2, 0, 0,
    2, 0, 0, 2, 2, 0,
    2, 2, 0, 0, 2, 0,
    0, 2, 0, 0, 0, 0,
  ])
  // 填充面视觉行（无轮廓批次）仍由索引提供发光角点。
  assert.deepEqual([...selectedFatLineSegmentsFromIndex(index, [20])], [
    5, 0, 0, 6, 0, 0,
    6, 0, 0, 6, 1, 0,
    6, 1, 0, 5, 1, 0,
    5, 1, 0, 5, 0, 0,
  ])
})

test('fatLine index：选中 id 之外的一条描述符都不查（不再扫描 8 万条）', () => {
  class TrackingMap extends Map {
    constructor(entries) {
      super(entries)
      this.gets = []
    }
    get(key) {
      this.gets.push(key)
      return super.get(key)
    }
  }
  const entries = Array.from({ length: 5000 }, (_, index) => ({
    id: index + 1,
    from: [index, 0, 0],
    to: [index, 0, 3],
  }))
  const built = createFatLineIndex(entries)
  const byId = new TrackingMap(built.byId)
  const index = { byId, order: built.order }
  const selected = new Set([7, 4321, 999999])
  const positions = selectedFatLineSegmentsFromIndex(index, selected)
  assert.deepEqual([...byId.gets].sort((a, b) => a - b), [7, 4321, 999999], '只查选中的 3 个 id')
  assert.equal(positions.length, 2 * 6, '只输出命中的 2 条线段')
  assert.deepEqual(
    [...positions],
    [6, 0, 0, 6, 0, 3, 4320, 0, 0, 4320, 0, 3],
    '输出顺序仍跟随描述符顺序',
  )
})

test('fatLine index：未激活先出现不占位，同 id 后面的可画描述符仍生效；坏条目被忽略', () => {
  const entries = [
    { id: 1, from: [0, 0, 0], to: [1, 0, 0], inactive: true },
    { id: 1, from: [0, 0, 0], to: [2, 0, 0] },
    { id: 2, from: [0, 0, 0], to: [0, 0, 0] }, // 零长
    { id: 2, corners: [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]] }, // 后面同 id 的板可画
    { id: 3, from: [0, 0, 0], to: [Number.NaN, 0, 0] },
    null,
  ]
  const index = createFatLineIndex(entries)
  assert.deepEqual([...selectedFatLineSegmentsFromIndex(index, [1])], [0, 0, 0, 2, 0, 0])
  assert.equal(selectedFatLineSegmentsFromIndex(index, [2]).length, 4 * 6, '零长条目不占位')
  assert.equal(selectedFatLineSegmentsFromIndex(index, [3]).length, 0)

  // 畸形索引 / 空选择不抛。
  assert.equal(selectedFatLineSegmentsFromIndex(null, [1]).length, 0)
  assert.equal(selectedFatLineSegmentsFromIndex(index, null).length, 0)
  assert.equal(selectedFatLineSegmentsFromIndex({}, [1]).length, 0)
  assert.equal(createFatLineIndex(null).byId.size, 0)
})
