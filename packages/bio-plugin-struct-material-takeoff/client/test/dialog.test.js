import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  MATERIAL_TAKEOFF_DIALOG_ID,
  MATERIAL_TAKEOFF_ENDPOINT,
  buildTakeoffQuery,
  buildTakeoffUrl,
  openMaterialTakeoffDialog,
} from '../takeoff-dialog.js'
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
      materialId: 'mat-c',
      materialName: 'C30',
      materialKind: 'concrete',
      density: 25,
      massAvailable: true,
      volume: 0.48,
      mass: 1.223,
      memberCount: 2,
      partCount: 2,
    },
  ],
  details: [
    {
      memberId: 1,
      memberName: 'B1',
      memberKind: 'frame',
      sectionId: 'sec-1',
      sectionIds: ['sec-1'],
      sectionName: '梁 200×400',
      partId: 'part-1',
      partRole: 'concrete',
      materialId: 'mat-c',
      materialName: 'C30',
      materialKind: 'concrete',
      density: 25,
      massAvailable: true,
      length: 6,
      area: 0.08,
      volume: 0.48,
      mass: 1.223,
      groupIds: [11],
      groupNames: ['层1'],
    },
    {
      memberId: 2,
      memberName: 'B2',
      memberKind: 'frame',
      sectionId: 'sec-1',
      sectionIds: ['sec-1'],
      sectionName: '梁 200×400',
      partId: 'part-1',
      partRole: 'concrete',
      materialId: 'mat-c',
      materialName: 'C30',
      materialKind: 'concrete',
      density: 25,
      massAvailable: true,
      length: 6,
      area: 0.08,
      volume: 0.48,
      mass: 1.223,
      groupIds: [],
      groupNames: [],
    },
  ],
  skipped: [
    {
      code: 'material-density-missing',
      message: '缺重度，质量未计入',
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
    generatedAt: '2026-12-28T00:00:00.000Z',
    units: { length: 'm', area: 'm2', volume: 'm3', mass: 't', density: 'kN/m3' },
    filters: {},
    scope: {
      included: ['框架按实际几何'],
      excluded: ['钢筋配料', '模板', '连接件 / 节点板', '造价'],
      notes: ['材料表由当前模型派生，不写回项目文档。'],
    },
    counts: { summaryRows: 1, detailRows: 2, skipped: 1, members: 2 },
  },
  facets: {
    memberKinds: ['frame', 'surface', 'solid', 'cable'],
    materialKinds: ['concrete', 'steel', 'rebar', 'aluminum', 'timber', 'other'],
    sections: [{ id: 'sec-1', name: '梁 200×400', kind: 'frame' }],
    groups: [{ id: 11, name: '层1', memberCount: 2 }],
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

function createHost(options = {}) {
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
    ...(options.noFileIO === true
      ? {}
      : {
          fileIO: {
            save: options.save ?? (async () => ({ kind: 'download' })),
          },
        }),
  }
  if (options.noDialog !== true) {
    api.openDialog = (dialogOptions) => {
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
    }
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

test('查询构造：view/format/过滤只发有效参数', () => {
  assert.equal(buildTakeoffUrl({}, 'both', 'json'), `${MATERIAL_TAKEOFF_ENDPOINT}?view=both`)
  assert.equal(
    buildTakeoffUrl({ memberKind: 'frame', materialKind: 'concrete', sectionId: ' sec-1 ', groupId: 11 }, 'details', 'csv'),
    `${MATERIAL_TAKEOFF_ENDPOINT}?view=details&format=csv&memberKind=frame&materialKind=concrete&sectionId=sec-1&groupId=11`,
  )
  assert.equal(buildTakeoffQuery({ groupId: 0, memberKind: '' }, 'summary'), 'view=summary')
})

test('对话框：非模态打开、加载汇总/明细、未统计/警告、范围说明、过滤与刷新', async () => {
  const host = createHost()
  const win = createWindow()
  const fetch = createFetch(async () => jsonResponse(BODY))
  const dialog = openMaterialTakeoffDialog(host.api, {
    fetch: fetch.fetchImpl,
    window: win,
    download: () => ({ ok: true, fileName: 'x.csv' }),
  })
  assert.ok(dialog)
  assert.equal(host.dialogs.length, 1)
  assert.equal(host.dialogs[0].options.id, MATERIAL_TAKEOFF_DIALOG_ID)
  assert.equal(host.dialogs[0].options.modal, false, '对话框必须是非模态')
  assert.equal(host.dialogs[0].options.title, '材料统计')
  await settle()

  assert.equal(fetch.requests.length, 1)
  assert.equal(fetch.requests[0].url, `${MATERIAL_TAKEOFF_ENDPOINT}?view=both`)
  const status = findByData(dialog.root, 'role', 'status')[0]
  assert.ok(status)
  assert.match(status.textContent, /已从当前模型派生/)
  assert.match(status.textContent, /2 个构件/)
  const meta = findByData(dialog.root, 'role', 'meta')[0]
  assert.ok(meta)
  assert.match(meta.textContent, /测试项目/)
  assert.match(meta.textContent, /revision 2/)
  assert.match(meta.textContent, /钢筋配料/)
  assert.match(meta.textContent, /9\.80665/)
  const skipped = findByData(dialog.root, 'role', 'skipped')[0]
  assert.ok(skipped)
  assert.match(skipped.textContent, /material-density-missing/)
  assert.match(skipped.textContent, /缺重度/)
  const table = findByData(dialog.root, 'role', 'table')[0]
  assert.ok(table)
  assert.match(table.textContent, /C30/)
  assert.match(table.textContent, /0\.4800/)
  assert.equal(collectRows(table).length, 1, '汇总视图一行数据')

  // 切换明细：不重新请求，显示 2 行明细。
  findByData(dialog.root, 'role', 'view-details')[0].click()
  await settle()
  assert.equal(fetch.requests.length, 1, '视图切换不重新请求')
  assert.match(table.textContent, /#1 B1/)
  assert.match(table.textContent, /#2 B2/)
  assert.equal(collectRows(table).length, 2)

  // 点击明细行 → bio:struct-select-request。
  collectRows(table)[0].click()
  const selectEvent = win.events.find((event) => event.type === 'bio:struct-select-request')
  assert.ok(selectEvent, '点击明细行必须发出视口选择事件')
  assert.deepEqual(selectEvent.detail.members, [1])
  assert.equal(selectEvent.detail.id, 1)

  // 切回汇总并点击汇总行 → 选中该材料的全部贡献构件（去重）。
  findByData(dialog.root, 'role', 'view-summary')[0].click()
  await settle()
  collectRows(table)[0].click()
  const summaryEvent = win.events.filter((event) => event.type === 'bio:struct-select-request').at(-1)
  assert.ok(summaryEvent)
  assert.deepEqual(summaryEvent.detail.members, [1, 2])

  // 过滤：构件种类 = frame → 请求带 memberKind=frame。
  const memberSelect = findByData(dialog.root, 'role', 'member-kind')[0]
  assert.ok(memberSelect)
  assert.equal(memberSelect.value, '')
  memberSelect.value = 'frame'
  memberSelect.dispatch('change')
  await settle()
  assert.equal(fetch.requests.length, 2)
  assert.ok(fetch.requests[1].url.includes('memberKind=frame'))
  assert.ok(fetch.requests[1].url.includes('view=both'))

  // 刷新按钮再次请求当前过滤。
  findByData(dialog.root, 'role', 'refresh')[0].click()
  await settle()
  assert.equal(fetch.requests.length, 3)
  assert.ok(fetch.requests[2].url.includes('memberKind=frame'))

  dialog.destroy()
  assert.equal(host.dialogs[0].handle.closed, true)
})

test('对话框：导出 CSV 下载态保留 BOM 字节并使用当前视图；路径态带 sink 并显示 savedPath', async () => {
  // 下载态
  const host = createHost({ save: async () => ({ kind: 'download' }) })
  const win = createWindow()
  const csvText = '\uFEFF# 元数据\r\n# 按构件明细\r\n'
  const csvBytes = ENCODER.encode(csvText)
  const downloads = []
  const fetch = createFetch(async (url) => {
    if (String(url).includes('format=csv')) {
      return csvResponse(csvText, 'material-takeoff-details.csv')
    }
    return jsonResponse(BODY)
  })
  const dialog = openMaterialTakeoffDialog(host.api, {
    fetch: fetch.fetchImpl,
    window: win,
    download: (args) => {
      downloads.push(args)
      return { ok: true, fileName: args.fileName }
    },
  })
  await settle()
  findByData(dialog.root, 'role', 'view-details')[0].click()
  await settle()
  await dialog.exportCsv()
  assert.equal(downloads.length, 1)
  assert.equal(downloads[0].fileName, 'material-takeoff-details.csv')
  assert.equal(downloads[0].bytes[0], 0xef)
  assert.equal(downloads[0].bytes[1], 0xbb)
  assert.equal(downloads[0].bytes[2], 0xbf)
  assert.equal(downloads[0].bytes.length, csvBytes.length)
  const csvRequest = fetch.requests.find((request) => String(request.url).includes('format=csv'))
  assert.ok(csvRequest)
  assert.ok(csvRequest.url.includes('format=csv'))
  assert.ok(csvRequest.url.includes('view=details'))
  dialog.destroy()

  // 路径态：api.fileIO.save 返回 path → 服务端 sink 写盘，客户端不下载。
  const pathHost = createHost({ save: async () => ({ kind: 'path', path: '/tmp/out.csv' }) })
  const pathFetch = createFetch(async (url) => {
    if (String(url).includes('sink=path')) {
      return jsonResponse({
        ok: true,
        format: 'csv',
        view: 'summary',
        filename: 'material-takeoff-summary.csv',
        savedPath: '/tmp/out.csv',
        bytes: 12,
      })
    }
    return jsonResponse(BODY)
  })
  const downloadsPath = []
  const pathDialog = openMaterialTakeoffDialog(pathHost.api, {
    fetch: pathFetch.fetchImpl,
    window: createWindow(),
    download: (args) => {
      downloadsPath.push(args)
      return { ok: true }
    },
  })
  await settle()
  await pathDialog.exportCsv()
  assert.equal(downloadsPath.length, 0, '路径态不得再触发浏览器下载')
  const sinkRequest = pathFetch.requests.find((request) => String(request.url).includes('sink=path'))
  assert.ok(sinkRequest)
  assert.ok(sinkRequest.url.includes('path=%2Ftmp%2Fout.csv'))
  const pathStatus = findByData(pathDialog.root, 'role', 'status')[0]
  assert.match(pathStatus.textContent, /已导出 \/tmp\/out\.csv/)
  pathDialog.destroy()
})

test('对话框：失败态、空态与宿主缺少对话框能力', async () => {
  // 失败态
  const host = createHost()
  const failingFetch = createFetch(async () =>
    jsonResponse({ ok: false, error: { message: '当前没有打开的结构项目文档' } }, 400),
  )
  const dialog = openMaterialTakeoffDialog(host.api, {
    fetch: failingFetch.fetchImpl,
    window: createWindow(),
  })
  await settle()
  const error = findByData(dialog.root, 'role', 'error')[0]
  assert.ok(error)
  assert.equal(error.hidden, false)
  assert.match(error.textContent, /当前没有打开的结构项目文档/)
  assert.ok(host.dialogs[0].handle.errors.some((message) => message.includes('当前没有打开的结构项目文档')))
  dialog.destroy()

  // 空态
  const emptyHost = createHost()
  const emptyFetch = createFetch(async () =>
    jsonResponse({
      ok: true,
      format: 'json',
      view: 'both',
      summary: [],
      details: [],
      skipped: [],
      meta: { ...BODY.meta, counts: { summaryRows: 0, detailRows: 0, skipped: 0, members: 0 } },
      facets: BODY.facets,
    }),
  )
  const emptyDialog = openMaterialTakeoffDialog(emptyHost.api, {
    fetch: emptyFetch.fetchImpl,
    window: createWindow(),
  })
  await settle()
  const emptyTable = findByData(emptyDialog.root, 'role', 'table')[0]
  assert.match(emptyTable.textContent, /当前过滤条件下没有可统计的材料/)
  const emptySkipped = findByData(emptyDialog.root, 'role', 'skipped')[0]
  assert.match(emptySkipped.textContent, /没有未统计或警告项/)
  emptyDialog.destroy()

  // 无对话框能力
  const noDialogHost = createHost({ noDialog: true })
  const result = openMaterialTakeoffDialog(noDialogHost.api, {
    fetch: failingFetch.fetchImpl,
    window: createWindow(),
  })
  assert.equal(result, null)
  assert.ok(noDialogHost.notifications.some((item) => item.kind === 'error'))
})
