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

test('B3-M10：点击未分组汇总行时选中无组与仅含悬空 groupIds 的构件', async () => {
  const host = createHost()
  const win = createWindow()
  const body = {
    ...BODY,
    summary: [
      BODY.summary[0],
      {
        groupId: null,
        groupName: '未分组',
        memberCount: 2,
        outerSurfaceArea: 4,
        innerSurfaceArea: 0,
        surfaceAreaAvailable: true,
        volume: 0.5,
        weight: 12.5,
        mass: 1.27,
        massAvailable: true,
      },
    ],
    details: [
      { ...BODY.details[0], memberId: 1, groupIds: [11, 999] },
      { ...BODY.details[1], memberId: 2, groupIds: [999] },
      { ...BODY.details[1], memberId: 3, groupIds: [] },
    ],
    facets: { groups: [{ id: 11, name: '层1', memberCount: 1 }] },
  }
  const fetch = createFetch(async () => jsonResponse(body))
  const dialog = openQuantityTakeoffDialog(host.api, {
    fetch: fetch.fetchImpl,
    window: win,
  })
  await settle()

  const table = findByData(dialog.root, 'role', 'table')[0]
  collectRows(table)[1].click()
  const event = win.events.at(-1)
  assert.ok(event)
  assert.deepEqual(event.detail.members, [2, 3], '悬空组构件 #2 与无组构件 #3 均应被选中，已属已知组的 #1 不重复选中')
})

test('B3-M11：加载失败后 status 与表格退出加载中状态并显示错误；所选组失效返回 400 自动回退全部重试一次', async () => {
  // 1. 初始加载失败：status 与 table 不停留在“正在读取…”。
  {
    const host = createHost()
    const fetch = createFetch(async () =>
      jsonResponse({ ok: false, error: { code: 'internal', message: '后端不可用' } }, 500),
    )
    const dialog = openQuantityTakeoffDialog(host.api, {
      fetch: fetch.fetchImpl,
      window: createWindow(),
    })
    await settle()
    const status = findByData(dialog.root, 'role', 'status')[0]
    const table = findByData(dialog.root, 'role', 'table')[0]
    assert.doesNotMatch(status.textContent, /正在读取/)
    assert.match(status.textContent, /读取工程量统计失败/)
    assert.doesNotMatch(table.textContent, /正在读取/)
    assert.match(table.textContent, /后端不可用/)
    assert.equal(dialog.state.loading, false)
    assert.ok(typeof dialog.state.error === 'string' && dialog.state.error.includes('后端不可用'))
  }

  // 2. 选中组后，该组被删除返回 400 -> 自动重置 groupId=null 并重查一次。
  {
    const host = createHost()
    let failGroup11 = false
    const fetch = createFetch(async (url) => {
      if (failGroup11 && String(url).includes('groupId=11')) {
        return jsonResponse(
          {
            ok: false,
            error: {
              code: 'quantity-takeoff-filter-invalid',
              field: 'groupId',
              message: 'groupId=11 不存在于当前文档的 groups 中。',
            },
          },
          400,
        )
      }
      return jsonResponse({
        ...BODY,
        facets: { groups: failGroup11 ? [{ id: 12, name: '层2', memberCount: 1 }] : BODY.facets.groups },
      })
    })
    const dialog = openQuantityTakeoffDialog(host.api, {
      fetch: fetch.fetchImpl,
      window: createWindow(),
    })
    await settle()
    const groupSelect = findByData(dialog.root, 'role', 'group')[0]
    groupSelect.value = '11'
    groupSelect.dispatch('change')
    await settle()
    assert.equal(dialog.state.groupId, 11)

    failGroup11 = true
    await dialog.reload()
    assert.equal(dialog.state.groupId, null, '已删除组应自动重置为 null')
    assert.equal(groupSelect.value, '', '下拉框应同步重置为空（全部构件）')
    assert.equal(fetch.requests.at(-1).url, `${QUANTITY_TAKEOFF_ENDPOINT}?view=both`)
    assert.ok(
      host.notifications.some((item) => item.kind === 'warn' && item.message.includes('#11')),
      '应给出组已不存在并切换回全部的提示',
    )
    const status = findByData(dialog.root, 'role', 'status')[0]
    assert.match(status.textContent, /#11/)
    assert.match(status.textContent, /已从当前模型派生/)
  }
})

test('B3-M11：exportCsv 缺 fetch 报错、并发防重入、导出中途关闭不触发下载且不改已卸载 DOM', async () => {
  // 1. 缺 fetch 时给出本地化错误而不是抛异常。
  {
    const host = createHost()
    const dialog = openQuantityTakeoffDialog(host.api, {
      fetch: null,
      window: createWindow(),
    })
    await settle()
    dialog.state.data = BODY
    await dialog.exportCsv()
    const error = findByData(dialog.root, 'role', 'error')[0]
    assert.equal(error.hidden, false)
    assert.match(error.textContent, /导出 CSV 失败/)
    assert.match(error.textContent, /fetch/)
  }

  // 2. 并发点击只发一次导出请求；中途关闭不触发 downloadImpl 也不改 status。
  {
    const host = createHost()
    const downloads = []
    let releaseCsv
    const csvGate = new Promise((resolve) => {
      releaseCsv = resolve
    })
    let csvCalls = 0
    const fetch = createFetch(async (url) => {
      if (String(url).includes('format=csv')) {
        csvCalls += 1
        await csvGate
        return csvResponse('\uFEFFa,b\r\n', 'out.csv')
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
    const status = findByData(dialog.root, 'role', 'status')[0]
    const p1 = dialog.exportCsv()
    const p2 = dialog.exportCsv()
    await settle()
    assert.equal(csvCalls, 1, '导出进行中再次触发 exportCsv 不应重入')
    const statusBeforeClose = status.textContent
    dialog.destroy()
    releaseCsv()
    await Promise.all([p1, p2])
    assert.equal(downloads.length, 0, '对话框中途关闭后不得触发 downloadImpl')
    assert.equal(status.textContent, statusBeforeClose, '对话框关闭后不得再修改 status DOM')
  }
})

test('B3-M12 & B3-L3：重复打开聚焦复用实例不泄漏样式；无有效 document 时关闭宿主句柄并返回 null', async () => {
  // B3-M12：同一宿主再次调用 openQuantityTakeoffDialog 直接聚焦复用，不重复 openDialog / injectStylesOnce。
  const host = createHost()
  let styleCount = 0
  let styleDisposed = 0
  let focusCalls = 0
  host.api.injectStylesOnce = () => {
    styleCount += 1
    return () => {
      styleDisposed += 1
    }
  }
  const origOpenDialog = host.api.openDialog
  host.api.openDialog = (opts) => {
    const handle = origOpenDialog(opts)
    handle.focus = () => {
      focusCalls += 1
    }
    return handle
  }
  const fetch = createFetch(async () => jsonResponse(BODY))
  const first = openQuantityTakeoffDialog(host.api, {
    fetch: fetch.fetchImpl,
    window: createWindow(),
  })
  await settle()
  first.setView('details')

  const second = openQuantityTakeoffDialog(host.api, {
    fetch: fetch.fetchImpl,
    window: createWindow(),
  })
  assert.equal(second, first, '已打开时再次打开必须返回同一实例')
  assert.equal(host.dialogs.length, 1, '不得重复调用 openHostDialog')
  assert.equal(styleCount, 1, '不得重复注入样式导致 refcount 泄漏')
  assert.equal(focusCalls, 1, '重复打开应聚焦已有窗口')
  assert.equal(first.state.view, 'details', '重复打开不得清空当前视图状态')

  first.destroy()
  assert.equal(styleDisposed, 1, '关闭后样式应被正确释放一次')

  const reopened = openQuantityTakeoffDialog(host.api, {
    fetch: fetch.fetchImpl,
    window: createWindow(),
  })
  assert.notEqual(reopened, first, '关闭后再次打开应创建新实例')
  assert.equal(host.dialogs.length, 2)
  reopened.destroy()

  // B3-L3：openHostDialog 返回了 handle，但找不到可用 document -> 必须先 close() 再返回 null。
  const badHandle = {
    root: {},
    body: {},
    closed: false,
    close() {
      badHandle.closed = true
    },
  }
  const badApi = {
    notify() {},
    openDialog: () => badHandle,
  }
  const result = openQuantityTakeoffDialog(badApi, { fetch: fetch.fetchImpl })
  assert.equal(result, null)
  assert.equal(badHandle.closed, true, '解析 document 失败时必须先关闭已打开的宿主句柄')
})
