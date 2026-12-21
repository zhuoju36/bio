/**
 * 「解锁模型」确认框的契约：
 *
 *  - 正文必须列清"删什么"（最多 5 条工况 + 另有 N 条，模态/屈曲/时程逐项说明）；
 *  - 不可撤销的警告必须出现；
 *  - 取消 / 关闭 / Esc 一律按"不删"处理，只有主按钮才是确认；
 *  - 宿主没有 `openDialog` 时报告 `available: false`，**不退回 window.confirm**。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { translate } from '../i18n.js'
import { describeResultSet, openUnlockDialog, unlockDialogText } from '../unlock-dialog.js'
import { click, createStubDocument, findByClass } from './dom-stub.js'

function runWith(result) {
  return { solverId: 'fake', inputHash: 'h', dofs: 6, result, ranAt: new Date(0).toISOString() }
}

function fakeDialogApi() {
  const document = createStubDocument()
  const dialogs = []
  const api = {
    openDialog(options) {
      // 与平台 DialogHandle 同形：P155 起动作按钮进 footer。
      const root = document.createElement('div')
      const body = document.createElement('div')
      const footer = document.createElement('div')
      root.append(body, footer)
      let closed = false
      const handle = {
        options,
        root,
        body,
        footer,
        setTitleSuffix() {},
        close() {
          if (closed) return
          closed = true
          options.onClose?.()
        },
      }
      dialogs.push(handle)
      return handle
    },
  }
  return { api, dialogs }
}

test('describeResultSet：工况、模态、屈曲、时程都数出来；最多列 5 条工况', () => {
  const run = runWith({
    cases: {
      A: { kind: 'static' },
      B: { kind: 'static' },
      C: { kind: 'static' },
      D: { kind: 'static' },
      E: { kind: 'static' },
      F: { kind: 'static' },
      G: { kind: 'static' },
      模态: { kind: 'modal', modal: { frequencies: [1, 2, 3], modes: [] } },
      屈曲: { kind: 'buckling', buckling: { factors: [2.5] } },
      EQ1: { kind: 'time-history', timeHistory: {} },
      EQ2: { kind: 'time-history', timeHistory: {} },
    },
    combinations: {},
  })
  const description = describeResultSet(run)
  assert.equal(description.caseNames.length, 7)
  assert.deepEqual(description.shownCases, ['A', 'B', 'C', 'D', 'E'])
  assert.equal(description.hiddenCaseCount, 2)
  assert.equal(description.hasModal, true)
  assert.equal(description.modalModeCount, 3)
  assert.equal(description.hasBuckling, true)
  assert.equal(description.bucklingFactorCount, 1)
  assert.deepEqual(description.timeHistoryNames, ['EQ1', 'EQ2'])
  assert.equal(description.hasAny, true)
})

test('describeResultSet：畸形 run 不抛异常，按"没有结果"处理', () => {
  for (const bad of [null, undefined, 42, 'run', {}, { result: null }, { result: { cases: 'nope' } }]) {
    const description = describeResultSet(bad)
    assert.deepEqual(description.caseNames, [])
    assert.equal(description.hasAny, false, `坏输入不应报出可删结果：${JSON.stringify(bad)}`)
  }
})

test('unlockDialogText：正文列出结果与不可撤销警告（中英都有词条）', () => {
  const description = describeResultSet(
    runWith({
      cases: {
        恒载: { kind: 'static' },
        风载: { kind: 'static' },
        地震: { kind: 'static' },
        温度: { kind: 'static' },
        雪载: { kind: 'static' },
        活载: { kind: 'static' },
        吊车: { kind: 'static' },
        模态: { kind: 'modal', modal: { frequencies: [1, 2], modes: [] } },
        屈曲: { kind: 'buckling', buckling: { factors: [2.5, 4] } },
        EQ1: { kind: 'time-history', timeHistory: {} },
      },
      combinations: {},
    }),
  )
  const text = unlockDialogText(description)
  assert.equal(text.lead, '以下求解结果将被删除：')
  const joined = text.lines.join('\n')
  assert.match(joined, /7 条已完成工况：恒载、风载、地震、温度、雪载（另有 2 条）/)
  assert.match(joined, /模态分析结果（2 阶）/)
  assert.match(joined, /屈曲分析结果（2 个屈曲因子）/)
  assert.match(joined, /时程结果 1 条：EQ1/)
  assert.match(text.warning, /解锁会删除当前全部求解结果，且不可撤销/)

  const en = translate('en-US', 'workbench.lock.unlock-warning')
  assert.match(en, /cannot be undone/i)
})

test('openUnlockDialog：取消按钮 → confirmed false；关闭（Esc/✕）也按取消', async () => {
  const { api, dialogs } = fakeDialogApi()
  const pending = openUnlockDialog(api, runWith({ cases: { 恒载: { kind: 'static' } }, combinations: {} }))
  const dialog = dialogs[0]
  assert.equal(dialog.options.title, '解锁模型')
  assert.equal(dialog.options.modal, false)
  assert.equal(findByClass(dialog.root, 'bio-unlock-confirm').length, 1)

  click(findByClass(dialog.root, 'bio-unlock-cancel')[0])
  assert.deepEqual(await pending, { available: true, confirmed: false })

  // onClose 路径（Esc / 标题栏 ✕）同样 settle 为 false，不会卡住 Promise。
  const second = fakeDialogApi()
  const pending2 = openUnlockDialog(second.api, runWith({ cases: { 恒载: { kind: 'static' } }, combinations: {} }))
  second.dialogs[0].options.onClose?.()
  assert.deepEqual(await pending2, { available: true, confirmed: false })
})

test('openUnlockDialog：主按钮 → confirmed true（只 settle 一次）', async () => {
  const { api, dialogs } = fakeDialogApi()
  const pending = openUnlockDialog(api, runWith({ cases: { 恒载: { kind: 'static' } }, combinations: {} }))
  const dialog = dialogs[0]
  click(findByClass(dialog.root, 'bio-unlock-confirm')[0])
  assert.deepEqual(await pending, { available: true, confirmed: true })
  // close() 触发的 onClose 不能把结论翻回 false。
  dialog.close()
  assert.deepEqual(await pending, { available: true, confirmed: true })
})

test('openUnlockDialog：宿主没有 openDialog → available false（不退回 window.confirm）', async () => {
  assert.deepEqual(await openUnlockDialog({}, runWith({ cases: { 恒载: { kind: 'static' } }, combinations: {} })), {
    available: false,
    confirmed: false,
  })
  assert.deepEqual(await openUnlockDialog(null, undefined), { available: false, confirmed: false })
})
