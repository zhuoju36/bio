/**
 * 阶段 3：二维图纸的**对象级隐藏 / 隔离 / 全显**（视图状态）。
 *
 * 本文件钉住四条边界，任何一条被“顺手统一”都会造成语义回归：
 *
 *  1. 隐藏是**视图状态**：不进撤销栈（`history.depth` 不变）、不写 DXF；
 *  2. 与图层隐藏并列：`cad.show_all` 只清对象级，图层级隐藏保留；
 *  3. 隐藏后不可拾取/框选/捕捉，且被隐藏对象会从选中集移除；
 *  4. 读侧能看见对象级隐藏（`query_entities.hidden` / `get_state.hiddenObjectCount`）。
 *
 * 三维的 `style.visible` 是持久化文档数据（同名工具在那边的 `impact` 是
 * `reversible`），能力矩阵见 docs/ai-tools/cad-2d.md 与 cad-geometry.md。
 */
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { createDraftNodeBackend, createDraftService } from '@building-in-one/bio-draft'

import { DraftEditor } from '../client/editor.js'
import { createToolBridge } from '../client/tool-bridge.js'

import { DRAWING } from './helpers.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const CANDIDATES = [
  ...(typeof process.env.DRAFT_MODULE === 'string' && process.env.DRAFT_MODULE !== ''
    ? [resolve(process.env.DRAFT_MODULE)]
    : []),
  resolve(HERE, '../../../../draft-rs/pkg/draft_io.js'),
  resolve(HERE, '../../../draft-rs/pkg/draft_io.js'),
  resolve(process.cwd(), '../draft-rs/pkg/draft_io.js'),
]
const MODULE_PATH = CANDIDATES.find((candidate) => existsSync(candidate))
const SKIP = MODULE_PATH === undefined
  ? '未找到 draft-io 的 WASM 产物（先在 draft-rs 执行 cargo build 与 wasm-bindgen）'
  : false

function fakeViewport() {
  const editor = new DraftEditor()
  editor.load(DRAWING)
  let draws = 0
  return {
    editor,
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

function bridgeOver() {
  const viewport = fakeViewport()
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

/* ───────────────────────── 编辑器：可见性与拾取 ───────────────────────── */

test('对象级隐藏：visibleEntities 排除、hitTest 返回 null、选中项被清掉', () => {
  const editor = new DraftEditor()
  editor.load(DRAWING)
  const line = editor.entities[0]
  editor.setSelection([line.id, editor.entities[2].id])

  assert.equal(editor.hideEntities([line.id]), 1)
  assert.equal(editor.hiddenObjectCount(), 1)
  assert.ok(!editor.visibleEntities().some((entity) => entity.id === line.id))
  assert.equal(editor.hitTest(3, 0, 0.3), null, '隐藏后该位置不可拾取')
  assert.ok(
    !editor.selection.has(line.id),
    '隐藏必须把该对象移出选中集（与图层隐藏同口径，避免看不见却能动）',
  )
  assert.deepEqual([...editor.selection], [editor.entities[2].id], '未隐藏的选中项保留')
})

test('隔离：只显示给定对象；再次隔离同一批不重复写版本，show_all 清空', () => {
  const editor = new DraftEditor()
  editor.load(DRAWING)
  const [first, , third] = editor.entities

  const hidden = editor.isolateEntities([first.id, third.id])
  assert.equal(hidden, 2)
  assert.deepEqual(
    editor.visibleEntities().map((entity) => entity.id),
    [first.id, third.id],
  )

  const version = editor.version
  assert.equal(editor.isolateEntities([first.id, third.id]), 2, '幂等：已经隔离时返回隐藏数')
  assert.equal(editor.version, version, '没有状态变化就不触发重绘')

  assert.equal(editor.showAllHiddenEntities(), 2)
  assert.equal(editor.hiddenObjectCount(), 0)
  assert.equal(editor.visibleEntities().length, editor.entities.length)
})

test('两条真相互不干扰：show_all 只清对象级，图层级隐藏保留', () => {
  const editor = new DraftEditor()
  editor.load(DRAWING)
  const line = editor.entities[0]

  editor.hiddenLayers.add('轴网')
  editor.hideEntities([line.id])
  assert.equal(editor.hiddenObjectCount(), 1)

  assert.equal(editor.showAllHiddenEntities(), 1)
  assert.equal(editor.hiddenObjectCount(), 0)
  assert.ok(editor.hiddenLayers.has('轴网'), '图层级隐藏不能被 show_all 顺带清掉')
  assert.deepEqual(
    editor.visibleEntities().map((entity) => entity.layer),
    ['梁', '梁'],
    '轴网仍在图层级隐藏状态',
  )
})

test('不进撤销栈：隐藏前后 history 深度不变，undo 也不会撤销隐藏', () => {
  const editor = new DraftEditor()
  editor.load(DRAWING)
  const line = editor.entities[0]
  const other = editor.entities[1]

  // 先制造一条真实的文档改动，方便观察 undo 作用在哪一步。
  editor.setSelection([other.id])
  editor.moveSelected(1, 0)
  const depthAfterEdit = editor.stack.size
  assert.equal(depthAfterEdit, 1)

  editor.hideEntities([line.id])
  assert.equal(editor.stack.size, depthAfterEdit, '隐藏不应产生撤销步')
  assert.deepEqual([...editor.hiddenEntities], [line.id])

  assert.equal(editor.undo(), true)
  assert.equal(editor.stack.size, depthAfterEdit - 1, 'undo 撤销的是上一条文档改动')
  assert.ok(editor.hiddenEntities.has(line.id), 'undo 后对象仍是隐藏的')
  assert.ok(!editor.visibleEntities().some((entity) => entity.id === line.id))
})

/* ───────────────────────── 工具桥：三个 read 工具 ───────────────────────── */

test('三个可见性工具：impact=read（视图状态不能声明 reversible）', () => {
  const { bridge } = bridgeOver()
  const byName = new Map(bridge.list().map((tool) => [tool.name, tool]))
  for (const name of ['cad.hide_objects', 'cad.isolate_objects', 'cad.show_all']) {
    const tool = byName.get(name)
    assert.ok(tool, `缺工具 ${name}`)
    assert.equal(tool.impact, 'read', `${name} 改的是视图状态，不进撤销栈，不能声明 reversible`)
    assert.equal(tool.execution, 'client')
  }
})

test('hide_objects：ids 与“当前选中”两种入口；get_state/query_entities 能看到 hidden', async () => {
  const { bridge, viewport } = bridgeOver()
  const editor = viewport.editor
  const [first, second] = editor.entities

  await ok(bridge, 'cad.hide_objects', { ids: [first.id] })
  assert.equal(editor.hiddenObjectCount(), 1)

  let state = (await ok(bridge, 'cad.get_state')).value
  assert.equal(state.hiddenObjectCount, 1)

  let query = (await ok(bridge, 'cad.query_entities')).value
  assert.equal(query.total, 4, '对象级隐藏仍可被读侧看到（hidden=true），不是被抹掉')
  assert.deepEqual(
    query.entities.map((entity) => [entity.id, entity.hidden]),
    [
      [first.id, true],
      [second.id, false],
      [editor.entities[2].id, false],
      [editor.entities[3].id, false],
    ],
  )

  // 省略 ids = 用当前选中；隐藏后选中集清空。
  editor.setSelection([second.id])
  const hidden = await ok(bridge, 'cad.hide_objects')
  assert.equal(hidden.value.hiddenObjectCount, 2)
  assert.equal(hidden.value.selected, 0)

  state = (await ok(bridge, 'cad.get_state')).value
  assert.equal(state.hiddenObjectCount, 2)

  query = (await ok(bridge, 'cad.query_entities')).value
  assert.deepEqual(
    query.entities.filter((entity) => entity.hidden).map((entity) => entity.id),
    [first.id, second.id],
  )
})

test('isolate_objects：只显示给定对象（ids 或当前选中）', async () => {
  const { bridge, viewport } = bridgeOver()
  const editor = viewport.editor
  const target = editor.entities[2]

  const isolated = await ok(bridge, 'cad.isolate_objects', { ids: [target.id] })
  assert.equal(isolated.value.isolated, 1)
  assert.equal(isolated.value.hiddenObjectCount, editor.entities.length - 1)
  assert.deepEqual(
    editor.visibleEntities().map((entity) => entity.id),
    [target.id],
  )

  // 当前选中入口：先解除隔离，再只选一个对象后隔离。
  await ok(bridge, 'cad.show_all')
  editor.setSelection([editor.entities[0].id])
  const viaSelection = await ok(bridge, 'cad.isolate_objects')
  assert.equal(viaSelection.value.isolated, 1)
  assert.deepEqual(
    editor.visibleEntities().map((entity) => entity.id),
    [editor.entities[0].id],
  )
})

test('show_all：对象级恢复、图层级隐藏保留；没有隐藏时是安全的空操作', async () => {
  const { bridge, viewport } = bridgeOver()
  const editor = viewport.editor
  editor.hiddenLayers.add('梁')
  await ok(bridge, 'cad.hide_objects', { ids: [editor.entities[0].id] })

  const cleared = await ok(bridge, 'cad.show_all')
  assert.equal(cleared.value.restored, 1)
  assert.equal(editor.hiddenObjectCount(), 0)
  assert.ok(editor.hiddenLayers.has('梁'), '图层级隐藏属于另一条真相，show_all 不能动')

  const again = await ok(bridge, 'cad.show_all')
  assert.equal(again.value.restored, 0)
  assert.match(again.content[0].text, /图层级隐藏保持不变/)
})

test('隐藏/隔离不产生撤销步：工具调用前后 history 深度不变', async () => {
  const { bridge, viewport } = bridgeOver()
  const editor = viewport.editor
  editor.setSelection([editor.entities[1].id])
  editor.moveSelected(1, 0)
  const depth = editor.stack.size
  assert.equal(depth, 1)

  await ok(bridge, 'cad.hide_objects', { ids: [editor.entities[0].id] })
  await ok(bridge, 'cad.isolate_objects', { ids: [editor.entities[1].id] })
  await ok(bridge, 'cad.show_all')

  assert.equal(editor.stack.size, depth, '三个视图状态工具都不应进撤销栈')
})

/* ───────────────────────── 视图状态不写盘 ───────────────────────── */

test('视图状态不写盘：保存 DXF 再打开没有隐藏残留，图元数与几何不变', { skip: SKIP }, async () => {
  const editor = new DraftEditor()
  editor.load(DRAWING)
  const all = editor.entities.map((entity) => entity.id)
  assert.equal(editor.hideEntities([all[0], all[1]]), 2)
  assert.equal(editor.visibleEntities().length, 2)

  const before = editor.entities.map(({ id: _id, ...rest }) => ({
    ...rest,
    points: [...rest.points],
  }))

  const service = createDraftService(createDraftNodeBackend({ modulePath: MODULE_PATH }))
  const bytes = await service.save({ layers: editor.layers, entities: before })
  const reloaded = await service.open(bytes)
  const entities = reloaded.entities()

  assert.equal(entities.length, before.length, '隐藏不能减少写出的图元数')
  assert.deepEqual(
    entities.map((entity) => [...entity.points]),
    before.map((entity) => entity.points),
    '隐藏不能改动任何几何',
  )

  // 用重新读入的图元重建编辑器：DXF 没有对象级显隐通道，隐藏状态不可能残留。
  const reopened = new DraftEditor()
  reopened.load({ layers: reloaded.layers, entities })
  assert.equal(reopened.hiddenEntities.size, 0)
  assert.equal(reopened.hiddenObjectCount(), 0)
  assert.equal(reopened.visibleEntities().length, entities.length)
})
