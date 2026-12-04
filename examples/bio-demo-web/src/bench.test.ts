/**
 * 10 万构件性能基准的**确定性**契约。
 *
 * 这里只断言与机器负载无关的事实：
 *  - 构件 / 结点数必须与公式、与派生结果三方一致；
 *  - 文档必须能被严格打开（支座、荷载、引用全部自洽）；
 *  - 列式几何的字节布局必须能往返；
 *  - `large` 的 Node 生成耗时 < 1 s（B0 的硬指标）。
 *
 * **不断言 fps / frameCpu**：那些数字受宿主负载与 GPU 影响，放进 CI 断言
 * 只会变成随机红灯。它们在 bench 页 HUD 里如实记录，由人按环境解读。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { documentV7FromV6Shape } from '@building-in-one/bio-struct-analysis'
import { StructModelStore } from '@building-in-one/bio-struct-model'

import {
  BENCH_PRESETS,
  BENCH_PRESET_IDS,
  BENCH_SOLVABLE_PRESETS,
  benchGeometryByteLength,
  benchMemberFormula,
  benchStats,
  buildBenchDocument,
  buildBenchGeometry,
  decodeBenchGeometry,
  encodeBenchGeometry,
  isBenchPresetId,
  resolveBenchOptions,
  resolveBenchPreset,
} from './bench.ts'

/** 按预设生成 + 统计，测试里反复用。 */
function buildAndStats(preset: keyof typeof BENCH_PRESETS) {
  const options = resolveBenchPreset(preset)
  const document = buildBenchDocument(options)
  const stats = benchStats(document, preset, options)
  return { options, document, stats, formula: benchMemberFormula(options) }
}

test('预设：四个 id 齐全，只允许 small / medium 求解', () => {
  assert.deepEqual([...BENCH_PRESET_IDS], ['small', 'medium', 'large', 'huge'])
  assert.deepEqual([...BENCH_SOLVABLE_PRESETS], ['small', 'medium'])
  assert.equal(isBenchPresetId('large'), true)
  assert.equal(isBenchPresetId('massive'), false)
  assert.equal(isBenchPresetId(null), false)
})

test('small：2×2×2 的构件数与公式一致（42 构件 / 27 结点）', () => {
  const { stats } = buildAndStats('small')
  // 柱 = 3×3×2 = 18；X 梁 = 2×3×2 = 12；Y 梁 = 2×3×2 = 12。
  assert.equal(stats.members.columns, 18)
  assert.equal(stats.members.primaryBeams, 24)
  assert.equal(stats.members.secondaryBeams, 0)
  assert.equal(stats.members.total, 42)
  // 结点 = 3×3×3 = 27（三层标高）。
  assert.equal(stats.nodes, 27)
  assert.deepEqual(stats.levels, [0, 3.6, 7.2])
  assert.equal(stats.supports, 9)
  assert.equal(stats.patterns, 2)
  assert.equal(stats.loads, 18)
})

test('medium：8×8×10 的构件数与公式一致（2 250 构件 / 891 结点）', () => {
  const { stats } = buildAndStats('medium')
  assert.equal(stats.members.columns, 810)
  assert.equal(stats.members.primaryBeams, 1440)
  assert.equal(stats.members.total, 2250)
  assert.equal(stats.nodes, 891)
  assert.equal(stats.levels.length, 11)
  assert.equal(stats.supports, 81)
})

test('large：20×20×50 达到 6 万构件（64 050 构件 / 22 491 结点）', () => {
  const { stats } = buildAndStats('large')
  assert.equal(stats.members.columns, 22_050)
  assert.equal(stats.members.primaryBeams, 42_000)
  assert.equal(stats.members.total, 64_050)
  assert.equal(stats.nodes, 22_491)
  assert.ok(stats.members.total >= 60_000, 'large 必须是渲染基准的 6 万量级')
})

test('huge：20×20×80 达到 10 万构件（102 480 构件 / 35 721 结点）', () => {
  const { stats } = buildAndStats('huge')
  assert.equal(stats.members.columns, 35_280)
  assert.equal(stats.members.primaryBeams, 67_200)
  assert.equal(stats.members.total, 102_480)
  assert.equal(stats.nodes, 35_721)
  assert.ok(stats.members.total >= 100_000, 'huge 必须达到 10 万构件规模')
})

test('次梁：分点打断 Y 向主梁，构件 / 结点数仍与公式一致', () => {
  // 2×2×1 + 每跨 1 道次梁：柱 9；X 梁 6；Y 梁 12（每跨断成 2 段）；次梁 4。
  const options = resolveBenchOptions({ baysX: 2, baysY: 2, stories: 1, secondaryPerBay: 1 })
  const document = buildBenchDocument(options)
  const stats = benchStats(document, 'small', options)
  assert.equal(stats.members.columns, 9)
  assert.equal(stats.members.primaryBeams, 18)
  assert.equal(stats.members.secondaryBeams, 4)
  assert.equal(stats.members.total, 31)
  // 柱脚层只有网格 9；楼层顶 = 网格 9 + Y 向网格线（3 条）× 每跨 1 分点 × 2 跨 = 15。
  // 合计 9 + 15 = 24（柱脚层没有楼面梁，也就没有次梁分点）。
  assert.equal(stats.nodes, 24)
  assert.equal(stats.formula.totalNodes, 24)
})

test('结点数与真实派生一致：small / medium 用工作台同一套派生打开', () => {
  for (const preset of ['small', 'medium'] as const) {
    const { document, stats } = buildAndStats(preset)
    // 基准模型仍由 `buildBenchDocument` 按 v6 坐标书写（统计 / 几何编码都读 v6 形状），
    // 在**夹具边界**用构造核心落成 v7 再走生产打开入口：`open` 仍是严格的校验 + 派生
    // 入口，能打开说明支座 / 荷载 / 截面 / 材料引用都自洽，不是"只有数对"。
    const opened = StructModelStore.open(documentV7FromV6Shape(document).document)
    assert.equal(opened.issues.filter((issue) => issue.severity === 'error').length, 0)
    const derived = opened.store.derive()
    assert.equal(
      derived.model.nodes.length,
      stats.nodes,
      `${preset} 的基准结点数必须与派生结点数一致（同一 nodeKey 口径）`,
    )
    assert.equal(derived.model.elements.length, stats.members.total)
    assert.equal(derived.model.dofs, 6)
  }
})

test('large 在 Node 里生成 < 1 s（不含渲染）', () => {
  // 先跑一遍 small 让 V8 完成基线编译；否则测到的是首次 JIT 而不是生成成本。
  buildBenchDocument(BENCH_PRESETS.small)
  const started = performance.now()
  const document = buildBenchDocument(BENCH_PRESETS.large)
  const elapsedMs = performance.now() - started
  assert.equal(document.members.length, 64_050)
  assert.ok(elapsedMs < 1000, `large 生成耗时 ${elapsedMs.toFixed(1)} ms，应 < 1000 ms`)
})

test('列式几何：字节长度 / 往返 / 数量与构件一致', () => {
  const { document, stats } = buildAndStats('small')
  const geometry = buildBenchGeometry(document)
  assert.equal(geometry.memberCount, stats.members.total)
  assert.equal(geometry.nodeCount, stats.nodes)
  assert.equal(geometry.memberPositions.length, geometry.memberCount * 6)
  assert.equal(geometry.memberColors.length, geometry.memberCount * 6)
  assert.equal(geometry.memberIds.length, geometry.memberCount)
  assert.equal(geometry.nodePositions.length, geometry.nodeCount * 3)

  const bytes = encodeBenchGeometry(geometry)
  assert.equal(bytes.byteLength, benchGeometryByteLength(geometry.memberCount, geometry.nodeCount))
  const decoded = decodeBenchGeometry(bytes)
  assert.equal(decoded.memberCount, geometry.memberCount)
  assert.equal(decoded.nodeCount, geometry.nodeCount)
  assert.deepEqual(Array.from(decoded.memberPositions), Array.from(geometry.memberPositions))
  assert.deepEqual(Array.from(decoded.nodePositions), Array.from(geometry.nodePositions))
  // 位置按 Float32 传，解码出的 bbox 与文档的 Float64 bbox 允许 1e-3 m 的
  // 量化差；不能要求逐位相等（那会把"传输格式"误判成"几何错误"）。
  for (let axis = 0; axis < 3; axis += 1) {
    // bbox 的 Point3 是 readonly tuple；循环下索引值由调用方保证在 0..2。
    assert.ok(Math.abs(decoded.bbox.min[axis]! - geometry.bbox.min[axis]!) < 1e-3)
    assert.ok(Math.abs(decoded.bbox.max[axis]! - geometry.bbox.max[axis]!) < 1e-3)
  }
})

test('畸形参数：显式抛 bench-options-invalid，而不是生成半份文档', () => {
  assert.throws(() => buildBenchDocument({ baysX: 0, baysY: 2, stories: 2 }), /bench-options-invalid/)
  assert.throws(() => buildBenchDocument({ baysX: 2, baysY: 2, stories: 2, spanX: Number.NaN }), /bench-options-invalid/)
  assert.throws(
    () => buildBenchDocument({ baysX: 2, baysY: 2, stories: 2, secondaryPerBay: -1 }),
    /bench-options-invalid/,
  )
})
