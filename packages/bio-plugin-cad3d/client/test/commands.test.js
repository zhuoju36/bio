/**
 * 命令表测试（Node，不加载 DOM / three）。
 *
 * 钉住：
 *  - 八个命令的 id / 页 / 组 / 中文标题（验收脚本的选择器依赖它们）；
 *  - 内核未就绪时全部禁用、tooltip 是服务端原文；
 *  - 失败时 `notify` 收到**原文**，成功不弹错误；
 *  - 清空/导出在空模型时禁用并给原因。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createCad3dCommands } from '../commands.js'

function harness(overrides = {}) {
  const notified = []
  const refreshed = []
  let state = {
    kernel: { ready: false, message: '三维内核未就绪：OCCT wasm 尚未加载完成' },
    busy: false,
    bodies: [],
    lastError: null,
    ...overrides,
  }
  const calls = []
  const actions = {
    createBox: async () => {
      calls.push('createBox')
      return { ok: true }
    },
    createCylinder: async () => {
      calls.push('createCylinder')
      return { ok: true }
    },
    deleteAll: async () => {
      calls.push('deleteAll')
      return { ok: true }
    },
    fit: () => {
      calls.push('fit')
      return { ok: true }
    },
    importStep: async () => {
      calls.push('importStep')
      return { ok: true }
    },
    exportStep: async () => {
      calls.push('exportStep')
      return { ok: true }
    },
    importStl: () => {
      calls.push('importStl')
      return { ok: true }
    },
    exportStl: () => {
      calls.push('exportStl')
      return { ok: true }
    },
  }
  const commands = createCad3dCommands({
    getState: () => state,
    notify: (message, kind) => notified.push({ message, kind }),
    refreshRibbon: () => refreshed.push(1),
    actions,
  })
  return {
    commands,
    calls,
    notified,
    refreshed,
    setState: (next) => {
      state = { ...state, ...next }
    },
    byId: (id) => commands.find((command) => command.id === id),
  }
}

test('命令表：建模 / 视图 / 交换三组，中文标题与页签固定', () => {
  const { commands } = harness()
  assert.deepEqual(
    commands.map((command) => [command.id, command.title, command.tab, command.group, command.groupLabel]),
    [
      ['cad3d.create.box', '立方体 1m', 'model', 'cad3d-model', '三维建模'],
      ['cad3d.create.cylinder', '圆柱 ⌀1m×1m', 'model', 'cad3d-model', '三维建模'],
      ['cad3d.delete.all', '清空三维模型', 'model', 'cad3d-model', '三维建模'],
      ['cad3d.view.fit', '适应窗口', 'view', 'cad3d-view', '三维视图'],
      ['cad3d.import.step', '导入 STEP…', 'file', 'cad3d-exchange', '三维交换'],
      ['cad3d.export.step', '导出 STEP', 'file', 'cad3d-exchange', '三维交换'],
      ['cad3d.import.stl', '导入 STL…', 'file', 'cad3d-exchange', '三维交换'],
      ['cad3d.export.stl', '导出 STL…', 'file', 'cad3d-exchange', '三维交换'],
    ],
  )
  assert.ok(commands.every((command) => typeof command.icon === 'string' && command.icon.includes('<svg')))
})

test('内核未就绪：全部禁用，tooltip 用服务端原文', () => {
  const { commands } = harness()
  for (const command of commands) {
    // P302：STL 走网格交换、不经过三维实体内核，内核未就绪仍可点
    // （几何文档/网格会话会给出自己的不可用原因）。
    if (command.id === 'cad3d.import.stl' || command.id === 'cad3d.export.stl') {
      assert.equal(command.enabled(), true, command.id)
      continue
    }
    assert.equal(command.enabled(), false, command.id)
    assert.match(command.disabledReason(), /OCCT wasm 尚未加载完成/, command.id)
  }
})

test('内核就绪：建模命令可用；空模型时清空/导出禁用并说明', () => {
  const { commands, byId, setState } = harness({
    kernel: { ready: true, message: '', bodyCount: 0 },
  })
  assert.equal(byId('cad3d.create.box').enabled(), true)
  assert.equal(byId('cad3d.create.cylinder').enabled(), true)
  assert.equal(byId('cad3d.view.fit').enabled(), true)
  assert.equal(byId('cad3d.delete.all').enabled(), false)
  assert.match(byId('cad3d.delete.all').disabledReason(), /还没有三维模型/)
  assert.equal(byId('cad3d.export.step').enabled(), false)
  assert.match(byId('cad3d.export.step').disabledReason(), /还没有可导出的三维模型/)

  setState({ bodies: [{ bodyId: 1, mesh: {} }] })
  assert.equal(byId('cad3d.delete.all').enabled(), true)
  assert.equal(byId('cad3d.export.step').enabled(), true)
})

test('忙时禁用：原因「正在执行三维操作」', () => {
  const { byId, setState } = harness({ kernel: { ready: true, message: '' } })
  setState({ busy: true })
  assert.equal(byId('cad3d.create.box').enabled(), false)
  assert.match(byId('cad3d.create.box').disabledReason(), /正在执行三维操作/)
})

test('失败：notify 收到服务端原文；成功不弹错误；都刷新功能区', async () => {
  const { byId, notified, refreshed, calls, setState } = harness({
    kernel: { ready: true, message: '' },
  })
  setState({ bodies: [{ bodyId: 1, mesh: {} }] })
  await byId('cad3d.create.box').run()
  assert.deepEqual(calls, ['createBox'])
  assert.deepEqual(notified, [])
  assert.equal(refreshed.length, 1)

  // 换成"非法参数"的动作结果：原文必须逐字显示。
  const failing = createCad3dCommands({
    getState: () => ({ kernel: { ready: true, message: '' }, busy: false, bodies: [] }),
    notify: (message, kind) => notified.push({ message, kind }),
    actions: {
      createBox: async () => ({ ok: false, message: 'size.x 必须为正数（收到 0）' }),
      createCylinder: async () => ({ ok: true }),
      deleteAll: async () => ({ ok: true }),
      fit: () => ({ ok: true }),
      importStep: async () => ({ ok: true }),
      exportStep: async () => ({ ok: true }),
    },
  })
  await failing[0].run()
  assert.deepEqual(notified.at(-1), {
    message: 'size.x 必须为正数（收到 0）',
    kind: 'error',
  })
})

test('取消文件选择不是失败：不弹提示', async () => {
  const notified = []
  const commands = createCad3dCommands({
    getState: () => ({ kernel: { ready: true, message: '' }, busy: false, bodies: [] }),
    notify: (message, kind) => notified.push({ message, kind }),
    actions: {
      createBox: async () => ({ ok: true }),
      createCylinder: async () => ({ ok: true }),
      deleteAll: async () => ({ ok: true }),
      fit: () => ({ ok: true }),
      importStep: async () => ({ ok: true, cancelled: true }),
      exportStep: async () => ({ ok: true }),
    },
  })
  await commands.find((command) => command.id === 'cad3d.import.step').run()
  assert.deepEqual(notified, [])
})

test('视口未挂载时 fit 返回可读失败', async () => {
  const notified = []
  const commands = createCad3dCommands({
    getState: () => ({ kernel: { ready: true, message: '' }, busy: false, bodies: [] }),
    notify: (message, kind) => notified.push({ message, kind }),
    actions: {
      createBox: async () => ({ ok: true }),
      createCylinder: async () => ({ ok: true }),
      deleteAll: async () => ({ ok: true }),
      fit: () => ({ ok: false, message: '三维视口尚未就绪。' }),
      importStep: async () => ({ ok: true }),
      exportStep: async () => ({ ok: true }),
    },
  })
  await commands.find((command) => command.id === 'cad3d.view.fit').run()
  assert.deepEqual(notified, [{ message: '三维视口尚未就绪。', kind: 'error' }])
})
