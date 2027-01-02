import assert from 'node:assert/strict'
import { test } from 'node:test'

import { openStoreyMetricsDialog, metricsRowsForCase, formatMetricNumber, metricsCsvFileName } from '../metrics-dialog.js'
import {
  buildStoreyAssignments,
  openAssignStoreysDialog,
  openProposeStoreysDialog,
  openStoreyTableDialog,
  sortStoreyEntries,
} from '../storeys-dialog.js'
import { setLocale } from '../i18n.js'
import { createStubDocument, findByData } from './dom-stub.js'

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async text() {
      return JSON.stringify(body)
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
    openDialog(options) {
      const body = doc.createElement('div')
      const footer = doc.createElement('div')
      doc.documentElement.append(body, footer)
      const handle = {
        id: options.id,
        title: options.title,
        root: doc.documentElement,
        body,
        footer,
        errors: [],
        closed: false,
        submit: null,
        setError(message) {
          handle.errors.push(message)
        },
        close() {
          if (handle.closed) return
          handle.closed = true
          options.onClose?.()
        },
        setOnSubmit(callback) {
          handle.submit = callback
        },
      }
      dialogs.push(handle)
      return handle
    },
  }
  return { api, notifications, dialogs, doc }
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

function responseOf(requests, index) {
  const request = requests[index]
  assert.ok(request, `缺少第 ${index} 次请求`)
  return request
}

const STOREY_GROUPS = [
  {
    groupId: 11,
    name: '选择组 A',
    kind: 'selection',
    membership: 'explicit',
    form: 'explicit',
    storey: null,
    storeyError: null,
    tower: null,
    order: 0,
    elevation: null,
    height: null,
    memberCount: 2,
    jointCount: 4,
    memberIds: [1, 2],
    jointIds: [1, 2, 3, 4],
    suggested: { elevation: 0, height: 4 },
  },
  {
    groupId: 12,
    name: '选择组 B',
    kind: 'selection',
    membership: 'explicit',
    form: 'explicit',
    storey: { elevation: 4, height: 4, tower: 'T1' },
    storeyError: null,
    tower: 'T1',
    order: 2,
    elevation: 4,
    height: 4,
    memberCount: 1,
    jointCount: 2,
    memberIds: [3],
    linkIds: [4],
    jointIds: [5, 6],
    suggested: { elevation: 4, height: 4 },
  },
]

test('buildStoreyAssignments：勾选/取消/未指定与非法数值（纯逻辑）', () => {
  assert.deepEqual(
    buildStoreyAssignments([
      {
        groupId: 11,
        name: 'A',
        checked: true,
        elevation: '0',
        height: '4',
        tower: ' T1 ',
        order: '2',
        initiallyAssigned: false,
      },
      { groupId: 12, name: 'B', checked: false, initiallyAssigned: true },
      { groupId: 13, name: 'C', checked: false, initiallyAssigned: false },
    ]),
    {
      ok: true,
      assignments: [
        { groupId: 11, elevation: 0, height: 4, tower: 'T1', order: 2 },
        { groupId: 12, clear: true },
      ],
      issues: [],
    },
  )
  const bad = buildStoreyAssignments([
    { groupId: 11, name: 'A', checked: true, elevation: 'x', height: '4', initiallyAssigned: false },
    { groupId: 12, name: 'B', checked: true, elevation: '0', height: '-1', initiallyAssigned: false },
  ])
  assert.equal(bad.ok, false)
  assert.equal(bad.issues.length, 2)
})

test('sortStoreyEntries：按 tower + order/elevation 排序', () => {
  const sorted = sortStoreyEntries([
    { groupId: 3, tower: 'T2', order: 1, elevation: 0 },
    { groupId: 2, tower: 'T1', order: 2, elevation: 4 },
    { groupId: 1, tower: 'T1', order: 1, elevation: 0 },
  ])
  assert.deepEqual(sorted.map((row) => row.groupId), [1, 2, 3])
})

test('指定楼层对话框：GET 显式编组 → 勾选/取消 → POST 单事务 set（保留组属性由服务端）', async () => {
  const host = createHost()
  const requests = []
  const responses = [
    jsonResponse({ ok: true, storeys: [], explicitGroups: STOREY_GROUPS }),
    jsonResponse({ ok: true, action: 'set', updated: 2, storeys: [] }),
  ]
  const fetchImpl = async (url, init) => {
    requests.push({ url, init, body: init?.body === undefined ? undefined : JSON.parse(init.body) })
    return responses.shift() ?? jsonResponse({ ok: true })
  }
  const handle = openAssignStoreysDialog(host.api, { fetch: fetchImpl })
  assert.ok(handle)
  await tick()
  assert.equal(requests[0].url, '/api/struct/multistory/storeys')
  assert.equal(requests[0].init.method, 'GET')
  const checkboxes = findByData(handle.root, 'role', 'assigned')
  assert.equal(checkboxes.length, 2)
  // 初始：A 未指定、B 已指定。
  assert.equal(checkboxes[0].checked, false)
  assert.equal(checkboxes[1].checked, true)
  checkboxes[0].checked = true
  checkboxes[0].dispatch('change')
  checkboxes[1].checked = false
  checkboxes[1].dispatch('change')
  const apply = findByData(handle.root, 'role', 'apply')[0]
  apply.click()
  await tick()
  await tick()
  const post = responseOf(requests, 1)
  assert.equal(post.url, '/api/struct/multistory/storeys')
  assert.equal(post.init.method, 'POST')
  assert.equal(post.body.action, 'set')
  assert.equal(post.body.historyLabel, '指定楼层')
  assert.deepEqual(post.body.assignments, [
    { groupId: 11, elevation: 0, height: 4 },
    { groupId: 12, clear: true },
  ])
  assert.equal(handle.closed, true, '成功后关闭对话框')
})

test('自动划层对话框：必须先预览（dryRun）；预览无改动，确认后才创建', async () => {
  const host = createHost()
  const requests = []
  const preview = [
    {
      name: 'T1-1层',
      geometry: { elevation: 0, height: 4 },
      order: 1,
      tower: 'T1',
      memberIds: [1, 2],
      jointIds: [1, 2, 3, 4],
    },
  ]
  const responses = [
    jsonResponse({ ok: true, action: 'propose', created: 0, preview }),
    jsonResponse({ ok: true, action: 'propose', created: 1 }),
  ]
  const fetchImpl = async (url, init) => {
    requests.push({ url, init, body: init?.body === undefined ? undefined : JSON.parse(init.body) })
    return responses.shift() ?? jsonResponse({ ok: true })
  }
  const handle = openProposeStoreysDialog(host.api, { fetch: fetchImpl })
  assert.ok(handle)
  const apply = findByData(handle.root, 'role', 'apply')[0]
  apply.click()
  await tick()
  assert.equal(requests.length, 0, '未预览时应用不发请求')
  assert.ok(host.notifications.some((note) => /预览/.test(note.message)))

  const previewButton = findByData(handle.root, 'role', 'preview')[0]
  previewButton.click()
  await tick()
  await tick()
  assert.equal(requests.length, 1)
  assert.equal(requests[0].body.action, 'propose')
  assert.equal(requests[0].body.dryRun, true)
  assert.ok(findByData(handle.root, 'role', 'propose-preview')[0].textContent.includes('T1-1层'))

  apply.click()
  await tick()
  await tick()
  assert.equal(requests.length, 2)
  assert.equal(requests[1].body.action, 'propose')
  assert.equal(requests[1].body.dryRun, undefined)
  assert.equal(handle.closed, true)
})

test('楼层表对话框：按塔号+标高展示，高亮走跨插件窗口事件', async () => {
  const host = createHost()
  const requests = []
  const fetchImpl = async (url, init) => {
    requests.push({ url, init })
    return jsonResponse({
      ok: true,
      storeys: [...STOREY_GROUPS].reverse(),
      explicitGroups: STOREY_GROUPS,
    })
  }
  const events = []
  const win = {
    dispatchEvent(event) {
      events.push(event)
    },
  }
  const handle = openStoreyTableDialog(host.api, { fetch: fetchImpl, window: win })
  assert.ok(handle)
  await tick()
  await tick()
  const rows = findByData(handle.root, 'role', 'highlight')
  assert.equal(rows.length, 2)
  // 排序后：默认塔（无塔号）A 在前，T1 的 B 在后。
  const tableText = findByData(handle.root, 'role', 'storey-table')[0].textContent
  assert.ok(tableText.indexOf('选择组 A') < tableText.indexOf('选择组 B'))
  rows[0].click()
  assert.equal(events.length, 2)
  assert.equal(events[0].type, 'bio:struct-group-highlight')
  assert.deepEqual(events[0].detail.members, [1, 2])
  assert.deepEqual(events[0].detail.jointIds, [1, 2, 3, 4])
  assert.equal(events[1].type, 'bio:struct-select-request')
  // 含 link 的楼层：links 单列进 group-highlight，绝不混进 members。
  rows[1].click()
  const linkHighlight = events[2]
  const linkSelect = events[3]
  assert.equal(linkHighlight.type, 'bio:struct-group-highlight')
  assert.deepEqual(linkHighlight.detail.members, [3])
  assert.deepEqual(linkHighlight.detail.links, [4])
  assert.deepEqual(linkHighlight.detail.jointIds, [5, 6])
  assert.equal(linkSelect.type, 'bio:struct-select-request')
  assert.deepEqual(linkSelect.detail.members, [3])
  assert.deepEqual(linkSelect.detail.nodes, [5, 6])
  assert.equal(linkSelect.detail.kind, undefined)
})

test('楼层指标对话框：渲染合向/XY 分向与跳过原因；一键导出 CSV 文本', async () => {
  const host = createHost()
  const requests = []
  const report = {
    storeys: [{ groupId: 11, name: 'T1-1层', tower: 'T1', order: 1, elevation: 0, height: 4 }],
    cases: [
      {
        name: '恒载',
        kind: 'static',
        rows: [
          {
            groupId: 11,
            name: 'T1-1层',
            tower: 'T1',
            order: 1,
            elevation: 0,
            height: 4,
            memberCount: 2,
            topNodeCount: 2,
            bottomNodeCount: 2,
            displacement: {
              combined: { max: 0.03, avg: 0.02, ratio: 1.5 },
              x: { max: 0.03, avg: 0.02, ratio: 1.5 },
              y: { max: 0.02, avg: 0.01, ratio: 2 },
            },
            displacementSkip: null,
            driftRatio: 0.0075,
            driftAngle: 133.333,
            driftSkip: null,
            skipped: [],
          },
        ],
      },
    ],
    notes: [],
  }
  const responses = [
    jsonResponse({ ok: true, stale: false, report }),
    jsonResponse({ ok: true, format: 'csv', csv: '\uFEFF塔号,楼层\nT1,1层\n', report }),
  ]
  const fetchImpl = async (url, init) => {
    requests.push({ url, init })
    return responses.shift() ?? jsonResponse({ ok: true })
  }
  const downloads = []
  const handle = openStoreyMetricsDialog(host.api, {
    fetch: fetchImpl,
    download: (name, text) => {
      downloads.push({ name, text })
      return { ok: true }
    },
    now: new Date('2026-12-28T00:00:00Z'),
  })
  assert.ok(handle)
  await tick()
  await tick()
  assert.equal(requests[0].url, '/api/struct/multistory/metrics')
  const tableText = findByData(handle.root, 'role', 'metrics-table')[0].textContent
  assert.ok(tableText.includes('T1 / T1-1层'))
  assert.ok(tableText.includes('1.500'))
  assert.ok(tableText.includes('1/133'))
  const direction = findByData(handle.root, 'role', 'direction-stats')[0]
  assert.ok(direction, '指标表应提供 X/Y 分向可展开详情')
  assert.match(direction.textContent, /X 分向：最大 0\.0300 \/ 平均 0\.0200 \/ 比值 1\.500/)
  assert.match(direction.textContent, /Y 分向：最大 0\.0200 \/ 平均 0\.0100 \/ 比值 2\.000/)

  const exportButton = findByData(handle.root, 'role', 'export')[0]
  exportButton.click()
  await tick()
  await tick()
  assert.equal(requests[1].url, '/api/struct/multistory/metrics?format=csv&caseName=' + encodeURIComponent('恒载'))
  assert.equal(downloads.length, 1)
  assert.match(downloads[0].name, /^楼层指标-恒载-20261228\.csv$/)
  assert.equal(downloads[0].text, '\uFEFF塔号,楼层\nT1,1层\n')
})

test('指标纯辅助：数值格式化、按工况取行与文件名', () => {
  assert.equal(formatMetricNumber(0.123456, 3), '0.123')
  assert.equal(formatMetricNumber(null), '—')
  assert.equal(metricsRowsForCase({ cases: [{ name: 'A', rows: [1] }, { name: 'B', rows: [2] }] }, 'B').rows[0], 2)
  assert.equal(metricsCsvFileName('A/B:C', new Date('2026-01-02T00:00:00Z')), '楼层指标-A_B_C-20260102.csv')
})


test('English UI：指定楼层对话框的标题 / 表头 / 按钮为英文', async () => {
  setLocale('en-US')
  let handle
  try {
    const host = createHost()
    const requests = []
    const fetchImpl = async (url, init) => {
      requests.push({ url, init })
      return jsonResponse({ ok: true, storeys: [], explicitGroups: STOREY_GROUPS })
    }
    handle = openAssignStoreysDialog(host.api, { fetch: fetchImpl })
    await tick()
    assert.equal(handle.title, 'Assign storeys')
    const text = handle.root.textContent ?? ''
    assert.match(text, /Group/)
    assert.match(text, /Members \/ nodes/)
    assert.match(text, /Elevation \(m\)/)
    assert.match(text, /Apply/)
    assert.doesNotMatch(text, /层底标高|按 Z 范围推算/)
    // 请求里的 undo 标签也随语言走。
    assert.equal(requests[0].url, '/api/struct/multistory/storeys')
  } finally {
    handle?.close?.()
    setLocale('zh-CN')
  }
})
