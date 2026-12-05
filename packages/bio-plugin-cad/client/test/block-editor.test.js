/**
 * 块管理器 / 块编辑器的视口集成测试。
 *
 * 走真实视口 API + 最小 DOM 桩（不启浏览器），守的是：
 *  - 管理器的引用计数决定"能不能删/能不能清"；
 *  - 所有定义修改都进撤销栈，插入显示随之联动；
 *  - 块编辑隔离一层、保存一次撤销、取消零改动、嵌套显式拒绝。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { installDom, insertsOf, mountViewport } from './helpers.js'

function openFixture() {
  const dom = installDom()
  return mountViewport().then((mounted) => ({ ...dom, ...mounted }))
}

test('块管理器：清单显示图元数/插入次数/匿名过滤/引用判定', async () => {
  const { api, dispose } = await openFixture()
  try {
    const rows = api.blockRows()
    const column = rows.find((row) => row.name === 'COLUMN')
    assert.equal(column.entityCount, 4)
    assert.equal(column.insertCount, 3)
    assert.equal(column.referenced, true)
    assert.equal(column.anonymous, false)

    const beam = rows.find((row) => row.name === 'BEAM')
    assert.equal(beam.nestedCount, 0)
    assert.equal(rows.find((row) => row.name === '*U1').anonymous, true)

    // 管理器默认隐藏匿名块；插入命令的 blocks() 也保持既有口径（不含匿名）。
    assert.ok(!api.blocks().some((block) => block.name.startsWith('*')))
    assert.ok(api.blocks().some((block) => block.name === 'COLUMN'))
  } finally {
    dispose()
  }
})

test('块管理器：插入落在视图中心、可撤销；定位选中全部插入', async () => {
  const { api, dispose } = await openFixture()
  try {
    const before = insertsOf(api, 'COLUMN').length
    const inserted = api.insertBlockAtViewCenter('COLUMN')
    assert.equal(inserted.ok, true)
    assert.equal(insertsOf(api, 'COLUMN').length, before + 1)
    api.undo()
    assert.equal(insertsOf(api, 'COLUMN').length, before, '插入是一条可撤销命令')

    const located = api.selectBlockInserts('COLUMN')
    assert.equal(located.ok, true)
    assert.equal(api.editor.selection.size, before)
    assert.match(located.message, new RegExp(`${before} 个插入`))
  } finally {
    dispose()
  }
})

test('块管理器：重命名同步全部引用；被引用的块拒绝删除', async () => {
  const { api, dispose } = await openFixture()
  try {
    const renamed = api.renameBlock('BEAM', 'BEAM_X')
    assert.equal(renamed.ok, true)
    assert.ok(api.blockRows().some((row) => row.name === 'BEAM_X'))
    assert.ok(
      api.editor.entities
        .filter((entity) => entity.kind === 'insert' && entity.blockName === 'BEAM_X')
        .length === 1,
    )
    api.undo()
    assert.ok(api.blockRows().some((row) => row.name === 'BEAM'))
    assert.equal(insertsOf(api, 'BEAM').length, 1, '撤销后插入引用改回原块名')

    const rejected = api.deleteBlock('COLUMN')
    assert.equal(rejected.ok, false)
    assert.match(rejected.message, /仍被引用/)
    assert.match(rejected.message, /3 个插入实例/)
    assert.ok(api.blockRows().some((row) => row.name === 'COLUMN'), '拒绝删除时定义仍在')
  } finally {
    dispose()
  }
})

test('块管理器：未引用块可删除；清理匿名块；都能撤销', async () => {
  const { api, dispose } = await openFixture()
  try {
    assert.ok(api.blockRows().some((row) => row.name === 'UNUSED'))
    assert.equal(api.deleteBlock('UNUSED').ok, true)
    assert.ok(!api.blockRows().some((row) => row.name === 'UNUSED'))
    api.undo()
    assert.ok(api.blockRows().some((row) => row.name === 'UNUSED'), '删除块可撤销')

    assert.ok(api.blockRows().some((row) => row.name === '*U1'))
    const purged = api.purgeAnonymousBlocks()
    assert.equal(purged.ok, true)
    assert.ok(!api.blockRows().some((row) => row.name === '*U1'))
    api.undo()
    assert.ok(api.blockRows().some((row) => row.name === '*U1'), '清理匿名块可撤销')
  } finally {
    dispose()
  }
})

test('块管理器：用当前选择重建定义，替换成一个插入；可撤销', async () => {
  const { api, dispose } = await openFixture()
  try {
    const line = api.editor.entities.find((entity) => entity.kind === 'line')
    api.editor.select(line.id)
    const result = api.redefineBlock('UNUSED')
    assert.equal(result.ok, true)
    const block = api.blockRows().find((row) => row.name === 'UNUSED')
    assert.equal(block.entityCount, 1, '新定义来自当前选择')
    assert.ok(
      api.editor.entities.some(
        (entity) => entity.kind === 'insert' && entity.blockName === 'UNUSED',
      ),
      '选择集被替换成一个新插入',
    )
    assert.equal(api.editor.entities.some((entity) => entity.id === line.id), false)
    api.undo()
    assert.ok(api.editor.entities.some((entity) => entity.id === line.id), '撤销恢复选中图元')
    assert.equal(api.blockRows().find((row) => row.name === 'UNUSED').entityCount, 1)
  } finally {
    dispose()
  }
})

test('块编辑：隔离显示、保存后全部插入联动、一次撤销回退', async () => {
  const { api, dispose } = await openFixture()
  try {
    const documentCount = api.editor.entities.length
    const entered = api.enterBlockEdit('COLUMN')
    assert.equal(entered.ok, true)
    assert.equal(api.commandState().editingBlock, 'COLUMN')
    assert.equal(api.commandState().blockEditActive, true)
    assert.equal(api.editor.entities.length, 4, '编辑期间只显示块定义')
    assert.ok(
      api.editor.entities.every((entity) => entity.kind !== 'insert'),
      '其它图元与顶层插入都被隔离',
    )
    const again = api.enterBlockEdit('BEAM')
    assert.equal(again.ok, false)
    assert.match(again.message, /只支持编辑一层/)

    // 在块定义里加一条线 → 保存
    api.editor.addLine(0, 0, 0, 150, '梁')
    const saved = api.saveBlockEdit()
    assert.equal(saved.ok, true)
    assert.equal(api.commandState().editingBlock, null)
    assert.equal(api.editor.entities.length, documentCount, '退出后文档图元原样恢复')
    assert.equal(api.blockRows().find((row) => row.name === 'COLUMN').entityCount, 5)

    // 三个 COLUMN 插入都按各自插入变换刷新显示/包围盒/拾取。
    for (const [index, insert] of insertsOf(api, 'COLUMN').entries()) {
      const expectedX = index * 200
      const added = (insert.preview ?? []).find(
        (piece) =>
          piece.kind === 'line' && piece.points?.[2] === expectedX && piece.points?.[3] === 150,
      )
      assert.ok(added, `第 ${index + 1} 个插入应看到块定义里新增的线`)
    }
    assert.equal(api.blockRows().find((row) => row.name === 'COLUMN').insertCount, 3)
    // 拾取也用同一份展开几何：新增线中点的点击应选中该插入。
    const firstInsert = insertsOf(api, 'COLUMN')[0]
    assert.equal(api.editor.hitTest(0, 140, 1), firstInsert.id, '保存后拾取看得到新增几何')

    // 一次 undo 回退整次块编辑。
    api.undo()
    assert.equal(api.blockRows().find((row) => row.name === 'COLUMN').entityCount, 4)
    for (const insert of insertsOf(api, 'COLUMN')) {
      assert.ok(
        !(insert.preview ?? []).some((piece) => piece.kind === 'line' && piece.points?.[3] === 150),
        '撤销后所有插入不再显示新增的线',
      )
    }
    assert.equal(api.editor.hitTest(0, 140, 1), null, '撤销后拾取不到已回退的几何')
    api.redo()
    assert.equal(api.blockRows().find((row) => row.name === 'COLUMN').entityCount, 5)
  } finally {
    dispose()
  }
})

test('块编辑：取消零改动；嵌套块整体显示且不能再进入深层编辑', async () => {
  const { api, dispose } = await openFixture()
  try {
    const entered = api.enterBlockEdit('BEAM')
    assert.equal(entered.ok, true)
    // BEAM 定义里嵌套了一个 COLUMN 插入：按现有递归展开显示，作为整体可选中。
    const nested = api.editor.entities.find((entity) => entity.kind === 'insert')
    assert.equal(nested.blockName, 'COLUMN')
    assert.ok(nested.preview.length > 0, '嵌套块定义按现有语义递归展开')
    const deeper = api.enterBlockEdit('COLUMN')
    assert.equal(deeper.ok, false)
    assert.match(deeper.message, /只支持编辑一层/)

    api.editor.addLine(0, 0, 10, 0, '梁')
    const cancelled = api.cancelBlockEdit()
    assert.equal(cancelled.ok, true)
    assert.equal(api.commandState().editingBlock, null)
    assert.equal(api.blockRows().find((row) => row.name === 'BEAM').entityCount, 2)
    assert.equal(api.editor.entities.length, 5, '取消后文档图元数不变')
    assert.equal(api.commandState().canUndo, false, '取消不留下临时撤销记录')
  } finally {
    dispose()
  }
})

test('块编辑：保存前也可以撤销编辑中的每一步', async () => {
  const { api, dispose } = await openFixture()
  try {
    api.enterBlockEdit('COLUMN')
    api.editor.addLine(0, 0, 0, 150, '梁')
    assert.equal(api.editor.entities.length, 5)
    assert.equal(api.commandState().canUndo, true)
    api.undo()
    assert.equal(api.editor.entities.length, 4)
    api.saveBlockEdit()
    assert.equal(api.blockRows().find((row) => row.name === 'COLUMN').entityCount, 4)
  } finally {
    dispose()
  }
})
