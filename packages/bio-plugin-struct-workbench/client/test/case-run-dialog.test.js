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
import { readFileSync } from 'node:fs'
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

  // 批量按钮文案与行为：全选 / 全不选 / 反选；全选只勾可运行项，全不选后确认按钮禁用。
  assert.equal(findByClass(handle.body, 'bio-case-run-select-all')[0].textContent, '全选')
  assert.equal(findByClass(handle.body, 'bio-case-run-clear')[0].textContent, '全不选')
  assert.equal(findByClass(handle.body, 'bio-case-run-invert')[0].textContent, '反选')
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

test('选择工况窗口：反选只翻转可运行行，禁用行绝不误勾，计数与确认按钮实时同步', async () => {
  const { api, handles } = fakeDialogApi()
  const document = sampleDocument({
    loadCases: [
      { name: 'A', type: 'linear-static', spec: { type: 'linear-static' } },
      { name: 'B', type: 'linear-static', spec: { type: 'linear-static' } },
      { name: 'C', type: 'linear-static', spec: { type: 'linear-static' } },
      { name: '阶段', type: 'staged-construction', spec: { type: 'staged-construction', stages: [{ name: '一' }] } },
      { name: '移动', type: 'moving-load', spec: { type: 'moving-load' } },
    ],
  })
  const pending = openCaseRunDialog(api, { document })
  const handle = handles[0]
  const boxes = checkboxOf(handle)
  const invertBtn = findByClass(handle.body, 'bio-case-run-invert')[0]
  const clearBtn = findByClass(handle.body, 'bio-case-run-clear')[0]
  const allBtn = findByClass(handle.body, 'bio-case-run-select-all')[0]
  const confirm = buttonOf(handle, 'bio-case-run-confirm')
  const countText = () => findByClass(handle.body, 'bio-case-run-count')[0].textContent

  // 默认 3 个可运行项全勾 → 反选全不勾，禁用行始终保持 false。
  assert.deepEqual(boxes.map((b) => b.checked), [true, true, true, false, false])
  click(invertBtn)
  assert.deepEqual(boxes.map((b) => b.checked), [false, false, false, false, false])
  assert.equal(confirm.disabled, true)
  assert.match(countText(), /0 \/ 3/)

  // 只勾 A 后反选 → B、C 被勾上，A 取消。
  boxes[0].checked = true
  boxes[0].dispatch('change')
  assert.match(countText(), /1 \/ 3/)
  click(invertBtn)
  assert.deepEqual(boxes.map((b) => b.checked), [false, true, true, false, false])
  assert.equal(confirm.disabled, false)
  assert.match(countText(), /2 \/ 3/)

  click(confirm)
  assert.deepEqual(await pending, ['B', 'C'], '反选结果按文档顺序提交')

  // 再开一次验证全选 → 反选 → 全不选连续切换幂等。
  const pending2 = openCaseRunDialog(api, { document })
  const handle2 = handles[1]
  const boxes2 = checkboxOf(handle2)
  click(findByClass(handle2.body, 'bio-case-run-invert')[0])
  assert.deepEqual(boxes2.map((b) => b.checked), [false, false, false, false, false])
  click(findByClass(handle2.body, 'bio-case-run-select-all')[0])
  assert.deepEqual(boxes2.map((b) => b.checked), [true, true, true, false, false])
  click(findByClass(handle2.body, 'bio-case-run-clear')[0])
  assert.deepEqual(boxes2.map((b) => b.checked), [false, false, false, false, false])
  click(buttonOf(handle2, 'bio-case-run-cancel'))
  assert.equal(await pending2, undefined)
})

test('选择工况窗口：复选框单元格不参与基线排版，勾选前后行高一致', () => {
  const source = readFileSync(new URL('../case-run-dialog.js', import.meta.url), 'utf8')
  const marker = 'const RUN_CASES_STYLES = `'
  const start = source.indexOf(marker)
  assert.ok(start >= 0, '缺少对话框样式块')
  const styles = source.slice(start + marker.length, source.indexOf('`', start + marker.length))
  assert.match(styles, /\.bio-case-run-cell-check \{[^}]*line-height:\s*0;/)
  assert.match(
    styles,
    /\.bio-case-run-cell-check \.bio-ui-checkbox \{[^}]*vertical-align:\s*middle;/,
  )
})
