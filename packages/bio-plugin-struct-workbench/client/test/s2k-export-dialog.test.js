/**
 * 「导出 SAP2000 (.s2k)」对话框的**决策点**测试（P7.18，ADR-0055）。
 *
 * 分两层：
 *
 *  - 纯函数：表单 → 请求体（单位白名单）、响应 → 提示数字；
 *  - DOM 流程（`dom-stub.js`）：默认单位 → 点击导出 → 客户端收到 payload →
 *    下载回调拿到 UTF-8 文本字节；服务端拒绝时显示原文且不下载、不关窗；
 *    锁定态仍可导出（只读命令）。
 *
 * 服务端语义在 `examples/bio-demo-web/src/s2k-export.test.ts` 里测；这里只验
 * "界面把单位原样发出去、把服务端的失败原文显示出来、成功时下载的是文本"。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { translate } from '@building-in-one/bio-i18n'

import {
  S2K_EXPORT_DIALOG_ID,
  buildS2kExportPayload,
  defaultS2kExportForm,
  openS2kExportDialog,
  s2kExportSummaryOf,
} from '../s2k-export-dialog.js'
import { collectElements, createStubDocument } from './dom-stub.js'

const t = (key, values) => translate('zh-CN', key, values)

/* ───────────────────────────── 纯函数 ───────────────────────────── */

test('默认表单：单位 m', () => {
  assert.deepEqual(defaultS2kExportForm(), { units: 'm' })
})

test('buildS2kExportPayload：m / mm 原样映射；非法单位给出可读错误', () => {
  assert.deepEqual(buildS2kExportPayload({ units: 'm' }), { ok: true, payload: { units: 'm' } })
  assert.deepEqual(buildS2kExportPayload({ units: 'mm' }), { ok: true, payload: { units: 'mm' } })
  // 缺省按 m（与服务端默认一致）。
  assert.deepEqual(buildS2kExportPayload({}), { ok: true, payload: { units: 'm' } })

  const invalid = buildS2kExportPayload({ units: 'ft' })
  assert.equal(invalid.ok, false)
  assert.equal(invalid.field, 'units')
  assert.match(invalid.message, /ft/)
})

test('s2kExportSummaryOf：用 stats / skipped 给出提示数字，畸形字段按 0', () => {
  assert.deepEqual(
    s2kExportSummaryOf({
      filename: '门式刚架.s2k',
      bytes: 2048,
      stats: { members: 10, frames: 9, areas: 1 },
      skipped: [{ code: 'member-solid-not-exported', count: 2 }, { code: 'link-not-exported', count: 1 }],
      warnings: [{ code: 'a' }, { code: 'b' }],
    }),
    { name: '门式刚架.s2k', bytes: 2048, members: 10, frames: 9, areas: 1, skipped: 3, warnings: 2 },
  )
  assert.deepEqual(s2kExportSummaryOf(null), {
    name: '',
    bytes: 0,
    members: 0,
    frames: 0,
    areas: 0,
    skipped: 0,
    warnings: 0,
  })
})

/* ───────────────────────────── DOM ───────────────────────────── */

const DEFAULT_TEXT = [
  'File 门式刚架.s2k was saved on export by BiO (P7.18 s2k export)',
  '',
  'TABLE:  "PROGRAM CONTROL"',
  '   ProgramName=SAP2000   Version=23.0.0   CurrUnits="N, m, C"',
  '',
].join('\n')

function createHarness({ exportResult, locked = false, sink } = {}) {
  const doc = createStubDocument()
  let handle = null
  const openOptions = []
  const api = {
    openDialog(options) {
      openOptions.push(options)
      const root = doc.createElement('div')
      const body = doc.createElement('div')
      const footer = doc.createElement('div')
      root.append(body, footer)
      handle = {
        body,
        footer,
        root,
        close() {
          options.onClose?.()
        },
      }
      return handle
    },
    notify() {},
  }
  const calls = []
  const notifications = []
  const defaultResult = {
    ok: true,
    format: 's2k',
    filename: '门式刚架.s2k',
    text: DEFAULT_TEXT,
    bytes: Buffer.byteLength(DEFAULT_TEXT, 'utf8'),
    stats: { members: 10, frames: 9, areas: 1, tables: 19, rows: 60 },
    warnings: [{ code: 'section-sd-fallback', message: 'x' }],
    skipped: [{ code: 'member-solid-not-exported', count: 1, reason: '体块不导出', examples: [] }],
    notes: [],
  }
  const client = {
    async exportS2k(payload) {
      calls.push(payload)
      return exportResult ?? defaultResult
    },
  }
  const store = { state: { locked } }
  const downloads = []
  const download = (options) => downloads.push(options)
  const done = openS2kExportDialog({
    api,
    client,
    store,
    t,
    notify: (message, kind) => notifications.push({ message, kind }),
    download,
    formatIssues: (issues) => (Array.isArray(issues) ? issues.map((issue) => issue.message).join('；') : ''),
    ...(sink === undefined ? {} : { sink }),
  })
  return { doc, handle: () => handle, openOptions, calls, downloads, notifications, done }
}

const byRole = (root, role) => collectElements(root, (element) => element.dataset?.role === role)
const byAction = (root, action) =>
  collectElements(root, (element) => element.dataset?.s2kExportAction === action)

async function flush(times = 12) {
  for (let index = 0; index < times; index += 1) {
    await new Promise((resolve) => setImmediate(resolve))
  }
}

test('对话框：默认单位 m、只读说明常驻、锁定提示默认隐藏', async () => {
  const harness = createHarness()
  await flush(1)
  assert.equal(harness.openOptions[0].id, S2K_EXPORT_DIALOG_ID)
  const body = harness.handle().root // P155：动作在 footer，检索用整窗 root
  assert.equal(byRole(body, 's2k-export-units')[0].value, 'm')
  assert.match(byRole(body, 's2k-export-excluded')[0].textContent, /只导荷面/)
  assert.match(byRole(body, 's2k-export-excluded')[0].textContent, /变截面/)
  assert.equal(byRole(body, 's2k-export-locked')[0].hidden, true)
  assert.equal(byRole(body, 's2k-export-error')[0].hidden, true)

  byAction(body, 's2k-export-cancel')[0].dispatch('click')
  const result = await harness.done
  assert.equal(result.exported, false)
  assert.equal(result.cancelled, true)
})

test('对话框：导出 m → 客户端收到 {units:m}，下载拿到 UTF-8 文本字节并播报成功', async () => {
  const harness = createHarness()
  await flush(1)
  const body = harness.handle().root // P155：动作在 footer，检索用整窗 root
  byAction(body, 's2k-export-confirm')[0].dispatch('click')
  await flush()

  assert.deepEqual(harness.calls, [{ units: 'm' }])
  assert.equal(harness.downloads.length, 1)
  const download = harness.downloads[0]
  assert.equal(download.fileName, '门式刚架.s2k')
  assert.equal(download.mime, 'text/plain;charset=utf-8')
  assert.equal(new TextDecoder().decode(download.bytes), DEFAULT_TEXT)
  assert.ok(download.blob instanceof Blob)
  assert.equal(download.blob.type, 'text/plain;charset=utf-8')

  assert.equal(harness.notifications.length, 1)
  assert.equal(harness.notifications[0].kind, 'info')
  assert.match(harness.notifications[0].message, /10 个构件/)
  assert.match(harness.notifications[0].message, /跳过 1 项/)

  const result = await harness.done
  assert.equal(result.exported, true)
  assert.equal(result.response.filename, '门式刚架.s2k')
})

test('对话框：单位切到 mm 后按 mm 发请求（payload 原样）', async () => {
  const harness = createHarness()
  await flush(1)
  const body = harness.handle().root // P155：动作在 footer，检索用整窗 root
  byRole(body, 's2k-export-units')[0].value = 'mm'
  byAction(body, 's2k-export-confirm')[0].dispatch('click')
  await flush()
  assert.deepEqual(harness.calls, [{ units: 'mm' }])
  const result = await harness.done
  assert.equal(result.exported, true)
})

test('对话框：服务端拒绝 → 显示原文 / issues / skipped 原因，不下载、不关窗', async () => {
  const harness = createHarness({
    exportResult: {
      ok: false,
      status: 422,
      message: '当前模型没有可导出的框架 / 面构件',
      issues: [{ code: 's2k-nothing-to-export', message: '请先建构件' }],
      skipped: [{ code: 'member-solid-not-exported', reason: '体块不导出', count: 1 }],
    },
  })
  await flush(1)
  const body = harness.handle().root // P155：动作在 footer，检索用整窗 root
  byAction(body, 's2k-export-confirm')[0].dispatch('click')
  await flush()

  const error = byRole(body, 's2k-export-error')[0]
  assert.equal(error.hidden, false)
  assert.match(error.textContent, /没有可导出的框架/)
  assert.match(error.textContent, /请先建构件/)
  assert.match(error.textContent, /体块不导出/)
  assert.equal(harness.downloads.length, 0)
  assert.equal(harness.notifications.length, 0)

  // 对话框仍在：再次点击应重新发请求。
  byAction(body, 's2k-export-confirm')[0].dispatch('click')
  await flush()
  assert.equal(harness.calls.length, 2)
  byAction(body, 's2k-export-cancel')[0].dispatch('click')
  const result = await harness.done
  assert.equal(result.exported, false)
})

test('对话框：锁定态不禁用导出（只读命令），并显示锁定说明', async () => {
  const harness = createHarness({ locked: true })
  await flush(1)
  const body = harness.handle().root // P155：动作在 footer，检索用整窗 root
  const confirm = byAction(body, 's2k-export-confirm')[0]
  // 原生 button 的 disabled 缺省是 false；替身不初始化这个属性，只断言"没被禁用"。
  assert.notEqual(confirm.disabled, true)
  const notice = byRole(body, 's2k-export-locked')[0]
  assert.equal(notice.hidden, false)
  assert.match(notice.textContent, /模型已锁定/)
  assert.match(notice.textContent, /仍可导出/)

  confirm.dispatch('click')
  await flush()
  const result = await harness.done
  assert.equal(result.exported, true)
})

test('对话框：宿主没有对话框 / 客户端没有 exportS2k → available=false（不假装打开）', async () => {
  const noDialog = await openS2kExportDialog({ api: {}, client: { exportS2k() {} }, store: { state: {} } })
  assert.deepEqual(noDialog, { exported: false, available: false })
  const noClient = await openS2kExportDialog({
    api: { openDialog() {} },
    client: {},
    store: { state: {} },
  })
  assert.deepEqual(noClient, { exported: false, available: false })
})

test('对话框：下载函数抛错时不把导出说成成功（不关窗、给出原因）', async () => {
  const doc = createStubDocument()
  let handle = null
  const api = {
    openDialog(options) {
      const root = doc.createElement('div')
      const body = doc.createElement('div')
      const footer = doc.createElement('div')
      root.append(body, footer)
      handle = {
        body,
        footer,
        root,
        close() {
          options.onClose?.()
        },
      }
      return handle
    },
    notify() {},
  }
  const done = openS2kExportDialog({
    api,
    client: {
      async exportS2k() {
        return { ok: true, filename: 'x.s2k', text: 'TABLE:  "PROGRAM CONTROL"\n', bytes: 29, stats: { members: 1 } }
      },
    },
    store: { state: {} },
    t,
    download: () => {
      throw new Error('浏览器拒绝下载')
    },
  })
  await flush(1)
  byAction(handle.root, 's2k-export-confirm')[0].dispatch('click')
  await flush()
  assert.match(byRole(handle.body, 's2k-export-error')[0].textContent, /下载失败/)
  byAction(handle.root, 's2k-export-cancel')[0].dispatch('click')
  const result = await done
  assert.equal(result.exported, false)
})

test('对话框：成功响应缺少 text 时报可读错误，不下载', async () => {
  const harness = createHarness({
    exportResult: { ok: true, filename: 'x.s2k', text: '', bytes: 0, stats: {} },
  })
  await flush(1)
  const body = harness.handle().root // P155：动作在 footer，检索用整窗 root
  byAction(body, 's2k-export-confirm')[0].dispatch('click')
  await flush()
  assert.match(byRole(body, 's2k-export-error')[0].textContent, /缺少 text/)
  assert.equal(harness.downloads.length, 0)
  byAction(body, 's2k-export-cancel')[0].dispatch('click')
  await harness.done
})


test('对话框（M1）：带 sink=path 时把 sink 原样放进请求体，成功后 toast 报已保存到 <path>', async () => {
  const saved = {
    ok: true,
    filename: '门式刚架.s2k',
    text: DEFAULT_TEXT,
    bytes: Buffer.byteLength(DEFAULT_TEXT, 'utf8'),
    savedPath: '/tmp/roots/out/门式刚架.s2k',
    stats: { members: 10, frames: 9, areas: 1, tables: 19, rows: 60 },
    warnings: [],
    skipped: [],
  }
  const harness = createHarness({
    exportResult: saved,
    sink: { kind: 'path', path: '/tmp/roots/out/门式刚架.s2k' },
  })
  await flush(1)
  const body = harness.handle().root
  collectElements(body, (element) => element.dataset?.s2kExportAction === 's2k-export-confirm')[0].dispatch('click')
  const result = await harness.done
  assert.equal(result.exported, true)
  assert.deepEqual(harness.calls[0].sink, { kind: 'path', path: '/tmp/roots/out/门式刚架.s2k' })
  assert.equal(harness.downloads.length, 0, '服务端已写盘，客户端不下载')
  assert.ok(
    harness.notifications.some((entry) => entry.message.includes('已保存到 /tmp/roots/out/门式刚架.s2k')),
    JSON.stringify(harness.notifications),
  )
})
