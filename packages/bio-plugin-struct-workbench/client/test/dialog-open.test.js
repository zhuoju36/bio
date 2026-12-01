/**
 * P325：对话框统一走平台壳（`api.openDialogShell`）的契约测试。
 *
 * 结构工作台有 20 来个对话框，迁移不能靠"一个一个看起来对"：这里锁住
 * 三件事——
 *
 *  1. 入口（`dialog-open.js`）的优先级与退化：有壳走壳、只有旧窗口走旧窗口、
 *     都没有时明确失败（不静默当成"用户取消"）；
 *  2. 一个真实对话框（解锁确认）在**只提供壳**的宿主上能打开、能完成——
 *     证明调用点的 `handle.body / footer / close` 在壳句柄上同样成立；
 *  3. 迁移是全量的：结构工作台里已经没有直接 `api.openDialog(` 的调用点
 *     （否则新对话框会悄悄绕过壳，尺寸/错误条又分叉）。
 */

import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { canOpenDialog, openWorkbenchDialog } from '../dialog-open.js'
import { UNLOCK_DIALOG_ID, openUnlockDialog } from '../unlock-dialog.js'

import { createStubDocument, findByClass } from './dom-stub.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const CLIENT_DIR = resolve(HERE, '..')

/** 平台壳替身：只实现壳契约里对话框用到的成员（不 import bio-ui）。 */
function createShellHost(doc) {
  const opened = []
  function openDialogShell(options) {
    const root = doc.createElement('div')
    const body = doc.createElement('div')
    const footer = doc.createElement('footer')
    let closed = false
    const handle = {
      root,
      body,
      footer,
      setTitleSuffix() {},
      setError() {},
      close() {
        if (closed) return
        closed = true
        options.onClose?.()
      },
    }
    opened.push({ options, handle, root, body, footer, isClosed: () => closed })
    return handle
  }
  return { openDialogShell, opened, last: () => opened[opened.length - 1] }
}

test('入口：有壳走壳，只有旧窗口时退回旧窗口', () => {
  const calls = []
  const shellOnly = {
    openDialogShell(options) {
      calls.push(['shell', options.id])
      return { root: {}, body: {}, footer: {} }
    },
  }
  assert.equal(canOpenDialog(shellOnly), true)
  openWorkbenchDialog(shellOnly, { id: 'a', title: 'A' })
  assert.deepEqual(calls, [['shell', 'a']])

  const legacyOnly = {
    openDialog(options) {
      calls.push(['legacy', options.id])
      return { root: {}, body: {}, footer: {} }
    },
  }
  assert.equal(canOpenDialog(legacyOnly), true)
  openWorkbenchDialog(legacyOnly, { id: 'b', title: 'B' })
  assert.deepEqual(calls, [
    ['shell', 'a'],
    ['legacy', 'b'],
  ])
})

test('入口：两种能力都没有时明确失败，不静默当成取消', () => {
  for (const api of [null, undefined, {}, { openDialog: 42 }]) {
    assert.equal(canOpenDialog(api), false)
    assert.throws(
      () => openWorkbenchDialog(api, { id: 'x', title: 'X' }),
      /没有对话框能力/,
      '缺能力时必须抛可操作错误',
    )
  }
})

test('真实对话框：只给壳也能打开并完成（解锁确认）', async () => {
  const doc = createStubDocument()
  const host = createShellHost(doc)
  const api = { openDialogShell: host.openDialogShell }

  const pending = openUnlockDialog(api, {
    result: { cases: { '恒载': {}, '活载': {} } },
  })

  const opened = host.last()
  assert.ok(opened, '应通过壳打开窗口')
  assert.equal(opened.options.id, UNLOCK_DIALOG_ID)
  assert.ok(
    typeof opened.options.title === 'string' && opened.options.title !== '',
    '标题由壳渲染（具体文案随语言）',
  )
  assert.equal(opened.options.size, 'standard', '尺寸走档位而不是散落的 px')

  // 正文进 handle.body、页脚进 handle.footer：壳句柄与旧句柄同形。
  const content = findByClass(opened.body, 'bio-unlock-content')
  assert.equal(content.length, 1, '正文挂在 handle.body 上')
  const confirm = findByClass(opened.footer, 'bio-unlock-confirm')
  assert.equal(confirm.length, 1, '页脚按钮挂在 handle.footer 上')

  confirm[0].dispatch('click')
  const outcome = await pending
  assert.deepEqual(outcome, { available: true, confirmed: true })
  assert.equal(opened.isClosed(), true, '确认后关窗（走壳的 close）')
})

test('迁移覆盖：结构工作台客户端没有直接 api.openDialog( 调用', () => {
  const offenders = []
  for (const name of readdirSync(CLIENT_DIR)) {
    if (!name.endsWith('.js') || name === 'dialog-open.js' || name === 'messages.js') continue
    const text = readFileSync(join(CLIENT_DIR, name), 'utf8')
    // 允许文档注释里提到，但不允许真的调用（`api.openDialog(` 后跟参数）。
    const lines = text.split('\n')
    for (const [index, line] of lines.entries()) {
      if (/api\??\.openDialog\s*\(/.test(line) && !line.trim().startsWith('*')) {
        offenders.push(`${name}:${index + 1}: ${line.trim()}`)
      }
    }
  }
  assert.deepEqual(offenders, [], `仍有对话框绕过统一壳：\n${offenders.join('\n')}`)
})

test('迁移覆盖：每个对话框文件都经 dialog-open.js 打开', () => {
  // 打开对话框的文件必须 import 入口；只做守卫（不打开）的文件不算。
  const files = readdirSync(CLIENT_DIR).filter(
    (name) => name.endsWith('.js') && name !== 'dialog-open.js',
  )
  const missing = []
  for (const name of files) {
    const text = readFileSync(join(CLIENT_DIR, name), 'utf8')
    const opens = /openWorkbenchDialog\(/.test(text)
    if (!opens) continue
    if (!/from '\.\/dialog-open\.js'/.test(text)) missing.push(name)
  }
  assert.deepEqual(missing, [], `通过 helper 打开但没 import：${missing.join(', ')}`)
})
