/**
 * 「选择工况求解…」对话框的契约：
 *
 *  - 表格列出工况、类型、状态；默认勾选全部可运行工况；
 *  - 施工阶段与未实现类型可见但禁用，不能勾选；
 *  - 确认按文档顺序返回工况名；取消 / 关闭返回 undefined；
 *  - 一个都没选时主按钮禁用，脚本点击也不能提交；
 *  - 没有对话框能力 / 没有工况时抛错误，不退回 window.confirm。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { openCaseRunDialog } from '../case-run-dialog.js'
import { sampleDocument } from './fixtures.js'
import {
  click,
  createStubDocument,
  findByClass,
  findByTag,
} from './dom-stub.js'

function fakeDialogApi() {
  const handles = []
  const api = {
    openDialog(options) {
      const doc = createStubDocument()
      const root = doc.createElement('div')
      const body = doc.createElement('div')
      const footer = doc.createElement('div')
      const handle = {
        options,
        root,
        body,
        footer,
        close() {
          options.onClose?.()
          return true
        },
      }
      handles.push(handle)
      return handle
    },
  }
  return { api, handles }
}

function runWith(statuses) {
  return { result: { statuses } }
}

function checkboxOf(handle) {
  return findByTag(handle.body, 'input').filter((input) => input.type === 'checkbox')
}

function buttonOf(handle, className) {
  const button = findByClass(handle.footer, className)[0]
  assert.ok(button !== undefined, `missing button ${className}`)
  return button
}

test('选择工况窗口：列出全部工况，默认只勾选可运行项，类型/状态可见', () => {
  const { api, handles } = fakeDialogApi()
  const document = sampleDocument({
    loadCases: [
      { name: '恒载', type: 'linear-static', spec: { type: 'linear-static' } },
      { name: '风载', type: 'nonlinear-static', spec: { type: 'nonlinear-static' } },
      {
        name: '三阶段施工',
        type: 'staged-construction',
        spec: { type: 'staged-construction', stages: [{ name: '一层' }] },
      },
      { name: '移动荷载', type: 'moving-load', spec: { type: 'moving-load' } },
    ],
  })
  const pending = openCaseRunDialog(api, {
    document,
    run: runWith({ 恒载: 'finished', 风载: 'not-finished' }),
  })
  const handle = handles[0]
  assert.ok(handle !== undefined)
  const boxes = checkboxOf(handle)
  assert.equal(boxes.length, 4)
  assert.deepEqual(
    boxes.map((box) => box.checked),
    [true, true, false, false],
    '施工阶段 / 未实现类型默认不勾选',
  )
  assert.deepEqual(
    boxes.map((box) => box.disabled),
    [false, false, true, true],
  )
  // 行数、类型与状态文字都在表格里。
  assert.equal(findByClass(handle.body, 'bio-case-run-row').length, 4)
  assert.match(handle.body.textContent, /线性静力/)
  assert.match(handle.body.textContent, /非线性静力/)
  assert.match(handle.body.textContent, /施工阶段/)
  assert.match(handle.body.textContent, /已完成/)
  assert.match(handle.body.textContent, /未完成/)
  assert.match(handle.body.textContent, /逐阶段求解/)

  // 全选只勾可运行项；清空后确认按钮禁用。
  click(findByClass(handle.body, 'bio-case-run-select-all')[0])
  assert.deepEqual(
    boxes.map((box) => box.checked),
    [true, true, false, false],
  )
  click(findByClass(handle.body, 'bio-case-run-clear')[0])
  assert.deepEqual(
    boxes.map((box) => box.checked),
    [false, false, false, false],
  )
  assert.equal(buttonOf(handle, 'bio-case-run-confirm').disabled, true)
  assert.match(
    findByClass(handle.body, 'bio-case-run-count')[0].textContent,
    /0 \/ 2/,
  )

  // 倒序勾选仍按文档顺序返回。
  boxes[1].checked = true
  boxes[1].dispatch('change')
  boxes[0].checked = true
  boxes[0].dispatch('change')
  click(buttonOf(handle, 'bio-case-run-confirm'))
  return pending.then((selected) => {
    assert.deepEqual(selected, ['恒载', '风载'])
  })
})

test('选择工况窗口：没有勾选时脚本点击确认不提交、不关窗', async () => {
  const { api, handles } = fakeDialogApi()
  const document = sampleDocument({
    loadCases: [
      {
        name: '三阶段施工',
        type: 'staged-construction',
        spec: { type: 'staged-construction', stages: [{ name: '一层' }] },
      },
    ],
  })
  let settled = false
  const pending = openCaseRunDialog(api, { document })
  pending.then(() => {
    settled = true
  })
  const handle = handles[0]
  const confirm = buttonOf(handle, 'bio-case-run-confirm')
  assert.equal(confirm.disabled, true)
  click(confirm)
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(settled, false, '0 项时不能确认')
  click(buttonOf(handle, 'bio-case-run-cancel'))
  assert.equal(await pending, undefined)
})

test('选择工况窗口：取消 / 关闭都返回 undefined', async () => {
  const { api, handles } = fakeDialogApi()
  const document = sampleDocument()
  const pending = openCaseRunDialog(api, { document })
  click(buttonOf(handles[0], 'bio-case-run-cancel'))
  assert.equal(await pending, undefined)

  const second = openCaseRunDialog(api, { document })
  handles[1].close()
  assert.equal(await second, undefined)
})

test('选择工况窗口：宿主没有对话框能力 / 文档没有工况时显式失败', () => {
  assert.throws(
    () => openCaseRunDialog({}, { document: sampleDocument() }),
    /没有对话框能力/,
  )
  const { api } = fakeDialogApi()
  assert.throws(
    () =>
      openCaseRunDialog(api, {
        document: sampleDocument({ loadCases: [] }),
      }),
    /没有工况/,
  )
})
