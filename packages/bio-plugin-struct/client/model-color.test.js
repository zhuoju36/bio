/**
 * 模型着色纯函数测试（P153）。
 *
 * 决策点：五种模式的归属 / 图例顺序 / 真实几何过滤；材料 / 截面按 id 生成
 * 确定性颜色（同一 id 永远同色、相邻 id 不撞色）；分组显式颜色优先、无色
 * 组也有颜色；连接只在类型 / 分组模式下有归属。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { hexToLinearRgb } from './group-color.js'
import {
  COLOR_MODES,
  defaultTypeColorMap,
  isColorMode,
  modelColorMap,
  paletteForKey,
} from './model-color.js'

function fixture(overrides = {}) {
  return {
    materials: [
      { id: 1, name: 'C30', kind: 'concrete', E: 3e10 },
      { id: 2, name: 'Q355', kind: 'steel', E: 2.06e11 },
    ],
    frameSections: [
      { id: 1, name: '柱 400×400', shape: 'rect', params: { b: 0.4, h: 0.4 } },
      { id: 2, name: '梁 300×600', shape: 'rect', params: { b: 0.3, h: 0.6 } },
    ],
    surfaceSections: [{ id: 3, name: '板 150', params: { thickness: 0.15 } }],
    joints: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [4, 0, 0] },
      { id: 3, coords: [0, 0, 3] },
      { id: 4, coords: [4, 0, 3] },
      { id: 5, coords: [0, 0, 0] },
      { id: 6, coords: [2, 0, 2] },
      { id: 7, coords: [0, 0, 0] },
      { id: 8, coords: [4, 0, 0] },
      { id: 9, coords: [4, 3, 0] },
      { id: 10, coords: [0, 3, 0] },
      { id: 11, coords: [0, 0, 0] },
      { id: 12, coords: [1, 0, 0] },
      { id: 13, coords: [1, 1, 0] },
      { id: 14, coords: [0, 1, 1] },
      { id: 15, coords: [0, 0, 0] },
      { id: 16, coords: [4, 0, 0] },
      { id: 17, coords: [0, 0, 1] },
      { id: 18, coords: [0, 0, 2] },
      { id: 19, coords: [0, 1, 1] },
      { id: 20, coords: [1, 0, 1] },
      { id: 21, coords: [2, 0, 1] },
      { id: 22, coords: [3, 0, 1] },
    ],
    members: [
      { id: 1, kind: 'frame', joints: [1, 2], materialId: 1, sectionId: 1, groupIds: [12] },
      { id: 2, kind: 'frame', joints: [3, 4], materialId: 1, sectionId: 2, groupIds: [13, 12] },
      { id: 3, kind: 'frame', joints: [5, 6], materialId: 2, groupIds: [12] },
      { id: 10, kind: 'surface', joints: [7, 8, 9, 10], materialId: 1, sectionId: 3, groupIds: [14] },
      { id: 11, kind: 'solid', joints: [11, 12, 13, 14], materialId: 2, sectionId: 1 },
      { id: 12, kind: 'frame', joints: [15, 16] }, // 没有任何材料 / 截面 / 分组
      // v7 连接是 `members[].kind === 'link'`。
      { id: 70, kind: 'link', joints: [17, 18], groupIds: [13] },
      { id: 71, kind: 'link', joints: [19, 20], groupIds: [12, 13] },
      { id: 72, kind: 'link', joints: [21, 22] },
    ],
    groups: [
      { id: 12, kind: 'custom', name: '首段组', membership: 'explicit', attributes: {} },
      {
        id: 13,
        kind: 'custom',
        name: '次段组',
        membership: 'explicit',
        attributes: { color: '#4cc2ff' },
      },
      { id: 14, kind: 'custom', name: '无成员组', membership: 'explicit', attributes: {} },
      { id: 15, kind: 'resolved', name: '层', attributes: { color: '#ffffff' } },
    ],
    ...overrides,
  }
}

const geometry = {
  members: [{ id: 1 }, { id: 2 }, { id: 10 }, { id: 11 }, { id: 12 }],
}

const byKey = (legend) => new Map(legend.map((entry) => [entry.key, entry]))

test('COLOR_MODES / isColorMode：五种方式，非法值不认', () => {
  assert.deepEqual([...COLOR_MODES], ['default', 'material', 'section', 'type', 'group'])
  for (const mode of COLOR_MODES) assert.equal(isColorMode(mode), true)
  for (const bad of ['rainbow', 'Group', '', null, undefined, 1, {}]) {
    assert.equal(isColorMode(bad), false)
  }
})

test('paletteForKey：同一 (kind,id) 永远同色；相邻 id 不撞色；hex 可解析', () => {
  for (const kind of ['material', 'section', 'group']) {
    const first = paletteForKey(kind, 1)
    const second = paletteForKey(kind, 1)
    assert.deepEqual(first, second)
    assert.match(first.color, /^#[0-9a-f]{6}$/)
    assert.deepEqual(first.rgb, hexToLinearRgb(first.color))
  }
  const a = paletteForKey('material', 1).color
  const b = paletteForKey('material', 2).color
  const c = paletteForKey('material', 3).color
  assert.notEqual(a, b)
  assert.notEqual(b, c)
  assert.notEqual(a, c)
  // 非法 id 也稳定（不抛、不随机）。
  assert.deepEqual(paletteForKey('material', null), paletteForKey('material', null))
})

test('default：不着色、无图例，label 说明"默认"', () => {
  const map = modelColorMap(fixture(), 'default', geometry)
  assert.equal(map.mode, 'default')
  assert.equal(map.colors.size, 0)
  assert.equal(map.linkColors.size, 0)
  assert.deepEqual(map.legend, [])
  assert.equal(map.unmatchedMemberCount, 0)
  assert.match(map.label, /默认/)
})

test('material：按 materialId 归属；几何过滤、缺失定义给「材料 #id」', () => {
  const document = fixture({
    members: [
      ...fixture().members,
      { id: 20, kind: 'frame', materialId: 99 },
      { id: 21, kind: 'frame', materialId: 0 },
    ],
  })
  const map = modelColorMap(document, 'material', geometry)
  // 几何里没有 id=3 / 20 / 21，只有 1 / 2 / 10 / 11 / 12 参与。
  assert.equal(map.colors.size, 4, '几何过滤后 1 / 2 / 10 / 11 有材料')
  assert.ok(map.colors.has(1) && map.colors.has(2) && map.colors.has(10))
  assert.equal(map.colors.has(3), false, '文档里有、几何里没有 → 不上色')
  assert.equal(map.colors.get(1).length, 3)

  const legend = byKey(map.legend)
  assert.deepEqual(
    map.legend.map((entry) => [entry.key, entry.name, entry.memberCount]),
    [
      ['material:1', 'C30', 3],
      ['material:2', 'Q355', 1],
    ],
  )
  assert.equal(legend.get('material:1').color, paletteForKey('material', 1).color)
  assert.equal(map.unmatchedMemberCount, 1, 'id=12 没有 materialId')
})

test('material：同一材料同色；定义上的十六进制 color 优先', () => {
  const document = fixture({
    materials: [
      { id: 1, name: 'C30', kind: 'concrete', E: 3e10, color: '#7bd88f' },
      { id: 2, name: 'Q355', kind: 'steel', E: 2.06e11, color: 'red' },
    ],
  })
  const map = modelColorMap(document, 'material', null)
  const legend = byKey(map.legend)
  assert.equal(legend.get('material:1').color, '#7bd88f')
  assert.deepEqual(legend.get('material:1').rgb, hexToLinearRgb('#7bd88f'))
  assert.equal(legend.get('material:2').color, paletteForKey('material', 2).color)
  assert.deepEqual(map.colors.get(1), map.colors.get(10), '同一材料用同一个颜色')
  assert.notDeepEqual(map.colors.get(1), map.colors.get(3), '材料 1 与材料 2 不同色')
})

test('section：框架 / 面截面分开命名；显式 color 优先；未指定计入未匹配', () => {
  const document = fixture({
    frameSections: [
      ...fixture().frameSections,
      { id: 4, name: '钢柱', shape: 'h', params: { h: 0.3 }, color: '#e0a35a' },
    ],
    members: [
      ...fixture().members,
      { id: 30, kind: 'frame', sectionId: 4 },
      { id: 31, kind: 'solid', sectionId: 777 },
    ],
  })
  const map = modelColorMap(document, 'section', {
    members: [...geometry.members, { id: 30 }, { id: 31 }],
  })
  const legend = byKey(map.legend)
  assert.equal(legend.get('frame-section:1').name, '框架截面：柱 400×400')
  assert.equal(legend.get('frame-section:2').name, '框架截面：梁 300×600')
  assert.equal(legend.get('surface-section:3').name, '面截面：板 150')
  assert.equal(legend.get('frame-section:4').name, '框架截面：钢柱')
  assert.equal(legend.get('frame-section:4').color, '#e0a35a')
  assert.equal(map.colors.has(10), true, '面构件按面截面')
  assert.equal(map.colors.has(11), true, 'solid 也按 sectionId 解析')
  assert.equal(legend.get('frame-section:777').name, '框架截面 #777', '缺失定义给 id 回退名')
  assert.equal(map.unmatchedMemberCount, 1, 'id=12 没有 sectionId')
  // 图例顺序：框架截面定义顺序 → 面截面定义顺序。
  assert.deepEqual(
    map.legend.map((entry) => entry.key),
    [
      'frame-section:1',
      'frame-section:2',
      'frame-section:4',
      'surface-section:3',
      'frame-section:777',
    ],
  )
})

test('type：框架 / 面 / 体块 / 连接各有固定色与计数', () => {
  const map = modelColorMap(fixture(), 'type', geometry)
  const legend = byKey(map.legend)
  assert.deepEqual(
    map.legend.map((entry) => [entry.key, entry.memberCount, entry.linkCount ?? 0]),
    [
      ['type:frame', 3, 0],
      ['type:surface', 1, 0],
      ['type:solid', 1, 0],
      ['type:link', 0, 3],
    ],
  )
  assert.equal(map.colors.size, 5)
  assert.equal(map.linkColors.size, 3)
  assert.equal(map.unmatchedMemberCount, 0)
  assert.equal(legend.get('type:frame').name, '框架构件')
  assert.equal(legend.get('type:link').name, '连接')
  // 类型色是固定色，不随 id 变化。
  assert.deepEqual(modelColorMap(fixture(), 'type', null).colors.get(1), map.colors.get(1))
})

test('group：无色组也生成确定性颜色；显式 color 优先；连接 / 未分组计数', () => {
  const document = fixture()
  const first = modelColorMap(document, 'group', null)
  const second = modelColorMap(document, 'group', null)
  const legend = byKey(first.legend)

  assert.deepEqual(
    first.legend.map((entry) => [entry.key, entry.name, entry.memberCount, entry.linkCount]),
    [
      ['group:12', '首段组', 3, 1],
      ['group:13', '次段组', 0, 1],
      ['group:14', '无成员组', 1, 0],
    ],
    '空组 / resolved 组不进图例',
  )
  assert.equal(legend.get('group:13').color, '#4cc2ff', '显式 color 优先')
  assert.equal(legend.get('group:12').color, paletteForKey('group', 12).color)
  assert.notEqual(legend.get('group:12').color, legend.get('group:14').color)
  assert.deepEqual(first.colors, second.colors, '每次生成的颜色一致')
  assert.deepEqual(first.linkColors, second.linkColors)
  assert.equal(first.colors.get(2), legend.get('group:12').rgb, '多组取文档顺序第一个')
  assert.equal(first.unmatchedMemberCount, 2, 'id=11 / 12 没有显式组')
})

test('geometry：只给真实存在的构件上色，图例计数同步过滤', () => {
  const map = modelColorMap(fixture(), 'group', { members: [{ id: 2 }, { id: 10 }] })
  assert.deepEqual([...map.colors.keys()].sort((a, b) => a - b), [2, 10])
  const legend = byKey(map.legend)
  assert.equal(legend.get('group:12').memberCount, 1, '只有 id=2 属于组 12')
  assert.equal(legend.get('group:13').memberCount, 0)
  assert.equal(legend.get('group:13').linkCount, 1, '连接仍属于组 13，所以图例有它')
  assert.equal(legend.get('group:14').memberCount, 1)
  assert.equal(map.unmatchedMemberCount, 0, '两个可见构件都有组')
  assert.equal(map.linkColors.size, 2, '连接没有几何行；无组的 72 保持默认链接色')
})

test('畸形输入：不抛异常，空结果', () => {
  for (const document of [null, undefined, {}, { members: 'x', groups: [null, 1] }]) {
    for (const mode of COLOR_MODES) {
      const map = modelColorMap(document, mode, null)
      assert.equal(map.colors.size, 0)
      assert.equal(map.linkColors.size, 0)
      assert.ok(Array.isArray(map.legend))
    }
  }
  const malformed = modelColorMap(
    {
      members: [null, 1, { id: 'x' }, { id: 1, kind: 'frame', materialId: 'a', sectionId: NaN }],
      materials: [null, { id: 'x' }, { id: 1 }],
      frameSections: [null, { id: 1 }],
      groups: [{ id: 1, membership: 'explicit', attributes: null }],
    },
    'section',
    null,
  )
  assert.equal(malformed.colors.size, 0)
  assert.equal(malformed.unmatchedMemberCount, 1)
})

/* ─────────────── P334：原始结构视图的默认类型色 ─────────────── */


function typeFixture() {
  return {
    joints: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [0, 0, 4] },
      { id: 3, coords: [0, 0, 4] },
      { id: 4, coords: [6, 0, 4] },
      { id: 5, coords: [0, 0, 0] },
      { id: 6, coords: [3, 0, 3] },
      { id: 10, coords: [0, 0, 0] },
      { id: 11, coords: [1, 0, 0] },
      { id: 12, coords: [0, 0, 0] },
      { id: 13, coords: [0, 0, 0] },
      { id: 70, coords: [0, 0, 1] },
      { id: 71, coords: [0, 0, 2] },
    ],
    members: [
      // 竖向 → 柱
      { id: 1, kind: 'frame', joints: [1, 2] },
      // 水平 → 梁
      { id: 2, kind: 'frame', joints: [3, 4] },
      // 斜向 → 支撑
      { id: 3, kind: 'frame', joints: [5, 6] },
      // 面 / 体块
      { id: 10, kind: 'surface', joints: [10] },
      { id: 11, kind: 'solid', joints: [11] },
      // 零长构件：不猜角色，退回 frame
      { id: 12, kind: 'frame', joints: [12, 13] },
      // 连接
      { id: 70, kind: 'link', joints: [70, 71] },
    ],
  }
}

test('defaultTypeColorMap：柱/梁/支撑/面/体块各有类型色，且不共用同一颜色', () => {
  const map = defaultTypeColorMap(typeFixture())
  assert.equal(map.mode, 'default')
  const legendKeys = map.legend.map((entry) => entry.key)
  assert.deepEqual(legendKeys, [
    'default-type:column',
    'default-type:beam',
    'default-type:brace',
    'default-type:frame',
    'default-type:surface',
    'default-type:solid',
    'default-type:link',
  ])
  const colors = [1, 2, 3, 10, 11, 12].map((id) => map.colors.get(id))
  assert.ok(colors.every((rgb) => Array.isArray(rgb) && rgb.length === 3))
  assert.notDeepEqual(map.colors.get(1), map.colors.get(2), '柱与梁不能同色')
  assert.notDeepEqual(map.colors.get(2), map.colors.get(3), '梁与支撑不能同色')
  assert.notDeepEqual(map.colors.get(1), map.colors.get(3), '柱与支撑不能同色')
  assert.notDeepEqual(map.colors.get(10), map.colors.get(11), '面与体块不能同色')
  assert.equal(map.linkColors.size, 1, '连接也按类型色上色')
})

test('defaultTypeColorMap：按真实几何过滤；空文档返回空映射', () => {
  const filtered = defaultTypeColorMap(typeFixture(), { members: [{ id: 2 }] })
  assert.deepEqual([...filtered.colors.keys()], [2], '只给几何里真实存在的构件上色')
  assert.deepEqual(
    filtered.legend.map((entry) => entry.key),
    ['default-type:beam', 'default-type:link'],
    '图例只保留有构件的类型；连接按文档里真实存在的 links',
  )

  const empty = defaultTypeColorMap(null)
  assert.equal(empty.colors.size, 0)
  assert.equal(empty.linkColors.size, 0)
  assert.deepEqual(empty.legend, [])
})

test('modelColorMap 的 default 模式仍是空映射：默认类型色只由视口在无结果时兜底', () => {
  const map = modelColorMap(typeFixture(), 'default')
  assert.equal(map.colors.size, 0, '着色开关语义不变，不把默认色偷换成按类型')
  assert.deepEqual([...map.legend], [])
})
