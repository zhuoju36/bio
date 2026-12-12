/**
 * `building-spec.js` 的测试（ADR-0066 M0）。
 *
 * 钉住口径：业态固定词表（缺省「未分类」，不推断）、`wwr ∈ [0,1]`、
 * `grossFactor > 0`、`sliceStep > 0`、布尔字段、未知字段丢弃、
 * 序列化往返与坏结构 reason；校验函数**不抛异常**。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  BUILDING_SPEC_VERSION,
  BUILDING_STRING_KEY,
  BUILDING_USE_TYPES,
  DEFAULT_BUILDING_USE_TYPE,
  normalizeBuildingSpec,
  parseBuildingSpec,
  serializeBuildingSpec,
} from '../semantics/building-spec.js'

/** 完整合法单体。 */
function fullSpec() {
  return {
    version: 1,
    name: '1# 住宅',
    useType: '住宅',
    counted: true,
    grossFactor: 1,
    wwr: 0.4,
    enableLevels: true,
    sliceStep: 3000,
  }
}

test('版本常量、持久化键与业态词表冻结（M0 契约）', () => {
  assert.equal(BUILDING_SPEC_VERSION, 1)
  assert.equal(BUILDING_STRING_KEY, 'bio.arch-mass.building.v1')
  assert.deepEqual(
    [...BUILDING_USE_TYPES],
    ['住宅', '办公', '商业', '酒店', '配套', '架空', '地下', '未分类'],
  )
  assert.equal(DEFAULT_BUILDING_USE_TYPE, '未分类')
})

test('完整合法单体原样归一化；未知字段丢弃', () => {
  const result = normalizeBuildingSpec({ ...fullSpec(), program: 'residential', baseElevation: 0 })
  assert.equal(result.ok, true)
  assert.deepEqual(result.value, fullSpec())
  assert.equal('program' in result.value, false)
  assert.equal('baseElevation' in result.value, false)
})

test('useType 缺省「未分类」；词表内全部业态都接受，表外拒绝', () => {
  const minimal = normalizeBuildingSpec({ version: 1 })
  assert.equal(minimal.ok, true)
  assert.deepEqual(minimal.value, { version: 1, useType: '未分类' })

  for (const useType of BUILDING_USE_TYPES) {
    const result = normalizeBuildingSpec({ version: 1, useType })
    assert.equal(result.ok, true, `业态 ${useType} 应接受`)
    assert.equal(result.value.useType, useType)
  }

  const unknown = normalizeBuildingSpec({ version: 1, useType: '学校' })
  assert.equal(unknown.ok, false)
  assert.ok(unknown.errors.some((error) => error.includes('useType')))
})

test('name 可选；出现时必须非空，首尾空白去掉', () => {
  const trimmed = normalizeBuildingSpec({ version: 1, name: '  塔楼  ' })
  assert.equal(trimmed.ok, true)
  assert.equal(trimmed.value.name, '塔楼')

  for (const name of ['', '   ', 42]) {
    const result = normalizeBuildingSpec({ version: 1, name })
    assert.equal(result.ok, false, `name=${String(name)} 应被拒绝`)
    assert.ok(result.errors.some((error) => error.includes('name')))
  }

  const absent = normalizeBuildingSpec({ version: 1 })
  assert.equal('name' in absent.value, false)
})

test('counted / enableLevels 必须是布尔', () => {
  assert.equal(normalizeBuildingSpec({ version: 1, counted: false }).value.counted, false)
  assert.equal(normalizeBuildingSpec({ version: 1, enableLevels: false }).value.enableLevels, false)

  for (const field of ['counted', 'enableLevels']) {
    for (const value of [0, 1, 'true']) {
      const result = normalizeBuildingSpec({ version: 1, [field]: value })
      assert.equal(result.ok, false, `${field}=${String(value)} 应被拒绝`)
      assert.ok(result.errors.some((error) => error.includes(field)))
    }
  }
})

test('grossFactor 必须 > 0 的有限数', () => {
  assert.equal(normalizeBuildingSpec({ version: 1, grossFactor: 1 }).value.grossFactor, 1)
  assert.equal(normalizeBuildingSpec({ version: 1, grossFactor: 0.5 }).value.grossFactor, 0.5)

  for (const grossFactor of [0, -0.5, Number.NaN, Infinity, '1']) {
    const result = normalizeBuildingSpec({ version: 1, grossFactor })
    assert.equal(result.ok, false, `grossFactor=${String(grossFactor)} 应被拒绝`)
    assert.ok(result.errors.some((error) => error.includes('grossFactor')))
  }
})

test('wwr 必须落在 0–1（含端点）', () => {
  assert.equal(normalizeBuildingSpec({ version: 1, wwr: 0 }).value.wwr, 0)
  assert.equal(normalizeBuildingSpec({ version: 1, wwr: 1 }).value.wwr, 1)
  assert.equal(normalizeBuildingSpec({ version: 1, wwr: 0.6 }).value.wwr, 0.6)

  for (const wwr of [-0.1, 1.1, Number.NaN, Infinity, '0.5']) {
    const result = normalizeBuildingSpec({ version: 1, wwr })
    assert.equal(result.ok, false, `wwr=${String(wwr)} 应被拒绝`)
    assert.ok(result.errors.some((error) => error.includes('wwr')))
  }
})

test('sliceStep 必须 > 0 的有限数（mm）', () => {
  assert.equal(normalizeBuildingSpec({ version: 1, sliceStep: 3000 }).value.sliceStep, 3000)

  for (const sliceStep of [0, -1, Number.NaN, Infinity]) {
    const result = normalizeBuildingSpec({ version: 1, sliceStep })
    assert.equal(result.ok, false, `sliceStep=${String(sliceStep)} 应被拒绝`)
    assert.ok(result.errors.some((error) => error.includes('sliceStep')))
  }
})

test('serialize / parse 往返：紧凑 JSON、键序稳定', () => {
  const text = serializeBuildingSpec(fullSpec())
  assert.equal(
    text,
    '{"version":1,"name":"1# 住宅","useType":"住宅","counted":true,"grossFactor":1,' +
      '"wwr":0.4,"enableLevels":true,"sliceStep":3000}',
  )
  const parsed = parseBuildingSpec(text)
  assert.equal(parsed.ok, true)
  assert.deepEqual(parsed.value, fullSpec())

  // 最小单体只写 version + useType。
  assert.equal(serializeBuildingSpec({ version: 1 }), '{"version":1,"useType":"未分类"}')
})

test('parse：坏 JSON / 坏结构 / 非字符串都给 reason，不抛异常', () => {
  const badJson = parseBuildingSpec('}{')
  assert.equal(badJson.ok, false)
  assert.match(badJson.reason, /JSON/)

  const badShape = parseBuildingSpec('{"version":1,"wwr":2}')
  assert.equal(badShape.ok, false)
  assert.match(badShape.reason, /wwr/)

  const notString = parseBuildingSpec(null)
  assert.equal(notString.ok, false)
  assert.match(notString.reason, /字符串/)

  assert.throws(() => serializeBuildingSpec({ version: 2 }), TypeError)
})

test('version 必须是 1，数组 / null 输入被拒绝', () => {
  const wrong = normalizeBuildingSpec({ version: 2 })
  assert.equal(wrong.ok, false)
  assert.ok(wrong.errors.some((error) => error.includes('version')))
  assert.equal(normalizeBuildingSpec(null).ok, false)
  assert.equal(normalizeBuildingSpec([]).ok, false)
})
