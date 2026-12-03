/**
 * 模型锁提示的**一次性回执**契约 + 视口接线断言。
 *
 * 背景（2026-12 用户反馈）：锁定态下按 Delete 会一直被
 * 「模型已锁定：解锁后才能删除…」挡住——旧实现把它写进 `.bio-vprompt`
 * 常驻提示条，命令态不收就一直挂着。用户要求改成顶部 toast，约 3 秒消失，
 * 重复触发只重置计时、不叠加。
 *
 * toast 的 DOM/淡出在 `bio-viewport`，Node 里拿不到；所以把"到点收起、重置
 * 计时、不误收新消息"这三条决策放进 `lock-notice.js`，用假 timer 钉住，
 * 不依赖真实等待。视口入口用源码断言（`viewport.js` 依赖 three/DOM，
 * 与 `controls.test.js` / `draw-hint.test.js` 同一种做法）。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { LOCK_NOTICE_MS, createLockNotice } from './lock-notice.js'

const CLIENTS = dirname(fileURLToPath(import.meta.url))

/** 假计时器：`advance(ms)` 执行到期回调；`log` 记录 set/clear。 */
function createFakeTimers() {
  let now = 0
  let nextId = 1
  const jobs = new Map()
  const log = []
  return {
    setTimeout(callback, delay) {
      const id = nextId++
      jobs.set(id, { id, at: now + delay, callback })
      log.push(`set:${delay}`)
      return id
    },
    clearTimeout(id) {
      log.push(`clear:${String(id)}`)
      jobs.delete(Number(id))
    },
    advance(ms) {
      const target = now + ms
      for (;;) {
        let next = null
        for (const job of jobs.values()) {
          if (job.at > target) continue
          if (next === null || job.at < next.at) next = job
        }
        if (next === null) break
        jobs.delete(next.id)
        now = next.at
        next.callback()
      }
      now = target
    },
    get pending() {
      return jobs.size
    },
  }
}

/** 记录 show/hide 的 toast 替身。 */
function createToastSpy() {
  const calls = []
  let text = ''
  return {
    calls,
    show(message, tone) {
      calls.push({ kind: 'show', message, tone })
      text = message
      return true
    },
    hide() {
      calls.push({ kind: 'hide' })
      text = ''
    },
    currentText() {
      return text
    },
    replace(nextText) {
      text = nextText
    },
  }
}

test('createLockNotice：缺少 show/hide 直接报可操作错误', () => {
  assert.throws(() => createLockNotice(), /show/)
  assert.throws(() => createLockNotice({ show: () => {} }), /hide/)
})

test('锁定提示：出现后 3 秒自动消失（不依赖真实等待）', () => {
  const timers = createFakeTimers()
  const toast = createToastSpy()
  const notice = createLockNotice({
    show: toast.show,
    hide: toast.hide,
    currentText: toast.currentText,
    timers,
  })

  assert.equal(LOCK_NOTICE_MS, 3000)
  assert.equal(notice('模型已锁定：解锁后才能删除'), true)
  assert.deepEqual(toast.calls, [
    { kind: 'show', message: '模型已锁定：解锁后才能删除', tone: 'warn' },
  ])

  timers.advance(2999)
  assert.deepEqual(toast.calls.map((call) => call.kind), ['show'], '不到 3s 不能收')
  timers.advance(1)
  assert.deepEqual(toast.calls.map((call) => call.kind), ['show', 'hide'], '3s 到点收起')
  assert.equal(timers.pending, 0, '到点后没有残留计时器（不会长期驻留）')
})

test('锁定提示：重复触发重置 3 秒计时，不叠加、不延长驻留', () => {
  const timers = createFakeTimers()
  const toast = createToastSpy()
  const notice = createLockNotice({
    show: toast.show,
    hide: toast.hide,
    currentText: toast.currentText,
    timers,
  })

  notice('模型已锁定：解锁后才能删除')
  timers.advance(2000)
  notice('模型已锁定：解锁后才能删除')
  // 第一次的 3s 若没被重置，这里已经到点；断言它没有收。
  timers.advance(2999)
  assert.equal(toast.calls.filter((call) => call.kind === 'hide').length, 0, '重置后重新计满 3s')
  timers.advance(1)
  assert.equal(toast.calls.filter((call) => call.kind === 'hide').length, 1, '只收一次')
  assert.equal(timers.pending, 0, '旧计时器已被 clear，不存在叠加')
})

test('锁定提示：3s 内被更新的 toast 顶替时不误收别人的消息', () => {
  const timers = createFakeTimers()
  const toast = createToastSpy()
  const notice = createLockNotice({
    show: toast.show,
    hide: toast.hide,
    currentText: toast.currentText,
    timers,
  })

  notice('模型已锁定：解锁后才能删除')
  timers.advance(1000)
  toast.replace('已删除 2 个构件（含 1 处引用）')
  timers.advance(2000)
  assert.equal(toast.calls.filter((call) => call.kind === 'hide').length, 0, '新消息不能被旧计时收掉')
  assert.equal(timers.pending, 0, '计时器已自然到期')
})

test('锁定提示：空串/非字符串忽略，cancel 可主动撤掉计时', () => {
  const timers = createFakeTimers()
  const toast = createToastSpy()
  const notice = createLockNotice({
    show: toast.show,
    hide: toast.hide,
    currentText: toast.currentText,
    timers,
  })

  assert.equal(notice(''), false)
  assert.equal(notice(null), false)
  assert.equal(toast.calls.length, 0)
  assert.equal(timers.pending, 0)

  notice('模型已锁定：解锁后才能删除')
  notice.cancel()
  assert.equal(timers.pending, 0)
  timers.advance(10_000)
  assert.equal(toast.calls.filter((call) => call.kind === 'hide').length, 0)
})

/* ─────────────────────── 视口接线（源码断言） ─────────────────────── */

function sourceBlock(source, startMarker, endMarker) {
  const start = source.indexOf(startMarker)
  assert.notEqual(start, -1, `viewport.js 里找不到：${startMarker}`)
  const end = source.indexOf(endMarker, start + startMarker.length)
  assert.notEqual(end, -1, `viewport.js 里找不到块结束标记：${endMarker}`)
  return source.slice(start, end)
}

test('viewport.js：锁定提示只走 lockNotice，不写常驻提示条', () => {
  const source = readFileSync(join(CLIENTS, 'viewport.js'), 'utf8')
  const reportLocked = sourceBlock(
    source,
    'const reportLocked = (action) => {',
    'let boxSelection = null',
  )
  assert.match(reportLocked, /lockNotice\(blockedViewportNotice\(action\)\)/)
  assert.doesNotMatch(reportLocked, /prompt\.error/, '锁定提示不能写常驻提示条')
  assert.doesNotMatch(reportLocked, /showToast\([^)]*'error'\)/, '锁定提示走 warn 一次性 toast')
})

test('viewport.js：Delete 键与右键菜单都跳过确认（静默级联），确认框已删除', () => {
  const source = readFileSync(join(CLIENTS, 'viewport.js'), 'utf8')
  const deleteKey = sourceBlock(
    source,
    'const deleteCurrentSelection = async () => {',
    'const runSelectionAction = async (action) => {',
  )
  const menuAction = sourceBlock(
    source,
    'const runSelectionAction = async (action) => {',
    '    /**',
  )
  assert.equal(
    (deleteKey.match(/skipConfirm: true/g) ?? []).length,
    2,
    'Delete 键的构件与板墙两条路径都跳过确认',
  )
  assert.equal(
    (menuAction.match(/skipConfirm: true/g) ?? []).length,
    2,
    '右键菜单的构件与板墙两条路径也跳过确认',
  )
  assert.doesNotMatch(source, /confirmDeleteWithReferences/, '确认框实现应已删除，不保留死代码')
})
