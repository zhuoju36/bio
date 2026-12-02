/**
 * 「材料库… / 截面库…」命令的单元测试。
 *
 * 钉住两条：命令注册到骨架占位的同 id / 同位置；run **直接落到「从库导入」**
 * （传 `openLibrary: true`），而不是开一个普通的新建表单。
 */
import assert from 'node:assert/strict'
import { translate } from '../i18n.js'
import test from 'node:test'

import { createLibraryCommands } from '../library-commands.js'

function createApi() {
  const notifications = []
  return {
    notifications,
    api: {
      notify(message, kind = 'info') {
        notifications.push({ message, kind })
      },
    },
  }
}

function createDialogs() {
  const calls = []
  return {
    calls,
    dialogs: {
      openMaterialDialog(api, options) {
        calls.push({ kind: 'material', options })
        return { hold: true }
      },
      openSectionDialog(api, options) {
        calls.push({ kind: 'section', options })
        return { hold: true }
      },
    },
  }
}

test('命令注册：id / tab / group / order 与骨架占位一致', () => {
  const { api } = createApi()
  const source = {
    definitions() {},
    saveMaterial() {},
    saveSection() {},
  }
  const commands = createLibraryCommands({ api, source })
  const byId = new Map(commands.map((command) => [command.id, command]))
  assert.equal(byId.size, 2)

  const material = byId.get('struct.define.material-library')
  assert.equal(material.title(), translate('zh-CN', 'workbench.library.material'))
  assert.equal(material.tab, 'define')
  assert.equal(material.group, 'material')
  assert.equal(material.groupLabel(), translate('zh-CN', 'workbench.group.material'))
  assert.equal(material.order, 11)

  const section = byId.get('struct.define.section-library')
  assert.equal(section.title(), translate('zh-CN', 'workbench.library.section'))
  // P349：截面库跟框架截面定义一起迁到「框架」页签（通用库入口，默认类别 frame）。
  assert.equal(section.tab, 'frames')
  assert.equal(section.group, 'section')
  assert.equal(section.groupLabel(), translate('zh-CN', 'workbench.group.section'))
  assert.equal(section.order, 27)
})

test('run：打开对应对话框并直接落到「从库导入」', () => {
  const { api } = createApi()
  const { calls, dialogs } = createDialogs()
  const source = { definitions() {}, saveMaterial() {}, saveSection() {} }
  const commands = createLibraryCommands({ api, source, dialogs })
  const byId = new Map(commands.map((command) => [command.id, command]))

  byId.get('struct.define.material-library').run()
  byId.get('struct.define.section-library').run()

  assert.equal(calls.length, 2)
  assert.equal(calls[0].kind, 'material')
  assert.equal(calls[0].options.source, source)
  assert.equal(calls[0].options.openLibrary, true)
  assert.equal(calls[1].kind, 'section')
  assert.equal(calls[1].options.source, source)
  assert.equal(calls[1].options.openLibrary, true)
})

test('enabled：数据源没有定义编辑能力时禁用，并给出可操作原因', () => {
  const { api } = createApi()
  const commands = createLibraryCommands({ api, source: { definitions() {} } })
  for (const command of commands) {
    assert.equal(command.enabled(), false)
    assert.match(command.disabledReason(), /\/api\/struct\/definitions/)
  }

  const canEdit = createLibraryCommands({
    api,
    source: { definitions() {}, saveMaterial() {}, saveSection() {} },
  })
  for (const command of canEdit) assert.equal(command.enabled(), true)
})

test('对话框抛错时提示"窗口打不开"，不静默失败', () => {
  const { api, notifications } = createApi()
  const commands = createLibraryCommands({
    api,
    source: { definitions() {}, saveMaterial() {}, saveSection() {} },
    dialogs: {
      openMaterialDialog() {
        throw new Error('宿主没有 openDialog')
      },
    },
  })
  commands.find((command) => command.id === 'struct.define.material-library').run()
  assert.match(notifications[0].message, /材料库窗口打不开/)
  assert.match(notifications[0].message, /宿主没有 openDialog/)
})
