/**
 * 块功能的 AI 工具（cad.blocks / cad.block_manage）与真实视口 api 的接线。
 *
 * AGENTS §0.1：能有界面的文档操作，也必须能被模型调用。这里验证工具表的
 * 参数整形、可读失败与"一次调用一个撤销步"。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createToolBridge } from '../tool-bridge.js'
import { installDom, insertsOf, mountViewport } from './helpers.js'

async function openToolBridge() {
  installDom()
  const mounted = await mountViewport()
  return { ...mounted, bridge: createToolBridge(mounted.api) }
}

async function callOk(bridge, name, args = {}) {
  const outcome = await bridge.call(name, args)
  assert.equal(
    outcome.ok,
    true,
    outcome.ok === false ? `${outcome.error} ${JSON.stringify(outcome.issues ?? [])}` : '',
  )
  return outcome
}

test('cad.blocks：返回引用计数/匿名标记，支持过滤', async () => {
  const { bridge, dispose } = await openToolBridge()
  try {
    const plain = await callOk(bridge, 'cad.blocks')
    assert.equal(plain.value.blocks.length, 3, '默认隐藏匿名块')
    const column = plain.value.blocks.find((block) => block.name === 'COLUMN')
    assert.equal(column.insertCount, 3)
    assert.equal(column.referenced, true)
    assert.match(plain.content[0].text, /COLUMN.*4 图元.*3 次插入.*已引用/)

    const anonymous = await callOk(bridge, 'cad.blocks', { includeAnonymous: true })
    assert.equal(anonymous.value.blocks.length, 4)
    const filtered = await callOk(bridge, 'cad.blocks', { query: 'col' })
    assert.deepEqual(filtered.value.blocks.map((block) => block.name), ['COLUMN'])
  } finally {
    dispose()
  }
})

test('cad.block_manage：rename/delete/purge/select 都是可撤销的真实动作', async () => {
  const { bridge, api, dispose } = await openToolBridge()
  try {
    const renamed = await callOk(bridge, 'cad.block_manage', {
      action: 'rename',
      name: 'BEAM',
      nextName: 'BEAM_X',
    })
    assert.match(renamed.content[0].text, /重命名/)
    assert.equal(insertsOf(api, 'BEAM_X').length, 1)
    await callOk(bridge, 'cad.undo')
    assert.equal(insertsOf(api, 'BEAM').length, 1, 'rename 一次撤销可回退')

    const rejected = await bridge.call('cad.block_manage', { action: 'delete', name: 'COLUMN' })
    assert.equal(rejected.ok, false)
    assert.match(rejected.error, /仍被引用/)

    const selected = await callOk(bridge, 'cad.block_manage', {
      action: 'select_inserts',
      name: 'COLUMN',
    })
    assert.match(selected.content[0].text, /3 个插入/)
    assert.equal(api.editor.selection.size, 3)

    const purged = await callOk(bridge, 'cad.block_manage', { action: 'purge_anonymous' })
    assert.match(purged.content[0].text, /匿名块/)
    assert.ok(!api.blockRows().some((row) => row.name === '*U1'))
    await callOk(bridge, 'cad.undo')
    assert.ok(api.blockRows().some((row) => row.name === '*U1'), 'purge 一次撤销可回退')
  } finally {
    dispose()
  }
})

test('cad.block_manage：edit/save_edit 联动插入，嵌套进入被拒绝', async () => {
  const { bridge, api, dispose } = await openToolBridge()
  try {
    const entered = await callOk(bridge, 'cad.block_manage', {
      action: 'edit',
      name: 'COLUMN',
    })
    assert.match(entered.content[0].text, /正在编辑块「COLUMN」/)
    assert.equal(api.commandState().editingBlock, 'COLUMN')
    const nested = await bridge.call('cad.block_manage', { action: 'edit', name: 'BEAM' })
    assert.equal(nested.ok, false)
    assert.match(nested.error, /只支持编辑一层/)

    api.editor.addLine(0, 0, 0, 150, '梁')
    const saved = await callOk(bridge, 'cad.block_manage', { action: 'save_edit' })
    assert.match(saved.content[0].text, /已保存/)
    assert.equal(api.blockRows().find((row) => row.name === 'COLUMN').entityCount, 5)
    assert.ok(
      insertsOf(api, 'COLUMN').every((insert) =>
        (insert.preview ?? []).some((piece) => piece.kind === 'line' && piece.points?.[3] === 150),
      ),
      '保存后全部插入联动刷新',
    )
    await callOk(bridge, 'cad.undo')
    assert.equal(api.blockRows().find((row) => row.name === 'COLUMN').entityCount, 4)
  } finally {
    dispose()
  }
})

test('cad.block_manage：set_attribute 写回属性值（省略 insertId 用当前选中插入）', async () => {
  const { bridge, api, dispose } = await openToolBridge()
  try {
    const insert = insertsOf(api, 'COLUMN')[0]
    api.editor.select(insert.id)
    const changed = await callOk(bridge, 'cad.block_manage', {
      action: 'set_attribute',
      tag: 'NO',
      value: 'C9',
    })
    assert.match(changed.content[0].text, /块属性/)
    assert.equal(
      api.selectionInfo().entities[0].attributes.find((attribute) => attribute.tag === 'NO').value,
      'C9',
    )
    await callOk(bridge, 'cad.undo')
    assert.equal(
      api.selectionInfo().entities[0].attributes.find((attribute) => attribute.tag === 'NO').value,
      'C1',
    )
    const bad = await bridge.call('cad.block_manage', {
      action: 'set_attribute',
      tag: 'NOPE',
      value: 'X',
    })
    assert.equal(bad.ok, false)
    assert.match(bad.error, /没有属性/)
  } finally {
    dispose()
  }
})

/* ───────────── 块就地编辑：enter / save / cancel 专用工具（阶段 5 收尾） ───────────── */

const snapshotEntities = (api) => JSON.parse(JSON.stringify(api.editor.entities))
const snapshotBlocks = (api) => JSON.parse(JSON.stringify(api.blockRows()))

test('cad.enter_block_edit → cad.create_entities → cad.save_block_edit：定义+全部插入联动，一次撤销', async () => {
  const { bridge, api, dispose } = await openToolBridge()
  try {
    const documentCount = api.editor.entities.length
    const documentSnapshot = snapshotEntities(api)
    const entered = await callOk(bridge, 'cad.enter_block_edit', { block: 'COLUMN' })
    assert.equal(entered.value.editingBlock, 'COLUMN')
    assert.match(entered.content[0].text, /正在编辑块「COLUMN」/)
    assert.equal(api.commandState().editingBlock, 'COLUMN')
    assert.equal(api.editor.entities.length, 4, '进入后编辑的是块定义里的 4 根线')

    // 块编辑上下文里，既有创建工具作用于**块定义**而不是图纸。
    const created = await callOk(bridge, 'cad.create_entities', {
      kind: 'line',
      points: [0, 0, 0, 150],
    })
    assert.equal(created.value.created, 1)
    assert.equal(api.editor.entities.length, 5)

    const saved = await callOk(bridge, 'cad.save_block_edit')
    assert.equal(saved.value.entityCount, 5)
    assert.match(saved.content[0].text, /已保存/)
    assert.equal(api.blockRows().find((row) => row.name === 'COLUMN').entityCount, 5)
    // 图纸其它对象数量不变（回到进入前的顶层图元数）。
    assert.equal(api.editor.entities.length, documentCount)
    assert.deepEqual(
      snapshotEntities(api).map((entity) => entity.id),
      documentSnapshot.map((entity) => entity.id),
      '保存只改块定义，不增删图纸里的图元',
    )
    // 全部插入联动：COLUMN 的 3 个插入都包含新线。
    const inserts = insertsOf(api, 'COLUMN')
    assert.equal(inserts.length, 3)
    for (const insert of inserts) {
      assert.ok(
        (insert.preview ?? []).some((piece) => piece.kind === 'line' && piece.points?.[3] === 150),
        `插入 ${insert.id} 的显示几何应包含块定义里的新线`,
      )
    }

    // 一次撤销把块定义与全部插入一起退回保存前。
    await callOk(bridge, 'cad.undo')
    assert.equal(api.blockRows().find((row) => row.name === 'COLUMN').entityCount, 4)
    for (const insert of insertsOf(api, 'COLUMN')) {
      assert.equal(
        (insert.preview ?? []).some((piece) => piece.kind === 'line' && piece.points?.[3] === 150),
        false,
        '撤销后插入不应再显示块定义里的新线',
      )
    }
    assert.equal(api.editor.entities.length, documentCount)
  } finally {
    dispose()
  }
})

test('cad.enter_block_edit：省略 block 用当前选中的块插入；嵌套进入被拒绝', async () => {
  const { bridge, api, dispose } = await openToolBridge()
  try {
    const insert = insertsOf(api, 'COLUMN')[0]
    api.editor.select(insert.id)
    const entered = await callOk(bridge, 'cad.enter_block_edit')
    assert.equal(entered.value.editingBlock, 'COLUMN')
    const nested = await bridge.call('cad.enter_block_edit', { block: 'BEAM' })
    assert.equal(nested.ok, false)
    assert.match(nested.error, /只支持编辑一层/)
    // 没有选中任何插入时也给可操作错误，而不是进入空定义。
    await callOk(bridge, 'cad.cancel_block_edit')
    api.editor.clearSelection?.()
    const none = await bridge.call('cad.enter_block_edit')
    assert.equal(none.ok, false)
    assert.match(none.error, /请先选中一个块插入|只支持编辑一层/)
  } finally {
    dispose()
  }
})

test('cad.cancel_block_edit：丢弃全部改动，文档与进入前逐位相同（不产生 undo）', async () => {
  const { bridge, api, dispose } = await openToolBridge()
  try {
    const beforeEntities = snapshotEntities(api)
    const beforeBlocks = snapshotBlocks(api)
    const beforeHistory = {
      canUndo: api.commandState().canUndo,
      canRedo: api.commandState().canRedo,
    }
    await callOk(bridge, 'cad.enter_block_edit', { block: 'COLUMN' })
    await callOk(bridge, 'cad.create_entities', { kind: 'line', points: [0, 0, 0, 150] })
    const cancelled = await callOk(bridge, 'cad.cancel_block_edit')
    assert.match(cancelled.content[0].text, /已取消/)
    const historyAfter = {
      canUndo: api.commandState().canUndo,
      canRedo: api.commandState().canRedo,
    }
    assert.deepEqual(snapshotEntities(api), beforeEntities, '文档图元逐位相同')
    assert.deepEqual(snapshotBlocks(api), beforeBlocks, '块定义逐位相同')
    // 取消不产生撤销步：可撤销/可重做状态与进入前一致（历史没有被推进）。
    assert.equal(beforeHistory.canUndo, historyAfter.canUndo)
    assert.equal(beforeHistory.canRedo, historyAfter.canRedo)
  } finally {
    dispose()
  }
})

test('cad.save_block_edit / cad.cancel_block_edit：不在块编辑模式时给可操作错误', async () => {
  const { bridge, dispose } = await openToolBridge()
  try {
    for (const name of ['cad.save_block_edit', 'cad.cancel_block_edit']) {
      const outcome = await bridge.call(name, {})
      assert.equal(outcome.ok, false, `${name} 应失败`)
      assert.match(outcome.error, /当前没有正在编辑的块/)
    }
  } finally {
    dispose()
  }
})
