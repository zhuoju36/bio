/**
 * 工具桥的测试：**改用户眼前那张图**的能力表。
 *
 * 用一个假视口（只有 `editor` / `refresh` / `fit` / `state` 四样），
 * 因此整条链路——`defineTool` → 参数校验 → `editor.*` → 输出校验 → 渲染——
 * 都能在 Node 里跑完，不需要 DOM，也不需要浏览器。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { defineTool } from '@building-in-one/bio-core'

import { DraftEditor } from '../client/editor.js'
import { createToolBridge } from '../client/tool-bridge.js'

import { DRAWING } from './helpers.js'

/* ────────────────────────────── 夹具 ────────────────────────────── */

function fakeViewport(drawing = DRAWING) {
  const editor = new DraftEditor()
  editor.load(drawing)
  let draws = 0
  return {
    editor,
    /** 重绘次数：工具改完必须让画面跟上。 */
    draws: () => draws,
    refresh() {
      draws++
    },
    fit() {
      draws++
    },
    state() {
      return {
        tool: 'select',
        snapEnabled: true,
        orthoEnabled: false,
        gridEnabled: true,
        selected: editor.selection.size,
      }
    },
  }
}

function bridgeOver(drawing = DRAWING) {
  const viewport = fakeViewport(drawing)
  return { viewport, bridge: createToolBridge(viewport) }
}

async function ok(bridge, name, args = {}) {
  const outcome = await bridge.call(name, args)
  assert.equal(
    outcome.ok,
    true,
    outcome.ok === false ? `${outcome.error} ${JSON.stringify(outcome.issues ?? [])}` : '',
  )
  return outcome
}

async function fail(bridge, name, args = {}) {
  const outcome = await bridge.call(name, args)
  assert.equal(outcome.ok, false, `${name} 本应失败却成功了`)
  return outcome
}

const ids = (editor) => editor.entities.map((entity) => entity.id)
const near = (actual, expected, tolerance = 1e-9) =>
  actual.length === expected.length &&
  actual.every((value, index) => Math.abs(value - expected[index]) <= tolerance)

/* ────────────────────────────── 工具表 ────────────────────────────── */

test('工具表：71 个客户端工具（P1 的 15 + P314/P317/P325 补齐 + 阶段 2 图纸单位 + 阶段 3 对象可见性 + 阶段 5 块编辑闭环），全部点分小写并声明在客户端执行', () => {
  const { bridge } = bridgeOver()
  const tools = bridge.list()
  assert.equal(tools.length, 71)
  for (const tool of tools) {
    assert.match(tool.name, /^cad\.[a-z_]+$/)
    assert.equal(tool.execution, 'client')
  }
  // 前 15 个是 P1 的工具，顺序不稳定会破坏模型的 KV 缓存，钉住前缀。
  assert.deepEqual(
    tools.slice(0, 15).map((tool) => tool.name),
    [
      'cad.get_state',
      'cad.query_entities',
      'cad.select',
      'cad.move',
      'cad.copy',
      'cad.rotate',
      'cad.scale',
      'cad.mirror',
      'cad.delete',
      'cad.array_rect',
      'cad.array_polar',
      'cad.create_line',
      'cad.undo',
      'cad.redo',
      'cad.fit_view',
    ],
  )
  // P314 补齐：二维绘图/图层/标注/布局/参照/文件都有工具。
  for (const name of [
    'cad.create_entities',
    'cad.break',
    'cad.trim',
    'cad.extend',
    'cad.fillet',
    'cad.chamfer',
    'cad.explode',
    'cad.divide',
    'cad.measure',
    'cad.intersections',
    'cad.break_at_intersections',
    'cad.batch_trim',
    'cad.batch_extend',
    'cad.layers',
    'cad.set_layer',
    'cad.set_units',
    'cad.set_snap',
    'cad.set_ortho',
    'cad.annotate',
    'cad.clipboard',
    'cad.group',
    'cad.layouts',
    'cad.create_layout',
    'cad.create_viewport',
    'cad.set_space',
    'cad.xref_attach',
    'cad.xref_list',
    'cad.xref_reload',
    'cad.xref_unload',
    'cad.file_open',
    'cad.file_save',
    'cad.file_save_as',
    'cad.block_manage',
    // 阶段 5 收尾：块就地编辑三条专用工具（enter/save/cancel）。
    'cad.enter_block_edit',
    'cad.save_block_edit',
    'cad.cancel_block_edit',
    'cad.hide_objects',
    'cad.isolate_objects',
    'cad.show_all',
  ]) {
    assert.ok(tools.some((tool) => tool.name === name), `缺工具 ${name}`)
  }
})

test('functions() 投影出模型的 function schema', () => {
  const { bridge } = bridgeOver()
  const functions = bridge.functions()
  assert.equal(functions.length, 71)
  const move = functions.find((fn) => fn.name === 'cad.move')
  assert.ok(move)
  assert.equal(move.parameters.type, 'object')
  assert.deepEqual(move.parameters.required, ['dx', 'dy'])
  assert.equal(move.parameters.properties.ids.type, 'array')
  assert.match(move.description, /平移/)
})

test('未知工具返回可用清单，而不是抛错', async () => {
  const { bridge } = bridgeOver()
  const outcome = await bridge.call('cad.not_a_tool', {})
  assert.equal(outcome.ok, false)
  assert.match(outcome.error, /工具不存在：cad\.not_a_tool。可用：cad\.get_state/)
})

/* ────────────────────────── 不可恢复的操作要确认 ────────────────────────── */

test('影响面正确：读工具只读；文件写盘/换文档是 irreversible；其余可撤销', () => {
  const { bridge } = bridgeOver()
  const listed = bridge.list()
  const impacts = listed.map((tool) => tool.impact)
  assert.deepEqual(
    impacts.filter((impact) => impact === 'irreversible').length,
    3,
    '只有文件打开/保存/另存为是不可恢复（写盘或换掉当前文档）',
  )
  assert.deepEqual(
    listed.filter((tool) => tool.impact === 'irreversible').map((tool) => tool.name),
    ['cad.file_open', 'cad.file_save', 'cad.file_save_as'],
  )
  assert.deepEqual(
    listed
      .filter((tool) => tool.impact === 'read')
      .map((tool) => tool.name),
    [
      'cad.get_state',
      'cad.query_entities',
      'cad.hide_objects',
      'cad.isolate_objects',
      'cad.show_all',
      'cad.intersections',
      'cad.layers',
      'cad.layouts',
      'cad.blocks',
      // 阶段 5 收尾：块编辑的进入/取消只切换会话编辑态，不写文档、不进撤销栈。
      'cad.enter_block_edit',
      'cad.cancel_block_edit',
      'cad.xref_list',
      'cad.xref_reload',
    ],
  )
})

test('不可恢复的工具：未确认时被拦下，确认后才执行', async () => {
  const { bridge } = bridgeOver()
  let ran = 0
  bridge.registry.register(
    defineTool({
      name: 'cad.write_file',
      description: '写盘',
      parameters: { path: { type: 'string', required: true } },
      execution: 'client',
      impact: 'irreversible',
      execute: () => {
        ran++
        return { bytes: 1 }
      },
    }),
  )

  const gated = await bridge.call('cad.write_file', { path: '/tmp/a.dxf' })
  assert.equal(gated.ok, false)
  assert.equal(gated.requiresConfirmation, true)
  assert.equal(gated.impact, 'irreversible')
  assert.equal(ran, 0)

  const done = await bridge.call('cad.write_file', { path: '/tmp/a.dxf' }, { confirmed: true })
  assert.equal(done.ok, true)
  assert.equal(ran, 1)
})

/* ────────────────────────────── 看 ────────────────────────────── */

test('get_state 给出工具、选中、图层与开关', async () => {
  const { bridge, viewport } = bridgeOver()
  viewport.editor.setSelection([1, 3])
  const state = (await ok(bridge, 'cad.get_state')).value

  assert.equal(state.tool, 'select')
  assert.equal(state.entities, 4)
  assert.equal(state.selected, 2)
  assert.deepEqual(state.selection, [1, 3])
  assert.equal(state.snap, true)
  assert.equal(state.ortho, false)
  assert.equal(state.grid, true)
  assert.deepEqual(
    state.layers.map((layer) => [layer.name, layer.count, layer.hidden]),
    [
      ['0', 0, false],
      ['轴网', 2, false],
      ['梁', 2, false],
    ],
  )
})

test('query_entities 按图层/种类筛，并分页', async () => {
  const { bridge } = bridgeOver()

  const all = (await ok(bridge, 'cad.query_entities')).value
  assert.equal(all.total, 4)
  assert.equal(all.returned, 4)

  const beams = (await ok(bridge, 'cad.query_entities', { layers: ['梁'] })).value
  assert.deepEqual(
    beams.entities.map((entity) => entity.id),
    [1, 2],
  )

  const circles = (await ok(bridge, 'cad.query_entities', { kinds: ['circle'] })).value
  assert.equal(circles.total, 1)

  const page = (await ok(bridge, 'cad.query_entities', { limit: 2, offset: 3 })).value
  assert.equal(page.total, 4)
  assert.equal(page.returned, 1)
})

test('query_entities 的包围盒是粗筛（相交即命中）', async () => {
  const { bridge } = bridgeOver()
  // 竖线 [6,0]-[6,4] 与该矩形相交
  const hit = (await ok(bridge, 'cad.query_entities', {
    bbox: { minX: 5, minY: 1, maxX: 7, maxY: 2 },
  })).value
  assert.deepEqual(
    hit.entities.map((entity) => entity.id),
    [2],
  )
})

test('隐藏图层的图元不出现在查询里', async () => {
  const { bridge, viewport } = bridgeOver()
  viewport.editor.hiddenLayers.add('梁')
  const visible = (await ok(bridge, 'cad.query_entities')).value
  assert.deepEqual(
    visible.entities.map((entity) => entity.id),
    [3, 4],
  )
})

/* ────────────────────────────── 选 ────────────────────────────── */

test('select 按 ids 选中，additive 追加，clear 清空', async () => {
  const { bridge, viewport } = bridgeOver()

  assert.equal((await ok(bridge, 'cad.select', { ids: [1, 2] })).value.selected, 2)
  assert.deepEqual(ids(viewport.editor), [1, 2, 3, 4])

  assert.equal((await ok(bridge, 'cad.select', { ids: [3], additive: true })).value.selected, 3)
  assert.deepEqual([...viewport.editor.selection].sort((a, b) => a - b), [1, 2, 3])

  assert.equal((await ok(bridge, 'cad.select', { clear: true })).value.selected, 0)
})

test('select 按图层选，all 全选', async () => {
  const { bridge } = bridgeOver()
  const byLayer = (await ok(bridge, 'cad.select', { layers: ['轴网'] })).value
  assert.deepEqual(byLayer.ids, [3, 4])

  const all = (await ok(bridge, 'cad.select', { all: true })).value
  assert.equal(all.selected, 4)
})

test('select 不给定条件时拒绝，而不是默默全选', async () => {
  const { bridge } = bridgeOver()
  const outcome = await fail(bridge, 'cad.select', {})
  assert.match(outcome.error, /至少一个条件/)
})

test('select 给了不存在的 id 时报错并给出范围', async () => {
  const { bridge } = bridgeOver()
  const outcome = await fail(bridge, 'cad.select', { ids: [99] })
  assert.match(outcome.error, /图元不存在：99/)
  assert.match(outcome.error, /现有 id 范围 1–4/)
})

/* ────────────────────────────── 改 ────────────────────────────── */

test('move 平移点名图元，并把它们设为选中', async () => {
  const { bridge, viewport } = bridgeOver()
  const value = (await ok(bridge, 'cad.move', { ids: [1], dx: 0, dy: 2 })).value

  assert.equal(value.changed, true)
  assert.equal(value.touched, 1)
  assert.equal(value.selected, 1)
  assert.deepEqual([...viewport.editor.selection], [1])
  assert.ok(near(viewport.editor.entities[0].points, [0, 2, 6, 2]))

  const outcome = await ok(bridge, 'cad.move', { ids: [1], dx: 0, dy: 2 })
  assert.deepEqual(outcome.content, [{ type: 'text', text: '平移 1 个图元' }])
})

test('move 省略 ids 且没有选中时报错，指出该先做什么', async () => {
  const { bridge } = bridgeOver()
  const outcome = await fail(bridge, 'cad.move', { dx: 1, dy: 0 })
  assert.match(outcome.error, /先用 cad\.select/)
})

test('copy 生成副本，副本成为新的选中集', async () => {
  const { bridge, viewport } = bridgeOver()
  const value = (await ok(bridge, 'cad.copy', { ids: [1, 2], dx: 10, dy: 0 })).value

  assert.equal(value.created, 2)
  assert.equal(value.touched, 2)
  assert.equal(value.newIds.length, 2)
  assert.equal(viewport.editor.entities.length, 6)
  assert.deepEqual([...viewport.editor.selection], value.newIds)
})

test('rotate 以度为单位、逆时针为正', async () => {
  const { bridge, viewport } = bridgeOver()
  await ok(bridge, 'cad.rotate', { ids: [1], angle: 90, cx: 0, cy: 0 })
  assert.ok(near(viewport.editor.entities[0].points, [0, 0, 0, 6]))
})

test('scale 以基点为心缩放', async () => {
  const { bridge, viewport } = bridgeOver()
  await ok(bridge, 'cad.scale', { ids: [1], factor: 2, cx: 0, cy: 0 })
  assert.ok(near(viewport.editor.entities[0].points, [0, 0, 12, 0]))
})

test('mirror 生成镜像副本并保留原对象', async () => {
  const { bridge, viewport } = bridgeOver()
  const value = (await ok(bridge, 'cad.mirror', {
    ids: [1],
    x1: 0,
    y1: 0,
    x2: 0,
    y2: 1,
  })).value
  assert.equal(value.created, 1)
  assert.equal(viewport.editor.entities.length, 5)
  assert.ok(near(viewport.editor.entities[4].points, [0, 0, -6, 0]))
})

test('delete 删除点名图元', async () => {
  const { bridge, viewport } = bridgeOver()
  const value = (await ok(bridge, 'cad.delete', { ids: [3, 4] })).value
  assert.equal(value.removed, 2)
  assert.equal(value.changed, true)
  assert.deepEqual(ids(viewport.editor), [1, 2])
})

test('array_rect 副本数是 rows×cols−1', async () => {
  const { bridge, viewport } = bridgeOver()
  const value = (await ok(bridge, 'cad.array_rect', {
    ids: [1],
    rows: 2,
    cols: 3,
    stepX: 1,
    stepY: 1,
  })).value
  assert.equal(value.created, 5)
  assert.equal(viewport.editor.entities.length, 9)
})

test('array_polar 的 count 含原对象', async () => {
  const { bridge, viewport } = bridgeOver()
  const value = (await ok(bridge, 'cad.array_polar', {
    ids: [1],
    cx: 0,
    cy: 0,
    count: 4,
    angle: 360,
  })).value
  assert.equal(value.created, 3)
  assert.equal(viewport.editor.entities.length, 7)
})

test('create_line 画线并返回新 id', async () => {
  const { bridge, viewport } = bridgeOver()
  const value = (await ok(bridge, 'cad.create_line', {
    x1: 0,
    y1: 0,
    x2: 1,
    y2: 1,
  })).value
  assert.equal(value.created, 1)
  assert.equal(value.newIds.length, 1)
  assert.equal(viewport.editor.entities.length, 5)
})

/* ────────────────────────────── 历史与视图 ────────────────────────────── */

test('一次调用 = 一个撤销步：undo 回退一次，redo 再前进', async () => {
  const { bridge, viewport } = bridgeOver()
  await ok(bridge, 'cad.move', { ids: [1], dx: 1, dy: 0 })
  const moved = [...viewport.editor.entities[0].points]

  const undone = (await ok(bridge, 'cad.undo')).value
  assert.equal(undone.undone, true)
  assert.ok(near(viewport.editor.entities[0].points, [0, 0, 6, 0]))

  const redone = (await ok(bridge, 'cad.redo')).value
  assert.equal(redone.redone, true)
  assert.ok(near(viewport.editor.entities[0].points, moved))
})

test('没有可撤销的操作时如实报告', async () => {
  const { bridge } = bridgeOver()
  const value = (await ok(bridge, 'cad.undo')).value
  assert.equal(value.undone, false)
})

test('fit_view 触发重绘', async () => {
  const { bridge, viewport } = bridgeOver()
  const before = viewport.draws()
  await ok(bridge, 'cad.fit_view')
  assert.equal(viewport.draws(), before + 1)
})

/* ────────────────────────────── 校验与呈现 ────────────────────────────── */

test('参数不合法时返回问题清单，且不执行', async () => {
  const { bridge, viewport } = bridgeOver()
  const before = viewport.editor.version
  const outcome = await fail(bridge, 'cad.move', { ids: [1], dx: 'left', dy: 0 })
  assert.deepEqual(outcome.issues, ['dx: 应为数值，实际是 string'])
  assert.equal(viewport.editor.version, before)
})

test('改动类工具的结果都带一条给模型看的人话', async () => {
  const { bridge } = bridgeOver()
  const outcome = await ok(bridge, 'cad.delete', { ids: [1, 2] })
  assert.equal(outcome.content.length, 1)
  assert.equal(outcome.content[0].type, 'text')
  assert.match(outcome.content[0].text, /删除 2 个/)
})

test('换视口时新桥不继承旧桥的工具（dispose 后登记会撞错）', () => {
  const first = fakeViewport()
  const bridge = createToolBridge(first)
  bridge.dispose()
  assert.equal(bridge.list().length, 0)
  const second = createToolBridge(fakeViewport())
  assert.equal(second.list().length, 71)
})

/* ──────────────────────── 图纸单位（阶段 2） ──────────────────────── */

test('set_units：设 4（毫米）→ get_state 读到 4，且所有图元坐标逐位不变', async () => {
  const { bridge, viewport } = bridgeOver()
  const before = viewport.editor.entities.map((entity) => ({
    id: entity.id,
    points: [...entity.points],
  }))
  assert.equal((await ok(bridge, 'cad.get_state')).value.units, 0, '缺省单位按 0（无单位）报告')

  const changed = await ok(bridge, 'cad.set_units', { units: 4 })
  assert.equal(changed.value.units, 4)
  assert.match(changed.content[0].text, /毫米/)
  assert.equal(viewport.editor.insunits, 4)

  const state = (await ok(bridge, 'cad.get_state')).value
  assert.equal(state.units, 4)

  // INSUNITS 是解释语义，不是变换：坐标逐位不变（不是 near，是 ===）。
  const after = viewport.editor.entities.map((entity) => ({
    id: entity.id,
    points: [...entity.points],
  }))
  assert.deepEqual(after, before)
})

test('set_units：非法单位各自错误码，且零改动', async () => {
  const { bridge, viewport } = bridgeOver()
  const cases = [
    [99, /不在允许集/],
    [-1, /不在允许集/],
    [3.5, /必须是整数/],
  ]
  for (const [units, message] of cases) {
    const outcome = await fail(bridge, 'cad.set_units', { units })
    assert.match(outcome.error, /^cad-invalid-units：/)
    assert.match(outcome.error, message)
    assert.equal(viewport.editor.insunits, undefined, `units=${units} 不应写入`)
  }
  // 参数形状错误走通用参数校验（没有执行到 setUnits）。
  const wrongType = await fail(bridge, 'cad.set_units', { units: 'mm' })
  assert.match(wrongType.error, /参数不合法/)
})

test('set_units：一次调用 = 一个撤销步，undo 回到设置前的单位', async () => {
  const { bridge, viewport } = bridgeOver()
  await ok(bridge, 'cad.set_units', { units: 4 })
  assert.equal(viewport.editor.insunits, 4)

  // 相同值不写历史：没有产生第二条 undo。
  const same = await ok(bridge, 'cad.set_units', { units: 4 })
  assert.match(same.content[0].text, /未改动/)

  await ok(bridge, 'cad.undo')
  assert.equal(viewport.editor.insunits, undefined)
})
