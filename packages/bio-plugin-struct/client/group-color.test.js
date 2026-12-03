/**
 * 「按组着色」纯函数测试（P7.3）。
 *
 * 决策点：非法颜色 / resolved 组不参与；多组归属取文档顺序的第一个；只给
 * **有组成员**的组进图例；sRGB→线性换算不把中间调算偏。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  coloredGroupsOf,
  groupColorMap,
  hexToLinearRgb,
  isGroupColorHex,
  linearRgbCss,
} from './group-color.js'

function fixture(overrides = {}) {
  return {
    members: [
      { id: 1, kind: 'frame', groupIds: [12] },
      { id: 2, kind: 'frame', groupIds: [13] },
      { id: 3, kind: 'frame', groupIds: [12, 13] },
      { id: 4, kind: 'frame', groupIds: [14] },
      { id: 5, kind: 'frame' },
    ],
    groups: [
      { id: 13, name: '后设色组', membership: 'explicit', attributes: { color: '#7bd88f' } },
      { id: 12, name: '首组', membership: 'explicit', attributes: { color: '#4cc2ff' } },
      { id: 14, name: '坏色组', membership: 'explicit', attributes: { color: 'red' } },
      { id: 15, name: '无成员组', membership: 'explicit', attributes: { color: '#c792ea' } },
      { id: 16, name: '层', attributes: { color: '#ffffff' } },
      { id: 17, name: '坏 attributes', membership: 'explicit', attributes: null },
    ],
    ...overrides,
  }
}

/* ────────────────────── 1. 颜色解析 ────────────────────── */

test('isGroupColorHex：只认 #rrggbb（大小写均可）', () => {
  assert.equal(isGroupColorHex('#4cc2ff'), true)
  assert.equal(isGroupColorHex('#4CC2FF'), true)
  for (const bad of ['#abc', 'red', '#4cc2ff00', '4cc2ff', '', null, 12, undefined]) {
    assert.equal(isGroupColorHex(bad), false)
  }
})

test('hexToLinearRgb：黑 / 白 / 中灰按 sRGB→线性换算', () => {
  assert.deepEqual(hexToLinearRgb('#000000'), [0, 0, 0])
  assert.deepEqual(hexToLinearRgb('#ffffff'), [1, 1, 1])
  // 128/255 = 0.502 → 线性 ≈ 0.2158（不是 0.502：直接拿 sRGB 会让中间调偏亮）。
  const gray = hexToLinearRgb('#808080')
  assert.ok(Math.abs(gray[0] - 0.2158) < 1e-3, String(gray[0]))
  assert.equal(hexToLinearRgb('#abc'), null)
  assert.equal(hexToLinearRgb(null), null)
})

test('linearRgbCss：图例色块用的 CSS 值；坏值透明', () => {
  assert.equal(linearRgbCss([0, 0, 0]), 'rgb(0, 0, 0)')
  assert.equal(linearRgbCss([1, 1, 1]), 'rgb(255, 255, 255)')
  assert.equal(linearRgbCss(null), 'transparent')
  assert.equal(linearRgbCss([Number.NaN, 0, 0]), 'rgb(0, 0, 0)')
})

/* ────────────────────── 2. 编组 / 归属 / 图例 ────────────────────── */

test('coloredGroupsOf：只列显式编组且颜色合法；按文档顺序', () => {
  const { groups } = coloredGroupsOf(fixture())
  assert.deepEqual(
    groups.map((group) => group.id),
    [13, 12, 15],
    '坏色 / resolved / 坏 attributes 都不参与',
  )
  assert.equal(groups[0].color, '#7bd88f')
})

test('groupColorMap：构件按**文档顺序的第一个**显式组着色；其余组不重复计数', () => {
  const { colors, hexColors, legend } = groupColorMap(fixture())
  assert.equal(hexColors.get(1), '#4cc2ff', '只在首组 → 首组色')
  assert.equal(hexColors.get(2), '#7bd88f')
  assert.equal(hexColors.get(3), '#7bd88f', '组 13 在文档里排在组 12 前 → 用它')
  assert.equal(colors.has(4), false, '坏色组不着色')
  assert.equal(colors.has(5), false, '未分组不着色')
  assert.equal(hexColors.has(4), false)

  assert.deepEqual(
    legend.map((entry) => [entry.id, entry.memberCount]),
    [
      [13, 2],
      [12, 1],
    ],
    '图例只列有成员的组；成员按"第一个组"计数，不重复计',
  )
  // 图例颜色就是文档里的颜色（大小写原样）。
  assert.equal(legend[0].color, '#7bd88f')
})

test('groupColorMap：畸形文档不抛，空结果', () => {
  for (const document of [null, undefined, {}, { members: 'x', groups: [null, 1] }]) {
    const map = groupColorMap(document)
    assert.equal(map.colors.size, 0)
    assert.deepEqual(map.legend, [])
  }
  const noColors = groupColorMap({
    members: [{ id: 1, groupIds: [12] }],
    groups: [{ id: 12, membership: 'explicit', attributes: {} }],
  })
  assert.equal(noColors.colors.size, 0)
  assert.deepEqual(noColors.legend, [])
})

/* ───────────────── P7.4：连接按组着色（节点无颜色语义） ───────────────── */

test('groupColorMap：连接与构件同一套"文档顺序第一个显式组"规则，图例分别计数', () => {
  const document = {
    groups: [
      { id: 12, name: 'A', membership: 'explicit', attributes: { color: '#4cc2ff' } },
      { id: 13, name: 'B', membership: 'explicit', attributes: { color: '#7bd88f' } },
    ],
    members: [
      { id: 1, kind: 'frame', joints: [1, 2], groupIds: [12] },
      { id: 2, kind: 'frame', joints: [3, 4], groupIds: [13, 12] },
      // v7：连接是 `members[].kind === 'link'`。
      { id: 70, kind: 'link', joints: [5, 6], groupIds: [13] },
      { id: 71, kind: 'link', joints: [7, 8], groupIds: [12, 13] },
    ],
  }
  const map = groupColorMap(document)
  assert.equal(map.linkHexColors.get(70), '#7bd88f')
  assert.equal(map.linkHexColors.get(71), '#4cc2ff', '按文档组顺序取第一个')
  assert.equal(map.linkColors.has(72), false)
  assert.deepEqual(
    map.legend.map((entry) => [entry.id, entry.memberCount, entry.linkCount]),
    [
      [12, 2, 1],
      [13, 0, 1],
    ],
  )
})

test('groupColorMap：畸形连接成员不抛，连接颜色表为空', () => {
  for (const members of [null, 'x', [null, 1, { id: 'x' }], [{ id: 70, kind: 'link', groupIds: 'x' }]]) {
    const map = groupColorMap({
      groups: [{ id: 12, membership: 'explicit', attributes: { color: '#4cc2ff' } }],
      members,
    })
    assert.equal(map.linkColors.size, 0)
  }
})
