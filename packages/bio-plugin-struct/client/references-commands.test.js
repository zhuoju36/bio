/**
 * Ribbon「参照」组描述符测试（node --test，不碰 DOM / three）。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  REFERENCE_RIBBON_ORDER,
  createReferenceRibbonCommands,
} from './references-commands.js'

function createStore() {
  let emitted = 0
  return {
    workspaceId: 'test:proj',
    showReferences: true,
    emitted: () => emitted,
    emit() {
      emitted += 1
    },
    setShowReferences(value) {
      const next = value !== false
      if ((this.showReferences !== false) === next) return false
      this.showReferences = next
      this.emit()
      return true
    },
  }
}

test('「参照」组：id / tab / group / order / 标题', () => {
  const store = createStore()
  const commands = createReferenceRibbonCommands({ store })
  assert.deepEqual(
    commands.map((command) => command.id),
    ['struct.references.import', 'struct.references.manage', 'struct.references.toggle'],
  )
  for (const command of commands) {
    assert.equal(command.tab, 'define')
    assert.equal(command.group, 'references')
    assert.equal(typeof command.title(), 'string')
    assert.notEqual(command.title(), '')
    assert.equal(typeof command.groupLabel(), 'string')
    assert.equal(command.groupLabel(), '参照')
  }
  assert.deepEqual(
    commands.map((command) => command.order),
    [
      REFERENCE_RIBBON_ORDER.import,
      REFERENCE_RIBBON_ORDER.manage,
      REFERENCE_RIBBON_ORDER.toggle,
    ],
  )
  assert.ok(REFERENCE_RIBBON_ORDER.import > 29, '紧接「轴网」组 27–29')
  const byId = new Map(commands.map((command) => [command.id, command]))
  assert.equal(byId.get('struct.references.manage')?.size, 'small', '参照管理改为小按钮')
  assert.equal(byId.get('struct.references.import')?.size, 'large')
})

test('没有工作区时按钮禁用并给出可读原因；有工作区时启用', () => {
  const store = createStore()
  store.workspaceId = null
  const commands = createReferenceRibbonCommands({ store })
  for (const command of commands) {
    assert.equal(command.enabled(), false)
    assert.match(command.disabledReason(), /工作区/u)
  }
  store.workspaceId = 'test:proj'
  for (const command of commands) {
    assert.equal(command.enabled(), true)
    assert.equal(command.disabledReason(), undefined)
  }
})

test('导入 / 管理按钮分别调用注入的打开函数', () => {
  const opened = []
  const commands = createReferenceRibbonCommands({
    store: createStore(),
    openImport: () => opened.push('import'),
    openManage: () => opened.push('manage'),
  })
  commands[0].run()
  commands[1].run()
  assert.deepEqual(opened, ['import', 'manage'])
})

test('显示开关：切换 store.showReferences 并回执；无工作区时不改状态', () => {
  const store = createStore()
  const reports = []
  const commands = createReferenceRibbonCommands({
    store,
    report: (message, tone) => reports.push({ message, tone }),
  })
  const toggle = commands[2]
  assert.equal(toggle.checked(), true)
  toggle.run()
  assert.equal(store.showReferences, false)
  assert.equal(toggle.checked(), false)
  assert.deepEqual(reports.at(-1), { message: '已隐藏参照', tone: 'info' })
  assert.equal(store.emitted(), 1)
  toggle.run()
  assert.equal(store.showReferences, true)
  assert.deepEqual(reports.at(-1), { message: '已显示参照', tone: 'info' })

  const noWorkspace = createStore()
  noWorkspace.workspaceId = ''
  const commands2 = createReferenceRibbonCommands({
    store: noWorkspace,
    report: (message) => reports.push({ message }),
  })
  commands2[2].run()
  assert.equal(noWorkspace.showReferences, true)
  assert.match(reports.at(-1).message, /工作区/u)
})
