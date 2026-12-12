/**
 * `BuildingSpec` 的 M2 扩展测试（ADR-0066 M2）：按朝向窗墙比与立面分段。
 *
 * 钉住：
 *  - **向后兼容**：M0 的旧 spec（没有新字段）归一化结果与原来一致；
 *  - `wwrByOrientation` 方向词表 / 0–1 / 未知方向拒绝、键序稳定；
 *  - `facades`：朝向词表、`from ≥ 0`、`from < to`、`wwr` 0–1、可选 `area ≥ 0`、
 *    **同朝向区间不重叠**（相邻合法、不同朝向互不影响）；
 *  - 任一坏值 → **整条 spec 拒绝**，不静默丢字段；
 *  - 序列化 / 解析往返稳定。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  FACADE_ORIENTATIONS,
  WWR_ORIENTATIONS,
  normalizeBuildingSpec,
  parseBuildingSpec,
  serializeBuildingSpec,
} from '../semantics/building-spec.js'

test('词表常量：朝向窗墙比 north/east/south/west；立面 N/E/S/W', () => {
  assert.deepEqual([...WWR_ORIENTATIONS], ['north', 'east', 'south', 'west'])
  assert.deepEqual([...FACADE_ORIENTATIONS], ['N', 'E', 'S', 'W'])
})

test('向后兼容：M0 旧 spec 归一化结果不变，新字段可省略', () => {
  const legacy = {
    version: 1,
    name: '1# 住宅',
    useType: '住宅',
    counted: true,
    grossFactor: 1,
    wwr: 0.4,
    enableLevels: true,
    sliceStep: 3000,
  }
  const result = normalizeBuildingSpec(legacy)
  assert.equal(result.ok, true)
  assert.deepEqual(result.value, legacy)
  assert.equal('wwrByOrientation' in result.value, false)
  assert.equal('facades' in result.value, false)
})

test('wwrByOrientation：合法值原样保留，键序固定 north→east→south→west', () => {
  const result = normalizeBuildingSpec({
    version: 1,
    wwrByOrientation: { west: 0.2, north: 0.3, south: 0.5 },
  })
  assert.equal(result.ok, true)
  assert.deepEqual(result.value.wwrByOrientation, { north: 0.3, south: 0.5, west: 0.2 })
  assert.deepEqual(Object.keys(result.value.wwrByOrientation), ['north', 'south', 'west'])
})

test('wwrByOrientation 坏值/坏方向 → 整条拒绝（不静默丢）', () => {
  const cases = [
    { north: 1.2 },
    { north: -0.1 },
    { north: '0.4' },
    { North: 0.4 },
    { north: 0.4, southeast: 0.3 },
  ]
  for (const wwrByOrientation of cases) {
    const result = normalizeBuildingSpec({ version: 1, useType: '办公', wwrByOrientation })
    assert.equal(result.ok, false, `应拒绝：${JSON.stringify(wwrByOrientation)}`)
    assert.ok(result.errors.some((error) => /wwrByOrientation/.test(error)))
  }
  const notObject = normalizeBuildingSpec({ version: 1, wwrByOrientation: [0.4] })
  assert.equal(notObject.ok, false)
})

test('facades：合法分段归一化并按朝向 N/E/S/W、from 升序排序', () => {
  const result = normalizeBuildingSpec({
    version: 1,
    facades: [
      { orientation: 'W', from: 0, to: 6000, wwr: 0.2 },
      { orientation: 'S', from: 3000, to: 6000, wwr: 0.5 },
      { orientation: 'S', from: 0, to: 3000, wwr: 0.4 },
      { orientation: 'N', from: 0, to: 6000, wwr: 0.3, area: 72 },
    ],
  })
  assert.equal(result.ok, true)
  assert.deepEqual(
    result.value.facades.map((facade) => `${facade.orientation}:${facade.from}`),
    ['N:0', 'S:0', 'S:3000', 'W:0'],
  )
  assert.equal(result.value.facades[0].area, 72, 'N 段保留人工面积')
})

test('facades：同朝向相邻合法；同朝向重叠 → 拒绝；不同朝向重叠互不影响', () => {
  const adjacent = normalizeBuildingSpec({
    version: 1,
    facades: [
      { orientation: 'S', from: 0, to: 3000, wwr: 0.4 },
      { orientation: 'S', from: 3000, to: 6000, wwr: 0.4 },
    ],
  })
  assert.equal(adjacent.ok, true)

  const overlap = normalizeBuildingSpec({
    version: 1,
    facades: [
      { orientation: 'S', from: 0, to: 4000, wwr: 0.4 },
      { orientation: 'S', from: 3000, to: 6000, wwr: 0.4 },
    ],
  })
  assert.equal(overlap.ok, false)
  assert.ok(overlap.errors.some((error) => /区间重叠/.test(error)))

  const differentOrientation = normalizeBuildingSpec({
    version: 1,
    facades: [
      { orientation: 'S', from: 0, to: 6000, wwr: 0.4 },
      { orientation: 'N', from: 0, to: 6000, wwr: 0.3 },
    ],
  })
  assert.equal(differentOrientation.ok, true)
})

test('facades：坏朝向 / from<0 / from>=to / wwr 越界 / area<0 → 整条拒绝', () => {
  const cases = [
    [{ orientation: 'X', from: 0, to: 3000, wwr: 0.4 }],
    [{ orientation: 's', from: 0, to: 3000, wwr: 0.4 }],
    [{ orientation: 'S', from: -1, to: 3000, wwr: 0.4 }],
    [{ orientation: 'S', from: 3000, to: 3000, wwr: 0.4 }],
    [{ orientation: 'S', from: 4000, to: 3000, wwr: 0.4 }],
    [{ orientation: 'S', from: 0, to: 3000, wwr: 1.5 }],
    [{ orientation: 'S', from: 0, to: 3000, wwr: -0.1 }],
    [{ orientation: 'S', from: 0, to: 3000, wwr: 0.4, area: -2 }],
    [null],
  ]
  for (const facades of cases) {
    const result = normalizeBuildingSpec({ version: 1, useType: '住宅', facades })
    assert.equal(result.ok, false, `应拒绝：${JSON.stringify(facades)}`)
  }
  const notArray = normalizeBuildingSpec({ version: 1, facades: { orientation: 'S' } })
  assert.equal(notArray.ok, false)
})

test('序列化 / 解析往返：新字段稳定、未知字段丢弃', () => {
  const spec = {
    version: 1,
    name: '2# 办公',
    useType: '办公',
    counted: true,
    grossFactor: 1.1,
    wwr: 0.35,
    wwrByOrientation: { east: 0.4, south: 0.5 },
    facades: [
      { orientation: 'S', from: 0, to: 3000, wwr: 0.4 },
      { orientation: 'S', from: 3000, to: 6000, wwr: 0.5, area: 30 },
    ],
    enableLevels: true,
    sliceStep: 3000,
  }
  const text = serializeBuildingSpec({ ...spec, unknown: 'x' })
  const parsed = parseBuildingSpec(text)
  assert.equal(parsed.ok, true)
  assert.deepEqual(parsed.value, spec)
  assert.equal('unknown' in parsed.value, false)
  // 序列化两次逐字相同（键序稳定）。
  assert.equal(serializeBuildingSpec(parsed.value), text)
})
