/**
 * 显示模式契约与偏好持久化的单元测试（node --test，无 DOM、无 three）。
 *
 * 这里钉住两件事：
 *
 *  1. **决策点**：`wire` 路径一次也不碰实体 builder（用计数替身断言
 *     `buildMemberMesh` 的调用次数为 0）——这是"默认视图能打开 10 万构件"
 *     的前提，不能只靠读代码保证；
 *  2. **默认值与持久化**：默认 `wire`、荷载/标签/支座默认关、网格默认开；
 *     坏 JSON / 坏字段 / 抛错的 storage 都回落默认值而不是把界面弄崩。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  DEFAULT_DISPLAY_MODE,
  DISPLAY_MODES,
  DISPLAY_MODE_LABELS,
  buildModelDisplay,
  buildSurfaceDisplay,
  displayPath,
  isDisplayMode,
} from './display.js'
import {
  DEFAULT_DISPLAY_SETTINGS,
  DISPLAY_STORAGE_KEY,
  createDisplayPersistence,
  normalizeDisplaySettings,
} from './persist.js'
import { store } from './store.js'

const MEMBERS = [
  { id: 1, from: [0, 0, 0], to: [0, 0, 3], kindName: 'frame' },
  { id: 2, from: [0, 0, 3], to: [4, 0, 3], kindName: 'frame' },
]
const PLATE = {
  kind: 'plate',
  member: { id: 9 },
  corners: [
    [0, 0, 3],
    [4, 0, 3],
    [4, 3, 3],
    [0, 3, 3],
  ],
  thickness: 0.15,
}
const NODES = [
  { id: 1, coords: [0, 0, 0] },
  { id: 2, coords: [0, 0, 3] },
]

/** 计数替身：只回答"被调了几次、收到了什么"，不建任何对象。 */
function createCountingBuilders() {
  const calls = {
    solidMember: 0,
    solidBody: 0,
    solidPlate: 0,
    translucentPlate: 0,
    filledPlate: 0,
    markInactive: 0,
    wireMembers: 0,
    wireNodes: 0,
    wirePlates: 0,
  }
  const received = { wireMembers: null, wireNodes: null, wirePlates: null }
  return {
    calls,
    received,
    builders: {
      solidMember(visual) {
        calls.solidMember += 1
        return { kind: 'solid-member', id: visual.member.id }
      },
      solidBody(visual) {
        calls.solidBody += 1
        return { kind: 'solid-body', id: visual.member.id }
      },
      solidPlate(visual) {
        calls.solidPlate += 1
        return { kind: 'solid-plate', id: visual.member.id }
      },
      translucentPlate(visual) {
        calls.translucentPlate += 1
        return { kind: 'translucent-plate', id: visual.member.id }
      },
      filledPlate(visual) {
        calls.filledPlate += 1
        return { kind: 'filled-plate', id: visual.member.id }
      },
      markInactive() {
        calls.markInactive += 1
      },
      wireMembers(members, options) {
        calls.wireMembers += 1
        received.wireMembers = { members, options }
        return { kind: 'wire-members', count: members.length }
      },
      wireNodes(nodes, options) {
        calls.wireNodes += 1
        received.wireNodes = { nodes, options }
        return { kind: 'wire-nodes', count: nodes.length }
      },
      wirePlates(plates, options) {
        calls.wirePlates += 1
        received.wirePlates = { plates, options }
        return { kind: 'wire-plates', count: plates.length }
      },
    },
  }
}

test('isDisplayMode / displayPath：wire / solid / hidden 三态，坏值回落点线', () => {
  assert.deepEqual([...DISPLAY_MODES], ['wire', 'solid', 'hidden'])
  assert.equal(DEFAULT_DISPLAY_MODE, 'wire')
  assert.equal(DISPLAY_MODE_LABELS.wire, '点线')
  assert.equal(DISPLAY_MODE_LABELS.hidden, '隐藏')
  assert.equal(isDisplayMode('wire'), true)
  assert.equal(isDisplayMode('solid'), true)
  assert.equal(isDisplayMode('hidden'), true)
  for (const bad of ['', 'WIRE', null, undefined, 0, {}, 'shaded']) {
    assert.equal(isDisplayMode(bad), false)
    assert.equal(displayPath(bad), 'wire', '坏值不能把 10 万构件拖去建实体')
  }
  assert.equal(displayPath('solid'), 'solid')
  assert.equal(displayPath('hidden'), 'hidden')
})

test('buildModelDisplay(wire)：只调线框 builder，实体 builder 调用次数为 0', () => {
  const harness = createCountingBuilders()
  const result = buildModelDisplay(
    {
      mode: 'wire',
      visuals: [
        { kind: 'member', member: MEMBERS[0], size: { b: 0.4, h: 0.4 }, kindName: 'frame' },
        { kind: 'member', member: MEMBERS[1], size: { b: 0.3, h: 0.6 }, kindName: 'frame' },
        PLATE,
      ],
      nodes: NODES,
      selectedId: 2,
      selectedNodeIds: [1, 2],
    },
    harness.builders,
  )

  assert.equal(result.path, 'wire')
  assert.equal(harness.calls.solidMember, 0, 'wire 模式绝不能建 BoxGeometry')
  assert.equal(harness.calls.solidPlate, 0, 'wire 模式绝不能建板棱柱')
  assert.equal(harness.calls.wireMembers, 1, '全部构件必须合成一个批次')
  assert.equal(harness.calls.wireNodes, 1, '全部节点必须合成一个 Points 批次')
  assert.equal(harness.calls.wirePlates, 1, '全部板必须合成一个轮廓批次')
  assert.equal(result.memberObjects.length, 0)
  assert.equal(result.plateObjects.length, 0)
  assert.equal(result.wire.members.count, 2)
  assert.equal(result.wire.nodes.count, 2)
  assert.equal(result.wire.plates.count, 1)

  // 传下去的构件描述符带到端点、柱梁类型与选中态。
  const [first, second] = harness.received.wireMembers.members
  assert.deepEqual(first, { id: 1, from: [0, 0, 0], to: [0, 0, 3], kind: 'frame', inactive: false })
  assert.deepEqual(second, { id: 2, from: [0, 0, 3], to: [4, 0, 3], kind: 'frame', inactive: false })
  assert.equal(harness.received.wireMembers.options.selectedId, 2)
  assert.deepEqual(harness.received.wirePlates.plates[0].corners, PLATE.corners)
})

test('体块显示不受框架显示模式影响：wire / solid / hidden 三路都只建体块网格', () => {
  const body = {
    kind: 'body',
    member: { id: 7, nodeIds: [1, 2, 3, 4, 5, 6, 7, 8], type: 'hex8' },
    points: [
      [0, 0, 0],
      [1, 0, 0],
      [1, 1, 0],
      [0, 1, 0],
      [0, 0, 1],
      [1, 0, 1],
      [1, 1, 1],
      [0, 1, 1],
    ],
    kindName: 'solid',
  }
  for (const mode of ['wire', 'solid', 'hidden']) {
    const harness = createCountingBuilders()
    const result = buildModelDisplay(
      { mode, visuals: [body, { kind: 'member', member: MEMBERS[0], kindName: 'frame' }, PLATE] },
      harness.builders,
    )
    assert.equal(harness.calls.solidBody, 1, `${mode} 下体块要建真实体积网格`)
    assert.equal(result.bodyObjects.length, 1, `${mode} 下体块进入 bodyObjects`)
    assert.equal(
      harness.calls.solidMember,
      mode === 'solid' ? 1 : 0,
      '只有 solid 模式下的框架构件走截面挤出；体块不能混进去',
    )
    // 体块没有 from/to，不能混进框架线框批次（否则会被当成几何无效跳过或
    // 只画一条首棱）；框架自身仍按原显示模式走。
    assert.equal(
      harness.received.wireMembers === null
        ? 0
        : harness.received.wireMembers.members.length,
      mode === 'wire' ? 1 : 0,
    )
  }
})

test('体块在隐藏集合里不建网格；未激活体块走幽灵钩子', () => {
  const body = {
    kind: 'body',
    member: { id: 7, nodeIds: [1, 2, 3, 4, 5, 6, 7, 8] },
    points: Array.from({ length: 8 }, (_, index) => [index % 2, Math.floor(index / 4), 0]),
    kindName: 'solid',
  }
  const hiddenHarness = createCountingBuilders()
  const hiddenResult = buildModelDisplay(
    { mode: 'solid', visuals: [body], hiddenIds: new Set([7]) },
    hiddenHarness.builders,
  )
  assert.equal(hiddenHarness.calls.solidBody, 0)
  assert.equal(hiddenResult.bodyObjects.length, 0)
  assert.equal(hiddenResult.hidden, 1)

  const inactiveHarness = createCountingBuilders()
  const inactiveResult = buildModelDisplay(
    { mode: 'wire', visuals: [body], inactiveIds: new Set([7]) },
    inactiveHarness.builders,
  )
  assert.equal(inactiveHarness.calls.solidBody, 1)
  assert.equal(inactiveHarness.calls.markInactive, 1)
  assert.equal(inactiveResult.bodyObjects.length, 0)
  assert.equal(inactiveResult.inactiveObjects.length, 1)
})

test('buildModelDisplay(wire)：1 万构件仍只产生 3 个批次对象（draw call 与构件数无关）', () => {
  const visuals = Array.from({ length: 10000 }, (_, index) => ({
    kind: 'member',
    member: { id: index + 1, from: [index, 0, 0], to: [index, 0, 3] },
    kindName: 'frame',
  }))
  const harness = createCountingBuilders()
  const result = buildModelDisplay({ mode: 'wire', visuals, nodes: NODES }, harness.builders)
  assert.equal(harness.calls.solidMember, 0, '1 万构件时也绝不能建实体')
  assert.equal(harness.calls.wireMembers, 1, '1 万构件只允许一个构件批次')
  assert.equal(harness.calls.wireNodes, 1)
  assert.equal(harness.received.wireMembers.members.length, 10000)
  assert.equal(result.wire.members.count, 10000)
  const batches = [result.wire.members, result.wire.nodes, result.wire.plates].filter(
    (batch) => batch !== null,
  )
  assert.equal(batches.length, 2, '构件 1 批 + 节点 1 批（没有板）')
})

test('buildModelDisplay(solid)：实体框架 + 面填充时逐构件建实体，线框 builder 一次也不调', () => {
  const harness = createCountingBuilders()
  const result = buildModelDisplay(
    {
      mode: 'solid',
      // 面的显示独立于框架：显式 filled 才建板棱柱（固态框架也必须听面的模式）。
      surfaceMode: 'filled',
      visuals: [
        { kind: 'member', member: MEMBERS[0], size: { b: 0.4, h: 0.4 } },
        { kind: 'member', member: MEMBERS[1], size: { b: 0.3, h: 0.6 } },
        PLATE,
      ],
      inactiveIds: [9],
    },
    harness.builders,
  )
  assert.equal(result.path, 'solid')
  assert.equal(result.surfacePath, 'filled')
  assert.equal(harness.calls.solidMember, 2)
  assert.equal(harness.calls.filledPlate, 1, '填充面走零厚度 builder')
  assert.equal(harness.calls.solidPlate, 0)
  assert.equal(harness.calls.markInactive, 1, '未激活的板要走幽灵样式钩子')
  assert.equal(harness.calls.wireMembers, 0)
  assert.equal(harness.calls.wireNodes, 0)
  assert.equal(harness.calls.wirePlates, 0)
  assert.equal(result.memberObjects.length, 2)
  assert.equal(result.plateObjects.length, 0)
  assert.equal(result.inactiveObjects.length, 1)
})

test('buildModelDisplay(solid)：面模式默认 wire 时板只画轮廓，框架仍逐构件建实体', () => {
  const harness = createCountingBuilders()
  const result = buildModelDisplay(
    {
      mode: 'solid',
      visuals: [
        { kind: 'member', member: MEMBERS[0], size: { b: 0.4, h: 0.4 } },
        PLATE,
      ],
    },
    harness.builders,
  )
  // 面的线框/填充/隐藏是**独立**选择：固态框架 + 默认线框面 = 实体构件 + 板轮廓。
  assert.equal(result.path, 'solid')
  assert.equal(result.surfacePath, 'wire')
  assert.equal(harness.calls.solidMember, 1)
  assert.equal(harness.calls.solidPlate, 0, '默认面模式是线框，不能擅自建板棱柱')
  assert.equal(harness.calls.filledPlate, 0)
  assert.equal(harness.calls.wirePlates, 1)
  assert.equal(harness.received.wirePlates.plates[0].id, 9)
})

test('buildSurfaceDisplay(wire)：只建一个轮廓批次，填充面 builder 调用次数为 0', () => {
  const harness = createCountingBuilders()
  const result = buildSurfaceDisplay(
    { surfaceMode: 'wire', visuals: [PLATE] },
    harness.builders,
  )
  assert.equal(result.surfacePath, 'wire')
  assert.equal(harness.calls.wirePlates, 1)
  assert.equal(harness.calls.solidPlate, 0, '线框面不能建面片')
  assert.equal(harness.calls.filledPlate, 0)
  assert.equal(result.wirePlates.count, 1)
  assert.deepEqual(result.plateObjects, [])
  assert.equal(result.surfaceHidden, 0)
})

test('buildSurfaceDisplay(wire)：只导荷面描述符透传 loadOnly 给轮廓批次', () => {
  const harness = createCountingBuilders()
  buildSurfaceDisplay(
    {
      surfaceMode: 'wire',
      visuals: [{ ...PLATE, loadOnly: true }, { ...PLATE, member: { id: 10 } }],
    },
    harness.builders,
  )
  assert.equal(harness.received.wirePlates.plates[0].loadOnly, true)
  assert.equal(harness.received.wirePlates.plates[1].loadOnly, false)
})

test('buildSurfaceDisplay(filled)：面片按块建，未激活面走幽灵钩子而不是混进普通面', () => {
  const harness = createCountingBuilders()
  const result = buildSurfaceDisplay(
    {
      surfaceMode: 'filled',
      visuals: [PLATE, { ...PLATE, member: { id: 10 } }],
      inactiveIds: [10],
    },
    harness.builders,
  )
  assert.equal(result.surfacePath, 'filled')
  assert.equal(harness.calls.filledPlate, 2, '每块可见面一块零厚度填充面')
  assert.equal(harness.calls.solidPlate, 0)
  assert.equal(harness.calls.wirePlates, 0, '填充模式不再建轮廓批次')
  assert.equal(harness.calls.markInactive, 1)
  assert.equal(result.plateObjects.length, 1)
  assert.equal(result.inactiveObjects.length, 1)
})

test('buildSurfaceDisplay(translucent)：零厚度面走半透 builder，不碰填充 / 实体 builder', () => {
  const harness = createCountingBuilders()
  const result = buildSurfaceDisplay(
    {
      surfaceMode: 'translucent',
      visuals: [PLATE, { ...PLATE, member: { id: 10 } }],
    },
    harness.builders,
  )
  assert.equal(result.surfacePath, 'translucent')
  assert.equal(harness.calls.translucentPlate, 2, '每块可见面一块半透面')
  assert.equal(harness.calls.filledPlate, 0, '半透不能复用不透明填充 builder')
  assert.equal(harness.calls.solidPlate, 0)
  assert.equal(harness.calls.wirePlates, 0)
  assert.deepEqual(result.plateObjects.map((item) => item.kind), [
    'translucent-plate',
    'translucent-plate',
  ])
})

test('buildSurfaceDisplay(hidden)：不建任何面图元，数据与模型树不动（只计数）', () => {
  const harness = createCountingBuilders()
  const result = buildSurfaceDisplay(
    {
      surfaceMode: 'hidden',
      visuals: [PLATE, { ...PLATE, member: { id: 10 } }, { kind: 'plate', member: { id: 11 } }],
      hiddenIds: [10],
    },
    harness.builders,
  )
  assert.equal(result.surfacePath, 'hidden')
  assert.equal(harness.calls.solidPlate, 0)
  assert.equal(harness.calls.filledPlate, 0)
  assert.equal(harness.calls.wirePlates, 0)
  assert.equal(result.wirePlates, null)
  assert.deepEqual(result.plateObjects, [])
  assert.equal(result.surfaceHidden, 1, '一个可见面被隐藏模式藏掉')
  assert.equal(result.hidden, 1, '用户显式隐藏的面单列（不是面模式的功劳）')
  assert.equal(result.skipped, 1, '缺角点的面是几何无效，不混进隐藏计数')
})

test('buildSurfaceDisplay：非法面模式回落 wire；坏视觉行计入 skipped 不抛', () => {
  const harness = createCountingBuilders()
  for (const surfaceMode of [undefined, null, 'SOLID', 'FILLED', 'TRANSLUCENT', 7]) {
    const result = buildSurfaceDisplay({ surfaceMode, visuals: [PLATE] }, harness.builders)
    assert.equal(result.surfacePath, 'wire')
  }
  assert.equal(harness.calls.wirePlates, 6, '每次回落都只建轮廓批次')
  assert.equal(harness.calls.solidPlate, 0)
  assert.equal(harness.calls.translucentPlate, 0)
  assert.equal(harness.calls.filledPlate, 0)

  const broken = buildSurfaceDisplay(
    {
      surfaceMode: 'wire',
      visuals: [null, { kind: 'plate', member: null }, { kind: 'plate', member: { id: 3 } }],
    },
    harness.builders,
  )
  assert.equal(broken.skipped, 3)
  assert.equal(broken.wirePlates, null, '没有合法面时不建空批次')
})

test('buildModelDisplay(wire + surfaceMode filled)：框架仍只有 1 个线框批次，面按块建', () => {
  const harness = createCountingBuilders()
  const result = buildModelDisplay(
    {
      mode: 'wire',
      surfaceMode: 'filled',
      visuals: [
        { kind: 'member', member: MEMBERS[0], size: { b: 0.4, h: 0.4 }, kindName: 'frame' },
        { kind: 'member', member: MEMBERS[1], size: { b: 0.4, h: 0.4 }, kindName: 'frame' },
        PLATE,
      ],
      nodes: NODES,
    },
    harness.builders,
  )
  assert.equal(result.path, 'wire')
  assert.equal(result.surfacePath, 'filled')
  assert.equal(harness.calls.wireMembers, 1, '面填充不能让框架退回逐构件建实体')
  assert.equal(harness.calls.solidMember, 0)
  assert.equal(harness.calls.filledPlate, 1)
  assert.deepEqual(result.plateObjects.map((item) => item.id), [9])
})

test('buildModelDisplay(wire + surfaceMode translucent)：框架仍轻量，面走半透 builder', () => {
  const harness = createCountingBuilders()
  const result = buildModelDisplay(
    {
      mode: 'wire',
      surfaceMode: 'translucent',
      visuals: [
        { kind: 'member', member: MEMBERS[0], size: { b: 0.4, h: 0.4 }, kindName: 'frame' },
        PLATE,
      ],
      nodes: NODES,
    },
    harness.builders,
  )
  assert.equal(result.path, 'wire')
  assert.equal(result.surfacePath, 'translucent')
  assert.equal(harness.calls.wireMembers, 1)
  assert.equal(harness.calls.translucentPlate, 1)
  assert.equal(harness.calls.filledPlate, 0)
  assert.equal(harness.calls.solidMember, 0)
})

test('buildModelDisplay：坏输入不抛，空数组返回空批次，坏构件计入 skipped', () => {
  const harness = createCountingBuilders()
  for (const input of [null, undefined, {}, { mode: 'wire' }]) {
    const result = buildModelDisplay(input, harness.builders)
    assert.equal(result.path, 'wire')
    assert.deepEqual(result.memberObjects, [])
    assert.deepEqual(result.plateObjects, [])
    assert.equal(result.wire.members, null)
    assert.equal(result.wire.nodes, null)
    assert.equal(result.wire.plates, null)
  }
  assert.equal(harness.calls.wireMembers, 0, '没有构件时不该建空批次')
  assert.equal(harness.calls.solidMember, 0)

  const broken = buildModelDisplay(
    {
      mode: 'wire',
      visuals: [
        null,
        { kind: 'member', member: null },
        { kind: 'member', member: { id: 3, from: [0, 0, 0], to: [0, 0, 0] } },
        { kind: 'plate', member: { id: 4 }, corners: [[0, 0, 0]] },
      ],
    },
    harness.builders,
  )
  assert.equal(broken.skipped, 4)
  assert.equal(broken.wire.members, null)
  assert.equal(broken.wire.plates, null)
})

test('buildModelDisplay(wire)：隐藏构件不建图元，也不计进 skipped（隐藏不是"几何无效"）', () => {
  const harness = createCountingBuilders()
  const result = buildModelDisplay(
    {
      mode: 'wire',
      visuals: [
        { kind: 'member', member: MEMBERS[0], kindName: 'frame' },
        { kind: 'member', member: MEMBERS[1], kindName: 'frame' },
        PLATE,
      ],
      nodes: NODES,
      hiddenIds: new Set([1]),
    },
    harness.builders,
  )
  // 线框批次仍在（2 号构件 + 板），但 1 号的描述符不能出现。
  assert.equal(harness.calls.wireMembers, 1)
  assert.deepEqual(
    harness.received.wireMembers.members.map((item) => item.id),
    [2],
    '隐藏构件不能留在批次里（否则仍可被拾取/框选）',
  )
  assert.deepEqual(
    harness.received.wirePlates.plates.map((item) => item.id),
    [9],
    '板不属于隐藏集合时照常画',
  )
  assert.equal(result.hidden, 1, '隐藏计数单列')
  assert.equal(result.skipped, 0, '隐藏的构件不是"几何无效"')
})

test('buildModelDisplay(solid)：隐藏构件的全部视口对象都不建（体块/面按 member id 生效）', () => {
  const harness = createCountingBuilders()
  const result = buildModelDisplay(
    {
      mode: 'solid',
      visuals: [
        { kind: 'member', member: MEMBERS[0], size: { b: 0.4, h: 0.4 } },
        { kind: 'member', member: MEMBERS[1], size: { b: 0.3, h: 0.6 } },
        // 同一根面构件的两个 shell 单元行（共用 member id 9）：全部隐藏。
        PLATE,
        { ...PLATE },
      ],
      hiddenIds: [9],
    },
    harness.builders,
  )
  assert.equal(result.path, 'solid')
  assert.equal(harness.calls.solidMember, 2, '框架照常建')
  assert.equal(harness.calls.solidPlate, 0, '隐藏的面构件一块都不能建')
  assert.deepEqual(result.plateObjects, [])
  // 两根框架都在可见集合里，没有它们的实体对象被"藏掉"。
  assert.equal(result.hidden, 2, '两个 shell 单元行都计入同一根构件的隐藏')
})

test('buildModelDisplay：hiddenIds 的坏值忽略，不影响正常构件', () => {
  const harness = createCountingBuilders()
  const result = buildModelDisplay(
    {
      mode: 'wire',
      visuals: [{ kind: 'member', member: MEMBERS[0], kindName: 'frame' }],
      hiddenIds: ['1', -1, Number.NaN, null, 2],
    },
    harness.builders,
  )
  assert.deepEqual(
    harness.received.wireMembers.members.map((item) => item.id),
    [1],
    "字符串 '1' / 负数 / NaN 都不是合法隐藏 id",
  )
  assert.equal(result.hidden, 0)
})

test('buildModelDisplay：坏的 hiddenIds 容器（数字/普通对象）当空集合，不抛', () => {
  const harness = createCountingBuilders()
  for (const hiddenIds of [7, {}, 'x', null, undefined]) {
    const result = buildModelDisplay(
      {
        mode: 'wire',
        visuals: [{ kind: 'member', member: MEMBERS[0], kindName: 'frame' }],
        hiddenIds,
      },
      harness.builders,
    )
    assert.equal(result.hidden, 0)
    assert.equal(harness.received.wireMembers.members.length > 0, true)
  }
})

test('store：默认显示模式是 wire、面显示默认 wire，荷载/标签/支座默认关、网格默认开', () => {
  // 全新进程里 store 是模块单例：默认值必须与用户裁决一致。
  assert.equal(store.displayMode, 'wire')
  assert.equal(store.surfaceDisplayMode, 'wire', 'P157 默认面显示 = 线框（保持原外观）')
  assert.equal(store.showLoads, false)
  assert.equal(store.showLabels, false)
  assert.equal(store.showSupports, false)
  assert.equal(store.showGrid, true)
  assert.equal(DEFAULT_DISPLAY_SETTINGS.displayMode, 'wire')
  assert.equal(DEFAULT_DISPLAY_SETTINGS.surfaceDisplayMode, 'wire')
})

test('store：setSurfaceDisplayMode 只认五态、同值不 emit、不碰框架 displayMode', () => {
  const events = []
  const unsubscribe = store.subscribe(() => events.push(store.surfaceDisplayMode))
  store.setSurfaceDisplayMode('translucent')
  assert.equal(store.surfaceDisplayMode, 'translucent', 'P14 半透')
  assert.equal(store.displayMode, 'wire', '面模式与框架模式互不影响')
  store.setSurfaceDisplayMode('filled')
  assert.equal(store.surfaceDisplayMode, 'filled')
  store.setSurfaceDisplayMode('solid')
  assert.equal(store.surfaceDisplayMode, 'solid', 'P339 实体面')
  store.setSurfaceDisplayMode('hidden')
  assert.equal(store.surfaceDisplayMode, 'hidden')
  // 重复设置同一个值不 emit（Ribbon 勾选与设置下拉可能同时触发）。
  const before = events.length
  store.setSurfaceDisplayMode('hidden')
  assert.equal(events.length, before)
  // 非法值不改状态、不 emit。
  for (const bad of ['shaded', '', null, 1]) {
    store.setSurfaceDisplayMode(bad)
    assert.equal(store.surfaceDisplayMode, 'hidden')
    assert.equal(events.length, before)
  }
  unsubscribe()
  store.setSurfaceDisplayMode('wire')
})

test('store：setDisplayMode/toggleDisplayMode 生效，非法模式被忽略', () => {
  const events = []
  const unsubscribe = store.subscribe(() => events.push(store.displayMode))
  store.setDisplayMode('solid')
  assert.equal(store.displayMode, 'solid')
  store.toggleDisplayMode()
  assert.equal(store.displayMode, 'wire')
  // 重复设置同一个值不 emit（快捷键与菜单可能同时触发）。
  const before = events.length
  store.setDisplayMode('wire')
  assert.equal(events.length, before)
  // 非法值不改状态、不 emit。
  store.setDisplayMode('shaded')
  assert.equal(store.displayMode, 'wire')
  assert.equal(events.length, before)
  unsubscribe()
  store.setDisplayMode('wire')
})

test('store：显示开关都是布尔，并在 emit 前生效', () => {
  const seen = []
  const unsubscribe = store.subscribe(() => {
    seen.push({ labels: store.showLabels, supports: store.showSupports, grid: store.showGrid })
  })
  store.setShowLabels(true)
  store.setShowSupports(true)
  store.setShowGrid(false)
  assert.deepEqual(seen, [
    { labels: true, supports: false, grid: true },
    { labels: true, supports: true, grid: true },
    { labels: true, supports: true, grid: false },
  ])
  unsubscribe()
  store.setShowLabels(false)
  store.setShowSupports(false)
  store.setShowGrid(true)
})

test('normalizeDisplaySettings：只认已知字段，坏值/未知模式回落默认', () => {
  assert.deepEqual(normalizeDisplaySettings(null), { ...DEFAULT_DISPLAY_SETTINGS })
  assert.deepEqual(normalizeDisplaySettings('wire'), { ...DEFAULT_DISPLAY_SETTINGS })
  assert.deepEqual(normalizeDisplaySettings({ displayMode: 'shaded' }), {
    ...DEFAULT_DISPLAY_SETTINGS,
  })
  const normalized = normalizeDisplaySettings({
    displayMode: 'solid',
    surfaceDisplayMode: 'filled',
    showLoads: true,
    showLabels: 'yes',
    showGravity: 1,
    showSupports: true,
    showGrid: false,
    futureField: 42,
  })
  assert.equal(normalized.displayMode, 'solid')
  assert.equal(normalized.surfaceDisplayMode, 'filled', '面显示模式独立持久化')
  // P304：旧偏好只有总开关 `showLoads`，读取时迁移成三个独立开关都开启。
  assert.equal(normalized.showPointLoads, true)
  assert.equal(normalized.showFrameLoads, true)
  assert.equal(normalized.showSurfaceLoads, true)
  assert.equal(normalized.showLabels, false, '非布尔值回落默认')
  assert.equal(normalized.loadDirectionFilter, 'all', '方向过滤默认不过滤')

  // 新偏好优先：三个分类开关各自独立，不再有总开关字段。
  const split = normalizeDisplaySettings({
    showPointLoads: true,
    showFrameLoads: false,
    showSurfaceLoads: true,
    loadDirectionFilter: 'gravity',
    showLoads: false,
  })
  assert.deepEqual(
    [split.showPointLoads, split.showFrameLoads, split.showSurfaceLoads],
    [true, false, true],
    '旧总开关不能覆盖新分类开关',
  )
  assert.equal(split.loadDirectionFilter, 'gravity')
  assert.equal('showLoads' in split, false, '总开关不再持久化，避免双真相源')
  for (const bad of ['up', null, 1, '']) {
    assert.equal(
      normalizeDisplaySettings({ loadDirectionFilter: bad }).loadDirectionFilter,
      'all',
      `非法方向过滤 ${String(bad)} 回落 all`,
    )
  }
  assert.equal(normalized.showGravity, false)
  assert.equal(normalized.showSupports, true)
  assert.equal(normalized.showGrid, false)
  assert.equal('futureField' in normalized, false, '未知字段不写进偏好')
  // 旧偏好（P157 之前没有这个字段）与坏值都回落线框：不能把面"变没"或"变实"。
  for (const bad of [undefined, null, 'SOLID', 'FILLED', 'TRANSLUCENT', '', 1]) {
    assert.equal(
      normalizeDisplaySettings({ surfaceDisplayMode: bad }).surfaceDisplayMode,
      'wire',
      `非法面模式 ${String(bad)} 应回落 wire`,
    )
  }
  for (const mode of ['wire', 'translucent', 'filled', 'solid', 'hidden']) {
    assert.equal(normalizeDisplaySettings({ surfaceDisplayMode: mode }).surfaceDisplayMode, mode)
  }
})

/** 内存里的 `Storage` 替身（与 `localStorage` 同形）。 */
function memoryStorage(initialText = null) {
  const values = new Map()
  if (initialText !== null) values.set(DISPLAY_STORAGE_KEY, initialText)
  return {
    values,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value)
    },
  }
}

test('持久化：写入后读回同一组偏好；没有存储时读默认值、写返回 false', () => {
  const storage = memoryStorage()
  const persistence = createDisplayPersistence(storage)
  assert.deepEqual(persistence.load(), { ...DEFAULT_DISPLAY_SETTINGS })

  const saved = persistence.save({ ...DEFAULT_DISPLAY_SETTINGS, displayMode: 'solid', showLabels: true })
  assert.equal(saved, true)
  const loaded = persistence.load()
  assert.equal(loaded.displayMode, 'solid')
  assert.equal(loaded.showLabels, true)

  // 面显示模式随偏好一起往返（P157）：刷新/重启后仍是用户选的那一档。
  const surfaceStorage = memoryStorage()
  const surfacePersistence = createDisplayPersistence(surfaceStorage)
  for (const mode of ['translucent', 'filled', 'solid', 'hidden', 'wire']) {
    surfacePersistence.save({ ...DEFAULT_DISPLAY_SETTINGS, surfaceDisplayMode: mode })
    assert.equal(surfacePersistence.load().surfaceDisplayMode, mode)
  }
  // 旧偏好没有该字段：读取时回落 wire，保持 P157 之前的外观。
  const legacy = createDisplayPersistence(
    memoryStorage('{"displayMode":"wire","showGrid":true}'),
  )
  assert.equal(legacy.load().surfaceDisplayMode, 'wire')

  const none = createDisplayPersistence(null)
  assert.deepEqual(none.load(), { ...DEFAULT_DISPLAY_SETTINGS })
  assert.equal(none.save({ displayMode: 'solid' }), false)
})

test('持久化：坏 JSON / 坏字段 / 抛错的 storage 都回落默认值，不抛', () => {
  const corrupt = createDisplayPersistence(memoryStorage('{not json'))
  assert.deepEqual(corrupt.load(), { ...DEFAULT_DISPLAY_SETTINGS })

  const wrongShape = createDisplayPersistence(memoryStorage('{"displayMode":42,"showGrid":"no"}'))
  assert.deepEqual(wrongShape.load(), { ...DEFAULT_DISPLAY_SETTINGS })

  const partial = createDisplayPersistence(memoryStorage('{"displayMode":"solid"}'))
  const loaded = partial.load()
  assert.equal(loaded.displayMode, 'solid')
  assert.equal(
    loaded.showPointLoads,
    DEFAULT_DISPLAY_SETTINGS.showPointLoads,
    '缺字段保留默认值',
  )
  assert.equal(loaded.loadDirectionFilter, 'all')

  const throwing = {
    getItem() {
      throw new Error('SecurityError')
    },
    setItem() {
      throw new Error('QuotaExceededError')
    },
  }
  const guarded = createDisplayPersistence(throwing)
  assert.deepEqual(guarded.load(), { ...DEFAULT_DISPLAY_SETTINGS })
  assert.equal(guarded.save({ displayMode: 'solid' }), false)
})

test('按组着色：groupColors 透传给 wire 批次（实体模式不碰材质）', () => {
  const colors = new Map([[7, [1, 0, 0]]])
  const calls = []
  const result = buildModelDisplay(
    {
      mode: 'wire',
      visuals: [{ kind: 'member', member: { id: 7, from: [0, 0, 0], to: [1, 0, 0], kind: 'frame' } }],
      groupColors: colors,
    },
    {
      wireMembers: (members, options) => {
        calls.push(options)
        return { object: null }
      },
    },
  )
  assert.equal(result.path, 'wire')
  assert.equal(calls[0].groupColors, colors)
  // 实体模式：display 不负责换材质（组色材质由视口按同一份映射换）。
  const solid = buildModelDisplay(
    {
      mode: 'solid',
      visuals: [{ kind: 'member', member: { id: 7, from: [0, 0, 0], to: [1, 0, 0] } }],
      groupColors: colors,
    },
    { solidMember: () => ({}) },
  )
  assert.equal(solid.memberObjects.length, 1)
})

test('buildSurfaceDisplay：wire / filled / solid 都接受三角面（3 角点）', () => {
  const seen = []
  const triangle = {
    kind: 'plate',
    member: { id: 21 },
    corners: [
      [0, 0, 0],
      [4, 0, 0],
      [4, 3, 0],
    ],
    thickness: 0.15,
    kindName: 'surface',
  }
  const wire = buildSurfaceDisplay(
    { surfaceMode: 'wire', visuals: [triangle] },
    {
      wirePlates: (plates) => {
        seen.push(...plates)
        return { object: {} }
      },
    },
  )
  assert.equal(wire.surfacePath, 'wire')
  assert.equal(seen.length, 1)
  assert.equal(seen[0].corners.length, 3)
  assert.equal(wire.skipped, 0)

  const filled = buildSurfaceDisplay(
    { surfaceMode: 'filled', visuals: [triangle] },
    { filledPlate: () => ({ userData: { plate: true } }) },
  )
  assert.equal(filled.surfacePath, 'filled')
  assert.equal(filled.plateObjects.length, 1, '三角面填充按平面三角化')
  assert.equal(filled.skipped, 0)

  const solid = buildSurfaceDisplay(
    { surfaceMode: 'solid', visuals: [triangle] },
    { solidPlate: () => ({ userData: { plate: true } }) },
  )
  assert.equal(solid.surfacePath, 'solid')
  assert.equal(solid.plateObjects.length, 1, '三角面实体按板厚挤出')
})

test('buildModelDisplay(hidden)：框架一条不建，结点仍按点显示开关独立建', () => {
  let memberCalls = 0
  let nodeCalls = 0
  const member = { id: 7, from: [0, 0, 0], to: [1, 0, 0], kind: 'frame' }
  const hidden = buildModelDisplay(
    { mode: 'hidden', visuals: [{ kind: 'member', member }], nodes: NODES },
    {
      wireMembers: () => {
        memberCalls += 1
        return { object: {} }
      },
      wireNodes: () => {
        nodeCalls += 1
        return { object: {} }
      },
    },
  )
  assert.equal(hidden.path, 'hidden')
  assert.equal(memberCalls, 0, '隐藏模式不能建框架线')
  assert.equal(hidden.wire.members, null)
  assert.equal(nodeCalls, 1, '框架隐藏但结点显示开关为默认 true')
  assert.notEqual(hidden.wire.nodes, null)

  const noNodes = buildModelDisplay(
    { mode: 'wire', showNodes: false, visuals: [{ kind: 'member', member }], nodes: NODES },
    {
      wireMembers: () => ({ object: {} }),
      wireNodes: () => {
        nodeCalls += 1
        return { object: {} }
      },
    },
  )
  assert.equal(noNodes.wire.nodes, null, 'showNodes=false 不建结点批次')
  assert.equal(nodeCalls, 1, '开关关闭后不再调 wireNodes')
})

test('buildModelDisplay(hidden)：面仍按 surfaceMode 自己的路径绘制', () => {
  const plate = {
    kind: 'plate',
    member: { id: 9 },
    corners: [
      [0, 0, 0],
      [1, 0, 0],
      [1, 1, 0],
      [0, 1, 0],
    ],
    thickness: 0.2,
    kindName: 'surface',
  }
  const result = buildModelDisplay(
    { mode: 'hidden', surfaceMode: 'wire', visuals: [plate] },
    { wirePlates: (plates) => ({ object: { count: plates.length } }) },
  )
  assert.equal(result.surfacePath, 'wire')
  assert.notEqual(result.wire.plates, null, '框架隐藏不影响面的线框')
})

test('buildModelDisplay(solid)：点显示默认也建结点批次，showNodes=false 时不建', () => {
  const member = { id: 7, from: [0, 0, 0], to: [1, 0, 0], kind: 'frame' }
  let nodeCalls = 0
  const built = buildModelDisplay(
    { mode: 'solid', visuals: [{ kind: 'member', member }], nodes: NODES },
    {
      solidMember: () => ({ userData: { memberId: 7 } }),
      wireNodes: () => {
        nodeCalls += 1
        return { object: {} }
      },
    },
  )
  assert.equal(built.path, 'solid')
  assert.equal(nodeCalls, 1)
  assert.notEqual(built.wire.nodes, null)

  const hidden = buildModelDisplay(
    { mode: 'solid', showNodes: false, visuals: [{ kind: 'member', member }], nodes: NODES },
    {
      solidMember: () => ({ userData: { memberId: 7 } }),
      wireNodes: () => {
        nodeCalls += 1
        return { object: {} }
      },
    },
  )
  assert.equal(hidden.wire.nodes, null)
  assert.equal(nodeCalls, 1)
})
