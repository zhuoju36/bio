/**
 * 命令坞标签的**挂载**测试（P328）：两条路径都要能装起来。
 *
 *  - 旧宿主（没有 `api.ui.CommandDock`）走自建实现：定位器、chips、Tab/Enter、
 *    setPrompt 与卸载都要保持 P235 的行为；
 *  - 新宿主走 `bio-ui CommandDock` 壳：历史/提示/输入/补全在壳里，3D 只留
 *    执行器侧栏，`command-input-hint` 仍是输入框下方那一行。
 *
 * 真机验收（docs/ui-mockups/real/p328-acceptance.mjs）覆盖真实视口/命令执行；
 * 这里用 bio-ui 的 DOM 替身钉住挂载契约与键盘分发，避免回归到"某条路径没装"。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { CommandDock } from '../../../bio-ui/src/command-dock.ts'
import { StubDocument, byClass, byClassOne, stub } from '../../../bio-ui/src/test-dom.ts'
import { createCommandDockTab } from '../geo-commandline-dock.js'

const RICH_ROWS = [
  {
    id: 'cad3d.cplane.status',
    title: '工作平面',
    aliases: ['cp', 'cplane'],
    label: 'cp',
    score: 0,
  },
  {
    id: 'cad3d.cplane.world',
    title: 'World XY',
    aliases: ['cplane'],
    label: 'cplane',
    score: 3,
  },
]

function createContext() {
  const calls = { expand: 0, activate: 0, widths: [], running: [] }
  return {
    calls,
    context: {
      expand: () => {
        calls.expand += 1
      },
      activate: () => {
        calls.activate += 1
      },
      isCollapsed: () => false,
      isActive: () => true,
      tabWidth: () => 220,
      setTabWidth: (width) => calls.widths.push(width),
      updateBadge: () => {},
      activity: {
        setRunning: (key, running) => calls.running.push([key, running]),
        acquireWrite: () => () => {},
        isWriting: () => false,
        noteDocumentChange: () => {},
      },
    },
  }
}

function mountTab(options = {}) {
  const doc = new StubDocument()
  const runs = []
  const cancels = []
  const tab = createCommandDockTab(doc, {
    run: (text) => {
      runs.push(text)
      return { ok: true, output: `已执行 ${text}`, executed: true }
    },
    complete: (text) => (text === 'c' ? RICH_ROWS : []),
    cancel: () => {
      cancels.push('cancel')
      return true
    },
    ui: options.ui,
    ...(options.extra ?? {}),
  })
  const container = stub(doc.createElement('div'))
  const { context, calls } = createContext()
  const unmount = tab.mount(stub(container), context)
  return { doc, tab, container: stub(container), runs, cancels, calls, unmount }
}

function inputOf(container) {
  return byClassOne(container, 'bio-cmd-dock-input')
}

test('命令坞标签（旧宿主）：自建实现装起来，定位器/chips/键盘保持 P235', async () => {
  const { tab, container, runs, unmount } = mountTab()
  assert.equal(byClassOne(container, 'bio-ui-command-dock'), undefined, '没有壳时走自建实现')
  assert.equal(
    byClassOne(container, 'bio-cmd-dock')?.getAttribute('data-role'),
    'command-dock',
  )
  const history = byClassOne(container, 'bio-cmd-dock-history')
  assert.equal(history?.getAttribute('role'), 'log')
  assert.equal(history?.getAttribute('data-role'), 'command-history')
  const input = inputOf(container)
  assert.equal(input?.getAttribute('data-role'), 'cad3d-commandline')
  const hint = byClassOne(container, 'bio-cmd-dock-hint')
  assert.equal(hint?.getAttribute('data-role'), 'command-input-hint')
  assert.ok((byClass(container, 'bio-cmd-dock-chip').length >= 3), '默认 chips 在右侧栏')

  input.value = 'cp'
  input.dispatch('keydown', { key: 'Enter' })
  assert.deepEqual(runs, ['cp'], 'Enter 执行输入文本')
  const messages = tab.messages()
  assert.ok(messages.some((row) => row.kind === 'echo' && row.text === 'cp'), '回显进历史')
  assert.ok(messages.some((row) => row.kind === 'result' && row.text.includes('已执行 cp')))
  assert.equal(input.value, '', '执行后清空输入')

  // Tab 补全 → 候选行 → mousedown 执行（旧实现的鼠标语义）。
  input.value = 'c'
  input.dispatch('input')
  const list = byClassOne(container, 'bio-cmd-dock-completion')
  assert.equal(list?.hidden, false, '输入 c 弹出候选')
  const choice = byClassOne(container, 'bio-cad3d-commandline-choice')
  assert.equal(choice?.getAttribute('data-role'), 'cad3d-commandline-choice')
  assert.equal(choice?.getAttribute('data-command-id'), 'cad3d.cplane.status')
  choice.dispatch('mousedown')
  assert.deepEqual(runs, ['cp', 'cp'], '点击候选执行该别名')
  assert.equal(list?.hidden, true, '执行后收起候选')

  // Esc 清空输入（无会话、且不在 600ms 运行中显示窗内）。
  await new Promise((done) => setTimeout(done, 700))
  input.value = '半截'
  input.dispatch('keydown', { key: 'Escape' })
  assert.equal(input.value, '')

  // setPrompt 自定义提示 + chips（旧实现写 inputHint 与侧栏）。
  tab.setPrompt({ text: '自定义提示', options: [{ label: '端点', value: 'end' }] })
  assert.match(hint?.textContent ?? '', /自定义提示/)
  assert.match(hint?.textContent ?? '', /端点/, '选项拼进说明行')
  const chip = byClass(container, 'bio-cmd-dock-chip').find(
    (element) => element.textContent === '端点',
  )
  assert.ok(chip)
  assert.equal(chip.getAttribute('data-role'), 'command-chip')
  chip.dispatch('mousedown')
  assert.equal(input.value, 'end', '点 chip 写入输入框')
  tab.clearPrompt()

  unmount()
  assert.equal(container.childNodes.length, 0, '卸载后移除根节点')
})

test('命令坞标签（新宿主）：走 CommandDock 壳，提示/候选/历史由壳渲染', () => {
  const { tab, container, runs } = mountTab({ ui: { CommandDock } })
  const shell = byClassOne(container, 'bio-ui-command-dock')
  assert.ok(shell, '装了 bio-ui CommandDock 壳')
  assert.equal(byClassOne(container, 'bio-cmd-dock')?.getAttribute('data-role'), 'command-dock')
  const input = inputOf(container)
  assert.equal(input?.getAttribute('data-role'), 'cad3d-commandline')
  assert.equal(byClassOne(container, 'bio-cmd-dock-history')?.getAttribute('role'), 'log')
  assert.equal(byClassOne(container, 'bio-ui-command-prompt'), undefined, '壳内提示行不插入 DOM（P302）')
  assert.equal(byClassOne(container, 'bio-cmd-dock-prompt'), undefined)
  assert.equal(
    byClassOne(container, 'bio-cmd-dock-hint')?.getAttribute('data-role'),
    'command-input-hint',
    '提示文本写到输入框下方说明行',
  )
  assert.ok(byClass(container, 'bio-cmd-dock-chip').length >= 3, 'chips 在右侧栏')
  assert.ok(byClassOne(container, 'bio-cmd-dock-input-row'), '输入行保留业务类名')
  assert.ok(byClassOne(container, 'bio-cad3d-commandline-completion'), '候选列表保留业务定位器')

  input.value = 'cp'
  input.dispatch('keydown', { key: 'Enter' })
  assert.deepEqual(runs, ['cp'], '壳里 Enter 仍执行当前文本')
  const messages = tab.messages()
  assert.ok(messages.some((row) => row.kind === 'echo' && row.text === 'cp'))
  assert.ok(messages.some((row) => row.kind === 'result' && row.text.includes('已执行 cp')))
  assert.match(
    byClassOne(container, 'bio-cmd-dock-hint')?.textContent ?? '',
    /输入命令/,
    '执行后说明行回到默认提示',
  )

  // 边打边列：壳里候选行是富行（别名 + 命令 id + 标题）。
  input.value = 'c'
  input.dispatch('input')
  const option = byClassOne(container, 'bio-ui-command-option')
  assert.ok(option, '键入即列候选')
  assert.equal(option.getAttribute('data-role'), 'cad3d-commandline-choice')
  assert.equal(option.getAttribute('data-command-id'), 'cad3d.cplane.status')
  assert.equal(option.getAttribute('data-alias'), 'cp')
  assert.equal(byClassOne(option, 'bio-ui-command-option-title')?.textContent, '工作平面')
  const list = byClassOne(container, 'bio-ui-command-completion')
  assert.equal(list?.hidden, false)

  // Tab 回填稳定 value；再 Enter 提交。
  input.dispatch('keydown', { key: 'Tab' })
  assert.equal(input.value, 'cp')
  input.dispatch('keydown', { key: 'Enter' })
  assert.deepEqual(runs, ['cp', 'cp'], 'Tab 后 Enter 提交别名')

  // 点击候选即执行（onPick → 同一条提交路径）。
  input.value = 'c'
  input.dispatch('input')
  const first = byClassOne(container, 'bio-ui-command-option')
  first.dispatch('click')
  assert.deepEqual(runs, ['cp', 'cp', 'cp'], '点击候选立即执行')

  // setPrompt 自定义提示 + chips 走壳。
  tab.setPrompt({ text: '壳提示', options: [{ label: '中点', value: 'mid' }] })
  assert.match(byClassOne(container, 'bio-cmd-dock-hint')?.textContent ?? '', /壳提示/)
  const chip = byClass(container, 'bio-cmd-dock-chip').find(
    (element) => element.textContent === '中点',
  )
  assert.ok(chip)
  assert.equal(chip.getAttribute('data-role'), 'command-chip')
  chip.dispatch('click')
  assert.equal(input.value, 'mid', '点 chip 写入输入框')
  tab.clearPrompt()
  assert.ok(byClass(container, 'bio-cmd-dock-chip').length >= 3)

  // 控制面：dropdown/history/lastCommand 与旧实现同形。
  input.value = 'c'
  input.dispatch('input')
  const dropdown = tab.dropdown()
  assert.equal(dropdown.active, true)
  assert.equal(dropdown.rows[0].id, 'cad3d.cplane.status')
  assert.equal(dropdown.rows[0].label, 'cp')
  tab.clearMessages()
  assert.ok(tab.messages().some((row) => row.text.includes('已清空')))
})
