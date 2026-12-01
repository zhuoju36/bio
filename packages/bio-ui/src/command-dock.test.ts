/**
 * CommandDock（P319）单测。
 *
 * 钉住迁移会依赖的五件事：
 *  1. `role="group"` + 历史 `role="log"`、类别前缀/类名与队列上限；
 *  2. Enter 提交（清空输入）、Esc 取消、空格提交开关；
 *  3. ↑/↓ 只回看 echo，草稿能恢复；
 *  4. Tab 补全：唯一候选直接填、多候选 listbox（↑/↓/Tab/点击）；
 *  5. 提示行 + chips + 状态行，以及 `update()`/`destroy()`。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { CommandDock } from './command-dock.ts'
import { StubDocument, allElements, byClass, stub } from './test-dom.ts'

function options(doc: StubDocument): { doc: Document } {
  return { doc: doc as unknown as Document }
}

function mount(doc: StubDocument, view: { element: HTMLElement }): void {
  doc.body.append(stub(view.element))
}

function inputOf(root: HTMLElement): ReturnType<typeof stub> {
  const input = byClass(root, 'bio-ui-command-input')[0]
  assert.ok(input, '应有输入框')
  return input
}

test('CommandDock：结构/aria、历史类别前缀与队列上限', () => {
  const doc = new StubDocument()
  const view = CommandDock({ ariaLabel: '命令栏' }, options(doc))
  mount(doc, view)
  assert.equal(view.element.getAttribute('role'), 'group')
  assert.equal(byClass(view.element, 'bio-ui-command-history')[0]?.getAttribute('role'), 'log')

  view.appendHistory({ kind: 'echo', text: 'LINE 0,0 100,0' })
  view.appendHistory({ kind: 'error', text: '未知命令' })
  view.appendHistory({ kind: 'hint', text: '候选：LINE、CIRCLE' })
  view.appendHistory({ kind: 'info', text: '已创建 1 条线' })
  view.appendHistory({ text: '结果' })
  const entries = byClass(view.element, 'bio-ui-command-entry')
  assert.equal(entries.length, 5)
  assert.equal(entries[0]?.textContent, '> LINE 0,0 100,0')
  assert.equal(entries[1]?.textContent, '✕ 未知命令')
  assert.equal(entries[2]?.textContent, '· 候选：LINE、CIRCLE')
  assert.equal(entries[3]?.textContent, '✦ 已创建 1 条线')
  assert.equal(entries[4]?.textContent, '结果')
  assert.equal(entries[1]?.classList.contains('is-error'), true)
  assert.equal(view.history().length, 5)

  view.appendHistory({ kind: 'echo', text: '   ' })
  assert.equal(view.history().length, 5, '空白历史忽略')
  view.destroy()
})

test('CommandDock：Enter 提交并清空；Esc 取消；空格提交开关', () => {
  const doc = new StubDocument()
  const submissions: string[] = []
  const cancels: string[] = []
  const view = CommandDock(
    {
      ariaLabel: '命令栏',
      submitOnSpace: true,
      onSubmit: (text) => submissions.push(text),
      onCancel: () => cancels.push('cancel'),
    },
    options(doc),
  )
  mount(doc, view)
  const input = inputOf(view.element)
  input.value = 'ZOOM'
  input.dispatch('keydown', { key: 'Enter' })
  assert.deepEqual(submissions, ['ZOOM'])
  assert.equal(input.value, '')

  input.value = '   '
  input.dispatch('keydown', { key: ' ' })
  assert.deepEqual(submissions, ['ZOOM', ''], '空输入空格 = Enter')

  input.value = 'LINE'
  input.dispatch('keydown', { key: 'Escape' })
  assert.deepEqual(cancels, ['cancel'])
  assert.equal(input.value, '')
  view.destroy()
})

test('CommandDock：↑/↓ 只回看 echo，草稿恢复', () => {
  const doc = new StubDocument()
  const view = CommandDock({ ariaLabel: '命令栏' }, options(doc))
  mount(doc, view)
  view.appendHistory({ kind: 'echo', text: 'LINE' })
  view.appendHistory({ kind: 'error', text: '失败' })
  view.appendHistory({ kind: 'echo', text: 'CIRCLE' })
  const input = inputOf(view.element)
  view.setValue('半截命令')

  input.dispatch('keydown', { key: 'ArrowUp' })
  assert.equal(input.value, 'CIRCLE')
  input.dispatch('keydown', { key: 'ArrowUp' })
  assert.equal(input.value, 'LINE')
  input.dispatch('keydown', { key: 'ArrowUp' })
  assert.equal(input.value, 'LINE', '到头后不动')
  input.dispatch('keydown', { key: 'ArrowDown' })
  assert.equal(input.value, 'CIRCLE')
  input.dispatch('keydown', { key: 'ArrowDown' })
  assert.equal(input.value, '半截命令', '回到草稿')
  view.destroy()
})

test('CommandDock：Tab 补全（唯一候选 / 多候选 listbox / ↑↓ 与点击）', () => {
  const doc = new StubDocument()
  const view = CommandDock(
    {
      ariaLabel: '命令栏',
      completion: (text) => (text.startsWith('L') ? ['LINE', 'LAYER'] : ['CIRCLE']),
    },
    options(doc),
  )
  mount(doc, view)
  const input = inputOf(view.element)

  view.setValue('C')
  input.dispatch('keydown', { key: 'Tab' })
  assert.equal(input.value, 'CIRCLE', '唯一候选直接补全')

  view.setValue('L')
  input.dispatch('keydown', { key: 'Tab' })
  const list = byClass(view.element, 'bio-ui-command-completion')[0]
  assert.ok(list)
  assert.equal(list.hidden, false)
  assert.equal(input.getAttribute('aria-expanded'), 'true')
  const optionElements = byClass(view.element, 'bio-ui-command-option')
  assert.equal(optionElements.length, 2)
  assert.equal(optionElements[0]?.getAttribute('aria-selected'), 'true')

  input.dispatch('keydown', { key: 'ArrowDown' })
  assert.equal(byClass(view.element, 'bio-ui-command-option')[1]?.getAttribute('aria-selected'), 'true')
  input.dispatch('keydown', { key: 'Tab' })
  assert.equal(input.value, 'LAYER')
  assert.equal(byClass(view.element, 'bio-ui-command-completion')[0]?.hidden, true, '选中后收起')
  assert.equal(input.getAttribute('aria-expanded'), 'false')

  // 点击候选。
  view.setValue('L')
  input.dispatch('keydown', { key: 'Tab' })
  const first = byClass(view.element, 'bio-ui-command-option')[0]
  first?.dispatch('click')
  assert.equal(input.value, 'LINE')
  view.destroy()
})

test('CommandDock：提示行 / chips / 状态行 / update / destroy', () => {
  const doc = new StubDocument()
  const clicks: Array<string | undefined> = []
  const view = CommandDock(
    { ariaLabel: '命令栏', label: '命令:', hint: 'Enter 执行' },
    options(doc),
  )
  mount(doc, view)
  assert.equal(byClass(view.element, 'bio-ui-command-label')[0]?.textContent, '命令:')
  assert.equal(byClass(view.element, 'bio-ui-command-hint')[0]?.textContent, 'Enter 执行')

  view.setPrompt({
    text: '指定下一点',
    chips: [
      { label: '完成', action: 'finish', onClick: (action) => clicks.push(action) },
      { label: '取消', action: 'cancel', onClick: (action) => clicks.push(action) },
    ],
  })
  const prompt = byClass(view.element, 'bio-ui-command-prompt')[0]
  assert.equal(prompt?.hidden, false)
  assert.match(prompt?.textContent ?? '', /指定下一点/)
  const chips = byClass(view.element, 'bio-ui-command-chip')
  assert.equal(chips.length, 2)
  chips[0]?.dispatch('click')
  chips[1]?.dispatch('click')
  assert.deepEqual(clicks, ['finish', 'cancel'])

  view.setPrompt({ text: '结束', active: false })
  assert.equal(byClass(view.element, 'bio-ui-command-prompt')[0]?.hidden, true)

  view.setStatus('图纸视口尚未就绪')
  assert.match(byClass(view.element, 'bio-ui-command-status')[0]?.textContent ?? '', /尚未就绪/)
  view.setStatus(null)
  assert.equal(byClass(view.element, 'bio-ui-command-status')[0]?.hidden, true)

  view.update({ label: '命令提示:', hint: '', className: 'biz-dock' })
  assert.equal(byClass(view.element, 'bio-ui-command-label')[0]?.textContent, '命令提示:')
  assert.equal(byClass(view.element, 'bio-ui-command-hint')[0]?.hidden, true)
  assert.ok(view.element.classList.contains('biz-dock'))
  assert.ok(view.element.classList.contains('bio-ui-command-dock'))

  assert.ok(doc.getElementById('bio-ui.command-dock') !== null)
  view.destroy()
  assert.equal(doc.getElementById('bio-ui.command-dock'), null)
  assert.equal(allElements(doc.body).includes(stub(view.element)), false)
})

/* ── P324：A3 aria-activedescendant / Enter 选补全 ───────────── */

test('CommandDock（A3）：listbox 用 aria-activedescendant 同步活动项，Enter 选补全', () => {
  const doc = new StubDocument()
  const submissions: string[] = []
  const view = CommandDock(
    {
      ariaLabel: '命令栏',
      completion: (text) => (text.startsWith('L') ? ['LINE', 'LAYER'] : []),
      onSubmit: (text) => submissions.push(text),
    },
    options(doc),
  )
  mount(doc, view)
  const input = inputOf(view.element)
  assert.equal(input.getAttribute('aria-haspopup'), 'listbox')

  view.setValue('L')
  input.dispatch('keydown', { key: 'Tab' })
  const list = byClass(view.element, 'bio-ui-command-completion')[0]
  assert.ok(list)
  assert.equal(input.getAttribute('aria-controls'), list.id)
  const firstOption = byClass(view.element, 'bio-ui-command-option')[0]
  assert.ok(firstOption)
  assert.equal(input.getAttribute('aria-activedescendant'), firstOption.id, '活动项 id 同步到组合框')
  assert.equal(firstOption.getAttribute('aria-selected'), 'true')

  input.dispatch('keydown', { key: 'ArrowDown' })
  const secondOption = byClass(view.element, 'bio-ui-command-option')[1]
  assert.ok(secondOption)
  assert.equal(input.getAttribute('aria-activedescendant'), secondOption.id, '↓ 同步活动项')

  // 列表开着时 Enter 选候选，不能把 'L' 当命令提交。
  input.dispatch('keydown', { key: 'Enter' })
  assert.equal(input.value, 'LAYER')
  assert.deepEqual(submissions, [], 'Enter 只选补全，不提交')
  assert.equal(byClass(view.element, 'bio-ui-command-completion')[0]?.hidden, true)
  assert.equal(input.getAttribute('aria-activedescendant'), null, '收起时清掉活动项')
  assert.equal(stub(doc.activeElement), input, '选完补全焦点仍在输入框')

  // Esc 收起也清掉 activedescendant。
  view.setValue('L')
  input.dispatch('keydown', { key: 'Tab' })
  assert.notEqual(input.getAttribute('aria-activedescendant'), null)
  input.dispatch('keydown', { key: 'Escape' })
  assert.equal(input.getAttribute('aria-activedescendant'), null)
  view.destroy()
})

test('CommandDock（A3 回归）：程序写入新值后旧候选收起，Enter 提交新文本', () => {
  const doc = new StubDocument()
  const submissions: string[] = []
  const view = CommandDock(
    {
      ariaLabel: '命令栏',
      completion: (text) => (text.startsWith('L') ? ['LINE', 'LAYER'] : []),
      onSubmit: (text) => submissions.push(text),
    },
    options(doc),
  )
  mount(doc, view)
  const input = inputOf(view.element)
  view.setValue('L')
  input.dispatch('keydown', { key: 'Tab' })
  assert.equal(byClass(view.element, 'bio-ui-command-option').length, 2)
  view.setValue('LINE 0,0')
  assert.equal(byClass(view.element, 'bio-ui-command-completion')[0]?.hidden, true, '旧候选收起')
  input.dispatch('keydown', { key: 'Enter' })
  assert.deepEqual(submissions, ['LINE 0,0'], 'Enter 提交新文本，不误选旧候选')
  view.destroy()
})
