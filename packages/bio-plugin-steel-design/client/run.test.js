/**
 * 「运行验算」范围超限确认（B-13 审计修订）：
 *  - 413 → api.ui.confirm 收到**选项对象**（不是字符串）→ 用户确认 → 带
 *    allowLarge:true 重试；
 *  - 用户拒绝 → 不重试；
 *  - 旧宿主 api.confirm(message) 兜底仍可用。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { runSteelDesign } from './panel.js'

const SUMMARY = Object.freeze({
  memberCount: 2,
  checkedMemberCount: 2,
  passedMemberCount: 2,
  failedMemberCount: 0,
  failedCheckEntryCount: 0,
  stationCount: 2,
  combinationCount: 1,
  checkCount: 2,
  passCount: 2,
  failCount: 0,
  skipCount: 0,
  outOfDomainCount: 0,
  maxDc: 0.5,
})

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function withBrowserGlobals(run) {
  const originalWindow = globalThis.window
  const originalFetch = globalThis.fetch
  const events = []
  globalThis.window = {
    dispatchEvent(event) {
      events.push(event)
      return true
    },
  }
  return { events, restore: () => {
    globalThis.window = originalWindow
    globalThis.fetch = originalFetch
  } }
}

test('B-13 audit: 413 后 api.ui.confirm 收到选项对象，确认后带 allowLarge 重试', async () => {
  const globals = withBrowserGlobals()
  const calls = []
  const confirms = []
  try {
    globalThis.fetch = async (url, init = {}) => {
      calls.push({
        url: String(url),
        body: typeof init.body === 'string' ? JSON.parse(init.body) : null,
      })
      if (calls.length === 1) {
        return jsonResponse(413, {
          ok: false,
          error: { code: 'steel-scope-too-large', message: '本次验算范围过大：请收窄范围。' },
        })
      }
      return jsonResponse(200, { ok: true, summary: SUMMARY, result: { summary: SUMMARY }, state: {} })
    }
    const api = {
      ui: {
        async confirm(options) {
          confirms.push(options)
          return true
        },
      },
      notify() {},
    }
    const outcome = await runSteelDesign(api, {
      progress: false,
      memberIds: [1],
      memberCount: 1,
    })
    assert.equal(outcome.ok, true)
    assert.deepEqual(outcome.summary, SUMMARY)
    assert.equal(confirms.length, 1)
    const options = confirms[0]
    assert.equal(typeof options, 'object', 'api.ui.confirm 的入参必须是对象')
    assert.match(options.message, /本次验算范围过大：请收窄范围。/)
    assert.match(options.message, /仍要显式全量运行吗/)
    assert.equal(options.id, 'bio-steel.run.allow-large')
    assert.equal(options.title, '全量运行确认')
    assert.equal(options.confirmLabel, '全量运行')
    assert.equal(options.cancelLabel, '取消')
    assert.equal(options.tone, 'danger')
    assert.equal(calls.length, 2, '用户确认后才重试')
    assert.equal(calls[1].body.allowLarge, true)
    assert.deepEqual(calls[1].body.memberIds, [1], '重试保留原范围')
  } finally {
    globals.restore()
  }
})

test('B-13 audit: 413 后用户拒绝，不重试并返回失败', async () => {
  const globals = withBrowserGlobals()
  const calls = []
  let confirmCalls = 0
  try {
    globalThis.fetch = async (url, init = {}) => {
      calls.push({ url: String(url), body: typeof init.body === 'string' ? JSON.parse(init.body) : null })
      return jsonResponse(413, {
        ok: false,
        error: { code: 'steel-scope-too-large', message: '本次验算范围过大：请收窄范围。' },
      })
    }
    const api = {
      ui: {
        async confirm() {
          confirmCalls += 1
          return false
        },
      },
      notify() {},
    }
    const outcome = await runSteelDesign(api, { progress: false })
    assert.equal(outcome.ok, false)
    assert.match(outcome.message, /钢结构验算失败/)
    assert.equal(confirmCalls, 1, '问过一次')
    assert.equal(calls.length, 1, '拒绝后不再发请求')
    assert.equal(calls[0].body.allowLarge, undefined)
  } finally {
    globals.restore()
  }
})

test('B-13 audit: 旧宿主 api.confirm(message) 兜底仍可确认全量重试', async () => {
  const globals = withBrowserGlobals()
  const calls = []
  const messages = []
  try {
    globalThis.fetch = async (url, init = {}) => {
      calls.push({ url: String(url), body: typeof init.body === 'string' ? JSON.parse(init.body) : null })
      if (calls.length === 1) {
        return jsonResponse(413, {
          ok: false,
          error: { code: 'steel-scope-too-large', message: '范围过大' },
        })
      }
      return jsonResponse(200, { ok: true, summary: SUMMARY, result: { summary: SUMMARY }, state: {} })
    }
    const api = {
      confirm(message) {
        messages.push(message)
        return true
      },
      notify() {},
    }
    const outcome = await runSteelDesign(api, { progress: false })
    assert.equal(outcome.ok, true)
    assert.equal(messages.length, 1)
    assert.equal(typeof messages[0], 'string')
    assert.equal(calls.length, 2)
    assert.equal(calls[1].body.allowLarge, true)
  } finally {
    globals.restore()
  }
})

test('runSteelDesign：memberIds 与 combinationNames 原样交给 /api/steel/run', async () => {
  const globals = withBrowserGlobals()
  const calls = []
  try {
    globalThis.fetch = async (url, init = {}) => {
      calls.push({
        url: String(url),
        body: typeof init.body === 'string' ? JSON.parse(init.body) : null,
      })
      return jsonResponse(200, {
        ok: true,
        summary: SUMMARY,
        result: { summary: SUMMARY },
        state: {},
      })
    }
    const api = { notify() {} }
    const outcome = await runSteelDesign(api, {
      progress: false,
      memberIds: [1],
      memberCount: 1,
      combinationNames: ['C1', 'C2'],
    })
    assert.equal(outcome.ok, true)
    assert.deepEqual(calls[0].body.memberIds, [1])
    assert.deepEqual(calls[0].body.combinationNames, ['C1', 'C2'])
  } finally {
    globals.restore()
  }
})

test('ADR-0079 A-27：存在失败构件时 notify 使用 warn 级别（不静默降成 info）', async () => {
  const globals = withBrowserGlobals()
  const notifications = []
  try {
    const failedSummary = { ...SUMMARY, passedMemberCount: 1, failedMemberCount: 1, failCount: 1 }
    globalThis.fetch = async () =>
      jsonResponse(200, { ok: true, summary: failedSummary, result: { summary: failedSummary }, state: {} })
    const api = {
      notify(message, tone) {
        notifications.push({ message, tone })
      },
    }
    const outcome = await runSteelDesign(api, { progress: false })
    assert.equal(outcome.ok, true)
    assert.equal(notifications[0]?.tone, 'warn')
  } finally {
    globals.restore()
  }
})
