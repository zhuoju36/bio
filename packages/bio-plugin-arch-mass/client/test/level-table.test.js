/**
 * `level-table.js` 的测试（ADR-0066 M0）。
 *
 * 钉住口径：
 *
 *  1. 标高表结构：至少 1 层、按 elevation **严格递增**、层间**不重叠**
 *     （允许空缝）、id 唯一、name 非空、height > 0、elevation 可为负；
 *  2. 未知字段丢弃；`normalizeLevelTable` **不抛异常**，非法输入给 errors；
 *  3. 紧凑 JSON 往返 + 键序稳定；坏 JSON / 坏结构给 reason；
 *  4. `levelAtElevation` 下界含、上界不含，空缝返回 null；
 *  5. `totalHeight` = 最高层顶 − 最低层底。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  LEVEL_STRING_KEY,
  LEVEL_TABLE_VERSION,
  levelAtElevation,
  normalizeLevelTable,
  parseLevelTable,
  serializeLevelTable,
  totalHeight,
} from '../semantics/level-table.js'

/** 两层连续标高：1F [0, 3000)、2F [3000, 6000)。 */
function twoLevels() {
  return {
    version: 1,
    levels: [
      { id: 'L1', name: '1F', elevation: 0, height: 3000 },
      { id: 'L2', name: '2F', elevation: 3000, height: 3000 },
    ],
  }
}

test('版本常量与持久化键冻结（M0 契约）', () => {
  assert.equal(LEVEL_TABLE_VERSION, 1)
  assert.equal(LEVEL_STRING_KEY, 'bio.arch-mass.levels.v1')
})

test('合法层表：原样归一化，未知字段丢弃', () => {
  const result = normalizeLevelTable({
    version: 1,
    note: '临时字段，不应入库',
    levels: [
      { id: 'L1', name: '1F', elevation: 0, height: 3000, color: '#fff' },
      { id: 'L2', name: '2F', elevation: 3000, height: 3000 },
    ],
  })
  assert.equal(result.ok, true)
  assert.deepEqual(result.value, twoLevels())
  assert.equal('note' in result.value, false)
  assert.equal('color' in result.value.levels[0], false)
})

test('id / name 首尾空白被去掉；只含空白视为非法', () => {
  const trimmed = normalizeLevelTable({
    version: 1,
    levels: [{ id: '  L1  ', name: '  1F  ', elevation: 0, height: 3000 }],
  })
  assert.equal(trimmed.ok, true)
  assert.equal(trimmed.value.levels[0].id, 'L1')
  assert.equal(trimmed.value.levels[0].name, '1F')

  const blank = normalizeLevelTable({
    version: 1,
    levels: [{ id: '   ', name: '  ', elevation: 0, height: 3000 }],
  })
  assert.equal(blank.ok, false)
  assert.ok(blank.errors.some((error) => error.includes('id')))
  assert.ok(blank.errors.some((error) => error.includes('name')))
})

test('拒绝：levels 为空、version 不对、非对象输入', () => {
  assert.equal(normalizeLevelTable({ version: 1, levels: [] }).ok, false)
  const wrongVersion = normalizeLevelTable({ version: 2, levels: twoLevels().levels })
  assert.equal(wrongVersion.ok, false)
  assert.ok(wrongVersion.errors.some((error) => error.includes('version')))
  assert.equal(normalizeLevelTable(null).ok, false)
  assert.equal(normalizeLevelTable('{}').ok, false)
})

test('拒绝：重复 id、height 为 0 / 负 / 非有限、elevation 非有限', () => {
  const duplicate = normalizeLevelTable({
    version: 1,
    levels: [
      { id: 'L1', name: '1F', elevation: 0, height: 3000 },
      { id: 'L1', name: '2F', elevation: 3000, height: 3000 },
    ],
  })
  assert.equal(duplicate.ok, false)
  assert.ok(duplicate.errors.some((error) => error.includes('重复')))

  for (const height of [0, -1, Number.NaN, Infinity, '3000']) {
    const result = normalizeLevelTable({
      version: 1,
      levels: [{ id: 'L1', name: '1F', elevation: 0, height }],
    })
    assert.equal(result.ok, false, `height=${String(height)} 应被拒绝`)
    assert.ok(result.errors.some((error) => error.includes('height')))
  }

  const badElevation = normalizeLevelTable({
    version: 1,
    levels: [{ id: 'L1', name: '1F', elevation: Number.NaN, height: 3000 }],
  })
  assert.equal(badElevation.ok, false)
  assert.ok(badElevation.errors.some((error) => error.includes('elevation')))
})

test('拒绝：逆序 / 同标高 / 层间重叠；允许连续与留空缝', () => {
  const reversed = normalizeLevelTable({
    version: 1,
    levels: [
      { id: 'L2', name: '2F', elevation: 3000, height: 3000 },
      { id: 'L1', name: '1F', elevation: 0, height: 3000 },
    ],
  })
  assert.equal(reversed.ok, false)
  assert.ok(reversed.errors.some((error) => error.includes('严格大于')))

  const same = normalizeLevelTable({
    version: 1,
    levels: [
      { id: 'L1', name: '1F', elevation: 0, height: 3000 },
      { id: 'L2', name: '2F', elevation: 0, height: 3000 },
    ],
  })
  assert.equal(same.ok, false)

  const overlapping = normalizeLevelTable({
    version: 1,
    levels: [
      { id: 'L1', name: '1F', elevation: 0, height: 3000 },
      { id: 'L2', name: '2F', elevation: 2000, height: 3000 },
    ],
  })
  assert.equal(overlapping.ok, false)
  assert.ok(overlapping.errors.some((error) => error.includes('重叠')))

  const contiguous = normalizeLevelTable(twoLevels())
  assert.equal(contiguous.ok, true)

  const gap = normalizeLevelTable({
    version: 1,
    levels: [
      { id: 'L1', name: '1F', elevation: 0, height: 3000 },
      { id: 'L2', name: '2F', elevation: 5000, height: 3000 },
    ],
  })
  assert.equal(gap.ok, true)
})

test('允许负标高（地下室），totalHeight = 顶层顶 − 底层底', () => {
  const table = {
    version: 1,
    levels: [
      { id: 'B1', name: 'B1', elevation: -4000, height: 4000 },
      { id: 'L1', name: '1F', elevation: 0, height: 3000 },
    ],
  }
  const result = normalizeLevelTable(table)
  assert.equal(result.ok, true)
  assert.equal(result.value.levels[0].elevation, -4000)
  assert.equal(totalHeight(table), 7000)
  assert.equal(totalHeight(twoLevels()), 6000)

  // 空缝也计入总高：0–3000 与 5000–8000 的总高是 8000，不是 6000。
  assert.equal(
    totalHeight({
      version: 1,
      levels: [
        { id: 'L1', name: '1F', elevation: 0, height: 3000 },
        { id: 'L2', name: '3F', elevation: 5000, height: 3000 },
      ],
    }),
    8000,
  )
  assert.equal(totalHeight({ version: 1, levels: [] }), null)
})

test('serialize / parse 往返：紧凑 JSON、键序稳定', () => {
  const text = serializeLevelTable(twoLevels())
  assert.equal(
    text,
    '{"version":1,"levels":[{"id":"L1","name":"1F","elevation":0,"height":3000},' +
      '{"id":"L2","name":"2F","elevation":3000,"height":3000}]}',
  )
  const parsed = parseLevelTable(text)
  assert.equal(parsed.ok, true)
  assert.deepEqual(parsed.value, twoLevels())

  // 对象键序打乱也归一化到同一输出（但 levels **顺序**不能乱：逆序是非法层表）。
  const shuffledKeys = serializeLevelTable({
    levels: [
      { height: 3000, elevation: 0, name: '1F', id: 'L1' },
      { height: 3000, elevation: 3000, name: '2F', id: 'L2' },
    ],
    version: 1,
  })
  assert.equal(shuffledKeys, text)

  // 逆序层表必须拒绝序列化（不做"帮忙排序"这种猜测）。
  assert.throws(
    () =>
      serializeLevelTable({
        version: 1,
        levels: [
          { id: 'L2', name: '2F', elevation: 3000, height: 3000 },
          { id: 'L1', name: '1F', elevation: 0, height: 3000 },
        ],
      }),
    TypeError,
  )
})

test('parse：坏 JSON / 坏结构 / 非字符串都给 reason，不抛异常', () => {
  const badJson = parseLevelTable('{not json')
  assert.equal(badJson.ok, false)
  assert.match(badJson.reason, /JSON/)

  const badShape = parseLevelTable('{"version":1,"levels":[]}')
  assert.equal(badShape.ok, false)
  assert.match(badShape.reason, /levels/)

  const notString = parseLevelTable(42)
  assert.equal(notString.ok, false)
  assert.match(notString.reason, /字符串/)

  assert.throws(() => serializeLevelTable({ version: 1, levels: [] }), TypeError)
})

test('levelAtElevation：下界含、上界不含，空缝 / 表外返回 null', () => {
  const table = twoLevels()
  assert.equal(levelAtElevation(table, -1), null)
  assert.equal(levelAtElevation(table, 0).id, 'L1')
  assert.equal(levelAtElevation(table, 0).index, 0)
  assert.equal(levelAtElevation(table, 0).offset, 0)
  assert.equal(levelAtElevation(table, 2999.999).id, 'L1')
  assert.equal(levelAtElevation(table, 3000).id, 'L2')
  assert.equal(levelAtElevation(table, 3000).offset, 0)
  assert.equal(levelAtElevation(table, 5999.999).id, 'L2')
  assert.equal(levelAtElevation(table, 6000), null)

  const gap = {
    version: 1,
    levels: [
      { id: 'L1', name: '1F', elevation: 0, height: 3000 },
      { id: 'L2', name: '3F', elevation: 5000, height: 3000 },
    ],
  }
  assert.equal(levelAtElevation(gap, 3500), null)
  assert.equal(levelAtElevation(gap, 5000).id, 'L2')

  // 非法表 / 非有限 z 一律 null（不猜）。
  assert.equal(levelAtElevation({ version: 1, levels: [] }, 0), null)
  assert.equal(levelAtElevation(table, Number.NaN), null)
})
