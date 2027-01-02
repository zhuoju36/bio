import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  QUANTITY_TAKEOFF_DIALOG_ID,
  QUANTITY_TAKEOFF_ENDPOINT,
  buildTakeoffQuery,
  buildTakeoffUrl,
  openQuantityTakeoffDialog,
} from '../quantity-dialog.js'
import { createStubDocument, findByData } from './dom-stub.js'

const ENCODER = new TextEncoder()

if (typeof globalThis.CustomEvent !== 'function') {
  globalThis.CustomEvent = class CustomEvent {
    constructor(type, init = {}) {
      this.type = type
      this.detail = init.detail
    }
  }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 10))

const BODY = {
  ok: true,
  format: 'json',
  view: 'both',
  summary: [
    {
      groupId: 11,
      groupName: '层1',
      memberCount: 2,
      outerSurfaceArea: 6.8,
      innerSurfaceArea: 0.6,
      surfaceAreaAvailable: true,
      volume: 0.96,
      weight: 24,
      mass: 2.447,
      massAvailable: true,
    },
    {
      groupId: 12,
      groupName: '层2',
      memberCount: 1,
      outerSurfaceArea: 3.4,
      innerSurfaceArea: 0.3,
      surfaceAreaAvailable: true,
      volume: 0.48,
      weight: 12,
      mass: 1.223,
      massAvailable: true,
    },
  ],
  totals: {
    memberCount: 2,
    outerSurfaceArea: 6.8,
    innerSurfaceArea: 0.6,
    surfaceAreaAvailable: true,
    volume: 0.96,
    weight: 24,
    mass: 2.447,
    massAvailable: true,
  },
  details: [
    {
      memberId: 1,
      memberName: 'B1',
      memberKind: 'frame',
      sectionId: 'sec-1',
      sectionIds: ['sec-1'],
      sectionName: '梁 200×400',
      materialIds: ['mat-c'],
      materialNames: ['C30'],
      groupIds: [11],
      groupNames: ['层1'],
      length: 6,
      outerSurfaceArea: 6,
      innerSurfaceArea: 0,
      surfaceAreaAvailable: true,
      volume: 0.48,
      weight: 12,
      mass: 1.223,
      massAvailable: true,
    },
    {
      memberId: 2,
      memberName: 'B2',
      memberKind: 'frame',
      sectionId: 'sec-1',
      sectionIds: ['sec-1'],
      sectionName: '梁 200×400',
      materialIds: ['mat-c'],
      materialNames: ['C30'],
      groupIds: [11],
      groupNames: ['层1'],
      length: 6,
      outerSurfaceArea: 0.8,
      innerSurfaceArea: 0.6,
      surfaceAreaAvailable: true,
      volume: 0.48,
      weight: 12,
      mass: 1.223,
      massAvailable: true,
    },
  ],
  skipped: [
    {
      code: 'quantity-surface-unavailable',
      message: '组合截面暂不计算表面积，体积已计入',
      severity: 'warning',
      partial: true,
      memberId: 3,
    },
  ],
  meta: {
    documentGuid: 'g',
    documentName: '测试项目',
    revision: 2,
    documentHash: 'abcd1234',
    generatedAt: '2027-01-02T00:00:00.000Z',
    units: {
      length: 'm',
      area: 'm2',
      volume: 'm3',
      weight: 'kN',
      mass: 't',
      density: 'kN/m3',
      weightFormula: 'weight(kN) = volume(m³) × density(kN/m³)',
      massFormula: 'mass(t) = weight(kN) ÷ 9.80665',
    },
    filters: {},
    scope: {
      included: ['框架按实际长度与截面轮廓周长'],
      excluded: ['组合截面表面积', '钢筋配料', '连接件 / 节点板', '造价'],
      notes: ['工程量由当前模型派生。'],
    },
    counts: { summaryRows: 2, detailRows: 2, skipped: 1, members: 2, surfaceUnavailableMembers: 0 },
  },
  facets: {
    groups: [
      { id: 11, name: '层1', memberCount: 2 },
      { id: 12, name: '层2', memberCount: 1 },
    ],
  },
}

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => null },
    async text() {
      return JSON.stringify(body)
    },
  }
}

function csvResponse(text, fileName) {
  const bytes = ENCODER.encode(text)
  return {
    ok: true,
    status: 200,
    headers: {
      get(name) {
        return String(name).toLowerCase() === 'content-disposition'
          ? `attachment; filename="${fileName}"`
          : null
      },
    },
    async arrayBuffer() {
      return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
    },
  }
}

function createHost() {
  const notifications = []
  const dialogs = []
  const doc = createStubDocument()
  const api = {
    notify(message, kind) {
      notifications.push({ message, kind })
    },
    injectStylesOnce() {
      return () => {}
    },
    fileIO: { save: async () => ({ kind: 'download' }) },
    openDialog(dialogOptions) {
      const body = doc.createElement('div')
      doc.documentElement.append(body)
      const handle = {
        id: dialogOptions.id,
        title: dialogOptions.title,
        root: doc.documentElement,
        body,
        errors: [],
        closed: false,
        setError(message) {
          handle.errors.push(message)
        },
        close() {
          if (handle.closed) return
          handle.closed = true
          dialogOptions.onClose?.()
        },
      }
      dialogs.push({ options: dialogOptions, handle })
      return handle
    },
  }
  return { api, notifications, dialogs, doc }
}

function createWindow() {
  const events = []
  return {
    events,
    dispatchEvent(event) {
      events.push(event)
      return true
    },
  }
}

function collectRows(root) {
  const rows = []
  const walk = (node) => {
    if (node === null || node === undefined || node.nodeType !== 1) return
    if (node.tagName === 'TR' && node.parentNode?.tagName === 'TBODY') rows.push(node)
    for (const child of node.childNodes) walk(child)
  }
  walk(root)
  return rows
}

function createFetch(handler) {
  const requests = []
  const fetchImpl = async (url, init) => {
    requests.push({ url, init })
    return await handler(url, init)
  }
  return { requests, fetchImpl }
}

test('查询构造：只发有效 view/format/groupId', () => {
  assert.equal(buildTakeoffUrl({}, 'both', 'json'), `${QUANTITY_TAKEOFF_ENDPOINT}?view=both`)
  assert.equal(
    buildTakeoffUrl({ groupId: 11 }, 'details', 'csv'),
    `${QUANTITY_TAKEOFF_ENDPOINT}?view=details&format=csv&groupId=11`,
  )
  assert.equal(buildTakeoffQuery({ groupId: 0 }, 'summary'), 'view=summary')
})

test('对话框：非模态、按组汇总/明细切换、当前范围合计、未统计与视口联动', async () => {
  const host = createHost()
  const win = createWindow()
  const fetch = createFetch(async () => jsonResponse(BODY))
  const dialog = openQuantityTakeoffDialog(host.api, {
    fetch: fetch.fetchImpl,
    window: win,
    download: () => ({ ok: true, fileName: 'x.csv' }),
  })
  assert.ok(dialog)
  assert.equal(host.dialogs.length, 1)
  assert.equal(host.dialogs[0].options.id, QUANTITY_TAKEOFF_DIALOG_ID)
  assert.equal(host.dialogs[0].options.modal, false, '对话框必须是非模态')
  assert.equal(host.dialogs[0].options.title, '工程量统计')
  await settle()

  assert.equal(fetch.requests.length, 1)
  assert.equal(fetch.requests[0].url, `${QUANTITY_TAKEOFF_ENDPOINT}?view=both`)
  const status = findByData(dialog.root, 'role', 'status')[0]
  assert.ok(status)
  assert.match(status.textContent, /已从当前模型派生/)
  assert.match(status.textContent, /2 个构件/)
  const totals = findByData(dialog.root, 'role', 'totals')[0]
  assert.ok(totals)
  assert.match(totals.textContent, /当前范围合计/)
  assert.match(totals.textContent, /6\.8000/)
  assert.match(totals.textContent, /0\.6000/)
  assert.match(totals.textContent, /24\.0000/)
  assert.match(totals.textContent, /2\.4470/)
  assert.equal(totals.hidden, false)

  const meta = findByData(dialog.root, 'role', 'meta')[0]
  assert.ok(meta)
  assert.match(meta.textContent, /测试项目/)
  assert.match(meta.textContent, /revision 2/)
  assert.match(meta.textContent, /组合截面表面积/)
  assert.match(meta.textContent, /9\.80665/)
  const skipped = findByData(dialog.root, 'role', 'skipped')[0]
  assert.ok(skipped)
  assert.match(skipped.textContent, /quantity-surface-unavailable/)
  assert.match(skipped.textContent, /组合截面/)
  const table = findByData(dialog.root, 'role', 'table')[0]
  assert.ok(table)
  assert.match(table.textContent, /层1/)
  assert.match(table.textContent, /层2/)
  assert.match(table.textContent, /外表面积/)
  assert.match(table.textContent, /内表面积/)
  assert.equal(collectRows(table).length, 2, '按组汇总两行数据')

  // 点击汇总行 → 选中该组全部构件。
  collectRows(table)[0].click()
  const groupEvent = win.events.find((event) => event.type === 'bio:struct-select-request')
  assert.ok(groupEvent)
  assert.deepEqual(groupEvent.detail.members, [1, 2])

  // 切到明细：不重新请求，显示逐构件四量与类型/材料/组。
  findByData(dialog.root, 'role', 'view-details')[0].click()
  await settle()
  assert.equal(fetch.requests.length, 1, '视图切换不重新请求')
  assert.match(table.textContent, /#1 B1/)
  assert.match(table.textContent, /#2 B2/)
  assert.match(table.textContent, /梁 200×400/)
  assert.match(table.textContent, /C30/)
  assert.match(table.textContent, /6\.0000/)
  assert.match(table.textContent, /0\.4800/)
  assert.equal(collectRows(table).length, 2)

  // 点击明细行 → 选中单构件。
  collectRows(table)[1].click()
  const detailEvent = win.events.filter((event) => event.type === 'bio:struct-select-request').at(-1)
  assert.ok(detailEvent)
  assert.deepEqual(detailEvent.detail.members, [2])
  assert.equal(detailEvent.detail.id, 2)
})

test('组选择器：默认全部，选择组后请求带 groupId、保留选择并导出当前明细 CSV', async () => {
  const host = createHost()
  const downloads = []
  const fetch = createFetch(async (url) => {
    if (String(url).includes('format=csv')) {
      return csvResponse('\uFEFF# 按构件明细\r\n', 'quantity-takeoff-details.csv')
    }
    return jsonResponse(BODY)
  })
  const dialog = openQuantityTakeoffDialog(host.api, {
    fetch: fetch.fetchImpl,
    window: createWindow(),
    download: (payload) => {
      downloads.push(payload)
      return { ok: true, fileName: payload.fileName }
    },
  })
  await settle()
  const groupSelect = findByData(dialog.root, 'role', 'group')[0]
  assert.ok(groupSelect)
  assert.equal(groupSelect.value, '', '默认全部构件')
  assert.match(groupSelect.textContent, /全部构件/)
  assert.match(groupSelect.textContent, /层1 \(#11\)/)

  groupSelect.value = '11'
  groupSelect.dispatch('change')
  await settle()
  assert.equal(fetch.requests.length, 2)
  assert.equal(fetch.requests[1].url, `${QUANTITY_TAKEOFF_ENDPOINT}?view=both&groupId=11`)
  assert.equal(groupSelect.value, '11', '刷新后保留所选组')

  findByData(dialog.root, 'role', 'view-details')[0].click()
  await settle()
  // 点击处理器是异步的；直接调 exportCsv 拿确定的 Promise。
  await dialog.exportCsv()
  assert.equal(fetch.requests.length, 3)
  assert.equal(
    fetch.requests[2].url,
    `${QUANTITY_TAKEOFF_ENDPOINT}?view=details&format=csv&groupId=11`,
  )
  assert.equal(downloads.length, 1)
  assert.equal(downloads[0].fileName, 'quantity-takeoff-details.csv')
  assert.equal(downloads[0].mime, 'text/csv')
  assert.equal(downloads[0].bytes[0], 0xef, '保留 UTF-8 BOM 字节')
  const status = findByData(dialog.root, 'role', 'status')[0]
  assert.ok(status)
  assert.match(status.textContent, /已导出 quantity-takeoff-details\.csv/)
})

test('读取失败显示可操作错误且不抛；关闭后刷新不更新界面', async () => {
  const host = createHost()
  const fetch = createFetch(async () =>
    jsonResponse({ ok: false, error: { code: 'quantity-takeoff-filter-invalid', message: 'groupId=99 不存在' } }, 400),
  )
  const dialog = openQuantityTakeoffDialog(host.api, {
    fetch: fetch.fetchImpl,
    window: createWindow(),
  })
  await settle()
  const error = findByData(dialog.root, 'role', 'error')[0]
  assert.ok(error)
  assert.equal(error.hidden, false)
  assert.match(error.textContent, /读取工程量统计失败/)
  assert.match(error.textContent, /groupId=99 不存在/)
  assert.equal(host.dialogs[0].handle.errors.at(-1).includes('groupId=99'), true)

  dialog.destroy()
  const before = fetch.requests.length
  await dialog.reload()
  assert.equal(fetch.requests.length, before, '关闭后 reload 直接返回')
})
