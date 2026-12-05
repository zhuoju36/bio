/**
 * DXF 导入计划（`planDxfImport`）的**决策点**测试。
 *
 * 这些用例锁的是"导入一张真实图纸时，用户能不能预判会建出什么"：
 *
 *  - 单位 / 标高 / 吸附容差换算成米，坐标误差为 0（不是"看起来对"）；
 *  - 多段线**逐段**成构件（L 形 → 2 段），闭合多段线含闭合段；
 *  - 圆弧 / 圆按段数离散，报告最大弦高误差；
 *  - 端点吸附是**确定性**的（同一份图纸两次计划逐位相同），吸附后共享同一坐标；
 *  - 完全重复的段去重、零长段点名；同层 frame / link 冲突按 SAP2000 规则取 frame；
 *  - 不猜属性：缺截面留空并可追溯，连接缺刚度**明确报错**；v8 不再有图层材料。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createDraftService, createMemoryBackend } from '@building-in-one/bio-draft'
import type { DraftEntity } from '@building-in-one/bio-draft'

import {
  DXF_UNIT_SCALE,
  DxfRulesError,
  planDxfImport,
} from './plan-dxf.ts'
import type { DxfImportRules } from './plan-dxf.ts'

/** 内存图纸 → 可读取的 `DraftDocument`。 */
async function drawingOf(entities: readonly DraftEntity[]) {
  return createDraftService(createMemoryBackend({ entities })).open(new Uint8Array([1]))
}

function line(layer: string, points: readonly number[], rawType = 'LINE'): DraftEntity {
  return { kind: 'line', rawType, layer, points }
}

const BEAM: DxfImportRules = { units: 'mm', layers: { BEAM: { target: 'frame', zOffset: 0 } } }

function assertClose(actual: number, expected: number, tolerance = 1e-12, label = ''): void {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${label} 期望 ${expected}，实际 ${actual}（容差 ${tolerance}）`,
  )
}

/* ───────────────────────────── 单位换算 ───────────────────────────── */

test('单位换算：五种图纸单位都按各自比例缩放到米', async () => {
  const expected: Record<keyof typeof DXF_UNIT_SCALE, number> = {
    mm: 1,
    cm: 10,
    m: 1000,
    in: 25.4,
    ft: 304.8,
  }
  // 图纸上 1000 个单位长，换算后分别是 1 m / 10 m / 1000 m / 25.4 m / 304.8 m。
  assert.deepEqual(DXF_UNIT_SCALE, {
    mm: 0.001,
    cm: 0.01,
    m: 1,
    in: 0.0254,
    ft: 0.3048,
  })

  const document = await drawingOf([line('BEAM', [0, 0, 1000, 0])])
  for (const [units, metres] of Object.entries(expected) as [keyof typeof expected, number][]) {
    const plan = planDxfImport(document, {
      units,
      layers: { BEAM: { target: 'frame', zOffset: 4 } },
    })
    assert.equal(plan.frames.length, 1, `${units}：应有 1 根框架`)
    const [from, to] = plan.frames[0]!.points
    assert.deepEqual(from, [0, 0, 4], `${units}：起点`)
    assertClose(to[0], metres, 1e-12, `${units}：长度`)
    assert.equal(to[2], 4, `${units}：标高取图层映射，不随单位缩放`)
  }
})

test('单位：未知单位 / 负容差 / 段数越界都是可读错误', async () => {
  const document = await drawingOf([line('BEAM', [0, 0, 1, 1])])
  const bad = (rules: unknown) =>
    planDxfImport(document, rules as DxfImportRules)

  assert.throws(
    () => bad({ units: 'mile', layers: {} }),
    (error: unknown) =>
      error instanceof DxfRulesError && error.code === 'dxf-units-invalid',
    '未知单位应报 dxf-units-invalid',
  )
  assert.throws(
    () => bad({ units: 'mm', snapTolerance: -1, layers: {} }),
    /吸附容差/,
  )
  assert.throws(
    () => bad({ units: 'mm', arcSegments: 0, layers: {} }),
    /整圆离散段数/,
  )
  assert.throws(
    () => bad({ units: 'mm', arcSegments: 2.5, layers: {} }),
    /整圆离散段数/,
  )
  // P6.2：没有 units 时按图纸 `$INSUNITS` 预填；内存图纸没有该变量 → 不猜，
  // 要求显式给单位（猜错会让整张图差 1000 倍且不报错）。
  assert.throws(
    () => bad({ layers: {} }),
    (error: unknown) =>
      error instanceof DxfRulesError && error.code === 'dxf-units-required',
    '缺单位且图纸无 $INSUNITS 应报 dxf-units-required',
  )
  assert.throws(() => bad({ units: 'mm' }), /图层映射表/)
  // P6.1 的 `z` 已改名 `zOffset`：不静默当成偏移（`z: 4` 的语义说不清）。
  assert.throws(
    () => bad({ units: 'mm', layers: { BEAM: { target: 'frame', z: 4 } } }),
    (error: unknown) =>
      error instanceof DxfRulesError && error.code === 'dxf-layer-z-renamed',
    '旧字段 z 应报 dxf-layer-z-renamed',
  )
})

/* ───────────────────────────── 多段线 ───────────────────────────── */

test('多段线：L 形逐段成框架（2 段），不是一根斜梁', async () => {
  const document = await drawingOf([
    {
      kind: 'polyline',
      rawType: 'LWPOLYLINE',
      layer: 'BEAM',
      points: [0, 0, 3000, 0, 3000, 2000],
    },
  ])
  const plan = planDxfImport(document, BEAM)

  assert.equal(plan.frames.length, 2)
  assert.deepEqual(plan.frames[0]!.points, [
    [0, 0, 0],
    [3, 0, 0],
  ])
  assert.deepEqual(plan.frames[1]!.points, [
    [3, 0, 0],
    [3, 2, 0],
  ])
  assert.equal(plan.skipped.length, 0)
})

test('多段线：闭合多段线包含首尾闭合段', async () => {
  // 闭合多段线按 DXF 惯例以"重复首顶点"表达：A, B, C, A。
  const document = await drawingOf([
    {
      kind: 'polyline',
      rawType: 'LWPOLYLINE',
      layer: 'BEAM',
      points: [0, 0, 3000, 0, 3000, 2000, 0, 0],
    },
  ])
  const plan = planDxfImport(document, BEAM)

  assert.equal(plan.frames.length, 3, '三条边：A→B、B→C、C→A')
  // 最后一段回到起点——这就是闭合段。
  assert.deepEqual(plan.frames[2]!.points, [
    [3, 2, 0],
    [0, 0, 0],
  ])
})

test('多段线：顶点不足 / 重复顶点（零长段）逐段点名，不影响好段', async () => {
  const document = await drawingOf([
    { kind: 'polyline', rawType: 'LWPOLYLINE', layer: 'BEAM', points: [0, 0] },
    {
      kind: 'polyline',
      rawType: 'LWPOLYLINE',
      layer: 'BEAM',
      points: [0, 0, 0, 0, 1000, 0],
    },
  ])
  const plan = planDxfImport(document, BEAM)

  assert.equal(plan.frames.length, 1, '只有 (0,0) → (1,0) 那一段有效')
  const reasons = plan.skipped.map((entry) => entry.code)
  assert.deepEqual(reasons, ['geometry-invalid', 'zero-length'])
})

/* ───────────────────────────── 圆弧 / 圆 ───────────────────────────── */

test('圆：按 arcSegments 离散成首尾相接的框架，报告最大弦高误差', async () => {
  const document = await drawingOf([
    { kind: 'circle', rawType: 'CIRCLE', layer: 'BEAM', points: [0, 0, 1000] },
  ])
  const plan = planDxfImport(document, { ...BEAM, arcSegments: 16 })

  assert.equal(plan.frames.length, 16)
  // 每段首尾相接：第 i 段的终点 = 第 i+1 段的起点。
  for (let index = 0; index + 1 < plan.frames.length; index += 1) {
    assert.deepEqual(plan.frames[index]!.points[1], plan.frames[index + 1]!.points[0])
  }
  // 闭合：最后一段终点 = 第一段起点。
  assert.deepEqual(
    plan.frames[plan.frames.length - 1]!.points[1],
    plan.frames[0]!.points[0],
  )
  // 弦高 = r(1 − cos(π/n))，半径 1 m、16 段。
  const expected = 1 - Math.cos(Math.PI / 16)
  assertClose(plan.stats.maxChordHeight, expected, 1e-12, '弦高误差')

  // 段数变化：32 段时弦高约为原来的 1/4。
  const finer = planDxfImport(document, { ...BEAM, arcSegments: 32 })
  assert.equal(finer.frames.length, 32)
  assertClose(finer.stats.maxChordHeight, 1 - Math.cos(Math.PI / 32), 1e-12)
  assert.ok(
    finer.stats.maxChordHeight < plan.stats.maxChordHeight / 3.5,
    '段数加倍，弦高误差应显著下降',
  )
})

test('圆弧：半圆按比例分段（16 段/整圆 → 8 段），弦高用实际圆心角', async () => {
  const document = await drawingOf([
    {
      kind: 'arc',
      rawType: 'ARC',
      layer: 'BEAM',
      points: [0, 0, 1000, 0, Math.PI],
    },
  ])
  const plan = planDxfImport(document, { ...BEAM, arcSegments: 16 })

  assert.equal(plan.frames.length, 8)
  assertClose(
    plan.stats.maxChordHeight,
    1 - Math.cos(Math.PI / 8 / 2),
    1e-12,
    '半圆 8 段的弦高',
  )
  // 端点：0 rad 在 (1,0)，π rad 在 (−1,0)。
  assertClose(plan.frames[0]!.points[0][0], 1, 1e-12)
  assertClose(plan.frames[0]!.points[0][1], 0, 1e-12)
  assertClose(plan.frames[7]!.points[1][0], -1, 1e-12)
  assertClose(plan.frames[7]!.points[1][1], 0, 1e-12)
})

test('圆弧：0 / 负 / 2π 倍数圆心角按有界归一化（≤ 0 跨 0 补整圈）', async () => {
  // 每种情况断言的是同一个口径：离散段数与弦高都来自 arcSweep，不是两套算法。
  const cases: readonly { readonly start: number; readonly end: number; readonly sweep: number }[] = [
    { start: 0, end: 0, sweep: Math.PI * 2 }, // 0 → 整圆（旧 while 也是这个语义）
    { start: Math.PI, end: 0, sweep: Math.PI }, // 负差值：跨 0，半圆
    { start: 0, end: Math.PI * 2, sweep: Math.PI * 2 }, // 恰好 2π → 整圆
    { start: 0, end: Math.PI * 4, sweep: Math.PI * 2 }, // 2π 的整数倍 → 整圆
    { start: 1e-16, end: 0, sweep: Math.PI * 2 }, // 极小的负差值也补整圈
  ]
  for (const { start, end, sweep } of cases) {
    const document = await drawingOf([
      { kind: 'arc', rawType: 'ARC', layer: 'BEAM', points: [0, 0, 1000, start, end] },
    ])
    const plan = planDxfImport(document, { ...BEAM, arcSegments: 8 })
    const steps = Math.max(1, Math.ceil((8 * sweep) / (Math.PI * 2)))
    assert.equal(plan.frames.length, steps, `start=${start} end=${end} 的段数`)
    assertClose(
      plan.stats.maxChordHeight,
      1 - Math.cos(sweep / steps / 2),
      1e-12,
      `start=${start} end=${end} 的弦高`,
    )
    // 起点 = 圆心 + r·(cos start, sin start)：负角度 / 跨 0 不改变起点。
    assertClose(plan.frames[0]!.points[0][0], Math.cos(start), 1e-12, '起点 x')
    assertClose(plan.frames[0]!.points[0][1], Math.sin(start), 1e-12, '起点 y')
  }
})

test('圆弧：极端浮点角度有界处理，差值溢出 ±Infinity 时显式跳过而不是死循环', async () => {
  // 回归：旧实现 `while (delta <= 0) delta += 2π` 在 delta = -Infinity 时
  // 永远无法变正（−Infinity + 2π 仍是 −Infinity），planDxfImport 会挂住；
  // delta = -1e308 则要循环 ~1e307 次。这条用例若回归会直接超时。
  const hugeSweep = await drawingOf([
    // start = 0、end = −1e308：差值是有限数，取模一次就能归一，不按量级循环。
    { kind: 'arc', rawType: 'ARC', layer: 'BEAM', points: [0, 0, 1000, 0, -1e308] },
  ])
  const swept = planDxfImport(hugeSweep, { ...BEAM, arcSegments: 8 })
  assert.ok(swept.frames.length >= 1 && swept.frames.length <= 8, '有限差值应正常离散')
  for (const frame of swept.frames) {
    for (const point of frame.points) {
      for (const component of point) {
        assert.ok(Number.isFinite(component), '有限差值不能产出 NaN 坐标')
      }
    }
  }
  assert.ok(Number.isFinite(swept.stats.maxChordHeight), '弦高不能是 NaN')

  // 差值溢出成 ±Infinity：角度已失去几何意义，显式跳过（不猜整圆）。
  const overflow: readonly { readonly start: number; readonly end: number }[] = [
    { start: Number.MAX_VALUE, end: -Number.MAX_VALUE }, // end − start = −Infinity
    { start: -Number.MAX_VALUE, end: Number.MAX_VALUE }, // end − start = +Infinity
  ]
  for (const { start, end } of overflow) {
    const document = await drawingOf([
      { kind: 'arc', rawType: 'ARC', layer: 'BEAM', points: [0, 0, 1000, start, end] },
    ])
    const plan = planDxfImport(document, { ...BEAM, arcSegments: 8 })
    assert.equal(plan.frames.length, 0)
    assert.deepEqual(plan.skipped.map((entry) => entry.code), ['arc-degenerate'])
    assert.match(plan.skipped[0]?.reason ?? '', /差值溢出/)
  }
})

test('圆弧：半径 ≤ 0 或起止角缺失 → 跳过并说明原因', async () => {
  const document = await drawingOf([
    { kind: 'circle', rawType: 'CIRCLE', layer: 'BEAM', points: [0, 0, 0] },
    { kind: 'arc', rawType: 'ARC', layer: 'BEAM', points: [0, 0, 1000] },
  ])
  const plan = planDxfImport(document, BEAM)

  assert.equal(plan.frames.length, 0)
  assert.deepEqual(
    plan.skipped.map((entry) => entry.code),
    ['arc-degenerate', 'arc-degenerate'],
  )
})

/* ───────────────────────────── 吸附 ───────────────────────────── */

test('吸附：1 mm 内的端点合并成同一坐标（默认容差）', async () => {
  const document = await drawingOf([
    line('BEAM', [0, 0, 1000, 0]),
    // 与上一根梁的右端点相差 0.5 mm。
    line('BEAM', [1000.5, 0, 2000, 0]),
  ])
  const plan = planDxfImport(document, BEAM)

  assert.equal(plan.frames.length, 2)
  assert.equal(plan.snapPairs, 1)
  assert.equal(plan.stats.snapPairs, 1)
  // 两个端点写成**同一个**坐标（派生 nodeKey 才会合并）。
  assert.deepEqual(plan.frames[0]!.points[1], plan.frames[1]!.points[0])
})

test('吸附：略超阈值（2 mm > 1 mm）不合并，报告为 0 对', async () => {
  const document = await drawingOf([
    line('BEAM', [0, 0, 1000, 0]),
    line('BEAM', [1002, 0, 2000, 0]),
  ])
  const plan = planDxfImport(document, BEAM)

  assert.equal(plan.snapPairs, 0)
  assert.notDeepEqual(plan.frames[0]!.points[1], plan.frames[1]!.points[0])
})

test('吸附：容差可显式关掉（0 = 不合并）', async () => {
  const document = await drawingOf([
    line('BEAM', [0, 0, 1000, 0]),
    line('BEAM', [1000.5, 0, 2000, 0]),
  ])
  const plan = planDxfImport(document, { ...BEAM, snapTolerance: 0 })
  assert.equal(plan.snapPairs, 0)
})

test('吸附：容差大于段长时两端并成一点 → 零长段被点名（不是静默丢弃）', async () => {
  const document = await drawingOf([
    line('BEAM', [0, 0, 1000, 0]),
    // 0.5 mm 长的小段，默认 1 mm 容差会把两端并成一个点。
    line('BEAM', [1000, 0, 1000.5, 0]),
  ])
  const plan = planDxfImport(document, BEAM)

  assert.equal(plan.frames.length, 1)
  assert.deepEqual(
    plan.skipped.map((entry) => entry.code),
    ['zero-length-after-snap'],
  )
  assert.match(plan.skipped[0]!.reason, /snapTolerance/)
})

test('吸附：跨图层同标高合并、不同标高不合并', async () => {
  const rules: DxfImportRules = {
    units: 'mm',
    layers: {
      A: { target: 'frame', zOffset: 0 },
      B: { target: 'frame', zOffset: 0 },
      C: { target: 'frame', zOffset: 4 },
    },
  }
  const document = await drawingOf([
    line('A', [0, 0, 1000, 0]),
    // B 的首点比 A 的尾点偏 0.5 mm（在 1 mm 容差内）。
    line('B', [1000.5, 0, 1000, 1000]),
    line('C', [1000, 0, 1000, 1000]),
  ])
  const plan = planDxfImport(document, rules)

  // A 尾 / B 首在 (1,0,0) 附近 0.5 mm → 吸附；C 在 z=4，同 xy 不合并。
  assert.equal(plan.snapPairs, 1)
  assert.deepEqual(plan.frames[0]!.points[1], plan.frames[1]!.points[0])
  assert.notDeepEqual(plan.frames[1]!.points[1], plan.frames[2]!.points[0])
})

/* ───────────────────────────── 去重 / 零长 ───────────────────────────── */

test('去重：同层同目标的完全重复段只保留第一条，并计入 duplicates', async () => {
  const document = await drawingOf([
    line('BEAM', [0, 0, 3000, 0]),
    line('BEAM', [3000, 0, 0, 0], 'LINE'), // 反向的同一条线
    line('BEAM', [0, 0, 3000, 0]),
  ])
  const plan = planDxfImport(document, BEAM)

  assert.equal(plan.frames.length, 1)
  assert.equal(plan.duplicates, 2)
  assert.equal(plan.stats.duplicates, 2)
})

test('去重：不同图层 / 不同目标不算重复', async () => {
  const rules: DxfImportRules = {
    units: 'mm',
    layers: {
      BEAM: { target: 'frame', zOffset: 0 },
      COLUMN: { target: 'frame', zOffset: 0 },
    },
  }
  const document = await drawingOf([
    line('BEAM', [0, 0, 1000, 0]),
    line('COLUMN', [0, 0, 1000, 0]),
  ])
  const plan = planDxfImport(document, rules)

  assert.equal(plan.frames.length, 2)
  assert.equal(plan.duplicates, 0)
})

test('零长段：小于 1e-9 m 的线段跳过并点名', async () => {
  const document = await drawingOf([line('BEAM', [500, 500, 500, 500])])
  const plan = planDxfImport(document, BEAM)

  assert.equal(plan.frames.length, 0)
  assert.deepEqual(plan.skipped.map((entry) => entry.code), ['zero-length'])
  assert.match(plan.skipped[0]!.reason, /零长度/)
})

/* ───────────────────────────── 层映射 / 属性 ───────────────────────────── */

test('同层冲突：大小写不同的同名图层同时声明 frame 与 link → frame 优先并记 note', async () => {
  const rules = {
    units: 'mm',
    layers: {
      BEAM: { target: 'frame', zOffset: 0, sectionId: 'sec-7' },
      beam: { target: 'link', zOffset: 0, stiffness: [0, 0, 1e6, 0, 0, 0] },
    },
  } as unknown as DxfImportRules
  const document = await drawingOf([line('Beam', [0, 0, 1000, 0])])
  const plan = planDxfImport(document, rules)

  assert.equal(plan.frames.length, 1, 'frame 优先')
  assert.equal(plan.links.length, 0)
  assert.equal(plan.frames[0]!.sectionId, 'sec-7')
  assert.ok(
    plan.notes.some((note) => note.includes('SAP2000') && note.includes('框架')),
    `应记录冲突取舍：${plan.notes.join(' | ')}`,
  )
})

test('图层：未列出的层忽略（layer-not-mapped），显式 ignore 用 layer-ignored', async () => {
  const rules: DxfImportRules = {
    units: 'mm',
    layers: {
      BEAM: { target: 'frame', zOffset: 0 },
      TEXT: { target: 'ignore', zOffset: 0 },
    },
  }
  const document = await drawingOf([
    line('BEAM', [0, 0, 1000, 0]),
    line('AXIS', [-1, 0, 2, 0]),
    { kind: 'text', rawType: 'TEXT', layer: 'TEXT', points: [0, 1], text: 'KL1' },
  ])
  const plan = planDxfImport(document, rules)

  assert.equal(plan.frames.length, 1)
  assert.deepEqual(
    plan.skipped.map((entry) => [entry.code, entry.layer]),
    [
      ['layer-not-mapped', 'AXIS'],
      ['layer-ignored', 'TEXT'],
    ],
  )
  // 图纸里所有图层都出现在报告里（含空图层 / 被忽略的图层）。
  assert.deepEqual(
    plan.stats.layers.map((layer) => [layer.name, layer.target, layer.frames]),
    [
      ['AXIS', 'ignore', 0],
      ['BEAM', 'frame', 1],
      ['TEXT', 'ignore', 0],
    ],
  )
})

test('图元种类：POINT / TEXT / other 在映射图层上跳过并分类', async () => {
  const document = await drawingOf([
    { kind: 'point', rawType: 'POINT', layer: 'BEAM', points: [0, 0] },
    { kind: 'text', rawType: 'TEXT', layer: 'BEAM', points: [0, 0], text: 'KL1' },
    { kind: 'other', rawType: 'HATCH', layer: 'BEAM', points: [] },
  ])
  const plan = planDxfImport(document, BEAM)

  assert.equal(plan.frames.length, 0)
  assert.deepEqual(
    plan.skipped.map((entry) => [entry.rawType, entry.code]),
    [
      ['POINT', 'kind-unsupported'],
      ['TEXT', 'kind-unsupported'],
      ['HATCH', 'kind-unsupported'],
    ],
  )
  // 样条 / 块 / REGION 不在 P6.2：note 要点明归 P6.3。
  assert.ok(plan.notes.some((note) => note.includes('HATCH') && note.includes('P6.3')))
})

test('属性：不给截面就留空并记 note（不编属性）', async () => {
  const document = await drawingOf([line('BEAM', [0, 0, 1000, 0])])
  const plan = planDxfImport(document, BEAM)

  assert.equal(plan.frames[0]!.sectionId, undefined)
  assert.ok(
    plan.notes.some((note) => note.includes('截面') && note.includes('sectionId')),
    `应说明缺截面：${plan.notes.join(' | ')}`,
  )
})

test('属性：给了引用就原样带出（框架与连接）', async () => {
  const rules: DxfImportRules = {
    units: 'mm',
    layers: {
      BEAM: { target: 'frame', zOffset: 4, sectionId: 'sec-11' },
      SPRING: { target: 'link', zOffset: 4, stiffness: [0, 0, 1e6, 0, 0, 0], sectionId: 'sec-13' },
    },
  }
  const document = await drawingOf([
    line('BEAM', [0, 0, 1000, 0]),
    line('SPRING', [0, 0, 1000, 0]),
  ])
  const plan = planDxfImport(document, rules)

  assert.equal(plan.frames.length, 1)
  assert.equal(plan.frames[0]!.sectionId, 'sec-11')
  assert.equal(plan.links.length, 1)
  assert.deepEqual(plan.links[0]!.stiffness, [0, 0, 1e6, 0, 0, 0])
  assert.equal(plan.links[0]!.positions[0][2], 4)
})

test('连接：缺刚度是**明确错误**（不静默 0）', async () => {
  const document = await drawingOf([line('SPRING', [0, 0, 1000, 0])])
  assert.throws(
    () => planDxfImport(document, { units: 'mm', layers: { SPRING: { target: 'link', zOffset: 0 } } }),
    (error: unknown) =>
      error instanceof DxfRulesError &&
      error.code === 'dxf-stiffness-missing' &&
      /不静默取 0/.test(error.message),
  )
  // 六个全 0 同样是错误：0 = 该分量不连接。
  assert.throws(
    () =>
      planDxfImport(document, {
        units: 'mm',
        layers: { SPRING: { target: 'link', zOffset: 0, stiffness: [0, 0, 0, 0, 0, 0] } },
      }),
    (error: unknown) => error instanceof DxfRulesError && error.code === 'dxf-stiffness-all-zero',
  )
})

test('规则校验：非有限 zOffset / 非正截面 id / 框架带刚度都可读报错', async () => {
  const document = await drawingOf([line('BEAM', [0, 0, 1000, 0])])
  // zOffset 可省略（缺省 0）——P6.2 起它不是必填；但给了就必须是有限数。
  assert.equal(planDxfImport(document, { units: 'mm', layers: { BEAM: { target: 'frame' } } }).frames.length, 1)
  assert.throws(
    () =>
      planDxfImport(document, {
        units: 'mm',
        layers: { BEAM: { target: 'frame', zOffset: Number.NaN } },
      }),
    (error: unknown) => error instanceof DxfRulesError && error.code === 'dxf-layer-z-invalid',
  )
  // v6 数字 id：按 ADR-0059 映射成 `sec-N`，并在 notes 里显式说明。
  const mapped = planDxfImport(document, {
    units: 'mm',
    layers: { BEAM: { target: 'frame', zOffset: 0, sectionId: 7 } },
  } as unknown as DxfImportRules)
  assert.equal(mapped.frames[0]!.sectionId, 'sec-7')
  assert.ok(
    mapped.notes.some((note) => note.includes('sec-7') && note.includes('v6')),
    `数字 id 必须映射并记 note：${mapped.notes.join(' | ')}`,
  )
  // 无法映射的字符串 id 显式失败，不猜一条截面。
  assert.throws(
    () =>
      planDxfImport(document, {
        units: 'mm',
        layers: { BEAM: { target: 'frame', zOffset: 0, sectionId: 'sec-0' } },
      }),
    /正整数/,
  )
  assert.throws(
    () =>
      planDxfImport(document, {
        units: 'mm',
        layers: { BEAM: { target: 'frame', zOffset: 0, stiffness: [1, 0, 0, 0, 0, 0] } },
      }),
    /刚度只对 target="link" 有效/,
  )
})

/* ───────────────────────────── 报告 / 确定性 ───────────────────────────── */

test('报告计数：图元 / 构件 / 连接 / 跳过 / 吸附 / 去重 / 弦高 / 按层', async () => {
  const rules: DxfImportRules = {
    units: 'mm',
    snapTolerance: 0.001,
    arcSegments: 8,
    layers: {
      BEAM: { target: 'frame', zOffset: 0, sectionId: 'sec-1' },
      SPRING: { target: 'link', zOffset: 0, stiffness: [0, 0, 1e6, 0, 0, 0] },
      TEXT: { target: 'ignore', zOffset: 0 },
    },
  }
  const document = await drawingOf([
    line('BEAM', [0, 0, 3000, 0]),
    line('BEAM', [3000, 0, 3000, 2000]),
    line('BEAM', [3000, 0, 3000, 2000]), // 重复
    line('BEAM', [3000.5, 2000, 6000, 2000]), // 与上一根的端点差 0.5 mm → 吸附
    line('SPRING', [0, 0, 3000, 0]),
    { kind: 'circle', rawType: 'CIRCLE', layer: 'BEAM', points: [0, 0, 500] },
    { kind: 'text', rawType: 'TEXT', layer: 'TEXT', points: [0, 0], text: 'KL' },
    line('AXIS', [0, -1000, 6000, -1000]),
  ])
  const plan = planDxfImport(document, rules)

  // 3 根梁（其中一根重复被去掉）+ 8 段圆弧 = 11 根框架
  assert.equal(plan.stats.frames, 11)
  assert.equal(plan.stats.links, 1)
  assert.equal(plan.stats.entities, 8)
  assert.equal(plan.stats.duplicates, 1)
  assert.equal(plan.stats.snapPairs, 1)
  assert.ok(plan.stats.maxChordHeight > 0)
  assert.deepEqual(
    plan.stats.layers.map((layer) => layer.name),
    ['AXIS', 'BEAM', 'SPRING', 'TEXT'],
  )
  const beamLayer = plan.stats.layers.find((layer) => layer.name === 'BEAM')!
  assert.equal(beamLayer.entities, 5)
  assert.equal(beamLayer.frames, 11)
  assert.equal(beamLayer.duplicates, 1)
  assert.equal(beamLayer.target, 'frame')
  assert.deepEqual(plan.skipped.map((entry) => entry.code).sort(), [
    'layer-ignored',
    'layer-not-mapped',
  ])
})

test('确定性：同一份图纸两次计划逐位相同（含 JSON 序列化）', async () => {
  const rules: DxfImportRules = {
    units: 'mm',
    layers: {
      BEAM: { target: 'frame', zOffset: 3.5, sectionId: 'sec-1' },
      SPRING: { target: 'link', zOffset: 3.5, stiffness: [1e6, 0, 0, 0, 0, 0] },
    },
  }
  const entities: DraftEntity[] = [
    line('BEAM', [0, 0, 3000, 0]),
    line('BEAM', [3000.4, 0, 6000, 0]),
    line('SPRING', [0, 0, 3000, 0]),
    { kind: 'circle', rawType: 'CIRCLE', layer: 'BEAM', points: [6000, 0, 800] },
    { kind: 'point', rawType: 'POINT', layer: 'BEAM', points: [6000, 0] },
  ]
  const first = planDxfImport(await drawingOf(entities), rules)
  const second = planDxfImport(await drawingOf(entities), rules)

  assert.deepEqual(second, first)
  assert.equal(JSON.stringify(second), JSON.stringify(first))
  assert.ok(first.snapPairs > 0 && first.frames.length > 0, '用例本身应产生吸附与构件')
})

test('确定性：图层规则键的书写顺序不影响结果', async () => {
  const entities: DraftEntity[] = [
    line('BEAM', [0, 0, 3000, 0]),
    line('COLUMN', [3000, 0, 3000, 2000]),
  ]
  const left = planDxfImport(await drawingOf(entities), {
    units: 'mm',
    layers: {
      BEAM: { target: 'frame', zOffset: 0 },
      COLUMN: { target: 'frame', zOffset: 0 },
    },
  })
  const right = planDxfImport(await drawingOf(entities), {
    units: 'mm',
    layers: {
      COLUMN: { target: 'frame', zOffset: 0 },
      BEAM: { target: 'frame', zOffset: 0 },
    },
  })
  assert.equal(JSON.stringify(left), JSON.stringify(right))
})
