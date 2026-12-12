/**
 * 输入采集（`metrics-input.js`）的纯函数测试（ADR-0067 M1 §1）。
 *
 * 钉住的都是"**不伪造精确度**"的口径：
 *
 *  - 基底 = 顶点 **XY 轴对齐包围盒** 的 4 点矩形（不是精确轮廓）；
 *  - 高度 = `maxZ - minZ`（mm）；
 *  - `useType` 一律 `'未分类'`（不猜业态）；
 *  - 退化 body（零面积 / 高度 ≤ 0 / 非有限坐标）**跳过并记 warning**，
 *    不静默丢、不喂 NaN 给引擎；
 *  - 空快照是合法的"没有建筑"，`null` 快照是"读不到"（两者不能混）；
 *  - 单位 `mm` / `m` 换算，其它单位拒绝；
 *  - `siteInputFromContext` 只认 `siteBoundary.netArea` 与三个限值，缺失/坏值
 *    一律按"未绑定/不适用"处理，不补默认用地面积。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  FOOTPRINT_METHOD_AABB,
  METRICS_USE_TYPE_FALLBACK,
  SITE_SOURCE_NONE,
  SITE_SOURCE_SERVICE,
  buildingsFromSceneMesh,
  siteInputFromContext,
} from '../metrics-input.js'

/** 一个 10 m × 10 m × 6 m 的盒子（底面矩形 + 顶面矩形，单位 mm）。 */
const BOX_10X10X6 = {
  bodyId: 'body-1',
  positions: new Float32Array([
    0, 0, 0,
    10000, 0, 0,
    10000, 10000, 0,
    0, 10000, 0,
    0, 0, 6000,
    10000, 0, 6000,
    10000, 10000, 6000,
    0, 10000, 6000,
  ]),
  indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
}

function snapshotOf(meshes, extra = {}) {
  return { revision: 1, lengthUnit: 'mm', meshes, ...extra }
}

test('采集：单个 box → AABB 4 点矩形 + 高度，业态不猜', () => {
  const result = buildingsFromSceneMesh(snapshotOf([BOX_10X10X6]))
  assert.equal(result.ok, true)
  assert.equal(result.meshCount, 1)
  assert.equal(result.skippedCount, 0)
  assert.equal(result.warnings.length, 0)
  assert.equal(result.method, FOOTPRINT_METHOD_AABB)
  assert.equal(result.exact, false, 'M1 的基底永远不是精确轮廓')
  assert.equal(result.lengthUnit, 'mm')

  assert.equal(result.buildings.length, 1)
  const building = result.buildings[0]
  assert.equal(building.id, 'body-1')
  assert.deepEqual(
    building.footprint,
    [
      [0, 0],
      [10000, 0],
      [10000, 10000],
      [0, 10000],
    ],
    '基底是 AABB 的 4 点矩形（逆时针）',
  )
  assert.equal(building.height, 6000)
  assert.equal(building.useType, METRICS_USE_TYPE_FALLBACK)
  assert.equal(building.useType, '未分类')
})

test('采集：旋转 45° 的体块按包围盒放大（估算口径写进结果）', () => {
  // 边长 10 m 的正方形绕原点转 45°：真实面积 100 m²，AABB 面积 200 m²。
  const half = 10000 / 2
  const rotated = {
    bodyId: 'rotated',
    positions: new Float32Array([
      -half, 0, 0,
      0, -half, 0,
      half, 0, 0,
      0, half, 0,
      -half, 0, 3000,
      0, -half, 3000,
      half, 0, 3000,
      0, half, 3000,
    ]),
    indices: new Uint32Array([0, 1, 2]),
  }
  const result = buildingsFromSceneMesh(snapshotOf([rotated]))
  assert.equal(result.ok, true)
  const footprint = result.buildings[0].footprint
  const width = footprint[1][0] - footprint[0][0]
  const depth = footprint[3][1] - footprint[0][1]
  assert.equal(width, 10000)
  assert.equal(depth, 10000)
  assert.equal(width * depth, 1e8, 'AABB 面积 = 100 m² 的 2 倍——这就是"估算"的来源')
  assert.equal(result.exact, false)
})

test('采集：退化 body 跳过并记 warning（零面积 / 高度 ≤ 0 / 非有限坐标）', () => {
  const flat = {
    bodyId: 'flat',
    // z 全相同：高度 0，但 XY 有面积 → 按"高度非正"跳过。
    positions: new Float32Array([0, 0, 0, 10000, 0, 0, 10000, 10000, 0, 0, 10000, 0]),
    indices: new Uint32Array([0, 1, 2]),
  }
  const vertical = {
    bodyId: 'vertical',
    // 竖直面：X 方向零宽度 → XY 包围盒面积 0。
    positions: new Float32Array([0, 0, 0, 0, 10000, 0, 0, 10000, 6000, 0, 0, 6000]),
    indices: new Uint32Array([0, 1, 2]),
  }
  const nan = {
    bodyId: 'nan',
    positions: new Float32Array([0, 0, 0, Number.NaN, 0, 0, 1, 1, 1]),
    indices: new Uint32Array([0, 1, 2]),
  }
  const result = buildingsFromSceneMesh(snapshotOf([flat, vertical, nan, BOX_10X10X6]))
  assert.equal(result.ok, true)
  assert.equal(result.meshCount, 4)
  assert.equal(result.skippedCount, 3)
  assert.equal(result.buildings.length, 1)
  assert.equal(result.buildings[0].id, 'body-1')
  assert.equal(result.warnings.length, 3)
  assert.match(result.warnings[0], /height|高度/)
  assert.match(result.warnings[0], /flat/)
  assert.match(result.warnings[0], /跳过/)
  assert.match(result.warnings[1], /包围盒退化/)
  assert.match(result.warnings[1], /vertical/)
  assert.match(result.warnings[2], /非有限坐标/)
  assert.match(result.warnings[2], /nan/)
})

test('采集：缺少 positions / 顶点太少也跳过并记 warning', () => {
  const result = buildingsFromSceneMesh(
    snapshotOf([
      { bodyId: 'no-positions' },
      { bodyId: 'too-few', positions: new Float32Array([0, 0, 0]), indices: new Uint32Array([]) },
    ]),
  )
  assert.equal(result.ok, true)
  assert.equal(result.buildings.length, 0)
  assert.equal(result.skippedCount, 2)
  assert.match(result.warnings[0], /positions/)
  assert.match(result.warnings[1], /positions 长度 3/)
})

test('采集：空快照是"没有建筑"（ok），null 快照是"读不到"（不 ok）', () => {
  const empty = buildingsFromSceneMesh(snapshotOf([]))
  assert.equal(empty.ok, true)
  assert.deepEqual(empty.buildings, [])
  assert.deepEqual(empty.warnings, [])
  assert.equal(empty.meshCount, 0)
  assert.equal(empty.skippedCount, 0)

  const missing = buildingsFromSceneMesh(null)
  assert.equal(missing.ok, false)
  assert.match(missing.reason, /sceneMesh/)

  const badShape = buildingsFromSceneMesh({ revision: 1, lengthUnit: 'mm' })
  assert.equal(badShape.ok, false)
  assert.match(badShape.reason, /meshes/)
})

test('采集：单位 m → 换算成 mm；不支持的单位拒绝（不猜比例尺）', () => {
  const inMeters = {
    bodyId: 'box-m',
    positions: new Float32Array([
      0, 0, 0,
      10, 0, 0,
      10, 10, 0,
      0, 10, 0,
      0, 0, 6,
      10, 0, 6,
      10, 10, 6,
      0, 10, 6,
    ]),
    indices: new Uint32Array([0, 1, 2]),
  }
  const result = buildingsFromSceneMesh({
    revision: 1,
    lengthUnit: 'm',
    meshes: [inMeters],
  })
  assert.equal(result.ok, true)
  assert.deepEqual(result.buildings[0].footprint[2], [10000, 10000])
  assert.equal(result.buildings[0].height, 6000)

  const unsupported = buildingsFromSceneMesh({
    revision: 1,
    lengthUnit: 'ft',
    meshes: [BOX_10X10X6],
  })
  assert.equal(unsupported.ok, false)
  assert.match(unsupported.reason, /不支持.*ft|ft.*不支持/s)
})

test('采集：缺 lengthUnit 时按 mm（CAD 图纸单位）处理', () => {
  const result = buildingsFromSceneMesh({ revision: 1, meshes: [BOX_10X10X6] })
  assert.equal(result.ok, true)
  assert.equal(result.lengthUnit, 'mm')
  assert.equal(result.buildings[0].height, 6000)
})

test('场地：siteBoundary.netArea + constraints → 引擎输入（mm² 原样传入）', () => {
  const read = siteInputFromContext({
    version: 1,
    location: { lat: 31, lng: 121, trueNorthDeg: 0 },
    siteBoundary: { objectId: 'cv-1', netArea: 200e6 },
    constraints: { maxFar: 2.5, maxDensity: 0.6, maxHeight: 54000 },
  })
  assert.equal(read.bound, true)
  assert.equal(read.source, SITE_SOURCE_SERVICE)
  assert.equal(read.site.netArea, 200e6)
  assert.deepEqual(read.site.constraints, {
    maxFar: 2.5,
    maxDensity: 0.6,
    maxHeight: 54000,
  })
  assert.deepEqual(read.warnings, [])
})

test('场地：没有 context / 没有 netArea → 未绑定，不补默认面积', () => {
  for (const context of [
    null,
    undefined,
    {},
    { siteBoundary: {} },
    { siteBoundary: { objectId: 'cv-1' } },
    { siteBoundary: { netArea: 0 } },
    { siteBoundary: { netArea: -1 } },
    { siteBoundary: { netArea: Number.NaN } },
  ]) {
    const read = siteInputFromContext(context)
    assert.equal(read.bound, false, `${JSON.stringify(context)} 不能算已绑定`)
    assert.equal(read.source, SITE_SOURCE_NONE)
    assert.equal(read.site.netArea, undefined)
  }
  const negative = siteInputFromContext({ siteBoundary: { netArea: -1 } })
  assert.equal(negative.warnings.length, 1)
  assert.match(negative.warnings[0], /netArea/)
})

test('场地：坏限值忽略并记 warning，不影响其它字段', () => {
  const read = siteInputFromContext({
    siteBoundary: { netArea: 100e6 },
    constraints: { maxFar: 0, maxDensity: 0.5, maxHeight: '54' },
  })
  assert.equal(read.bound, true)
  assert.deepEqual(read.site.constraints, { maxDensity: 0.5 })
  assert.equal(read.warnings.length, 2)
  assert.match(read.warnings.join('\n'), /maxFar/)
  assert.match(read.warnings.join('\n'), /maxHeight/)
})
