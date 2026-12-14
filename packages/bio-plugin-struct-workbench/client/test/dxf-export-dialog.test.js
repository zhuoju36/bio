/**
 * 「导出 DXF」对话框的**决策点**测试（P6.4，ADR-0037）。
 *
 * 分两层：
 *
 *  - 纯函数：表单 → 请求体的校验（范围 / 单位 / 图层模式 / 勾选项）、选中构件
 *    读取、base64 解码、成功提示数字；
 *  - DOM 流程（`dom-stub.js`）：默认值 → 点击导出 → 客户端收到 payload →
 *    下载回调拿到解码后的字节；服务端拒绝时显示原文且不下载；锁定态仍可导出。
 *
 * 服务端语义在 `examples/bio-demo-web/src/dxf-export.test.ts` 里测；这里只验
 * "界面把用户的选择原样发出去、把服务端的失败原文显示出来"。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { translate } from '@building-in-one/bio-i18n'

import {
  DXF_EXPORT_DIALOG_ID,
  buildDxfExportPayload,
  decodeBase64Bytes,
  defaultDxfExportForm,
  exportSummaryOf,
  openDxfExportDialog,
  selectedMemberIdsOf,
} from '../dxf-export-dialog.js'
import { collectElements, createStubDocument } from './dom-stub.js'

const zh = (key, values) => translate('zh-CN', key, values)

/* ───────────────────────────── 纯函数 ───────────────────────────── */

test('默认表单：全部 / m / kind / 含连接，不含支座与结点', () => {
  assert.deepEqual(defaultDxfExportForm(), {
    scope: 'all',
    units: 'm',
    layerMode: 'kind',
    includeLinks: true,
    includeSupports: false,
    includeNodes: false,
  })
})

test('buildDxfExportPayload：默认值与勾选项原样映射', () => {
  const result = buildDxfExportPayload({
    scope: 'all',
    units: 'mm',
    layerMode: 'section',
    includeLinks: false,
    includeSupports: true,
    includeNodes: true,
  })
  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.deepEqual(result.payload, {
    scope: 'all',
    units: 'mm',
    layerMode: 'section',
    includeLinks: false,
    includeSupports: true,
    includeNodes: true,
  })
})

test('buildDxfExportPayload：selection 必须至少一根，id 去重升序', () => {
  const result = buildDxfExportPayload({
    scope: 'selection',
    selectedMemberIds: [3, 1, 3, 0, -1, 2, 'x'],
  })
  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.deepEqual(result.payload.memberIds, [1, 2, 3])

  const empty = buildDxfExportPayload({ scope: 'selection', selectedMemberIds: [] })
  assert.equal(empty.ok, false)
  assert.equal(empty.field, 'scope')
  assert.match(empty.message, /没有选中构件/)
})

test('buildDxfExportPayload：未知范围 / 单位 / 图层模式给出可读错误', () => {
  const scope = buildDxfExportPayload({ scope: 'viewport' })
  assert.equal(scope.ok, false)
  assert.match(scope.message, /viewport/)
  const units = buildDxfExportPayload({ units: 'ft' })
  assert.equal(units.ok, false)
  assert.match(units.message, /ft/)
  const mode = buildDxfExportPayload({ layerMode: 'color' })
  assert.equal(mode.ok, false)
  assert.match(mode.message, /color/)
})

test('selectedMemberIdsOf：多选 + 单选并集，畸形值忽略', () => {
  assert.deepEqual(
    selectedMemberIdsOf({
      state: {
        selectionSet: { members: [3, 1, 0, 'x', 1] },
        selection: { kind: 'member', id: 2 },
      },
    }),
    [1, 2, 3],
  )
  assert.deepEqual(selectedMemberIdsOf({ state: { selectionSet: null, selection: null } }), [])
  assert.deepEqual(selectedMemberIdsOf(null), [])
  assert.deepEqual(selectedMemberIdsOf({ state: { selection: { kind: 'link', id: 2 } } }), [])
})

test('decodeBase64Bytes：合法 base64 往返；畸形返回 undefined', () => {
  const bytes = decodeBase64Bytes(Buffer.from('DXF!').toString('base64'))
  assert.ok(bytes instanceof Uint8Array)
  assert.equal(new TextDecoder().decode(bytes), 'DXF!')
  assert.equal(decodeBase64Bytes(''), undefined)
  assert.equal(decodeBase64Bytes('@@@='), undefined)
  assert.equal(decodeBase64Bytes('abc'), undefined)
})

test('exportSummaryOf：用 stats / layers 给出提示数字，畸形字段按 0', () => {
  assert.deepEqual(
    exportSummaryOf({
      filename: 'm.dxf',
      stats: { entities: 12, skipped: 2, byLayer: { FRAME: 4 } },
      layers: [{ name: 'FRAME' }, { name: 'LINK' }],
    }),
    { entities: 12, layers: 2, skipped: 2, name: 'm.dxf' },
  )
  assert.deepEqual(exportSummaryOf(null), { entities: 0, layers: 0, skipped: 0, name: '' })
})

/* ───────────────────────────── DOM ───────────────────────────── */

function createHarness({ selected = [], exportResult, locked = false, sink } = {}) {
  const doc = createStubDocument()
  let handle = null
  const openOptions = []
  const api = {
    openDialog(options) {
      openOptions.push(options)
      // 与平台 `DialogHandle` 同形：root 里有 body 与 footer，
      // P155 起动作按钮进 footer，测试按 robot 检索要能找到它们。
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
  const client = {
    async exportDxf(payload) {
      calls.push(payload)
      return (
        exportResult ?? {
          ok: true,
          filename: '门式刚架.dxf',
          bytesBase64: Buffer.from('DXF-BYTES').toString('base64'),
          stats: { entities: 5, skipped: 0, byLayer: { FRAME: 5 } },
          layers: [{ name: 'FRAME', entities: 5, elevationM: 0 }],
          skipped: [],
        }
      )
    },
  }
  const store = {
    state: {
      locked,
      selectionSet: { members: selected },
      selection: selected.length > 0 ? { kind: 'member', id: selected.at(-1) } : null,
    },
  }
  const downloads = []
  const downloadFile = (options) => downloads.push(options)
  const done = openDxfExportDialog({
    api,
    client,
    store,
    downloadFile,
    formatIssues: (issues) => (Array.isArray(issues) ? issues.map((issue) => issue.message).join('；') : ''),
    ...(sink === undefined ? {} : { sink }),
  })
  return { doc, handle: () => handle, openOptions, calls, downloads, done }
}

const byRole = (root, role) => collectElements(root, (element) => element.dataset?.role === role)
const byAction = (root, action) =>
  collectElements(root, (element) => element.dataset?.dxfExportAction === action)

async function flush(times = 12) {
  for (let index = 0; index < times; index += 1) {
    await new Promise((resolve) => setImmediate(resolve))
  }
}

test('对话框：默认「全部模型 / m / 按构件类型 / 含连接」，未选中时选项禁用并说明', async () => {
  const harness = createHarness()
  await flush(1)
  assert.equal(harness.openOptions[0].id, DXF_EXPORT_DIALOG_ID)
  const body = harness.handle().root // P155：动作在 footer，检索用整窗 root
  assert.equal(byRole(body, 'dxf-export-scope')[0].value, 'all')
  assert.equal(byRole(body, 'dxf-export-units')[0].value, 'm')
  assert.equal(byRole(body, 'dxf-export-layer-mode')[0].value, 'kind')
  assert.equal(byRole(body, 'dxf-export-includeLinks')[0].checked, true)
  assert.equal(byRole(body, 'dxf-export-includeSupports')[0].checked, false)
  assert.equal(byRole(body, 'dxf-export-includeNodes')[0].checked, false)
  const options = byRole(body, 'dxf-export-scope')[0].childNodes
  const selectionOption = options.find((node) => node.value === 'selection')
  assert.equal(selectionOption.disabled, true)
  assert.match(byRole(body, 'dxf-export-selection-hint')[0].textContent, /没有选中构件/)

  byAction(body, 'dxf-export-cancel')[0].dispatch('click')
  const result = await harness.done
  assert.equal(result.exported, false)
  assert.equal(result.cancelled, true)
})

test('对话框：导出 → 客户端收到 payload，下载拿到解码后的 DXF 字节', async () => {
  const harness = createHarness()
  await flush(1)
  const body = harness.handle().root // P155：动作在 footer，检索用整窗 root
  byRole(body, 'dxf-export-units')[0].value = 'mm'
  byRole(body, 'dxf-export-layer-mode')[0].value = 'group'
  byRole(body, 'dxf-export-includeSupports')[0].checked = true
  byAction(body, 'dxf-export-confirm')[0].dispatch('click')
  await flush()

  assert.equal(harness.calls.length, 1)
  assert.deepEqual(harness.calls[0], {
    scope: 'all',
    units: 'mm',
    layerMode: 'group',
    includeLinks: true,
    includeSupports: true,
    includeNodes: false,
  })
  assert.equal(harness.downloads.length, 1)
  assert.equal(harness.downloads[0].fileName, '门式刚架.dxf')
  assert.equal(harness.downloads[0].mime, 'application/dxf')
  assert.equal(new TextDecoder().decode(harness.downloads[0].bytes), 'DXF-BYTES')

  const result = await harness.done
  assert.equal(result.exported, true)
  assert.equal(result.response.filename, '门式刚架.dxf')
})

test('对话框：当前选中 → scope=selection + memberIds 升序', async () => {
  const harness = createHarness({ selected: [3, 1] })
  await flush(1)
  const body = harness.handle().root // P155：动作在 footer，检索用整窗 root
  byRole(body, 'dxf-export-scope')[0].value = 'selection'
  byAction(body, 'dxf-export-confirm')[0].dispatch('click')
  await flush()
  assert.deepEqual(harness.calls[0].scope, 'selection')
  assert.deepEqual(harness.calls[0].memberIds, [1, 3])
  assert.match(byRole(body, 'dxf-export-selection-hint')[0].textContent, /已选中 2 根构件/)
})

test('对话框：服务端拒绝 → 显示原文 + issues，不下载、不关窗', async () => {
  const harness = createHarness({
    exportResult: {
      ok: false,
      status: 422,
      message: '当前模型没有可写出的几何',
      issues: [{ code: 'dxf-nothing-to-export', message: '请先建构件' }],
      skipped: [{ code: 'surface-joints-unsupported', reason: '面 #3 的 joints 不是 3 或 4 个' }],
    },
  })
  await flush(1)
  const body = harness.handle().root // P155：动作在 footer，检索用整窗 root
  byAction(body, 'dxf-export-confirm')[0].dispatch('click')
  await flush()

  const error = byRole(body, 'dxf-export-error')[0]
  assert.equal(error.hidden, false)
  assert.match(error.textContent, /没有可写出的几何/)
  assert.match(error.textContent, /请先建构件/)
  assert.match(error.textContent, /面 #3 的 joints 不是 3 或 4 个/)
  assert.equal(harness.downloads.length, 0)
  // 对话框仍在：再次点击导出应重新发请求（不是已经关闭的空壳）。
  byAction(body, 'dxf-export-confirm')[0].dispatch('click')
  await flush()
  assert.equal(harness.calls.length, 2)
  byAction(body, 'dxf-export-cancel')[0].dispatch('click')
  const result = await harness.done
  assert.equal(result.exported, false)
})

test('对话框：锁定态不拦导出（只读命令）', async () => {
  const harness = createHarness({ locked: true })
  await flush(1)
  const body = harness.handle().root // P155：动作在 footer，检索用整窗 root
  const confirm = byAction(body, 'dxf-export-confirm')[0]
  // 原生 button 的 disabled 缺省是 false；替身不初始化这个属性，只断言"没被禁用"。
  assert.notEqual(confirm.disabled, true)
  confirm.dispatch('click')
  await flush()
  const result = await harness.done
  assert.equal(result.exported, true)
})

test('对话框：宿主没有对话框 / 客户端没有 exportDxf → available=false（不假装打开）', async () => {
  const noDialog = await openDxfExportDialog({ api: {}, client: { exportDxf() {} }, store: { state: {} } })
  assert.deepEqual(noDialog, { exported: false, available: false })
  const noClient = await openDxfExportDialog({
    api: { openDialog() {} },
    client: {},
    store: { state: {} },
  })
  assert.deepEqual(noClient, { exported: false, available: false })
})

test('对话框：下载函数缺失 / 抛错时不把导出说成成功', async () => {
  const harness = createHarness()
  await flush(1)
  // 替换下载函数：通过重新打开一次带抛错下载的对话框验证。
  const doc = createStubDocument()
  let handle = null
  const api = {
    openDialog(options) {
      // 与平台 `DialogHandle` 同形：root 里有 body 与 footer，
      // P155 起动作按钮进 footer，测试按 robot 检索要能找到它们。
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
  }
  const done = openDxfExportDialog({
    api,
    client: { async exportDxf() { return { ok: true, filename: 'x.dxf', bytesBase64: 'RFhG' } } },
    store: { state: {} },
    downloadFile: () => {
      throw new Error('浏览器拒绝下载')
    },
  })
  await flush(1)
  byAction(handle.root, 'dxf-export-confirm')[0].dispatch('click')
  await flush()
  assert.match(byRole(handle.body, 'dxf-export-error')[0].textContent, /下载失败/)
  // 下载失败不关窗：用户改完（或放弃）后取消，promise 才结束。
  byAction(handle.root, 'dxf-export-cancel')[0].dispatch('click')
  const result = await done
  assert.equal(result.exported, false)
  // 第一个 harness 的取消，避免悬挂的 Promise。
  byAction(harness.handle().root, 'dxf-export-cancel')[0].dispatch('click')
  await harness.done
})


test('对话框（M1）：带 sink=path 时把 sink 原样放进请求体，成功后不下载', async () => {
  const saved = {
    ok: true,
    filename: '门式刚架.dxf',
    savedPath: '/tmp/roots/out/门式刚架.dxf',
    bytes: 9,
    stats: { entities: 5, skipped: 0, byLayer: { FRAME: 5 } },
    layers: [],
    skipped: [],
  }
  const harness = createHarness({ exportResult: saved, sink: { kind: 'path', path: '/tmp/roots/out/门式刚架.dxf' } })
  await flush(1)
  byAction(harness.handle().root, 'dxf-export-confirm')[0].dispatch('click')
  const result = await harness.done
  assert.equal(result.exported, true)
  assert.equal(result.response.savedPath, saved.savedPath)
  assert.deepEqual(harness.calls[0].sink, { kind: 'path', path: '/tmp/roots/out/门式刚架.dxf' })
  // 写盘由服务端完成：客户端不能再触发一次下载。
  assert.equal(harness.downloads.length, 0)
})
