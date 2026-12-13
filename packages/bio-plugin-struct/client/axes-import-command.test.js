/**
 * `AXIMP` / `aximport` 命令的接线测试（node --test，无 DOM / 无 three / 无网络）。
 *
 * 钉住三件事：
 *  1. `commands()` 里有 `AXIMP`（别名 `aximport`），帮助/命令服务能发现它；
 *  2. `execute('AXIMP')` 只调用注入的**对话框入口**，不进入轴线绘制态
 *     （`beginAxisCommand` 一次都不调）；
 *  3. 宿主没有注入对话框能力时明确失败，不静默成功。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  AXES_IMPORT_COMMAND_ID,
  createStructCommandProvider,
} from './command-provider.js'

/** 只记录"有没有进入绘制态"的最小视口替身。 */
function fakeViewport() {
  const calls = { beginAxisCommand: 0 }
  return {
    calls,
    prompt: { command() {}, error() {}, idle() {}, busy() {} },
    axisDrawState: () => null,
    beginAxisCommand() {
      calls.beginAxisCommand += 1
      return { started: false, message: '不应进入绘制态' }
    },
  }
}

test('commands()：包含 AXIMP（别名 aximport），且仍是同一张命令表', () => {
  const provider = createStructCommandProvider({})
  const commands = provider.commands()
  const importCommand = commands.find((command) => command.id === AXES_IMPORT_COMMAND_ID)
  assert.ok(importCommand, commands.map((command) => command.id).join(','))
  assert.deepEqual(importCommand.aliases, ['aximport'])
  assert.equal(importCommand.meta.kind, 'axes-import')
  assert.equal(importCommand.group, 'struct.axis')
  // 原有 5 条不能被顶掉。
  const ids = commands.map((command) => command.id)
  for (const id of ['AX', 'AXP', 'AXA', 'AXD', 'AXLS']) {
    assert.ok(ids.includes(id), `缺少既有命令 ${id}`)
  }
})

test('execute(AXIMP)：只打开对话框，不进入绘制态；别名大小写不敏感', async () => {
  const viewport = fakeViewport()
  let opened = 0
  const provider = createStructCommandProvider({
    viewportOf: () => viewport,
    openImportDialog: () => {
      opened += 1
      return { close() {} }
    },
  })

  for (const text of ['AXIMP', 'aximport', 'AxImport']) {
    const result = await provider.execute({ text })
    assert.equal(result.ok, true, JSON.stringify(result))
    assert.equal(result.executed, true)
    assert.equal(result.data.commandId, AXES_IMPORT_COMMAND_ID)
  }
  assert.equal(opened, 3, '每次命令打开一次对话框')
  assert.equal(viewport.calls.beginAxisCommand, 0, 'AXIMP 不进入轴线绘制态')

  // 打开窗口后再输入坐标：没有绘制会话，按未知命令失败（不会把坐标落到轴线）。
  const coordinate = await provider.execute({ text: '10,10' })
  assert.equal(coordinate.ok, false)
  assert.equal(viewport.calls.beginAxisCommand, 0)
})

test('execute(AXIMP)：宿主没有对话框能力时明确失败（不静默成功）', async () => {
  const provider = createStructCommandProvider({ viewportOf: () => fakeViewport() })
  const result = await provider.execute({ text: 'AXIMP' })
  assert.equal(result.ok, false)
  assert.match(result.message, /对话框/u)
})

test('execute(AXIMP)：注入入口抛错时把原文带回命令结果', async () => {
  const provider = createStructCommandProvider({
    openImportDialog: () => {
      throw new Error('host exploded')
    },
  })
  const result = await provider.execute({ text: 'AXIMP' })
  assert.equal(result.ok, false)
  assert.match(result.message, /host exploded/u)
})

test('execute(AXIMP)：打开失败返回 null 也算失败', async () => {
  const provider = createStructCommandProvider({ openImportDialog: () => null })
  const result = await provider.execute({ text: 'AXIMP' })
  assert.equal(result.ok, false)
  assert.match(result.message, /窗口打不开/u)
})
