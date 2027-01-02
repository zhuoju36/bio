/**
 * AI 插件词条与英文渲染回归。
 *
 * - catalog 中英 key 成对、占位符一致；
 * - 面板静态文案在 en-US 下确实出英文（不只占位符）；
 * - 切换语言后描述符标题随 locale 变化。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { setLocale, t } from '../i18n.js'
import { formatDiffSummary } from '../document.js'
import { aiMessages } from '../messages.js'
import { createAssistantPanel } from '../panel.js'
import { validateClientPlan } from '../plan.js'
import { classifyChatError } from '../stream.js'
import { createStubDocument, findByClass } from './dom-stub.js'

const placeholders = (message) =>
  [...message.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort()

test('AI catalog：中英 key 成对、英文非空且占位符一致', () => {
  const zh = aiMessages['zh-CN']
  const en = aiMessages['en-US']
  assert.deepEqual(Object.keys(en).sort(), Object.keys(zh).sort())
  for (const [key, message] of Object.entries(zh)) {
    assert.notEqual(en[key], '', `${key} 英文为空`)
    assert.deepEqual(
      placeholders(en[key]),
      placeholders(message),
      `${key} 占位符与中文不一致`,
    )
    if (placeholders(message).length === 0) {
      assert.notEqual(en[key], message, `${key} 英文照抄中文`)
    }
  }
})

test('AI 面板：en-US 下静态标签、计划按钮与脚注全部出英文', () => {
  const previous = 'zh-CN'
  try {
    setLocale('en-US')
    const document = createStubDocument()
    const container = document.createElement('div')
    const panel = createAssistantPanel({
      readStatus: async () => null,
      fetch: () => Promise.reject(new Error('offline')),
    })
    const unmount = panel.mount(container, {
      workspaceId: null,
      flash: () => {},
      region: () => {
        throw new Error('no region')
      },
      setData: () => {},
    })
    assert.equal(findByClass(container, 'bio-ai-input')[0].placeholder, t('ai.input-placeholder'))
    assert.equal(findByClass(container, 'bio-ai-legal-note')[0].textContent, t('ai.legal-note'))
    assert.equal(findByClass(container, 'bio-ai-slash-menu')[0].getAttribute('aria-label'), 'Slash commands')
    const buttons = findByClass(container, 'bio-ai-btn').map((node) => node.textContent)
    assert.ok(buttons.includes('Approve and run'), `计划批准按钮应出英文：${buttons.join(' / ')}`)
    assert.ok(buttons.includes('Return'), `计划退回按钮应出英文：${buttons.join(' / ')}`)
    const input = findByClass(container, 'bio-ai-input')[0]
    assert.match(input.title, /Enter to send/)
    unmount()
  } finally {
    setLocale(previous)
  }
})

test('AI 面板：英文错误提示不再回退中文', () => {
  try {
    setLocale('en-US')
    assert.equal(t('ai.state.processing'), 'Processing…')
    assert.equal(t('ai.plan.invalid'), 'Plan did not pass validation')
    assert.equal(t('ai.runtime.undo.busy'), 'Cannot undo this turn while running; stop the current task first.')
    assert.equal(t('ai.document.diff.none'), 'No document changes this turn.')
  } finally {
    setLocale('zh-CN')
  }
})

test('AI 支持模块：diff 摘要、计划校验、错误提示在 en-US 输出英文', () => {
  try {
    setLocale('en-US')
    const summary = formatDiffSummary({
      created: new Map([['point', 2]]),
      modified: new Map(),
      deleted: new Map(),
      canUndo: true,
    })
    assert.equal(summary, 'Created: Point 2; can be undone with undo.')
    const validation = validateClientPlan({ goal: '', tasks: [] })
    assert.equal(validation.ok, false)
    assert.ok(validation.issues.every((issue) => /\p{Script=Latin}/u.test(issue.message)))
    const timeout = new Error('x')
    timeout.name = 'TimeoutError'
    assert.match(classifyChatError(timeout).hint, /timeout/i)
  } finally {
    setLocale('zh-CN')
  }
})
