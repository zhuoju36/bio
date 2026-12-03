/**
 * 「导入 SAP2000 (.s2k)」对话框的**决策点**测试（P7.17，ADR-0053）。
 *
 * 分两层：
 *
 *  - 纯函数：文件读取（扩展名 / 空文件 / 64 MB 预检）、报告 → 可读行；
 *  - DOM 流程（`dom-stub.js`）：选文件 → 自动预览 → 显示计数 / 警告 / 未导入
 *    类别 → 确认导入（整份替换，无撤销步）；锁定态只禁用确认、预览照常。
 *
 * 服务端替身在这里只验证"界面把文件原样发出去、把服务端的报告显示出来"；
 * 解析 / 映射 / 替换语义在 `examples/bio-demo-web/src/s2k-import.test.ts` 里测。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { translate } from '@building-in-one/bio-i18n'

import {
  S2K_IMPORT_DIALOG_ID,
  S2K_MAX_BYTES,
  formatBytes,
  openS2kImportDialog,
  readS2kFile,
  reportLines,
} from '../s2k-import-dialog.js'
import { collectElements, createStubDocument } from './dom-stub.js'

const zh = (key, values) => translate('zh-CN', key, values)

/* ───────────────────────────── 纯函数 ───────────────────────────── */

test('formatBytes：B / KB / MB 三档，非法值给破折号', () => {
  assert.equal(formatBytes(512), '512 B')
  assert.equal(formatBytes(2048), '2.0 KB')
  assert.equal(formatBytes(35 * 1024 * 1024), '35.0 MB')
  assert.equal(formatBytes(Number.NaN), '—')
})

test('readS2kFile：读字节 + base64 + 名称；扩展名 / 空文件 / 超限都可读失败', async () => {
  const text = 'File demo.s2k was saved on 1/1/24\n\nTABLE:  "PROGRAM CONTROL"\n   CurrUnits="N, mm, C"\n'
  const bytes = new TextEncoder().encode(text)
  const read = await readS2kFile({ name: 'demo.s2k', arrayBuffer: async () => bytes })
  assert.equal(read.name, 'demo.s2k')
  assert.equal(read.bytes, bytes.byteLength)
  assert.equal(Buffer.from(read.dataBase64, 'base64').toString('utf8'), text)

  await assert.rejects(
    readS2kFile({ name: 'demo.dxf', arrayBuffer: async () => bytes }),
    /不是 \.s2k/,
  )
  await assert.rejects(
    readS2kFile({ name: 'demo.s2k', arrayBuffer: async () => new Uint8Array(0) }),
    /空文件/,
  )
  const oversized = { byteLength: S2K_MAX_BYTES + 1 }
  const big = {
    name: 'big.s2k',
    arrayBuffer: async () =>
      new Proxy(new Uint8Array(0), {
        get: (target, property) =>
          property === 'byteLength' ? oversized.byteLength : Reflect.get(target, property),
      }),
  }
  await assert.rejects(readS2kFile(big), /过大/)
  await assert.rejects(readS2kFile(null), /无法读取/)
})

test('reportLines：计数 / 单位 / 范围 / 来源 / 表 / 警告 / 未导入 / 说明都成为可读行', () => {
  const lines = reportLines(reportOf())
  assert.match(lines.summary, /节点 5762/)
  assert.match(lines.summary, /框架 17392/)
  assert.match(lines.summary, /面 8083/)
  assert.match(lines.summary, /荷载 803/)
  assert.match(lines.units, /N, mm, C/)
  assert.match(lines.bbox, /10\.0 × 20\.0 × 30\.0/)
  assert.match(lines.source, /SAP2000 23\.0\.0/)
  assert.match(lines.tables, /共 87 张，读取 1 张；缺少：无/)
  assert.deepEqual(
    lines.warnings.map((warning) => warning.code),
    ['surface-thickness-tiny'],
  )
  assert.equal(lines.skipped.length, 1)
  assert.equal(lines.skipped[0].count, 18)
  assert.equal(lines.skipped[0].examples[0], 'D')
  assert.equal(lines.notes[0], '文档一律 SI')
})

test('reportLines：畸形报告不抛异常（缺字段 / null / 非数组）', () => {
  for (const report of [null, {}, { counts: null, tables: 7, warnings: 'x', skipped: [null, 3] }]) {
    const lines = reportLines(report)
    assert.equal(typeof lines.summary, 'string')
    assert.ok(Array.isArray(lines.warnings))
    assert.ok(Array.isArray(lines.skipped))
  }
})

/* ───────────────────────────── DOM 流程 ───────────────────────────── */

function reportOf(overrides = {}) {
  return {
    source: { program: 'SAP2000', version: '23.0.0', file: 'C:\\models\\shantou.s2k' },
    units: 'N, mm, C',
    counts: {
      joints: 5762,
      frames: 17392,
      areas: 8083,
      members: 25475,
      materials: 13,
      frameSections: 82,
      surfaceSections: 5,
      supports: 48,
      patterns: 6,
      loads: 803,
      groups: 16,
    },
    bbox: { min: [0, 0, 0], max: [10, 20, 30] },
    tables: { total: 87, used: ['JOINT COORDINATES'], missing: [] },
    warnings: [{ code: 'surface-thickness-tiny', message: '面截面厚度异常小' }],
    skipped: [
      {
        code: 'load-case-not-imported',
        count: 18,
        reason: '工况本期不导入',
        examples: ['D'],
      },
    ],
    notes: ['文档一律 SI'],
    ...overrides,
  }
}

const FILE = {
  name: 'demo.s2k',
  arrayBuffer: async () => new TextEncoder().encode('File demo.s2k was saved on 1/1/24\n'),
}

function createHarness({ locked = false, applyResponse = undefined } = {}) {
  const doc = createStubDocument()
  const openOptions = []
  let onClose = null
  const dialogRoot = doc.createElement('div')
  const dialogBody = doc.createElement('div')
  const dialogFooter = doc.createElement('div')
  dialogRoot.append(dialogBody, dialogFooter)
  const handle = {
    body: dialogBody,
    footer: dialogFooter,
    root: dialogRoot,
    close() {
      if (typeof onClose === 'function') onClose()
    },
  }
  const notifications = []
  const api = {
    openDialog(options) {
      openOptions.push(options)
      onClose = options.onClose
      return handle
    },
    notify(message, kind = 'info') {
      notifications.push({ message, kind })
    },
  }
  const calls = []
  const client = {
    async importS2k(payload) {
      calls.push(payload)
      if (applyResponse !== undefined && payload.action === 'apply') return applyResponse
      if (payload.action === 'preview') {
        return { ok: true, action: 'preview', report: reportOf(), issues: [] }
      }
      return {
        ok: true,
        action: 'apply',
        report: reportOf(),
        applied: {
          guid: 'GUID-NEW',
          name: 'shantou',
          members: 25475,
          frameSections: 82,
          surfaceSections: 5,
          materials: 13,
          membersBefore: 1,
        },
        session: { undo: 'one-step', reason: '整份替换，记一步撤销', history: 'kept' },
        issues: [],
      }
    },
  }
  const store = { state: { locked, document: { guid: 'GUID-OLD' } } }
  return { api, client, store, handle, calls, openOptions, notifications }
}

const byRole = (root, role) => collectElements(root, (element) => element.dataset?.role === role)
const byAction = (root, action) =>
  collectElements(root, (element) => element.dataset?.s2kAction === action)

async function waitFor(predicate, label, timeoutMs = 2000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error(`等待超时：${label}`)
}

test('对话框：选文件后自动预览，显示计数 / 单位 / 未导入类别，确认后返回 applied', async () => {
  const { api, client, store, handle, calls, openOptions } = createHarness()
  const done = openS2kImportDialog({ api, client, store, formatIssues: () => '' })
  assert.equal(openOptions.length, 1)
  assert.equal(openOptions[0].id, S2K_IMPORT_DIALOG_ID)

  // 顶部常驻"整份替换"警告（不是选完文件才说）。
  const warning = collectElements(handle.body, (element) => element.className === 'bio-s2k-warning')[0]
  assert.ok(warning !== undefined)
  assert.match(warning.textContent, /整份替换/)
  assert.match(warning.textContent, /Ctrl\+Z 一步回到导入前/)

  const fileInput = byRole(handle.body, 's2k-file')[0]
  assert.ok(fileInput !== undefined)
  assert.equal(byAction(handle.root, 's2k-confirm')[0].disabled, true, '选文件前不能确认')

  fileInput.files = [FILE]
  fileInput.dispatch('change')
  await waitFor(() => byAction(handle.root, 's2k-confirm')[0].disabled === false, '自动预览完成')

  assert.equal(calls.length, 1)
  assert.equal(calls[0].action, 'preview')
  assert.equal(calls[0].file.name, 'demo.s2k')
  assert.ok(typeof calls[0].file.dataBase64 === 'string' && calls[0].file.dataBase64.length > 0)

  const report = byRole(handle.body, 's2k-report')[0]
  assert.match(report.textContent, /节点 5762/)
  assert.match(report.textContent, /单位：N, mm, C/)
  assert.match(report.textContent, /面截面厚度异常小/)
  assert.match(report.textContent, /工况本期不导入/)
  assert.match(report.textContent, /示例：D/)

  byAction(handle.root, 's2k-confirm')[0].dispatch('click')
  const result = await done
  assert.equal(result.imported, true)
  assert.equal(result.available, true)
  assert.equal(result.applied.members, 25475)
  assert.equal(calls.at(-1).action, 'apply')
  assert.equal(result.session.undo, 'one-step')
})

test('对话框：锁定态可预览、确认禁用并说明解锁路径', async () => {
  const { api, client, store, handle, calls } = createHarness({ locked: true })
  const done = openS2kImportDialog({ api, client, store, formatIssues: () => '' })
  const lockedNotice = byRole(handle.body, 's2k-locked')[0]
  assert.equal(lockedNotice.hidden, false)
  assert.match(lockedNotice.textContent, /已锁定/)
  assert.equal(byAction(handle.root, 's2k-confirm')[0].disabled, true)

  const fileInput = byRole(handle.body, 's2k-file')[0]
  fileInput.files = [FILE]
  fileInput.dispatch('change')
  await waitFor(() => calls.length === 1 && byAction(handle.root, 's2k-preview')[0].disabled === false, '预览完成')
  assert.equal(byAction(handle.root, 's2k-confirm')[0].disabled, true, '锁定态确认始终禁用')

  byAction(handle.root, 's2k-cancel')[0].dispatch('click')
  const result = await done
  assert.equal(result.imported, false)
})

test('对话框：apply 失败显示服务端原文，不关窗', async () => {
  const { api, client, store, handle } = createHarness({
    applyResponse: { ok: false, status: 422, message: '模型已锁定，导入被拒绝（文档没有改动）', issues: [] },
  })
  const done = openS2kImportDialog({ api, client, store, formatIssues: () => '' })
  const fileInput = byRole(handle.body, 's2k-file')[0]
  fileInput.files = [FILE]
  fileInput.dispatch('change')
  await waitFor(() => byAction(handle.root, 's2k-confirm')[0].disabled === false, '预览完成')
  byAction(handle.root, 's2k-confirm')[0].dispatch('click')
  await waitFor(() => byRole(handle.body, 's2k-error')[0].hidden === false, '错误显示')
  assert.match(byRole(handle.body, 's2k-error')[0].textContent, /模型已锁定/)
  byAction(handle.root, 's2k-cancel')[0].dispatch('click')
  const result = await done
  assert.equal(result.imported, false)
})

test('对话框：没有 openDialog / importS2k 能力时返回 available=false', async () => {
  assert.deepEqual(await openS2kImportDialog({}), { imported: false, available: false })
  const api = { openDialog: () => undefined }
  assert.deepEqual(await openS2kImportDialog({ api, client: {} }), { imported: false, available: false })
  assert.equal(zh('workbench.s2k.confirm').length > 0, true)
})
